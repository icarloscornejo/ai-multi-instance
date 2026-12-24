import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentStateEntry } from "./agentState";
import { parseConversationMessage, type ConversationEvent, type ConversationMessage } from "./conversationContract";
import { createConversationCounters, type ConversationCounters } from "./conversationCounters";
import { conversationFlags } from "./conversationFlags";
import {
  createConversationHistory,
  decodeCursor,
  encodeCursor,
  HISTORY_PARSERS,
  type ConversationHistoryDeps,
  type HistoryParser,
  type HistoryReply,
} from "./conversationHistory";
import type { IdentityResolution, LiveIdentity } from "./conversationIdentity";
import type { InstanceRecord } from "./types";

type Snapshot = Extract<ConversationMessage, { type: "snapshot" }>;
type Page = Extract<ConversationMessage, { type: "page" }>;

const KEY = "a".repeat(32);
const NOW = "2026-12-12T10:00:00Z";

let root: string;
let profile: string;
let transcript: string;
let resolution: IdentityResolution;
let agentState: AgentStateEntry | undefined;
let ready: boolean;
let counters: ConversationCounters;

const identity = (overrides: Partial<LiveIdentity> = {}): LiveIdentity => ({
  conversationKey: KEY,
  instanceId: "inst",
  paneId: "%42",
  generation: "g".repeat(32),
  paneJobPid: 100,
  provider: "claude",
  profile,
  sessionId: "session-1",
  transcript,
  link: "reported",
  ...overrides,
});

// The fake provider: `{"n":1}` is one message, `text` overrides its text, `copies` repeats it.
const parser: HistoryParser = (record, { conversationKey, eventId }) => {
  if (record.boom === true) throw new Error(`secret ${String(record.text)}`);
  if (record.status === true || record.status === "interrupted") {
    const value = record.status === true ? "running" : "interrupted";
    return [{ conversationKey, eventId, timestamp: NOW, source: "transcript", kind: "status", value }];
  }
  if (record.broken === true) return [{ kind: "message" } as unknown as ConversationEvent];
  const copies: number = typeof record.copies === "number" ? record.copies : 1;
  return Array.from({ length: copies }, (_, index) => ({
    conversationKey,
    eventId: copies === 1 ? eventId : `${eventId}:${index}`,
    timestamp: NOW,
    source: "transcript" as const,
    kind: "message" as const,
    role: "user" as const,
    text: typeof record.text === "string" ? record.text : `message ${String(record.n)}`,
    phase: "final" as const,
  }));
};

const instance = { id: "inst", provider: "claude", tmuxSession: "ccdash-inst" } as unknown as InstanceRecord;

function service(overrides: Partial<ConversationHistoryDeps> = {}) {
  return createConversationHistory({
    resolve: async () => resolution,
    agentState: async () => agentState,
    isReady: () => ready,
    parsers: { claude: parser, codex: parser },
    codexSessionsRoot: () => path.join(root, "codex", "sessions"),
    counters,
    flags: async () => conversationFlags(undefined),
    ...overrides,
  });
}

const record = (value: Record<string, unknown>): string => `${JSON.stringify(value)}\n`;
const numbered = (from: number, to: number): string =>
  Array.from({ length: to - from + 1 }, (_, index) => record({ n: from + index })).join("");

function message(reply: HistoryReply): ConversationMessage {
  const parsed = parseConversationMessage(JSON.stringify(reply.body));
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.message;
}

describe("the read flag", () => {
  it("is the one of the provider the pane runs, not of the instance", async () => {
    // A claude instance whose pane now runs codex.
    resolution = { status: "unresolved", provider: "codex", reason: "no-report" };
    const history = service({ flags: async () => conversationFlags({ providers: { codex: { read: false } } }) });
    const reply: HistoryReply = await history.read(instance, {});
    expect(reply.status).toBe(409);
  });
});

async function snapshot(history = service()): Promise<Snapshot> {
  const reply: HistoryReply = await history.read(instance, {});
  expect(reply.status).toBe(200);
  return message(reply) as Snapshot;
}

async function page(before: string, history = service()): Promise<Page> {
  const reply: HistoryReply = await history.read(instance, { before });
  expect(reply.status).toBe(200);
  return message(reply) as Page;
}

async function failure(before: string | undefined, history = service()): Promise<[number, string, boolean]> {
  const reply: HistoryReply = await history.read(instance, { before });
  const body = message(reply);
  if (body.type !== "error") throw new Error(`got a ${body.type}`);
  expect(body.error.message).not.toContain(root);
  return [reply.status, body.error.code, body.error.retryable];
}

const texts = (events: ConversationEvent[]): unknown[] => events.map((event) => (event.kind === "message" ? event.text : event.kind));

const read = (body: Snapshot): [string, string | undefined] => {
  const capability = body.capabilities.read;
  return [capability.support, capability.support === "supported" ? undefined : capability.reason];
};

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "mi-history-"));
  profile = path.join(root, "profile");
  mkdirSync(path.join(profile, "projects", "p"), { recursive: true });
  transcript = path.join(profile, "projects", "p", "session-1.jsonl");
  writeFileSync(transcript, numbered(1, 3));
  resolution = { status: "resolved", identity: identity() };
  agentState = undefined;
  ready = true;
  counters = createConversationCounters(() => 0, vi.fn());
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("the send capability", () => {
  const writing = async () => conversationFlags({ providers: { claude: { write: true }, codex: { write: true } } });
  const version = (value: string): string => record({ n: 1, version: value });

  it.each([
    ["writing is on and Claude is new enough", "2.1.346", "claude", writing, "supported"],
    ["a later major part is compared as a number", "2.10.0", "claude", writing, "supported"],
    ["Claude is too old", "2.1.99", "claude", writing, "unavailable"],
    ["writing is off", "2.1.346", "claude", async () => conversationFlags(undefined), "unavailable"],
    ["the pane runs Codex", "2.1.346", "codex", writing, "unavailable"],
  ] as const)("when %s", async (_name, cli, provider, flags, support) => {
    writeFileSync(transcript, version(cli));
    resolution = { status: "resolved", identity: identity({ provider }) };
    const root_ = provider === "codex" ? path.join(root, "codex", "sessions") : undefined;
    if (root_ !== undefined) {
      mkdirSync(root_, { recursive: true });
      const rollout: string = path.join(root_, "rollout.jsonl");
      writeFileSync(rollout, version(cli));
      resolution = { status: "resolved", identity: identity({ provider, transcript: rollout }) };
    }
    const { capabilities } = await snapshot(service({ flags }));
    expect(capabilities.read.support).toBe("supported");
    expect(capabilities.send.support).toBe(support);
    if (capabilities.send.support === "supported") expect(capabilities.send.delivery).toBe("guarded-terminal");
    // Stop types into the same terminal, under the same conditions.
    expect(capabilities.interrupt.support).toBe(support);
    expect(capabilities.approvals.support).toBe("unavailable");
  });

  it("offers approvals and questions, answered natively, once answering is on", async () => {
    writeFileSync(transcript, version("2.1.346"));
    resolution = { status: "resolved", identity: identity({ provider: "claude" }) };
    const flags = async () => conversationFlags({ providers: { claude: { answer: true } } });
    const { capabilities } = await snapshot(service({ flags }));
    expect([capabilities.approvals, capabilities.questions]).toEqual([
      { support: "supported", delivery: "native" },
      { support: "supported", delivery: "native" },
    ]);
  });
});

describe("attachments and slash commands", () => {
  it.each([
    ["2.1.347", true, "supported"],
    ["2.1.346", true, "unavailable"],
    ["2.1.347", false, "unavailable"],
  ])("Claude %s with writing %s: %s", async (version, write, support) => {
    writeFileSync(transcript, record({ n: 1, version }));
    const { capabilities } = await snapshot(service({ flags: async () => conversationFlags({ providers: { claude: { write } } }) }));
    expect([capabilities.attachments.support, capabilities.slashCommands.support]).toEqual([support, support]);
  });
});

describe("snapshot", () => {
  it("gives identity, capabilities, status and the last page, and no local path", async () => {
    const history = service();
    const reply: HistoryReply = await history.read(instance, {});
    const body = message(reply) as Snapshot;
    expect(body.identity).toMatchObject({ conversationKey: KEY, instanceId: "inst", provider: "claude", sessionId: "session-1" });
    expect(body.identity.epoch).toMatch(/^[0-9a-f]{32}$/);
    expect(read(body)).toEqual(["supported", undefined]);
    expect(body.capabilities.send.support).toBe("unavailable");
    expect(body.status).toBe("unknown");
    expect(texts(body.events)).toEqual(["message 1", "message 2", "message 3"]);
    expect(body.before).toBeNull();
    expect(body.after).toEqual({ conversationKey: KEY, epoch: body.identity.epoch, seq: 0 });
    for (const secret of [root, "%42", "session-1.jsonl"]) expect(JSON.stringify(reply.body)).not.toContain(secret);
  });

  it("takes the epoch and sequence of a live watcher", async () => {
    const body = message(await service().read(instance, { epoch: "live-epoch", seq: 7 })) as Snapshot;
    expect(body.identity.epoch).toBe("live-epoch");
    expect(body.after.seq).toBe(7);
  });

  it("pages older history without repeating or losing an event, under the snapshot's epoch", async () => {
    writeFileSync(transcript, numbered(1, 450));
    const history = service();
    const first = message(await history.read(instance, { epoch: "live-epoch" })) as Snapshot;
    const all: ConversationEvent[] = [...first.events];
    let before: string | null = first.before;
    while (before !== null) {
      expect(before.length).toBeLessThanOrEqual(256);
      expect(before).not.toContain("session");
      const older: Page = await page(before, history);
      expect([older.conversationKey, older.epoch]).toEqual([KEY, "live-epoch"]);
      all.unshift(...older.events);
      before = older.before;
    }
    expect(texts(all)).toEqual(Array.from({ length: 450 }, (_, index) => `message ${index + 1}`));
    expect(new Set(all.map((event) => event.eventId)).size).toBe(450);
  });

  it("tells missing, empty and incomplete sources apart", async () => {
    writeFileSync(transcript, "");
    const empty = await snapshot();
    expect([read(empty)[0], empty.events, empty.before, empty.incomplete]).toEqual(["supported", [], null, undefined]);

    rmSync(transcript);
    const missing = await snapshot();
    expect(read(missing)).toEqual(["unknown", expect.stringContaining("No transcript yet")]);

    writeFileSync(transcript, numbered(1, 30));
    let chunks = 0;
    const cut = await snapshot(
      service({
        limits: {
          chunkBytes: 40,
          onChunk: () => {
            chunks += 1;
            if (chunks === 2) throw Object.assign(new Error("disk"), { code: "EIO" });
          },
        },
      })
    );
    expect(cut.incomplete).toBe(true);
  });

  it("answers session-stale when the file keeps changing under the first read", async () => {
    let rewrites = 0;
    const history = service({
      limits: {
        onChunk: () => {
          rewrites += 1;
          writeFileSync(transcript, numbered(rewrites * 100, rewrites * 100 + 2));
        },
      },
    });
    expect(await failure(undefined, history)).toEqual([503, "session-stale", true]);
  });
});

describe("states", () => {
  const cases: [string, IdentityResolution, boolean, string, RegExp][] = [
    ["starting", { status: "no-agent" }, false, "unknown", /starting/i],
    ["starting before the first report", { status: "unresolved", provider: "claude", reason: "no-report" }, false, "unknown", /starting/i],
    ["no agent", { status: "no-agent" }, true, "unavailable", /no agent is running/i],
    ["no report", { status: "unresolved", provider: "claude", reason: "no-report" }, true, "unknown", /not reported/i],
    ["no transcript", { status: "unresolved", provider: "claude", reason: "no-transcript" }, true, "unknown", /no transcript yet/i],
    ["ambiguous", { status: "unresolved", provider: "claude", reason: "ambiguous" }, true, "unknown", /cannot tell/i],
  ];

  it.each(cases)("%s", async (_name, next, isReady, support, reason) => {
    resolution = next;
    ready = isReady;
    const body = await snapshot();
    expect(read(body)).toEqual([support, expect.stringMatching(reason)]);
    expect([body.events, body.before, body.identity.sessionId]).toEqual([[], null, null]);
  });

  it("says unsupported for a provider it cannot read", async () => {
    const body = await snapshot(service({ parsers: {} }));
    expect(read(body)).toEqual(["unavailable", expect.stringMatching(/cannot read/i)]);
    expect(counters.snapshot().capability).toEqual({ unsupported: 1 });

    resolution = { status: "resolved", identity: identity({ provider: "cursor", transcript: null }) };
    expect(read(await snapshot())[0]).toBe("unavailable");

    // A Codex with a CODEX_HOME of its own keeps its rollout outside the roots MI reads.
    resolution = { status: "resolved", identity: identity({ provider: "codex" }) };
    expect(read(await snapshot())[0]).toBe("unavailable");
    expect(counters.snapshot().capability).toEqual({ unsupported: 3 });
  });

  it("reads a Codex rollout inside the server's sessions folder", async () => {
    mkdirSync(path.join(root, "codex", "sessions"), { recursive: true });
    const rollout: string = path.join(root, "codex", "sessions", "rollout.jsonl");
    writeFileSync(rollout, numbered(1, 1));
    resolution = { status: "resolved", identity: identity({ provider: "codex", transcript: rollout }) };
    expect(texts((await snapshot()).events)).toEqual(["message 1"]);
  });

  it("answers session-stale when the pane could not be checked", async () => {
    resolution = { status: "unknown" };
    expect(await failure(undefined)).toEqual([503, "session-stale", true]);
    expect(counters.snapshot().resolver).toEqual({ "probe-failed": 1 });
  });

  it("answers transcript-unreadable for a source it will not open", async () => {
    resolution = { status: "resolved", identity: identity({ transcript: path.join(root, "elsewhere.jsonl") }) };
    writeFileSync(path.join(root, "elsewhere.jsonl"), numbered(1, 1));
    expect(await failure(undefined)).toEqual([500, "transcript-unreadable", true]);
    expect(counters.snapshot().stream).toEqual({ "outside-roots": 1 });
  });

  it("serves an interruption as an event without taking the status from it", async () => {
    writeFileSync(transcript, numbered(1, 1) + record({ status: "interrupted" }));
    const body = await snapshot();
    expect(texts(body.events)).toEqual(["message 1", "status"]);
    expect(body.status).toBe("unknown");
  });

  it("takes the status from runtime evidence only", async () => {
    writeFileSync(transcript, record({ status: true }) + numbered(1, 1));
    const quiet = await snapshot();
    expect(quiet.status).toBe("unknown");
    expect(texts(quiet.events)).toEqual(["message 1"]);
    for (const [state, status] of [["waiting", "waiting"], ["working", "running"], ["idle", "idle"]] as const) {
      agentState = { state, updatedAt: NOW };
      expect((await snapshot()).status).toBe(status);
    }
    const failing = service({ agentState: async () => Promise.reject(new Error("tmux")) });
    expect((await snapshot(failing)).status).toBe("unknown");
  });
});

describe("cursors", () => {
  async function cursorOfFirstPage(): Promise<string> {
    writeFileSync(transcript, numbered(1, 300));
    const before: string | null = (await snapshot()).before;
    if (before === null) throw new Error("no older history");
    return before;
  }

  it("refuses a malformed cursor", async () => {
    for (const before of ["", "nope", Buffer.from('{"k":1}').toString("base64url"), "x".repeat(500)]) {
      expect(await failure(before)).toEqual([400, "invalid-payload", false]);
    }
  });

  it("refuses the cursor of another conversation or of a rewritten source", async () => {
    const before: string = await cursorOfFirstPage();
    resolution = { status: "resolved", identity: identity({ conversationKey: "b".repeat(32) }) };
    expect(await failure(before)).toEqual([409, "cursor-stale", false]);
    resolution = { status: "no-agent" };
    expect(await failure(before)).toEqual([409, "cursor-stale", false]);
    resolution = { status: "unknown" };
    expect(await failure(before)).toEqual([503, "session-stale", true]);
    resolution = { status: "resolved", identity: identity() };
    writeFileSync(transcript, numbered(500, 900));
    expect(await failure(before)).toEqual([409, "cursor-stale", false]);
    rmSync(transcript);
    expect(await failure(before)).toEqual([409, "cursor-stale", false]);
  });

  it("keeps serving a cursor while the file only grows", async () => {
    const before: string = await cursorOfFirstPage();
    appendFileSync(transcript, numbered(301, 320));
    expect((await page(before)).events).toHaveLength(100);
  });

  it("stays under 256 characters and refuses a longer epoch", () => {
    const position = { offset: Number.MAX_SAFE_INTEGER, skipping: true, check: "f".repeat(32) };
    const longest: string = encodeCursor({ conversationKey: KEY, epoch: "e".repeat(64), position });
    expect(longest.length).toBeLessThanOrEqual(256);
    expect(decodeCursor(longest)).toEqual({ conversationKey: KEY, epoch: "e".repeat(64), position });
    expect(() => encodeCursor({ conversationKey: KEY, epoch: "e".repeat(65), position })).toThrow();
  });
});

describe("limits and failures", () => {
  it("turns a record too big for a page into one marker and moves past it", async () => {
    // Three bytes each in UTF-8: well under the budget in characters, over it in bytes.
    const wide: string = "好".repeat(60_000);
    writeFileSync(transcript, numbered(1, 1) + record({ copies: 4, text: wide }) + record({ copies: 201 }));
    const body = await snapshot();
    expect(texts(body.events)).toEqual(["message 1", "unsupported", "unsupported"]);
    expect(body.events[1]).toMatchObject({ category: "oversized-entry", truncated: true });
    expect(body.before).toBeNull();
  });

  it("keeps a page under 512 KiB and puts the rest behind the cursor", async () => {
    const text: string = "y".repeat(60_000);
    writeFileSync(transcript, Array.from({ length: 12 }, () => record({ text })).join(""));
    const body = await snapshot();
    expect(Buffer.byteLength(JSON.stringify(body.events))).toBeLessThanOrEqual(512 * 1024);
    expect(body.events.length + (await page(body.before as string)).events.length).toBe(12);
  });

  it("marks a record the parser cannot take, and counts it without logging content", async () => {
    const log = vi.fn();
    counters = createConversationCounters(() => 0, log);
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    writeFileSync(transcript, record({ boom: true, text: "private prompt" }) + record({ broken: true }) + "not json\n");
    const body = await snapshot();
    expect(texts(body.events)).toEqual(["unsupported", "unsupported", "unsupported"]);
    expect(counters.snapshot().parser).toEqual({ threw: 1, "invalid-event": 1, "corrupt-line": 1 });
    expect(JSON.stringify([log.mock.calls, spy.mock.calls])).not.toContain("private prompt");
    spy.mockRestore();
  });

  it("gives a parser a time and survives one that returns no list", async () => {
    writeFileSync(transcript, numbered(1, 1));
    let given = "";
    const history = service({
      parsers: {
        claude: (_record, { timestamp }) => {
          given = timestamp;
          return undefined as unknown as ConversationEvent[];
        },
      },
    });
    expect(texts((await snapshot(history)).events)).toEqual(["unsupported"]);
    expect(Number.isNaN(Date.parse(given))).toBe(false);
  });

  it("answers a fixed text for an unexpected failure", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const history = service({
      resolve: async () => {
        throw new TypeError(`token abc at ${root}`);
      },
    });
    const reply: HistoryReply = await history.read(instance, {});
    expect(reply.status).toBe(500);
    expect(JSON.stringify(reply.body)).not.toMatch(/token|abc|mi-history/);
    expect(JSON.stringify(spy.mock.calls)).not.toContain("abc");
    spy.mockRestore();
  });

  it("refuses a fifth read at once", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const history = service({
      resolve: async () => {
        await gate;
        return resolution;
      },
    });
    const running = [1, 2, 3, 4].map(() => history.read(instance, {}));
    expect(await failure(undefined, history)).toEqual([429, "history-busy", true]);
    release();
    expect((await Promise.all(running)).map((reply) => reply.status)).toEqual([200, 200, 200, 200]);
    expect((await history.read(instance, {})).status).toBe(200);
  });
});

describe("Claude Code history", () => {
  const entry = (n: number, type: "user" | "assistant", text: string, version: string): string =>
    record({ type, uuid: `u${n}`, timestamp: NOW, version, message: { role: type, content: [{ type: "text", text }] } });

  it("reads a Claude transcript with the registered parser", async () => {
    writeFileSync(transcript, entry(1, "user", "hello", "2.1.346") + entry(2, "assistant", "hi", "2.1.346"));
    const body = await snapshot(service({ parsers: HISTORY_PARSERS }));
    expect(read(body)).toEqual(["supported", undefined]);
    expect(texts(body.events)).toEqual(["hello", "hi"]);
  });

  it("says once per page that a version is not verified, without spending the page on it", async () => {
    writeFileSync(transcript, Array.from({ length: 150 }, (_, index) => entry(index, "user", `p${index}`, "9.9.9")).join(""));
    const body = await snapshot(service({ parsers: HISTORY_PARSERS }));
    expect(body.events).toHaveLength(151);
    expect(body.events.filter((event) => event.eventId === "unverified-version")).toHaveLength(1);
    expect(body.events[0].kind).toBe("message");
  });
});

describe("counters", () => {
  it("tells categories apart and logs each code at most once a minute", () => {
    let nowMs = 0;
    const log = vi.fn();
    const counted = createConversationCounters(() => nowMs, log);
    counted.count("auth", "unauthorized");
    counted.count("auth", "unauthorized");
    counted.count("stream", "unreadable");
    expect(log).toHaveBeenCalledTimes(2);
    nowMs = 60_000;
    counted.count("auth", "unauthorized");
    expect(log).toHaveBeenLastCalledWith(expect.stringContaining("auth unauthorized (1 more"));
    expect(counted.snapshot()).toEqual({ resolver: {}, parser: {}, stream: { unreadable: 1 }, auth: { unauthorized: 3 }, capability: {} });
  });
});
