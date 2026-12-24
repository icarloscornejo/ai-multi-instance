import { describe, expect, it } from "vitest";
import { claudeHistoryParser } from "./claudeAdapter";
import { createClaudeParser } from "./claudeTranscript";
import { parseConversationEvent, type ConversationEvent } from "./conversationContract";
import type { TranscriptRecord } from "./transcriptReader";

const VERSION = "2.1.346";
const AT = "2026-03-02T12:00:00.000Z";

let serial = 0;
type Fields = Record<string, unknown>;
function record(fields: Fields): TranscriptRecord {
  serial += 1;
  return { type: "record", offset: serial * 100, value: { uuid: `u${serial}`, timestamp: AT, version: VERSION, ...fields } };
}
const uuidOf = (entry: TranscriptRecord): string => String((entry as Extract<TranscriptRecord, { type: "record" }>).value.uuid);

const prompt = (content: unknown, extra: Fields = {}): TranscriptRecord =>
  record({ type: "user", message: { role: "user", content }, promptSource: "typed", ...extra });
const assistant = (content: Fields[], extra: Fields = {}): TranscriptRecord =>
  record({ type: "assistant", message: { role: "assistant", id: "msg_1", content }, ...extra });
const say = (text: string, extra: Fields = {}): TranscriptRecord => assistant([{ type: "text", text }], extra);
const toolUse = (id: string, name: string, input: Fields): TranscriptRecord => assistant([{ type: "tool_use", id, name, input }]);
const toolResult = (id: string, content: unknown, extra: Fields = {}, isError = false): TranscriptRecord =>
  record({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, is_error: isError }] }, ...extra });

const parser = () => createClaudeParser("key", "file", new Set([VERSION]));

function parse(...records: TranscriptRecord[]): ConversationEvent[] {
  const events: ConversationEvent[] = parser().push(records).events;
  for (const event of events) expect(parseConversationEvent(event)).toEqual({ ok: true, value: event });
  return events;
}

const messages = (events: ConversationEvent[]): [string, string][] =>
  events.flatMap((event) => (event.kind === "message" ? [[event.role, event.text] as [string, string]] : []));

describe("prompts and answers", () => {
  it("comes out in order with the record's time, turn and a stable id", () => {
    const first: TranscriptRecord = prompt("Add a route.", { promptId: "p1" });
    const answer: TranscriptRecord = say("Done **now**.");
    const events = parse(first, answer, record({ type: "system", subtype: "turn_duration" }));
    expect(events).toMatchObject([
      { kind: "message", role: "user", text: "Add a route.", phase: "final", timestamp: AT, turnId: "p1", eventId: `${uuidOf(first)}:0`, source: "transcript" },
      { kind: "message", role: "assistant", text: "Done **now**.", turnId: "p1", eventId: `${uuidOf(answer)}:0` },
      { kind: "status", value: "completed", turnId: "p1" },
    ]);
    expect(events[1]).not.toHaveProperty("itemId");
  });

  it("shows pasted text, slash commands, images and prompts queued mid turn as typed", () => {
    expect(
      messages(
        parse(
          prompt('<pasted_content id="a1">\nline one\n</pasted_content id="a1">\nexplain'),
          prompt("<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>the diff</command-args>"),
          prompt("<command-name>clear</command-name>"),
          prompt([{ type: "image", source: {} }]),
          prompt([{ type: "text", text: "<system-reminder>secret rules</system-reminder>\nhello" }]),
          record({ type: "attachment", attachment: { type: "queued_command", prompt: "also this", commandMode: "prompt" } })
        )
      )
    ).toEqual([
      ["user", "line one\n\nexplain"],
      ["user", "/review the diff"],
      ["user", "/clear"],
      ["user", "[Image]"],
      ["user", "hello"],
      ["user", "also this"],
    ]);
  });

  // The shape Claude Code 2.1.347 writes for two images pasted ahead of the text.
  it("keeps the image markers and one line per image block of a message sent with images", () => {
    const image = { type: "image", source: {} };
    expect(messages(parse(prompt([{ type: "text", text: "[Image #2] [Image #3]look" }, image, image])))).toEqual([
      ["user", "[Image #2] [Image #3]look\n[Image]\n[Image]"],
    ]);
  });

  it("never shows system, injected, sidechain, reasoning or unknown records", () => {
    const hidden: TranscriptRecord[] = [
      prompt("meta", { isMeta: true }),
      prompt("summary", { isCompactSummary: true }),
      prompt("only", { isVisibleInTranscriptOnly: true }),
      prompt("child", { isSidechain: true }),
      say("child answer", { isSidechain: true }),
      prompt("<task-notification>done</task-notification>"),
      prompt("notice", { origin: { kind: "task-notification" } }),
      prompt("peer", { origin: { kind: "peer" } }),
      prompt("system", { promptSource: "system" }),
      prompt("<local-command-stdout></local-command-stdout>"),
      prompt("<local-command-caveat>caveat</local-command-caveat>"),
      prompt("<bash-stdout>out</bash-stdout>"),
      prompt("<system-reminder>rules</system-reminder>"),
      assistant([{ type: "thinking", thinking: "private" }, { type: "redacted_thinking", data: "x" }]),
      say("  "),
      say("No response requested.", { message: { model: "<synthetic>", content: [{ type: "text", text: "No response requested." }] } }),
      record({ type: "system", subtype: "stop_hook_summary" }),
      record({ type: "api-request", body: "system prompt" }),
      record({ type: "attachment", attachment: { type: "instructions", content: "private" } }),
      record({ type: "attachment", attachment: { type: "queued_command", prompt: "note", commandMode: "task-notification" } }),
      record({ type: "queue-operation", operation: "enqueue", content: "later" }),
      // Another agent's message, queued like a prompt.
      record({ type: "attachment", attachment: { type: "queued_command", prompt: "from a peer", commandMode: "prompt", isMeta: true } }),
      record({ type: "attachment", attachment: { type: "queued_command", prompt: "from a peer", commandMode: "prompt", origin: { kind: "peer" } } }),
    ];
    expect(parse(...hidden)).toEqual([]);
  });

  it("shows a shell command as the person typed it", () => {
    expect(messages(parse(prompt("<bash-input>ls -la</bash-input>")))).toEqual([["user", "!ls -la"]]);
  });

  it("never rewinds on a record the person did not write", () => {
    const events = parse(
      prompt("one", { parentUuid: "a1" }),
      prompt("notice", { parentUuid: "a1", origin: { kind: "task-notification" } }),
      prompt("peer", { parentUuid: "a1", origin: { kind: "peer" } }),
      prompt("system", { parentUuid: "a1", promptSource: "system" })
    );
    expect(messages(events)).toEqual([["user", "one"]]);
  });

  it("keeps a report out even when its call was never read", () => {
    const events = parse(toolResult("t1", "the report", { toolUseResult: { agentId: "a123" } }));
    expect(events).toMatchObject([{ kind: "tool_result" }]);
    expect(events[0]).not.toHaveProperty("output");
  });

  it("keeps out a report that names its agent only in its text", () => {
    const events = parse(toolResult("t1", [{ type: "text", text: "the report" }, { type: "text", text: "agentId: a123 (internal)" }]));
    expect(events[0]).not.toHaveProperty("output");
  });

  it("turns an interrupt marker into a status, not a message", () => {
    expect(parse(prompt([{ type: "text", text: "[Request interrupted by user for tool use]" }], { promptSource: undefined }))).toMatchObject([
      { kind: "status", value: "interrupted" },
    ]);
  });

  it("reports an API error and marks an unknown block", () => {
    const events = parse(say("Rate limited", { isApiErrorMessage: true }), assistant([{ type: "server_tool_use" }]));
    expect(events).toMatchObject([
      { kind: "error", code: "api-error", message: "Rate limited" },
      { kind: "unsupported", category: "server_tool_use" },
    ]);
  });

  it("keeps a marker for a corrupt or oversized line", () => {
    const events = parser().push([{ type: "corrupt", offset: 7 }, { type: "oversized", offset: 9 }]).events;
    expect(events).toMatchObject([{ category: "corrupt-entry", eventId: "file:7" }, { category: "oversized-entry", truncated: true }]);
  });
});

describe("tools", () => {
  it("pairs a call with its result by the native id and says what it does", () => {
    const events = parse(
      toolUse("t1", "Bash", { command: "npm test", description: "Run tests" }),
      toolUse("t2", "Read", { file_path: "/a.ts" }),
      toolUse("t3", "Grep", { pattern: "todo" }),
      toolUse("t4", "mcp__x__y", { secret: "no" }),
      toolResult("t2", [{ type: "text", text: "file body" }]),
      toolResult("t1", "1 failed", {}, true)
    );
    expect(events).toMatchObject([
      { kind: "tool_call", callId: "t1", name: "Bash", tool: "command", summary: "npm test" },
      { kind: "tool_call", callId: "t2", tool: "read", summary: "/a.ts" },
      { kind: "tool_call", callId: "t3", tool: "search", summary: "todo" },
      { kind: "tool_call", callId: "t4", tool: "unknown" },
      { kind: "tool_result", callId: "t2", status: "success", output: "file body" },
      { kind: "tool_result", callId: "t1", status: "error", output: "1 failed" },
    ]);
    expect(events[3]).not.toHaveProperty("summary");
  });

  it("takes the exit code a failed command records, and only that one", () => {
    const events = parse(
      toolResult("t1", "Exit code 2\nboom", {}, true),
      toolResult("t2", "boom", {}, true),
      toolResult("t3", "Exit code 2\nprinted by a command that succeeded")
    );
    expect(events[0]).toMatchObject({ exitCode: 2, output: "Exit code 2\nboom" });
    expect(events[1]).not.toHaveProperty("exitCode");
    expect(events[2]).not.toHaveProperty("exitCode");
  });

  it("carries the diff the record holds", () => {
    const patch = [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-a", "+b"] }];
    const events = parse(
      toolUse("t1", "Edit", { file_path: "/a.ts" }),
      toolResult("t1", "ok", { toolUseResult: { filePath: "/a.ts", structuredPatch: patch } }),
      toolUse("t2", "Write", { file_path: "/new.ts" }),
      toolResult("t2", "ok", { toolUseResult: { type: "create", filePath: "/new.ts", structuredPatch: [] } })
    );
    expect(events[1]).toMatchObject({ changes: [{ path: "/a.ts", change: "modify", diff: "@@ -1,1 +1,1 @@\n-a\n+b" }] });
    expect(events[3]).toMatchObject({ changes: [{ path: "/new.ts", change: "add" }] });
  });

  it("keeps a subagent's task and report out of the thread", () => {
    const events = parse(
      toolUse("t1", "Agent", { description: "Review it", prompt: "long private task" }),
      toolResult("t1", [{ type: "text", text: "the report" }])
    );
    expect(events).toMatchObject([{ summary: "Review it" }, { kind: "tool_result", status: "success" }]);
    expect(JSON.stringify(events)).not.toMatch(/private task|the report/);
  });
});

describe("contract limits", () => {
  it("cuts every long field and says so", () => {
    const long = "x".repeat(70_000);
    const events = parse(
      prompt(long),
      toolUse("t1", "Bash", { command: long }),
      toolResult("t1", long),
      say(long, { isApiErrorMessage: true })
    );
    expect(events).toHaveLength(4);
    for (const event of events) expect(event.truncated).toBe(true);
    expect((events[3] as { message: string }).message).toHaveLength(4096);
  });

  it("drops the diff when a result would pass half a message, counted in bytes", () => {
    const patch = [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["+" + "é".repeat(70_000)] }];
    // Control characters take six bytes each once serialized.
    const [event] = parse(toolResult("t1", "\u0001".repeat(70_000), { toolUseResult: { filePath: "/a.ts", structuredPatch: patch } }));
    expect(Buffer.byteLength(JSON.stringify(event))).toBeLessThanOrEqual(512 * 1024);
    expect(event).toMatchObject({ truncated: true, changes: [{ path: "/a.ts" }] });
    expect(event).not.toHaveProperty("changes.0.diff");
  });
});

describe("the active thread", () => {
  const base = (): TranscriptRecord[] => [prompt("one", { parentUuid: "root" }), say("first")];

  it("drops a prompt replaced by rewinding, with everything after it", () => {
    const stream = parser();
    stream.push([...base(), prompt("two", { parentUuid: "a1" }), say("second")]);
    const next = stream.push([prompt("two again", { parentUuid: "a1" })]);
    expect(next.rewound).toBe(true);
    expect(messages(next.events)).toEqual([["user", "one"], ["assistant", "first"], ["user", "two again"]]);
  });

  it("does it within one read, and for a resume that restarts from before an unanswered prompt", () => {
    const events = parse(...base(), prompt("lost", { parentUuid: "a1" }), prompt("resumed", { parentUuid: "a1", isMeta: true }), say("after"));
    expect(messages(events)).toEqual([["user", "one"], ["assistant", "first"], ["assistant", "after"]]);
  });

  it("keeps prompts with no parent, tool results and attachments that share one", () => {
    const stream = parser();
    stream.push([prompt("one"), prompt("two", { parentUuid: null }), prompt("three", { parentUuid: "a1" })]);
    const next = stream.push([toolResult("t9", "x", { parentUuid: "a1" }), record({ type: "attachment", parentUuid: "a1", attachment: { type: "hook_success" } })]);
    expect(next.rewound).toBe(false);
    expect(messages(stream.events())).toHaveLength(3);
  });

  it("holds at most 1000 events and keeps the unverified version marker", () => {
    const stream = parser();
    const many: TranscriptRecord[] = Array.from({ length: 1_200 }, (_, index) => say(`n${index}`, { version: "9.9.9" }));
    stream.push(many);
    expect(stream.limited).toBe(true);
    expect(stream.events()).toHaveLength(1_000);
    expect(stream.events()[0]).toMatchObject({ kind: "unsupported", category: "unverified-version", eventId: "unverified-version" });
    expect(stream.events().at(-1)).toMatchObject({ text: "n1199" });
  });

  it("holds at most 2 MiB of events", () => {
    const stream = parser();
    stream.push(Array.from({ length: 60 }, () => say("x".repeat(60_000))));
    expect(Buffer.byteLength(JSON.stringify(stream.events()))).toBeLessThanOrEqual(2 * 1024 * 1024 + 1024);
  });

  it("marks nothing for a verified version", () => {
    const stream = parser();
    stream.push([say("hi"), record({ type: "queue-operation", version: undefined })]);
    expect(stream.limited).toBe(false);
    expect(stream.events()).toHaveLength(1);
  });
});

// What reopening reads: one record, a parser of its own.
const alone = (entry: TranscriptRecord): ConversationEvent[] =>
  claudeHistoryParser((entry as Extract<TranscriptRecord, { type: "record" }>).value, { conversationKey: "key", eventId: "p", timestamp: AT });

describe("an answered question", () => {
  const questions = [{ question: "Which color?" }, { question: "Which sizes?" }, { question: "Why?" }, { question: "Which shapes?" }];
  const answers = { "Which color?": "Red", "Which sizes?": "S, M", "Which shapes?": ["Square", "Round"], "Why?": "Because I say so" };

  it("keeps each question with its answer, also read on its own", () => {
    const call = toolUse("q1", "AskUserQuestion", { questions });
    const answered = toolResult("q1", "User has answered", { toolUseResult: { questions, answers } });
    const expected = [
      { question: "Which color?", answer: "Red" },
      { question: "Which sizes?", answer: "S, M" },
      { question: "Why?", answer: "Because I say so" },
      { question: "Which shapes?", answer: "Square, Round" },
    ];
    expect(parse(call, answered)).toMatchObject([
      { kind: "tool_call", summary: "Which color?\nWhich sizes?\nWhy?\nWhich shapes?" },
      { kind: "tool_result", answers: expected },
    ]);
    expect(alone(answered)).toMatchObject([{ kind: "tool_result", answers: expected }]);
  });

  it("has no answers when the question was dismissed", () => {
    const [result] = alone(toolResult("q1", "dismissed", { toolUseResult: "User rejected tool use" }, true));
    expect(result).toMatchObject({ kind: "tool_result", status: "error" });
    expect(result).not.toHaveProperty("answers");
  });
});

describe("what was said to a permission prompt", () => {
  const decided = (permissionDecision: Fields, extra: Fields = {}): TranscriptRecord =>
    toolResult("t1", "out", { permissionDecision, ...extra });
  const labels = (entry: TranscriptRecord): string[] =>
    alone(entry).flatMap((event) => (event.kind === "approval" ? [event.summary] : []));

  it.each([
    ["Allowed once", { decision: "accept", source: "user_temporary", grantScope: "once" }],
    ["Allowed for this session", { decision: "accept", source: "user_temporary", grantScope: "session" }],
    ["Allowed", { decision: "accept", source: "user_temporary" }],
    ["Always allowed", { decision: "accept", source: "user_permanent" }],
    ["Denied", { decision: "reject", source: "user_reject" }],
  ])("is %s, with the call it was about", (label, decision) => {
    const events = alone(decided(decision));
    expect(events).toMatchObject([
      { kind: "approval", requestId: "t1", summary: label },
      { kind: "tool_result", callId: "t1" },
    ]);
    expect(events[0].eventId).not.toBe(events[1].eventId);
  });

  it.each([
    ["a saved rule", decided({ decision: "accept", source: "user_permanent", reasonType: "rule" })],
    ["the settings", decided({ decision: "accept", source: "config" })],
    ["another hook", decided({ decision: "accept", source: "hook" })],
    ["an interrupted tool", toolResult("t1", "out", { toolDenialKind: "user-rejected" }, true)],
  ])("is nothing when %s decided", (_, entry) => {
    expect(labels(entry)).toEqual([]);
  });

  it("comes from the record of an answer given through a hook", () => {
    const hook = (decision: string, hookEvent = "PermissionRequest"): TranscriptRecord =>
      record({ type: "attachment", attachment: { type: "hook_permission_decision", hookEvent, decision, toolUseID: "t1" } });
    expect(alone(hook("allow"))).toMatchObject([{ kind: "approval", requestId: "t1", summary: "Allowed" }]);
    expect(labels(hook("deny"))).toEqual(["Denied"]);
    expect(alone(hook("allow", "PreToolUse"))).toEqual([]);
  });
});

describe("local commands", () => {
  const local = (content: string, extra: Fields = {}): TranscriptRecord => record({ type: "system", subtype: "local_command", content, ...extra });
  const command = "<command-name>/context</command-name>\n<command-message>context</command-message>\n<command-args>all</command-args>";

  it("keeps the command and its output, also past the meta record that follows", () => {
    const sent: TranscriptRecord = local(command, { parentUuid: "before" });
    const output: TranscriptRecord = local("<local-command-stdout>\u001b[1mContext\u001b[0m used 4%</local-command-stdout>", { parentUuid: uuidOf(sent) });
    const meta: TranscriptRecord = prompt("Caveat", { isMeta: true, parentUuid: uuidOf(output) });
    expect(parse(sent, output, meta)).toMatchObject([
      { kind: "message", role: "user", text: "/context all" },
      { kind: "tool_call", name: "Command output", tool: "command" },
      { kind: "tool_result", status: "success", output: "Context used 4%" },
    ]);
  });

  it("reads the same output from a user record, errors too, and nothing from an empty one", () => {
    expect(parse(prompt("<local-command-stdout>Compacted</local-command-stdout>"))[1]).toMatchObject({ output: "Compacted" });
    expect(parse(local("<local-command-stderr>No</local-command-stderr>"))[1]).toMatchObject({ status: "error", output: "No" });
    expect(parse(local("<local-command-stdout></local-command-stdout>"))).toEqual([]);
  });

  it("says when the CLI did not know the command", () => {
    const unknown = record({ type: "system", subtype: "informational", content: "Unknown command: /nope. Did you mean /help?" });
    expect(parse(unknown)).toMatchObject([{ kind: "error", code: "unknown-command" }]);
  });
});
