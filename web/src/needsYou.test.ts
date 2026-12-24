import { describe, expect, it } from "vitest";
import { hookWords } from "./hooks/useAgentStates";
import { formatWaited, isOpenOldestKey, listNeeds } from "./needsYou";
import type { AgentStatesResponse, Instance } from "./types";
import { eachRow } from "../../test-support/eachRow";

const instance = (id: string, extra: Partial<Instance> = {}): Instance => ({ id, label: id, ...extra }) as Instance;
const INSTANCES: Instance[] = [
  instance("boss", { orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7 } } }),
  instance("kid", { parentId: "boss" }),
  instance("solo"),
  instance("busy"),
];

describe("listNeeds", () => {
  const entries: AgentStatesResponse = {
    // Numerically after "kid" although it sorts before it as a string.
    solo: { state: "waiting", updatedAt: "x", needSince: "2026-11-02T10:10:00Z" },
    kid: { state: "idle", updatedAt: "x", needSince: "2026-11-02T10:09:59.500Z" },
    boss: { state: "waiting", updatedAt: "x", needSince: "2026-11-02T10:00:00Z" },
    busy: { state: "working", updatedAt: "x" },
    ghost: { state: "waiting", updatedAt: "x", needSince: "2026-11-02T09:00:00Z" },
  };

  it("lists waiting and stalled sessions oldest first with their parent", () => {
    const needs = listNeeds(entries, INSTANCES);
    expect(needs.map((need) => [need.instance.id, need.kind, need.parent?.id])).toEqual([
      ["boss", "waiting", undefined],
      ["kid", "stalled", "boss"],
      ["solo", "waiting", undefined],
    ]);
  });

  it("is not disturbed by the conductors list of the same answer", () => {
    const answer = { ...entries, conductors: [] } as unknown as AgentStatesResponse;
    expect(listNeeds(answer, INSTANCES)).toEqual(listNeeds(entries, INSTANCES));
    expect(hookWords(answer).solo).toBe("waiting");
  });

  it("names the parent of a conductor's child, which has no instance", () => {
    const needs = listNeeds(
      { drvr1: { state: "waiting", updatedAt: "x", needSince: "2026-11-02T10:00:00Z" }, kid: { state: "waiting", updatedAt: "x", needSince: "2026-11-02T10:01:00Z" } },
      [...INSTANCES, instance("drvr1", { parentId: "conductor:drvr" })],
    );
    expect(needs.map((need) => [need.instance.id, need.parentName])).toEqual([["drvr1", "drvr"], ["kid", "boss"]]);
  });

  it("says a limit or an error instead of a question", () => {
    const entry = { state: "idle", updatedAt: "x", needSince: "2026-11-02T10:00:00Z" } as const;
    const needs = listNeeds({ busy: { ...entry, childState: "limited" }, solo: { ...entry, childState: "error" } }, INSTANCES);
    expect(needs.map((need) => need.state)).toEqual(["limited", "error"]);
  });

  it("breaks a tie by id", () => {
    const since = "2026-11-02T10:00:00Z";
    const tied: AgentStatesResponse = {
      solo: { state: "waiting", updatedAt: since, needSince: since },
      busy: { state: "waiting", updatedAt: since, needSince: since },
    };
    expect(listNeeds(tied, INSTANCES).map((need) => need.instance.id)).toEqual(["busy", "solo"]);
  });

  it("tells a possible wait apart from a verified one", () => {
    const since = "2026-11-02T10:00:00Z";
    const entry = { state: "waiting", updatedAt: since, needSince: since } as const;
    const needs = listNeeds({ busy: { ...entry, wait: "possible" }, solo: { ...entry, wait: "pending" } }, INSTANCES);
    expect(needs.map((need) => need.kind)).toEqual(["possible", "waiting"]);
  });
});

describe("isOpenOldestKey", () => {
  // Stands in for an element: closest() answers whether it sits inside a typing control.
  const element = (typing: boolean) => ({ closest: () => (typing ? {} : null) }) as unknown as EventTarget;
  const key = (extra: Partial<KeyboardEvent> = {}): KeyboardEvent =>
    ({ key: "n", ctrlKey: false, metaKey: false, altKey: false, repeat: false, defaultPrevented: false, target: element(false), ...extra }) as KeyboardEvent;

  it("accepts <row> outside a typing control (every row)", () => eachRow(["n", "N"], (value) => {
    expect(isOpenOldestKey(key({ key: value }))).toBe(true);
  }));

  it("ignores <row> (every row)", () => eachRow([
    ["another key", { key: "m" }],
    ["Ctrl", { ctrlKey: true }],
    ["Meta", { metaKey: true }],
    ["Alt", { altKey: true }],
    ["a repeat", { repeat: true }],
    ["a handled event", { defaultPrevented: true }],
    ["typing in the terminal or a field", { target: element(true) }],
  ], (_name, extra) => {
    expect(isOpenOldestKey(key(extra))).toBe(false);
  }));
});

describe("formatWaited", () => {
  const since = "2026-11-02T10:00:00Z";
  it("after <row> seconds shows <row> (every row)", () => eachRow([
    [30, "<1m"],
    [12 * 60, "12m"],
    [125 * 60, "2h 5m"],
    [-5, "<1m"],
  ], (seconds, expected) => {
    expect(formatWaited(since, Date.parse(since) + seconds * 1000)).toBe(expected);
  }));
});
