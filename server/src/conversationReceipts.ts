// What became of each send, by action id (docs/mi-3.0/adr-001-one-execution.md, "Receipts"). In
// memory, hashes only: no message text is kept, and a restart forgets everything.
import { createHash } from "node:crypto";
import { CONVERSATION_SCHEMA_VERSION } from "./conversationContract";
import type { ConversationEvent, ConversationMessage } from "./conversationContract";
import { sentText } from "./sentText";
import { COMMAND_REFUSALS } from "./slashCommands";

export type SendReceipt = Extract<ConversationMessage, { type: "receipt" }>;

// How long a dispatched text may take to show in the transcript, and how long an ended receipt is kept.
export const RECEIPT_WINDOW_MS = 10 * 60_000;
// An id is never dropped inside its window, which would let it type twice: a full store refuses.
const MAX_RECEIPTS = 1000;

// [message, retryable]. A client shows the message as is.
const ERRORS = {
  "invalid-payload": ["That message could not be read.", false],
  "unsupported-text": ["This command (or !, exit, quit) can only be typed in the Terminal view.", false],
  "unsafe-text": ["The message has characters MI cannot type safely, or ends in a semicolon or a backslash.", false],
  "text-too-long": ["The message is too long to send from here (4000 bytes).", false],
  "instance-not-found": ["This session no longer exists.", false],
  "send-disabled": ["Sending is turned off.", false],
  "send-unsupported": ["MI cannot send to this agent or version. Use the Terminal view.", false],
  "identity-changed": ["The conversation changed. Check it before sending again.", true],
  "not-ready": ["MI cannot confirm the agent is ready. Try again, or use the Terminal view.", true],
  busy: ["The agent is working. Send when it finishes.", true],
  "needs-terminal": ["The terminal needs you first.", true],
  "terminal-draft": ["The terminal input holds text that was not sent. Send it or clear it there, then try again.", true],
  "terminal-active": ["Someone is typing in the terminal. Check it, then try again.", true],
  "action-conflict": ["That action id was already used for another message.", false],
  "too-many-actions": ["Too many messages were sent in the last minutes. Try again later.", true],
  "image-missing": ["An attached image is no longer on the server. Send again.", true],
  "paste-failed": ["MI could not tell whether the text reached the terminal. Check it before sending again.", false],
  "pasted-not-submitted": ["All or part of the message is in the terminal but was not submitted. Check it before sending again.", false],
  unconfirmed: ["MI could not confirm the message reached the conversation. Check it before sending again.", false],
  internal: ["MI could not check this session.", true],
  "stop-unavailable": ["MI cannot stop this agent from here. Use the Terminal view.", false],
  "stop-not-running": ["MI cannot confirm a turn is running. Check the terminal.", true],
  "stop-turn-changed": ["Another turn or conversation is running now. Check it before stopping.", true],
  "stop-already-requested": ["Stop was already pressed for this turn. Check the terminal.", false],
  "stop-unconfirmed": ["The agent did not say it stopped. Check the terminal: it may still be running.", false],
  "queue-full": ["MI already holds 20 messages for this conversation. Wait for one to be sent, or take one back.", true],
  "queue-stopped": ["A message before this one could not be sent, so this one was not typed.", true],
  "turn-stopped": ["The turn was stopped before this message was typed.", true],
  "shell-line": [COMMAND_REFUSALS["shell-line"], false],
  "closes-agent": [COMMAND_REFUSALS["closes-agent"], false],
  "terminal-command": [COMMAND_REFUSALS["terminal-command"], false],
  "opens-list": [COMMAND_REFUSALS["opens-list"], false],
  "resume-unavailable": ["That conversation cannot be resumed from here any more.", false],
  "resume-asked": ["Claude asks how to resume that conversation. MI cancelled; resume it in the Terminal view.", false],
  "resume-refused": ["Claude did not resume that conversation. Check the Terminal view.", false],
  "resume-unconfirmed": ["MI could not confirm the conversation was resumed. Check the Terminal view.", false],
} as const satisfies Record<string, readonly [string, boolean]>;

export type SendError = keyof typeof ERRORS;

export function receipt(actionId: string, state: SendReceipt["state"], code?: SendError): SendReceipt {
  return {
    schemaVersion: CONVERSATION_SCHEMA_VERSION,
    type: "receipt",
    actionId,
    state,
    ...(code && { error: { code, message: ERRORS[code][0], retryable: ERRORS[code][1] } }),
  };
}

export interface SendAttempt {
  actionId: string;
  instanceId: string;
  conversationKey: string;
  text: string;
  images?: readonly string[];
}

interface Entry {
  instanceId: string;
  conversationKey: string;
  // The whole payload, to tell a repeat from a reuse of the id.
  fingerprint: string;
  textHash: string;
  images: number;
  startedAt: number;
  // When it stopped being pending or dispatched.
  endedAt?: number;
  receipt: SendReceipt;
  // Set on a /clear: the process it was typed into.
  clears?: string;
  // A /resume: only the watch that looks at the pane settles it.
  watched?: true;
}

const hash = (value: string): string => createHash("sha256").update(value).digest("hex");
const fingerprintOf = ({ instanceId, conversationKey, text, images = [] }: SendAttempt): string =>
  hash(JSON.stringify([instanceId, conversationKey, text, images]));
const open = ({ receipt: { state } }: Entry): boolean => state === "pending" || state === "dispatched";

export function createReceiptStore(now: () => number = Date.now) {
  const entries = new Map<string, Entry>();

  function settle(entry: Entry, next: SendReceipt): void {
    entry.receipt = next;
    // A held message has not ended, however long it waits.
    entry.endedAt = next.state === "dispatched" || next.state === "queued" || next.state === "pending" ? undefined : now();
  }

  const giveUp = (entry: Entry): void => settle(entry, receipt(entry.receipt.actionId, "uncertain", "unconfirmed"));

  // Lazy: every read and write goes through here first.
  function current(): Map<string, Entry> {
    for (const [actionId, entry] of entries) {
      if (entry.receipt.state === "dispatched" && now() - entry.startedAt >= RECEIPT_WINDOW_MS) {
        giveUp(entry);
        // It ended when the window did, not when someone next looked.
        entry.endedAt = entry.startedAt + RECEIPT_WINDOW_MS;
      }
      if (entry.endedAt !== undefined && now() - entry.endedAt >= RECEIPT_WINDOW_MS) entries.delete(actionId);
    }
    return entries;
  }

  return {
    // The receipt already answering for this id, or the refusal of another payload under it.
    find(attempt: SendAttempt): SendReceipt | undefined {
      const entry: Entry | undefined = current().get(attempt.actionId);
      if (entry === undefined) return undefined;
      return entry.fingerprint === fingerprintOf(attempt) ? entry.receipt : receipt(attempt.actionId, "failed", "action-conflict");
    },

    // Right before the text is typed, or when it starts to wait. false: full.
    start(attempt: SendAttempt, state: "pending" | "queued" = "pending"): boolean {
      if (current().size >= MAX_RECEIPTS) return false;
      entries.set(attempt.actionId, {
        instanceId: attempt.instanceId,
        conversationKey: attempt.conversationKey,
        fingerprint: fingerprintOf(attempt),
        textHash: hash(attempt.text.trim()),
        images: attempt.images?.length ?? 0,
        startedAt: now(),
        receipt: receipt(attempt.actionId, state),
      });
      return true;
    },

    // A held message changes only while it is held: false once it was typed or taken back.
    advance(actionId: string, next: SendReceipt): boolean {
      const entry: Entry | undefined = entries.get(actionId);
      if (entry?.receipt.state !== "queued") return false;
      // The window and the transcript match count from the typing, not from the wait.
      if (next.state === "pending") entry.startedAt = now();
      settle(entry, next);
      return true;
    },

    // What typing it came to. The transcript may have confirmed it first.
    finish(actionId: string, state: SendReceipt["state"], code?: SendError): SendReceipt {
      const entry: Entry | undefined = entries.get(actionId);
      if (entry === undefined) return receipt(actionId, state, code);
      if (entry.receipt.state === "pending") settle(entry, receipt(actionId, state, code));
      return entry.receipt;
    },

    // A user record with exactly the sent text, written after the attempt, confirms it. It proves
    // the text is in the conversation, not who typed it, so two candidates confirm neither.
    observe(events: readonly ConversationEvent[]): void {
      for (const event of events) {
        if (event.kind !== "message" || event.role !== "user") continue;
        const all: Entry[] = [...current().values()];
        if (all.some((entry) => entry.receipt.eventId === event.eventId)) continue;
        const matches = (entry: Entry): boolean => {
          const text: string | undefined = sentText(event.text, entry.images);
          return text !== undefined && hash(text) === entry.textHash;
        };
        const written: number = Date.parse(event.timestamp);
        const candidates: Entry[] = all.filter(
          (entry) =>
            entry.conversationKey === event.conversationKey &&
            !entry.watched &&
            matches(entry) &&
            entry.startedAt <= written &&
            (open(entry) || entry.receipt.state === "uncertain")
        );
        if (candidates.length === 1 && open(candidates[0])) {
          const [entry] = candidates;
          settle(entry, { ...receipt(entry.receipt.actionId, "confirmed"), eventId: event.eventId });
        } else if (candidates.length > 1) {
          candidates.filter(open).forEach(giveUp);
        }
      }
    },

    // A /clear leaves no record in its conversation: the move is what confirms it.
    clears(actionId: string, generation: string): void {
      const entry: Entry | undefined = entries.get(actionId);
      if (entry) entry.clears = generation;
    },

    // Claude writes a refused /resume line as the person's too: the transcript proves nothing here.
    watched(actionId: string): void {
      const entry: Entry | undefined = entries.get(actionId);
      if (entry) entry.watched = true;
    },

    // The pane runs another conversation now (null: none): what was not confirmed never will be.
    moved(instanceId: string, conversationKey: string | null, generation?: string): void {
      for (const entry of current().values()) {
        if (entry.instanceId !== instanceId || entry.conversationKey === conversationKey || entry.receipt.state !== "dispatched") continue;
        if (entry.clears !== undefined && entry.clears === generation) settle(entry, receipt(entry.receipt.actionId, "confirmed"));
        else giveUp(entry);
      }
    },

    list(instanceId: string): SendReceipt[] {
      return [...current().values()].filter((entry) => entry.instanceId === instanceId).map((entry) => entry.receipt);
    },
  };
}

export type ReceiptStore = ReturnType<typeof createReceiptStore>;

// One for the send route, which writes it, and the live stream, which confirms and reports.
export const conversationReceipts: ReceiptStore = createReceiptStore();
