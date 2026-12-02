import { ApiError } from "./apiError";
import type { TicketQueue } from "./types";

export interface QueueRow {
  key: string;
  summary: string;
  state: "Ready" | "Blocked" | "In sequence";
  detail: string | null;
  url: string;
}

export interface QueueStatus {
  rows: QueueRow[];
  // null while no project has answered with a queue.
  count: number | null;
  note: string | null;
  errors: string[];
}

// Settings accept a lower-case key, the route does not.
export const projectKeys = (projects: string[]): string[] => [...new Set(projects.map((key) => key.toUpperCase()))];

function queueRows({ baseUrl, ready, blocked, sequenced }: TicketQueue): QueueRow[] {
  const row = (ticket: { key: string; summary: string }, state: QueueRow["state"], detail: string | null): QueueRow => ({
    key: ticket.key,
    summary: ticket.summary,
    state,
    detail,
    url: `${baseUrl}/browse/${encodeURIComponent(ticket.key)}`,
  });
  return [
    ...ready.map((ticket) => row(ticket, "Ready", null)),
    ...blocked.map((ticket) => row(ticket, "Blocked", `Blocked by ${ticket.blockedBy.join(", ")}`)),
    ...sequenced.map((ticket) =>
      row(ticket, "In sequence", `Waiting for ${ticket.waitingFor} · shared files: ${ticket.sharedFiles.join(", ")}`),
    ),
  ];
}

export function queueStatus(
  projects: string[],
  queues: Record<string, TicketQueue>,
  errors: Record<string, string>,
  search: string,
): QueueStatus {
  const keys: string[] = projectKeys(projects);
  const answered: TicketQueue[] = keys.flatMap((key) => queues[key] ?? []);
  const failures: string[] = [...new Set(keys.flatMap((key) => errors[key] ?? []))];
  const all: QueueRow[] = answered.flatMap(queueRows);
  const needle: string = search.trim().toLowerCase();
  const rows: QueueRow[] = all.filter((row) => `${row.key} ${row.summary}`.toLowerCase().includes(needle));
  let note: string | null = null;
  if (all.length === 0 && keys.some((key) => queues[key] === undefined && errors[key] === undefined)) note = "Loading...";
  else if (all.length === 0 && failures.length === 0) note = "No tickets";
  else if (all.length > 0 && rows.length === 0) note = "No matching tickets";
  return { rows, count: answered.length === 0 ? null : rows.length, note, errors: failures };
}

export function queueErrorText(error: unknown, project: string): string {
  return error instanceof ApiError && error.status === 503 && error.message === "jira not configured"
    ? "Jira is not configured on this server."
    : `Could not load the Jira queue for ${project}.`;
}
