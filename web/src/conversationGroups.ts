// How the thread puts tool calls together: which ones share a group, which one is at work and what a
// group says about itself. No React, and nothing is made up beyond what the events hold.
import type { ToolProps } from "./components/ConversationTool";
import type { ConversationStatus } from "./types";

export interface Action extends ToolProps {
  key: string;
  // What the person said to its permission prompt.
  decision?: string;
}
// Every run of actions is a group, also a run of one, so joining one never rebuilds a row.
export interface ActionGroup {
  key: string;
  actions: Action[];
}
export type TurnState = "running" | "unknown" | "ended";
export type Outcome = "success" | "error" | "unknown" | "running" | "open";

export const isGroup = (row: { key: string }): row is ActionGroup => "actions" in row;

// An orphan result has no call, so no type: it never joins. A history page names no turn.
function joins(before: Action, after: Action): boolean {
  // A permission ends a group, and its answer must not fold away.
  if (before.decision !== undefined || after.decision !== undefined) return false;
  const tool = before.call?.tool;
  if (tool === undefined || tool === "unknown" || tool !== after.call?.tool) return false;
  const [first, second] = [before.call?.turnId, after.call.turnId];
  return first === second || first === undefined || second === undefined;
}

// Joins neighbours of one scope (the main thread, or one subagent). The groups given are changed.
export function groupActions<R extends { key: string }>(rows: R[]): R[] {
  const grouped: R[] = [];
  for (const row of rows) {
    const previous: R | undefined = grouped.at(-1);
    if (previous && isGroup(previous) && isGroup(row) && joins(previous.actions[previous.actions.length - 1], row.actions[0])) {
      previous.actions.push(...row.actions);
    } else grouped.push(row);
  }
  return grouped;
}

// "unknown" is no evidence that the turn ended: Codex reports it while a command waits.
export function turnState(status: ConversationStatus): TurnState {
  if (status === "running" || status === "waiting") return "running";
  return status === "unknown" ? "unknown" : "ended";
}

// At work: what has no result yet, and the last action until the next one starts.
export function currentKeys(rows: { key: string }[], state: TurnState): Set<string> {
  if (state === "ended") return new Set();
  const actions: Action[] = rows.filter(isGroup).flatMap((group) => group.actions);
  return new Set(actions.filter((action, index) => !action.result || index === actions.length - 1).map((action) => action.key));
}

export function outcomeOf(action: ToolProps, state: TurnState): Outcome {
  if (action.result) return action.result.status;
  if (state === "running") return "running";
  return state === "unknown" ? "open" : "unknown";
}

// The one file an action is about, when that is certain: Claude's summary is the path, a patch is not.
function fileOf({ call, result }: Action): string | undefined {
  if (result?.changes?.length) return result.changes.length === 1 ? result.changes[0].path : undefined;
  const summary: string | undefined = call?.truncated ? undefined : call?.summary;
  return summary && !summary.includes("\n") ? summary : undefined;
}

// Files are counted only when every one is known and they all differ; else the actions are.
export function groupTitle(actions: Action[]): string {
  const count: number = actions.length;
  const tool = actions[0].call?.tool;
  if (tool === "search") return `${count} searches`;
  if (tool === "command") return `Ran ${count} commands`;
  const files = new Set(actions.map(fileOf));
  const certain: boolean = files.size === count && !files.has(undefined);
  if (tool === "edit") return certain ? `Edited ${count} files` : `${count} edits`;
  return certain ? `Read ${count} files` : `${count} reads`;
}
