// The live stream over a real transcript file, the real Claude reader and the real history API, with
// the clock and the identity probe faked and the ticks driven by hand.
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import type { AgentStateEntry } from "./agentState";
import type { ConversationMessage } from "./conversationContract";
import { createConversationCounters } from "./conversationCounters";
import { conversationFlags } from "./conversationFlags";
import { createConversationHistory, defaultHistoryDeps, historyError } from "./conversationHistory";
import type { IdentityResolution } from "./conversationIdentity";
import { createReceiptStore, receipt, type ReceiptStore } from "./conversationReceipts";
import {
  createConversationHub,
  createConversationUpgrade,
  createLiveRegistry,
  type ConversationHub,
  type HubSocket,
} from "./conversationStream";
import type { InstanceRecord } from "./types";

const INSTANCE: InstanceRecord = {
  id: "inst",
  label: "inst",
  locationPath: "/tmp/x",
  tmuxSession: "ccdash-inst",
  provider: "claude",
  command: "",
  model: null,
  effort: null,
  fontSize: 13,
  createdAt: "",
};

let profile: string;
let transcript: string;
let instances: InstanceRecord[];
let key: string;
let clock: number;
let hubs: ConversationHub[];
let failHistory: boolean;
let closedStreams: number;
// 0: no timer, the test drives every tick.
let tickMs: number;
// The stored conversation flags, undefined for the defaults.
let flags: unknown;
let receipts: ReceiptStore;
// What the screen rules say of the session, undefined when the probe failed.
let judged: AgentStateEntry | undefined;

const line = (uuid: string, text: string): string =>
  `${JSON.stringify({ type: "user", uuid, timestamp: "2026-12-14T10:00:00.000Z", message: { content: text } })}\n`;
const say = (uuid: string, text: string): void => appendFileSync(transcript, line(uuid, text));

beforeEach(() => {
  profile = mkdtempSync(path.join(tmpdir(), "mi80-"));
  mkdirSync(path.join(profile, "projects", "p"), { recursive: true });
  transcript = path.join(profile, "projects", "p", "s.jsonl");
  writeFileSync(transcript, line("u1", "one"));
  instances = [INSTANCE];
  key = "k1";
  clock = 1_000_000;
  hubs = [];
  judged = undefined;
  failHistory = false;
  closedStreams = 0;
  tickMs = 0;
  flags = undefined;
  // The transcript lines are stamped 10:00, so the attempts start before them.
  receipts = createReceiptStore(() => Date.parse("2026-12-14T09:59:00.000Z"));
});

afterEach(async () => {
  await Promise.all(hubs.map((hub) => hub.close()));
  rmSync(profile, { recursive: true, force: true });
});

const resolve = async (): Promise<IdentityResolution> => ({
  status: "resolved",
  identity: {
    conversationKey: key,
    instanceId: "inst",
    paneId: "%1",
    paneJobPid: 100,
    generation: "g",
    provider: "claude",
    profile,
    sessionId: "session-1",
    transcript,
    link: "reported",
  },
});

function makeHub(): ConversationHub {
  const counters = createConversationCounters(() => clock, () => undefined);
  const agentState = async () => judged;
  const registry = createLiveRegistry(resolve, async () => null);
  const readFlags = async () => conversationFlags(flags);
  const history = createConversationHistory({ ...defaultHistoryDeps, resolve, agentState, isReady: () => true, counters, flags: readFlags });
  const hub: ConversationHub = createConversationHub({
    loadInstance: async (id) => instances.find((instance) => instance.id === id),
    registry: {
      refresh: registry.refresh,
      close: (instanceId) => {
        closedStreams += 1;
        return registry.close(instanceId);
      },
    },
    history: {
      read: async (instance, request) =>
        failHistory ? historyError("session-stale") : history.read(instance, request),
    },
    agentState,
    isReady: () => true,
    counters,
    flags: readFlags,
    now: () => clock,
    tickMs,
    receipts,
  });
  hubs.push(hub);
  return hub;
}

interface FakeSocket extends HubSocket {
  bufferedAmount: number;
  messages: ConversationMessage[];
  closed: number[];
  drop: () => void;
}

function fakeSocket(): FakeSocket {
  const listeners: (() => void)[] = [];
  const socket: FakeSocket = {
    bufferedAmount: 0,
    messages: [],
    closed: [],
    send: (data) => void socket.messages.push(JSON.parse(data) as ConversationMessage),
    close: (code) => {
      socket.closed.push(code ?? 1000);
      socket.drop();
    },
    on: (_event, listener) => void listeners.push(listener),
    drop: () => listeners.splice(0).forEach((listener) => listener()),
  };
  return socket;
}

// Each message as a short word: what arrived and in which order.
const texts = (messages: ConversationMessage[]): string[] =>
  messages.map((message) => {
    if (message.type === "snapshot") {
      return `snapshot:${message.events.map((event) => (event.kind === "message" ? event.text : event.kind)).join(",")}`;
    }
    if (message.type === "event") return `${message.seq}:${message.event.kind === "message" ? message.event.text : message.event.kind}`;
    return message.type === "error" ? `error:${message.error.code}` : message.type;
  });

const epochOf = (message: ConversationMessage): string =>
  message.type === "snapshot" ? message.identity.epoch : message.type === "event" ? message.epoch : "";

async function join(hub: ConversationHub, socket: FakeSocket = fakeSocket()): Promise<FakeSocket> {
  hub.connect(socket, "inst");
  await hub.tick();
  return socket;
}

describe("a turn stopped with Escape, on an open view", () => {
  const entry = (state: "working" | "idle"): AgentStateEntry => ({ state, updatedAt: "2026-12-14T10:00:00.000Z" });
  const statusesOf = (socket: FakeSocket): string[] =>
    socket.messages.flatMap((message) => (message.type === "event" && message.event.kind === "status" ? [message.event.value] : []));

  it("gets idle though no hook changed, and running again with the next prompt", async () => {
    judged = entry("working");
    const hub: ConversationHub = makeHub();
    const socket: FakeSocket = await join(hub);
    for (const state of ["working", "idle", "idle", "working"] as const) {
      judged = entry(state);
      clock += 10_000;
      await hub.tick();
    }
    expect(statusesOf(socket)).toEqual(["idle", "running"]);
  });
});

describe("receipts on the live stream", () => {
  const receiptsOf = (socket: FakeSocket): string[] =>
    socket.messages.flatMap((message) => (message.type === "receipt" ? [`${message.actionId}:${message.state}`] : []));

  const dispatch = (actionId: string): void => {
    receipts.start({ actionId, instanceId: "inst", conversationKey: "k1", text: "two" });
    receipts.finish(actionId, "dispatched");
  };

  it("tells the views when the transcript records the text, and tells a new view again", async () => {
    const hub: ConversationHub = makeHub();
    const socket: FakeSocket = await join(hub);
    dispatch("action-1");
    await hub.tick();
    say("u2", "two");
    await hub.tick();
    expect(receiptsOf(socket)).toEqual(["action-1:dispatched", "action-1:confirmed"]);
    expect(receiptsOf(await join(hub))).toEqual(["action-1:confirmed"]);
  });

  it("carries queued, its reason once and withdrawn to two views, one of them late", async () => {
    const hub: ConversationHub = makeHub();
    const early: FakeSocket = await join(hub);
    const attempt = (actionId: string) => ({ actionId, instanceId: "inst", conversationKey: "k1", text: actionId });
    receipts.start(attempt("action-1"), "queued");
    receipts.start(attempt("action-2"), "queued");
    await hub.tick();
    receipts.advance("action-1", receipt("action-1", "queued", "needs-terminal"));
    await hub.tick();
    await hub.tick();
    const late: FakeSocket = await join(hub);
    expect(receiptsOf(late)).toEqual(["action-1:queued", "action-2:queued"]);
    receipts.advance("action-2", receipt("action-2", "withdrawn"));
    await hub.tick();

    expect(receiptsOf(early)).toEqual(["action-1:queued", "action-2:queued", "action-1:queued", "action-2:withdrawn"]);
    expect(receiptsOf(late).at(-1)).toBe("action-2:withdrawn");
  });

  it("confirms from the snapshot what was recorded while nobody watched", async () => {
    dispatch("action-1");
    say("u2", "two");
    expect(receiptsOf(await join(makeHub()))).toEqual(["action-1:confirmed"]);
  });

  it("says uncertain when the pane moves to another conversation", async () => {
    const hub: ConversationHub = makeHub();
    const socket: FakeSocket = await join(hub);
    dispatch("action-1");
    await hub.tick();
    key = "k2";
    clock += 10_000;
    await hub.tick();
    expect(receiptsOf(socket).at(-1)).toBe("action-1:uncertain");
  });

  it("says a /clear is confirmed when the same process moves to another conversation", async () => {
    const hub: ConversationHub = makeHub();
    const socket: FakeSocket = await join(hub);
    dispatch("action-1");
    receipts.clears("action-1", (await resolve() as { identity: { generation: string } }).identity.generation);
    await hub.tick();
    key = "k2";
    clock += 10_000;
    await hub.tick();
    expect(receiptsOf(socket).at(-1)).toBe("action-1:confirmed");
  });
});

describe("the flags on the live stream", () => {
  it.each(["write", "answer"])("sends a new snapshot when the %s flag changes", async (flag) => {
    const hub: ConversationHub = makeHub();
    const socket: FakeSocket = await join(hub);
    flags = { providers: { claude: { [flag]: true } } };
    clock += 10_000;
    await hub.tick();
    expect(texts(socket.messages)).toEqual(["snapshot:one", "snapshot:one"]);
    expect(epochOf(socket.messages[1])).not.toBe(epochOf(socket.messages[0]));
  });

  it.each([
    ["the master flag", { enabled: false }],
    ["the provider's read flag", { providers: { claude: { read: false } } }],
  ])("ends every socket and releases the watcher when %s goes off, with no more events", async (_name, off) => {
    const hub: ConversationHub = makeHub();
    const socket: FakeSocket = await join(hub);
    flags = off;
    say("u2", "two");
    await hub.tick();
    expect(texts(socket.messages)).toEqual(["snapshot:one", "error:conversation-disabled"]);
    expect(socket.closed).toHaveLength(1);
    expect(hub.watcherCount()).toBe(0);
    expect(closedStreams).toBe(1);
  });

  it("gives a client that connects while off nothing of the transcript", async () => {
    flags = { enabled: false };
    const socket: FakeSocket = await join(makeHub());
    expect(texts(socket.messages)).toEqual(["error:conversation-disabled"]);
  });

  it("refuses the upgrade to a request with a token", async () => {
    const upgrade = createConversationUpgrade(makeHub());
    const server: http.Server = http.createServer();
    server.on("upgrade", (request, socket, head) => upgrade.handle(request, socket, head, "inst"));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const client = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/`, {
      headers: { authorization: "Bearer anything" },
    });
    const status = await new Promise<number>((done) => {
      client.on("unexpected-response", (_request, response) => done(response.statusCode ?? 0));
      client.on("open", () => done(101));
      // The refused handshake also surfaces as an error.
      client.on("error", () => undefined);
    });
    expect(status).toBe(403);
    upgrade.server.close();
    server.close();
  });
});

describe("AC1: one watcher, the same events in order", () => {
  it("serves two real sockets a snapshot and then the same numbered events", async () => {
    const hub: ConversationHub = makeHub();
    const upgrade = createConversationUpgrade(hub);
    const server: http.Server = http.createServer();
    server.on("upgrade", (request, socket, head) => upgrade.handle(request, socket, head, "inst"));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws/conversation/inst`;

    const open = async (): Promise<{ client: WebSocket; received: ConversationMessage[] }> => {
      const client = new WebSocket(url);
      const received: ConversationMessage[] = [];
      client.on("message", (data) => received.push(JSON.parse(String(data)) as ConversationMessage));
      await new Promise((done) => client.once("open", done));
      return { client, received };
    };
    const arrived = async (client: WebSocket, received: ConversationMessage[], count: number): Promise<void> => {
      while (received.length < count) await new Promise((done) => client.once("message", done));
    };

    const first = await open();
    const second = await open();
    await hub.tick();
    await Promise.all([arrived(first.client, first.received, 1), arrived(second.client, second.received, 1)]);
    say("u2", "two");
    say("u3", "three");
    await hub.tick();
    await Promise.all([arrived(first.client, first.received, 3), arrived(second.client, second.received, 3)]);

    expect(texts(first.received)).toEqual(["snapshot:one", "1:two", "2:three"]);
    expect(second.received).toEqual(first.received);
    expect(epochOf(first.received[1])).toBe(epochOf(first.received[0]));
    expect(hub.watcherCount()).toBe(1);

    first.client.terminate();
    second.client.terminate();
    upgrade.server.close();
    server.close();
  });

  it("gives a late client a snapshot whose cursor continues with the others", async () => {
    const hub: ConversationHub = makeHub();
    const early: FakeSocket = await join(hub);
    say("u2", "two");
    await hub.tick();
    const late: FakeSocket = await join(hub);
    say("u3", "three");
    await hub.tick();

    expect(texts(late.messages)).toEqual(["snapshot:one,two", "2:three"]);
    expect(late.messages[0]).toMatchObject({ after: { seq: 1 } });
    expect(texts(early.messages)).toEqual(["snapshot:one", "1:two", "2:three"]);
  });
});

describe("AC2: slow clients and changed identities", () => {
  it("closes a client whose queue would pass 4 MiB and keeps serving the others", async () => {
    const hub: ConversationHub = makeHub();
    const slow: FakeSocket = await join(hub);
    const fine: FakeSocket = await join(hub);
    slow.bufferedAmount = 4 * 1024 * 1024;
    say("u2", "two");
    await hub.tick();
    say("u3", "three");
    await hub.tick();

    expect(slow.closed).toEqual([4009]);
    expect(texts(slow.messages)).toEqual(["snapshot:one"]);
    expect(texts(fine.messages)).toEqual(["snapshot:one", "1:two", "2:three"]);
  });

  it("sends a new epoch snapshot before anything of the new conversation", async () => {
    const hub: ConversationHub = makeHub();
    const socket: FakeSocket = await join(hub);
    key = "k2";
    writeFileSync(transcript, line("n1", "new"));
    clock += 2_000;
    await hub.tick();
    say("n2", "next");
    await hub.tick();

    expect(texts(socket.messages)).toEqual(["snapshot:one", "snapshot:new", "1:next"]);
    expect(epochOf(socket.messages[1])).not.toBe(epochOf(socket.messages[0]));
  });

  it("treats a truncated transcript as a new epoch", async () => {
    const hub: ConversationHub = makeHub();
    say("u2", "two");
    const socket: FakeSocket = await join(hub);
    writeFileSync(transcript, line("t1", "cut"));
    await hub.tick();

    expect(texts(socket.messages)).toEqual(["snapshot:one,two", "snapshot:cut"]);
    expect(epochOf(socket.messages[1])).not.toBe(epochOf(socket.messages[0]));
  });

  it("never takes a status from the transcript", async () => {
    const hub: ConversationHub = makeHub();
    const socket: FakeSocket = await join(hub);
    appendFileSync(transcript, `${JSON.stringify({ type: "system", subtype: "turn_duration", uuid: "d1", timestamp: "2026-12-14T10:00:01.000Z" })}\n`);
    say("u2", "two");
    await hub.tick();

    expect(texts(socket.messages)).toEqual(["snapshot:one", "1:two"]);
  });

  it("publishes an interruption read from the transcript", async () => {
    const hub: ConversationHub = makeHub();
    const socket: FakeSocket = await join(hub);
    say("u2", "[Request interrupted by user]");
    await hub.tick();

    const published = socket.messages.flatMap((message) => (message.type === "event" && message.event.kind === "status" ? [message.event.value] : []));
    expect(published).toEqual(["interrupted"]);
  });

  it("closes the socket when the new snapshot cannot be read, so old content goes stale", async () => {
    const hub: ConversationHub = makeHub();
    const socket: FakeSocket = await join(hub);
    key = "k2";
    failHistory = true;
    clock += 2_000;
    await hub.tick();

    expect(texts(socket.messages)).toEqual(["snapshot:one", "error:session-stale"]);
    expect(socket.closed).toEqual([1011]);
  });

  it("refuses a ninth client of one conversation", async () => {
    const hub: ConversationHub = makeHub();
    for (let index = 0; index < 8; index += 1) await join(hub);
    const ninth: FakeSocket = await join(hub);

    expect(ninth.closed).toEqual([4008]);
    expect(texts(ninth.messages)).toEqual(["error:too-many-clients"]);
  });
});

describe("AC3: the view comes from the source and closing releases", () => {
  it("serves the same content from a new hub, as after a restart", async () => {
    const before: FakeSocket = await join(makeHub());
    const after: FakeSocket = await join(makeHub());

    expect(texts(after.messages)).toEqual(texts(before.messages));
    expect(epochOf(after.messages[0])).not.toBe(epochOf(before.messages[0]));
  });

  it("tells the clients of a closed instance and drops its watcher", async () => {
    const hub: ConversationHub = makeHub();
    const socket: FakeSocket = await join(hub);
    instances = [];
    clock += 2_000;
    await hub.tick();

    expect(texts(socket.messages)).toEqual(["snapshot:one", "error:instance-not-found"]);
    expect(socket.messages[1]).toMatchObject({ error: { retryable: false } });
    expect(socket.closed).toEqual([4004]);
    expect(hub.watcherCount()).toBe(0);
  });
});

describe("AC4: cycles go back to the baseline", () => {
  it("holds no watcher and no descriptor after clean closes, killed sockets and an instance close", async () => {
    const descriptors = (): number => readdirSync("/dev/fd").length;
    const hub: ConversationHub = makeHub();
    const baseline: number = descriptors();
    for (let cycle = 0; cycle < 6; cycle += 1) {
      instances = [INSTANCE];
      const socket: FakeSocket = await join(hub);
      say(`c${cycle}`, `cycle ${cycle}`);
      await hub.tick();
      if (cycle % 3 === 0) socket.close(1000);
      else if (cycle % 3 === 1) socket.drop();
      else {
        instances = [];
      }
      clock += 2_000;
      await hub.tick();
      // Released 30 s after the last client left, not before.
      clock += 27_000;
      await hub.tick();
      if (cycle % 3 !== 2) expect(hub.watcherCount()).toBe(1);
      clock += 3_000;
      await hub.tick();
      expect(hub.watcherCount()).toBe(0);
    }
    expect(descriptors()).toBe(baseline);
    expect(closedStreams).toBe(6);
  });

  it("leaves no timer once the last watcher is released", async () => {
    vi.useFakeTimers();
    tickMs = 500;
    const hub: ConversationHub = makeHub();
    const socket: FakeSocket = await join(hub);
    expect(vi.getTimerCount()).toBe(1);
    socket.drop();
    clock += 30_000;
    await hub.tick();

    expect(hub.watcherCount()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });
});
