import { describe, expect, it } from "vitest";
import { CONVERSATION_CAPABILITY_NAMES, type ConversationCapabilities } from "../../server/src/conversationContract";
import type { ConversationState } from "./conversationStore";
import {
  canCompose,
  conversationView,
  planCount,
  heldRows,
  sendBlocked,
  sendsOnEnter,
  stopResult,
  turnRunning,
  type ConversationView,
} from "./conversationView";
import type { Outgoing } from "./conversationOutbox";
import { eachRow } from "../../test-support/eachRow";

const capabilities = (over: Partial<ConversationCapabilities> = {}): ConversationCapabilities => ({
  ...(Object.fromEntries(CONVERSATION_CAPABILITY_NAMES.map((name) => [name, { support: "supported" }])) as ConversationCapabilities),
  ...over,
});

const envelope = { conversationKey: "k", timestamp: "2000-01-01T00:00:00.000Z" };
const loaded: ConversationState = {
  identity: { conversationKey: "k", instanceId: "a", provider: "claude", sessionId: "s", generation: "g", epoch: "p" },
  capabilities: capabilities(),
  status: "idle",
  events: [{ ...envelope, eventId: "e1", source: "transcript", kind: "message", role: "user", text: "hi", phase: "final" }],
  before: null,
  incomplete: false,
  pageFailed: false,
  fresh: new Set(),
  seq: 1,
  connection: "live",
  stale: false,
  loadingOlder: false,
  generation: 1,
};
const nothing: ConversationState = { ...loaded, identity: undefined, capabilities: undefined, events: [], connection: "connecting" };
const view = (over: Partial<ConversationState>, base: ConversationState = loaded): ConversationView =>
  conversationView({ ...base, ...over }, () => "10:00");

const failed = { code: "boom", message: "The transcript is unreadable", retryable: true };

describe("conversationView", () => {
  it("shows the thread alone when everything works", () => {
    expect(view({})).toEqual({ thread: true });
  });

  it("is loading before the first snapshot", () => {
    expect(view({}, nothing)).toEqual({ thread: false, loading: true });
  });

  it("offers Retry and the terminal when it could not load", () => {
    expect(view({ error: failed }, nothing)).toEqual({
      thread: false,
      notice: { title: "Could not load the conversation", detail: failed.message, warn: true, retry: true, terminal: true },
    });
    expect(view({ connection: "closed" }, nothing).notice).toMatchObject({ retry: true, terminal: true });
  });

  it("does not stay loading once the socket dropped before the first snapshot", () => {
    expect(view({ connection: "reconnecting" }, nothing).notice).toMatchObject({ retry: true, terminal: true });
  });

  it("shows a server error while stale, and keeps incomplete history out of the empty state", () => {
    expect(view({ stale: true, connection: "reconnecting", error: failed }).notice).toMatchObject({
      title: "Reconnecting…",
      detail: `Showing the last content received. ${failed.message}`,
      retry: true,
      terminal: true,
    });
    expect(view({ events: [], incomplete: true })).toEqual({ thread: true });
  });

  it("tells a <row> source apart, with the terminal only (every row)", () => eachRow([
    ["unavailable", "Conversation is not available for this session"],
    ["unknown", "Waiting for conversation"],
  ] as const, (support, title) => {
    expect(view({ capabilities: capabilities({ read: { support, reason: "why" } }) })).toEqual({
      thread: false,
      notice: { title, detail: "why", terminal: true },
    });
  }));

  it("says when stale content was last current, however it is stale", () => {
    const stale = { stale: true, freshAt: "2000-01-01T10:00:00.000Z" };
    const detail = "Showing the last content received. Last up to date at 10:00.";
    expect(view({ ...stale, connection: "connecting" }).notice).toEqual({ title: "Updating…", detail });
    expect(view({ ...stale, connection: "reconnecting" }).notice).toEqual({ title: "Reconnecting…", detail, warn: true, busy: true });
    expect(view({ ...stale, connection: "closed", error: failed }).notice).toMatchObject({
      title: "Disconnected",
      detail: `${detail} ${failed.message}`,
      retry: true,
      terminal: true,
    });
    expect(view({ ...stale, connection: "reconnecting" }).thread).toBe(true);
  });

  it("keeps the content under a server error", () => {
    expect(view({ error: failed })).toMatchObject({ thread: true, notice: { detail: failed.message, retry: true, terminal: true } });
  });

  it("is empty with no message to show, even when only status arrived or sending is off", () => {
    const status: ConversationState["events"] = [{ ...envelope, eventId: "s1", source: "hook", kind: "status", value: "idle" }];
    const off = capabilities({ send: { support: "unavailable", reason: "why" } });
    for (const over of [{ events: [] }, { events: status }, { events: [], capabilities: off }]) {
      expect(view(over)).toMatchObject({ thread: false, notice: { title: "No messages yet", terminal: true } });
    }
    expect(view({ events: [], before: "h1" })).toEqual({ thread: true });
  });

  it("welcomes an empty conversation that has a box, with no terminal", () => {
    const guarded = capabilities({ send: { support: "supported", delivery: "guarded-terminal" } });
    expect(view({ events: [], capabilities: guarded })).toEqual({
      thread: false,
      notice: { title: "New conversation", detail: "Write a message below to start.", welcome: true },
    });
  });

  it("says why a session is read-only and keeps the thread", () => {
    expect(view({ capabilities: capabilities({ send: { support: "unavailable", reason: "No confirmation" } }) })).toEqual({
      thread: true,
      notice: { title: "Conversation is read-only for this session", detail: "No confirmation", terminal: true },
    });
  });

  it("replaces the notice of a <row> wait with one that leads to the terminal (every row)", () => eachRow([
    ["pending", "Waiting for your answer", "Answer it in the terminal.", true],
    ["possible", "The agent may be waiting for you", "MI cannot confirm it. Check the terminal.", false],
  ] as const, (wait, title, detail, warn) => {
    expect(conversationView(loaded, () => "10:00", wait)).toEqual({
      thread: true,
      notice: { title, detail, terminal: true, focusTerminal: true, ...(warn && { warn }) },
    });
  }));

  it("keeps Retry of the notice the wait replaces", () => {
    expect(conversationView({ ...loaded, error: failed }, () => "10:00", "pending").notice).toMatchObject({ retry: true });
  });
});

describe("sending", () => {
  const guarded = capabilities({ send: { support: "supported", delivery: "guarded-terminal" } });

  it("has a send box only where the server types into the terminal", () => {
    expect(canCompose({ ...loaded, capabilities: guarded })).toBe(true);
    expect(canCompose({ ...loaded, capabilities: capabilities({ send: { support: "unavailable", reason: "why" } }) })).toBe(false);
    expect(canCompose(loaded)).toBe(false);
    expect(canCompose(nothing)).toBe(false);
  });

  it("is off while <row> (every row)", () => eachRow([
    ["the state is not known", { status: "unknown" }, undefined],
    ["a request may be waiting", {}, "possible"],
  ] as const, (_name, over, wait) => {
    expect(sendBlocked({ ...loaded, ...over }, wait)).toEqual(expect.any(String));
  }));

  it("is on while <row>, the message waits or is queued (every row)", () => eachRow([
    ["the agent is idle", {}],
    ["a turn is running", { status: "running" }],
    ["the content is stale", { stale: true, status: "unknown" }],
    ["the socket is down", { connection: "reconnecting", status: "unknown" }],
  ] as const, (_name, over) => {
    expect(sendBlocked({ ...loaded, ...over }, undefined)).toBeUndefined();
  }));

  const row = (phase: Outgoing["phase"], extra: Partial<Outgoing> = {}): Outgoing => ({
    actionId: phase,
    instanceId: "a",
    text: phase,
    files: [],
    phase,
    ...extra,
  });

  it("holds above the box what has not been typed, only when it would wait", () => {
    const plain: Outgoing[] = [row("sending"), row("sent")];
    expect(heldRows(plain, loaded)).toEqual([]);
    expect(heldRows(plain, { ...loaded, status: "running" }).map((each) => each.phase)).toEqual(["sending"]);
    expect(heldRows(plain, { ...loaded, stale: true }).map((each) => each.phase)).toEqual(["sending"]);
    const queued: Outgoing[] = [row("queued"), row("queued", { actionId: "hidden", eventId: "e" }), row("waiting"), row("failed")];
    expect(heldRows(queued, loaded).map((each) => each.actionId)).toEqual(["queued", "waiting"]);
    expect(heldRows([row("waiting", { detail: "busy" })], loaded)).toHaveLength(1);
  });

  const receipt = (state: string, error?: object): object => ({
    schemaVersion: 1,
    type: "receipt",
    actionId: "action-000001",
    state,
    ...(error && { error }),
  });

  it("calls a stop confirmed only when the server says so", () => {
    expect(stopResult(receipt("confirmed"))).toBeUndefined();
    expect(stopResult(receipt("failed", { code: "stop-not-running", message: "Nothing was running.", retryable: true }))).toEqual({
      refused: true,
      title: "Not stopped",
      detail: "Nothing was running.",
    });
    for (const answer of [receipt("uncertain"), receipt("dispatched"), undefined]) {
      expect(stopResult(answer)).toEqual({ refused: false,title: "MI could not confirm the stop", detail: "Check the terminal." });
    }
  });
});

describe("turnRunning", () => {
  it("is <row> (every row)", () => eachRow([
    ["on while the status says running", { status: "running" }, undefined, undefined, true],
    ["on for a tool after an answered approval", { status: "waiting" }, undefined, "t", true],
    ["off while an approval is waiting", { status: "waiting" }, "pending", "t", false],
    ["off with no turn behind a waiting status", { status: "waiting" }, undefined, undefined, false],
    ["off when idle", { status: "idle" }, undefined, "t", false],
    ["off while disconnected", { status: "running", connection: "reconnecting" }, undefined, "t", false],
  ] as const, (_name, over, wait, turn, expected) => {
    expect(turnRunning({ ...loaded, ...over }, wait, turn)).toBe(expected);
  }));
});

describe("planCount", () => {
  const plan = (eventId: string, states: ("completed" | "pending")[], agentId?: string): ConversationState["events"][number] => ({
    ...envelope,
    eventId,
    source: "transcript",
    kind: "plan",
    itemId: "p",
    items: states.map((state) => ({ text: "step", state })),
    ...(agentId !== undefined && { agentId }),
  });
  const prompt = loaded.events[0];

  it("counts the last main thread plan of this turn", () => {
    expect(planCount([prompt, plan("a", ["pending"]), plan("b", ["completed", "pending"]), plan("c", ["completed"], "sub")])).toEqual({
      done: 1,
      total: 2,
    });
  });

  it("has none for <row> (every row)", () => eachRow([
    ["a plan of an earlier turn", [plan("a", ["completed"]), { ...prompt, eventId: "u2" }]],
    ["no plan", [prompt]],
    ["an empty plan", [prompt, plan("a", [])]],
  ], (_name, events) => {
    expect(planCount(events)).toBeUndefined();
  }));
});

describe("sendsOnEnter", () => {
  const press = (over: object = {}) => ({
    key: "Enter",
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    isComposing: false,
    keyCode: 13,
    ...over,
  });

  it("is a plain Enter on a keyboard", () => {
    expect(sendsOnEnter(press(), false)).toBe(true);
  });

  it("is not with <row> (every row)", () => eachRow([
    ["Shift", { shiftKey: true }],
    ["Ctrl", { ctrlKey: true }],
    ["Cmd", { metaKey: true }],
    ["Alt", { altKey: true }],
    ["an IME composition", { isComposing: true }],
    ["the Enter that ends a composition in Safari", { keyCode: 229 }],
    ["another key", { key: "a" }],
  ], (_name, over) => {
    expect(sendsOnEnter(press(over), false)).toBe(false);
  }));

  it("is never on a touch screen, where Send sends", () => {
    expect(sendsOnEnter(press(), true)).toBe(false);
  });
});

it("shows the thread, not the empty notice, while a message is on its way", () => {
  expect(conversationView({ ...loaded, events: [] }, () => "10:00", undefined, true)).toEqual({ thread: true });
  expect(conversationView({ ...loaded, events: [], error: failed }, () => "10:00", undefined, true).thread).toBe(true);
});
