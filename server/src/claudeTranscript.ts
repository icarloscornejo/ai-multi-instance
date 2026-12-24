// Claude Code's transcript records as conversation events. The format is internal to the CLI and
// changes between versions (docs/mi-3.0/transcript-inventory.md): what is not understood is left
// out, never guessed. Pure: it opens nothing and logs nothing.
import { MAX_TEXT, MAX_TOOL_RESULT_BYTES, parseConversationEvent } from "./conversationContract";
import type { ConversationEvent, ConversationFileChange } from "./conversationContract";
import { COMMAND_OUTPUT } from "./slashCommands";
import { markerEvent, type TranscriptRecord } from "./transcriptReader";

// ADR-002's ring, and half a message for one tool result.
const MAX_HELD_EVENTS = 1000;
const MAX_HELD_BYTES: number = 2 * 1024 * 1024;
// The contract's own field limits.
const MAX_ID = 256;
const MAX_PATH = 1024;
const MAX_ERROR = 4 * 1024;
const MAX_QUESTIONS = 20;

type Fields = Record<string, unknown>;
type ToolKind = "read" | "search" | "edit" | "command" | "unknown";

const TOOL_KINDS: Record<string, ToolKind> = {
  Read: "read",
  Grep: "search",
  Glob: "search",
  Edit: "edit",
  MultiEdit: "edit",
  Write: "edit",
  NotebookEdit: "edit",
  Bash: "command",
};
// Their input is the subagent's task and their result its report: neither belongs to this thread.
const SUBAGENT_TOOLS: ReadonlySet<string> = new Set(["Agent", "Task"]);

const fields = (value: unknown): Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Fields) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const string = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

// What the person said to a permission prompt. Most calls are decided by a rule, a classifier or
// another hook: those are not answers. `user-rejected` alone is not one either: an interrupted tool has it.
function decisionOf(record: Fields): string | undefined {
  const { decision, source, grantScope, reasonType } = fields(record.permissionDecision);
  if (decision === "reject") return source === "user_reject" ? "Denied" : undefined;
  if (decision !== "accept") return undefined;
  // With a reason type it is a rule saved earlier that answered.
  if (source === "user_permanent") return reasonType === undefined ? "Always allowed" : undefined;
  if (source !== "user_temporary") return undefined;
  return grantScope === "once" ? "Allowed once" : grantScope === "session" ? "Allowed for this session" : "Allowed";
}

export interface ClaudeParser {
  // The events of these records; after a rewind, every event still standing.
  push(records: readonly TranscriptRecord[]): { events: ConversationEvent[]; rewound: boolean };
  events(): ConversationEvent[];
  // A record came from a CLI version the contract kit has no fixture for.
  readonly limited: boolean;
}

interface Held {
  order: number;
  event: ConversationEvent;
  bytes: number;
}

export function createClaudeParser(
  conversationKey: string,
  fileKey: string,
  verifiedVersions: ReadonlySet<string>
): ClaudeParser {
  let held: Held[] = [];
  let heldBytes = 0;
  let order = 0;
  let marker: ConversationEvent | null = null;
  let turnId: string | undefined;
  let lastTimestamp = "1970-01-01T00:00:00Z";
  // Where each prompt began, by its parent. Kept apart from the events, so eviction keeps it.
  const prompts: Map<string, number> = new Map();
  // Calls whose result is a subagent's report.
  const subagentCalls: Set<string> = new Set();
  let rewound = false;
  let added: ConversationEvent[] = [];

  // Only what the contract accepts is handed out, so one odd record never spoils a whole message.
  function emit(event: Fields): void {
    const parsed = parseConversationEvent({ conversationKey, source: "transcript", ...event });
    if (!parsed.ok) return;
    const bytes: number = Buffer.byteLength(JSON.stringify(parsed.value));
    held.push({ order: (order += 1), event: parsed.value, bytes });
    heldBytes += bytes;
    added.push(parsed.value);
    while (held.length > MAX_HELD_EVENTS - (marker === null ? 0 : 1) || heldBytes > MAX_HELD_BYTES) {
      heldBytes -= held.shift()!.bytes;
    }
  }

  function cut(value: string, max: number, flags: { truncated?: true }): string {
    if (value.length <= max) return value;
    flags.truncated = true;
    return value.slice(0, max);
  }

  // A new prompt under the parent of an earlier one is the person rewinding: that one and
  // everything after it left the thread. Chains are never walked: real files have broken ones.
  function rewind(parent: string): void {
    const from: number | undefined = prompts.get(parent);
    if (from === undefined) return;
    held = held.filter((entry) => entry.order <= from);
    heldBytes = held.reduce((total, entry) => total + entry.bytes, 0);
    for (const [key, start] of prompts) if (start >= from) prompts.delete(key);
    turnId = undefined;
    rewound = true;
  }

  function prompt(text: string, record: Fields, base: Fields, id: string): void {
    const started: number = order;
    turnId = string(record.promptId)?.slice(0, MAX_ID) ?? id;
    const flags: { truncated?: true } = {};
    emit({ ...base, turnId, eventId: `${id}:0`, kind: "message", role: "user", phase: "final", text: cut(text, MAX_TEXT, flags), ...flags });
    const parent: string | undefined = string(record.parentUuid);
    if (parent !== undefined) prompts.set(parent, started);
  }

  // What the person typed, out of what the CLI wrapped it in. Empty when they typed none of it.
  function visibleText(content: unknown): string {
    const raw: string =
      typeof content === "string"
        ? content
        : list(content)
            .map((block) => {
              const { type, text } = fields(block);
              if (type === "image") return "[Image]";
              return type === "text" && typeof text === "string" ? text : "";
            })
            .filter((part) => part !== "")
            .join("\n");
    const text: string = raw
      .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
      .replace(/<\/?pasted_content(\s[^>]*)?>/g, "")
      .trim();
    if (/^<(task-notification|local-command-|bash-stdout|bash-stderr)/.test(text)) return "";
    const shell: string | undefined = /^<bash-input>([\s\S]*?)<\/bash-input>$/.exec(text)?.[1].trim();
    if (shell !== undefined) return `!${shell}`;
    const command: string | undefined = /<command-name>([\s\S]*?)<\/command-name>/.exec(text)?.[1].trim();
    if (command === undefined || !/^<command-(name|message)>/.test(text)) return text;
    const args: string = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1].trim() ?? "";
    return `${command.startsWith("/") ? "" : "/"}${command} ${args}`.trim();
  }

  // The file an edit or write touched, with the hunks the CLI recorded. One per result.
  function fileChange(result: unknown, flags: { truncated?: true }): ConversationFileChange | undefined {
    const { filePath, structuredPatch, type } = fields(result);
    const path: string | undefined = string(filePath);
    if (path === undefined || !Array.isArray(structuredPatch)) return undefined;
    const diff: string = structuredPatch
      .map((hunk) => {
        const { oldStart, oldLines, newStart, newLines, lines } = fields(hunk);
        return [`@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`, ...list(lines)].join("\n");
      })
      .join("\n");
    return {
      path: cut(path, MAX_PATH, flags),
      change: type === "create" ? "add" : "modify",
      ...(diff !== "" && { diff: cut(diff, MAX_TEXT, flags) }),
    };
  }

  // What was answered to the questions of one call, as the CLI kept it in the result.
  function answersOf(result: unknown, flags: { truncated?: true }): { question: string; answer: string }[] | undefined {
    const { questions, answers } = fields(result);
    const given: Fields = fields(answers);
    const found = list(questions).flatMap((entry) => {
      const question: string | undefined = string(fields(entry).question);
      // The keys are free text: only the object's own.
      if (question === undefined || !Object.hasOwn(given, question)) return [];
      const value: unknown = given[question];
      const answer: string | undefined = string(Array.isArray(value) ? value.join(", ") : value);
      return answer === undefined ? [] : [{ question: cut(question, MAX_ERROR, flags), answer: cut(answer, MAX_ERROR, flags) }];
    });
    return found.length === 0 ? undefined : found.slice(0, MAX_QUESTIONS);
  }

  function toolResult(block: Fields, record: Fields, base: Fields, eventId: string): void {
    const callId: string | undefined = string(block.tool_use_id);
    if (callId === undefined) return;
    const flags: { truncated?: true } = {};
    const text: string =
      typeof block.content === "string"
        ? block.content
        : list(block.content)
            .map((part) => string(fields(part).text) ?? "")
            .join("");
    // The record says so too, for a call that was not read: in the CLI's own result, or, when it
    // kept none, in the agent id it appends to a report's text blocks.
    const report: boolean =
      subagentCalls.has(callId) ||
      fields(record.toolUseResult).agentId !== undefined ||
      (record.toolUseResult === undefined && Array.isArray(block.content) && /agentId: [a-z0-9-]+/.test(text));
    const output: string = report ? "" : text;
    const change: ConversationFileChange | undefined = report ? undefined : fileChange(record.toolUseResult, flags);
    // Claude Code opens the result of a failed command with its code.
    const exit: RegExpExecArray | null = block.is_error === true ? /^Exit code (\d+)(?:\n|$)/.exec(output) : null;
    const answers = answersOf(record.toolUseResult, flags);
    const summary: string | undefined = answers === undefined ? decisionOf(record) : undefined;
    // An event of its own, so a page that starts at this record has it too.
    if (summary !== undefined) {
      emit({ ...base, eventId: `${eventId}p`, kind: "approval", requestId: callId.slice(0, MAX_ID), summary });
    }
    const event: Fields = {
      ...base,
      eventId,
      kind: "tool_result",
      callId: callId.slice(0, MAX_ID),
      status: block.is_error === true ? "error" : "success",
      ...(exit !== null && { exitCode: Number(exit[1]) }),
      ...(output !== "" && { output: cut(output, MAX_TEXT, flags) }),
      ...(change !== undefined && { changes: [change] }),
      ...(answers !== undefined && { answers }),
    };
    // Counted in bytes, as the message is: escaping can make the two cut fields far bigger.
    if (change?.diff !== undefined && Buffer.byteLength(JSON.stringify(event)) > MAX_TOOL_RESULT_BYTES) {
      delete change.diff;
      flags.truncated = true;
    }
    emit({ ...event, ...flags });
  }

  // What a local command printed, as a row of its own: Claude did not say it. True when the record is
  // such an output, empty or not.
  function commandOutput(content: unknown, base: Fields, id: string): boolean {
    const found: RegExpExecArray | null =
      typeof content === "string" ? /^<local-command-(stdout|stderr)>([\s\S]*?)<\/local-command-\1>/.exec(content) : null;
    if (found === null) return false;
    // Without the terminal's colours.
    const output: string = found[2].replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").trim();
    if (output === "") return true;
    const flags: { truncated?: true } = {};
    const callId: string = `${id}:command`;
    emit({ ...base, eventId: `${id}:0`, kind: "tool_call", callId, name: COMMAND_OUTPUT, tool: "command" });
    emit({
      ...base,
      eventId: `${id}:1`,
      kind: "tool_result",
      callId,
      status: found[1] === "stderr" ? "error" : "success",
      output: cut(output, MAX_TEXT, flags),
      ...flags,
    });
    return true;
  }

  // A local command leaves system records: the command as the person's, then what it printed.
  function systemRecord(record: Fields, base: Fields, id: string): void {
    const content: string | undefined = string(record.content);
    if (content === undefined) return;
    if (record.subtype === "informational" && content.startsWith("Unknown command:")) {
      const flags: { truncated?: true } = {};
      emit({ ...base, eventId: `${id}:0`, kind: "error", code: "unknown-command", message: cut(content, MAX_ERROR, flags), ...flags });
    } else if (record.subtype === "local_command" && !commandOutput(content, base, id) && content.startsWith("<command-name>")) {
      userRecord({ ...record, message: { content } }, base, id);
    }
  }

  function userRecord(record: Fields, base: Fields, id: string): void {
    const content: unknown = fields(record.message).content;
    const results: unknown[] = list(content).filter((block) => fields(block).type === "tool_result");
    if (results.length > 0) {
      results.forEach((block, index) => toolResult(fields(block), record, base, `${id}:${index}`));
      return;
    }
    const origin: unknown = fields(record.origin).kind;
    if (origin === "task-notification" || origin === "peer" || record.promptSource === "system") return;
    const parent: string | undefined = string(record.parentUuid);
    // A meta record rewinds too: a resume restarts from before an unanswered prompt with one.
    if (parent !== undefined && record.isCompactSummary !== true) rewind(parent);
    if (record.isMeta === true || record.isCompactSummary === true || record.isVisibleInTranscriptOnly === true) return;
    if (commandOutput(content, base, id)) return;
    const text: string = visibleText(content);
    if (text.startsWith("[Request interrupted by user")) {
      emit({ ...base, eventId: `${id}:0`, kind: "status", value: "interrupted" });
      return;
    }
    if (text !== "") prompt(text, record, base, id);
  }

  function assistantRecord(record: Fields, base: Fields, id: string): void {
    const message: Fields = fields(record.message);
    list(message.content).forEach((value, index) => {
      const block: Fields = fields(value);
      const eventId = `${id}:${index}`;
      const flags: { truncated?: true } = {};
      if (block.type === "thinking" || block.type === "redacted_thinking") return;
      if (block.type === "text") {
        const text: string | undefined = string(block.text);
        if (text === undefined || text.trim() === "") return;
        if (record.isApiErrorMessage === true) {
          emit({ ...base, eventId, kind: "error", code: "api-error", message: cut(text, MAX_ERROR, flags), ...flags });
        } else if (message.model !== "<synthetic>") {
          emit({ ...base, eventId, kind: "message", role: "assistant", phase: "final", text: cut(text, MAX_TEXT, flags), ...flags });
        }
        return;
      }
      if (block.type !== "tool_use") {
        emit({ ...base, eventId, kind: "unsupported", category: String(block.type).slice(0, MAX_ID) });
        return;
      }
      const callId: string | undefined = string(block.id)?.slice(0, MAX_ID);
      const name: string | undefined = string(block.name)?.slice(0, MAX_ID);
      if (callId === undefined || name === undefined) return;
      const input: Fields = fields(block.input);
      const subagent: boolean = SUBAGENT_TOOLS.has(name);
      if (subagent) subagentCalls.add(callId);
      // A question's summary is what it asked, so a dismissed one still says it.
      const asked: string = list(input.questions)
        .map((entry) => string(fields(entry).question) ?? "")
        .filter((question) => question !== "")
        .join("\n");
      const summary: string | undefined = subagent
        ? string(input.description)
        : name === "AskUserQuestion"
          ? string(asked)
          : (string(input.command) ?? string(input.file_path) ?? string(input.notebook_path) ?? string(input.pattern) ?? string(input.description));
      emit({
        ...base,
        eventId,
        kind: "tool_call",
        callId,
        name,
        tool: TOOL_KINDS[name] ?? "unknown",
        ...(summary !== undefined && { summary: cut(summary, MAX_TEXT, flags) }),
        ...flags,
      });
    });
  }

  function take(record: Fields): void {
    // A subagent's records are another thread.
    if (record.isSidechain === true) return;
    const { type, uuid, timestamp, version } = record;
    const id: string | undefined = string(uuid)?.slice(0, MAX_ID - 8);
    if (id === undefined || typeof timestamp !== "string") return;
    lastTimestamp = timestamp;
    if (marker === null && typeof version === "string" && !verifiedVersions.has(version)) {
      const parsed = parseConversationEvent({
        conversationKey,
        source: "transcript",
        eventId: "unverified-version",
        timestamp,
        kind: "unsupported",
        category: "unverified-version",
      });
      if (parsed.ok) {
        marker = parsed.value;
        added.push(marker);
      }
    }
    const base: Fields = { timestamp, ...(turnId !== undefined && { turnId }) };
    if (type === "user") userRecord(record, base, id);
    else if (type === "assistant") assistantRecord(record, base, id);
    else if (type === "system" && record.subtype === "turn_duration") {
      emit({ ...base, eventId: `${id}:0`, kind: "status", value: "completed" });
    } else if (type === "system") {
      systemRecord(record, base, id);
    } else if (type === "attachment") {
      const attachment: Fields = fields(record.attachment);
      // A permission answered through a hook: the result does not say what was decided.
      if (attachment.type === "hook_permission_decision") {
        const { hookEvent, decision, toolUseID } = attachment;
        const requestId: string | undefined = string(toolUseID)?.slice(0, MAX_ID);
        if (hookEvent !== "PermissionRequest" || requestId === undefined || (decision !== "allow" && decision !== "deny")) return;
        emit({ ...base, eventId: `${id}:0`, kind: "approval", requestId, summary: decision === "allow" ? "Allowed" : "Denied" });
        return;
      }
      // A prompt sent while a turn runs and absorbed by it has no user record.
      if (attachment.type !== "queued_command" || attachment.commandMode !== "prompt") return;
      // Another agent's message is queued the same way; the person did not type it.
      if (attachment.isMeta === true || fields(attachment.origin).kind === "peer") return;
      const text: string = visibleText(attachment.prompt);
      const flags: { truncated?: true } = {};
      if (text !== "") {
        emit({ ...base, eventId: `${id}:0`, kind: "message", role: "user", phase: "final", text: cut(text, MAX_TEXT, flags), ...flags });
      }
    }
  }

  const events = (): ConversationEvent[] => [...(marker === null ? [] : [marker]), ...held.map((entry) => entry.event)];

  return {
    push(records) {
      added = [];
      rewound = false;
      for (const record of records) {
        if (record.type === "record") take(record.value);
        else emit(markerEvent(record, conversationKey, fileKey, lastTimestamp));
      }
      return { events: rewound ? events() : added, rewound };
    },
    events,
    get limited() {
      return marker !== null;
    },
  };
}
