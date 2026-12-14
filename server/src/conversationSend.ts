// The one way the web types into an agent (docs/mi-3.0/adr-001-one-execution.md, "Sending"), a prompt
// or the one Escape that stops a turn. Every check runs under the session lock, right before typing
// (and again before Enter). Anything not positively true types nothing; nothing is ever retried, and
// the text is never logged.
import { readAgentStateFile, parseAgentStateFile, type AgentStateEntry } from "./agentState";
import { CONVERSATION_SCHEMA_VERSION } from "./conversationContract";
import type { ConversationMessage } from "./conversationContract";
import { canRead, canWrite, type ConversationFlags } from "./conversationFlags";
import { claudeCanReceive, claudeVersionOf, defaultHistoryDeps } from "./conversationHistory";
import type { IdentityResolution, LiveIdentity } from "./conversationIdentity";
import { claudeScreen, showsInterrupted, showsInterruptHint } from "./restartCommand";
import { withSessionLock } from "./sessionLock";
import { isRestartInProgress } from "./sessionRestart";
import { assertPasteable, capturePane, isPaneInMode, lastPasteAt, pasteToSession, sendKeyToPane } from "./tmux";
import type { InstanceRecord } from "./types";

// Right after a paste the agent can still read as idle: only an idle written since then counts.
const SETTLE_FALLBACK_MS = 30_000;
const MAX_REMEMBERED_ACTIONS = 1000;
const MAX_PASTE_BYTES = 4000;
const ACTION_ID = /^[A-Za-z0-9-]{8,64}$/;
// How long a stop is watched for: ten looks, half a second apart.
const STOP_LOOKS = 10;
const STOP_LOOK_MS = 500;
// Claude runs "!" as a shell command and "/" as one of its own, and leaves on these bare words.
const COMMAND = /^\s*[!/]|^\s*(exit|quit|:q|:wq)\s*$/;
// Enter after a backslash is a new line, not a send.
const LINE_CONTINUATION = /\\\s*$/;
// Everything but tab and newline: a terminal program can act on any of them.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;

export type SendReceipt = Extract<ConversationMessage, { type: "receipt" }>;

// [message, retryable]. A client shows the message as is.
const ERRORS = {
  "invalid-payload": ["That message could not be read.", false],
  "unsupported-text": ["Commands (starting with ! or /, or exit and quit) can only be typed in the Terminal view.", false],
  "unsafe-text": ["The message has characters MI cannot type safely, or ends in a semicolon or a backslash.", false],
  "text-too-long": ["The message is too long to send from here (4000 bytes).", false],
  "instance-not-found": ["This session no longer exists.", false],
  "send-disabled": ["Sending is turned off.", false],
  "send-unsupported": ["MI cannot send to this agent or version. Use the Terminal view.", false],
  "identity-changed": ["The conversation changed. Check it before sending again.", true],
  "not-ready": ["MI cannot confirm the agent is ready. Try again, or use the Terminal view.", true],
  busy: ["The agent is working. Send when it finishes.", true],
  "needs-terminal": ["The terminal needs you first.", true],
  "duplicate-action": ["This message was already handled. Check the terminal before sending it again.", false],
  "paste-failed": ["MI could not tell whether the text reached the terminal. Check it before sending again.", false],
  "pasted-not-submitted": ["The text is in the terminal but was not submitted. Check it before sending again.", false],
  internal: ["MI could not check this session.", true],
  "stop-unavailable": ["MI cannot stop this agent from here. Use the Terminal view.", false],
  "stop-not-running": ["MI cannot confirm a turn is running. Check the terminal.", true],
  "stop-turn-changed": ["Another turn or conversation is running now. Check it before stopping.", true],
  "stop-already-requested": ["Stop was already pressed for this turn. Check the terminal.", false],
  "stop-unconfirmed": ["The agent did not say it stopped. Check the terminal: it may still be running.", false],
} as const satisfies Record<string, readonly [string, boolean]>;

type SendError = keyof typeof ERRORS;

function receipt(actionId: string, state: SendReceipt["state"], code?: SendError): SendReceipt {
  return {
    schemaVersion: CONVERSATION_SCHEMA_VERSION,
    type: "receipt",
    actionId,
    state,
    ...(code && { error: { code, message: ERRORS[code][0], retryable: ERRORS[code][1] } }),
  };
}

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
  paste: typeof pasteToSession;
  now: () => number;
  capture: (pane: string) => Promise<string>;
  pressKey: (pane: string, key: "Escape") => Promise<void>;
  sleep: (ms: number) => Promise<void>;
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
  paste: (...parameters) => pasteToSession(...parameters),
  now: () => Date.now(),
  capture: (pane) => capturePane(pane, 100),
  pressKey: (pane, key) => sendKeyToPane(pane, key),
  sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
};

interface SendRequest {
  actionId: string;
  conversationKey: string;
  text: string;
}

// The request, or the code that refuses it.
function readRequest(body: unknown): SendRequest | SendError {
  const { actionId, conversationKey, text } = (body ?? {}) as Record<string, unknown>;
  if (typeof actionId !== "string" || !ACTION_ID.test(actionId)) return "invalid-payload";
  if (typeof conversationKey !== "string" || conversationKey === "") return "invalid-payload";
  if (typeof text !== "string" || text.trim() === "") return "invalid-payload";
  if (COMMAND.test(text)) return "unsupported-text";
  if (CONTROL.test(text) || LINE_CONTINUATION.test(text)) return "unsafe-text";
  try {
    assertPasteable(text);
  } catch {
    return Buffer.byteLength(text, "utf8") > MAX_PASTE_BYTES ? "text-too-long" : "unsafe-text";
  }
  return { actionId, conversationKey, text };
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
  if (set.size > MAX_REMEMBERED_ACTIONS) set.delete(set.values().next().value!);
}

export function createConversationSender(deps: ConversationSenderDeps = defaultSenderDeps) {
  // ponytail: in memory and ids only; replaying the first receipt and a lifetime are MI-90.
  const handled = new Set<string>();
  // Turns that already got their Escape: a second one can clear the input or open Claude's rewind.
  const stopped = new Set<string>();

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
    const turn: string = `${request.conversationKey}|${request.turnStartedAt}`;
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
  async function confirm(instance: InstanceRecord, actionId: string, pane: string): Promise<SendReceipt> {
    try {
      for (let look = 0; look < STOP_LOOKS; look += 1) {
        await deps.sleep(STOP_LOOK_MS);
        const screen: string = await deps.capture(pane);
        if (claudeScreen(screen) === "input" && showsInterrupted(screen) && !showsInterruptHint(screen)) {
          return receipt(actionId, "confirmed");
        }
      }
    } catch (error) {
      console.error(`[server] stop of ${instance.id}: could not look again (${(error as Error).name})`);
    }
    return receipt(actionId, "uncertain", "stop-unconfirmed");
  }

  // What stands between the request and the keyboard, or the pane to type into.
  async function check(instance: InstanceRecord, conversationKey: string): Promise<SendError | { pane: string; idleSince: number }> {
    if (deps.isRestarting(instance.tmuxSession) || !deps.isReady(instance.id)) return "not-ready";
    const resolution: IdentityResolution = await deps.resolve(instance);
    if (resolution.status !== "resolved") return "not-ready";
    const { identity } = resolution;
    if (identity.conversationKey !== conversationKey) return "identity-changed";
    if (identity.provider !== "claude") return "send-unsupported";
    const flags: ConversationFlags = await deps.flags();
    if (!canRead(flags, identity.provider) || !canWrite(flags, identity.provider)) return "send-disabled";
    if (!claudeCanReceive(await deps.claudeVersion(identity))) return "send-unsupported";
    const entry: AgentStateEntry | undefined = await deps.agentState(instance);
    if (entry?.state === "working") return "busy";
    if (entry?.state === "waiting") return "needs-terminal";
    // The hook's own report too: it has to be this session and this process.
    const raw: string | null = await deps.readStateFile(instance.id);
    const reported = raw === null ? null : parseAgentStateFile(raw);
    if (
      entry?.state !== "idle" ||
      reported?.state !== "idle" ||
      reported.sessionId !== identity.sessionId ||
      reported.paneJobPid !== identity.paneJobPid
    ) {
      return "not-ready";
    }
    if (await deps.paneInMode(identity.paneId)) return "needs-terminal";
    return { pane: identity.paneId, idleSince: Date.parse(reported.updatedAt) };
  }

  async function dispatch(instance: InstanceRecord, { actionId, conversationKey, text }: SendRequest): Promise<SendReceipt> {
    // Not a failure: the first attempt may have typed it.
    if (handled.has(actionId)) return receipt(actionId, "uncertain", "duplicate-action");
    let pane: string;
    try {
      const ready = await check(instance, conversationKey);
      if (typeof ready === "string") return receipt(actionId, "failed", ready);
      const pasted: number | undefined = deps.lastPasteAt(instance.tmuxSession);
      if (pasted !== undefined && !(ready.idleSince > pasted) && deps.now() - pasted < SETTLE_FALLBACK_MS) {
        return receipt(actionId, "failed", "not-ready");
      }
      pane = ready.pane;
    } catch (error) {
      console.error(`[server] send to ${instance.id}: a check failed (${(error as Error).name})`);
      return receipt(actionId, "failed", "internal");
    }

    remember(handled, actionId);
    try {
      const stillReady = async (): Promise<boolean> => typeof (await check(instance, conversationKey)) !== "string";
      const { submitted } = await deps.paste(instance.tmuxSession, text, pane, stillReady);
      if (submitted) return receipt(actionId, "dispatched");
      console.error(`[server] send to ${instance.id}: pasted but not submitted`);
      return receipt(actionId, "uncertain", "pasted-not-submitted");
    } catch (error) {
      console.error(`[server] send to ${instance.id}: the paste failed (${(error as Error).name})`);
      return receipt(actionId, "uncertain", "paste-failed");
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
      return "pane" in pressed ? confirm(instance, request.actionId, pressed.pane) : pressed;
    },
  };
}

export const conversationSender = createConversationSender();
