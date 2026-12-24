// The one definition of what MI's server and web say to each other about a conversation
// (docs/mi-3.0/adr-002-transport-and-resources.md). Each type is inferred from its validator, so the
// two cannot differ. Pure on purpose: web imports this file, so no node or ws imports.

export const CONVERSATION_SCHEMA_VERSION = 1;
export const CONVERSATION_MAX_MESSAGE_BYTES: number = 1024 * 1024;
export const CONVERSATION_MAX_EVENTS = 200;
const MAX_STRING = 256;
const MAX_LABEL = 1024;
const MAX_ERROR_MESSAGE = 4 * 1024;
export const MAX_TEXT = 64 * 1024;
// Past this, serialized, a parser leaves the diff out of a tool result.
export const MAX_TOOL_RESULT_BYTES: number = 512 * 1024;
const MAX_OPTIONS = 20;
const MAX_CATEGORY = 64;
const MAX_CHANGES = 50;
const MAX_PLAN_ITEMS = 100;
const UNREADABLE_CAPABILITY = "not understood by this version";

class Invalid {
  constructor(readonly path: string) {}
}

// Unknown keys are never copied: a raw provider record cannot ride along to the client.
type Check<T> = ((value: unknown, path: string) => T) & { optional?: true };
type Infer<C> = C extends Check<infer T> ? T : never;
type Shape = Record<string, Check<unknown>>;
type OptionalKeys<S extends Shape> = { [K in keyof S]: S[K] extends { optional: true } ? K : never }[keyof S];
type Flat<T> = { [K in keyof T]: T[K] };
type InferShape<S extends Shape> = Flat<
  { [K in Exclude<keyof S, OptionalKeys<S>>]: Infer<S[K]> } & { [K in OptionalKeys<S>]?: Infer<S[K]> }
>;

function fail(path: string): never {
  throw new Invalid(path);
}

function plainObject(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail(path);
  return value as Record<string, unknown>;
}

const join = (path: string, key: string | number): string => (path === "" ? String(key) : `${path}.${key}`);

function object<S extends Shape>(shape: S): Check<InferShape<S>> {
  return (value, path) => {
    const source = plainObject(value, path);
    const result: Record<string, unknown> = {};
    for (const [key, check] of Object.entries(shape)) {
      if (source[key] === undefined && check.optional) continue;
      result[key] = check(source[key], join(path, key));
    }
    return result as InferShape<S>;
  };
}

function optional<T>(check: Check<T>): Check<T> & { optional: true } {
  return Object.assign((value: unknown, path: string) => check(value, path), { optional: true as const });
}

function nullable<T>(check: Check<T>): Check<T | null> {
  return (value, path) => (value === null ? null : check(value, path));
}

// Not blank and at most `max` characters.
function id(max: number = MAX_STRING): Check<string> {
  return (value, path) =>
    typeof value === "string" && value.trim() !== "" && value.length <= max ? value : fail(path);
}

function text(max: number = MAX_TEXT): Check<string> {
  return (value, path) => (typeof value === "string" && value.length <= max ? value : fail(path));
}

const boolean: Check<boolean> = (value, path) => (typeof value === "boolean" ? value : fail(path));

function integer(minimum: number): Check<number> {
  return (value, path) => (Number.isSafeInteger(value) && (value as number) >= minimum ? (value as number) : fail(path));
}

function literal<const T extends number | string>(expected: T): Check<T> {
  return (value, path) => (value === expected ? expected : fail(path));
}

// With a fallback, a string outside the list becomes it. Without one it is invalid.
function oneOf<const T extends string>(values: readonly T[], fallback?: NoInfer<T>): Check<T> {
  return (value, path) => {
    if (typeof value !== "string") return fail(path);
    if ((values as readonly string[]).includes(value)) return value as T;
    return fallback ?? fail(path);
  };
}

function list<T>(item: Check<T>, max: number): Check<T[]> {
  return (value, path) => {
    if (!Array.isArray(value) || value.length > max) return fail(path);
    return value.map((entry, index) => item(entry, join(path, index)));
  };
}

// ISO 8601 with a zone. Date.parse alone accepts things like "1".
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

const timestamp: Check<string> = (value, path) => {
  const checked: string = id()(value, path);
  return ISO_TIMESTAMP.test(checked) && !Number.isNaN(Date.parse(checked)) ? checked : fail(path);
};

const provider = oneOf(["claude", "codex", "cursor", "gemini", "custom"]);

const identity = object({
  conversationKey: id(),
  instanceId: id(),
  provider,
  sessionId: nullable(id()),
  // Opaque: which pane and process run the conversation. A send checks it has not changed.
  generation: id(),
  // Opaque and random per watcher: `seq` numbers mean nothing across two epochs.
  epoch: id(),
});
export type ConversationIdentity = Infer<typeof identity>;

export const CONVERSATION_CAPABILITY_NAMES = [
  "read",
  "send",
  "interrupt",
  "approvals",
  "questions",
  "attachments",
  "slashCommands",
  "plans",
  "subagents",
] as const;
export type ConversationCapabilityName = (typeof CONVERSATION_CAPABILITY_NAMES)[number];

export type ConversationCapability =
  | { support: "supported"; delivery?: "native" | "guarded-terminal" }
  | { support: "unavailable" | "unknown"; reason: string };

// Anything not understood reads as `unknown`, which enables nothing.
const capability: Check<ConversationCapability> = (value, path) => {
  const source = plainObject(value, path);
  const support: string = id()(source.support, join(path, "support"));
  if (support === "unavailable" || support === "unknown") {
    return { support, reason: id(MAX_LABEL)(source.reason, join(path, "reason")) };
  }
  const delivery = source.delivery;
  if (support === "supported") {
    if (delivery === undefined) return { support };
    if (delivery === "native" || delivery === "guarded-terminal") return { support, delivery };
    if (typeof delivery !== "string") return fail(join(path, "delivery"));
  }
  return { support: "unknown", reason: UNREADABLE_CAPABILITY };
};

const capabilities = object(
  Object.fromEntries(CONVERSATION_CAPABILITY_NAMES.map((name) => [name, capability])) as Record<
    ConversationCapabilityName,
    Check<ConversationCapability>
  >
);
export type ConversationCapabilities = Infer<typeof capabilities>;

const envelope = {
  conversationKey: id(),
  // Stable for the same source record, so a replay is recognised.
  eventId: id(),
  timestamp,
  source: oneOf(["transcript", "hook", "runtime", "native"]),
  turnId: optional(id()),
  itemId: optional(id()),
  parentItemId: optional(id()),
  // The producer cut a long field of this event.
  truncated: optional(boolean),
  // The provider's own id of the subagent the event belongs to; absent in the main thread. A producer
  // puts a subagent's task, messages, tools and report only here: its completion notice is never a main
  // thread user message, and the call that started it carries at most a short summary, no task or report.
  agentId: optional(id()),
};

// One step of a plan or todo list. Without an id its position is its identity: ids are never made up.
const planItem = object({
  id: optional(id()),
  text: text(MAX_LABEL),
  state: oneOf(["pending", "in_progress", "completed", "unknown"], "unknown"),
});

const status = oneOf(["idle", "running", "waiting", "completed", "interrupted", "error", "unknown"], "unknown");
export type ConversationStatus = Infer<typeof status>;

const options = optional(list(object({ id: id(), label: text(MAX_LABEL) }), MAX_OPTIONS));

// What a tool call does, told by the producer so readers never look at a provider's tool names.
const tool = oneOf(["read", "search", "edit", "command", "unknown"], "unknown");

// What happened to a file, with the diff only when the source recorded one.
const fileChange = object({
  path: id(MAX_LABEL),
  change: oneOf(["add", "modify", "delete", "unknown"], "unknown"),
  diff: optional(text()),
  binary: optional(boolean),
});
export type ConversationFileChange = Infer<typeof fileChange>;

// What the person answered to each question of a call that asked some.
const questionAnswer = object({ question: text(MAX_ERROR_MESSAGE), answer: text(MAX_ERROR_MESSAGE) });

const eventKinds = {
  // A final message replaces the partial ones of the same agentId and itemId.
  message: object({
    ...envelope,
    kind: literal("message"),
    role: oneOf(["user", "assistant"]),
    text: text(),
    phase: oneOf(["partial", "final"]),
  }),
  tool_call: object({ ...envelope, kind: literal("tool_call"), callId: id(), name: id(), tool: optional(tool), summary: optional(text()) }),
  tool_result: object({
    ...envelope,
    kind: literal("tool_result"),
    callId: id(),
    status: oneOf(["success", "error", "unknown"], "unknown"),
    output: optional(text()),
    exitCode: optional(integer(Number.MIN_SAFE_INTEGER)),
    changes: optional(list(fileChange, MAX_CHANGES)),
    answers: optional(list(questionAnswer, MAX_OPTIONS)),
  }),
  status: object({ ...envelope, kind: literal("status"), value: status }),
  // Always the whole list in order, so no older page is needed to read it. `itemId` names the plan.
  plan: object({ ...envelope, kind: literal("plan"), itemId: id(), items: list(planItem, MAX_PLAN_ITEMS) }),
  subagent: object({
    ...envelope,
    kind: literal("subagent"),
    agentId: id(),
    label: optional(text(MAX_LABEL)),
    status: oneOf(["running", "completed", "error", "interrupted", "unknown"], "unknown"),
  }),
  // A record only informs: it can be answered only while the server says the request is open.
  approval: object({ ...envelope, kind: literal("approval"), requestId: id(), summary: text(), options }),
  question: object({ ...envelope, kind: literal("question"), requestId: id(), prompt: text(), options }),
  error: object({ ...envelope, kind: literal("error"), code: id(), message: text(MAX_ERROR_MESSAGE) }),
  unsupported: object({ ...envelope, kind: literal("unsupported"), category: text(MAX_STRING) }),
};
export type ConversationEvent = Infer<(typeof eventKinds)[keyof typeof eventKinds]>;

// A kind added later keeps its place in the conversation and loses its payload.
const event: Check<ConversationEvent> = (value, path) => {
  const source = plainObject(value, path);
  const kind = source.kind;
  if (typeof kind !== "string") return fail(join(path, "kind"));
  if (Object.hasOwn(eventKinds, kind)) return eventKinds[kind as keyof typeof eventKinds](source, path);
  return eventKinds.unsupported({ ...source, kind: "unsupported", category: kind.slice(0, MAX_CATEGORY) }, path);
};

// A request a hook is waiting on right now, and what may be answered to it. Only the server lists
// these, so they need no validator.
export interface RequestQuestion {
  question: string;
  header: string;
  multiSelect: boolean;
  options: { label: string; description?: string }[];
}

export interface PendingRequest {
  requestId: string;
  conversationKey: string;
  toolName: string;
  kind: "permission" | "question";
  detail: string;
  // False when `detail` was cut: what cannot be read in full cannot be allowed from the page.
  allowable: boolean;
  always: { index: number; effect: string }[];
  questions?: RequestQuestion[];
  // The folder the agent asks from.
  cwd: string;
  expiresAt: string;
}

export type RequestChoice =
  | { type: "allow" }
  | { type: "deny" }
  | { type: "always"; index: number; confirmed: true }
  | { type: "answers"; answers: { selected: string[]; other?: string }[] };

// `seq` numbers every published change of one epoch. 0 is before the first one.
const cursor = object({ conversationKey: id(), epoch: id(), seq: integer(0) });
export type ConversationCursor = Infer<typeof cursor>;

const conversationError = object({ code: id(), message: text(MAX_ERROR_MESSAGE), retryable: boolean });
export type ConversationError = Infer<typeof conversationError>;

const receipt = {
  actionId: id(),
  // `dispatched` is only a transport effect. `confirmed` means the text is in the conversation; for a
  // stop, that the agent's screen says the turn was interrupted. `queued` is held by MI, nothing typed,
  // and its `error` says what it waits for. `withdrawn` was taken back and never typed.
  state: oneOf(["queued", "withdrawn", "pending", "dispatched", "confirmed", "failed", "uncertain"], "uncertain"),
  error: optional(conversationError),
  eventId: optional(id()),
  // With `terminal-draft`: which draft is in the terminal input, never its text.
  draft: optional(object({ revision: id() })),
};
const receiptShape = object(receipt);
export type ConversationReceipt = Infer<typeof receiptShape>;

const events = list(event, CONVERSATION_MAX_EVENTS);
// Opaque to the client: only the server reads where older history starts.
const historyCursor = nullable(id());
const header = { schemaVersion: literal(CONVERSATION_SCHEMA_VERSION) };

const messageTypes = {
  // Sent on a connect that cannot be replayed, and whenever capabilities or the identity change.
  snapshot: object({
    ...header,
    type: literal("snapshot"),
    identity,
    capabilities,
    status,
    events,
    before: historyCursor,
    // History older than `before` cannot be read.
    incomplete: optional(boolean),
    after: cursor,
  }),
  event: object({ ...header, type: literal("event"), epoch: id(), seq: integer(1), event }),
  page: object({
    ...header,
    type: literal("page"),
    conversationKey: id(),
    epoch: id(),
    events,
    before: historyCursor,
    incomplete: optional(boolean),
  }),
  receipt: object({ ...header, type: literal("receipt"), ...receipt }),
  error: object({ ...header, type: literal("error"), error: conversationError }),
};
export type ConversationMessage = Infer<(typeof messageTypes)[keyof typeof messageTypes]>;

export type ConversationParse<T> = { ok: true; value: T } | { ok: false; error: ConversationError };

// The messages name a path of this file's own keys, never a value: errors end up in logs.
function failure(code: string, message: string): { ok: false; error: ConversationError } {
  return { ok: false, error: { code, message, retryable: false } };
}

function run<T>(check: Check<T>, value: unknown): ConversationParse<T> {
  try {
    return { ok: true, value: check(value, "") };
  } catch (error) {
    const path: string = error instanceof Invalid ? error.path : "";
    return failure("invalid-payload", path === "" ? "invalid value" : `invalid field at ${path}`);
  }
}

export const parseConversationIdentity = (value: unknown) => run(identity, value);
export const parseConversationCapabilities = (value: unknown) => run(capabilities, value);
export const parseConversationEvent = (value: unknown) => run(event, value);
export const parseConversationCursor = (value: unknown) => run(cursor, value);
export const parseConversationReceipt = (value: unknown) => run(receiptShape, value);
export const parseConversationError = (value: unknown) => run(conversationError, value);

export type ConversationMessageParse =
  | { ok: true; message: ConversationMessage }
  | { ok: false; error: ConversationError };

export function parseConversationMessage(raw: string): ConversationMessageParse {
  // UTF-8 never takes fewer bytes than the string has characters, so the first test is a shortcut.
  if (
    raw.length > CONVERSATION_MAX_MESSAGE_BYTES ||
    new TextEncoder().encode(raw).length > CONVERSATION_MAX_MESSAGE_BYTES
  ) {
    return failure("message-too-large", "message over the byte limit");
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return failure("invalid-json", "not JSON");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return failure("invalid-payload", "not an object");
  }
  const { schemaVersion, type } = value as Record<string, unknown>;
  if (schemaVersion !== CONVERSATION_SCHEMA_VERSION) {
    return failure("schema-incompatible", "unsupported schema version");
  }
  if (typeof type !== "string") return failure("invalid-payload", "invalid field at type");
  if (!Object.hasOwn(messageTypes, type)) return failure("unsupported-message", "unknown message type");
  const parsed = run<ConversationMessage>(messageTypes[type as keyof typeof messageTypes], value);
  return parsed.ok ? { ok: true, message: parsed.value } : parsed;
}
