import { describe, expect, it, vi } from "vitest";
import { resolveAgentStates } from "./agentState";
import type { PaneAgent } from "./paneAgent";
import type { InstanceRecord } from "./types";
import { eachRowAsync } from "../../test-support/eachRow";

const stateFile = (overrides: Record<string, unknown> = {}): string =>
  JSON.stringify({ state: "idle", sessionId: "s", paneJobPid: 4242, event: "Stop", updatedAt: "2026-11-02T10:00:00Z", ...overrides });

const instance = (id: string, overrides: Partial<InstanceRecord> = {}): InstanceRecord =>
  ({ id, label: id, locationPath: "/work/repo", tmuxSession: `ccdash-${id}`, provider: "claude", createdAt: "2026-01-01T00:00:00.000Z", ...overrides }) as InstanceRecord;

const agentOf = (paneJobPid: number): PaneAgent =>
  ({ kind: "agent", provider: "claude", paneJobPid, agentPid: paneJobPid + 1, startedAtMs: 0, resumeId: null });

const boss = instance("0rch0000", {
  orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7, maxChildren: 5 } },
} as Partial<InstanceRecord>);
const kid = instance("c1", { parentId: "0rch0000" });
const RULE = "─".repeat(40);
const INPUT = ["⏺ Done.", RULE, "❯ ", RULE, "  ⏵⏵ auto mode on"].join("\n");
const TRUST = " Accessing workspace:\n\n ❯ No, exit\n   Yes, I trust this folder\n\n enter to confirm · esc to cancel";
const ended = stateFile({ state: "ended", endReason: "prompt_input_exit" });

async function resolve(file: string | null, options: { screen?: string; agent?: PaneAgent; minutesLater?: number; footer?: boolean } = {}) {
  const result = await resolveAgentStates(
    [boss, kid],
    {
      readState: async (id) => (id === "c1" ? file : null),
      findAgent: async () => options.agent ?? agentOf(4242),
      readScreen: async () => options.screen ?? INPUT,
      readPaneBackground: async () => options.footer ?? false,
    },
    Date.parse("2026-11-02T10:00:00Z") + (options.minutesLater ?? 60) * 60_000
  );
  return result.c1;
}

describe("child states", () => {
  it("shows a failed turn as <row>, never stalled (every row)", async () => await eachRowAsync([
    ["limited", { type: "rate_limit", resetsAt: "2026-11-02T15:00:00Z" }, "limited", "2026-11-02T15:00:00Z"],
    ["error", { type: "overloaded" }, "error", undefined],
  ], async (_name, failure, childState, resetsAt) => {
    const entry = await resolve(stateFile({ failure }));
    expect(entry).toMatchObject({ childState, needSince: "2026-11-02T10:00:00Z" });
    expect(entry.resetsAt).toBe(resetsAt);
    expect(entry.stalled).toBeUndefined();
  }));

  it("is background while the hooks count live work", async () => {
    expect(await resolve(stateFile({ background: ["a1"] }))).toMatchObject({ childState: "background" });
  });

  it("falls back to the footer when the hooks count nothing, and logs once that it decided", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const file = stateFile({ since: "2026-11-02T09:59:00Z" });
    expect(await resolve(file, { footer: true })).toMatchObject({ childState: "background" });
    await resolve(file, { footer: true });
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });

  it("counts the stall from when the background work was last seen", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const file = stateFile({ since: "2026-11-02T09:58:00Z" });
    await resolve(file, { footer: true, minutesLater: 60 });
    expect(await resolve(file, { minutesLater: 65 })).toMatchObject({ childState: "idle" });
    expect(await resolve(file, { minutesLater: 71 })).toMatchObject({ childState: "stalled" });
    log.mockRestore();
  });

  it("runs the stall timer on a wait the screen says was answered", async () => {
    const answered = stateFile({ state: "waiting" });
    expect(await resolve(answered, { minutesLater: 5 })).toMatchObject({ childState: "idle" });
    expect(await resolve(answered, { minutesLater: 60 })).toMatchObject({ childState: "stalled", stalled: true });
  });

  it("is blocked by a dialog no hook reported, with its first line: <row> (every row)", async () => await eachRowAsync([
    ["before any report", null],
    ["after an earlier agent ended", ended],
    ["with the file of an earlier agent", stateFile({ paneJobPid: 1 })],
    ["after a turn", stateFile()],
  ], async (_name, file) => {
    expect(await resolve(file, { screen: TRUST })).toMatchObject({
      childState: "blocked_by_dialog", dialog: "Accessing workspace:", agent: "running",
    });
  }));

  it("reports a child with no usable file by what the probe saw: <row> (every row)", async () => await eachRowAsync([
    ["ended", ended, { kind: "none" } as PaneAgent, { childState: "ended", agent: "none", endReason: "prompt_input_exit" }],
    ["gone without a word", null, { kind: "none" } as PaneAgent, { childState: "unknown", agent: "none" }],
    ["still booting", null, agentOf(4242), { childState: "unknown", agent: "running" }],
    ["relaunched", ended, agentOf(4242), { childState: "unknown", agent: "running" }],
    ["a probe that failed", ended, { kind: "unknown" } as PaneAgent, { childState: "unknown", agent: "unknown" }],
  ], async (_name, file, agent, expected) => {
    expect(await resolve(file, { agent })).toMatchObject({ state: "idle", ...expected });
  }));
});
