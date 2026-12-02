import { describe, expect, it } from "vitest";
import { groupInstances, reorderNormal } from "./railGroups";
import type { Instance } from "./types";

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

describe("groupInstances", () => {
  it("given children of an orchestrator when grouped then they never appear as normal", () => {
    const grouped = groupInstances([make("c1", { parentId: "o1" }), make("n1"), orchestrator("o1"), orchestrator("o2")]);
    expect(grouped.groups.map((group) => [group.orchestrator.id, ids(group.children)])).toEqual([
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
