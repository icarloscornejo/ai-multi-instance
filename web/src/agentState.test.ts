import { describe, expect, it } from "vitest";
import { conductorsOf, shownState, sortByWaiting, STATES, type StatusKind } from "./agentState";
import { hookWords } from "./hooks/useAgentStates";
import { eachRow } from "../../test-support/eachRow";

describe("conductorsOf", () => {
  it("reads the reported conductors, and none where MI reports no list", () => {
    const north = { name: "north", orchestrator: { name: "atlas", sameComputer: true }, children: [] };
    expect(conductorsOf({ conductors: [north] } as never)).toEqual([north]);
    expect(conductorsOf({})).toEqual([]);
  });
});

type Item = { id: string };
const items: Item[] = ["a", "b", "c", "d", "e"].map((id) => ({ id }));

describe("hookWords", () => {
  it("drops a child behind a dialog and keeps a session of its own", () => {
    const entry = { state: "idle", updatedAt: "x", childState: "blocked_by_dialog" } as const;
    expect(hookWords({ kid: entry, solo: { ...entry, standalone: true } })).toEqual({ solo: "idle" });
  });
});

describe("sortByWaiting", () => {
  it("puts waiting instances first and keeps the stored order inside each group", () => {
    const sorted = sortByWaiting(items, { b: "idle", c: "waiting", d: "working", e: "waiting" });

    expect(sorted.map((item) => item.id)).toEqual(["c", "e", "a", "b", "d"]);
  });

  it("treats an instance with no state as not waiting", () => {
    expect(sortByWaiting(items, {}).map((item) => item.id)).toEqual(["a", "b", "c", "d", "e"]);
    expect(sortByWaiting(items, { e: "waiting" }).map((item) => item.id)).toEqual(["e", "a", "b", "c", "d"]);
  });

  it("does not mutate the input array", () => {
    const copy = [...items];

    const sorted = sortByWaiting(items, { e: "waiting" });

    expect(items).toEqual(copy);
    expect(sorted).not.toBe(items);
  });

  it("returns the same elements, not copies", () => {
    expect(sortByWaiting(items, { c: "waiting" })[0]).toBe(items[2]);
  });

  it("handles an empty list", () => {
    expect(sortByWaiting([], { a: "waiting" })).toEqual([]);
  });
});

describe("shownState", () => {
  const entry = { state: "idle", childState: "stalled", updatedAt: "x" } as const;

  it("takes the reported state, then the child state, then the hook's", () => {
    expect(shownState({ ...entry, reported: { state: "testing", orchestrator: "Atlas" } })).toBe("testing");
    expect(shownState(entry)).toBe("stalled");
    expect(shownState({ state: "idle", updatedAt: "x" })).toBe("idle");
    expect(shownState(undefined)).toBeUndefined();
  });

  it("sorts what the report says needs the person first", () => {
    const items = ["a", "b", "c", "d", "e"].map((id) => ({ id }));
    const sorted = sortByWaiting(items, { b: "testing", c: "your_turn", d: "orchestrator_silent", e: "unattended", a: "attention" });
    expect(sorted.map((item) => item.id)).toEqual(["a", "c", "d", "e", "b"]);
  });
});

describe("the table of states", () => {
  it("shows <row> with its name and tone (every row)", () => eachRow([
    ["waiting", "Your turn", "text-diff-removed"],
    ["limited", "Attention", "text-diff-removed"],
    ["error", "Attention", "text-diff-removed"],
    ["working", "Working", "text-status-ok"],
    ["background", "Working", "text-status-ok"],
    ["delivered", "Delivered", "text-status-ok"],
    ["idle", "Idle", "text-txt-secondary"],
    ["ended", "Offline", "text-txt-secondary"],
    ["stopped", "Offline", "text-txt-secondary"],
    ["stalled", "Stalled", "text-diff-removed"],
    ["orchestrator_turn", "Orchestrator's turn", "text-status-purple"],
    ["closing", "Closing", "text-status-info"],
  ] as const, (kind, name, tone) => {
    expect(STATES[kind as StatusKind]).toMatchObject({ name, tone });
  }));

  it("gives every kind a name and an icon", () => {
    for (const { name, icon, tone } of Object.values(STATES)) {
      expect(name && icon && tone).toBeTruthy();
    }
  });
});
