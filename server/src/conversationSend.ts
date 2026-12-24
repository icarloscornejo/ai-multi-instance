// The one way the web types into an agent (docs/mi-3.0/adr-001-one-execution.md, "Sending"), a prompt
// or the one Escape that stops a turn. Every check runs under the session lock, right before typing
// (and again before Enter). Anything not positively true types nothing; a typed text is never retried.
// A message sent with `queue` may wait here: its text lives in this memory only and is never logged.
import { createHmac, randomBytes } from "node:crypto";
import { readAgentStateFile, parseAgentStateFile, type AgentStateEntry } from "./agentState";
import { claudeCommands, commandEnded } from "./claudeCommands";
import { resumable } from "./claudePanels";
import { canRead, canWrite, type ConversationFlags } from "./conversationFlags";
import { claudeCanReceive, claudeHasExtras, claudeVersionOf, defaultHistoryDeps, reportedAgentState } from "./conversationHistory";
import type { IdentityResolution, LiveIdentity } from "./conversationIdentity";
import {
  conversationReceipts,
  receipt,
  RECEIPT_WINDOW_MS,
  type ReceiptStore,
  type SendError,
  type SendReceipt,
} from "./conversationReceipts";
import { PASTED_IMAGE_NAME, resolvePastedImage } from "./pastedImages";
import { claudeScreen, isResumeQuestion, showsInterrupted, showsInterruptHint } from "./restartCommand";
import { commandRefusal, panelChoice, parseCommand, type SlashCommand } from "./slashCommands";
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
// Held messages per conversation, and how often they are looked at: the pace of an open view.
const MAX_HELD = 20;
const QUEUE_TICK_MS = 2_000;
// Why a held message can never be typed. Anything else may clear up, so it keeps waiting.
const ENDS_QUEUE = new Set<string>(["identity-changed", "send-disabled", "send-unsupported", "image-missing", "terminal-command", "opens-list"]);
const MAX_PASTE_BYTES = 4000;
const ACTION_ID = /^[A-Za-z0-9-]{8,64}$/;
const MAX_IMAGES = 5;
// How long a stop is watched for: ten looks, half a second apart.
const STOP_LOOKS = 10;
const STOP_LOOK_MS = 500;
// These start no turn: after a stop only the screen proves, nothing would report the agent idle again.
const LOCAL_COMMANDS: readonly string[] = ["/compact", "/context", "/config", "/resume"];
// How long a /resume is watched for.
const RESUME_LOOKS = 20;
const RESUME_LOOK_MS = 500;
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
  commands: (identity: LiveIdentity) => Promise<SlashCommand[]>;
  commandEnded: typeof commandEnded;
  resumable: (identity: LiveIdentity, sessionId: string) => Promise<boolean>;
  // The visible screen only, without the history `capture` reads.
  readScreen: (pane: string) => Promise<string>;
}

// Wrapped: nothing of tmux or the registry is read just by importing the routes.
const defaultSenderDeps: ConversationSenderDeps = {
  flags: () => defaultHistoryDeps.flags(),
  resolve: (instance) => defaultHistoryDeps.resolve(instance),
  agentState: (instance) => reportedAgentState(instance),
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
  commands: (identity) => claudeCommands(identity),
  commandEnded: (transcript, since) => commandEnded(transcript, since),
  resumable: (identity, sessionId) => resumable(identity, sessionId),
  readScreen: (pane) => capturePane(pane, 0),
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
  // Accepts a wait while the agent cannot take it.
  queue?: boolean;
}

interface Held {
  instance: InstanceRecord;
  request: SendRequest;
  // The reason last put in its receipt, "" for a plain wait.
  why: string;
}

// What a look at the pane found good: where to type, what, and over which draft.
interface Ready {
  pane: string;
  paths: string[];
  // The newest keystroke of any terminal client: a newer one before Enter means the input changed.
  typed: number | null;
  draft: string;
  generation: string;
}

// The last command typed into a tmux session, to know when it is over.
interface Ran {
  name: string;
  conversationKey: string;
  generation: string;
  at: number;
  // When a /resume was seen over, in the opened conversation or back in the same one.
  settledAt?: number;
}

// Needs a CLI new enough for them (claudeHasExtras).
const usesExtras = ({ text, images }: SendRequest): boolean => images.length > 0 || parseCommand(text) !== undefined;

// The request, or the code that refuses it.
function readRequest(body: unknown): SendRequest | SendError {
  const { actionId, conversationKey, text, images = [], replaceDraft, queue } = (body ?? {}) as Record<string, unknown>;
  if (queue !== undefined && typeof queue !== "boolean") return "invalid-payload";
  if (typeof actionId !== "string" || !ACTION_ID.test(actionId)) return "invalid-payload";
  if (typeof conversationKey !== "string" || conversationKey === "") return "invalid-payload";
  if (typeof text !== "string") return "invalid-payload";
  if (replaceDraft !== undefined && typeof replaceDraft !== "string") return "invalid-payload";
  if (!Array.isArray(images) || images.length > MAX_IMAGES) return "invalid-payload";
  if (!images.every((name): name is string => typeof name === "string" && PASTED_IMAGE_NAME.test(name))) return "invalid-payload";
  if (text.trim() === "" && images.length === 0) return "invalid-payload";
  // What no list can allow is refused here; which command this session runs is for `check`.
  const command: boolean = parseCommand(text) !== undefined;
  const refused = commandRefusal(text, []);
  if (refused === "shell-line" || refused === "closes-agent") return refused;
  if (!command && text.trimStart().startsWith("/")) return "unsupported-text";
  if (command && images.length > 0) return "invalid-payload";
  if (CONTROL.test(text) || LINE_CONTINUATION.test(text)) return "unsafe-text";
  try {
    assertPasteable(text);
  } catch {
    return Buffer.byteLength(text, "utf8") > MAX_PASTE_BYTES ? "text-too-long" : "unsafe-text";
  }
  // A choice of a panel is for what is on screen now: it never waits, also when typed by hand.
  return { actionId, conversationKey, text, images, replaceDraft, queue: panelChoice(text) ? false : queue };
}

// What Stop and withdraw name: an action of one conversation.
interface Target {
  actionId: string;
  conversationKey: string;
}

interface StopRequest extends Target {
  turnStartedAt: string;
}

function readTarget(body: unknown): Target | SendError {
  const { actionId, conversationKey } = (body ?? {}) as Record<string, unknown>;
  if (typeof actionId !== "string" || !ACTION_ID.test(actionId)) return "invalid-payload";
  if (typeof conversationKey !== "string" || conversationKey === "") return "invalid-payload";
  return { actionId, conversationKey };
}

function readStopRequest(body: unknown): StopRequest | SendError {
  const target = readTarget(body);
  if (typeof target === "string") return target;
  const { turnStartedAt } = body as Record<string, unknown>;
  if (typeof turnStartedAt !== "string" || turnStartedAt === "") return "invalid-payload";
  return { ...target, turnStartedAt };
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

// `tickMs` 0: no timer, the caller drains.
export function createConversationSender(deps: ConversationSenderDeps = defaultSenderDeps, tickMs: number = 0) {
  // Turns that already got their Escape: a second one can clear the input or open Claude's rewind.
  const stopped = new Set<string>();
  // Turns whose stop was confirmed, with the time: no hook reports them over.
  const interrupted = new Map<string, number>();
  // Held messages by conversation key, oldest first. A key in here has at least one.
  const held = new Map<string, Held[]>();
  const serving = new Set<string>();
  // Conversations a /clear ended, with the time, and the last command typed per tmux session.
  const cleared = new Map<string, number>();
  const ran = new Map<string, Ran>();
  let timer: NodeJS.Timeout | undefined;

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
    // Before the key: the idle it causes must not type what waited for this turn.
    end(request.conversationKey, "turn-stopped");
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
    request: SendRequest
  ): Promise<SendError | { pane: string; idleSince: number; transcript: string | null; generation: string }> {
    const { conversationKey, text } = request;
    if (deps.isRestarting(instance.tmuxSession) || !deps.isReady(instance.id)) return "not-ready";
    const resolution: IdentityResolution = await deps.resolve(instance);
    if (resolution.status !== "resolved") return "not-ready";
    const { identity } = resolution;
    if (identity.conversationKey !== conversationKey) return "identity-changed";
    if (identity.provider !== "claude") return "send-unsupported";
    const flags: ConversationFlags = await deps.flags();
    if (!canRead(flags, identity.provider) || !canWrite(flags, identity.provider)) return "send-disabled";
    const version: string | null = await deps.claudeVersion(identity);
    if (!(usesExtras(request) ? claudeHasExtras(version) : claudeCanReceive(version))) return "send-unsupported";
    // Before the state: a command that will never run does not wait in the queue.
    const command: string | undefined = parseCommand(text)?.name;
    if (command !== undefined) {
      const refused = commandRefusal(text, await deps.commands(identity));
      if (refused !== undefined) return refused;
      const choice = panelChoice(text);
      if (choice?.kind === "resume" && !(await deps.resumable(identity, choice.sessionId))) return "resume-unavailable";
    }
    const entry: AgentStateEntry | undefined = await deps.agentState(instance);
    // The hook's own report too: it has to be this session and this process.
    const raw: string | null = await deps.readStateFile(instance.id);
    const reported = raw === null ? null : parseAgentStateFile(raw);
    // The key a /clear ended may still resolve: only its session, seen again since, opens it.
    const clearedAt: number | undefined = cleared.get(conversationKey);
    if (clearedAt !== undefined) {
      if (!(reported?.sessionId === identity.sessionId && Date.parse(reported.since ?? "") > clearedAt)) return "identity-changed";
      cleared.delete(conversationKey);
    }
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
    if (ended && command !== undefined && LOCAL_COMMANDS.includes(command)) return "not-ready";
    return {
      pane: identity.paneId,
      idleSince: ended ? stoppedAt! : Date.parse(reported.updatedAt),
      transcript: identity.transcript,
      generation: identity.generation,
    };
  }

  // Whether the agent is still busy with what was typed last. A /compact writes no newer idle worth
  // trusting, so only its output (or the receipt window) releases it.
  async function settling(
    { tmuxSession }: InstanceRecord,
    conversationKey: string,
    { idleSince, transcript, generation }: { idleSince: number; transcript: string | null; generation: string }
  ): Promise<boolean> {
    const last: Ran | undefined = ran.get(tmuxSession);
    // A new conversation forgets it, unless it is the one the /clear or the /resume opened.
    const opened: boolean = last !== undefined && (last.name === "/clear" || last.settledAt !== undefined) && last.generation === generation;
    if (last && last.conversationKey !== conversationKey && !opened) ran.delete(tmuxSession);
    const command: Ran | undefined = ran.get(tmuxSession);
    const ended = async (since: number): Promise<boolean> => transcript !== null && (await deps.commandEnded(transcript, since));
    if (command?.name === "/compact" && deps.now() - command.at < RECEIPT_WINDOW_MS) {
      if (!(await ended(command.at))) return true;
      ran.delete(tmuxSession);
      return false;
    }
    const pasted: number | undefined = deps.lastPasteAt(tmuxSession);
    if (pasted === undefined || idleSince > pasted || deps.now() - pasted >= SETTLE_FALLBACK_MS) return false;
    if (command?.settledAt !== undefined && pasted <= command.settledAt) return false;
    return !(command && (await ended(pasted)));
  }

  // Everything checked before typing: the refusal, or where and over what to type.
  async function look(instance: InstanceRecord, request: SendRequest): Promise<SendReceipt | Ready> {
    const { actionId, conversationKey, images } = request;
    const paths: string[] = [];
    try {
      const ready = await check(instance, request);
      if (typeof ready === "string") return receipt(actionId, "failed", ready);
      for (const name of images) {
        const path: string | undefined = await deps.resolveImage(name);
        if (path === undefined) return receipt(actionId, "failed", "image-missing");
        paths.push(path);
      }
      if (await settling(instance, conversationKey, ready)) {
        // One that can wait is waiting for that turn, not failing a check.
        return receipt(actionId, "failed", request.queue ? "busy" : "not-ready");
      }
      const pane: string = ready.pane;
      const typed: number | null = await deps.lastClientInput(instance.tmuxSession);
      if (typed !== null && Math.floor(deps.now() / 1000) - typed < MIN_CLIENT_IDLE_SECONDS) {
        return receipt(actionId, "failed", "terminal-active");
      }
      // Once, before typing: the check before Enter would find our own message in the box.
      const draft: string | null = await deps.readInput(pane).catch((error: Error) => {
        console.error(`[server] send to ${instance.id}: could not read the input (${error.name})`);
        return null;
      });
      if (draft === null) return receipt(actionId, "failed", "needs-terminal");
      if (draft !== "") {
        const revision: string = draftRevision(conversationKey, draft);
        if (revision !== request.replaceDraft) return { ...receipt(actionId, "failed", "terminal-draft"), draft: { revision } };
      }
      return { pane, paths, typed, draft, generation: ready.generation };
    } catch (error) {
      console.error(`[server] send to ${instance.id}: a check failed (${(error as Error).name})`);
      return receipt(actionId, "failed", "internal");
    }
  }

  // What a submitted /resume came to. Confirmed only by the pane running the chosen session; the one
  // key it may press is Escape, on the question it knows and with no client typing since.
  async function watchResume(
    instance: InstanceRecord,
    { actionId, conversationKey }: SendRequest,
    sessionId: string,
    { pane, typed }: Ready
  ): Promise<SendReceipt> {
    const at: number = deps.now();
    const over = (): void => {
      const last: Ran | undefined = ran.get(instance.tmuxSession);
      if (last) last.settledAt = deps.now();
    };
    let asked = false;
    try {
      for (let look = 0; look < RESUME_LOOKS; look += 1) {
        await deps.sleep(RESUME_LOOK_MS);
        const resolution: IdentityResolution = await deps.resolve(instance);
        if (resolution.status !== "resolved") continue;
        if (resolution.identity.sessionId === sessionId) {
          over();
          return deps.receipts.finish(actionId, "confirmed");
        }
        if (resolution.identity.conversationKey !== conversationKey) break;
        if (!asked && isResumeQuestion(await deps.readScreen(pane))) {
          if ((await deps.lastClientInput(instance.tmuxSession)) !== typed) break;
          asked = true;
          await deps.pressKey(pane, "Escape");
          continue;
        }
        const back: boolean = (await deps.readInput(pane).catch(() => null)) === "";
        const { transcript } = resolution.identity;
        if (back && (asked || (transcript !== null && (await deps.commandEnded(transcript, at))))) {
          over();
          return deps.receipts.finish(actionId, "failed", asked ? "resume-asked" : "resume-refused");
        }
      }
    } catch (error) {
      console.error(`[server] send to ${instance.id}: could not watch the resume (${(error as Error).name})`);
    }
    return deps.receipts.finish(actionId, "uncertain", "resume-unconfirmed");
  }

  // Types a message whose receipt is already reserved, once.
  async function type(instance: InstanceRecord, request: SendRequest, ready: Ready): Promise<SendReceipt> {
    const { actionId, conversationKey, text } = request;
    const { pane, paths, typed, draft } = ready;
    try {
      const stillReady = async (): Promise<boolean> =>
        typeof (await check(instance, request)) !== "string" &&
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
      const name: string | undefined = parseCommand(text)?.name;
      if (name !== undefined) {
        ran.set(instance.tmuxSession, { name, conversationKey, generation: ready.generation, at: deps.now() });
      }
      if (name === "/clear") deps.receipts.clears(actionId, ready.generation);
      const choice = panelChoice(text);
      if (choice?.kind === "resume") deps.receipts.watched(actionId);
      const { submitted, untouched } = await deps.paste(instance.tmuxSession, text, pane, stillReady, paths);
      // Once the text may be in the pane: Enter in Terminal would still run it.
      if (name === "/clear" && !untouched) close(conversationKey);
      if (submitted && choice?.kind === "resume") return await watchResume(instance, request, choice.sessionId, ready);
      if (submitted) return deps.receipts.finish(actionId, "dispatched");
      if (untouched) return deps.receipts.finish(actionId, "failed", "needs-terminal");
      console.error(`[server] send to ${instance.id}: pasted but not submitted`);
      return deps.receipts.finish(actionId, "uncertain", "pasted-not-submitted");
    } catch (error) {
      console.error(`[server] send to ${instance.id}: the paste failed (${(error as Error).name})`);
      // No Enter was sent: no /compact to wait for. A /clear may still sit in the input.
      const name: string | undefined = parseCommand(text)?.name;
      if (name === "/compact") ran.delete(instance.tmuxSession);
      if (name === "/clear") close(conversationKey);
      return deps.receipts.finish(actionId, "uncertain", "paste-failed");
    }
  }

  const attemptOf = (instance: InstanceRecord, { actionId, conversationKey, text, images }: SendRequest) => ({
    actionId,
    instanceId: instance.id,
    conversationKey,
    text,
    images,
  });

  async function dispatch(instance: InstanceRecord, request: SendRequest): Promise<SendReceipt> {
    const { actionId, conversationKey } = request;
    const attempt = attemptOf(instance, request);
    const answered: SendReceipt | undefined = deps.receipts.find(attempt);
    if (answered !== undefined) {
      // The answer to the draft a held message stopped at.
      const waiting = held.get(conversationKey)?.find((each) => each.request.actionId === actionId);
      if (answered.state === "queued" && waiting && request.replaceDraft !== undefined) {
        waiting.request = { ...waiting.request, replaceDraft: request.replaceDraft };
      }
      return answered;
    }
    const ready = await look(instance, request);
    // From here to the reservation there is no await: the same id may have arrived for another session.
    const taken: SendReceipt | undefined = deps.receipts.find(attempt);
    if (taken !== undefined) return taken;
    const refusal: SendReceipt | undefined = "pane" in ready ? undefined : ready;
    const code: string = refusal?.error?.code ?? "";
    const first: Held | undefined = held.get(conversationKey)?.[0];
    // A key names one session's conversation: another one never joins its queue.
    if (first && first.instance.id !== instance.id) return receipt(actionId, "failed", "identity-changed");
    const behind: boolean = first !== undefined;
    if (request.queue && (code === "busy" || code === "needs-terminal" || (behind && !ENDS_QUEUE.has(code)))) {
      return hold(instance, request, refusal);
    }
    if (!("pane" in ready)) return ready;
    // A new message never passes a held one.
    if (behind) return receipt(actionId, "failed", "busy");
    if (!deps.receipts.start(attempt)) return receipt(actionId, "failed", "too-many-actions");
    return type(instance, request, ready);
  }

  // No await in here: it joins the queue in the same step that found it.
  function hold(instance: InstanceRecord, request: SendRequest, refusal: SendReceipt | undefined): SendReceipt {
    const queue: Held[] = held.get(request.conversationKey) ?? [];
    if (queue.length >= MAX_HELD) return receipt(request.actionId, "failed", "queue-full");
    const attempt = attemptOf(instance, request);
    if (!deps.receipts.start(attempt, "queued")) return receipt(request.actionId, "failed", "too-many-actions");
    const item: Held = { instance, request, why: "" };
    held.set(request.conversationKey, [...queue, item]);
    // Only the head says what it waits for.
    if (queue.length === 0 && refusal) wait(item, refusal);
    if (tickMs > 0 && timer === undefined) timer = setInterval(() => void drain(), tickMs).unref();
    return deps.receipts.find(attempt)!;
  }

  // Puts the head's reason in its receipt, once per reason: each change goes out on the live stream.
  function wait(head: Held, refusal: SendReceipt): void {
    const code: string | undefined = refusal.error?.code;
    const why: string = code === "busy" ? "" : `${code}|${refusal.draft?.revision ?? ""}`;
    if (why === head.why) return;
    head.why = why;
    const { actionId } = head.request;
    deps.receipts.advance(actionId, why ? { ...refusal, state: "queued" } : receipt(actionId, "queued"));
  }

  function remove(conversationKey: string, index: number): void {
    const queue: Held[] = held.get(conversationKey)!;
    queue.splice(index, 1);
    if (queue.length === 0) held.delete(conversationKey);
  }

  // Nothing held is typed any more. `first` is what the head says when its reason differs.
  function end(conversationKey: string, code: SendError, first?: SendReceipt): void {
    const queue: Held[] = held.get(conversationKey) ?? [];
    held.delete(conversationKey);
    queue.forEach(({ request: { actionId } }, index) => {
      deps.receipts.advance(actionId, index === 0 && first ? first : receipt(actionId, "failed", code));
    });
  }

  // A /clear ends the conversation: nothing more is typed for this key.
  function close(conversationKey: string): void {
    cleared.set(conversationKey, deps.now());
    if (cleared.size > MAX_REMEMBERED_STOPS) cleared.delete(cleared.keys().next().value!);
    end(conversationKey, "identity-changed");
  }

  // The last receipt of a head that can never be typed, or undefined while it may still be.
  async function lastWord(instance: InstanceRecord, refusal: SendReceipt): Promise<SendReceipt | undefined> {
    const code: string = refusal.error?.code ?? "";
    if (ENDS_QUEUE.has(code)) return refusal;
    if (code !== "not-ready" || deps.isRestarting(instance.tmuxSession)) return undefined;
    // No agent left: the conversation never comes back under this key.
    const { status } = await deps.resolve(instance);
    return status === "no-agent" ? receipt(refusal.actionId, "failed", "identity-changed") : undefined;
  }

  // One look at the head of a queue, under the session lock, and at most one message typed.
  async function serve(conversationKey: string, instance: InstanceRecord): Promise<void> {
    await withSessionLock(instance.tmuxSession, async () => {
      const head: Held | undefined = held.get(conversationKey)?.[0];
      if (head === undefined) return;
      const ready = await look(head.instance, head.request);
      const last: SendReceipt | undefined = "pane" in ready ? undefined : await lastWord(head.instance, ready);
      // Taken back while MI looked: the next pass looks at what is there then.
      if (held.get(conversationKey)?.[0] !== head) return;
      if (!("pane" in ready)) return last ? end(conversationKey, "queue-stopped", last) : wait(head, ready);
      // Claimed with no await since the check above, and before the first key: a withdraw loses from here.
      const { actionId } = head.request;
      if (!deps.receipts.advance(actionId, receipt(actionId, "pending"))) return;
      remove(conversationKey, 0);
      const { state } = await type(head.instance, head.request, ready);
      if (state !== "dispatched" && state !== "confirmed") end(conversationKey, "queue-stopped");
    });
  }

  // Each conversation on its own: one that is slow or locked holds back no other.
  async function drain(): Promise<void> {
    await Promise.all(
      [...held].map(async ([conversationKey, [{ instance }]]) => {
        if (serving.has(conversationKey)) return;
        serving.add(conversationKey);
        try {
          await serve(conversationKey, instance);
        } catch (error) {
          console.error(`[server] queue of ${instance.id}: a pass failed (${(error as Error).name})`);
        } finally {
          serving.delete(conversationKey);
        }
      })
    );
    if (held.size === 0) {
      clearInterval(timer);
      timer = undefined;
    }
  }

  return {
    drain,

    // Takes no session lock: a paste holds it for seconds, and this must win or lose at once.
    async withdraw(instance: InstanceRecord | undefined, body: unknown): Promise<SendReceipt> {
      const target = readTarget(body);
      if (typeof target === "string") return receipt("invalid", "failed", target);
      const { actionId, conversationKey } = target;
      if (instance === undefined) return receipt(actionId, "failed", "instance-not-found");
      const index: number =
        held.get(conversationKey)?.findIndex((each) => each.request.actionId === actionId && each.instance.id === instance.id) ?? -1;
      if (index >= 0) {
        remove(conversationKey, index);
        deps.receipts.advance(actionId, receipt(actionId, "withdrawn"));
      }
      // Unknown is not "never typed": MI cannot say that.
      return deps.receipts.list(instance.id).find((each) => each.actionId === actionId) ?? receipt(actionId, "uncertain", "unconfirmed");
    },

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

export const conversationSender = createConversationSender(defaultSenderDeps, QUEUE_TICK_MS);
