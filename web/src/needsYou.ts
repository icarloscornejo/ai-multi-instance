import type { StatusKind } from "./agentState";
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

// Oldest first. Compared as numbers: stalled times carry milliseconds, hook times do not.
export function listNeeds(entries: AgentStatesResponse, instances: Instance[]): Need[] {
  const byId: Map<string, Instance> = new Map(instances.map((instance) => [instance.id, instance]));
  const needs: Need[] = [];
  for (const [instanceId, entry] of Object.entries(entries)) {
    const instance: Instance | undefined = byId.get(instanceId);
    if (instance === undefined || entry.needSince === undefined) continue;
    const parent: Instance | undefined = byId.get(instance.parentId ?? "");
    // A limit, an error or a dialog waits on the person; only an idle stretch is a stall.
    const kind: Need["kind"] = entry.childState === "stalled" || (entry.childState === undefined && entry.state !== "waiting")
      ? "stalled"
      : entry.wait === "possible" ? "possible" : "waiting";
    const blocked: boolean = entry.childState === "limited" || entry.childState === "error";
    needs.push({
      instance,
      parent,
      parentName: parent?.label ?? conductorName(instance.parentId),
      kind,
      state: blocked ? (entry.childState as StatusKind) : kind,
      since: entry.needSince,
    });
  }
  return needs.sort(
    (first, second) => Date.parse(first.since) - Date.parse(second.since) || first.instance.id.localeCompare(second.instance.id),
  );
}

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
