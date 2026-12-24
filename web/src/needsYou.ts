import { STATES, needsPerson, type StatusKind } from "./agentState";
import { conductorName } from "./railGroups";
import type { AgentStatesResponse, Instance } from "./types";

export interface Need {
  instance: Instance;
  parent: Instance | undefined;
  // The orchestrator's label, or the conductor's name when it has no instance.
  parentName?: string;
  kind: "waiting" | "possible" | "stalled";
  // What the chip says: a limit or an error reads differently from a question.
  state: StatusKind;
  since: string;
}

// When each reported "Your turn" was first seen here: one start per wait, so one notification.
// shortcut: a reload starts the wait again from the reload, send a time in the report if that matters.
export function reportedTurns(previous: Record<string, string>, entries: AgentStatesResponse, nowMs: number): Record<string, string> {
  const turns: Record<string, string> = {};
  for (const [instanceId, entry] of Object.entries(entries)) {
    if (entry.reported?.state === "your_turn") {
      // A stall's time is not the start of the turn; a question MI sees itself is.
      const asked: boolean = entry.state === "waiting" || entry.childState === "blocked_by_dialog";
      turns[instanceId] = previous[instanceId] ?? (asked ? entry.needSince : undefined) ?? new Date(nowMs).toISOString();
    } else if (entry.reported === undefined && entry.state !== "working" && previous[instanceId] !== undefined) {
      // A report that got old or missed a poll does not end the wait.
      turns[instanceId] = previous[instanceId];
    }
  }
  return turns;
}

// Oldest first. Compared as numbers: stalled times carry milliseconds, hook times do not.
export function listNeeds(entries: AgentStatesResponse, instances: Instance[], turns: Record<string, string> = {}): Need[] {
  const byId: Map<string, Instance> = new Map(instances.map((instance) => [instance.id, instance]));
  const needs: Need[] = [];
  for (const [instanceId, entry] of Object.entries(entries)) {
    const instance: Instance | undefined = byId.get(instanceId);
    const said = entry.reported?.state;
    if (instance === undefined || (entry.needSince === undefined && said !== "your_turn")) continue;
    // The chip says it is not the person's turn, so the hook's wait does not count.
    if (said !== undefined && !needsPerson(said)) continue;
    const parent: Instance | undefined = byId.get(instance.parentId ?? "");
    // A limit, an error or a dialog waits on the person; only an idle stretch is a stall.
    const stalled: boolean = entry.childState === "stalled" || (entry.childState === undefined && entry.state !== "waiting");
    const kind: Need["kind"] = said === "your_turn" ? "waiting" : stalled ? "stalled" : entry.wait === "possible" ? "possible" : "waiting";
    const since: string | undefined =
      (said === "your_turn" || entry.state === "waiting" ? turns[instanceId] : undefined) ?? entry.needSince;
    const blocked: boolean = entry.childState === "limited" || entry.childState === "error";
    needs.push({
      instance,
      parent,
      parentName: parent?.label ?? conductorName(instance.parentId),
      kind,
      state: said ?? (blocked ? (entry.childState as StatusKind) : kind),
      // Only a reported "Your turn" can have no needSince, and reportedTurns covers it.
      since: since ?? "",
    });
  }
  return needs.sort(
    (first, second) => Date.parse(first.since) - Date.parse(second.since) || first.instance.id.localeCompare(second.instance.id),
  );
}

// The number of "Needs you". The list also has the stalled, limited and failed ones.
export const yourTurn = (needs: Need[]): Need[] => needs.filter(({ state }) => STATES[state].name === "Your turn");

// N or Shift+N, never while typing: xterm types into a textarea, so the terminal is covered too.
export function isOpenOldestKey(event: KeyboardEvent): boolean {
  if (event.key.toLowerCase() !== "n") return false;
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat || event.defaultPrevented) return false;
  const target = event.target as Element | null;
  return !target?.closest?.("input,textarea,select,[contenteditable]");
}

export function formatWaited(sinceIso: string, nowMs: number): string {
  const minutes: number = Math.floor((nowMs - Date.parse(sinceIso)) / 60_000);
  if (minutes < 1) return "<1m";
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
