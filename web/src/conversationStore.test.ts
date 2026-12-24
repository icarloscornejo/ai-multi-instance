import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { conversationOutbox } from "./conversationOutbox";
import { conversationStore, createConversationStore, sensitiveActionsAllowed, watchWake,type ConversationIo, type ConversationSocket, type ConversationStore } from "./conversationStore";

const AT = "2026-03-02T12:00:00.000Z";
const supported = { support: "supported" };
const capabilities = Object.fromEntries(
  ["read", "send", "interrupt", "approvals", "questions", "attachments", "slashCommands", "plans", "subagents"].map((name) => [name, supported]),
);

const message = (eventId: string, text: string, extra: object = {}): object => ({
  conversationKey: "k-a",
  eventId,
  timestamp: AT,
  source: "transcript",
  kind: "message",
  role: "assistant",
  text,
  phase: "final",
  ...extra,
});

interface SnapshotOptions {
  events?: object[];
  seq?: number;
  epoch?: string;
  instanceId?: string;
  conversationKey?: string;
  before?: string | null;
}

const snapshot = ({ events = [message("e1", "one")], seq = 1, epoch = "p1", instanceId = "a", conversationKey = "k-a", before = null }: SnapshotOptions = {}): object => ({
  schemaVersion: 1,
  type: "snapshot",
  identity: { conversationKey, instanceId, provider: "claude", sessionId: "s", generation: "g", epoch },
  capabilities,
  status: "idle",
  events,
  before,
  after: { conversationKey, epoch, seq },
});

const delta = (seq: number, event: object, epoch = "p1"): object => ({ schemaVersion: 1, type: "event", epoch, seq, event });

const page = (events: object[], before: string | null = null, conversationKey = "k-a", epoch = "p1"): object => ({
  schemaVersion: 1,
  type: "page",
  conversationKey,
  epoch,
  events,
  before,
});

class FakeSocket implements ConversationSocket {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  closed = false;
  constructor(readonly path: string) {}
  send(body: object | string): void {
    this.onmessage?.({ data: typeof body === "string" ? body : JSON.stringify(body) });
  }
  drop(code = 1006): void {
    this.onclose?.({ code });
  }
  close(): void {
    this.closed = true;
  }
}

interface PageRequest {
  before: string;
  signal: AbortSignal;
  resolve: (body: unknown) => void;
  reject: (error: Error) => void;
}

function harness(instanceId = "a") {
  const sockets: FakeSocket[] = [];
  const requests: PageRequest[] = [];
  const io: ConversationIo = {
    openSocket: (path) => {
      const socket = new FakeSocket(path);
      sockets.push(socket);
      return socket;
    },
    fetchPage: (_id, before, signal) =>
      new Promise((resolve, reject) => {
        requests.push({ before, signal, resolve, reject });
      }),
  };
  const store: ConversationStore = createConversationStore(instanceId, io);
  return { store, sockets, requests, socket: (): FakeSocket => sockets[sockets.length - 1] };
}

const texts = (store: ConversationStore): string[] =>
  store.getState().events.map((event) => (event.kind === "message" ? event.text : event.kind));

function opened(options: SnapshotOptions = {}) {
  const made = harness();
  const unsubscribe = made.store.subscribe(() => {});
  made.socket().send(snapshot(options));
  return { ...made, unsubscribe };
}

const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("snapshot and deltas", () => {
  it("opens one socket for the instance, without a cursor, and holds the snapshot", () => {
    const { store, sockets } = opened({ before: "h1" });
    expect(sockets.map((socket) => socket.path)).toEqual(["/ws/conversation/a"]);
    const state = store.getState();
    expect(state.connection).toBe("live");
    expect(state.stale).toBe(false);
    expect(state.identity?.conversationKey).toBe("k-a");
    expect(state.capabilities?.read).toEqual(supported);
    expect(state.status).toBe("idle");
    expect(state.before).toBe("h1");
    expect(texts(store)).toEqual(["one"]);
  });

  it("appends deltas, replaces a partial by its final and follows status", () => {
    const { store, socket } = opened();
    socket().send(delta(2, message("e2", "tw", { itemId: "i", phase: "partial" })));
    socket().send(delta(3, message("e3", "two", { itemId: "i" })));
    socket().send(delta(4, message("e4", "late", { itemId: "i", phase: "partial" })));
    socket().send(delta(5, { conversationKey: "k-a", eventId: "e5", timestamp: AT, source: "hook", kind: "status", value: "running" }));
    expect(texts(store)).toEqual(["one", "two", "status"]);
    expect(store.getState().status).toBe("running");
  });

  it("keeps a transcript interruption as an event and leaves the session status alone", () => {
    const { store, socket } = opened();
    const status = (eventId: string, source: string, value: string): object => ({ conversationKey: "k-a", eventId, timestamp: AT, source, kind: "status", value });
    socket().send(delta(2, status("e2", "hook", "running")));
    socket().send(delta(3, status("e3", "transcript", "interrupted")));
    expect(store.getState().events.map((event) => event.eventId)).toContain("e3");
    expect(store.getState().status).toBe("running");
  });

  it("applies a duplicate once", () => {
    const { store, socket } = opened();
    socket().send(delta(2, message("e2", "two")));
    socket().send(delta(2, message("e2", "two")));
    socket().send(delta(3, message("e2", "two")));
    socket().send(delta(4, message("e3", "three")));
    expect(texts(store)).toEqual(["one", "two", "three"]);
  });

  it("forces a resync on a gap and stays stale until the snapshot", () => {
    const { store, sockets, socket } = opened();
    socket().send(delta(5, message("e5", "five")));
    expect(sockets).toHaveLength(2);
    expect(sockets[0].closed).toBe(true);
    expect(store.getState().stale).toBe(true);
    socket().send(delta(2, message("e2", "two")));
    expect(texts(store)).toEqual(["one"]);
    socket().send(snapshot({ events: [message("e5", "five")], seq: 5 }));
    expect(store.getState().stale).toBe(false);
    expect(texts(store)).toEqual(["five"]);
  });

  it("drops what belongs to another instance, conversation or epoch", () => {
    const { store, socket } = opened();
    socket().send(snapshot({ instanceId: "b", conversationKey: "k-b", events: [message("x", "other", { conversationKey: "k-b" })] }));
    socket().send(delta(2, message("x", "other", { conversationKey: "k-b" })));
    socket().send(delta(2, message("y", "old"), "p0"));
    expect(texts(store)).toEqual(["one"]);
    expect(store.getState().identity?.instanceId).toBe("a");
  });

  it("hands a receipt to the outbox", () => {
    // Another instance than the store's: nothing is posted, so no request leaves the test.
    const { socket } = opened();
    stubBrowser();
    void conversationOutbox.send("z", "k-z", { actionId: "action-store-1", text: "go", files: [] });
    socket().send({ schemaVersion: 1, type: "receipt", actionId: "action-store-1", state: "confirmed", eventId: "e9" });
    expect(conversationOutbox.get("k-z").sent).toEqual([]);
    vi.unstubAllGlobals();
  });

  it("tells the outbox the live conversation, and nothing while it is not live", () => {
    const connection = vi.spyOn(conversationOutbox, "connection");
    const { socket, unsubscribe } = opened();
    expect(connection).toHaveBeenLastCalledWith("a", { conversationKey: "k-a", events: expect.any(Array) });
    socket().drop();
    expect(connection).toHaveBeenLastCalledWith("a", undefined);
    unsubscribe();
    connection.mockRestore();
  });

  it("holds an error message and ignores unreadable frames", () => {
    const { store, sockets, socket } = opened();
    socket().send("not json");
    socket().send({ schemaVersion: 1, type: "error", error: { code: "source-missing", message: "No transcript", retryable: true } });
    expect(store.getState().error?.code).toBe("source-missing");
    expect(texts(store)).toEqual(["one"]);
    expect(sockets).toHaveLength(1);
  });
});

describe("what came as a live change", () => {
  const fresh = (store: ConversationStore): string[] => [...store.getState().fresh];

  it("marks live changes only, not a snapshot or a page", async () => {
    const { store, socket, requests } = opened({ before: "h1" });
    expect(fresh(store)).toEqual([]);
    socket().send(delta(2, message("e2", "two")));
    expect(fresh(store)).toEqual(["e2"]);
    void store.loadOlder();
    requests[0].resolve(page([message("e0", "zero")]));
    await settle();
    expect(texts(store)).toEqual(["zero", "one", "two"]);
    expect(fresh(store)).toEqual(["e2"]);
    // Also the one that keeps what was loaded.
    socket().send(snapshot({ events: [message("e1", "one"), message("e2", "two")], seq: 2 }));
    expect(fresh(store)).toEqual([]);
  });

  it("forgets them when the view is left", () => {
    const { store, socket, unsubscribe } = opened();
    socket().send(delta(2, message("e2", "two")));
    unsubscribe();
    expect(fresh(store)).toEqual([]);
  });
});

describe("connection", () => {
  it("drops the content and stays closed when the view is turned off", async () => {
    const { store, sockets, socket } = opened({ before: "h1" });
    socket().send({ schemaVersion: 1, type: "error", error: { code: "conversation-disabled", message: "Off", retryable: false } });
    socket().drop(4003);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(store.getState()).toMatchObject({ connection: "closed", before: null, events: [], error: { code: "conversation-disabled" } });
    expect(store.getState().identity).toBeUndefined();
    expect(sockets).toHaveLength(1);
  });

  it("keeps the content stale while reconnecting, until a snapshot arrives", async () => {
    const { store, sockets, socket } = opened();
    socket().drop();
    expect(store.getState()).toMatchObject({ connection: "reconnecting", stale: true });
    expect(texts(store)).toEqual(["one"]);
    await vi.advanceTimersByTimeAsync(250);
    expect(sockets).toHaveLength(2);
    expect(store.getState().stale).toBe(true);
    socket().send(snapshot({ events: [message("e1", "one"), message("e2", "two")], seq: 2 }));
    expect(store.getState()).toMatchObject({ connection: "live", stale: false });
    expect(texts(store)).toEqual(["one", "two"]);
  });

  it("backs off until a snapshot, not just an open, resets the delay", async () => {
    const { sockets, socket } = opened();
    socket().drop();
    await vi.advanceTimersByTimeAsync(250);
    socket().drop();
    await vi.advanceTimersByTimeAsync(250);
    expect(sockets).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(250);
    expect(sockets).toHaveLength(3);
    socket().send(snapshot());
    socket().drop();
    await vi.advanceTimersByTimeAsync(250);
    expect(sockets).toHaveLength(4);
  });

  it("stops retrying when the server has too many clients (4008)", async () => {
    const { store, sockets, socket } = opened();
    socket().drop(4008);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(1);
    expect(store.getState()).toMatchObject({ connection: "closed", stale: true });
  });

  it("stops retrying on an error marked not retryable", async () => {
    const { store, sockets, socket } = opened();
    socket().send({ schemaVersion: 1, type: "error", error: { code: "unsupported", message: "No", retryable: false } });
    socket().drop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(1);
    expect(store.getState().connection).toBe("closed");
  });

  it("retries again after a snapshot recovers from a fatal error", async () => {
    const { sockets, socket } = opened();
    socket().send({ schemaVersion: 1, type: "error", error: { code: "unsupported", message: "No", retryable: false } });
    socket().send(snapshot());
    socket().drop();
    await vi.advanceTimersByTimeAsync(250);
    expect(sockets).toHaveLength(2);
  });

  it("says why a first snapshot it cannot read left it empty", () => {
    const { store, socket } = harness();
    store.subscribe(() => {});
    socket().send({ schemaVersion: 1, type: "snapshot" });
    expect(store.getState().error?.code).toBe("invalid-payload");
  });

  it("folds a partial and its final that arrive in one snapshot", () => {
    const { store } = opened({ events: [message("e1", "tw", { itemId: "i", phase: "partial" }), message("e2", "two", { itemId: "i" })], seq: 2 });
    expect(texts(store)).toEqual(["two"]);
  });

  it("stops on a schema it cannot read", async () => {
    const { store, sockets, socket } = opened();
    socket().send({ schemaVersion: 2, type: "snapshot" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(1);
    expect(sockets[0].closed).toBe(true);
    expect(store.getState().error?.code).toBe("schema-incompatible");
    expect(store.getState().connection).toBe("closed");
  });
});

describe("older pages", () => {
  it("prepends a page without duplicates and moves the cursor", async () => {
    const { store, requests } = opened({ before: "h1" });
    void store.loadOlder();
    void store.loadOlder();
    expect(requests.map((request) => request.before)).toEqual(["h1"]);
    requests[0].resolve(page([message("e0", "zero"), message("e1", "one")], "h0"));
    await settle();
    expect(texts(store)).toEqual(["zero", "one"]);
    expect(store.getState()).toMatchObject({ before: "h0", loadingOlder: false });
  });

  it("keeps the loaded pages when a later snapshot of the same epoch overlaps them", async () => {
    const { store, requests, socket } = opened({ before: "h1" });
    void store.loadOlder();
    requests[0].resolve(page([message("e0", "zero")], null));
    await settle();
    socket().send(snapshot({ events: [message("e1", "one"), message("e2", "two")], seq: 2, before: "h1" }));
    expect(texts(store)).toEqual(["zero", "one", "two"]);
    expect(store.getState().before).toBeNull();
  });

  it("ignores a page in flight across a snapshot that replaced the content, and can ask again", async () => {
    const { store, requests, socket } = opened({ before: "h1" });
    void store.loadOlder();
    socket().send(snapshot({ events: [message("e9", "nine")], seq: 9, before: "h9" }));
    expect(requests[0].signal.aborted).toBe(true);
    requests[0].resolve(page([message("e0", "zero")], "h0"));
    await settle();
    expect(texts(store)).toEqual(["nine"]);
    expect(store.getState()).toMatchObject({ before: "h9", loadingOlder: false });
    void store.loadOlder();
    expect(requests[1].before).toBe("h9");
  });

  it("drops a page of another conversation or epoch, or a body that is not a page", async () => {
    const { store, requests } = opened({ before: "h1" });
    for (const body of [page([message("z", "zz", { conversationKey: "k-b" })], null, "k-b"), page([message("z", "zz")], null, "k-a", "p0"), snapshot(), { type: "page" }]) {
      void store.loadOlder();
      requests[requests.length - 1].resolve(body);
      await settle();
      expect(texts(store)).toEqual(["one"]);
      expect(store.getState()).toMatchObject({ before: "h1", loadingOlder: false });
    }
    expect(requests).toHaveLength(4);
  });

  it("can ask again after a failed request", async () => {
    const { store, requests } = opened({ before: "h1" });
    void store.loadOlder();
    requests[0].reject(new Error("offline"));
    await settle();
    expect(store.getState().loadingOlder).toBe(false);
    void store.loadOlder();
    expect(requests).toHaveLength(2);
  });

  it("asks for nothing while stale or at the start of history", () => {
    const stale = opened({ before: "h1" });
    stale.socket().drop();
    void stale.store.loadOlder();
    const start = opened();
    void start.store.loadOlder();
    expect([...stale.requests, ...start.requests]).toHaveLength(0);
  });
});

describe("lifecycle", () => {
  it("shares one socket among subscribers and closes it with the last one", async () => {
    const { store, sockets, requests, socket } = harness();
    const first = store.subscribe(() => {});
    const second = store.subscribe(() => {});
    expect(sockets).toHaveLength(1);
    socket().send(snapshot({ before: "h1" }));
    void store.loadOlder();
    first();
    expect(sockets[0].closed).toBe(false);
    second();
    expect(sockets[0].closed).toBe(true);
    expect(requests[0].signal.aborted).toBe(true);
    requests[0].resolve(page([message("e0", "zero")]));
    sockets[0].send(delta(2, message("e2", "late")));
    sockets[0].drop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(1);
    expect(texts(store)).toEqual(["one"]);
    expect(store.getState()).toMatchObject({ stale: true, loadingOlder: false });
  });

  it("cancels a pending retry on unmount", async () => {
    const { sockets, socket, unsubscribe } = opened();
    socket().drop();
    unsubscribe();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(1);
  });

  it("never mixes two instances across A, B, A", () => {
    const a = harness("a");
    const b = harness("b");
    const leaveA = a.store.subscribe(() => {});
    a.socket().send(snapshot());
    leaveA();
    const leaveB = b.store.subscribe(() => {});
    a.sockets[0].send(delta(2, message("e2", "late a")));
    b.socket().send(snapshot({ instanceId: "b", conversationKey: "k-b", events: [message("b1", "bee", { conversationKey: "k-b" })] }));
    leaveB();
    a.store.subscribe(() => {});
    expect(texts(a.store)).toEqual(["one"]);
    expect(texts(b.store)).toEqual(["bee"]);
    expect(a.store.getState().stale).toBe(true);
  });

  it("hands every consumer of one instance the same store", () => {
    expect(conversationStore("a")).toBe(conversationStore("a"));
    expect(conversationStore("a")).not.toBe(conversationStore("b"));
  });
});

describe("freshness, retry and history trouble", () => {
  const at = (time: string): void => {
    vi.setSystemTime(new Date(time));
  };

  it("dates the content when it first goes stale and clears it with the next snapshot", async () => {
    const { store, socket } = opened();
    expect(store.getState().freshAt).toBeUndefined();
    at("2000-01-01T10:00:00.000Z");
    socket().drop();
    at("2000-01-01T10:05:00.000Z");
    await vi.advanceTimersByTimeAsync(60_000);
    socket().drop();
    expect(store.getState().freshAt).toBe("2000-01-01T10:00:00.000Z");
    await vi.advanceTimersByTimeAsync(60_000);
    socket().send(snapshot());
    expect(store.getState().freshAt).toBeUndefined();
  });

  it("allows sensitive actions only on live, current content", () => {
    const { store, socket } = opened();
    expect(sensitiveActionsAllowed(store.getState())).toBe(true);
    socket().drop();
    expect(sensitiveActionsAllowed(store.getState())).toBe(false);
  });

  it("retries by opening one new socket, after a closed one too", async () => {
    const { store, sockets, socket } = opened();
    socket().drop(4008);
    expect(store.getState().connection).toBe("closed");
    store.retry();
    expect(sockets).toHaveLength(2);
    expect(store.getState()).toMatchObject({ connection: "connecting", stale: true, error: undefined });
    socket().send(snapshot());
    store.retry();
    expect(sockets[1].closed).toBe(true);
    expect(sensitiveActionsAllowed(store.getState())).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(3);
  });

  it("lets a retry clear the incomplete history flag", () => {
    const { store, socket } = harness();
    store.subscribe(() => {});
    socket().send({ ...snapshot(), incomplete: true });
    store.retry();
    socket().send(snapshot({ before: "h1" }));
    expect(store.getState()).toMatchObject({ incomplete: false, before: "h1" });
  });

  it("is connecting, not live, once the last watcher left", () => {
    const { store, unsubscribe } = opened();
    unsubscribe();
    expect(store.getState()).toMatchObject({ connection: "connecting", stale: true });
  });

  it("does not open anything when nobody is watching", () => {
    const { store, sockets } = harness();
    store.retry();
    expect(sockets).toHaveLength(0);
  });

  it("marks a page that changed nothing as failed, until a retry or a replaced content", async () => {
    const { store, requests, socket } = opened({ before: "h1" });
    for (const body of [{ type: "page" }, snapshot(), page([], null, "k-b")]) {
      void store.loadOlder();
      expect(store.getState().pageFailed).toBe(false);
      requests[requests.length - 1].resolve(body);
      await settle();
      expect(store.getState().pageFailed).toBe(true);
    }
    void store.loadOlder();
    requests[requests.length - 1].reject(new Error("offline"));
    await settle();
    expect(store.getState().pageFailed).toBe(true);
    socket().send(snapshot({ events: [message("e9", "nine")], seq: 9, before: "h9" }));
    expect(store.getState().pageFailed).toBe(false);
    void store.loadOlder();
    requests[requests.length - 1].reject(new Error("offline"));
    await settle();
    store.retry();
    expect(store.getState().pageFailed).toBe(false);
  });

  it("keeps the incomplete history flag with the cursor it describes", async () => {
    const { store, requests, socket } = opened({ before: "h1" });
    expect(store.getState().incomplete).toBe(false);
    void store.loadOlder();
    requests[0].resolve({ ...page([message("e0", "zero")], null), incomplete: true });
    await settle();
    expect(store.getState().incomplete).toBe(true);
    socket().send(snapshot({ events: [message("e1", "one")], before: "h1" }));
    expect(store.getState().incomplete).toBe(true);
    socket().send({ ...snapshot({ events: [message("e9", "nine")], seq: 9 }), incomplete: false });
    expect(store.getState().incomplete).toBe(false);
  });
});

describe("subagents", () => {
  const status = { conversationKey: "k-a", eventId: "s1", timestamp: AT, source: "hook", kind: "status", value: "completed", agentId: "a1" };

  it("leaves the conversation status alone for a subagent's status", () => {
    const { store, socket } = opened();
    socket().send(delta(2, status));
    expect(store.getState().status).toBe("idle");
  });

  it("keeps the messages of two agents that share an item id", () => {
    const { store, socket } = opened();
    socket().send(delta(2, message("e2", "from a1", { itemId: "i", agentId: "a1" })));
    socket().send(delta(3, message("e3", "from a2", { itemId: "i", agentId: "a2" })));
    expect(texts(store)).toEqual(["one", "from a1", "from a2"]);
  });
});

describe("waking up", () => {
  it("resyncs a watched conversation on wake and stops listening when nobody watches", () => {
    const sockets: FakeSocket[] = [];
    let wake: (() => void) | null = null;
    const store = createConversationStore("a", {
      openSocket: (path) => {
        const socket = new FakeSocket(path);
        sockets.push(socket);
        return socket;
      },
      fetchPage: () => new Promise(() => {}),
      onWake: (listener) => {
        wake = listener;
        return () => {
          wake = null;
        };
      },
    });
    const unsubscribe = store.subscribe(() => {});
    sockets[0].send(snapshot());
    wake!();
    expect(sockets.map((socket) => socket.closed)).toEqual([true, false]);
    expect(store.getState().stale).toBe(true);
    unsubscribe();
    expect(wake).toBeNull();
  });

  it("wakes after 15 s or more hidden and on a returning network, not after a short switch", () => {
    const page = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
    const network = new EventTarget();
    const woke = vi.fn();
    const stop = watchWake(page, network, woke);
    const hide = (milliseconds: number): void => {
      page.visibilityState = "hidden";
      page.dispatchEvent(new Event("visibilitychange"));
      vi.advanceTimersByTime(milliseconds);
      page.visibilityState = "visible";
      page.dispatchEvent(new Event("visibilitychange"));
    };
    hide(14_000);
    expect(woke).toHaveBeenCalledTimes(0);
    hide(15_000);
    expect(woke).toHaveBeenCalledTimes(1);
    network.dispatchEvent(new Event("online"));
    expect(woke).toHaveBeenCalledTimes(2);
    network.dispatchEvent(new Event("offline"));
    expect(woke).toHaveBeenCalledTimes(3);
    stop();
    network.dispatchEvent(new Event("online"));
    expect(woke).toHaveBeenCalledTimes(3);
  });
});

describe("kept while a message waits", () => {
  it("opens a socket with no panel, closes it once delivered, and reopens a closed store for a new one", async () => {
    const sockets: FakeSocket[] = stubBrowser();
    void conversationOutbox.send("kept", "k-kept", { actionId: "action-kept-1", text: "go", files: [] });
    expect(sockets.map((socket) => socket.path)).toEqual(["ws://mi.test/ws/conversation/kept"]);
    sockets[0].drop(4008);
    const store: ConversationStore = conversationStore("kept");
    expect(store.getState().connection).toBe("closed");
    // Opening the view is no longer the first subscriber, and still reconnects.
    const unsubscribe = store.subscribe(() => {});
    expect(sockets).toHaveLength(2);
    sockets[1].send({ schemaVersion: 1, type: "receipt", actionId: "action-kept-1", state: "confirmed", eventId: "e1" });
    expect(sockets[1].closed).toBe(false);
    unsubscribe();
    expect(sockets[1].closed).toBe(true);
    vi.unstubAllGlobals();
  });
});

function stubBrowser(): FakeSocket[] {
  const sockets: FakeSocket[] = [];
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  vi.stubGlobal("window", Object.assign(new EventTarget(), { location: { protocol: "http:", host: "mi.test" } }));
  vi.stubGlobal(
    "WebSocket",
    class extends FakeSocket {
      constructor(path: string) {
        super(path);
        sockets.push(this);
      }
    },
  );
  return sockets;
}
