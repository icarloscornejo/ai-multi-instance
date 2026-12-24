import { createContext } from "react";
import type { AgentStatesResponse, ChildState, ReportedConductor } from "./types";

// The agent-states answer carries the reported conductors under one key that is not a session.
export function conductorsOf(entries: AgentStatesResponse): ReportedConductor[] {
  return (entries as { conductors?: ReportedConductor[] }).conductors ?? [];
}

// The polled entries, for the chips deep in the tree.
export const AgentEntriesContext = createContext<AgentStatesResponse>({});

// The state every chip shows: the conductor's report, else the server's child state, else the hook's.
export function shownState(entry: AgentStatesResponse[string] | undefined): ChildState | undefined {
  return entry?.reported?.state ?? entry?.childState ?? entry?.state;
}

// True while the polls to MI fail: what is on screen is the last thing it said.
export const StatesStaleContext = createContext<boolean>(false);

// ChildState includes the names only a conductor reports.
export type StatusKind = ChildState | "possible" | "stopped" | "completed" | "failed" | "cancelled" | "closed" | "none";

interface StateLook {
  name: string;
  // Path data of a 24x24 stroke icon.
  icon: string;
  tone: string;
}

const RED = "text-diff-removed";
const GREEN = "text-status-ok";
const GREY = "text-txt-secondary";
const AMBER = "text-status-warn";

const PERSON = "M12 11a4 4 0 100-8 4 4 0 000 8M4 21a8 8 0 0116 0";
const WARNING = "M12 8v5m0 3v.3 M10 4 2 18q-1 2 2 2h16q3 0 2-2L14 4q-2-3-4 0";
const PULSE = "M2 12h5l3-9 4 18 3-9h5";
const BRANCH = "M6 8a3 3 0 110-6 3 3 0 010 6v8a3 3 0 110 6 3 3 0 010-6M6 8q1 6 9 6a3 3 0 106 0 3 3 0 00-6 0";
const CIRCLE = "M17 12a5 5 0 11-10 0 5 5 0 0110 0";
const DASH = "M6 12h12";
const CHECK = "M4 13l5 5L20 6";
const CROSS = "M6 6l12 12M6 18L18 6";

const look = (name: string, icon: string, tone: string): StateLook => ({ name, icon, tone });

// The one table behind every chip.
export const STATES: Record<StatusKind, StateLook> = {
  waiting: look("Your turn", PERSON, RED),
  possible: look("Your turn", PERSON, RED),
  blocked_by_dialog: look("Your turn", PERSON, RED),
  limited: look("Attention", WARNING, RED),
  error: look("Attention", WARNING, RED),
  working: look("Working", PULSE, GREEN),
  background: look("Working", PULSE, GREEN),
  delivered: look("Delivered", BRANCH, GREEN),
  idle: look("Idle", CIRCLE, GREY),
  ended: look("Offline", DASH, GREY),
  stopped: look("Offline", DASH, GREY),
  stalled: look("Stalled", CIRCLE, RED),
  completed: look("Completed", CHECK, GREEN),
  failed: look("Failed", CROSS, RED),
  cancelled: look("Cancelled", CROSS, GREY),
  closed: look("Closed", CHECK, GREY),
  none: look("No status", DASH, GREY),
  unknown: look("Unknown", DASH, GREY),
  your_turn: look("Your turn", PERSON, RED),
  attention: look("Attention", WARNING, RED),
  orchestrator_silent: look("Orchestrator not answering", CROSS, RED),
  unattended: look("Unattended", "M21 12a9 9 0 11-18 0 9 9 0 0118 0M6 6l12 12", RED),
  orchestrator_turn: look("Orchestrator's turn", "M3 4h18v16H3zM7 9l3 3-3 3m6 0h4", "text-status-purple"),
  checking: look("Failed, checking", "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6", AMBER),
  fixing: look("Being fixed", "M14 7l4-4a5 5 0 01-6 7l-7 7a2 2 0 002 2l7-7a5 5 0 007-6l-4 4z", AMBER),
  waiting_answer: look("Waiting for answer", "M21 12a9 9 0 11-18 0 9 9 0 0118 0M12 7v5l3 2", AMBER),
  paused: look("Paused", "M8 5v14M16 5v14", GREY),
  merge_train: look("Merge train", "M3 5h1m4 0h13M3 12h1m4 0h13M3 19h1m4 0h13", GREY),
  closing: look("Closing", CHECK, "text-status-info"),
  testing: look("Testing", "M5 3v18M19 3v18M5 6h14M5 18h14M9 9v6m6-6v6", GREEN),
};

// A question, or stuck until the person does something.
export function needsPerson(state: ChildState | undefined): boolean {
  return (
    state === "waiting" || state === "limited" || state === "error" || state === "blocked_by_dialog" ||
    state === "your_turn" || state === "orchestrator_silent" || state === "unattended" || state === "attention"
  );
}

// Display order only: callers keep the stored order and never write this result back.
// Array.prototype.sort is stable, so each group keeps its stored order.
export function sortByWaiting<T extends { id: string }>(items: T[], states: Record<string, ChildState>): T[] {
  const rank = (item: T): number => (needsPerson(states[item.id]) ? 0 : 1);
  return [...items].sort((first, second) => rank(first) - rank(second));
}
