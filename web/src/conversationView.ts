// What the Conversation view says about the state of its store, and which buttons go with it.
import { parseConversationReceipt } from "../../server/src/conversationContract";
import { sensitiveActionsAllowed, type ConversationState } from "./conversationStore";
import type { ConversationEvent, WaitEvidence } from "./types";

// Only the terminal delivery has a send box.
export function canCompose({ identity, capabilities }: ConversationState): boolean {
  const send = capabilities?.send;
  return identity !== undefined && send?.support === "supported" && send.delivery === "guarded-terminal";
}

// Why nothing can be sent right now. The server checks again: this only spares a refused try.
export function sendBlocked(state: ConversationState, wait: WaitEvidence | undefined): string | undefined {
  if (!sensitiveActionsAllowed(state)) return "Sending is off until the conversation reconnects.";
  if (wait !== undefined) return "Sending is off while the agent may be waiting for you.";
  if (state.status === "running") return "Sending is off while the agent is working.";
  if (state.status !== "idle") return "Sending is off until MI can tell the agent is idle.";
  return undefined;
}

// After an answered approval the hook still says waiting while the tool runs: the turn says it then.
export function turnRunning(state: ConversationState, wait: WaitEvidence | undefined, turn: string | undefined): boolean {
  if (!sensitiveActionsAllowed(state)) return false;
  return state.status === "running" || (state.status === "waiting" && wait === undefined && turn !== undefined);
}

// Steps done in the last plan of the current turn: nothing is inferred from how the turn ended.
export function planCount(events: readonly ConversationEvent[]): { done: number; total: number } | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event: ConversationEvent = events[index];
    if (event.agentId !== undefined) continue;
    if (event.kind === "message" && event.role === "user") return undefined;
    if (event.kind === "plan") {
      if (event.items.length === 0) return undefined;
      return { done: event.items.filter((item) => item.state === "completed").length, total: event.items.length };
    }
  }
  return undefined;
}

interface KeyPress {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  isComposing: boolean;
  keyCode: number;
}

// On a keyboard a plain Enter is Send; on a touch screen it is a new line. 229: Safari sends the
// Enter that ends an IME composition after the composition is over.
export function sendsOnEnter(press: KeyPress, touch: boolean): boolean {
  if (touch || press.key !== "Enter" || press.isComposing || press.keyCode === 229) return false;
  return !press.shiftKey && !press.ctrlKey && !press.metaKey && !press.altKey;
}

// `refused`: the server said nothing was done.
// `draft`: the revision of the Terminal draft that stopped it.
export type SendResult = { sent: true } | { sent: false; refused: boolean; title: string; detail: string; draft?: string };

// `answer` is the body of the reply, undefined when none came.
export function sendResult(answer: unknown): SendResult {
  const parsed = parseConversationReceipt(answer);
  const state: string | undefined = parsed.ok ? parsed.value.state : undefined;
  if (state === "dispatched" || state === "confirmed") return { sent: true };
  const detail: string = (parsed.ok && parsed.value.error?.message) || "Check the terminal before sending it again.";
  // Only the server can say nothing was typed.
  const refused: boolean = state === "failed";
  const draft: string | undefined =
    refused && parsed.ok && parsed.value.error?.code === "terminal-draft" ? parsed.value.draft?.revision : undefined;
  return { sent: false, refused, title: refused ? "Not sent" : "It may have been sent", detail, ...(draft !== undefined && { draft }) };
}

// Undefined once the agent said it stopped; anything less is shown, with the way to the terminal.
export function stopResult(answer: unknown): Extract<SendResult, { sent: false }> | undefined {
  const parsed = parseConversationReceipt(answer);
  const state: string | undefined = parsed.ok ? parsed.value.state : undefined;
  if (state === "confirmed") return undefined;
  const detail: string = (parsed.ok && parsed.value.error?.message) || "Check the terminal.";
  const refused: boolean = state === "failed";
  return { sent: false, refused, title: refused ? "Not stopped" : "MI could not confirm the stop", detail };
}

export interface ConversationNotice {
  title: string;
  detail?: string;
  warn?: boolean;
  retry?: boolean;
  terminal?: boolean;
  // Open Terminal also puts the keyboard in the terminal: the answer is typed there.
  focusTerminal?: boolean;
  // Something is being done about it: a spinner goes with the title.
  busy?: boolean;
}

export interface ConversationView {
  // false: the notice is all there is.
  thread: boolean;
  notice?: ConversationNotice;
  // The first content is on its way.
  loading?: boolean;
}

const NOT_LOADED: string = "Could not load the conversation";

export const clockTime = (iso: string): string =>
  new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

function staleNotice({ connection, freshAt, error }: ConversationState, formatTime: (iso: string) => string): ConversationNotice {
  const closed: boolean = connection === "closed";
  const since: string = freshAt === undefined ? "" : ` Last up to date at ${formatTime(freshAt)}.`;
  const why: string = error === undefined ? "" : ` ${error.message}`;
  return {
    title: connection === "connecting" ? "Updating…" : closed ? "Disconnected" : "Reconnecting…",
    detail: `Showing the last content received.${since}${why}`,
    ...(connection !== "connecting" && { warn: true }),
    ...(connection === "reconnecting" && { busy: true }),
    ...((closed || error !== undefined) && { retry: true, terminal: true }),
  };
}

const WAITS: Record<WaitEvidence, ConversationNotice> = {
  pending: { title: "Waiting for your answer", detail: "Answer it in the terminal.", warn: true },
  possible: { title: "The agent may be waiting for you", detail: "MI cannot confirm it. Check the terminal." },
};

// A wait outranks every other notice. There is no safe way to answer from here, so the only way on
// is the terminal.
export function conversationView(
  state: ConversationState,
  formatTime: (iso: string) => string = clockTime,
  wait?: WaitEvidence,
  // A sent message is waiting for the transcript: there is a thread to show.
  pending: boolean = false,
): ConversationView {
  const view: ConversationView = storeView(state, formatTime, pending);
  if (wait === undefined) return view;
  const detail: string = WAITS[wait].detail + (state.connection === "reconnecting" ? " Reconnecting…" : "");
  return {
    thread: view.thread,
    notice: { ...WAITS[wait], detail, terminal: true, focusTerminal: true, ...(view.notice?.retry && { retry: true }) },
  };
}

function storeView(state: ConversationState, formatTime: (iso: string) => string, pending: boolean): ConversationView {
  const { identity, capabilities, connection, stale, error, events, before } = state;
  const read = capabilities?.read;
  if (read !== undefined && read.support !== "supported") {
    const title: string =
      read.support === "unavailable" ? "Conversation is not available for this session" : "Waiting for conversation";
    return { thread: false, notice: { title, detail: read.reason, terminal: true } };
  }
  if (identity === undefined) {
    // Dropped before the first snapshot counts as not loaded, even while it keeps trying.
    if (error === undefined && connection === "connecting") return { thread: false, loading: true };
    return { thread: false, notice: { title: NOT_LOADED, detail: error?.message, warn: true, retry: true, terminal: true } };
  }
  if (stale) return { thread: true, notice: staleNotice(state, formatTime) };
  // Status events draw nothing. A cursor means there is history to ask for.
  const empty: boolean =
    !pending && before === null && !state.incomplete && events.every((event) => event.kind === "status");
  if (error !== undefined) {
    return { thread: !empty, notice: { title: NOT_LOADED, detail: error.message, warn: true, retry: true, terminal: true } };
  }
  if (empty) {
    // With a box the conversation can be started here.
    if (canCompose(state)) return { thread: false, notice: { title: "New conversation", detail: "Write a message below to start." } };
    return { thread: false, notice: { title: "No messages yet", detail: "Messages show up here as the agent writes them.", terminal: true } };
  }
  const send = capabilities?.send;
  if (send !== undefined && send.support !== "supported") {
    return { thread: true, notice: { title: "Conversation is read-only for this session", detail: send.reason, terminal: true } };
  }
  return { thread: true };
}
