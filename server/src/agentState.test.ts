import { describe, expect, it, vi } from "vitest";
import { parseAgentStateFile, resolveAgentStates, type AgentState } from "./agentState";
import type { PaneAgent } from "./paneAgent";
import type { InstanceRecord } from "./types";
import { eachRow, eachRowAsync } from "../../test-support/eachRow";

function stateFile(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    state: "waiting",
    sessionId: "sess-1",
    paneJobPid: 4242,
    event: "PermissionRequest",
    updatedAt: "2026-11-02T10:00:00Z",
    ...overrides,
  });
}

function instance(id: string, overrides: Partial<InstanceRecord> = {}): InstanceRecord {
  return {
    id,
    label: id,
    locationPath: "/work/repo",
    tmuxSession: `ccdash-${id}`,
    provider: "claude",
    command: "claude",
    model: null,
    effort: null,
    fontSize: 13,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  } as InstanceRecord;
}

function agentOf(paneJobPid: number, provider: "claude" | "codex" | "cursor" = "claude"): PaneAgent {
  return { kind: "agent", provider, paneJobPid, agentPid: paneJobPid + 1, startedAtMs: 0, resumeId: null };
}

describe("parseAgentStateFile", () => {
  it("accepts the closed value <row> (every row)", () => eachRow(["waiting", "working", "idle"] as AgentState[], (state) => {
    expect(parseAgentStateFile(stateFile({ state }))).toMatchObject({ state, paneJobPid: 4242, updatedAt: "2026-11-02T10:00:00Z" });
  }));

  it("keeps the session id the hook wrote, so a restart can resume the right conversation", () => {
    expect(parseAgentStateFile(stateFile({ sessionId: "0198aaaa-bbbb-4ccc-8ddd-eeeeffff0001" }))).toMatchObject({
      sessionId: "0198aaaa-bbbb-4ccc-8ddd-eeeeffff0001",
    });
  });

  it("reports a null session id when it is <row>, without invalidating the file (every row)", () => eachRow([
    ["missing", stateFile({ sessionId: undefined })],
    ["a number", stateFile({ sessionId: 7 })],
    ["null", stateFile({ sessionId: null })],
  ], (_name, raw) => {
    expect(parseAgentStateFile(raw)).toMatchObject({ state: "waiting", paneJobPid: 4242, sessionId: null });
  }));

  it("returns null for <row> (every row)", () => eachRow([
    ["an unknown state string", stateFile({ state: "blocked" })],
    ["a non-string state", stateFile({ state: 3 })],
    ["a missing state", stateFile({ state: undefined })],
    ["a date that does not parse", stateFile({ updatedAt: "yesterday-ish" })],
    ["a missing date", stateFile({ updatedAt: undefined })],
    ["a missing paneJobPid", stateFile({ paneJobPid: undefined })],
    ["a null paneJobPid", stateFile({ paneJobPid: null })],
    ["a string paneJobPid", stateFile({ paneJobPid: "4242" })],
    ["invalid JSON", "{nope"],
    ["empty content", ""],
    ["JSON null", "null"],
    ["a JSON array", "[]"],
  ], (_name, raw) => {
    expect(parseAgentStateFile(raw)).toBeNull();
  }));
});

describe("resolveAgentStates", () => {
  it("returns the state and its timestamp for a Claude agent whose pane job matches the file", async () => {
    const result = await resolveAgentStates([instance("aaaa1111")], {
      readState: async () => stateFile({ state: "working" }),
      findAgent: async () => agentOf(4242),
    });

    expect(result).toEqual({ aaaa1111: { state: "working", updatedAt: "2026-11-02T10:00:00Z" } });
    expect(result.aaaa1111.needSince).toBeUndefined();
  });

  it("names the running turn, so a stop can say which one it saw", async () => {
    const result = await resolveAgentStates([instance("aaaa1111")], {
      readState: async () => stateFile({ state: "working", turnStartedAt: "2026-11-02T09:59:00Z" }),
      findAgent: async () => agentOf(4242),
    });

    expect(result.aaaa1111.turnStartedAt).toBe("2026-11-02T09:59:00Z");
  });

  it("omits the instance when <row> (every row)", async () => await eachRowAsync([
    ["the recorded pane job differs from the running one", agentOf(9999)],
    ["no agent is running", { kind: "none" } as PaneAgent],
    ["the probe could not tell", { kind: "unknown" } as PaneAgent],
    ["the detected agent is codex", agentOf(4242, "codex")],
    ["the detected agent is cursor", agentOf(4242, "cursor")],
  ], async (_name, agent) => {
    const result = await resolveAgentStates([instance("aaaa1111")], {
      readState: async () => stateFile(),
      findAgent: async () => agent,
    });

    expect(result).toEqual({});
  }));

  it("counts a hand-started Claude inside a dashboard pane whatever the instance provider is", async () => {
    const result = await resolveAgentStates([instance("aaaa1111", { provider: "custom" })], {
      readState: async () => stateFile(),
      findAgent: async () => agentOf(4242),
    });

    expect(Object.keys(result)).toEqual(["aaaa1111"]);
  });

  it("omits instances with no state file or an invalid one, and never probes the pane for them", async () => {
    const findAgent = vi.fn(async (_instance: InstanceRecord) => agentOf(4242));
    const files: Record<string, string | null> = {
      aaaa1111: null,
      bbbb2222: stateFile({ state: "bogus" }),
      cccc3333: "{broken",
      dddd4444: stateFile(),
    };

    const result = await resolveAgentStates(
      Object.keys(files).map((id) => instance(id)),
      { readState: async (id: string) => files[id], findAgent }
    );

    expect(Object.keys(result)).toEqual(["dddd4444"]);
    expect(findAgent).toHaveBeenCalledTimes(1);
    expect(findAgent).toHaveBeenCalledWith(expect.objectContaining({ id: "dddd4444" }));
  });

  it("asks for the state of registered instances only", async () => {
    const readState = vi.fn(async (_id: string) => null);

    const result = await resolveAgentStates([instance("aaaa1111")], { readState, findAgent: async () => agentOf(1) });

    expect(result).toEqual({});
    expect(readState.mock.calls.map((call) => call[0])).toEqual(["aaaa1111"]);
  });

  it("reports when a waiting need started from since, falling back to updatedAt", async () => {
    const files: Record<string, string> = {
      aaaa1111: stateFile({ since: "2026-11-02T09:50:00Z" }),
      bbbb2222: stateFile({ since: "not a date" }),
    };
    const result = await resolveAgentStates([instance("aaaa1111"), instance("bbbb2222")], {
      readState: async (id: string) => files[id],
      findAgent: async () => agentOf(4242),
    });

    expect(result.aaaa1111.needSince).toBe("2026-11-02T09:50:00Z");
    expect(result.bbbb2222.needSince).toBe("2026-11-02T10:00:00Z");
  });

  const SINCE = "2026-11-02T10:00:00Z";
  const orchestrator = instance("0rch0000", { orchestrator: { config: { idleThresholdMinutes: 5, historyRetentionDays: 30 } } });
  const idleEntry = async (target: InstanceRecord, minutesLater: number, extraMs: number = 0) => {
    const result = await resolveAgentStates(
      [orchestrator, target],
      { readState: async () => stateFile({ state: "idle", since: SINCE }), findAgent: async () => agentOf(4242) },
      Date.parse(SINCE) + minutesLater * 60_000 + extraMs
    );
    return result[target.id];
  };

  it("does not stall an idle child <row> (every row)", async () => await eachRowAsync([
    ["below the threshold", 4, 0],
    ["exactly at the threshold", 5, 0],
  ], async (_name, minutes, extraMs) => {
    expect((await idleEntry(instance("c1", { parentId: "0rch0000" }), minutes, extraMs)).needSince).toBeUndefined();
  }));

  it("stalls an idle child past its parent's threshold, dated at the crossing, and keeps it idle", async () => {
    expect(await idleEntry(instance("c1", { parentId: "0rch0000" }), 5, 1)).toMatchObject({
      state: "idle",
      needSince: "2026-11-02T10:05:00.000Z",
    });
  });

  it("never stalls <row> (every row)", async () => await eachRowAsync([
    ["a standalone instance", instance("solo")],
    ["the orchestrator itself", orchestrator],
    ["a child of an unknown parent", instance("c2", { parentId: "gone" })],
    ["a child of a plain instance", instance("c3", { parentId: "c3" })],
  ], async (_name, target) => {
    expect((await idleEntry(target, 600)).needSince).toBeUndefined();
  }));

  it("flags only an idle child past the threshold as stalled", async () => {
    const child: InstanceRecord = instance("c1", { parentId: "0rch0000" });
    expect((await idleEntry(child, 5, 1)).stalled).toBe(true);
    for (const minutes of [4, 5]) expect((await idleEntry(child, minutes)).stalled).toBeUndefined();
  });

  it("never flags a <row> child as stalled (every row)", async () => await eachRowAsync(["working", "waiting"], async (state) => {
    const result = await resolveAgentStates(
      [orchestrator, instance("c1", { parentId: "0rch0000" })],
      { readState: async () => stateFile({ state, since: SINCE }), findAgent: async () => agentOf(4242) },
      Date.parse(SINCE) + 600 * 60_000
    );
    expect(result.c1.state).toBe(state);
    expect(result.c1.stalled).toBeUndefined();
  }));

  it("returns an empty map for no instances", async () => {
    expect(await resolveAgentStates([], { readState: async () => null, findAgent: async () => ({ kind: "none" }) })).toEqual({});
  });
});

describe("child states", () => {
  const SINCE = "2026-11-02T10:00:00Z";
  const SINCE_MS: number = Date.parse(SINCE);
  const boss: InstanceRecord = instance("boss0000", {
    orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7 } },
  });
  const child: InstanceRecord = instance("child111", { parentId: "boss0000" });
  const delivery = { key: "MI-67", sha: "abc1234", deliveredAt: "2026-11-02T09:59:00.000Z" };

  interface Scene {
    file?: Record<string, unknown>;
    background?: boolean;
    delivered?: boolean;
    minutes?: number;
  }

  async function childEntry({ file = {}, background = false, delivered = false, minutes = 1 }: Scene = {}) {
    const result = await resolveAgentStates(
      [boss, child],
      {
        readState: async (id) => (id === child.id ? stateFile({ state: "idle", since: SINCE, updatedAt: SINCE, ...file }) : null),
        findAgent: async () => agentOf(4242),
        readPaneBackground: async () => background,
        readDelivery: async () => (delivered ? delivery : null),
      },
      SINCE_MS + minutes * 60_000
    );
    return result[child.id];
  }

  it("reports <row> (every row)", async () => await eachRowAsync([
    ["working", { file: { state: "working" } }, "working"],
    ["waiting", { file: { state: "waiting" } }, "waiting"],
    ["waiting over everything else", { file: { state: "waiting" }, background: true, delivered: true }, "waiting"],
    ["working over a delivery and a shell", { file: { state: "working" }, background: true, delivered: true }, "working"],
    ["delivered over a shell", { background: true, delivered: true, minutes: 60 }, "delivered"],
    ["idle with a shell", { background: true }, "background"],
    ["a shell past the threshold", { background: true, minutes: 60 }, "background"],
    ["idle under the threshold", { minutes: 9 }, "idle"],
    ["idle past the threshold", { minutes: 11 }, "stalled"],
    ["delivery recorded by the hook", { file: { delivery }, minutes: 60 }, "delivered"],
  ], async (_name, scene, expected) => {
    expect((await childEntry(scene))?.childState).toBe(expected);
  }));

  it("gives a delivered child its delivery time and nothing that asks for the person", async () => {
    const entry = await childEntry({ delivered: true, minutes: 60 });
    expect(entry).toMatchObject({ state: "idle", deliveredAt: delivery.deliveredAt });
    expect(entry?.needSince).toBeUndefined();
  });

  it("asks for the person only when waiting or stalled", async () => {
    expect((await childEntry({ background: true, minutes: 60 }))?.needSince).toBeUndefined();
    expect((await childEntry({ minutes: 11 }))?.needSince).toBe("2026-11-02T10:10:00.000Z");
    expect((await childEntry({ file: { state: "waiting" } }))?.needSince).toBe(SINCE);
  });

  it("only looks at the pane and the delivery of an idle child", async () => {
    const readPaneBackground = vi.fn(async () => false);
    const readDelivery = vi.fn(async () => null);
    await resolveAgentStates([boss, child], {
      readState: async (id) => (id === child.id ? stateFile({ state: "working" }) : null),
      findAgent: async () => agentOf(4242),
      readPaneBackground,
      readDelivery,
    });
    expect(readPaneBackground).not.toHaveBeenCalled();
    expect(readDelivery).not.toHaveBeenCalled();
  });

  it("looks for a delivery file written since the turn began", async () => {
    const readDelivery = vi.fn(async (_instance: InstanceRecord, _sinceMs: number) => null);
    await resolveAgentStates([boss, child], {
      readState: async (id) => (id === child.id ? stateFile({ state: "idle", turnStartedAt: SINCE }) : null),
      findAgent: async () => agentOf(4242),
      readDelivery,
    });
    expect(readDelivery).toHaveBeenCalledWith(expect.objectContaining({ id: child.id }), SINCE_MS);
  });

  it("keeps the others when one pane or file read fails", async () => {
    const failing = async (): Promise<never> => {
      throw new Error("gone");
    };
    const result = await resolveAgentStates(
      [boss, child],
      {
        readState: async (id) => (id === child.id ? stateFile({ state: "idle", since: SINCE }) : null),
        findAgent: async () => agentOf(4242),
        readPaneBackground: failing,
        readDelivery: failing,
      },
      SINCE_MS + 60_000
    );
    expect(result[child.id]?.childState).toBe("idle");
  });

  it("reads no delivery file in a folder two children share", async () => {
    const readDelivery = vi.fn(async () => delivery);
    const result = await resolveAgentStates([boss, child, instance("child222", { parentId: boss.id })], {
      readState: async (id) => (id === child.id ? stateFile({ state: "idle" }) : null),
      findAgent: async () => agentOf(4242),
      readDelivery,
    });
    expect(result[child.id]?.deliveredAt).toBeUndefined();
    expect(readDelivery).not.toHaveBeenCalled();
  });

  it("drops <row> from the state file (every row)", () => eachRow([
    ["a bad sha", { delivery: { ...delivery, sha: "rm -rf" } }],
    ["a bad key", { delivery: { ...delivery, key: "x" } }],
    ["a non-object", { delivery: "DONE" }],
    ["a bad turn start", { turnStartedAt: "soon" }],
  ], (_name, extra) => {
    const parsed = parseAgentStateFile(stateFile(extra));
    expect(parsed).not.toBeNull();
    expect(parsed).not.toHaveProperty("delivery");
    expect(parsed).not.toHaveProperty("turnStartedAt");
  }));

  it("gives no child state to a session without its orchestrator in the list", async () => {
    const result = await resolveAgentStates([instance("aaaa1111")], {
      readState: async () => stateFile(),
      findAgent: async () => agentOf(4242),
    });
    expect(result.aaaa1111.childState).toBeUndefined();
  });
});

describe("waiting requests", () => {
  const RULE: string = "─".repeat(60);
  const DIALOG: string = [RULE, " Do you want to proceed?", " ❯ 1. Yes", "   2. No", " esc to cancel"].join("\n");
  const inputBox = (above: string = "⏺ Done.", footer: string = "  ⏸ manual mode on"): string =>
    [above, RULE, "❯ ", RULE, footer].join("\n");
  const ASKED = "2026-11-02T10:00:00Z";
  const boss: InstanceRecord = instance("0rch0000", { orchestrator: { config: { idleThresholdMinutes: 5, historyRetentionDays: 30 } } });
  const resolve = async (
    pane: string | Error,
    file: Record<string, unknown> = {},
    target: InstanceRecord = instance("aaaa1111"),
    minutesLater: number = 1
  ) => {
    const result = await resolveAgentStates(
      [boss, target],
      {
        readState: async (id: string) => (id === target.id ? stateFile(file) : null),
        findAgent: async () => agentOf(4242),
        readScreen: async () => {
          if (pane instanceof Error) throw pane;
          return pane;
        },
      },
      Date.parse(ASKED) + minutesLater * 60_000
    );
    return result[target.id];
  };

  it("is verified pending while its dialog is on screen", async () => {
    expect(await resolve(DIALOG)).toMatchObject({ state: "waiting", wait: "pending", needSince: ASKED });
  });

  it("is gone when answered in the terminal: <row> (every row)", async () => await eachRowAsync([
    ["working while the tool runs", inputBox("✻ Beaming… (5s · esc to interrupt)"), "working"],
    ["idle once dismissed", inputBox(), "idle"],
  ], async (_name, pane, state) => {
    const entry = await resolve(pane);
    expect(entry).toMatchObject({ state });
    expect(entry.needSince).toBeUndefined();
    expect(entry.wait).toBeUndefined();
  }));

  it("does not turn a resolved child into a stalled one", async () => {
    const entry = await resolve(inputBox(), {}, instance("c1", { parentId: "0rch0000" }), 60);
    expect(entry).toMatchObject({ state: "idle", childState: "idle" });
    expect(entry.needSince).toBeUndefined();
  });

  it("is only a possible wait when <row> (every row)", async () => await eachRowAsync([
    ["the screen cannot be read", new Error("no pane"), {}, 1],
    ["the screen says nothing", "$ ", {}, 1],
    ["the dialog may not be drawn yet", inputBox(), { since: "2026-11-02T09:00:00Z" }, 0],
    ["a background agent asked", inputBox(), { event: "Notification", notification: "agent_needs_input" }, 1],
    ["work runs in the background", inputBox("⏺ Done.", "  ⏵⏵ accept edits on · 1 shell"), {}, 1],
  ], async (_name, pane, file, minutesLater) => {
    expect(await resolve(pane, file, instance("aaaa1111"), minutesLater)).toMatchObject({ state: "waiting", wait: "possible" });
  }));

  it("drops a notification type it does not know", () => {
    expect(parseAgentStateFile(stateFile({ notification: "something_else" }))).not.toHaveProperty("notification");
  });

  it("claims no wait level for a caller that does not read the screen", async () => {
    const result = await resolveAgentStates([instance("aaaa1111")], {
      readState: async () => stateFile(),
      findAgent: async () => agentOf(4242),
    });
    expect(result.aaaa1111.state).toBe("waiting");
    expect(result.aaaa1111.wait).toBeUndefined();
  });
});
