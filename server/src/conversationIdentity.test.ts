import { spawn } from "node:child_process";
import { once } from "node:events";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claudeProjectDirName } from "./agentFallback";
import { defaultIdentityDeps, resolveConversationIdentity, type IdentityDeps, type IdentityResolution, type LiveIdentity } from "./conversationIdentity";
import { classifyPane, type ProcessRow } from "./paneAgent";

const SHELL_PID = 100;
const START: number = Date.parse("2026-12-12T10:00:00Z");
const NOW: number = START + 60_000;
const SESSION = "11111111-1111-4111-8111-111111111111";
const OTHER_SESSION = "22222222-2222-4222-8222-222222222222";

let root: string;
let profile: string;
let cwd: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "ai-mi-identity-"));
  profile = path.join(root, "profile");
  cwd = path.join(root, "project");
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function row(pid: number, ppid: number, pgid: number, args: string): ProcessRow {
  return { pid, ppid, pgid, tpgid: 200, elapsedSeconds: 60, args };
}

const shell: ProcessRow = row(SHELL_PID, 1, SHELL_PID, "-zsh");

function paneWith(...rows: ProcessRow[]): ReturnType<typeof classifyPane> {
  return classifyPane([shell, ...rows], SHELL_PID, NOW);
}

const claudeRows = (args = "claude"): ProcessRow[] => [row(200, SHELL_PID, 200, args)];

async function transcript(sessionId: string, profileDir: string = profile): Promise<string> {
  const directory: string = path.join(profileDir, "projects", claudeProjectDirName(cwd));
  await fs.mkdir(directory, { recursive: true });
  const file: string = path.join(directory, `${sessionId}.jsonl`);
  await fs.writeFile(file, "{}\n");
  return file;
}

const rolloutPath = (sessionId: string): string =>
  path.join(root, "codex", "sessions", "2026", "12", "12", `rollout-2026-12-12T10-00-00-${sessionId}.jsonl`);

async function rollout(sessionId: string): Promise<string> {
  const file: string = rolloutPath(sessionId);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify({ type: "session_meta", payload: { id: sessionId, cwd, source: "cli" } })}\n`);
  // Written "while the process runs", whatever the clock of this machine says.
  await fs.utimes(file, (START + 5_000) / 1000, (START + 5_000) / 1000);
  return file;
}

const at = (ms: number): string => new Date(ms).toISOString();

const hookState = (sessionId: string, updatedAt: number = START + 5_000, paneJobPid = 200): string =>
  JSON.stringify({ state: "idle", sessionId, paneJobPid, updatedAt: at(updatedAt) });

const snapshot = (provider: string, sessionId: string, extra: Record<string, unknown> = {}) => ({
  provider,
  sessionId,
  paneJobPid: 200,
  updatedAt: at(START + 5_000),
  ...extra,
});

function deps(overrides: Partial<IdentityDeps> = {}): IdentityDeps {
  return {
    findAgent: async () => paneWith(...claudeRows()),
    sessionPresence: async () => "present",
    getPaneId: async () => "%1",
    readAgentArgs: async () => "claude",
    readProfile: async () => ({ kind: "set", dir: profile }),
    readCwd: async () => cwd,
    readProcessStart: async () => at(START),
    readStateFile: async () => null,
    readSnapshot: async () => null,
    readSiblings: async () => [],
    findCodexSessionFile: async () => undefined,
    // The pane holds the SESSION rollout, when the test wrote it.
    openRollouts: async () => fs.realpath(rolloutPath(SESSION)).then(
      (file) => [file],
      () => []
    ),
    ...overrides,
  };
}

const instance = { id: "aaaaaaaa", tmuxSession: "ccdash-aaaaaaaa" };
const resolve = (overrides: Partial<IdentityDeps> = {}): Promise<IdentityResolution> =>
  resolveConversationIdentity(instance, deps(overrides));

async function identityOf(overrides: Partial<IdentityDeps> = {}): Promise<LiveIdentity> {
  const resolution: IdentityResolution = await resolve(overrides);
  if (resolution.status !== "resolved") throw new Error(`not resolved: ${JSON.stringify(resolution)}`);
  return resolution.identity;
}

const reported = (sessionId: string = SESSION): Partial<IdentityDeps> => ({ readStateFile: async () => hookState(sessionId) });

describe("identity of a reported session", () => {
  it("carries every field for Claude", async () => {
    const file: string = await transcript(SESSION);
    const identity: LiveIdentity = await identityOf(reported());
    expect(identity).toMatchObject({
      instanceId: instance.id,
      paneId: "%1",
      paneJobPid: 200,
      provider: "claude",
      profile,
      sessionId: SESSION,
      transcript: file,
      link: "reported",
    });
    expect(identity.generation).toMatch(/^[0-9a-f]{32}$/);
    expect(identity.conversationKey).toMatch(/^[0-9a-f]{32}$/);
    expect(identity.conversationKey).not.toContain(SESSION);
    // What the command list needs to read the project and to trust its files.
    expect(identity.cwd).toEqual(expect.any(String));
    expect(identity.startedAtMs).toEqual(expect.any(Number));
  });

  it("uses the detected provider and reads Codex's profile from its rollout", async () => {
    const file: string = await rollout(SESSION);
    const identity: LiveIdentity = await identityOf({
      findAgent: async () => paneWith(row(200, SHELL_PID, 200, "codex")),
      readSnapshot: async () => snapshot("codex", SESSION, { sessionFile: file }),
    });
    const real: string = await fs.realpath(file);
    expect(identity).toMatchObject({ provider: "codex", transcript: real, profile: path.resolve(real, "../../../../.."), link: "reported" });
    // The same rollout found without a report is the same conversation.
    const held: LiveIdentity = await identityOf({ findAgent: async () => paneWith(row(200, SHELL_PID, 200, "codex")) });
    expect(held.conversationKey).toBe(identity.conversationKey);
  });

  it("gives Cursor an identity with no transcript link", async () => {
    const identity: LiveIdentity = await identityOf({
      findAgent: async () => paneWith(row(200, SHELL_PID, 200, "cursor-agent")),
      readSnapshot: async () => snapshot("cursor", SESSION),
    });
    expect(identity).toMatchObject({ provider: "cursor", sessionId: SESSION, transcript: null });
  });
});

describe("only the confirmed process's transcript", () => {
  it("ignores a newer transcript in the same folder", async () => {
    const file: string = await transcript(SESSION);
    await transcript(OTHER_SESSION);
    expect((await identityOf(reported())).transcript).toBe(file);
  });

  it("links nothing without evidence", async () => {
    await transcript(SESSION);
    expect(await resolve()).toEqual({ status: "unresolved", provider: "claude", reason: "no-report" });
  });

  it("stays unresolved until the reported session has a transcript", async () => {
    expect(await resolve(reported())).toEqual({ status: "unresolved", provider: "claude", reason: "no-transcript" });
  });

  it("links the resume argument with a lower confidence", async () => {
    await transcript(SESSION);
    const identity: LiveIdentity = await identityOf({
      findAgent: async () => paneWith(...claudeRows(`claude --resume ${SESSION}`)),
    });
    expect(identity).toMatchObject({ sessionId: SESSION, link: "launch-argument" });
  });

  it("does not link a forked resume or a flag read as an id", async () => {
    await transcript(SESSION);
    const forked = await resolve({
      findAgent: async () => paneWith(...claudeRows(`claude --resume ${SESSION} --fork-session`)),
      readAgentArgs: async () => `claude --resume ${SESSION} --fork-session`,
    });
    expect(forked).toMatchObject({ status: "unresolved", reason: "no-report" });
    const flag = await resolve({ findAgent: async () => paneWith(...claudeRows("claude --resume --fork-session")) });
    expect(flag).toMatchObject({ status: "unresolved", reason: "no-report" });
  });

  it("takes the newest report and refuses a tie", async () => {
    await transcript(SESSION);
    await transcript(OTHER_SESSION);
    const newer = await identityOf({
      ...reported(SESSION),
      readSnapshot: async () => snapshot("claude", OTHER_SESSION, { updatedAt: at(START + 9_000) }),
    });
    expect(newer.sessionId).toBe(OTHER_SESSION);
    const tie = await resolve({ ...reported(SESSION), readSnapshot: async () => snapshot("claude", OTHER_SESSION) });
    expect(tie).toMatchObject({ status: "unresolved", reason: "ambiguous" });
  });
});

describe("the real process start", () => {
  it("parses what ps prints for a live process", async () => {
    const started: number = Date.parse(await defaultIdentityDeps.readProcessStart(process.pid));
    expect(Math.abs(started - (Date.now() - process.uptime() * 1000))).toBeLessThan(3_000);
  });
});

describe("absent, unknown and unresolved differ", () => {
  it("says no agent for an idle shell and for a session that is gone", async () => {
    const idle: ProcessRow = { pid: SHELL_PID, ppid: 1, pgid: SHELL_PID, tpgid: SHELL_PID, elapsedSeconds: 60, args: "-zsh" };
    expect(await resolve({ findAgent: async () => classifyPane([idle], SHELL_PID, NOW) })).toEqual({ status: "no-agent" });
    expect(await resolve({ findAgent: async () => ({ kind: "unknown" }), sessionPresence: async () => "absent" })).toEqual({
      status: "no-agent",
    });
  });

  it.each<[string, Partial<IdentityDeps>]>([
    ["a failed probe", { findAgent: async () => ({ kind: "unknown" }), sessionPresence: async () => "unknown" }],
    ["an unreadable profile", { readProfile: async () => ({ kind: "unreadable" }) }],
    ["a failed cwd read", { readCwd: async () => Promise.reject(new Error("lsof")) }],
    ["a failed report read", { readSnapshot: async () => Promise.reject(new Error("EIO")) }],
    ["a null cwd", { readCwd: async () => null }],
    ["a missing pane", { getPaneId: async () => Promise.reject(new Error("tmux")) }],
  ])("says unknown after %s", async (_name, overrides) => {
    expect(await resolve({ ...reported(), ...overrides })).toEqual({ status: "unknown" });
  });
});

describe("no crossing between sessions", () => {
  it("keeps two instances in one folder apart", async () => {
    const first: string = await transcript(SESSION);
    const second: string = await transcript(OTHER_SESSION);
    const reports: Record<string, string> = { aaaaaaaa: hookState(SESSION), bbbbbbbb: hookState(OTHER_SESSION) };
    const shared = deps({ readStateFile: async (id) => reports[id] });
    const left = await resolveConversationIdentity(instance, shared);
    const right = await resolveConversationIdentity({ id: "bbbbbbbb", tmuxSession: "ccdash-bbbbbbbb" }, shared);
    expect(left).toMatchObject({ identity: { transcript: first } });
    expect(right).toMatchObject({ identity: { transcript: second } });
  });

  it.each<[string, Record<string, unknown>]>([
    ["a recent report", { updatedAt: new Date().toISOString() }],
    ["an old report whose pane job still runs", { updatedAt: at(0), paneJobPid: process.pid }],
  ])("refuses a resume id another instance holds in %s", async (_name, report) => {
    await transcript(SESSION);
    const resolution = await resolve({
      findAgent: async () => paneWith(...claudeRows(`claude --resume ${SESSION}`)),
      readSiblings: async () => [{ instanceId: "bbbbbbbb", snapshot: { sessionId: SESSION, ...report } }],
    });
    expect(resolution).toMatchObject({ status: "unresolved", reason: "ambiguous" });
  });

  it("says unknown when the Codex rollout cannot be read", async () => {
    const file: string = await rollout(SESSION);
    await fs.chmod(file, 0o000);
    const resolution = await resolve({
      findAgent: async () => paneWith(row(200, SHELL_PID, 200, "codex")),
      readSnapshot: async () => snapshot("codex", SESSION, { sessionFile: file }),
    });
    expect(resolution).toEqual({ status: "unknown" });
  });

  it("ignores a report older than the process that reuses its pid", async () => {
    await transcript(SESSION);
    const resolution = await resolve({ readStateFile: async () => hookState(SESSION, START - 60_000) });
    expect(resolution).toMatchObject({ status: "unresolved", reason: "no-report" });
  });

  it("says unknown when the pid was reused between the listing and the reads", async () => {
    await transcript(SESSION);
    expect(await resolve({ ...reported(), readProcessStart: async () => at(START + 30_000) })).toEqual({ status: "unknown" });
  });

  it("matches reports on the pane job of a wrapper", async () => {
    await transcript(SESSION);
    const identity = await identityOf({
      findAgent: async () => paneWith(row(200, SHELL_PID, 200, "bash /usr/local/bin/claude-me"), row(201, 200, 200, "claude")),
      ...reported(),
    });
    expect(identity.link).toBe("reported");
  });

  it("does not see a background agent", async () => {
    await transcript(SESSION);
    const resolution = await resolve({
      findAgent: async () => paneWith(row(200, SHELL_PID, 200, "vim"), row(300, SHELL_PID, 300, "claude")),
      ...reported(),
    });
    expect(resolution).toEqual({ status: "no-agent" });
  });

  it("ignores another provider's report and a hostile session id", async () => {
    const other = await resolve({ readSnapshot: async () => snapshot("codex", SESSION) });
    expect(other).toMatchObject({ status: "unresolved", reason: "no-report" });
    const hostile = await resolve({ readStateFile: async () => hookState("../../../etc/passwd") });
    expect(hostile).toMatchObject({ status: "unresolved", reason: "no-report" });
  });

  it("refuses a Codex claim once the folder has a second rollout", async () => {
    const file: string = await rollout(SESSION);
    await rollout(OTHER_SESSION);
    const resolution = await resolve({
      findAgent: async () => paneWith(row(200, SHELL_PID, 200, "codex")),
      readSnapshot: async () => snapshot("codex", SESSION, { sessionFile: file }),
    });
    expect(resolution).toMatchObject({ status: "unresolved", reason: "ambiguous" });
  });

  // Two Codex in one folder: the idle one can claim the only rollout, which the other one writes.
  it("refuses a Codex rollout that the pane's own process group does not hold open", async () => {
    const file: string = await rollout(SESSION);
    const asked: number[] = [];
    const resolution = await resolve({
      findAgent: async () => paneWith(row(200, SHELL_PID, 200, "codex")),
      readSnapshot: async () => snapshot("codex", SESSION, { sessionFile: file }),
      openRollouts: async (processGroup) => {
        asked.push(processGroup);
        return [];
      },
    });
    expect(resolution).toMatchObject({ status: "unresolved", reason: "ambiguous" });
    expect(asked).toEqual([200]);
  });

  it("refuses a resume id whose rollout the process does not hold", async () => {
    const file: string = await rollout(SESSION);
    const resolution = await resolve({
      findAgent: async () => paneWith(row(200, SHELL_PID, 200, `codex resume ${SESSION}`)),
      findCodexSessionFile: async () => file,
      openRollouts: async () => [],
    });
    expect(resolution).toMatchObject({ status: "unresolved", reason: "ambiguous" });
  });

  // The watcher gives up after half a minute, and the rollout only appears with the first prompt.
  it("links the one rollout the process holds when nothing was reported", async () => {
    const file: string = await rollout(SESSION);
    const identity: LiveIdentity = await identityOf({ findAgent: async () => paneWith(row(200, SHELL_PID, 200, "codex")) });
    expect(identity).toMatchObject({ sessionId: SESSION, transcript: await fs.realpath(file), link: "reported" });
  });

  it("links the held rollout when a flag follows resume", async () => {
    await rollout(SESSION);
    const identity: LiveIdentity = await identityOf({
      findAgent: async () => paneWith(row(200, SHELL_PID, 200, "codex resume --full-auto")),
    });
    expect(identity.sessionId).toBe(SESSION);
  });

  it("links nothing when nothing was reported and the process holds two rollouts", async () => {
    const held: string[] = [await rollout(SESSION), await rollout(OTHER_SESSION)];
    const resolution = await resolve({
      findAgent: async () => paneWith(row(200, SHELL_PID, 200, "codex")),
      openRollouts: async () => held,
    });
    expect(resolution).toMatchObject({ status: "unresolved", reason: "ambiguous" });
  });

  it("says there is no report when nothing was reported and nothing is held", async () => {
    const resolution = await resolve({
      findAgent: async () => paneWith(row(200, SHELL_PID, 200, "codex")),
      openRollouts: async () => [],
    });
    expect(resolution).toMatchObject({ status: "unresolved", reason: "no-report" });
  });

  it("says unknown when the open files cannot be listed", async () => {
    const resolution = await resolve({
      findAgent: async () => paneWith(row(200, SHELL_PID, 200, "codex")),
      openRollouts: async () => {
        throw new Error("lsof");
      },
    });
    expect(resolution).toEqual({ status: "unknown" });
  });

  it("links nothing when the Codex rollout is gone", async () => {
    const resolution = await resolve({
      findAgent: async () => paneWith(row(200, SHELL_PID, 200, "codex")),
      readSnapshot: async () => snapshot("codex", SESSION, { sessionFile: path.join(root, "gone.jsonl") }),
    });
    expect(resolution).toMatchObject({ status: "unresolved", reason: "no-transcript" });
  });
});

describe("open files of a process group", () => {
  it("lists the interactive rollouts held by the group, a child included, and no other", async () => {
    const file: string = await rollout(SESSION);
    await rollout(OTHER_SESSION);
    const subagent: string = rolloutPath("33333333-3333-4333-8333-333333333333");
    await fs.writeFile(subagent, `${JSON.stringify({ type: "session_meta", payload: { source: { subagent: "review" } } })}\n`);
    const archived: string = path.join(root, "codex", "archived_sessions", "rollout-archived.jsonl");
    await fs.mkdir(path.dirname(archived), { recursive: true });
    await fs.copyFile(file, archived);
    // The holder is a child of the group leader, like the binary under the npm wrapper.
    const holder = spawn("sh", ["-c", `sleep 30 3>>"$0" 4>>"$1" 5>>"$2" & echo ready; wait`, file, subagent, archived], {
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    try {
      await once(holder.stdout, "data");
      const held: string[] = [await fs.realpath(file)];
      await expect.poll(() => defaultIdentityDeps.openRollouts(holder.pid as number)).toEqual(held);
    } finally {
      process.kill(-(holder.pid as number));
    }
  });
});

describe("the key follows what it identifies", () => {
  it("is stable across reads and changes with process, pane, profile and session", async () => {
    await transcript(SESSION);
    await transcript(OTHER_SESSION);
    const otherProfile: string = path.join(root, "other-profile");
    await transcript(SESSION, otherProfile);
    const base: string = (await identityOf(reported())).conversationKey;
    expect((await identityOf(reported())).conversationKey).toBe(base);
    const changes: Partial<IdentityDeps>[] = [
      { readProcessStart: async () => at(START + 1_000) },
      { getPaneId: async () => "%2" },
      { readProfile: async () => ({ kind: "set", dir: otherProfile }) },
      reported(OTHER_SESSION),
    ];
    for (const change of changes) {
      expect((await identityOf({ ...reported(), ...change })).conversationKey).not.toBe(base);
    }
  });
});
