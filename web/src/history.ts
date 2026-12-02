import type { HistoryRecord } from "./types";

export type { HistoryRecord };

export type ResultKind = "completed" | "failed" | "cancelled" | "closed";
export const RESULT_LABELS: Record<ResultKind, string> = {
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  closed: "Closed",
};

// "closed" is a record without a result, the same rule as the server.
export const resultKind = (record: HistoryRecord): ResultKind => record.result?.status ?? "closed";

// An empty string means "all".
export function filterRecords(records: HistoryRecord[], repo: string, result: ResultKind | ""): HistoryRecord[] {
  return records.filter((record) => (repo === "" || record.repo === repo) && (result === "" || resultKind(record) === result));
}

// The selected repo stays listed when the date range no longer has it, so the select never lies.
export function repoOptions(records: HistoryRecord[], selected: string): string[] {
  const repos: Set<string> = new Set(records.map((record) => record.repo));
  if (selected !== "") repos.add(selected);
  return [...repos].sort();
}

export const repoName = (repoPath: string): string => repoPath.split("/").filter(Boolean).pop() ?? repoPath;

export type DateFilter = "all" | "today" | "earlier";

// serverToday is the day on the Mac that runs the server (X-Server-Today), which also reads from and to.
export function dayQuery(date: "today" | "earlier", serverToday: string): string {
  if (date === "today") return `?from=${serverToday}&to=${serverToday}`;
  // Plain calendar arithmetic in UTC, so no clock change can skip a day.
  return `?to=${new Date(Date.parse(serverToday) - 86_400_000).toISOString().slice(0, 10)}`;
}

// Cost first; a session without one (Codex) shows its tokens. null when neither is known.
export function formatUsage(record: Pick<HistoryRecord, "costUsd" | "tokens">): string | null {
  if (record.costUsd !== null) return `$${record.costUsd.toFixed(2)}`;
  return record.tokens == null ? null : `${Math.round(record.tokens / 1000)}k tokens`;
}

// One orchestrator's records; all of them without one. The creation time tells a reused id apart.
export function scopeRecords(records: HistoryRecord[], parent?: { id: string; createdAt: string }): HistoryRecord[] {
  if (parent === undefined) return records;
  return records.filter((record) => record.parentId === parent.id && record.parentCreatedAt === parent.createdAt);
}
