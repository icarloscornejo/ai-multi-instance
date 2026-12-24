import { describe, expect, it } from "vitest";
import { childrenOf, conductorName, groupInstances, remoteLabel, reorderNormal } from "./railGroups";
import type { Instance, ReportedConductor } from "./types";

const make = (id: string, extra: Partial<Instance> = {}): Instance => ({
  id,
  label: id,
  locationPath: "/tmp/shop",
  tmuxSession: id,
  provider: "claude",
  command: "claude",
  model: null,
  effort: null,
  fontSize: 13,
  createdAt: "2026-03-02T12:00:00.000Z",
  ...extra,
});
const orchestrator = (id: string): Instance =>
  make(id, { orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7 } } });
const ids = (instances: Instance[]): string[] => instances.map((instance) => instance.id);

describe("groupInstances with a conductor", () => {
  it("given children of a conductor when grouped then they sit under its name and never as normal", () => {
    const grouped = groupInstances([make("c1", { parentId: "conductor:drvr" }), make("n1"), make("c2", { parentId: "conductor:drvr" })]);
    expect(grouped.conductors.map((group) => [group.name, ids(group.children)])).toEqual([["drvr", ["c1", "c2"]]]);
    expect(ids(grouped.normal)).toEqual(["n1"]);
    expect(grouped.groups).toEqual([]);
  });

  it("reads the conductor name out of a parent id", () => {
    expect([conductorName("conductor:drvr"), conductorName("o1"), conductorName(undefined)]).toEqual(["drvr", undefined, undefined]);
  });
});

describe("groupInstances", () => {
  it("given children of an orchestrator when grouped then they never appear as normal", () => {
    const grouped = groupInstances([make("c1", { parentId: "o1" }), make("n1"), orchestrator("o1"), orchestrator("o2")]);
    expect(grouped.groups.map((group) => [group.id, ids(group.children)])).toEqual([
      ["o1", ["c1"]],
      ["o2", []],
    ]);
    expect(ids(grouped.normal)).toEqual(["n1"]);
  });

  it("given a detached or dangling child when grouped then it is a normal instance", () => {
    const grouped = groupInstances([make("detached", { tag: { label: "MI-1" } }), make("dangling", { parentId: "gone" })]);
    expect(grouped.groups).toEqual([]);
    expect(ids(grouped.normal)).toEqual(["detached", "dangling"]);
  });
});

describe("groupInstances with reported conductors", () => {
  const boss = make("o1", { label: "Atlas", orchestrator: orchestrator("o1").orchestrator });
  const kid = (id: string, conductor: string): Instance => make(id, { parentId: `conductor:${conductor}` });
  const reported = (name: string, extra: Partial<ReportedConductor> = {}): ReportedConductor => ({
    name,
    orchestrator: { name: "Atlas", computer: "desk", sameComputer: true },
    children: [],
    reportAgeMs: 0,
    ...extra,
  });
  const remote = { name: "Atlas", computer: "Studio Laptop", sameComputer: false };
  const tree = (grouped: ReturnType<typeof groupInstances>) => ({
    groups: grouped.groups.map((group) => [
      group.orchestrator?.id ?? remoteLabel(group.remote!),
      group.conductors.map((one) => [one.name, ids(one.children)]),
      ids(group.children),
    ]),
    loose: grouped.conductors.map((one) => [one.name, ids(one.children)]),
    normal: ids(grouped.normal),
  });

  it("puts drivers, busy or free, under their orchestrator with their children inside", () => {
    const grouped = groupInstances([boss, kid("c1", "north")], [reported("north"), reported("south")]);
    expect(tree(grouped)).toEqual({ groups: [["o1", [["north", ["c1"]], ["south", []]], []]], loose: [], normal: [] });
  });

  it("keeps an orchestrator's own instances beside its drivers", () => {
    const grouped = groupInstances([boss, make("own", { parentId: "o1" }), kid("c1", "north")], [reported("north")]);
    expect(tree(grouped).groups).toEqual([["o1", [["north", ["c1"]]], ["own"]]]);
    expect(childrenOf(grouped.groups[0]).map((child) => child.id)).toEqual(["c1", "own"]);
  });

  it("claims for a driver the children the report names, never a detached one", () => {
    const grouped = groupInstances(
      [boss, make("c1", { parentId: "o1" }), make("detached")],
      [reported("north", { children: ["c1", "detached"] })],
    );
    expect(tree(grouped)).toEqual({ groups: [["o1", [["north", ["c1"]]], []]], loose: [], normal: ["detached"] });
  });

  it("shows one row per orchestrator of another computer, by name and computer", () => {
    const grouped = groupInstances(
      [boss],
      [
        reported("north", { orchestrator: remote }),
        reported("south", { orchestrator: remote }),
        reported("east", { orchestrator: { ...remote, computer: "Attic" } }),
      ],
    );
    expect(tree(grouped).groups).toEqual([
      ["o1", [], []],
      ["Atlas (Studio Laptop)", [["north", []], ["south", []]], []],
      ["Atlas (Attic)", [["east", []]], []],
    ]);
    expect(new Set(grouped.groups.map((group) => group.id)).size).toBe(3);
  });

  it("leaves a driver on its own when no session here has the reported name", () => {
    const grouped = groupInstances([boss], [reported("north", { orchestrator: { name: "Other", computer: "desk", sameComputer: true } })]);
    expect(tree(grouped)).toEqual({ groups: [["o1", [], []]], loose: [["north", []]], normal: [] });
  });

  it("says a driver is silent after five minutes, and not one that never reported", () => {
    const silent = (age: number): boolean => groupInstances([boss], [reported("north", { reportAgeMs: age })]).groups[0].conductors[0].silent;
    expect([silent(300_000), silent(300_001), silent(-1)]).toEqual([false, true, true]);
    expect(groupInstances([kid("c1", "north")]).conductors[0].silent).toBe(false);
  });
});

describe("reorderNormal", () => {
  const all: string[] = ["n1", "o1", "n2", "c1", "n3"];
  const normal: string[] = ["n1", "n2", "n3"];

  it("given a drag between normal rows when reordered then other slots do not move", () => {
    expect(reorderNormal(all, normal, "n3", "n1")).toEqual(["n3", "o1", "n1", "c1", "n2"]);
  });

  it("given no valid target when reordered then nothing is saved", () => {
    expect(reorderNormal(all, normal, "n1", null)).toBeNull();
    expect(reorderNormal(all, normal, "n1", "n1")).toBeNull();
    expect(reorderNormal(all, normal, "n1", "c1")).toBeNull();
    expect(reorderNormal(all, normal, "c1", "n1")).toBeNull();
  });
});
