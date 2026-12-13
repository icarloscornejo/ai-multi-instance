// One record of a Codex rollout as conversation events (conversationHistory.ts's HistoryParser), so it
// keeps no state: pages are read newest first. Messages come from event_msg only: response_item
// repeats them and carries the system prompts and the injected context. Types this does not know are
// ignored (docs/mi-3.0/transcript-inventory.md), and no record becomes an approval.
import type { ConversationEvent } from "./conversationContract";
import { parseConversationEvent } from "./conversationContract";
import type { HistoryParser } from "./conversationHistory";

// The contract's own limits for a text field and an error message.
const MAX_TEXT = 64 * 1024;
const MAX_ERROR_MESSAGE = 4 * 1024;

const TOOLS: Record<string, "command" | "edit"> = {
  exec: "command",
  exec_command: "command",
  shell: "command",
  shell_command: "command",
  apply_patch: "edit",
};

type Fields = Record<string, unknown>;

const fields = (value: unknown): Fields => (typeof value === "object" && value !== null ? (value as Fields) : {});
const string = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
const list = (value: unknown): Fields[] => (Array.isArray(value) ? value.map(fields) : []);

const cut = (name: string, value: string, max: number = MAX_TEXT): Fields =>
  value.length > max ? { [name]: value.slice(0, max), truncated: true } : { [name]: value };

const isImage = (part: Fields): boolean => String(part.type).endsWith("image");

const joinParts = (content: unknown): string =>
  list(content)
    .map((part) => (isImage(part) ? "[image]" : (string(part.text) ?? "")))
    .filter((text) => text !== "")
    .join("\n");

function summaryOf(payload: Fields): string | undefined {
  const raw: string | undefined = string(payload.input) ?? string(payload.arguments);
  if (raw === undefined) return undefined;
  try {
    const parsed: Fields = fields(JSON.parse(raw));
    const command: unknown = parsed.cmd ?? parsed.command;
    return Array.isArray(command) ? command.join(" ") : (string(command) ?? raw);
  } catch {
    return raw;
  }
}

// Success or error only from the header the CLI itself writes around an output.
function readOutput(output: unknown): { text: string; status: "success" | "error" | "unknown"; exitCode?: number } {
  let text: string = typeof output === "string" ? output : joinParts(output);
  let exitCode: number | undefined;
  // The second form is the one of exec_command.
  const header: RegExpExecArray | null =
    /^Exit code: (-?\d+)/.exec(text) ?? /^(?:Chunk ID: \w+\n)?Wall time: [\d.]+ seconds\nProcess exited with code (-?\d+)/.exec(text);
  if (header !== null) exitCode = Number(header[1]);
  else if (text.startsWith("{")) {
    try {
      const parsed: Fields = fields(JSON.parse(text));
      const code: unknown = fields(parsed.metadata).exit_code;
      if (typeof code === "number") {
        exitCode = code;
        text = string(parsed.output) ?? "";
      }
    } catch {
      // Plain output that starts with a brace.
    }
  }
  if (exitCode !== undefined) return { text, exitCode, status: exitCode === 0 ? "success" : "error" };
  if (text.startsWith("Script completed")) return { text, status: "success" };
  return { text, status: text.startsWith("Script failed") ? "error" : "unknown" };
}

export const parseCodexRecord: HistoryParser = (record, { conversationKey, eventId, timestamp }) => {
  const events: ConversationEvent[] = [];
  const payload: Fields = fields(record.payload);
  const kind: unknown = payload.type;
  const ownTurn: string | undefined = string(payload.turn_id);

  // `suffix` tells apart the events of one record.
  const emit = (event: Fields, suffix: string = ""): void => {
    const envelope: Fields = {
      conversationKey,
      eventId: `${eventId}${suffix}`,
      timestamp,
      source: "transcript",
      ...(ownTurn !== undefined && { turnId: ownTurn }),
    };
    let parsed = parseConversationEvent({ ...envelope, ...event });
    if (!parsed.ok) parsed = parseConversationEvent({ ...envelope, kind: "unsupported", category: "invalid-record" });
    if (parsed.ok) events.push(parsed.value);
  };
  const message = (role: "user" | "assistant", text: string, extra: Fields = {}): void => {
    if (text !== "") emit({ kind: "message", role, phase: "final", ...cut("text", text), ...extra });
  };

  if (record.type === "event_msg") {
    if (kind === "task_started") {
      emit({ kind: "status", value: "running" });
    } else if (kind === "task_complete" && payload.error) {
      const error: Fields = fields(payload.error);
      const reason: string = string(error.message) ?? "the turn failed";
      emit({ kind: "error", code: string(error.codex_error_info) ?? "turn-failed", ...cut("message", reason, MAX_ERROR_MESSAGE) });
      emit({ kind: "status", value: "error" }, ":status");
    } else if (kind === "task_complete" || kind === "turn_aborted") {
      emit({ kind: "status", value: kind === "turn_aborted" ? "interrupted" : "completed" });
    } else if (kind === "user_message" || kind === "agent_message") {
      // Older versions mark injected context with its own kind.
      if (kind === "user_message" && payload.kind !== undefined && payload.kind !== "plain") return events;
      const images: number = list(payload.images).length + list(payload.local_images).length;
      const parts: string[] = [string(payload.message) ?? "", ...Array<string>(images).fill("[image]")];
      message(kind === "user_message" ? "user" : "assistant", parts.filter((part) => part !== "").join("\n"));
    } else if (kind === "item_completed") {
      const item: Fields = fields(payload.item);
      if (item.type === "UserMessage" || item.type === "AgentMessage") {
        message(item.type === "UserMessage" ? "user" : "assistant", joinParts(item.content), {
          ...(string(item.id) !== undefined && { itemId: item.id }),
        });
      } else if (item.type === "CommandExecution" && (item.status === "failed" || Number(item.exit_code) > 0)) {
        // A script that ran a failed command still says it completed, and this record names no call:
        // the failed command gets its own row.
        const command: string = (Array.isArray(item.command) ? string(item.command.at(-1)) : undefined) ?? "";
        emit({ kind: "tool_call", callId: item.id, name: "command", tool: "command", ...cut("summary", command) });
        emit(
          {
            kind: "tool_result",
            callId: item.id,
            status: "error",
            ...cut("output", string(item.aggregated_output) ?? ""),
            ...(Number.isSafeInteger(item.exit_code) && { exitCode: item.exit_code }),
          },
          ":result"
        );
      }
    }
  } else if (record.type === "response_item") {
    const callId: string | undefined = string(payload.call_id);
    if (kind === "function_call" || kind === "custom_tool_call") {
      const summary: string | undefined = summaryOf(payload);
      emit({
        kind: "tool_call",
        callId,
        name: payload.name,
        tool: TOOLS[String(payload.name)] ?? "unknown",
        ...(summary !== undefined && cut("summary", summary)),
      });
    } else if (kind === "function_call_output" || kind === "custom_tool_call_output") {
      const { text, status, exitCode } = readOutput(payload.output);
      emit({ kind: "tool_result", callId, status, ...cut("output", text), ...(exitCode !== undefined && { exitCode }) });
    }
  }
  return events;
};
