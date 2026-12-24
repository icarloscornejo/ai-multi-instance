// The conversation of one instance as read over REST: a snapshot of the last page, or an older page
// behind an opaque cursor (docs/mi-3.0/adr-002-transport-and-resources.md, "History API"). It only
// reads: nothing here launches, types into a pane or writes state.
import { createHash, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isAgentReady } from "./agentReadiness";
import { parseCodexRecord } from "./codexConversation";
import { probePaneAgent, readAgentStateFile, resolveAgentStates, type AgentState, type AgentStateDeps, type AgentStateEntry } from "./agentState";
import { readScreen } from "./agentScreen";
import { claudeHistoryParser } from "./claudeAdapter";
import { readCodexSnapshot } from "./codexState";
import {
  CONVERSATION_CAPABILITY_NAMES,
  CONVERSATION_MAX_EVENTS,
  CONVERSATION_SCHEMA_VERSION,
  parseConversationEvent,
  parseConversationIdentity,
} from "./conversationContract";
import type {
  ConversationCapabilities,
  ConversationCapability,
  ConversationCapabilityName,
  ConversationEvent,
  ConversationIdentity,
  ConversationMessage,
  ConversationStatus,
} from "./conversationContract";
import { conversationCounters, type ConversationCounters } from "./conversationCounters";
import { CONVERSATION_DISABLED, canAnswer, canRead, canWrite,conversationFlags, type ConversationFlags } from "./conversationFlags";
import { loadState } from "./store";
import { resolveConversationIdentity, type IdentityResolution, type LiveIdentity } from "./conversationIdentity";
import type { DetectableProvider } from "./paneAgent";
import {
  fileKeyOf,
  markerEvent,
  readHistory,
  type HistoryLimits,
  type HistoryPosition,
  type HistoryRead,
  type TranscriptRecord,
} from "./transcriptReader";
import type { InstanceRecord } from "./types";

const PAGE_MAX_BYTES: number = 512 * 1024;
const MAX_CURSOR = 256;
const MAX_EPOCH = 64;
const MAX_READS = 4;

// One record of a provider's transcript into contract events. `eventId` is stable for the record:
// a parser giving several events appends to it, or uses the provider's own ids. `timestamp` is for
// records that carry none of their own.
export type HistoryParser = (
  record: Record<string, unknown>,
  context: { conversationKey: string; eventId: string; timestamp: string }
) => ConversationEvent[];

// Each provider adapter adds its own. Without one, its sessions read as unsupported.
export const HISTORY_PARSERS: Partial<Record<DetectableProvider, HistoryParser>> = { claude: claudeHistoryParser, codex: parseCodexRecord };

const digest = (value: string, length: number): string => createHash("sha256").update(value).digest("hex").slice(0, length);

const BOOT: string = randomBytes(16).toString("hex");

export interface Cursor {
  conversationKey: string;
  epoch: string;
  position: HistoryPosition;
}

export function encodeCursor({ conversationKey, epoch, position }: Cursor): string {
  if (epoch.length > MAX_EPOCH) throw new Error("epoch too long for a cursor");
  const packed = { k: conversationKey, e: epoch, o: position.offset, s: position.skipping ? 1 : 0, c: position.check };
  return Buffer.from(JSON.stringify(packed)).toString("base64url");
}

export function decodeCursor(raw: string): Cursor | null {
  if (raw.length > MAX_CURSOR) return null;
  try {
    const { k, e, o, s, c } = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Record<string, unknown>;
    if (typeof k !== "string" || typeof e !== "string" || e === "" || e.length > MAX_EPOCH) return null;
    if (typeof o !== "number" || !Number.isSafeInteger(o) || o <= 0 || (s !== 0 && s !== 1) || typeof c !== "string") return null;
    return { conversationKey: k, epoch: e, position: { offset: o, skipping: s === 1, check: c } };
  } catch {
    return null;
  }
}

// The record's own time, or `fallback` for one that carries none.
export function timestampOf(record: TranscriptRecord, fallback: string): string {
  const stamp: unknown = record.type === "record" ? record.value.timestamp : undefined;
  return typeof stamp === "string" && !Number.isNaN(Date.parse(stamp)) ? new Date(stamp).toISOString() : fallback;
}

// One record into the events a client gets, the same for history and for a live read.
export function eventsOfRecord(
  parser: HistoryParser,
  record: TranscriptRecord,
  { conversationKey, fileKey, timestamp, counters }: { conversationKey: string; fileKey: string; timestamp: string; counters: ConversationCounters }
): ConversationEvent[] {
  if (record.type !== "record") {
    counters.count("parser", `${record.type}-line`);
    return [markerEvent(record, conversationKey, fileKey, timestamp)];
  }
  const eventId = `${fileKey}:${record.offset}`;
  const broken = (code: string): ConversationEvent => {
    counters.count("parser", code);
    return { conversationKey, eventId, timestamp, source: "transcript", kind: "unsupported", category: "unreadable-entry" };
  };
  const events: ConversationEvent[] = [];
  try {
    for (const event of parser(record.value, { conversationKey, eventId, timestamp })) {
      const checked = parseConversationEvent(event);
      if (!checked.ok) return [broken("invalid-event")];
      // A transcript may be old: the runtime status never comes from it. An interruption is kept: it says
      // how that turn ended, and Claude reports it nowhere else.
      if (checked.value.kind !== "status" || checked.value.value === "interrupted") events.push({ ...checked.value, conversationKey });
    }
  } catch {
    // A parser that throws or gives no list.
    return [broken("threw")];
  }
  return events;
}

export interface ConversationHistoryDeps {
  resolve: (instance: InstanceRecord) => Promise<IdentityResolution>;
  // Runtime evidence only: undefined when there is none.
  agentState: (instance: InstanceRecord) => Promise<AgentStateEntry | undefined>;
  isReady: (instanceId: string) => boolean;
  parsers: Partial<Record<DetectableProvider, HistoryParser>>;
  codexSessionsRoot: () => string;
  counters: ConversationCounters;
  limits?: Partial<HistoryLimits>;
  flags: () => Promise<ConversationFlags>;
}

const reportedDeps: AgentStateDeps = {
  readState: readAgentStateFile,
  readCodexSnapshot,
  findAgent: (target) => probePaneAgent(target, { bypassCache: true }),
};

// What the hook says, with no screen rule: what types into a pane goes by this alone.
export async function reportedAgentState(instance: InstanceRecord): Promise<AgentStateEntry | undefined> {
  return (await resolveAgentStates([instance], reportedDeps))[instance.id];
}

export const defaultHistoryDeps: ConversationHistoryDeps = {
  resolve: (instance) => resolveConversationIdentity(instance),
  // What the Conversation view shows: a turn stopped with Escape reads idle.
  agentState: async (instance) => (await resolveAgentStates([instance], { ...reportedDeps, readScreen, seesStop: true }))[instance.id],
  isReady: isAgentReady,
  parsers: HISTORY_PARSERS,
  codexSessionsRoot: () => path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex"), "sessions"),
  counters: conversationCounters,
  // Read on every call: turning it off needs no restart.
  flags: async () => conversationFlags((await loadState()).config?.conversation),
};

export interface HistoryReply {
  status: number;
  body: ConversationMessage;
}

export interface HistoryRequest {
  before?: string;
  // Given by a live watcher for its own snapshot; a cursor carries the epoch it was made under.
  epoch?: string;
  seq?: number;
}

const ERRORS = {
  "instance-not-found": [404, false, "This session no longer exists."],
  "invalid-payload": [400, false, "That history position is not valid. Reload the conversation."],
  "cursor-stale": [409, false, "The conversation changed. Reload it to see its history."],
  "history-busy": [429, true, "Too much history is being read right now. Try again."],
  "session-stale": [503, true, "MI could not check this session right now. Try again."],
  "transcript-unreadable": [500, true, "The transcript could not be read. Try again, or use the Terminal view."],
  internal: [500, true, "The conversation could not be loaded. Try again."],
  // Not 403: the auth counters would take it for a refused caller.
  [CONVERSATION_DISABLED]: [409, false, "The conversation view is turned off. Use the Terminal view."],
} as const satisfies Record<string, readonly [number, boolean, string]>;

export function historyError(code: keyof typeof ERRORS): HistoryReply {
  const [status, retryable, message] = ERRORS[code];
  return { status, body: { schemaVersion: CONVERSATION_SCHEMA_VERSION, type: "error", error: { code, message, retryable } } };
}

const READ_ONLY: ConversationCapability = {
  support: "unavailable",
  reason: "This view is read-only for now. Reply from the Terminal view.",
};

const GUARDED_SEND: ConversationCapability = { support: "supported", delivery: "guarded-terminal" };
const OLD_CLI: ConversationCapability = {
  support: "unavailable",
  reason: "Sending needs a newer Claude Code. Reply from the Terminal view.",
};

// Permission requests and questions, answered through the hook.
const NATIVE_ANSWER: ConversationCapability = { support: "supported", delivery: "native" };

function capabilitiesFor(
  read: ConversationCapability,
  send: ConversationCapability = READ_ONLY,
  extras: boolean = false,
  answer: ConversationCapability = READ_ONLY
): ConversationCapabilities {
  const readOnly: Record<string, ConversationCapability> = Object.fromEntries(
    CONVERSATION_CAPABILITY_NAMES.map((name: ConversationCapabilityName) => [name, READ_ONLY])
  );
  // Stop types into the same terminal as send, so it is on exactly when send is.
  const attached: ConversationCapability = extras ? { support: "supported" } : READ_ONLY;
  return {
    ...(readOnly as Record<ConversationCapabilityName, ConversationCapability>),
    read,
    send,
    interrupt: send,
    attachments: attached,
    slashCommands: attached,
    approvals: answer,
    questions: answer,
  };
}

// The oldest Claude Code that sending was tried on (ADR-001).
const MIN_CLAUDE_SEND: readonly number[] = [2, 1, 346];
// ponytail: only the end of the transcript is looked at; a longer last record reads as no version.
const VERSION_TAIL_BYTES: number = 256 * 1024;

function atLeast(version: string | null, minimum: readonly number[]): boolean {
  const parts: number[] = /^(\d+)\.(\d+)\.(\d+)/.exec(version ?? "")?.slice(1).map(Number) ?? [];
  const newer: number = parts.findIndex((part, index) => part !== minimum[index]);
  return parts.length === 3 && (newer === -1 || parts[newer] > minimum[newer]);
}

export const claudeCanReceive = (version: string | null): boolean => atLeast(version, MIN_CLAUDE_SEND);

// The oldest one the image markers and the composer's commands were tried on (MI-100).
const MIN_CLAUDE_EXTRAS: readonly number[] = [2, 1, 347];

export const claudeHasExtras = (version: string | null): boolean => atLeast(version, MIN_CLAUDE_EXTRAS);

// The records at the end of a transcript, oldest first.
export async function tailRecords(transcript: string): Promise<Record<string, unknown>[]> {
  const file = await fs.open(transcript, "r");
  try {
    const { size } = await file.stat();
    const buffer: Buffer = Buffer.alloc(Math.min(size, VERSION_TAIL_BYTES));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, size - buffer.length);
    return buffer
      .toString("utf8", 0, bytesRead)
      .split("\n")
      .flatMap((line) => {
        try {
          const record: unknown = JSON.parse(line);
          return typeof record === "object" && record !== null ? [record as Record<string, unknown>] : [];
        } catch {
          // The first line of the tail is cut, the last may be half written.
          return [];
        }
      });
  } finally {
    await file.close();
  }
}

// The version that wrote the newest record carrying one, null when none can be read.
export async function claudeVersionOf({ transcript }: Pick<LiveIdentity, "transcript">): Promise<string | null> {
  if (transcript === null) return null;
  const records: Record<string, unknown>[] = await tailRecords(transcript).catch(() => []);
  const newest: unknown = records.reverse().find((record) => typeof record.version === "string")?.version;
  return (newest as string | undefined) ?? null;
}

const unknownRead = (reason: string): ConversationCapability => ({ support: "unknown", reason });
const noRead = (reason: string): ConversationCapability => ({ support: "unavailable", reason });
const STARTING = unknownRead("The agent is starting. Try again in a moment.");
const NO_TRANSCRIPT = unknownRead("No transcript yet for this session. It appears after the first message.");
const NO_REPORT = unknownRead("This session has not reported its conversation yet.");
const AMBIGUOUS = unknownRead("MI cannot tell which transcript belongs to this session. Use the Terminal view.");
const NO_AGENT = noRead("No agent is running in this session. Start it in the Terminal view.");
const UNSUPPORTED = noRead("MI cannot read this agent's conversation yet. Use the Terminal view.");

export const STATUS: Record<AgentState, ConversationStatus> = { waiting: "waiting", working: "running", idle: "idle" };

interface Source {
  transcript: string;
  root: string;
  parser: HistoryParser;
}

// Where the identity's transcript may be read from. Never worked out from the transcript path.
function sourceOf({ provider, profile, transcript }: LiveIdentity, deps: ConversationHistoryDeps): Source | null {
  const parser: HistoryParser | undefined = deps.parsers[provider];
  const root: string | null =
    provider === "claude" ? path.join(profile, "projects") : provider === "codex" ? deps.codexSessionsRoot() : null;
  return parser === undefined || root === null || transcript === null ? null : { transcript, root, parser };
}

interface PageRead {
  read: HistoryRead;
  events: ConversationEvent[];
}

async function readPage(
  source: Source,
  from: HistoryPosition | null,
  conversationKey: string,
  deps: ConversationHistoryDeps
): Promise<PageRead> {
  // Newest record first; each keeps its own events in order.
  const groups: ConversationEvent[][] = [];
  let count = 0;
  let bytes = 0;
  // A parser reading one record at a time repeats what it says about the whole transcript.
  const seen: Set<string> = new Set();
  const fileKey: string = fileKeyOf(source.transcript);
  const read: HistoryRead = await readHistory(
    source.transcript,
    [source.root],
    from,
    (record, modifiedAt) => {
      const timestamp: string = timestampOf(record, modifiedAt);
      const context = { conversationKey, fileKey, timestamp, counters: deps.counters };
      let events: ConversationEvent[] = eventsOfRecord(source.parser, record, context).filter((event) => !seen.has(event.eventId));
      let size: number = Buffer.byteLength(JSON.stringify(events));
      // A record that can never fit a page would leave the history stuck behind it.
      if (events.length > CONVERSATION_MAX_EVENTS || size > PAGE_MAX_BYTES) {
        events = [markerEvent({ type: "oversized", offset: record.offset }, conversationKey, fileKey, timestamp)];
        size = Buffer.byteLength(JSON.stringify(events));
      }
      if (groups.length > 0 && (count + events.length > CONVERSATION_MAX_EVENTS || bytes + size > PAGE_MAX_BYTES)) return false;
      if (events.length > 0) groups.push(events);
      for (const event of events) seen.add(event.eventId);
      count += events.length;
      bytes += size;
      return true;
    },
    deps.limits
  );
  return { read, events: groups.reverse().flat() };
}

export function createConversationHistory(deps: ConversationHistoryDeps = defaultHistoryDeps) {
  let reading = 0;

  function identityOf(instance: InstanceRecord, resolution: IdentityResolution, epoch: string | undefined): ConversationIdentity {
    const live: LiveIdentity | null = resolution.status === "resolved" ? resolution.identity : null;
    // Built field by field: a live identity carries local paths.
    const checked = parseConversationIdentity({
      conversationKey: live?.conversationKey ?? digest(JSON.stringify(["none", instance.id]), 32),
      instanceId: instance.id,
      provider: live?.provider ?? (resolution.status === "unresolved" ? resolution.provider : instance.provider),
      sessionId: live?.sessionId ?? null,
      generation: live?.generation ?? "none",
      epoch: epoch ?? (live === null ? "none" : digest(`${BOOT}:${live.conversationKey}`, 32)),
    });
    if (!checked.ok) throw new Error("invalid identity");
    return checked.value;
  }

  // The provider the pane runs, not the one the instance was made with.
  async function turnedOff(instance: InstanceRecord, resolution: IdentityResolution): Promise<boolean> {
    const live: string =
      resolution.status === "resolved"
        ? resolution.identity.provider
        : resolution.status === "unresolved"
          ? resolution.provider
          : instance.provider;
    return !canRead(await deps.flags(), live);
  }

  async function statusOf(instance: InstanceRecord): Promise<ConversationStatus> {
    try {
      const entry: AgentStateEntry | undefined = await deps.agentState(instance);
      return entry === undefined ? "unknown" : STATUS[entry.state];
    } catch (error) {
      console.error(`[server] could not check the state of ${instance.id}: ${(error as Error).name}`);
      return "unknown";
    }
  }

  async function older(instance: InstanceRecord, before: string): Promise<HistoryReply> {
    const cursor: Cursor | null = decodeCursor(before);
    if (cursor === null) return historyError("invalid-payload");
    const resolution: IdentityResolution = await deps.resolve(instance);
    if (resolution.status === "unknown") {
      deps.counters.count("resolver", "probe-failed");
      return historyError("session-stale");
    }
    if (await turnedOff(instance, resolution)) return historyError(CONVERSATION_DISABLED);
    if (resolution.status !== "resolved" || resolution.identity.conversationKey !== cursor.conversationKey) {
      return historyError("cursor-stale");
    }
    const source: Source | null = sourceOf(resolution.identity, deps);
    if (source === null) return historyError("cursor-stale");
    const { read, events } = await readPage(source, cursor.position, cursor.conversationKey, deps);
    if (read.status === "stale") return historyError("cursor-stale");
    if (read.status === "unavailable") {
      deps.counters.count("stream", read.reason);
      return historyError(read.reason === "missing" ? "cursor-stale" : "transcript-unreadable");
    }
    return {
      status: 200,
      body: {
        schemaVersion: CONVERSATION_SCHEMA_VERSION,
        type: "page",
        conversationKey: cursor.conversationKey,
        epoch: cursor.epoch,
        events,
        before: read.before === null ? null : encodeCursor({ ...cursor, position: read.before }),
        ...(read.incomplete && { incomplete: true }),
      },
    };
  }

  async function snapshot(instance: InstanceRecord, { epoch, seq = 0 }: HistoryRequest): Promise<HistoryReply> {
    const resolution: IdentityResolution = await deps.resolve(instance);
    if (resolution.status === "unknown") {
      deps.counters.count("resolver", "probe-failed");
      return historyError("session-stale");
    }
    if (await turnedOff(instance, resolution)) return historyError(CONVERSATION_DISABLED);
    const identity: ConversationIdentity = identityOf(instance, resolution, epoch);
    const status: ConversationStatus = await statusOf(instance);
    const reply = (
      read: ConversationCapability,
      events: ConversationEvent[] = [],
      before: string | null = null,
      incomplete = false,
      { send, extras, answer }: { send?: ConversationCapability; extras?: boolean; answer?: ConversationCapability } = {}
    ): HistoryReply => ({
      status: 200,
      body: {
        schemaVersion: CONVERSATION_SCHEMA_VERSION,
        type: "snapshot",
        identity,
        capabilities: capabilitiesFor(read, send, extras, answer),
        status,
        events,
        before,
        ...(incomplete && { incomplete: true }),
        after: { conversationKey: identity.conversationKey, epoch: identity.epoch, seq },
      },
    });
    const unsupported = (): HistoryReply => {
      deps.counters.count("capability", "unsupported");
      return reply(UNSUPPORTED);
    };

    if (resolution.status === "no-agent") return reply(deps.isReady(instance.id) ? NO_AGENT : STARTING);
    if (resolution.status === "unresolved") {
      if (resolution.reason === "ambiguous") {
        deps.counters.count("resolver", "ambiguous");
        return reply(AMBIGUOUS);
      }
      if (!deps.isReady(instance.id)) return reply(STARTING);
      return reply(resolution.reason === "no-report" ? NO_REPORT : NO_TRANSCRIPT);
    }

    const source: Source | null = sourceOf(resolution.identity, deps);
    if (source === null) return unsupported();
    let page: PageRead = await readPage(source, null, identity.conversationKey, deps);
    // A write under the first read: once more before giving up.
    if (page.read.status === "stale") page = await readPage(source, null, identity.conversationKey, deps);
    const { read, events } = page;
    if (read.status === "stale") {
      deps.counters.count("stream", "changing");
      return historyError("session-stale");
    }
    if (read.status === "unavailable") {
      if (read.reason === "missing") return reply(NO_TRANSCRIPT);
      // A Codex with its own CODEX_HOME writes where MI does not read.
      if (read.reason === "outside-roots" && resolution.identity.provider === "codex") return unsupported();
      deps.counters.count("stream", read.reason);
      return historyError("transcript-unreadable");
    }
    const before: string | null =
      read.before === null
        ? null
        : encodeCursor({ conversationKey: identity.conversationKey, epoch: identity.epoch, position: read.before });
    const { identity: live } = resolution;
    return reply({ support: "supported" }, events, before, read.incomplete, { ...(await sendOf(live)), answer: await answerOf(live) });
  }

  async function answerOf(identity: LiveIdentity): Promise<ConversationCapability | undefined> {
    if (!canAnswer(await deps.flags(), identity.provider)) return undefined;
    return claudeCanReceive(await claudeVersionOf(identity)) ? NATIVE_ANSWER : undefined;
  }

  // Claude only (ADR-001). The state of the agent is checked when something is sent, not here.
  async function sendOf(identity: LiveIdentity): Promise<{ send?: ConversationCapability; extras?: boolean }> {
    if (identity.provider !== "claude" || !canWrite(await deps.flags(), identity.provider)) return {};
    const version: string | null = await claudeVersionOf(identity);
    return { send: claudeCanReceive(version) ? GUARDED_SEND : OLD_CLI, extras: claudeHasExtras(version) };
  }

  return {
    async read(instance: InstanceRecord, request: HistoryRequest): Promise<HistoryReply> {
      if (reading >= MAX_READS) return historyError("history-busy");
      reading += 1;
      try {
        // Before anything asks the pane or opens a file.
        if (!(await deps.flags()).enabled) return historyError(CONVERSATION_DISABLED);
        return request.before === undefined ? await snapshot(instance, request) : await older(instance, request.before);
      } catch (error) {
        // The name only: a message can carry a path or a line of the transcript.
        console.error(`[server] conversation history of ${instance.id} failed: ${(error as Error).name}`);
        return historyError("internal");
      } finally {
        reading -= 1;
      }
    },
  };
}

// One for the REST route and the live stream, so both share the limit on reads at once.
export const conversationHistory = createConversationHistory();
