import { createContext } from "react";
import type { AgentState, ChildState } from "./types";

// The state every chip shows: the server's child state, else the hook's.
export const ShownStatesContext = createContext<Record<string, ChildState>>({});

const LABELS: Record<AgentState, string> = {
  waiting: "Waiting",
  working: "Working",
  idle: "Idle",
};

// Only waiting uses the warn color; working and idle stay muted so the accent keeps meaning
// "selected" and a waiting instance is the one thing that stands out.
const TONES: Record<AgentState, string> = {
  waiting: "text-status-warn",
  working: "text-txt-secondary",
  idle: "text-txt-secondary",
};

export function agentStateLabel(state: AgentState | undefined): string {
  return state === undefined ? "" : LABELS[state];
}

export function agentStateTone(state: AgentState): string {
  return TONES[state];
}

// A question, or stuck until the person does something.
export function needsPerson(state: ChildState | undefined): boolean {
  return state === "waiting" || state === "limited" || state === "error" || state === "blocked_by_dialog";
}

// Display order only: callers keep the stored order and never write this result back.
// Array.prototype.sort is stable, so each group keeps its stored order.
export function sortByWaiting<T extends { id: string }>(items: T[], states: Record<string, ChildState>): T[] {
  const rank = (item: T): number => (needsPerson(states[item.id]) ? 0 : 1);
  return [...items].sort((first, second) => rank(first) - rank(second));
}
