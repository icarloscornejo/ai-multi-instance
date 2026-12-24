// The web's one copy of each conversation: every surface showing an instance reads the same store
// (docs/mi-3.0/adr-002-transport-and-resources.md).
import { useSyncExternalStore } from "react";
import { parseConversationMessage } from "../../server/src/conversationContract";
import { CONVERSATION_DISABLED } from "../../server/src/conversationFlags";
import { addEvent } from "../../server/src/conversationReducer";
import { api } from "./api";
import { conversationOutbox } from "./conversationOutbox";
import { retryDelayMs } from "./retry";
import type {
  ConversationCapabilities,
  ConversationError,
  ConversationEvent,
  ConversationIdentity,
  ConversationMessage,
  ConversationStatus,
} from "./types";

// ADR-002: the server has too many clients of this conversation; reconnecting would not help.
const TOO_MANY_CLIENTS = 4008;

export interface ConversationState {
  identity?: ConversationIdentity;
  capabilities?: ConversationCapabilities;
  status: ConversationStatus;
  events: ConversationEvent[];
  // Where older history starts, null at its beginning.
  before: string | null;
  seq: number;
  connection: "connecting" | "live" | "reconnecting" | "closed";
  // The content may be behind the server's: true from a drop or a gap until the next snapshot.
  stale: boolean;
  // When stale content was last known current.
  freshAt?: string;
  error?: ConversationError;
  // History older than `before` cannot be read.
  incomplete: boolean;
  loadingOlder: boolean;
  // The last older page asked for brought nothing: asking again is up to the person.
  pageFailed: boolean;
  // Counts the times the content was replaced: a page asked before that no longer fits it.
  generation: number;
  // The events that came as live changes: only what they draw may be animated.
  fresh: ReadonlySet<string>;
}

export interface ConversationSocket {
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number }) => void) | null;
  close(): void;
}

export interface ConversationIo {
  openSocket(path: string): ConversationSocket;
  fetchPage(instanceId: string, before: string, signal: AbortSignal): Promise<unknown>;
  // Calls back when a socket may be dead without having said so. Returns the way to stop.
  onWake?(listener: () => void): () => void;
}

// Under the server's heartbeat (15 s) a hidden page cannot have been dropped yet.
const WAKE_AFTER_HIDDEN_MS = 15_000;

export function watchWake(
  page: EventTarget & { readonly visibilityState: DocumentVisibilityState },
  network: EventTarget,
  listener: () => void,
): () => void {
  let hiddenAt: number | undefined;
  const visibility = (): void => {
    if (page.visibilityState !== "visible") {
      hiddenAt ??= Date.now();
      return;
    }
    const slept: boolean = hiddenAt !== undefined && Date.now() - hiddenAt >= WAKE_AFTER_HIDDEN_MS;
    hiddenAt = undefined;
    if (slept) listener();
  };
  page.addEventListener("visibilitychange", visibility);
  network.addEventListener("online", listener);
  // A socket can stay silent after the network is gone: dropping it says so at once.
  network.addEventListener("offline", listener);
  return () => {
    page.removeEventListener("visibilitychange", visibility);
    network.removeEventListener("online", listener);
    network.removeEventListener("offline", listener);
  };
}

export interface ConversationStore {
  subscribe(listener: () => void): () => void;
  getState(): ConversationState;
  loadOlder(): Promise<void>;
  // Asks the server for the content again. It only reads.
  retry(): void;
}

// Whatever changes the session (sending, approving) asks this first.
export function sensitiveActionsAllowed({ connection, stale }: ConversationState): boolean {
  return connection === "live" && !stale;
}

// Stale content keeps the time it was first left behind.
function outdated(state: ConversationState): Pick<ConversationState, "stale" | "freshAt"> {
  return { stale: true, freshAt: state.stale ? state.freshAt : new Date().toISOString() };
}

const EMPTY: ConversationState = {
  status: "unknown",
  events: [],
  before: null,
  seq: 0,
  connection: "connecting",
  stale: false,
  incomplete: false,
  loadingOlder: false,
  pageFailed: false,
  generation: 0,
  fresh: new Set(),
};

type Message<T extends ConversationMessage["type"]> = Extract<ConversationMessage, { type: T }>;

// `replace`: nothing already loaded is kept.
function applySnapshot(state: ConversationState, snapshot: Message<"snapshot">, replace: boolean): ConversationState {
  const { identity } = snapshot;
  // The server's ring can hold a partial and its final: fold them as live deltas are.
  const events: ConversationEvent[] = snapshot.events.reduce(addEvent, []);
  const same: boolean = state.identity?.conversationKey === identity.conversationKey && state.identity.epoch === identity.epoch;
  // A snapshot also arrives on a capability change: the older pages already loaded stay in front.
  const overlap: number = same && !replace ? state.events.findIndex((held) => held.eventId === events[0]?.eventId) : -1;
  return {
    ...state,
    identity,
    capabilities: snapshot.capabilities,
    status: snapshot.status,
    events: overlap < 0 ? events : [...state.events.slice(0, overlap), ...events],
    fresh: EMPTY.fresh,
    before: overlap < 0 ? snapshot.before : state.before,
    seq: snapshot.after.seq,
    connection: "live",
    stale: false,
    freshAt: undefined,
    error: undefined,
    incomplete: overlap < 0 ? (snapshot.incomplete ?? false) : state.incomplete,
    pageFailed: overlap < 0 ? false : state.pageFailed,
    generation: overlap < 0 ? state.generation + 1 : state.generation,
  };
}

// "gap": a change was lost, and only a new snapshot brings the content back.
function applyDelta(state: ConversationState, delta: Message<"event">): ConversationState | "gap" {
  const { identity } = state;
  if (identity === undefined || state.stale) return state;
  if (delta.epoch !== identity.epoch || delta.event.conversationKey !== identity.conversationKey) return state;
  if (delta.seq <= state.seq) return state;
  if (delta.seq > state.seq + 1) return "gap";
  return {
    ...state,
    seq: delta.seq,
    // A transcript says how a turn ended, never what the session does now: only runtime evidence does.
    status:
      delta.event.kind === "status" && delta.event.source !== "transcript" && delta.event.agentId === undefined
        ? delta.event.value
        : state.status,
    events: addEvent(state.events, delta.event),
    fresh: new Set(state.fresh).add(delta.event.eventId),
  };
}

function applyPage(state: ConversationState, page: Message<"page">): ConversationState {
  if (state.identity?.conversationKey !== page.conversationKey || state.identity.epoch !== page.epoch) return state;
  return {
    ...state,
    events: [...page.events, ...state.events].reduce(addEvent, []),
    before: page.before,
    incomplete: page.incomplete ?? false,
  };
}

export function createConversationStore(instanceId: string, io: ConversationIo): ConversationStore {
  let state: ConversationState = EMPTY;
  const listeners = new Set<() => void>();
  let socket: ConversationSocket | null = null;
  let retryId: ReturnType<typeof setTimeout> | undefined;
  let attempt: number = 0;
  let fatal: boolean = false;
  // Set by a retry over incomplete history: only a whole new content can complete it.
  let replace: boolean = false;
  let pageAbort: AbortController | null = null;

  const set = (next: ConversationState): void => {
    if (next === state) return;
    state = next;
    // The outbox sends only into a live conversation, with or without a view.
    conversationOutbox.connection(
      instanceId,
      sensitiveActionsAllowed(state) && state.identity !== undefined
        ? { conversationKey: state.identity.conversationKey, events: state.events }
        : undefined,
    );
    for (const listener of listeners) listener();
  };

  const cancelPage = (): void => {
    pageAbort?.abort();
    pageAbort = null;
    set({ ...state, loadingOlder: false });
  };

  const detach = (): void => {
    if (socket === null) return;
    socket.onmessage = null;
    socket.onclose = null;
    socket.close();
    socket = null;
  };

  const lost = (code: number): void => {
    detach();
    if (fatal || code === TOO_MANY_CLIENTS) {
      set({ ...state, ...outdated(state), connection: "closed" });
      return;
    }
    set({ ...state, ...outdated(state), connection: "reconnecting" });
    retryId = setTimeout(connect, retryDelayMs(attempt++));
  };

  const receive = (data: unknown): void => {
    if (typeof data !== "string") return;
    const parsed = parseConversationMessage(data);
    if (!parsed.ok) {
      // Anything else unreadable is skipped: a lost change shows up as a gap. Waiting for a
      // snapshot, there is no gap to see, so the reason is kept.
      if (parsed.error.code !== "schema-incompatible") {
        if (state.identity === undefined || state.stale) set({ ...state, error: parsed.error });
        return;
      }
      fatal = true;
      set({ ...state, error: parsed.error });
      lost(0);
      return;
    }
    const { message } = parsed;
    if (message.type === "snapshot") {
      if (message.identity.instanceId !== instanceId) return;
      attempt = 0;
      fatal = false;
      const generation: number = state.generation;
      set(applySnapshot(state, message, replace));
      replace = false;
      if (state.generation !== generation) cancelPage();
    } else if (message.type === "event") {
      const next = applyDelta(state, message);
      if (next !== "gap") {
        set(next);
        return;
      }
      set({ ...state, ...outdated(state), connection: "reconnecting" });
      detach();
      connect();
    } else if (message.type === "error") {
      fatal = !message.error.retryable;
      if (message.error.code === CONVERSATION_DISABLED) {
        // Turned off: none of what was read is kept.
        cancelPage();
        set({ ...EMPTY, generation: state.generation + 1, error: message.error });
        return;
      }
      set({ ...state, error: message.error });
    } else if (message.type === "receipt") {
      conversationOutbox.receipt(message);
    }
    // Pages only come over HTTP.
  };

  function connect(): void {
    const opened: ConversationSocket = io.openSocket(`/ws/conversation/${instanceId}`);
    socket = opened;
    opened.onmessage = (event) => receive(event.data);
    opened.onclose = (event) => lost(event.code);
  }

  let unwake: (() => void) | undefined;

  const stop = (): void => {
    unwake?.();
    clearTimeout(retryId);
    detach();
    cancelPage();
    set({ ...state, ...outdated(state), connection: "connecting", fresh: EMPTY.fresh });
  };

  const store: ConversationStore = {
    getState: () => state,
    retry() {
      if (listeners.size === 0) return;
      clearTimeout(retryId);
      detach();
      cancelPage();
      attempt = 0;
      fatal = false;
      replace = state.incomplete;
      set({ ...state, ...outdated(state), connection: "connecting", error: undefined, pageFailed: false });
      connect();
    },
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) {
        attempt = 0;
        fatal = false;
        set({ ...state, connection: "connecting", error: undefined });
        connect();
        unwake = io.onWake?.(() => store.retry());
      }
      // A kept subscription means a view may not be the first: opening it still reconnects.
      else if (state.connection === "closed") store.retry();
      return () => {
        if (listeners.delete(listener) && listeners.size === 0) stop();
      };
    },
    async loadOlder() {
      const { before, generation } = state;
      if (before === null || state.stale || state.loadingOlder) return;
      const abort = new AbortController();
      pageAbort = abort;
      set({ ...state, loadingOlder: true, pageFailed: false });
      // The cursor stays on a failure: asking again is the retry.
      const failed = (): void => {
        if (!abort.signal.aborted && state.generation === generation && state.before === before) {
          set({ ...state, pageFailed: true });
        }
      };
      try {
        const body: unknown = await io.fetchPage(instanceId, before, abort.signal);
        const parsed = parseConversationMessage(JSON.stringify(body));
        if (abort.signal.aborted || state.generation !== generation || state.before !== before) return;
        const next: ConversationState = parsed.ok && parsed.message.type === "page" ? applyPage(state, parsed.message) : state;
        if (next === state) failed();
        else set(next);
      } catch {
        failed();
      } finally {
        if (pageAbort === abort) {
          pageAbort = null;
          set({ ...state, loadingOlder: false });
        }
      }
    },
  };
  return store;
}

const browserIo: ConversationIo = {
  // The DOM's handlers take a full MessageEvent; the store only reads `data` and `code`.
  openSocket: (path) =>
    new WebSocket(`${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}${path}`) as ConversationSocket,
  fetchPage: (instanceId, before, signal) => api.getConversationPage(instanceId, before, signal),
  onWake: (listener) => watchWake(document, window, listener),
};

// ponytail: stores live as long as the page and keep what they loaded; evict when that weighs.
const stores = new Map<string, ConversationStore>();

export function conversationStore(instanceId: string): ConversationStore {
  let store: ConversationStore | undefined = stores.get(instanceId);
  if (store === undefined) {
    store = createConversationStore(instanceId, browserIo);
    stores.set(instanceId, store);
  }
  return store;
}

// Content that cannot be drawn is dropped, so the next look starts from the server.
export function forgetConversation(instanceId: string): void {
  // Released first, or the old store would stay open beside the new one.
  release(instanceId);
  stores.delete(instanceId);
}

// The instances subscribed only so their waiting messages can go, with no view open.
const kept = new Map<string, () => void>();

function release(instanceId: string): void {
  const unsubscribe: (() => void) | undefined = kept.get(instanceId);
  kept.delete(instanceId);
  unsubscribe?.();
}

conversationOutbox.subscribe(() => {
  const pending = new Set<string>(conversationOutbox.pendingInstances());
  for (const instanceId of pending) {
    if (kept.has(instanceId)) continue;
    // In the map before subscribing, which notifies at once.
    kept.set(instanceId, () => {});
    kept.set(instanceId, conversationStore(instanceId).subscribe(() => {}));
  }
  for (const instanceId of kept.keys()) if (!pending.has(instanceId)) release(instanceId);
});

export function useConversation(instanceId: string): ConversationState {
  const store: ConversationStore = conversationStore(instanceId);
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}
