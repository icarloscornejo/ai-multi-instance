import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claudeProjectDirName } from "./agentFallback";
import { createClaudeAdapter, type ClaudeRead, type ClaudeStream } from "./claudeAdapter";
import { createConversationRegistry } from "./conversationAdapters";
import { resolveConversationIdentity, type IdentityDeps, type LiveIdentity } from "./conversationIdentity";
import { classifyPane } from "./paneAgent";
import type { InstanceRecord } from "./types";

const SESSION = "11111111-1111-4111-8111-111111111111";
const OTHER_SESSION = "22222222-2222-4222-8222-222222222222";
const AT = "2026-03-02T12:00:00Z";
const CWD = "/work/project";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "ai-mi-claude-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

const line = (uuid: string, text: string, extra: object = {}): string =>
  `${JSON.stringify({ type: "user", uuid, timestamp: AT, version: "2.1.346", promptSource: "typed", message: { role: "user", content: text }, ...extra })}\n`;

const fileOf = (profile: string, sessionId: string = SESSION): string =>
  path.join(root, profile, "projects", claudeProjectDirName(CWD), `${sessionId}.jsonl`);

async function write(profile: string, content: string, sessionId: string = SESSION): Promise<string> {
  const file: string = fileOf(profile, sessionId);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
  return file;
}

function identity(profile = "me", extra: Partial<LiveIdentity> = {}): LiveIdentity {
  return {
    conversationKey: `key-${profile}`,
    instanceId: "aaaaaaaa",
    paneId: "%1",
    paneJobPid: 200,
    generation: "g",
    provider: "claude",
    profile: path.join(root, profile),
    sessionId: SESSION,
    transcript: fileOf(profile),
    link: "reported",
    ...extra,
  };
}

const state = (name: string, extra: object = {}): string =>
  JSON.stringify({ state: name, sessionId: SESSION, paneJobPid: 200, updatedAt: AT, since: AT, ...extra });

function adapter(readState: () => Promise<string | null> = async () => null) {
  return createClaudeAdapter({ readState });
}

async function ok(stream: ClaudeStream): Promise<Extract<ClaudeRead, { status: "ok" }>> {
  const read: ClaudeRead = await stream.read();
  if (read.status !== "ok") throw new Error(`unavailable: ${read.reason}`);
  return read;
}

const texts = (read: { events: { kind: string }[] }): unknown[] =>
  read.events.map((event) => ("text" in event ? event.text : "value" in event ? event.value : event.kind));

describe("the transcript of the identity", () => {
  it("is that session's file under that profile, not the newest of the folder", async () => {
    await write("me", line("u1", "mine"));
    await write("me", line("u2", "newer session"), OTHER_SESSION);
    await write("in", line("u3", "other profile"));
    expect(texts(await ok(await adapter().open(identity("me"))))).toEqual(["mine"]);
    expect(texts(await ok(await adapter().open(identity("in"))))).toEqual(["other profile"]);
  });

  it("is unavailable when it is a link or outside the profile's projects folder", async () => {
    const real: string = await write("in", line("u1", "theirs"));
    const linked: string = fileOf("me");
    await fs.mkdir(path.dirname(linked), { recursive: true });
    await fs.symlink(real, linked);
    expect(await (await adapter().open(identity("me"))).read()).toEqual({ status: "unavailable", reason: "symlink" });
    const outside = await adapter().open(identity("me", { transcript: real }));
    expect(await outside.read()).toEqual({ status: "unavailable", reason: "outside-roots" });
  });

  it("opens nothing without a Claude transcript", async () => {
    await expect(adapter().open(identity("me", { transcript: null }))).rejects.toThrow();
    await expect(adapter().open(identity("me", { provider: "codex" }))).rejects.toThrow();
  });

  it("reads only what was appended, and replaces everything after a rewind or a truncation", async () => {
    const file: string = await write("me", line("u1", "one") + line("u2", "two", { parentUuid: "a1" }));
    const stream: ClaudeStream = await adapter().open(identity());
    expect((await ok(stream)).replace).toBe(false);
    await fs.appendFile(file, line("u3", "three"));
    expect(texts(await ok(stream))).toEqual(["three"]);
    await fs.appendFile(file, line("u4", "two again", { parentUuid: "a1" }));
    const rewound = await ok(stream);
    expect([rewound.replace, texts(rewound)]).toEqual([true, ["one", "two again"]]);
    await fs.writeFile(file, line("u5", "fresh"));
    const truncated = await ok(stream);
    expect([truncated.replace, texts(truncated)]).toEqual([true, ["fresh"]]);
  });

  it("serves nothing after close", async () => {
    await write("me", line("u1", "one"));
    const stream: ClaudeStream = await adapter().open(identity());
    await stream.close();
    expect(await stream.read()).toEqual({ status: "unavailable", reason: "missing" });
  });

  it("serves nothing to a read that close overtakes", async () => {
    await write("me", line("u1", "one"));
    let release: (report: null) => void = () => {};
    let asked: () => void = () => {};
    const reading: Promise<void> = new Promise((resolve) => (asked = resolve));
    const stream: ClaudeStream = await adapter(() => {
      asked();
      return new Promise<null>((resolve) => (release = resolve));
    }).open(identity());
    const pending: Promise<ClaudeRead> = stream.read();
    await reading;
    await stream.close();
    release(null);
    expect(await pending).toEqual({ status: "unavailable", reason: "missing" });
  });

  it("replaces with only what still stands after a resync", async () => {
    const file: string = await write("me", line("u0", "old"));
    const stream: ClaudeStream = await adapter().open(identity());
    await ok(stream);
    await fs.writeFile(file, line("u1", "kept") + Array.from({ length: 1_100 }, (_, index) => line(`n${index}`, `m${index}`, { version: "9.9.9" })).join(""));
    const read = await ok(stream);
    expect([read.replace, read.events.length]).toEqual([true, 1_000]);
    expect(read.events[0]).toMatchObject({ category: "unverified-version" });
  });

  it("says when the version has no fixture", async () => {
    await write("me", line("u1", "one", { version: "9.9.9" }));
    const read = await ok(await adapter().open(identity()));
    expect(read.limited).toBe(true);
    expect(texts(read)).toEqual(["unsupported", "one"]);
  });

  it("changes nothing in the profile", async () => {
    const file: string = await write("me", line("u1", "one"));
    await fs.writeFile(path.join(root, "me", "settings.json"), '{"permissionMode":"plan"}');
    const listing = async (): Promise<unknown[]> =>
      Promise.all(
        (await fs.readdir(path.join(root, "me"), { recursive: true })).sort().map(async (name) => {
          const stats = await fs.lstat(path.join(root, "me", name));
          return [name, stats.size, stats.mtimeMs];
        })
      );
    const before = await listing();
    await (await adapter().open(identity())).read();
    expect(await listing()).toEqual(before);
    expect(file).toBe(identity().transcript);
  });
});

describe("hook signals", () => {
  it("adds one status per change of this process's session", async () => {
    await write("me", line("u1", "one"));
    let report: string | null = state("working");
    const stream: ClaudeStream = await adapter(async () => report).open(identity());
    const first = await ok(stream);
    expect(texts(first)).toEqual(["one", "running"]);
    expect(first.events[1]).toMatchObject({ kind: "status", source: "hook", timestamp: AT });
    expect((await ok(stream)).events).toEqual([]);
    report = state("waiting");
    const waiting = await ok(stream);
    report = state("working");
    const again = await ok(stream);
    expect([...texts(waiting), ...texts(again)]).toEqual(["waiting", "running"]);
    expect(new Set([first.events[1], ...waiting.events, ...again.events].map((event) => event.eventId)).size).toBe(3);
  });

  it("keeps the current status in a replacement set", async () => {
    const file: string = await write("me", line("u1", "one"));
    const stream: ClaudeStream = await adapter(async () => state("idle")).open(identity());
    await ok(stream);
    await fs.writeFile(file, line("u2", "new"));
    expect(texts(await ok(stream))).toEqual(["new", "idle"]);
  });

  it.each([
    ["another session", state("working", { sessionId: OTHER_SESSION })],
    ["another pane job", state("working", { paneJobPid: 999 })],
    ["an unreadable report", "{"],
    ["no timestamp a client would accept", state("working", { since: "yesterday 2026", updatedAt: "Mon Mar 2 2026" })],
  ])("ignores %s", async (_label, report) => {
    await write("me", line("u1", "one"));
    expect(texts(await ok(await adapter(async () => report).open(identity())))).toEqual(["one"]);
  });

  it("goes on when the report cannot be read", async () => {
    await write("me", line("u1", "one"));
    const stream = await adapter(async () => Promise.reject(new Error("denied"))).open(identity());
    expect(texts(await ok(stream))).toEqual(["one"]);
  });
});

describe("logs", () => {
  it("holds no content on success or failure", async () => {
    const logged: unknown[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void logged.push(args));
    }
    await write("me", `${line("u1", "sk-secret-value")}not json sk-secret-value\n`);
    await (await adapter(async () => "sk-secret-value").open(identity())).read();
    await (await adapter().open(identity("gone"))).read();
    expect(JSON.stringify(logged)).not.toContain("sk-secret-value");
  });
});

describe("with the real resolver and registry", () => {
  const instance: InstanceRecord = {
    id: "aaaaaaaa", label: "a", locationPath: CWD, tmuxSession: "ccdash-aaaaaaaa", provider: "claude", command: "", model: null, effort: null, fontSize: 13, createdAt: "",
  };

  it("follows the reported session and closes when it changes or cannot be resolved", async () => {
    await write("me", line("u1", "one"));
    let sessionId: string = SESSION;
    const deps: IdentityDeps = {
      findAgent: async () =>
        classifyPane(
          [
            { pid: 100, ppid: 1, pgid: 100, tpgid: 200, elapsedSeconds: 60, args: "-zsh" },
            { pid: 200, ppid: 100, pgid: 200, tpgid: 200, elapsedSeconds: 60, args: "claude" },
          ],
          100,
          Date.parse(AT)
        ),
      sessionPresence: async () => "present",
      getPaneId: async () => "%1",
      readAgentArgs: async () => "claude",
      readProfile: async () => ({ kind: "set", dir: path.join(root, "me") }),
      readCwd: async () => CWD,
      readProcessStart: async () => new Date(Date.parse(AT) - 60_000).toISOString(),
      readStateFile: async () => state("idle", { sessionId }),
      readSnapshot: async () => null,
      readSiblings: async () => [],
      findCodexSessionFile: async () => undefined,
      openRollouts: async () => [],
    };
    const registry = createConversationRegistry({ claude: adapter() }, (record) => resolveConversationIdentity(record, deps));
    const resolved = await registry.refresh(instance);
    expect(resolved).toMatchObject({ stream: "open", resolution: { identity: { paneJobPid: 200, sessionId: SESSION } } });
    // /clear: a new session id whose transcript is not written yet.
    sessionId = OTHER_SESSION;
    expect(await registry.refresh(instance)).toMatchObject({ stream: "none", resolution: { status: "unresolved", reason: "no-transcript" } });
    await write("me", line("u2", "two"), OTHER_SESSION);
    expect((await registry.refresh(instance)).stream).toBe("open");
  });
});
