// The live conversation stream: one watcher per instance, fanned out to its sockets
// (docs/mi-3.0/adr-002-transport-and-resources.md). It only reads: nothing here launches, types into
// a pane or opens a pty.
import { randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { isAgentReady } from "./agentReadiness";
import { readAgentStateFile, type AgentStateEntry } from "./agentState";
import { createClaudeAdapter, type ClaudeRead, type ClaudeStream } from "./claudeAdapter";
import { parseCodexRecord } from "./codexConversation";
import { createConversationRegistry, type ConversationAdapter } from "./conversationAdapters";
import { CONVERSATION_SCHEMA_VERSION } from "./conversationContract";
import type { ConversationEvent, ConversationStatus } from "./conversationContract";
import { conversationCounters, type ConversationCounters } from "./conversationCounters";
import { CONVERSATION_DISABLED, canAnswer, canRead, canWrite, type ConversationFlags } from "./conversationFlags";
import { conversationReceipts, type ReceiptStore, type SendReceipt } from "./conversationReceipts";
import {
  STATUS,
  conversationHistory,
  defaultHistoryDeps,
  eventsOfRecord,
  timestampOf,
  type HistoryReply,
  type HistoryRequest,
} from "./conversationHistory";
import { resolveConversationIdentity, type IdentityResolution } from "./conversationIdentity";
import { registerHeartbeat } from "./heartbeat";
import { loadState } from "./store";
import { createTranscriptReader, fileKeyOf, type TranscriptReader } from "./transcriptReader";
import type { InstanceRecord } from "./types";

const TICK_MS = 500;
// How often the pane is asked again which conversation it runs.
const CHECK_MS = 2_000;
const RELEASE_MS = 30_000;
const MAX_WATCHERS = 16;
const MAX_CLIENTS = 8;
const MAX_SOCKETS = 64;
const MAX_QUEUE_BYTES: number = 4 * 1024 * 1024;
const MAX_INBOUND_BYTES: number = 64 * 1024;
const MAX_PRIME_READS = 8;

const CLOSE_DISABLED = 4003;
const CLOSE_UNKNOWN_INSTANCE = 4004;
const CLOSE_TOO_MANY = 4008;
const CLOSE_TOO_SLOW = 4009;
// Any code the client reconnects after.
const CLOSE_RETRY = 1011;
const CLOSE_GOING_AWAY = 1001;

export type LiveStream = ClaudeStream;

// Codex records stand on their own, so its live stream is the history's parser over the reader.
const codexAdapter: ConversationAdapter<LiveStream> = {
  async open(identity) {
    if (identity.transcript === null) throw new Error("not a rollout");
    const reader: TranscriptReader = createTranscriptReader(identity.transcript, [defaultHistoryDeps.codexSessionsRoot()]);
    const fileKey: string = fileKeyOf(identity.transcript);
    return {
      async read(): Promise<ClaudeRead> {
        const read = await reader.read();
        if (read.status === "unavailable") return read;
        const events: ConversationEvent[] = read.records.flatMap((record) =>
          eventsOfRecord(parseCodexRecord, record, {
            conversationKey: identity.conversationKey,
            fileKey,
            timestamp: timestampOf(record, new Date().toISOString()),
            counters: conversationCounters,
          })
        );
        const { more, skippedOlder, resync } = read;
        return { status: "ok", events, replace: resync !== undefined, more, skippedOlder, limited: false };
      },
      // The reader holds no descriptor between reads.
      close() {},
    };
  },
};

export function createLiveRegistry(
  resolve: (instance: InstanceRecord) => Promise<IdentityResolution> = resolveConversationIdentity,
  readState: (instanceId: string) => Promise<string | null> = readAgentStateFile
) {
  return createConversationRegistry<LiveStream>({ claude: createClaudeAdapter({ readState }), codex: codexAdapter }, resolve);
}

export interface HubSocket {
  readonly bufferedAmount: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: "close", listener: () => void): unknown;
}

export interface HubDeps {
  loadInstance: (instanceId: string) => Promise<InstanceRecord | undefined>;
  registry: Pick<ReturnType<typeof createLiveRegistry>, "refresh" | "close">;
  history: { read: (instance: InstanceRecord, request: HistoryRequest) => Promise<HistoryReply> };
  agentState: (instance: InstanceRecord) => Promise<AgentStateEntry | undefined>;
  isReady: (instanceId: string) => boolean;
  counters: ConversationCounters;
  flags: () => Promise<ConversationFlags>;
  now: () => number;
  // 0: no timer, the caller drives `tick`.
  tickMs: number;
  // What was sent from the web: the stream confirms it against the transcript and reports it.
  receipts: Pick<ReceiptStore, "observe" | "moved" | "list">;
}

const defaultHubDeps = (): HubDeps => ({
  loadInstance: async (instanceId) => (await loadState()).instances.find((instance) => instance.id === instanceId),
  registry: createLiveRegistry(),
  history: conversationHistory,
  agentState: defaultHistoryDeps.agentState,
  isReady: isAgentReady,
  counters: conversationCounters,
  flags: defaultHistoryDeps.flags,
  now: Date.now,
  tickMs: TICK_MS,
  receipts: conversationReceipts,
});

interface Watcher {
  instanceId: string;
  // Waiting for a snapshot; until they have one they get no events.
  joiners: Set<HubSocket>;
  clients: Set<HubSocket>;
  instance?: InstanceRecord;
  // What the pane runs, once asked.
  provider?: string;
  stream?: LiveStream;
  // What was in the file before the stream opened has been read past.
  primed: boolean;
  // What the pane runs: a change is a new epoch.
  signature?: string;
  // Whether sending and answering are on: a change needs new capabilities.
  actions?: string;
  resolved: boolean;
  epoch: string;
  seq: number;
  status?: ConversationStatus;
  checkedAt: number;
  dirty: boolean;
  emptySince: number;
  // The state of each receipt the clients last heard.
  reported: Map<string, SendReceipt>;
  closed: boolean;
  queue: Promise<void>;
  running: number;
}

const errorText = (code: string, message: string, retryable: boolean): string =>
  JSON.stringify({ schemaVersion: CONVERSATION_SCHEMA_VERSION, type: "error", error: { code, message, retryable } });

export function createConversationHub(deps: HubDeps = defaultHubDeps()) {
  const watchers = new Map<string, Watcher>();
  let timer: ReturnType<typeof setInterval> | undefined;

  const size = (watcher: Watcher): number => watcher.clients.size + watcher.joiners.size;

  function drop(watcher: Watcher, socket: HubSocket): void {
    const held: boolean = watcher.clients.delete(socket) || watcher.joiners.delete(socket);
    if (held && size(watcher) === 0) watcher.emptySince = deps.now();
  }

  function send(watcher: Watcher, socket: HubSocket, data: string): void {
    if (socket.bufferedAmount + Buffer.byteLength(data) <= MAX_QUEUE_BYTES) {
      socket.send(data);
      return;
    }
    deps.counters.count("stream", "slow-client");
    drop(watcher, socket);
    socket.close(CLOSE_TOO_SLOW, "Reading too slowly");
  }

  function end(watcher: Watcher, socket: HubSocket, data: string, closeCode: number): void {
    send(watcher, socket, data);
    drop(watcher, socket);
    socket.close(closeCode);
  }

  function release(watcher: Watcher): Promise<void> {
    if (watcher.closed) return Promise.resolve();
    watcher.closed = true;
    watchers.delete(watcher.instanceId);
    if (watchers.size === 0) {
      clearInterval(timer);
      timer = undefined;
    }
    return deps.registry.close(watcher.instanceId);
  }

  // Ends everyone and releases the watcher when reading is off. Only the stream stops: the agent runs on.
  async function stopIfTurnedOff(watcher: Watcher): Promise<boolean> {
    const flags: ConversationFlags = await deps.flags();
    if (flags.enabled && (watcher.provider === undefined || canRead(flags, watcher.provider))) return false;
    const off: string = errorText(CONVERSATION_DISABLED, "The conversation view is turned off. Use the Terminal view.", false);
    for (const socket of [...watcher.clients, ...watcher.joiners]) end(watcher, socket, off, CLOSE_DISABLED);
    await release(watcher);
    return true;
  }

  // A new epoch: everyone needs a snapshot before any event of it.
  function reset(watcher: Watcher): void {
    watcher.epoch = randomBytes(16).toString("hex");
    watcher.seq = 0;
    for (const socket of watcher.clients) watcher.joiners.add(socket);
    watcher.clients.clear();
  }

  // Only what changed: a view that joins gets them all with its snapshot.
  function report(watcher: Watcher): void {
    const receipts: SendReceipt[] = deps.receipts.list(watcher.instanceId);
    for (const each of receipts) {
      // The store replaces the receipt on every change, so this also catches a new reason.
      if (watcher.reported.get(each.actionId) === each) continue;
      const data: string = JSON.stringify(each);
      for (const socket of watcher.clients) send(watcher, socket, data);
    }
    watcher.reported = new Map(receipts.map((each) => [each.actionId, each]));
  }

  function publish(watcher: Watcher, event: ConversationEvent): void {
    deps.receipts.observe([event]);
    watcher.seq += 1;
    const data: string = JSON.stringify({
      schemaVersion: CONVERSATION_SCHEMA_VERSION,
      type: "event",
      epoch: watcher.epoch,
      seq: watcher.seq,
      event,
    });
    for (const socket of watcher.clients) send(watcher, socket, data);
  }

  // Reads past what the file already holds: the snapshot covers it.
  async function prime(stream: LiveStream): Promise<boolean> {
    for (let reads = 0; reads < MAX_PRIME_READS; reads += 1) {
      const read: ClaudeRead = await stream.read();
      if (read.status !== "ok") return false;
      if (!read.more) return true;
    }
    return false;
  }

  async function checkStatus(watcher: Watcher, instance: InstanceRecord): Promise<void> {
    const entry: AgentStateEntry | undefined = await deps.agentState(instance).catch(() => undefined);
    // Claude's own stream reports its hook: a probe that failed adds nothing to it.
    if (entry === undefined && watcher.provider === "claude") return;
    const status: ConversationStatus = entry === undefined ? "unknown" : STATUS[entry.state];
    if (watcher.status !== undefined && status !== watcher.status && !watcher.closed) {
      publish(watcher, {
        conversationKey: watcher.signature!,
        eventId: `runtime:${watcher.epoch}:${watcher.seq + 1}`,
        timestamp: new Date().toISOString(),
        source: "runtime",
        kind: "status",
        value: status,
      });
    }
    watcher.status = status;
  }

  async function check(watcher: Watcher): Promise<void> {
    const instance: InstanceRecord | undefined = await deps.loadInstance(watcher.instanceId);
    // A released watcher never refreshes: the stream it opened would have no owner.
    if (watcher.closed) return;
    if (instance === undefined) {
      const gone: string = errorText("instance-not-found", "This session no longer exists.", false);
      for (const socket of [...watcher.clients, ...watcher.joiners]) end(watcher, socket, gone, CLOSE_UNKNOWN_INSTANCE);
      await release(watcher);
      return;
    }
    watcher.instance = instance;
    const { resolution, handle } = await deps.registry.refresh(instance);
    if (watcher.closed) return;
    watcher.checkedAt = deps.now();
    // A failed probe proves no change.
    if (resolution.status === "unknown" && watcher.signature !== undefined) return;
    if (resolution.status === "resolved") watcher.provider = resolution.identity.provider;
    else watcher.provider = resolution.status === "unresolved" ? resolution.provider : instance.provider;
    // "unresolved" can be passing: only another conversation, or no agent, ends what was waiting.
    if (resolution.status === "resolved") deps.receipts.moved(instance.id, resolution.identity.conversationKey, resolution.identity.generation);
    else if (resolution.status === "no-agent") deps.receipts.moved(instance.id, null);
    // Before the first read of the transcript.
    if (await stopIfTurnedOff(watcher)) return;
    const flags: ConversationFlags = await deps.flags();
    const actions: string = `${canWrite(flags, watcher.provider)}/${canAnswer(flags, watcher.provider)}`;
    if (watcher.actions !== undefined && actions !== watcher.actions) reset(watcher);
    watcher.actions = actions;
    const signature: string =
      resolution.status === "resolved"
        ? resolution.identity.conversationKey
        : `${resolution.status}:${resolution.status === "unresolved" ? resolution.reason : ""}:${deps.isReady(instance.id)}`;
    if (signature !== watcher.signature || handle !== watcher.stream) {
      watcher.signature = signature;
      watcher.resolved = resolution.status === "resolved";
      watcher.stream = handle;
      watcher.primed = false;
      watcher.status = undefined;
      reset(watcher);
    }
    if (watcher.stream !== undefined && !watcher.primed) {
      watcher.primed = await prime(watcher.stream);
      // Whoever got a snapshot before this gets another: nothing between the two is lost.
      if (watcher.primed) reset(watcher);
    }
    // Claude's stream already reports what its hook says; turn() adds what only the screen shows.
    if (resolution.status === "resolved" && resolution.identity.provider !== "claude") await checkStatus(watcher, instance);
  }

  async function pump(watcher: Watcher): Promise<void> {
    if (watcher.stream === undefined || !watcher.primed) return;
    const read: ClaudeRead = await watcher.stream.read();
    if (watcher.closed) return;
    if (read.status !== "ok") {
      deps.counters.count("stream", read.reason);
      return;
    }
    // Truncated, rotated or rewound: what the clients hold is not the file's any more.
    if (read.replace) {
      // Not all of it read yet: the rest is old, not new events.
      if (read.more) {
        watcher.primed = false;
        watcher.dirty = true;
      }
      reset(watcher);
      return;
    }
    for (const event of read.events) {
      // A transcript may be old: only its interruption is sent (as the history does).
      if (event.kind === "status" && event.source === "transcript" && event.value !== "interrupted") continue;
      if (event.kind === "status" && event.source === "hook") watcher.status = event.value;
      publish(watcher, event);
    }
  }

  // One snapshot for everyone waiting, read in the watcher's own turn: nothing is published meanwhile,
  // so its `seq` is where the events continue.
  async function welcome(watcher: Watcher): Promise<void> {
    if (watcher.instance === undefined) return;
    const waiting: HubSocket[] = [...watcher.joiners];
    const epoch: string = watcher.epoch;
    const { body } = await deps.history.read(watcher.instance, { epoch, seq: watcher.seq });
    if (watcher.closed || epoch !== watcher.epoch) return;
    if (body.type === "error") {
      if (body.error.code === "history-busy") return;
      // Closed, so what the client holds reads as stale instead of current.
      const code: number = body.error.retryable ? CLOSE_RETRY : CLOSE_UNKNOWN_INSTANCE;
      for (const socket of waiting) {
        if (watcher.joiners.has(socket)) end(watcher, socket, JSON.stringify(body), code);
      }
      return;
    }
    if (body.type !== "snapshot") return;
    // The session changed between the check and the read.
    if (watcher.resolved && body.identity.conversationKey !== watcher.signature) {
      watcher.dirty = true;
      return;
    }
    // What was written while nothing was published: before the watcher, or while priming.
    deps.receipts.observe(body.events);
    // To those already watching; the newcomers get every receipt below.
    report(watcher);
    const data: string = JSON.stringify(body);
    const receipts: string[] = deps.receipts.list(watcher.instanceId).map((each) => JSON.stringify(each));
    for (const socket of waiting) {
      if (!watcher.joiners.delete(socket)) continue;
      watcher.clients.add(socket);
      for (const message of [data, ...receipts]) send(watcher, socket, message);
    }
  }

  async function turn(watcher: Watcher): Promise<void> {
    if (watcher.closed) return;
    if (size(watcher) === 0) {
      if (deps.now() - watcher.emptySince >= RELEASE_MS) await release(watcher);
      return;
    }
    // Every turn, not only every check: nothing is read or sent once it is off.
    if (await stopIfTurnedOff(watcher)) return;
    const checking: boolean = watcher.dirty || deps.now() - watcher.checkedAt >= CHECK_MS;
    if (checking) {
      watcher.dirty = false;
      await check(watcher);
    }
    if (watcher.closed) return;
    await pump(watcher);
    // A turn stopped with Escape changes nothing in the state file, nor does the next prompt.
    if (checking && !watcher.closed && watcher.resolved && watcher.provider === "claude" && watcher.instance !== undefined) {
      await checkStatus(watcher, watcher.instance);
    }
    // Before the newcomers, who get every receipt with their snapshot.
    if (!watcher.closed) report(watcher);
    if (watcher.joiners.size > 0) await welcome(watcher);
  }

  // One turn at a time per watcher; a slow one holds up no other.
  function run(watcher: Watcher): Promise<void> {
    watcher.running += 1;
    watcher.queue = watcher.queue
      .then(() => turn(watcher))
      // The name only: a message can carry a path or a line of the transcript.
      .catch((error: Error) => console.error(`[server] conversation stream of ${watcher.instanceId} failed: ${error.name}`))
      .finally(() => {
        watcher.running -= 1;
      });
    return watcher.queue;
  }

  function watcherFor(instanceId: string): Watcher | undefined {
    const held: Watcher | undefined = watchers.get(instanceId);
    if (held !== undefined) return held;
    if (watchers.size >= MAX_WATCHERS) {
      const idle: Watcher | undefined = [...watchers.values()].find((candidate) => size(candidate) === 0);
      if (idle === undefined) return undefined;
      void release(idle);
    }
    const watcher: Watcher = {
      instanceId,
      joiners: new Set(),
      clients: new Set(),
      primed: false,
      resolved: false,
      epoch: "",
      seq: 0,
      checkedAt: 0,
      dirty: true,
      emptySince: deps.now(),
      reported: new Map(),
      closed: false,
      queue: Promise.resolve(),
      running: 0,
    };
    watchers.set(instanceId, watcher);
    if (deps.tickMs > 0 && timer === undefined) {
      timer = setInterval(() => {
        for (const each of watchers.values()) if (each.running === 0) void run(each);
      }, deps.tickMs);
    }
    return watcher;
  }

  function refuse(socket: HubSocket, code: string, message: string): void {
    deps.counters.count("stream", code);
    socket.send(errorText(code, message, false));
    socket.close(CLOSE_TOO_MANY);
  }

  return {
    connect(socket: HubSocket, instanceId: string): void {
      const watcher: Watcher | undefined = watcherFor(instanceId);
      if (watcher === undefined) return refuse(socket, "too-many-conversations", "Too many conversations are open. Close one and reload.");
      if (size(watcher) >= MAX_CLIENTS) return refuse(socket, "too-many-clients", "This conversation is open in too many places.");
      watcher.joiners.add(socket);
      watcher.dirty = true;
      socket.on("close", () => drop(watcher, socket));
      void run(watcher);
    },
    tick: async (): Promise<void> => {
      await Promise.all([...watchers.values()].map(run));
    },
    watcherCount: (): number => watchers.size,
    async close(): Promise<void> {
      await Promise.all(
        [...watchers.values()].map((watcher) => {
          for (const socket of [...watcher.clients, ...watcher.joiners]) socket.close(CLOSE_GOING_AWAY);
          return release(watcher);
        })
      );
    },
  };
}

export type ConversationHub = ReturnType<typeof createConversationHub>;

// The second websocket server, apart from the terminal's: the socket only carries server to client
// messages, so anything a client sends is ignored.
export function createConversationUpgrade(hub: ConversationHub, counters: ConversationCounters = conversationCounters) {
  const server = new WebSocketServer({ noServer: true, maxPayload: MAX_INBOUND_BYTES });
  server.on("error", (error: Error) => console.error("[server] conversation websocket server error:", error.message));
  return {
    server,
    handle(request: IncomingMessage, socket: Duplex, head: Buffer, instanceId: string): void {
      // A browser sends none: a token opens no transcript, with or without a password.
      if (/^bearer\b/i.test(request.headers.authorization ?? "")) {
        counters.count("auth", "forbidden");
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }
      // Closing sockets count too: their queue is still held.
      if (server.clients.size >= MAX_SOCKETS) {
        socket.write("HTTP/1.1 503 Service Unavailable\r\n\r\n");
        socket.destroy();
        return;
      }
      server.handleUpgrade(request, socket, head, (webSocket: WebSocket) => {
        registerHeartbeat(webSocket);
        // ws emits "close" right after; without a listener an "error" would crash the process.
        webSocket.on("error", () => counters.count("stream", "socket-error"));
        hub.connect(webSocket, instanceId);
      });
    },
  };
}
