import { describe, expect, it } from "vitest";
import { adjacentChild, buildCards, buildColumns, cardStatus, hasStages, type BoardCard, type BoardSources } from "./boardModel";
import type { HistoryRecord, Instance, LiveStatus } from "./types";

const instance = (id: string, extra: Partial<Instance> = {}): Instance =>
  ({ id, label: id, locationPath: "/work/shop", createdAt: "2026-11-01T00:00:00Z", ...extra }) as Instance;

const BOSS: Instance = instance("boss", { orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7 } } });

const record = (extra: Partial<HistoryRecord>): HistoryRecord => ({
  recordId: "r1",
  id: "old",
  label: "old-child",
  tag: null,
  repo: "/work/legacy",
  branch: null,
  parentId: "boss",
  parentName: null,
  parentCreatedAt: BOSS.createdAt,
  result: null,
  costUsd: null,
  startedAt: "2026-11-02T08:00:00Z",
  endedAt: "2026-11-02T09:00:00Z",
  ...extra,
});

const live = (extra: Partial<LiveStatus>): LiveStatus => ({ available: true, ...extra });

const sources = (extra: Partial<BoardSources> = {}): BoardSources => ({
  orchestrator: BOSS,
  instances: [
    BOSS,
    instance("idle-kid", { parentId: "boss" }),
    instance("stalled-kid", { parentId: "boss", tag: { label: "ABC-1" } }),
    instance("busy-kid", { parentId: "boss", worktree: { sourcePath: "/work/api", branch: "x", created: true } }),
    instance("asking-kid", { parentId: "boss" }),
    instance("codex-kid", { parentId: "boss" }),
    instance("stranger"),
  ],
  entries: {
    "idle-kid": { state: "idle", updatedAt: "2026-11-02T10:00:00Z" },
    "stalled-kid": { state: "idle", updatedAt: "2026-11-02T09:00:00Z", needSince: "2026-11-02T09:10:00Z" },
    "busy-kid": { state: "working", updatedAt: "2026-11-02T10:00:00Z" },
    "asking-kid": { state: "waiting", updatedAt: "2026-11-02T10:00:00Z", needSince: "2026-11-02T10:00:00Z" },
    stranger: { state: "working", updatedAt: "2026-11-02T10:00:00Z" },
  },
  history: [],
  sessionData: {},
  liveStatus: {},
  ...extra,
});

const ALL = { search: "", status: "all", group: "status", hasJira: false } as const;
const titles = (cards: BoardCard[]): string[] => cards.map((card) => card.title);

describe("buildCards", () => {
  it("lists only this orchestrator's children with their status, repo and tag", () => {
    const cards = buildCards(sources());
    expect(cards.map((card) => [card.title, card.status, card.repo])).toEqual([
      ["idle-kid", "idle", "shop"],
      ["ABC-1", "stalled", "shop"],
      ["busy-kid", "working", "api"],
      ["asking-kid", "waiting", "shop"],
      ["codex-kid", "none", "shop"],
    ]);
  });

  it("adds closed records of this orchestrator only, matching its creation time", () => {
    const history = [
      record({}),
      record({ recordId: "r2", label: "done", result: { status: "completed", text: "" }, costUsd: 2 }),
      record({ recordId: "r3", label: "reused-id", parentCreatedAt: "2020-01-01T00:00:00Z" }),
      record({ recordId: "r4", label: "other", parentId: "else" }),
    ];
    const closed = buildCards(sources({ history })).filter((card) => card.status === "completed");
    expect(closed.map((card) => [card.title, card.word, card.repo, card.cost, card.instanceId])).toEqual([
      ["old-child", "Closed", "legacy", null, null],
      ["done", "Completed", "legacy", "$2.00", null],
    ]);
  });

  it("prefers native cost, then external cost, then tokens, and never sums", () => {
    const cards = buildCards(
      sources({
        liveStatus: {
          "idle-kid": live({ sessionCostUsd: 1.5, inputTokens: 10 }),
          "stalled-kid": live({ sessionCostUsd: 0, inputTokens: 10 }),
          "busy-kid": live({ inputTokens: 1000, outputTokens: 500 }),
        },
        sessionData: {
          "idle-kid": { snapshot: { cost: 9 } },
          "stalled-kid": { snapshot: { cost: 3 } },
        },
      }),
    );
    expect(cards.map((card) => card.cost)).toEqual(["$1.50", "$3.00", "1.5k tokens", null, null]);
  });
});

describe("buildColumns", () => {
  const cards = buildCards(sources({ history: [record({})] }));

  it("orders the columns, marks stalled first inside Idle and shows No status only when needed", () => {
    const columns = buildColumns(cards, ALL);
    expect(columns.map((column) => column.title)).toEqual(["Working", "Waiting", "Idle", "No status", "Completed"]);
    expect(titles(columns[2].cards)).toEqual(["ABC-1", "idle-kid"]);
    const without = buildColumns(cards.filter((card) => card.status !== "none"), { ...ALL, hasJira: true });
    expect(without.map((column) => column.title)).toEqual(["Queued", "Working", "Waiting", "Idle", "Completed"]);
    expect(without.map((column) => column.queue === true)).toEqual([true, false, false, false, false]);
  });

  it("searches title and repo and filters by status, keeping the columns", () => {
    const found = buildColumns(cards, { ...ALL, search: "API" });
    expect(found.flatMap((column) => titles(column.cards))).toEqual(["busy-kid"]);
    expect(found.map((column) => column.title)).toContain("Waiting");
    const stalled = buildColumns(cards, { ...ALL, status: "stalled" });
    expect(stalled.flatMap((column) => titles(column.cards))).toEqual(["ABC-1"]);
  });

  it("groups by stage with a No stage group, offered only when a child has stages", () => {
    expect(hasStages(cards)).toBe(false);
    const staged = buildCards(
      sources({
        history: [record({})],
        sessionData: { "busy-kid": { snapshot: { stages: { names: ["Plan", "Code"], current: 1 } } } },
      }),
    );
    expect(hasStages(staged)).toBe(true);
    const columns = buildColumns(staged, { ...ALL, group: "stages" });
    expect(columns.map((column) => column.title)).toEqual(["Code", "No stage", "Completed"]);
    expect(titles(columns[0].cards)).toEqual(["busy-kid"]);
  });

  it("orders stage columns by pipeline position, not by child order", () => {
    const at = (current: number) => ({ snapshot: { stages: { names: ["Plan", "Code"], current } } });
    const [first, second] = buildCards(sources({})).map((card) => card.instanceId as string);
    const staged = buildCards(sources({ sessionData: { [first]: at(1), [second]: at(0) } }));
    const columns = buildColumns(staged, { ...ALL, group: "stages" });
    expect(columns.map((column) => column.title).slice(0, 2)).toEqual(["Plan", "Code"]);
  });
});

describe("side panel helpers", () => {
  const list: Instance[] = [BOSS, instance("one", { parentId: "boss" }), instance("other", { parentId: "else" }), instance("two", { parentId: "boss" })];

  it("walks the siblings in list order and wraps, skipping other parents", () => {
    expect(adjacentChild(list, "one", 1)).toBe("two");
    expect(adjacentChild(list, "two", 1)).toBe("one");
    expect(adjacentChild(list, "one", -1)).toBe("two");
    expect(adjacentChild(list, "other", 1)).toBe("other");
  });

  it("reads the card status from the agent state", () => {
    expect(cardStatus(undefined)).toBe("none");
    expect(cardStatus({ state: "idle", updatedAt: "x", needSince: "x" })).toBe("stalled");
    expect(cardStatus({ state: "working", updatedAt: "x" })).toBe("working");
  });
});
