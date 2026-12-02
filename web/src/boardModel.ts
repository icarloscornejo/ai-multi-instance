import { formatCompactNumber } from "./liveStatusFormatting";
import { repoName } from "./history";
import type { AgentStatesResponse, HistoryRecord, Instance, LiveStatus, SessionData } from "./types";

export type CardStatus = "working" | "waiting" | "idle" | "stalled" | "none" | "completed";

export interface BoardCard {
  key: string;
  // null once the session is closed: there is nothing left to open.
  instanceId: string | null;
  title: string;
  repo: string;
  status: CardStatus;
  word: string;
  // When the state began or last changed, or when the session closed.
  at: string | null;
  cost: string | null;
  stage: string | null;
  // Position of the stage in its pipeline, to order the stage columns.
  stageIndex?: number;
}

export interface BoardSources {
  orchestrator: Instance;
  instances: Instance[];
  entries: AgentStatesResponse;
  history: HistoryRecord[];
  sessionData: Record<string, SessionData>;
  liveStatus: Record<string, LiveStatus>;
}

export interface BoardFilter {
  search: string;
  status: CardStatus | "all";
  group: "status" | "stages";
  hasJira: boolean;
}

export interface BoardColumn {
  title: string;
  cards: BoardCard[];
  // The Jira queue: its rows come from ticketQueueModel, not from cards.
  queue?: boolean;
}

export const STATUS_WORDS: Record<CardStatus, string> = {
  working: "working",
  waiting: "waiting",
  idle: "idle",
  stalled: "stalled",
  none: "no status",
  completed: "completed",
};

const dollars = (amount: number): string => `$${amount.toFixed(2)}`;

export const cardStatus = (entry: AgentStatesResponse[string] | undefined): CardStatus =>
  entry === undefined ? "none" : entry.state === "idle" && entry.needSince !== undefined ? "stalled" : entry.state;

// The next or previous sibling in list order, wrapping; the same id when there is none.
export function adjacentChild(instances: Instance[], childId: string, step: 1 | -1): string {
  const parentId: string | undefined = instances.find((one) => one.id === childId)?.parentId;
  const siblings: Instance[] = instances.filter((one) => parentId !== undefined && one.parentId === parentId);
  const index: number = siblings.findIndex((one) => one.id === childId);
  return index === -1 ? childId : siblings[(index + step + siblings.length) % siblings.length].id;
}

// Native cost, else the external producer's, else tokens. Two sources are never added up.
// The statusline writes 0 when it has no cost, so 0 counts as unknown.
export function costText(live: LiveStatus | undefined, data: SessionData | undefined): string | null {
  if ((live?.sessionCostUsd ?? 0) > 0) return dollars(live?.sessionCostUsd as number);
  if (data?.snapshot?.cost !== undefined) return dollars(data.snapshot.cost);
  const tokens: number = (live?.inputTokens ?? 0) + (live?.outputTokens ?? 0);
  return tokens > 0 ? `${formatCompactNumber(tokens)} tokens` : null;
}

export function buildCards({ orchestrator, instances, entries, history, sessionData, liveStatus }: BoardSources): BoardCard[] {
  const open: BoardCard[] = instances
    .filter((instance) => instance.parentId === orchestrator.id)
    .map((child) => {
      const entry = entries[child.id];
      const status: CardStatus = cardStatus(entry);
      const stages = sessionData[child.id]?.snapshot?.stages;
      return {
        key: child.id,
        instanceId: child.id,
        title: child.tag?.label ?? child.label,
        repo: repoName(child.worktree?.sourcePath ?? child.locationPath),
        status,
        word: STATUS_WORDS[status],
        at: entry?.needSince ?? entry?.updatedAt ?? null,
        cost: costText(liveStatus[child.id], sessionData[child.id]),
        stage: stages?.names[stages.current] ?? null,
        stageIndex: stages?.current,
      };
    });
  const closed: BoardCard[] = history
    // The creation time too: a deleted orchestrator's id can be used again.
    .filter((record) => record.parentId === orchestrator.id && record.parentCreatedAt === orchestrator.createdAt)
    .map((record) => {
      const result: string = record.result?.status ?? "closed";
      return {
        key: record.recordId,
        instanceId: null,
        title: record.tag?.label ?? record.label,
        repo: repoName(record.repo),
        status: "completed",
        word: result.charAt(0).toUpperCase() + result.slice(1),
        at: record.endedAt,
        cost: record.costUsd === null ? null : dollars(record.costUsd),
        stage: null,
      };
    });
  return [...open, ...closed];
}

export const hasStages = (cards: BoardCard[]): boolean => cards.some((card) => card.stage !== null);

export function buildColumns(cards: BoardCard[], { search, status, group, hasJira }: BoardFilter): BoardColumn[] {
  const needle: string = search.trim().toLowerCase();
  const shown: BoardCard[] = cards.filter(
    (card) =>
      (status === "all" || card.status === status) &&
      (needle === "" || `${card.title} ${card.repo}`.toLowerCase().includes(needle)),
  );
  const withStatus = (...wanted: CardStatus[]): BoardCard[] =>
    wanted.flatMap((one) => shown.filter((card) => card.status === one));
  const queued: BoardColumn[] = hasJira ? [{ title: "Queued", cards: [], queue: true }] : [];
  const completed: BoardColumn = { title: "Completed", cards: withStatus("completed") };

  if (group === "stages") {
    const stageOf = (card: BoardCard): string => card.stage ?? "No stage";
    const open: BoardCard[] = shown.filter((card) => card.status !== "completed");
    // Pipeline order; "No stage" goes last.
    const position = (card: BoardCard): number => (card.stage === null ? Number.MAX_SAFE_INTEGER : (card.stageIndex ?? 0));
    const stages: string[] = [...new Set([...open].sort((a, b) => position(a) - position(b)).map(stageOf))];
    return [...queued, ...stages.map((title) => ({ title, cards: open.filter((card) => stageOf(card) === title) })), completed];
  }
  return [
    ...queued,
    { title: "Working", cards: withStatus("working") },
    { title: "Waiting", cards: withStatus("waiting") },
    { title: "Idle", cards: withStatus("stalled", "idle") },
    // Codex, Cursor or no agent report no state; they must not disappear from the board.
    ...(cards.some((card) => card.status === "none") ? [{ title: "No status", cards: withStatus("none") }] : []),
    completed,
  ];
}
