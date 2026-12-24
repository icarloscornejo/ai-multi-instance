// The one way the web types into an agent (docs/mi-3.0/adr-001-one-execution.md, "Sending"), a prompt
// or the one Escape that stops a turn. Every check runs under the session lock, right before typing
// (and again before Enter). Anything not positively true types nothing; nothing is ever retried, and
// the text is never logged.
import { createHmac, randomBytes } from "node:crypto";
import { readAgentStateFile, parseAgentStateFile, type AgentStateEntry } from "./agentState";
import { canRead, canWrite, type ConversationFlags } from "./conversationFlags";
import { claudeCanReceive, claudeHasExtras, claudeVersionOf, defaultHistoryDeps } from "./conversationHistory";
import type { IdentityResolution, LiveIdentity } from "./conversationIdentity";
import { conversationReceipts, receipt, type ReceiptStore, type SendError, type SendReceipt } from "./conversationReceipts";
import { PASTED_IMAGE_NAME, resolvePastedImage } from "./pastedImages";
import { claudeScreen, showsInterrupted, showsInterruptHint } from "./restartCommand";
import { isComposerCommand } from "./slashCommands";
import { withSessionLock } from "./sessionLock";
import { isRestartInProgress } from "./sessionRestart";
import {
  assertPasteable,
  capturePane,
  clearInput,
  isPaneInMode,
  lastClientInput,
  lastPasteAt,
  pasteToSession,
  readInput,
  sendKeyToPane,
} from "./tmux";
import type { InstanceRecord } from "./types";

// Right after a paste the agent can still read as idle: only an idle written, or a stop confirmed,
// since then counts.
const SETTLE_FALLBACK_MS = 30_000;
// The same pause a restart asks of a terminal client before it types.
const MIN_CLIENT_IDLE_SECONDS = 2;
const MAX_REMEMBERED_STOPS = 1000;
const MAX_PASTE_BYTES = 4000;
const ACTION_ID = /^[A-Za-z0-9-]{8,64}$/;
const MAX_IMAGES = 5;
// How long a stop is watched for: ten looks, half a second apart.
const STOP_LOOKS = 10;
const STOP_LOOK_MS = 500;
// Claude runs "!" as a shell command and "/" as one of its own, and leaves on these bare words.
const COMMAND = /^\s*[!/]|^\s*(exit|quit|:q|:wq)\s*$/;
// Enter after a backslash is a new line, not a send.
const LINE_CONTINUATION = /\\\s*$/;
// Everything but tab and newline: a terminal program can act on any of them.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;

export interface ConversationSenderDeps {
  flags: () => Promise<ConversationFlags>;
  resolve: (instance: InstanceRecord) => Promise<IdentityResolution>;
  agentState: (instance: InstanceRecord) => Promise<AgentStateEntry | undefined>;
  readStateFile: (instanceId: string) => Promise<string | null>;
  isReady: (instanceId: string) => boolean;
  isRestarting: (tmuxSession: string) => boolean;
  claudeVersion: (identity: LiveIdentity) => Promise<string | null>;
  paneInMode: (pane: string) => Promise<boolean>;
  lastPasteAt: (tmuxSession: string) => number | undefined;
  lastClientInput: (tmuxSession: string) => Promise<number | null>;
  receipts: ReceiptStore;
  paste: typeof pasteToSession;
  resolveImage: (name: string) => Promise<string | undefined>;
  now: () => number;
  capture: (pane: string) => Promise<string>;
  pressKey: (pane: string, key: "Escape") => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  readInput: typeof readInput;
  clearInput: typeof clearInput;
}

// Wrapped: nothing of tmux or the registry is read just by importing the routes.
const defaultSenderDeps: ConversationSenderDeps = {
  flags: () => defaultHistoryDeps.flags(),
  resolve: (instance) => defaultHistoryDeps.resolve(instance),
  agentState: (instance) => defaultHistoryDeps.agentState(instance),
  readStateFile: (instanceId) => readAgentStateFile(instanceId),
  isReady: (instanceId) => defaultHistoryDeps.isReady(instanceId),
  isRestarting: (tmuxSession) => isRestartInProgress(tmuxSession),
  claudeVersion: (identity) => claudeVersionOf(identity),
  paneInMode: (pane) => isPaneInMode(pane),
  lastPasteAt: (tmuxSession) => lastPasteAt(tmuxSession),
  lastClientInput: (tmuxSession) => lastClientInput(tmuxSession),
  receipts: conversationReceipts,
  paste: (...parameters) => pasteToSession(...parameters),
  resolveImage: (name) => resolvePastedImage(name),
  now: () => Date.now(),
  capture: (pane) => capturePane(pane, 100),
  pressKey: (pane, key) => sendKeyToPane(pane, key),
  sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  readInput: (pane) => readInput(pane),
  clearInput: (pane, stillReady) => clearInput(pane, stillReady),
};

// Keyed with a secret made at start: a plain hash of a short draft could be guessed by whoever gets it.
const REVISION_KEY: Buffer = randomBytes(32);
// The conversation key already stands for the instance, pane, process and session.
const draftRevision = (conversationKey: string, draft: string): string =>
  createHmac("sha256", REVISION_KEY).update(JSON.stringify([conversationKey, draft])).digest("hex");

interface SendRequest {
  actionId: string;
  conversationKey: string;
  text: string;
  // Names the server gave when they were uploaded, never paths.
  images: string[];
  // The revision of the draft the person agreed to lose.
  replaceDraft?: string;
}

// Needs a CLI new enough for them (claudeHasExtras).
const usesExtras = ({ text, images }: SendRequest): boolean => images.length > 0 || isComposerCommand("claude", text);

// The request, or the code that refuses it.
function readRequest(body: unknown): SendRequest | SendError {
  const { actionId, conversationKey, text, images = [], replaceDraft } = (body ?? {}) as Record<string, unknown>;
  if (typeof actionId !== "string" || !ACTION_ID.test(actionId)) return "invalid-payload";
  if (typeof conversationKey !== "string" || conversationKey === "") return "invalid-payload";
  if (typeof text !== "string") return "invalid-payload";
  if (replaceDraft !== undefined && typeof replaceDraft !== "string") return "invalid-payload";
  if (!Array.isArray(images) || images.length > MAX_IMAGES) return "invalid-payload";
  if (!images.every((name): name is string => typeof name === "string" && PASTED_IMAGE_NAME.test(name))) return "invalid-payload";
  if (text.trim() === "" && images.length === 0) return "invalid-payload";
  // Send is Claude only, so these are its commands. One takes no images.
  if (isComposerCommand("claude", text)) {
    return images.length > 0 ? "invalid-payload" : { actionId, conversationKey, text, images, replaceDraft };
  }
  if (COMMAND.test(text)) return "unsupported-text";
  if (CONTROL.test(text) || LINE_CONTINUATION.test(text)) return "unsafe-text";
  try {
    assertPasteable(text);
  } catch {
    return Buffer.byteLength(text, "utf8") > MAX_PASTE_BYTES ? "text-too-long" : "unsafe-text";
  }
  return { actionId, conversationKey, text, images, replaceDraft };
}

interface StopRequest {
  actionId: string;
  conversationKey: string;
  turnStartedAt: string;
}

function readStopRequest(body: unknown): StopRequest | SendError {
  const { actionId, conversationKey, turnStartedAt } = (body ?? {}) as Record<string, unknown>;
  if (typeof actionId !== "string" || !ACTION_ID.test(actionId)) return "invalid-payload";
  if (typeof conversationKey !== "string" || conversationKey === "") return "invalid-payload";
  if (typeof turnStartedAt !== "string" || turnStartedAt === "") return "invalid-payload";
  return { actionId, conversationKey, turnStartedAt };
}

// Keeps a set of ids from growing for ever.
function remember(set: Set<string>, id: string): void {
  set.add(id);
  if (set.size > MAX_REMEMBERED_STOPS) set.delete(set.values().next().value!);
}

const turnKey = (conversationKey: string, turnStartedAt: string): string => `${conversationKey}|${turnStartedAt}`;

// What the CLI says once a turn is interrupted: the input box, its line above it and no Escape hint.
const isInterrupted = (screen: string): boolean =>
  claudeScreen(screen) === "input" && showsInterrupted(screen) && !showsInterruptHint(screen);

export function createConversationSender(deps: ConversationSenderDeps = defaultSenderDeps) {
  // Turns that already got their Escape: a second one can clear the input or open Claude's rewind.
  const stopped = new Set<string>();
  // Turns whose stop was confirmed, with the time: no hook reports them over.
  const interrupted = new Map<string, number>();

  // What stands between a stop and the Escape, or the pane to press it in.
  async function checkStop(instance: InstanceRecord, { conversationKey, turnStartedAt }: StopRequest): Promise<SendError | { pane: string }> {
    if (deps.isRestarting(instance.tmuxSession) || !deps.isReady(instance.id)) return "stop-not-running";
    const resolution: IdentityResolution = await deps.resolve(instance);
    if (resolution.status !== "resolved") return "stop-not-running";
    const { identity } = resolution;
    if (identity.conversationKey !== conversationKey) return "stop-turn-changed";
    if (identity.provider !== "claude") return "stop-unavailable";
    const flags: ConversationFlags = await deps.flags();
    if (!canRead(flags, identity.provider) || !canWrite(flags, identity.provider)) return "stop-unavailable";
    if (!claudeCanReceive(await deps.claudeVersion(identity))) return "stop-unavailable";
    const entry: AgentStateEntry | undefined = await deps.agentState(instance);
    if (entry?.state === "waiting") return "needs-terminal";
    if (entry?.state !== "working") return "stop-not-running";
    const raw: string | null = await deps.readStateFile(instance.id);
    const reported = raw === null ? null : parseAgentStateFile(raw);
    if (
      reported?.sessionId !== identity.sessionId ||
      reported.paneJobPid !== identity.paneJobPid ||
      reported.turnStartedAt !== turnStartedAt
    ) {
      return "stop-turn-changed";
    }
    if (reported.state !== "working") return "stop-not-running";
    if (await deps.paneInMode(identity.paneId)) return "needs-terminal";
    // Last, closest to the key. A turn already interrupted in Terminal reports nothing but its screen.
    const screen: string = await deps.capture(identity.paneId);
    if (claudeScreen(screen) !== "input" || !showsInterruptHint(screen) || showsInterrupted(screen)) return "stop-not-running";
    return { pane: identity.paneId };
  }

  // The receipt if nothing was pressed, else the pane to watch.
  async function press(instance: InstanceRecord, request: StopRequest): Promise<SendReceipt | { pane: string }> {
    const turn: string = turnKey(request.conversationKey, request.turnStartedAt);
    if (stopped.has(turn)) return receipt(request.actionId, "uncertain", "stop-already-requested");
    let pane: string;
    try {
      const ready = await checkStop(instance, request);
      if (typeof ready === "string") return receipt(request.actionId, "failed", ready);
      pane = ready.pane;
    } catch (error) {
      console.error(`[server] stop of ${instance.id}: a check failed (${(error as Error).name})`);
      return receipt(request.actionId, "failed", "internal");
    }
    remember(stopped, turn);
    try {
      await deps.pressKey(pane, "Escape");
    } catch (error) {
      console.error(`[server] stop of ${instance.id}: the key failed (${(error as Error).name})`);
      return receipt(request.actionId, "uncertain", "stop-unconfirmed");
    }
    return { pane };
  }

  // Confirmed only by what the CLI says: a hint that is merely gone could be a turn that just ended.
  async function confirm(instance: InstanceRecord, actionId: string, pane: string, turn: string): Promise<SendReceipt> {
    try {
      for (let look = 0; look < STOP_LOOKS; look += 1) {
        await deps.sleep(STOP_LOOK_MS);
        if (isInterrupted(await deps.capture(pane))) {
          interrupted.set(turn, deps.now());
          if (interrupted.size > MAX_REMEMBERED_STOPS) interrupted.delete(interrupted.keys().next().value!);
          return receipt(actionId, "confirmed");
        }
      }
    } catch (error) {
      console.error(`[server] stop of ${instance.id}: could not look again (${(error as Error).name})`);
    }
    return receipt(actionId, "uncertain", "stop-unconfirmed");
  }

  // What stands between the request and the keyboard, or the pane to type into.
  async function check(
    instance: InstanceRecord,
    conversationKey: string,
    extras: boolean
  ): Promise<SendError | { pane: string; idleSince: number }> {
    if (deps.isRestarting(instance.tmuxSession) || !deps.isReady(instance.id)) return "not-ready";
    const resolution: IdentityResolution = await deps.resolve(instance);
    if (resolution.status !== "resolved") return "not-ready";
    const { identity } = resolution;
    if (identity.conversationKey !== conversationKey) return "identity-changed";
    if (identity.provider !== "claude") return "send-unsupported";
    const flags: ConversationFlags = await deps.flags();
    if (!canRead(flags, identity.provider) || !canWrite(flags, identity.provider)) return "send-disabled";
    const version: string | null = await deps.claudeVersion(identity);
    if (!(extras ? claudeHasExtras(version) : claudeCanReceive(version))) return "send-unsupported";
    const entry: AgentStateEntry | undefined = await deps.agentState(instance);
    // The hook's own report too: it has to be this session and this process.
    const raw: string | null = await deps.readStateFile(instance.id);
    const reported = raw === null ? null : parseAgentStateFile(raw);
    // A turn MI stopped still reads as working: it is over while the screen still says so.
    const stoppedAt: number | undefined =
      entry?.state === "working" && reported?.state === "working" && reported.turnStartedAt !== undefined
        ? interrupted.get(turnKey(conversationKey, reported.turnStartedAt))
        : undefined;
    const ended: boolean = stoppedAt !== undefined && isInterrupted(await deps.capture(identity.paneId));
    if (entry?.state === "working" && !ended) return "busy";
    if (entry?.state === "waiting") return "needs-terminal";
    if (
      (!ended && (entry?.state !== "idle" || reported?.state !== "idle")) ||
      reported?.sessionId !== identity.sessionId ||
      reported.paneJobPid !== identity.paneJobPid
    ) {
      return "not-ready";
    }
    if (await deps.paneInMode(identity.paneId)) return "needs-terminal";
    return { pane: identity.paneId, idleSince: ended ? stoppedAt! : Date.parse(reported.updatedAt) };
  }

  async function dispatch(instance: InstanceRecord, request: SendRequest): Promise<SendReceipt> {
    const { actionId, conversationKey, text, images } = request;
    const extras: boolean = usesExtras(request);
    const attempt = { actionId, instanceId: instance.id, conversationKey, text, images };
    const answered: SendReceipt | undefined = deps.receipts.find(attempt);
    if (answered !== undefined) return answered;
    let pane: string;
    const paths: string[] = [];
    // The newest keystroke of any terminal client: a newer one before Enter means the input changed.
    let typed: number | null;
    let draft: string;
    try {
      const ready = await check(instance, conversationKey, extras);
      if (typeof ready === "string") return receipt(actionId, "failed", ready);
      for (const name of images) {
        const path: string | undefined = await deps.resolveImage(name);
        if (path === undefined) return receipt(actionId, "failed", "image-missing");
        paths.push(path);
      }
      const pasted: number | undefined = deps.lastPasteAt(instance.tmuxSession);
      if (pasted !== undefined && !(ready.idleSince > pasted) && deps.now() - pasted < SETTLE_FALLBACK_MS) {
        return receipt(actionId, "failed", "not-ready");
      }
      pane = ready.pane;
      typed = await deps.lastClientInput(instance.tmuxSession);
      if (typed !== null && Math.floor(deps.now() / 1000) - typed < MIN_CLIENT_IDLE_SECONDS) {
        return receipt(actionId, "failed", "terminal-active");
      }
      // Once, before typing: the check before Enter would find our own message in the box.
      const input: string | null = await deps.readInput(pane).catch((error: Error) => {
        console.error(`[server] send to ${instance.id}: could not read the input (${error.name})`);
        return null;
      });
      if (input === null) return receipt(actionId, "failed", "needs-terminal");
      draft = input;
      if (draft !== "") {
        const revision: string = draftRevision(conversationKey, draft);
        if (revision !== request.replaceDraft) return { ...receipt(actionId, "failed", "terminal-draft"), draft: { revision } };
      }
    } catch (error) {
      console.error(`[server] send to ${instance.id}: a check failed (${(error as Error).name})`);
      return receipt(actionId, "failed", "internal");
    }

    // Again, with no await before the reservation: the same id may have arrived for another session.
    const taken: SendReceipt | undefined = deps.receipts.find(attempt);
    if (taken !== undefined) return taken;
    if (!deps.receipts.start(attempt)) return receipt(actionId, "failed", "too-many-actions");
    try {
      const stillReady = async (): Promise<boolean> =>
        typeof (await check(instance, conversationKey, extras)) !== "string" &&
        (await deps.lastClientInput(instance.tmuxSession)) === typed;
      // After the reservation: a full store has to refuse before a draft is erased.
      const clear = (): Promise<boolean> =>
        deps.clearInput(pane, stillReady).catch((error: Error) => {
          console.error(`[server] send to ${instance.id}: clearing failed (${error.name})`);
          return false;
        });
      if (draft !== "" && !(await clear())) {
        console.error(`[server] send to ${instance.id}: the input was not cleared`);
        return deps.receipts.finish(actionId, "failed", "needs-terminal");
      }
      const { submitted, untouched } = await deps.paste(instance.tmuxSession, text, pane, stillReady, paths);
      if (submitted) return deps.receipts.finish(actionId, "dispatched");
      if (untouched) return deps.receipts.finish(actionId, "failed", "needs-terminal");
      console.error(`[server] send to ${instance.id}: pasted but not submitted`);
      return deps.receipts.finish(actionId, "uncertain", "pasted-not-submitted");
    } catch (error) {
      console.error(`[server] send to ${instance.id}: the paste failed (${(error as Error).name})`);
      return deps.receipts.finish(actionId, "uncertain", "paste-failed");
    }
  }

  return {
    // `instance` is undefined when the route found none. Never throws.
    async send(instance: InstanceRecord | undefined, body: unknown): Promise<SendReceipt> {
      const request = readRequest(body);
      // The contract wants an id even for a body that had none.
      const actionId: string = typeof request === "string" ? "invalid" : request.actionId;
      if (typeof request === "string") return receipt(actionId, "failed", request);
      if (instance === undefined) return receipt(actionId, "failed", "instance-not-found");
      return withSessionLock(instance.tmuxSession, () => dispatch(instance, request));
    },

    // One Escape for the running turn. Never throws.
    async stop(instance: InstanceRecord | undefined, body: unknown): Promise<SendReceipt> {
      const request = readStopRequest(body);
      if (typeof request === "string") return receipt("invalid", "failed", request);
      if (instance === undefined) return receipt(request.actionId, "failed", "instance-not-found");
      const pressed = await withSessionLock(instance.tmuxSession, () => press(instance, request));
      // Watched outside the lock: a stop that hangs must not hold the session.
      return "pane" in pressed
        ? confirm(instance, request.actionId, pressed.pane, turnKey(request.conversationKey, request.turnStartedAt))
        : pressed;
    },
  };
}

export const conversationSender = createConversationSender();
