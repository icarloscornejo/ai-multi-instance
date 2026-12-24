import { promises as fs, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveAgentStates } from "./agentState";
import { readCodexSnapshot, readCodexState, type CodexSnapshot } from "./codexState";
import type { PaneAgent } from "./paneAgent";
import type { InstanceRecord } from "./types";

// Recorded from codex-cli 0.172.0 in its interactive TUI, with every text field stripped.
const RECORDED: string[] = readFileSync(path.join(import.meta.dirname, "fixtures/codex/rollout-recorded.jsonl"), "utf8")
  .trim()
  .split("\n");
// Line numbers of the recording, counted as "everything up to and including".
const QUESTION_PENDING = 4;
const QUESTION_ANSWERED = 5;
const TURN_COMPLETE = 6;
const APPROVAL_PENDING = 9;
const TURN_ABORTED = 16;

const SESSION_ID = "01a236b7-6751-7c72-ad37-f41d9ad71f10";
const STARTED_AT = Date.parse("2026-12-02T12:25:20Z");
const NOW = Date.parse("2026-12-02T12:30:00Z");

let root: string;
let counter = 0;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "codex-state-"));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

async function writeRollout(lines: string[], options: { day?: string; mtime?: number } = {}): Promise<string> {
  const directory: string = path.join(root, "sessions", "2026", "12", options.day ?? "02");
  await fs.mkdir(directory, { recursive: true });
  counter += 1;
  const file: string = path.join(directory, `rollout-${counter}.jsonl`);
  await fs.writeFile(file, `${lines.join("\n")}\n`);
  const mtime: Date = new Date(options.mtime ?? STARTED_AT + 60_000);
  await fs.utimes(file, mtime, mtime);
  return file;
}

function snapshotOf(sessionFile: string): CodexSnapshot {
  return { sessionId: SESSION_ID, sessionFile, paneJobPid: 4242 };
}

function meta(overrides: Record<string, unknown>): string {
  const line = JSON.parse(RECORDED[0]) as { payload: Record<string, unknown> };
  return JSON.stringify({ ...line, payload: { ...line.payload, ...overrides } });
}

async function stateAfter(count: number, startedAtMs: number = STARTED_AT, nowMs: number = NOW) {
  return readCodexState(snapshotOf(await writeRollout(RECORDED.slice(0, count))), startedAtMs, nowMs);
}

describe("a Codex turn that failed", () => {
  // The first limited turn is the repo's recording of one; the rows add the windows around it.
  const MANUAL: string[] = readFileSync(path.join(import.meta.dirname, "fixtures/codex/rollout-manual.jsonl"), "utf8").trim().split("\n");
  const limits = (primary: number, secondary: number): string =>
    JSON.stringify({ timestamp: "2000-01-01T00:00:02.500Z", type: "event_msg", payload: { type: "token_count", rate_limits: {
      primary: { used_percent: primary, resets_at: 100 }, secondary: { used_percent: secondary, resets_at: 200 } } } });
  const NO_LIMITS = JSON.stringify({ timestamp: "2000-01-01T00:00:02.600Z", type: "event_msg", payload: { type: "token_count", rate_limits: null } });
  const read = async (lines: string[]) => {
    const file: string = await writeRollout(lines);
    const id: string = (JSON.parse(lines[0]) as { payload: { id: string } }).payload.id;
    return readCodexState({ sessionId: id, sessionFile: file, paneJobPid: 1 }, 0, NOW);
  };

  it("is a rate limit, and the next turn clears it", async () => {
    expect((await read(MANUAL))?.failure).toEqual({ type: "rate_limit" });
    const next = JSON.stringify({ timestamp: "2000-01-01T00:00:04.000Z", type: "event_msg", payload: { type: "task_started" } });
    expect((await read([...MANUAL, next]))?.failure).toBeUndefined();
  });

  it.each([
    ["the first window", 100, 5, 100],
    ["the second window", 5, 100, 200],
    ["both windows", 100, 100, 200],
    ["neither window", 50, 50, undefined],
  ])("resets with %s full", async (_name, primary, secondary, resetsAt) => {
    const lines = [...MANUAL.slice(0, -1), limits(primary, secondary), NO_LIMITS, MANUAL.at(-1) as string];
    expect((await read(lines))?.failure?.resetsAt).toBe(resetsAt);
  });
});

describe("readCodexState", () => {
  it("is waiting while a question is on screen", async () => {
    expect(await stateAfter(QUESTION_PENDING)).toMatchObject({
      state: "waiting",
      since: "2026-12-02T12:25:32.264Z",
      paneJobPid: 4242,
      sessionId: SESSION_ID,
    });
  });

  it("shows nothing for a question younger than 2 s, and reads it again later", async () => {
    const file: string = await writeRollout(RECORDED.slice(0, QUESTION_PENDING));
    const askedAt: number = Date.parse("2026-12-02T12:25:32.264Z");
    expect(await readCodexState(snapshotOf(file), STARTED_AT, askedAt + 500)).toBeNull();
    expect(await readCodexState(snapshotOf(file), STARTED_AT, askedAt + 3_000)).toMatchObject({ state: "waiting" });
  });

  it("is working once the question is answered", async () => {
    expect(await stateAfter(QUESTION_ANSWERED)).toMatchObject({ state: "working", since: "2026-12-02T12:25:24.970Z" });
  });

  it.each([
    ["a completed", TURN_COMPLETE, "2026-12-02T12:26:02.985Z"],
    ["an aborted", TURN_ABORTED, "2026-12-02T12:27:05.002Z"],
  ])("is idle after %s turn", async (_name, count, since) => {
    expect(await stateAfter(count)).toMatchObject({ state: "idle", since });
  });

  it("shows nothing while a tool call is pending and approvals are possible", async () => {
    expect(await stateAfter(APPROVAL_PENDING)).toBeNull();
  });

  it("is working with a pending call when approvals are off", async () => {
    const lines: string[] = RECORDED.slice(0, APPROVAL_PENDING).map((line) => line.replaceAll('"on-request"', '"never"'));
    const result = await readCodexState(snapshotOf(await writeRollout(lines)), STARTED_AT, NOW);
    expect(result).toMatchObject({ state: "working" });
  });

  const RESUMED_AT = Date.parse("2026-12-02T12:28:00Z");

  it("dates a resumed session's idle from the new process", async () => {
    expect(await stateAfter(TURN_COMPLETE, RESUMED_AT)).toMatchObject({ state: "idle", since: "2026-12-02T12:28:00.000Z" });
  });

  it("drops a turn left open by an earlier process", async () => {
    expect(await stateAfter(QUESTION_PENDING, RESUMED_AT)).toBeNull();
  });

  it.each([
    ["a session that is not interactive", [meta({ source: "exec" }), ...RECORDED.slice(1, TURN_COMPLETE)]],
    ["a rollout of another session id", [meta({ id: "other" }), ...RECORDED.slice(1, TURN_COMPLETE)]],
    ["a rollout with no turn yet", RECORDED.slice(0, 1)],
  ])("shows nothing for %s", async (_name, lines) => {
    expect(await readCodexState(snapshotOf(await writeRollout(lines)), STARTED_AT, NOW)).toBeNull();
  });

  it("skips a half-written last line", async () => {
    const file: string = await writeRollout([...RECORDED.slice(0, TURN_COMPLETE), '{"timestamp":"2026-12']);
    expect(await readCodexState(snapshotOf(file), STARTED_AT, NOW)).toMatchObject({ state: "idle" });
  });

  it("shows nothing when the rollout is gone", async () => {
    expect(await readCodexState(snapshotOf(path.join(root, "sessions/2026/12/02/missing.jsonl")), STARTED_AT, NOW)).toBeNull();
  });

  it("shows nothing when another rollout of the folder is also a candidate for this pane", async () => {
    const file: string = await writeRollout(RECORDED.slice(0, TURN_COMPLETE));
    await writeRollout([meta({ id: "newer" })], { day: "01" });
    expect(await readCodexState(snapshotOf(file), STARTED_AT, NOW)).toBeNull();
  });

  it.each([
    ["older than the process", meta({ id: "older" }), STARTED_AT - 60_000],
    ["from another folder", meta({ id: "elsewhere", cwd: "/work/other" }), STARTED_AT + 60_000],
    ["not interactive", meta({ id: "exec", source: "exec" }), STARTED_AT + 60_000],
  ])("ignores another rollout %s", async (_name, line, mtime) => {
    const file: string = await writeRollout(RECORDED.slice(0, TURN_COMPLETE));
    await writeRollout([line], { mtime });
    expect(await readCodexState(snapshotOf(file), STARTED_AT, NOW)).toMatchObject({ state: "idle" });
  });
});

describe("readCodexSnapshot", () => {
  async function write(content: string): Promise<string> {
    await fs.writeFile(path.join(root, "aaaa1111.json"), content);
    return root;
  }
  const valid = { provider: "codex", sessionId: SESSION_ID, sessionFile: "/work/rollout.jsonl", paneJobPid: 4242 };

  it("returns the watcher's snapshot", async () => {
    expect(await readCodexSnapshot("aaaa1111", await write(JSON.stringify(valid)))).toEqual(snapshotOf("/work/rollout.jsonl"));
  });

  it.each([
    ["another provider's", JSON.stringify({ ...valid, provider: "cursor" })],
    ["one without a pane job", JSON.stringify({ ...valid, paneJobPid: undefined })],
    ["one without a session id", JSON.stringify({ ...valid, sessionId: undefined })],
    ["a corrupt one", "{nope"],
  ])("returns null for %s", async (_name, content) => {
    expect(await readCodexSnapshot("aaaa1111", await write(content))).toBeNull();
  });
});

describe("resolveAgentStates with Codex and Cursor", () => {
  const instance = { id: "aaaa1111", provider: "codex", tmuxSession: "ccdash-aaaa1111" } as InstanceRecord;
  const paneOf = (provider: "claude" | "codex" | "cursor", paneJobPid = 4242): PaneAgent => ({
    kind: "agent",
    provider,
    paneJobPid,
    agentPid: paneJobPid + 1,
    startedAtMs: STARTED_AT,
    resumeId: null,
  });

  async function resolve(agent: PaneAgent) {
    const file: string = await writeRollout(RECORDED.slice(0, QUESTION_PENDING));
    return resolveAgentStates(
      [instance],
      {
        readState: async () => null,
        readCodexSnapshot: async () => snapshotOf(file),
        findAgent: async () => agent,
        // A rollout record is the evidence: the screen is never asked about Codex.
        readScreen: async () => {
          throw new Error("not read");
        },
      },
      NOW
    );
  }

  it("puts a waiting Codex session in Needs you", async () => {
    expect(await resolve(paneOf("codex"))).toEqual({
      aaaa1111: { state: "waiting", updatedAt: "2026-12-02T12:25:32.264Z", needSince: "2026-12-02T12:25:32.264Z", wait: "pending" },
    });
  });

  // Cursor records nothing we can read, so a Cursor pane never gets a state, not even from a leftover Codex snapshot.
  it.each([
    ["a Cursor pane", paneOf("cursor")],
    ["a Claude pane", paneOf("claude")],
    ["another pane job", paneOf("codex", 9)],
  ])("shows nothing for %s", async (_name, agent) => {
    expect(await resolve(agent)).toEqual({});
  });
});

describe("a rollout of any size", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reads a rollout without holding it as one string", async () => {
    const file: string = await writeRollout(RECORDED.slice(0, TURN_COMPLETE));
    vi.spyOn(fs, "readFile").mockRejectedValue(new RangeError("Invalid string length"));
    expect(await readCodexState(snapshotOf(file), STARTED_AT, NOW)).toMatchObject({ state: "idle" });
  });
});
