import { promises as fs, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveAgentStates } from "./agentState";
import type { PaneAgent } from "./paneAgent";
import type { InstanceRecord } from "./types";
import { eachRowAsync } from "../../test-support/eachRow";

const screen = (name: string): string => readFileSync(path.join(import.meta.dirname, `fixtures/screens/${name}.txt`), "utf8");
const INPUT = screen("codex-input");
const NOTICE = "■ You've hit your usage limit. Try again later.";
const above = (...lines: string[]): string => INPUT.replace(/^.*─{10}/m, (rule) => `${lines.join("\n")}\n${rule}`);

const boss = { id: "0rch0000", tmuxSession: "ccdash-0rch0000", orchestrator: { config: { idleThresholdMinutes: 10 } } } as InstanceRecord;
const kid = {
  id: "c1", parentId: boss.id, provider: "codex", tmuxSession: "ccdash-c1", locationPath: "/work/repo", createdAt: "2026-01-01T00:00:00.000Z",
} as InstanceRecord;
const running: PaneAgent = { kind: "agent", provider: "codex", paneJobPid: 4242, agentPid: 4243, startedAtMs: 0, resumeId: null };

let folder: string;
let counter = 0;
beforeAll(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), "mi-codex-child-"));
});
afterAll(async () => {
  await fs.rm(folder, { recursive: true, force: true });
});

const event = (type: string, payload: Record<string, unknown>): string => JSON.stringify({ timestamp: "2026-11-02T10:00:00Z", type, payload });
const ENDED_TURN = [event("event_msg", { type: "task_started" }), event("event_msg", { type: "task_complete" })];
const OPEN_TURN = [event("event_msg", { type: "task_started" })];

async function resolve(turn: string[] | null, pane: string, agent: PaneAgent = running) {
  let snapshot: { sessionId: string; sessionFile: string; paneJobPid: number } | null = null;
  if (turn !== null) {
    counter += 1;
    const directory = path.join(folder, `${counter}`, "2026", "11", "02");
    await fs.mkdir(directory, { recursive: true });
    const sessionFile = path.join(directory, "rollout.jsonl");
    await fs.writeFile(sessionFile, [event("session_meta", { id: "s", cwd: kid.locationPath, source: "cli" }), ...turn].join("\n"));
    snapshot = { sessionId: "s", sessionFile, paneJobPid: 4242 };
  }
  const result = await resolveAgentStates(
    [boss, kid],
    {
      readState: async () => null,
      readCodexSnapshot: async (id) => (id === kid.id ? snapshot : null),
      findAgent: async () => agent,
      readRawScreen: async () => pane,
    },
    Date.parse("2026-11-02T10:01:00Z")
  );
  return result[kid.id];
}

describe("Gemini child states", () => {
  const geminiKid = { ...kid, provider: "gemini" } as InstanceRecord;
  const geminiRunning: PaneAgent = { ...running, kind: "agent", provider: "gemini" };
  const file = (state: string, extra: Record<string, unknown> = {}): string =>
    JSON.stringify({ state, paneJobPid: 4242, sessionId: "s", updatedAt: "2026-11-02T10:00:30Z", ...extra });

  async function gemini(raw: string | null, pane: string, agent: PaneAgent = geminiRunning) {
    const result = await resolveAgentStates(
      [boss, geminiKid],
      { readState: async (id) => (id === geminiKid.id ? raw : null), findAgent: async () => agent, readRawScreen: async () => screen(pane) },
      Date.parse("2026-11-02T10:01:00Z")
    );
    return result[geminiKid.id];
  }

  it("is <row> (every row)", async () => await eachRowAsync([
    ["idle", file("idle"), "gemini-input", "idle"],
    ["working", file("working"), "gemini-working", "working"],
    ["waiting by its file, whatever the screen", file("waiting"), "gemini-input", "waiting"],
    ["waiting on a question while the file says working", file("working"), "gemini-question", "waiting"],
    ["limited on an idle file", file("idle"), "gemini-limit", "limited"],
    ["blocked by trust before any report", null, "gemini-trust-dialog", "blocked_by_dialog"],
  ], async (_name, raw, pane, childState) => {
    expect((await gemini(raw, pane))?.childState).toBe(childState);
  }));

  it("has the reset time of a limit, and ends when its agent leaves", async () => {
    expect((await gemini(file("idle", { limitResetsAt: 1800000000 }), "gemini-limit"))?.resetsAt).toBe(1800000000);
    expect((await gemini(file("idle"), "gemini-input", { kind: "none", shellOwnsForeground: true }))?.childState).toBe("ended");
  });
});

describe("Codex child states", () => {
  it("is <row> (every row)", async () => await eachRowAsync([
    ["working by its rollout", OPEN_TURN, INPUT, "working"],
    ["idle after a turn", ENDED_TURN, INPUT, "idle"],
    ["idle before its first turn", null, INPUT, "idle"],
    ["working before the rollout is claimed", null, screen("codex-working"), "working"],
    ["waiting on an approval", null, screen("codex-approval"), "waiting"],
    ["waiting on an approval after a turn", ENDED_TURN, screen("codex-approval"), "waiting"],
    ["blocked by the trust dialog", null, screen("codex-trust-dialog"), "blocked_by_dialog"],
    ["blocked by a dialog after a turn", ENDED_TURN, screen("codex-update-dialog"), "blocked_by_dialog"],
    ["limited after a turn that says nothing", ENDED_TURN, above("› go", NOTICE), "limited"],
    ["limited with no usable rollout", null, above("› go", NOTICE), "limited"],
    ["idle when an old notice is above a later prompt", ENDED_TURN, above(NOTICE, "› go", "• done"), "idle"],
    ["unknown on a screen nobody can read", null, "loading", "unknown"],
  ], async (_name, turn, pane, childState) => {
    expect(await resolve(turn, pane)).toMatchObject({ childState });
  }));

  it("has ended when its agent left after writing a rollout, and is unknown when it never did", async () => {
    expect(await resolve(ENDED_TURN, INPUT, { kind: "none" })).toMatchObject({ childState: "ended", agent: "none" });
    expect(await resolve(null, INPUT, { kind: "none" })).toMatchObject({ childState: "unknown", agent: "none" });
  });

  it("is never read off the screen when the session is not a child", async () => {
    let asked = false;
    const result = await resolveAgentStates([{ ...kid, parentId: undefined }], {
      readState: async () => null,
      findAgent: async () => running,
      readRawScreen: async () => ((asked = true), INPUT),
    });
    expect(asked).toBe(false);
    expect(result[kid.id]?.childState).toBeUndefined();
  });
});
