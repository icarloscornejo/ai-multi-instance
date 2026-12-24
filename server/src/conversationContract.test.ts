import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  CONVERSATION_CAPABILITY_NAMES,
  CONVERSATION_MAX_MESSAGE_BYTES,
  CONVERSATION_SCHEMA_VERSION,
  parseConversationCapabilities,
  parseConversationCursor,
  parseConversationEvent,
  parseConversationMessage,
  type ConversationCapabilities,
  type ConversationEvent,
  type ConversationMessage,
} from "./conversationContract";

const KIB: number = 1024;
const envelope = {
  conversationKey: "c1",
  eventId: "e1",
  timestamp: "2000-01-01T00:00:00.000Z",
  source: "transcript",
} as const;
const textEvent: ConversationEvent = { ...envelope, kind: "message", role: "user", text: "hi", phase: "final" };
const capabilities: ConversationCapabilities = Object.fromEntries(
  CONVERSATION_CAPABILITY_NAMES.map((name) => [name, { support: "unavailable", reason: "not yet" }])
) as ConversationCapabilities;
const identity = {
  conversationKey: "c1",
  instanceId: "i1",
  provider: "claude",
  sessionId: null,
  generation: "g1",
  epoch: "x1",
} as const;
const cursor = { conversationKey: "c1", epoch: "x1", seq: 0 };
const version = CONVERSATION_SCHEMA_VERSION;
const snapshot: ConversationMessage = {
  schemaVersion: version,
  type: "snapshot",
  identity,
  capabilities,
  status: "idle",
  events: [textEvent],
  before: null,
  after: cursor,
};
const eventMessage: ConversationMessage = { schemaVersion: version, type: "event", epoch: "x1", seq: 1, event: textEvent };
const messages: ConversationMessage[] = [
  snapshot,
  eventMessage,
  { schemaVersion: version, type: "page", conversationKey: "c1", epoch: "x1", events: [textEvent], before: "h1" },
  { schemaVersion: version, type: "receipt", actionId: "a1", state: "confirmed", eventId: "e1" },
  { schemaVersion: version, type: "receipt", actionId: "a2", state: "failed", draft: { revision: "r1" } },
  { schemaVersion: version, type: "error", error: { code: "nope", message: "no", retryable: false } },
];

const parse = (value: unknown) => parseConversationMessage(JSON.stringify(value));
const codeOf = (raw: string): string => {
  const result = parseConversationMessage(raw);
  return result.ok ? "ok" : result.error.code;
};
const code = (value: unknown): string => codeOf(JSON.stringify(value));
const eventWith = (event: unknown) => ({ ...eventMessage, event });
const parsedEvent = (event: unknown): unknown => {
  const result = parse(eventWith(event));
  return result.ok && result.message.type === "event" ? result.message.event : result;
};

describe("parseConversationMessage", () => {
  it("round trips every message type", () => {
    for (const message of messages) expect(parse(message)).toEqual({ ok: true, message });
  });

  it("round trips every event kind", () => {
    const events: ConversationEvent[] = [
      { ...envelope, kind: "tool_call", callId: "t1", name: "Bash", summary: "ls" },
      { ...envelope, kind: "tool_result", callId: "t1", status: "success", output: "ok", truncated: true },
      { ...envelope, kind: "status", value: "running" },
      { ...envelope, kind: "approval", requestId: "r1", summary: "run?", options: [{ id: "y", label: "Yes" }] },
      { ...envelope, kind: "question", requestId: "r2", prompt: "which?" },
      { ...envelope, kind: "error", code: "boom", message: "failed" },
      { ...envelope, kind: "unsupported", category: "plan" },
    ];
    for (const event of events) expect(parsedEvent(event)).toEqual(event);
  });

  it("answers each bad envelope with its own code and never throws", () => {
    expect(codeOf("{nope")).toBe("invalid-json");
    for (const raw of ["null", "[]", "3", '"x"']) expect(codeOf(raw)).toBe("invalid-payload");
    expect(code({ type: "error" })).toBe("schema-incompatible");
    expect(code({ ...eventMessage, schemaVersion: 2 })).toBe("schema-incompatible");
    expect(code({ schemaVersion: version })).toBe("invalid-payload");
    expect(code({ schemaVersion: version, type: 4 })).toBe("invalid-payload");
    for (const type of ["hello", "toString", "__proto__"]) {
      expect(code({ schemaVersion: version, type })).toBe("unsupported-message");
    }
  });

  it("limits the whole message in UTF-8 bytes", () => {
    const overByOne: string = `"${"é".repeat(CONVERSATION_MAX_MESSAGE_BYTES / 2 - 1)}a"`;
    const atLimit: string = `"${"é".repeat(CONVERSATION_MAX_MESSAGE_BYTES / 2 - 1)}"`;
    expect(codeOf(atLimit)).toBe("invalid-payload");
    expect(codeOf(overByOne)).toBe("message-too-large");
    expect(codeOf("a".repeat(CONVERSATION_MAX_MESSAGE_BYTES + 1))).toBe("message-too-large");
  });

  it("drops unknown fields at every depth", () => {
    const result = parse({
      ...snapshot,
      extra: 1,
      identity: { ...identity, path: "/secret" },
      events: [{ ...textEvent, raw: {} }],
      after: { ...cursor, extra: true },
    });
    expect(result).toEqual({ ok: true, message: snapshot });
  });

  it("keeps only the envelope of an unknown event kind", () => {
    expect(parsedEvent({ ...envelope, kind: "k".repeat(100), payload: "x" })).toEqual({
      ...envelope,
      kind: "unsupported",
      category: "k".repeat(64),
    });
    expect(code(eventWith({ ...envelope, kind: 4 }))).toBe("invalid-payload");
  });

  it("falls back on unknown values where that fails closed", () => {
    expect(parsedEvent({ ...envelope, kind: "status", value: "paused" })).toMatchObject({ value: "unknown" });
    expect(parsedEvent({ ...envelope, kind: "tool_result", callId: "t", status: "partial" })).toMatchObject({
      status: "unknown",
    });
    expect(parse({ schemaVersion: version, type: "receipt", actionId: "a", state: "seen" })).toMatchObject({
      message: { state: "uncertain" },
    });
    expect(parse({ ...snapshot, status: "paused" })).toMatchObject({ message: { status: "unknown" } });
  });

  it("reads every receipt state back as it was sent", () => {
    for (const state of ["queued", "withdrawn", "pending", "dispatched", "confirmed", "failed", "uncertain"]) {
      expect(parse({ schemaVersion: version, type: "receipt", actionId: "a", state })).toMatchObject({ message: { state } });
    }
    const waiting = { state: "queued", error: { code: "terminal-draft", message: "m", retryable: true }, draft: { revision: "r1" } };
    expect(parse({ schemaVersion: version, type: "receipt", actionId: "a", ...waiting })).toMatchObject({ message: waiting });
  });

  it("rejects unknown identity, source, role and phase", () => {
    expect(code({ ...snapshot, identity: { ...identity, provider: "other-agent" } })).toBe("invalid-payload");
    expect(code(eventWith({ ...textEvent, source: "guess" }))).toBe("invalid-payload");
    expect(code(eventWith({ ...textEvent, role: "system" }))).toBe("invalid-payload");
    expect(code(eventWith({ ...textEvent, phase: "draft" }))).toBe("invalid-payload");
  });

  it("rejects missing and wrong typed required fields, naming the path and never the value", () => {
    const result = parse(eventWith({ ...textEvent, text: { secret: "hunter2" } }));
    expect(result).toEqual({
      ok: false,
      error: { code: "invalid-payload", message: "invalid field at event.text", retryable: false },
    });
    expect(code(eventWith({ ...textEvent, eventId: undefined }))).toBe("invalid-payload");
    for (const timestamp of ["yesterday", "1", "hello 2000"]) {
      expect(code(eventWith({ ...textEvent, timestamp }))).toBe("invalid-payload");
    }
    expect(code({ ...snapshot, identity: { ...identity, epoch: " " } })).toBe("invalid-payload");
    expect(code({ ...snapshot, before: "" })).toBe("invalid-payload");
  });

  it("requires a safe non negative seq, and at least 1 on an event message", () => {
    for (const seq of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "1"]) {
      expect(code({ ...eventMessage, seq })).toBe("invalid-payload");
    }
    for (const seq of [-1, 1.5]) expect(parseConversationCursor({ ...cursor, seq }).ok).toBe(false);
    expect(parseConversationCursor(cursor)).toEqual({ ok: true, value: cursor });
  });

  it("enforces each size limit at and over it", () => {
    const option = { id: "o", label: "l" };
    const question = { ...envelope, kind: "question", requestId: "r", prompt: "p" };
    const cases: [(size: number) => unknown, number][] = [
      [(size) => eventWith({ ...textEvent, text: "a".repeat(size) }), 64 * KIB],
      [(size) => eventWith({ ...textEvent, eventId: "a".repeat(size) }), 256],
      [(size) => eventWith({ ...question, options: Array(size).fill(option) }), 20],
      [(size) => eventWith({ ...question, options: [{ id: "o", label: "a".repeat(size) }] }), KIB],
      [(size) => eventWith({ ...envelope, kind: "error", code: "a".repeat(size), message: "m" }), 256],
      [(size) => eventWith({ ...envelope, kind: "error", code: "c", message: "a".repeat(size) }), 4 * KIB],
      [(size) => eventWith({ ...envelope, kind: "unsupported", category: "a".repeat(size) }), 256],
      [(size) => ({ ...snapshot, events: Array(size).fill(textEvent) }), 200],
      [(size) => ({ ...snapshot, before: "a".repeat(size) }), 256],
    ];
    for (const [build, limit] of cases) {
      expect(code(build(limit))).toBe("ok");
      expect(code(build(limit + 1))).toBe("invalid-payload");
    }
  });

  it("fits the worst case messages under the byte limit", () => {
    // U+0001 costs six bytes once escaped, the worst a character can.
    const worst = (size: number): string => "\u0001".repeat(size);
    const header = {
      ...snapshot,
      identity: { ...identity, instanceId: worst(256), generation: worst(256), sessionId: worst(256) },
      capabilities: Object.fromEntries(
        CONVERSATION_CAPABILITY_NAMES.map((name) => [name, { support: "unavailable", reason: worst(KIB) }])
      ),
    };
    const question = {
      ...envelope,
      conversationKey: worst(256),
      eventId: worst(256),
      turnId: worst(256),
      itemId: worst(256),
      parentItemId: worst(256),
      kind: "question",
      requestId: worst(256),
      prompt: worst(64 * KIB),
      options: Array(20).fill({ id: worst(256), label: worst(KIB) }),
    };
    expect(code({ ...header, events: [question] })).toBe("ok");
    const budgetFiller = { ...textEvent, text: "a".repeat(64 * KIB) };
    expect(code({ ...header, events: Array(8).fill(budgetFiller) })).toBe("ok");
    expect(code(eventWith({ ...envelope, kind: "error", code: worst(256), message: worst(4 * KIB) }))).toBe("ok");
  });
});

describe("conversation capabilities", () => {
  const read = (capability: unknown) => parseConversationCapabilities({ ...capabilities, read: capability });

  it("needs all nine and a reason for each one that is not supported", () => {
    expect(CONVERSATION_CAPABILITY_NAMES).toEqual([
      "read",
      "send",
      "interrupt",
      "approvals",
      "questions",
      "attachments",
      "slashCommands",
      "plans",
      "subagents",
    ]);
    const { read: _read, ...missing } = capabilities;
    expect(parseConversationCapabilities(missing).ok).toBe(false);
    for (const reason of [undefined, "", "  "]) {
      expect(read({ support: "unavailable", reason }).ok).toBe(false);
      expect(read({ support: "unknown", reason }).ok).toBe(false);
    }
    expect(read({ support: "supported", delivery: "native" }).ok).toBe(true);
  });

  it("turns an unknown support or delivery into unknown with a reason", () => {
    for (const capability of [{ support: "maybe" }, { support: "supported", delivery: "psychic" }]) {
      expect(read(capability)).toMatchObject({
        ok: true,
        value: { read: { support: "unknown", reason: "not understood by this version" } },
      });
    }
  });

  it("parses one event on its own", () => {
    expect(parseConversationEvent(textEvent)).toEqual({ ok: true, value: textEvent });
    expect(parseConversationEvent(null).ok).toBe(false);
  });
});

describe("one definition of the contract", () => {
  const repo: string = path.resolve(import.meta.dirname, "../..");
  const contract: string = path.join(repo, "server/src/conversationContract.ts");
  const webTypes: string = path.join(repo, "web/src/types.ts");
  const program: ts.Program = ts.createProgram([contract, webTypes], {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2022,
    strict: true,
    noEmit: true,
    types: [],
  });
  const checker: ts.TypeChecker = program.getTypeChecker();
  const exportsOf = (file: string): Map<string, ts.Symbol> => {
    const module: ts.Symbol = checker.getSymbolAtLocation(program.getSourceFile(file)!)!;
    return new Map(checker.getExportsOfModule(module).map((symbol) => [symbol.name, symbol]));
  };
  const contractNames: string[] = [...exportsOf(contract).keys()];

  it("is what web/src/types.ts exports, through any alias", () => {
    const webExports = exportsOf(webTypes);
    for (const name of contractNames) {
      let symbol: ts.Symbol | undefined = webExports.get(name);
      expect(symbol, name).toBeDefined();
      if (symbol!.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol!);
      expect(symbol!.declarations![0].getSourceFile().fileName, name).toBe(contract);
    }
  });

  it("is declared nowhere else", () => {
    const names: string = contractNames.join("|");
    const copy = new RegExp(`\\b(type|interface|const|function|class|enum|as)\\s+(${names})\\b`);
    for (const root of ["server/src", "web/src"]) {
      for (const file of readdirSync(path.join(repo, root), { recursive: true, encoding: "utf8" })) {
        const full: string = path.join(repo, root, file);
        if (!/\.tsx?$/.test(file) || full === contract || file.endsWith(".test.ts")) continue;
        expect(readFileSync(full, "utf8"), full).not.toMatch(copy);
      }
    }
  });
});

describe("incomplete history", () => {
  it("is an optional flag of snapshots and pages", () => {
    for (const message of [snapshot, messages[2]]) {
      expect(parse({ ...message, incomplete: true })).toEqual({ ok: true, message: { ...message, incomplete: true } });
      expect(code({ ...message, incomplete: "yes" })).toBe("invalid-payload");
    }
  });
});

describe("tool fields", () => {
  const call = { ...envelope, kind: "tool_call", callId: "t", name: "Edit" };
  const result = { ...envelope, kind: "tool_result", callId: "t", status: "success" };
  const change = { path: "a.ts", change: "modify" };

  it("keeps the tool category, the exit code and the file changes", () => {
    const events = [
      { ...call, tool: "edit" },
      { ...result, exitCode: -9, changes: [{ ...change, diff: "@@\n+a", binary: false }] },
    ];
    for (const event of events) expect(parsedEvent(event)).toEqual(event);
  });

  it("reads an unknown category and kind of change as unknown", () => {
    expect(parsedEvent({ ...call, tool: "browse" })).toMatchObject({ tool: "unknown" });
    expect(parsedEvent({ ...result, changes: [{ path: "a.ts", change: "rename" }] })).toMatchObject({
      changes: [{ change: "unknown" }],
    });
  });

  it("rejects a long path, too many changes and a fractional exit code", () => {
    const changes = (size: number) => Array(size).fill(change);
    expect(code(eventWith({ ...result, changes: changes(50) }))).toBe("ok");
    expect(code(eventWith({ ...result, changes: changes(51) }))).toBe("invalid-payload");
    expect(code(eventWith({ ...result, changes: [{ ...change, path: "a".repeat(1024) }] }))).toBe("ok");
    expect(code(eventWith({ ...result, changes: [{ ...change, path: "a".repeat(1025) }] }))).toBe("invalid-payload");
    expect(code(eventWith({ ...result, exitCode: 1.5 }))).toBe("invalid-payload");
  });

  it("round trips the answers to questions, within their limits", () => {
    const answer = { question: "Which color?", answer: "Red" };
    const event = { ...result, answers: [answer] };
    expect(parsedEvent(event)).toEqual(event);
    expect(code(eventWith({ ...result, answers: Array(21).fill(answer) }))).toBe("invalid-payload");
    expect(code(eventWith({ ...result, answers: [{ ...answer, answer: "a".repeat(4097) }] }))).toBe("invalid-payload");
  });
});

describe("plans and subagents", () => {
  const items = [{ id: "s1", text: "Read the routes", state: "completed" }, { text: "Add the check", state: "pending" }];
  const plan = { ...envelope, kind: "plan", itemId: "p1", items };
  const subagent = { ...envelope, kind: "subagent", agentId: "a1", label: "Explore", status: "running" };
  const ok = (value: unknown): boolean => parse(eventWith(value)).ok;

  it("round trips a plan, a subagent and the agent of any event", () => {
    for (const event of [plan, subagent, { ...textEvent, agentId: "a1" }]) expect(parsedEvent(event)).toEqual(event);
  });

  it("needs the plan's item id and the subagent's agent id", () => {
    expect(ok({ ...plan, itemId: undefined })).toBe(false);
    expect(ok({ ...subagent, agentId: undefined })).toBe(false);
  });

  it("reads an unknown state or status as unknown", () => {
    expect(parsedEvent({ ...plan, items: [{ text: "a", state: "blocked" }] })).toMatchObject({ items: [{ state: "unknown" }] });
    expect(parsedEvent({ ...subagent, status: "paused" })).toMatchObject({ status: "unknown" });
  });

  it("limits the plan to 100 items", () => {
    const filled = (length: number) => ({ ...plan, items: Array.from({ length }, () => ({ text: "a", state: "pending" })) });
    expect(ok(filled(100))).toBe(true);
    expect(ok(filled(101))).toBe(false);
  });
});
