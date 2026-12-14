// What the Conversation view says about the state of its store, and which buttons go with it.
import type { ConversationState } from "./conversationStore";
import type { WaitEvidence } from "./types";

export interface ConversationNotice {
  title: string;
  detail?: string;
  warn?: boolean;
  retry?: boolean;
  terminal?: boolean;
  // Open Terminal also puts the keyboard in the terminal: the answer is typed there.
  focusTerminal?: boolean;
}

export interface ConversationView {
  // false: the notice is all there is.
  thread: boolean;
  notice?: ConversationNotice;
}

const NOT_LOADED: string = "Could not load the conversation";

export const clockTime = (iso: string): string =>
  new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

function staleNotice({ connection, freshAt, error }: ConversationState, formatTime: (iso: string) => string): ConversationNotice {
  const closed: boolean = connection === "closed";
  const what: string =
    connection === "connecting" ? "Updating…" : closed ? "Disconnected." : "Disconnected. Reconnecting…";
  const since: string = freshAt === undefined ? "" : ` Last up to date at ${formatTime(freshAt)}.`;
  const why: string = error === undefined ? "" : ` ${error.message}`;
  return {
    title: "Showing the last content received.",
    detail: `${what}${since}${why}`,
    ...(connection !== "connecting" && { warn: true }),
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
): ConversationView {
  const view: ConversationView = storeView(state, formatTime);
  if (wait === undefined) return view;
  return {
    thread: view.thread,
    notice: { ...WAITS[wait], terminal: true, focusTerminal: true, ...(view.notice?.retry && { retry: true }) },
  };
}

function storeView(state: ConversationState, formatTime: (iso: string) => string): ConversationView {
  const { identity, capabilities, connection, stale, error, events, before } = state;
  const read = capabilities?.read;
  if (read !== undefined && read.support !== "supported") {
    const title: string =
      read.support === "unavailable" ? "Conversation is not available for this session" : "Waiting for conversation";
    return { thread: false, notice: { title, detail: read.reason, terminal: true } };
  }
  if (identity === undefined) {
    // Dropped before the first snapshot counts as not loaded, even while it keeps trying.
    if (error === undefined && connection === "connecting") return { thread: false, notice: { title: "Loading the conversation" } };
    return { thread: false, notice: { title: NOT_LOADED, detail: error?.message, warn: true, retry: true, terminal: true } };
  }
  if (stale) return { thread: true, notice: staleNotice(state, formatTime) };
  // Status events draw nothing. A cursor means there is history to ask for.
  const empty: boolean = before === null && !state.incomplete && events.every((event) => event.kind === "status");
  if (error !== undefined) {
    return { thread: !empty, notice: { title: NOT_LOADED, detail: error.message, warn: true, retry: true, terminal: true } };
  }
  if (empty) {
    return { thread: false, notice: { title: "No messages yet", detail: "Messages show up here as the agent writes them.", terminal: true } };
  }
  const send = capabilities?.send;
  if (send !== undefined && send.support !== "supported") {
    return { thread: true, notice: { title: "Conversation is read-only for this session", detail: send.reason, terminal: true } };
  }
  return { thread: true };
}
