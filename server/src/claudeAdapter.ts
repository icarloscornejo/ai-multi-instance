// The Claude Code conversation adapter: the transcript of exactly the session the identity names,
// plus what the agent state hook reports about it. It only reads files.
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import path from "node:path";
import { parseAgentStateFile, readAgentStateFile } from "./agentState";
import { createClaudeParser, type ClaudeParser } from "./claudeTranscript";
import type { ConversationAdapter, ConversationStream } from "./conversationAdapters";
import { parseConversationEvent } from "./conversationContract";
import type { ConversationEvent } from "./conversationContract";
import type { HistoryParser } from "./conversationHistory";
import type { LiveIdentity } from "./conversationIdentity";
import { createTranscriptReader, type TranscriptRead, type TranscriptReader, type TranscriptUnavailable } from "./transcriptReader";

export type ClaudeRead =
  | {
      status: "ok";
      // The new events; with `replace`, the whole set that stands now.
      events: ConversationEvent[];
      replace: boolean;
      more: boolean;
      skippedOlder: boolean;
      // Written by a CLI version the contract kit does not cover.
      limited: boolean;
    }
  | { status: "unavailable"; reason: TranscriptUnavailable };

export interface ClaudeStream extends ConversationStream {
  read: () => Promise<ClaudeRead>;
}

export interface ClaudeAdapterOptions {
  // The instance's agent state file, null when there is none.
  readState?: (instanceId: string) => Promise<string | null>;
}

// A version is verified when the contract kit holds its expected events.
const verifiedVersions: ReadonlySet<string> = new Set(readdirSync(path.join(import.meta.dirname, "fixtures/conversationKit/claude")));

const STATUS = { working: "running", waiting: "waiting", idle: "idle" } as const;

// One record on its own, for the history API: no rewind, and nothing carried over from earlier records.
export const claudeHistoryParser: HistoryParser = (record, { conversationKey }) =>
  createClaudeParser(conversationKey, "", verifiedVersions).push([{ type: "record", offset: 0, value: record }]).events;

export interface ClaudeAdapter extends ConversationAdapter {
  open: (identity: LiveIdentity) => Promise<ClaudeStream>;
}

export function createClaudeAdapter({ readState = readAgentStateFile }: ClaudeAdapterOptions = {}): ClaudeAdapter {
  function openStream(identity: LiveIdentity, transcript: string): ClaudeStream {
    const reader: TranscriptReader = createTranscriptReader(transcript, [path.join(identity.profile, "projects")]);
    const fileKey: string = createHash("sha256").update(identity.sessionId).digest("hex").slice(0, 12);
    const newParser = (): ClaudeParser => createClaudeParser(identity.conversationKey, fileKey, verifiedVersions);
    let parser: ClaudeParser = newParser();
    let status: ConversationEvent | null = null;
    let reported = "";
    let changes = 0;
    let closed = false;
    let queue: Promise<unknown> = Promise.resolve();

    // The new status, or null when the hook says nothing new about this very process.
    async function hookStatus(): Promise<ConversationEvent | null> {
      // No report is no signal; the transcript is still served.
      const raw: string | null = await readState(identity.instanceId).catch(() => null);
      const state = raw === null ? null : parseAgentStateFile(raw);
      if (state === null || state.sessionId !== identity.sessionId || state.paneJobPid !== identity.paneJobPid) return null;
      const since: string = state.since ?? state.updatedAt;
      if (`${state.state}:${since}` === reported) return null;
      const parsed = parseConversationEvent({
        conversationKey: identity.conversationKey,
        // Counted: two changes within one second share their `since`.
        eventId: `hook:${since}:${state.state}:${changes + 1}`,
        timestamp: since,
        source: "hook",
        kind: "status",
        value: STATUS[state.state],
      });
      if (!parsed.ok) return null;
      changes += 1;
      reported = `${state.state}:${since}`;
      status = parsed.value;
      return status;
    }

    async function readOnce(): Promise<ClaudeRead> {
      if (closed) return { status: "unavailable", reason: "missing" };
      const read: TranscriptRead = await reader.read();
      if (read.status === "unavailable") return read;
      const resynced: boolean = read.resync !== undefined;
      if (resynced) parser = newParser();
      const pushed = parser.push(read.records);
      const replace: boolean = resynced || pushed.rewound;
      const changed: ConversationEvent | null = await hookStatus();
      const latest: ConversationEvent | null = replace ? status : changed;
      // Closed while this read was on its way.
      if (closed) return { status: "unavailable", reason: "missing" };
      return {
        status: "ok",
        events: [...(replace ? parser.events() : pushed.events), ...(latest === null ? [] : [latest])],
        replace,
        more: read.more,
        skippedOlder: read.skippedOlder,
        limited: parser.limited,
      };
    }

    return {
      // Chained: two reads at once would push the same parser out of order.
      read() {
        const next: Promise<ClaudeRead> = queue.then(readOnce);
        queue = next.catch(() => undefined);
        return next;
      },
      close() {
        closed = true;
      },
    };
  }

  return {
    async open(identity) {
      if (identity.provider !== "claude" || identity.transcript === null) throw new Error("not a Claude transcript");
      return openStream(identity, identity.transcript);
    },
  };
}

export const claudeAdapter = createClaudeAdapter();
