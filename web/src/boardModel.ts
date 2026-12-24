import { shownState } from "./agentState";
import { formatCompactNumber, PROVIDER_LABELS } from "./liveStatusFormatting";
import { formatUsage, repoName, scopeRecords } from "./history";
import type { AgentStatesResponse, ChildState, HistoryRecord, Instance, LiveStatus, SessionData } from "./types";

export type CardStatus = ChildState | "none" | "completed";

export interface BoardCard {
  key: string;
  // null once the session is closed: there is nothing left to open.
  instanceId: string | null;
  title: string;
  // Session name behind a tag, else the same as the title.
  name: string;
  repo: string;
  subtitle: string;
  // Provider while open, result text once closed.
  detail: string;
  status: CardStatus;
  word: string;
  // When the session started, or when it closed.
  at: string;
  cost: string | null;
  stage: string | null;
  // Position of the stage in its pipeline, to order the stage columns.
  stageIndex?: number;
  // Current step of the progress bar; STEP_LABELS.length means all done, null no bar.
  step: number | null;
  // The session's issue, from its tag.
  link: string | null;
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
  // A repository name, or "All".
  repo: string;
  group: "status" | "stages";
}

export interface BoardColumn {
  title: string;
  cards: BoardCard[];
  // Set on a state column, to color its header.
  status?: ChildState;
}

export const STATUS_WORDS: Record<CardStatus, string> = {
  working: "working",
  waiting: "waiting",
  idle: "idle",
  stalled: "stalled",
  delivered: "delivered",
  background: "background",
  limited: "limited",
  error: "error",
  blocked_by_dialog: "blocked_by_dialog",
  ended: "ended",
  unknown: "unknown",
  none: "no status",
  completed: "completed",
  your_turn: "your_turn",
  orchestrator_silent: "orchestrator_silent",
  unattended: "unattended",
  attention: "attention",
  orchestrator_turn: "orchestrator_turn",
  checking: "checking",
  fixing: "fixing",
  waiting_answer: "waiting_answer",
  paused: "paused",
  closing: "closing",
  merge_train: "merge_train",
  testing: "testing",
};

// Stuck until the person does something, without being a question the agent asked.
export const BLOCKED_STATES: readonly CardStatus[] = [
  "limited", "error", "blocked_by_dialog", "your_turn", "orchestrator_silent", "unattended", "attention",
];
// Under way, for the person: the reported states that need nothing from them.
export const WORKING_STATES: readonly CardStatus[] = [
  "working", "orchestrator_turn", "checking", "fixing", "waiting_answer", "paused", "closing", "merge_train", "testing",
];
// No state to put in a column of its own.
const NO_STATUS: readonly CardStatus[] = ["none", "ended", "unknown"];

const dollars = (amount: number): string => `$${amount.toFixed(2)}`;

const subtitle = (...parts: (string | null)[]): string => parts.filter((part) => part !== null).join(" · ");

// It becomes an href, so only http and https get through.
const issueLink = (link: string | undefined): string | null => (link !== undefined && /^https?:\/\//i.test(link) ? link : null);

export const cardStatus = (entry: AgentStatesResponse[string] | undefined): CardStatus =>
  shownState(entry) ?? "none";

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

export const STEP_LABELS = ["Intake", "Plan", "Code", "Test", "Commit"] as const;

const STEP_NAMES: readonly string[][] = [["ac", "intake"], ["plan"], ["build", "code"], ["verify", "test"], ["wrapup", "commit"]];

/**
 * Maps snapshot.stages to the current one of the 5 steps, or null for no bar.
 * Five names map by position. Any other count needs every name to be known, so a
 * foreign pipeline that merely contains "plan" does not draw a misleading bar.
 */
export function stageStep(stages: unknown): number | null {
  const { names, current } = (stages ?? {}) as { names?: unknown; current?: unknown };
  if (!Array.isArray(names) || !names.every((name) => typeof name === "string" && name.trim() !== "")) return null;
  if (typeof current !== "number" || !Number.isInteger(current) || current < 0 || current >= names.length) return null;
  if (names.length === STEP_LABELS.length) return current;
  const steps: number[] = (names as string[]).map((name) => STEP_NAMES.findIndex((known) => known.includes(name.toLowerCase())));
  return steps.includes(-1) ? null : steps[current];
}

export function buildCards({ orchestrator, instances, entries, history, sessionData, liveStatus }: BoardSources): BoardCard[] {
  const open: BoardCard[] = instances
    .filter((instance) => instance.parentId === orchestrator.id)
    .map((child) => {
      const status: CardStatus = cardStatus(entries[child.id]);
      const stages = sessionData[child.id]?.snapshot?.stages;
      const repo: string = repoName(child.worktree?.sourcePath ?? child.locationPath);
      const stage: string | null = stages?.names[stages.current] ?? null;
      const step: number | null = stageStep(stages);
      return {
        key: child.id,
        instanceId: child.id,
        title: child.tag?.label ?? child.label,
        name: child.label,
        repo,
        subtitle: subtitle(child.tag ? child.label : null, repo, step === null ? stage : null),
        detail: PROVIDER_LABELS[child.provider] ?? "",
        status,
        word: STATUS_WORDS[status],
        at: child.createdAt,
        cost: costText(liveStatus[child.id], sessionData[child.id]),
        stage,
        stageIndex: stages?.current,
        step,
        link: issueLink(child.tag?.link),
      };
    });
  const closed: BoardCard[] = scopeRecords(history, orchestrator).map((record) => {
      const result: string = record.result?.status ?? "closed";
      const repo: string = repoName(record.repo);
      return {
        key: record.recordId,
        instanceId: null,
        title: record.tag?.label ?? record.label,
        name: record.label,
        repo,
        subtitle: subtitle(record.tag ? record.label : null, repo, null),
        detail: record.result?.text || "Closed",
        status: "completed",
        word: result.charAt(0).toUpperCase() + result.slice(1),
        at: record.endedAt,
        cost: formatUsage(record),
        stage: null,
        step: record.result?.status === "completed" ? STEP_LABELS.length : null,
        link: issueLink(record.tag?.link),
      };
  });
  return [...open, ...closed];
}

export const hasStages = (cards: BoardCard[]): boolean => cards.some((card) => card.stage !== null);

export const matchesFilter = (card: BoardCard, { search, repo }: Pick<BoardFilter, "search" | "repo">): boolean =>
  (repo === "All" || card.repo === repo) &&
  `${card.title} ${card.name} ${card.repo}`.toLowerCase().includes(search.trim().toLowerCase());

export function buildColumns(cards: BoardCard[], { search, repo, group }: BoardFilter): BoardColumn[] {
  const shown: BoardCard[] = cards.filter((card) => matchesFilter(card, { search, repo }));
  const withStatus = (...wanted: CardStatus[]): BoardCard[] => shown.filter((card) => wanted.includes(card.status));
  const completed: BoardColumn = { title: "Completed today", cards: withStatus("completed") };

  if (group === "stages") {
    const stageOf = (card: BoardCard): string => card.stage ?? "No stage";
    const open: BoardCard[] = shown.filter((card) => card.status !== "completed");
    // Pipeline order; "No stage" goes last.
    const position = (card: BoardCard): number => (card.stage === null ? Number.MAX_SAFE_INTEGER : (card.stageIndex ?? 0));
    const stages: string[] = [...new Set([...open].sort((a, b) => position(a) - position(b)).map(stageOf))];
    return [...stages.map((title) => ({ title, cards: open.filter((card) => stageOf(card) === title) })), completed];
  }
  return [
    // Attention first.
    ...(["waiting", "stalled", "working", "background", "delivered"] as const).map((status) => ({
      title: status.charAt(0).toUpperCase() + status.slice(1),
      status,
      cards: withStatus(...(status === "waiting" ? [status, ...BLOCKED_STATES] : status === "working" ? WORKING_STATES : [status])),
    })),
    // Idle under the threshold is none of the five.
    ...(cards.some((card) => card.status === "idle") ? [{ title: "Idle", status: "idle" as const, cards: withStatus("idle") }] : []),
    // Codex, Cursor or no agent report no state; they must not disappear from the board.
    ...(cards.some((card) => NO_STATUS.includes(card.status)) ? [{ title: "No status", cards: withStatus(...NO_STATUS) }] : []),
    completed,
  ];
}
