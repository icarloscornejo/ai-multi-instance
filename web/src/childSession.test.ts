import { describe, expect, it } from "vitest";
import { adjacentChild, childStatus, costText } from "./childSession";
import { hookWords } from "./hooks/useAgentStates";
import type { Instance, LiveStatus } from "./types";

const instance = (id: string, extra: Partial<Instance> = {}): Instance => ({ id, label: id, ...extra }) as Instance;
const live = (extra: Partial<LiveStatus>): LiveStatus => ({ available: true, ...extra });

describe("adjacentChild", () => {
  const list: Instance[] = [instance("boss"), instance("one", { parentId: "boss" }), instance("other", { parentId: "else" }), instance("two", { parentId: "boss" })];

  it("walks the siblings in list order and wraps, skipping other parents", () => {
    expect(adjacentChild(list, "one", 1)).toBe("two");
    expect(adjacentChild(list, "two", 1)).toBe("one");
    expect(adjacentChild(list, "one", -1)).toBe("two");
    expect(adjacentChild(list, "other", 1)).toBe("other");
  });
});

describe("childStatus", () => {
  it("reads the child state the server decided, else the agent state", () => {
    expect(childStatus(undefined)).toBeUndefined();
    expect(childStatus({ state: "idle", updatedAt: "x", needSince: "x" })).toBe("idle");
    for (const childState of ["stalled", "background", "delivered"] as const) {
      expect(childStatus({ state: "idle", childState, updatedAt: "x" })).toBe(childState);
    }
    expect(childStatus({ state: "working", updatedAt: "x" })).toBe("working");
    expect(childStatus({ state: "idle", updatedAt: "x", reported: { state: "testing", orchestrator: "Atlas" } })).toBe("testing");
  });
});

describe("costText", () => {
  it("prefers native cost, then external cost, then tokens, and never sums", () => {
    expect(costText(live({ sessionCostUsd: 1.5, inputTokens: 10 }), { snapshot: { cost: 9 } } as never)).toBe("$1.50");
    expect(costText(live({ sessionCostUsd: 0, inputTokens: 10 }), { snapshot: { cost: 3 } } as never)).toBe("$3.00");
    expect(costText(live({ inputTokens: 1000, outputTokens: 500 }), undefined)).toBe("1.5k tokens");
    expect(costText(undefined, undefined)).toBeNull();
  });
});

describe("hookWords", () => {
  it("gives restart and answers no hook word for a child that cannot take them", () => {
    const entry = (childState: "limited" | "ended" | "unknown" | "blocked_by_dialog") =>
      ({ state: "idle", childState, updatedAt: "x" }) as const;
    expect(hookWords({ a: entry("limited"), b: entry("ended"), c: entry("unknown"), d: entry("blocked_by_dialog") }))
      .toEqual({ a: "idle" });
  });
});
