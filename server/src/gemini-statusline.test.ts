// The status-line script agy runs, fed payloads shaped like the ones of agy 1.6.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script: string = path.resolve(import.meta.dirname, "../scripts/dashboard-gemini-statusline.mjs");
let home: string;
let bin: string;

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), "mi-agy-"));
  bin = mkdtempSync(path.join(os.tmpdir(), "mi-agy-bin-"));
  // Answers the pane-identity questions: the instance's own pane, job 4242.
  writeFileSync(path.join(bin, "tmux"), '#!/bin/sh\ncase "$1" in list-panes) echo "%1 4242";; *) echo ccdash-kid00001;; esac\n', { mode: 0o755 });
  writeFileSync(path.join(bin, "ps"), "#!/bin/sh\necho 4242\n", { mode: 0o755 });
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(bin, { recursive: true, force: true });
});

function report(payload: Record<string, unknown>): { snapshot: Record<string, unknown>; state: Record<string, unknown> } {
  execFileSync("node", [script], {
    input: JSON.stringify(payload),
    env: { HOME: home, PATH: `${bin}:${process.env.PATH}`, TMUX: "x", TMUX_PANE: "%1", AI_MULTI_INSTANCE_ID: "kid00001" },
  });
  const read = (name: string): Record<string, unknown> => {
    try {
      return JSON.parse(readFileSync(path.join(home, "Library/Application Support/ai-multi-instance", name), "utf8"));
    } catch {
      return {};
    }
  };
  return { snapshot: read("kid00001.json"), state: read("kid00001.state.json") };
}

const payload = (extra: Record<string, unknown>): Record<string, unknown> => ({
  conversation_id: "conv-1234-5678",
  model: { id: "gemini-4-neon-low", display_name: "Gemini Neon (Low)", effort: "low" },
  quota: {
    "gemini-5h": { remaining_fraction: 0.9, reset_time: "2026-12-24T08:00:00Z", disabled: true },
    "gemini-weekly": { remaining_fraction: 0, reset_time: "2026-12-28T00:00:00Z" },
    "3p-5h": { remaining_fraction: 0.5, reset_time: "2026-12-24T09:00:00Z" },
  },
  ...extra,
});

describe("agy status line", () => {
  it("writes usage of the model's own group, leaving unknown buckets out", () => {
    const { snapshot, state } = report(payload({ agent_state: "idle" }));
    expect(snapshot).toMatchObject({ provider: "gemini", sessionId: "conv-1234-5678", sevenDayPct: 100 });
    expect(snapshot).not.toHaveProperty("fiveHourPct");
    expect(state).toMatchObject({ state: "idle", sessionId: "conv-1234-5678", limitResetsAt: Date.parse("2026-12-28T00:00:00Z") / 1000 });
  });

  it("goes working, then waiting on a confirmation, and keeps the time of an unchanged state", () => {
    report(payload({ agent_state: "idle" }));
    const working = report(payload({ agent_state: "working" })).state;
    expect(working.state).toBe("working");
    expect(working.promptedAt).toEqual(expect.any(Number));
    expect(report(payload({ agent_state: "tool_use", tool_confirmation_pending: true })).state.state).toBe("waiting");
    const idle = report(payload({ agent_state: "idle" })).state;
    expect(report(payload({ agent_state: "idle" })).state.updatedAt).toBe(idle.updatedAt);
  });

  it("says nothing about a state while agy is still starting", () => {
    expect(report(payload({ agent_state: "initializing" })).state).toEqual({});
  });
});
