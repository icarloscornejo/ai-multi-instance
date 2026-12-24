import { describe, expect, it } from "vitest";
import { adjacentChild, buildCards, buildColumns, cardStatus, hasStages, stageStep, type BoardCard, type BoardSources } from "./boardModel";
import { hookWords } from "./hooks/useAgentStates";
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
    "stalled-kid": { state: "idle", childState: "stalled", updatedAt: "2026-11-02T09:00:00Z", needSince: "2026-11-02T09:10:00Z" },
    "busy-kid": { state: "working", updatedAt: "2026-11-02T10:00:00Z" },
    "asking-kid": { state: "waiting", updatedAt: "2026-11-02T10:00:00Z", needSince: "2026-11-02T10:00:00Z" },
    stranger: { state: "working", updatedAt: "2026-11-02T10:00:00Z" },
  },
  history: [],
  sessionData: {},
  liveStatus: {},
  ...extra,
});

const ALL = { search: "", repo: "All", group: "status" } as const;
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

  it("subtitles with name (only when tagged), repo and stage; times from the start; details provider or result", () => {
    const cards = buildCards(
      sources({
        sessionData: { "stalled-kid": { snapshot: { stages: { names: ["Plan", "Code"], current: 1 } } } },
        history: [record({ result: { status: "failed", text: "Verification failed" } }), record({ recordId: "r2" })],
      }),
    );
    const pick = (title: string) => cards.filter((card) => card.title === title);
    expect(pick("ABC-1")[0].subtitle).toBe("stalled-kid · shop");
    expect(pick("ABC-1")[0].step).toBe(2);
    expect(pick("busy-kid")[0].subtitle).toBe("api");
    expect(pick("busy-kid")[0].at).toBe("2026-11-01T00:00:00Z");
    expect(pick("old-child").map((card) => [card.detail, card.at])).toEqual([
      ["Verification failed", "2026-11-02T09:00:00Z"],
      ["Closed", "2026-11-02T09:00:00Z"],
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

describe("stage bar", () => {
  const five = ["ac", "plan", "build", "verify", "wrapup"];

  it("maps five names by position, whatever they are called", () => {
    expect(stageStep({ names: five, current: 0 })).toBe(0);
    expect(stageStep({ names: five, current: 4 })).toBe(4);
    expect(stageStep({ names: ["a", "b", "c", "d", "e"], current: 3 })).toBe(3);
  });

  it("maps other counts by known names, ignoring case", () => {
    expect(stageStep({ names: ["Intake", "PLAN"], current: 1 })).toBe(1);
    expect(stageStep({ names: ["code", "Test", "commit"], current: 0 })).toBe(2);
    expect(stageStep({ names: ["ac", "build", "verify", "wrapup"], current: 3 })).toBe(4);
  });

  it("gives no bar for anything it cannot read", () => {
    const unreadable: unknown[] = [
      undefined,
      null,
      {},
      { names: "plan", current: 0 },
      { names: [], current: 0 },
      { names: ["", "plan"], current: 1 },
      { names: five, current: "2" },
      { names: five, current: 1.5 },
      { names: five, current: -1 },
      { names: five, current: 5 },
      { names: ["Research", "Implement", "Validate"], current: 1 },
      { names: ["plan", "mystery"], current: 0 },
      { names: [1, 2, 3, 4, 5], current: 0 },
    ];
    for (const stages of unreadable) expect(stageStep(stages), JSON.stringify(stages)).toBeNull();
  });

  it("shows all steps done only for a completed record, and keeps the stage word without a bar", () => {
    const cards = buildCards(
      sources({
        sessionData: { "busy-kid": { snapshot: { stages: { names: ["Research", "Implement"], current: 1 } } } },
        history: [
          record({ result: { status: "completed", text: "" } }),
          record({ recordId: "r2", result: { status: "failed", text: "" } }),
          record({ recordId: "r3", result: { status: "cancelled", text: "" } }),
          record({ recordId: "r4" }),
        ],
      }),
    );
    expect(cards.filter((card) => card.instanceId === null).map((card) => card.step)).toEqual([5, null, null, null]);
    const busy = cards.find((card) => card.key === "busy-kid");
    expect([busy?.step, busy?.subtitle]).toEqual([null, "api · Implement"]);
  });
});

describe("card links", () => {
  it("keeps the http issue link of open and closed sessions, and nothing else", () => {
    const link = "https://jira.example/browse/ABC-1";
    const cards = buildCards(
      sources({
        instances: [
          instance("linked", { parentId: "boss", tag: { label: "ABC-1", link } }),
          instance("unsafe", { parentId: "boss", tag: { label: "x", link: "javascript:alert(1)" } }),
          instance("plain", { parentId: "boss" }),
        ],
        history: [record({ tag: { label: "ABC-1", link } })],
      }),
    );
    expect(cards.map((card) => card.link)).toEqual([link, null, null, link]);
  });
});

describe("buildColumns", () => {
  const cards = buildCards(sources({ history: [record({})] }));

  const FIVE: string[] = ["Waiting", "Stalled", "Working", "Background", "Delivered"];

  it("has a column per state, with Idle and No status only when needed", () => {
    const columns = buildColumns(cards, ALL);
    expect(columns.map((column) => column.title)).toEqual([...FIVE, "Idle", "No status", "Completed today"]);
    expect(columns.slice(0, 5).map((column) => column.status)).toEqual(["waiting", "stalled", "working", "background", "delivered"]);
    expect(titles(columns[0].cards)).toEqual(["asking-kid"]);
    expect(titles(columns[1].cards)).toEqual(["ABC-1"]);
    expect(titles(columns[5].cards)).toEqual(["idle-kid"]);
    const without = buildColumns(cards.filter((card) => !["none", "idle"].includes(card.status)), ALL);
    expect(without.map((column) => column.title)).toEqual([...FIVE, "Completed today"]);
  });

  it("searches title, name and repo and filters by repository, keeping the columns", () => {
    const found = buildColumns(cards, { ...ALL, search: "API" });
    expect(found.flatMap((column) => titles(column.cards))).toEqual(["busy-kid"]);
    expect(found.map((column) => column.title)).toContain("Delivered");
    expect(buildColumns(cards, { ...ALL, search: "stalled-kid" }).flatMap((column) => titles(column.cards))).toEqual(["ABC-1"]);
    expect(buildColumns(cards, { ...ALL, repo: "legacy" }).flatMap((column) => titles(column.cards))).toEqual(["old-child"]);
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
    expect(columns.map((column) => column.title)).toEqual(["Code", "No stage", "Completed today"]);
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

describe("hook based child states", () => {
  const entry = (childState: "limited" | "error" | "blocked_by_dialog" | "ended" | "unknown") =>
    ({ state: "idle", childState, updatedAt: "2026-11-02T10:00:00Z" }) as const;
  const cards = buildCards(
    sources({
      entries: {
        "idle-kid": entry("limited"),
        "stalled-kid": entry("error"),
        "busy-kid": entry("blocked_by_dialog"),
        "asking-kid": entry("ended"),
        "codex-kid": entry("unknown"),
      },
    }),
  );

  it("keeps every card on the board: what needs the person under Waiting, the rest under No status", () => {
    const columns = buildColumns(cards, ALL);
    const column = (title: string): string[] => titles(columns.find((one) => one.title === title)?.cards ?? []);
    expect(column("Waiting")).toEqual(["idle-kid", "ABC-1", "busy-kid"]);
    expect(column("No status")).toEqual(["asking-kid", "codex-kid"]);
    expect(cards.map((card) => card.word)).toEqual(["limited", "error", "blocked_by_dialog", "ended", "unknown"]);
  });

  it("keeps a card with any reported state in a column", () => {
    const states = ["your_turn", "orchestrator_silent", "unattended", "attention", "orchestrator_turn", "checking", "fixing", "waiting_answer", "paused", "closing", "merge_train", "testing"] as const;
    for (const state of states) {
      const one = buildCards(sources({ entries: { "idle-kid": { state: "idle", updatedAt: "x", reported: { state, orchestrator: "Atlas" } } } }));
      const column = buildColumns(one, ALL).find((found) => found.cards.some((card) => card.key === "idle-kid"));
      const needs = ["your_turn", "orchestrator_silent", "unattended", "attention"].includes(state);
      expect(column?.title, state).toBe(needs ? "Waiting" : "Working");
    }
  });

  it("gives restart and answers no hook word for a child that cannot take them", () => {
    expect(hookWords({ a: entry("limited"), b: entry("ended"), c: entry("unknown"), d: entry("blocked_by_dialog") }))
      .toEqual({ a: "idle" });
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
    // The server decides; the web never works it out from needSince again.
    expect(cardStatus({ state: "idle", updatedAt: "x", needSince: "x" })).toBe("idle");
    for (const childState of ["stalled", "background", "delivered"] as const) {
      expect(cardStatus({ state: "idle", childState, updatedAt: "x" })).toBe(childState);
    }
    expect(cardStatus({ state: "working", updatedAt: "x" })).toBe("working");
  });
});
