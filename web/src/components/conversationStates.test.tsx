// The real panel on the small DOM of test-support, a fake socket and a fake clock.
import { animations, elements, fakeDocument, type FakeElement } from "../../../test-support/fakeDom";
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONVERSATION_CAPABILITY_NAMES } from "../../../server/src/conversationContract";
import { ConversationBoundary } from "./ConversationBoundary";
import { ConversationPanel } from "./ConversationPanel";

const NOW = "2026-03-02T12:00:00.000Z";
const at = (seconds: number): string => new Date(Date.parse(NOW) + seconds * 1000).toISOString();
const CONTINUE = "Continue from where you were interrupted, with the same context.";
const WARNING = "MI could not confirm the stop";

class Socket {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor(readonly url: string) {
    sockets.push(this);
  }
  close(): void {}
}

interface Call {
  body: Record<string, unknown>;
  answer(body: unknown): Promise<void>;
  fail(): Promise<void>;
}

let sockets: Socket[];
let stops: Call[];
let sends: Call[];
let requests: unknown[];
let page: unknown;
let roots: { root: Root; box: FakeElement }[];

const reply = (body: unknown): unknown => ({ ok: true, status: 200, json: async () => body });
const flush = (ms = 0): Promise<void> => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

function fakeFetch(url: string, options: { body?: string } = {}): Promise<unknown> {
  if (url.endsWith("/requests")) return Promise.resolve(reply(requests));
  if (url.includes("?before=")) return Promise.resolve(reply(page));
  const list: Call[] = url.endsWith("/stop") ? stops : sends;
  return new Promise((resolve, reject) => {
    list.push({
      body: JSON.parse(options.body ?? "{}") as Record<string, unknown>,
      answer: async (body) => {
        resolve(reply(body));
        await flush();
      },
      fail: async () => {
        reject(new Error("offline"));
        await flush();
      },
    });
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW));
  sockets = [];
  stops = [];
  sends = [];
  requests = [];
  page = undefined;
  roots = [];
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("fetch", fakeFetch);
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) });
  animations.length = 0;
  fakeDocument.visibilityState = "visible";
});

afterEach(async () => {
  for (const { root, box } of roots) {
    await act(async () => root.unmount());
    fakeDocument.body.removeChild(box);
  }
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type Props = ComponentProps<typeof ConversationPanel>;

async function mount(instanceId: string, extra: Partial<Props> = {}) {
  const box: FakeElement = fakeDocument.body.appendChild(fakeDocument.createElement("div"));
  const root: Root = createRoot(box as unknown as Element);
  roots.push({ root, box });
  let props: Props = { instanceId, onOpenTerminal: () => {}, onDisabled: () => {}, ...extra };
  const draw = (): Promise<void> => act(async () => root.render(createElement(ConversationPanel, props)));
  await draw();
  const all = (): FakeElement[] => elements(box);
  const named = (name: string): FakeElement[] =>
    all().filter((each) => each.tagName === "BUTTON" && (each.getAttribute("aria-label") ?? each.textContent) === name);
  const reactProps = (node: FakeElement): Record<string, (event: unknown) => void> & { disabled?: boolean } => {
    const key: string = Object.keys(node).find((each) => each.startsWith("__reactProps$"))!;
    return (node as unknown as Record<string, never>)[key];
  };
  return {
    text: (): string => box.textContent,
    all,
    named,
    update: async (next: Partial<Props>): Promise<void> => {
      props = { ...props, ...next };
      await draw();
    },
    disabled: (name: string): boolean => reactProps(named(name)[0]).disabled === true,
    press: async (name: string, times = 1): Promise<void> => {
      const node: FakeElement | undefined = named(name)[0];
      expect(node, `button ${name}`).toBeDefined();
      const { onClick, disabled } = reactProps(node);
      expect(disabled, `button ${name} is on`).not.toBe(true);
      await act(async () => {
        for (let count = 0; count < times; count += 1) onClick({ currentTarget: node });
      });
      await flush();
    },
    type: async (value: string): Promise<void> => {
      const node: FakeElement = all().find((each) => each.tagName === "TEXTAREA")!;
      await act(async () => reactProps(node).onChange({ target: { value } }));
    },
    draft: (): unknown => (reactProps(all().find((each) => each.tagName === "TEXTAREA")!) as unknown as { value: string }).value,
    unmount: async (): Promise<void> => {
      const index: number = roots.findIndex((each) => each.root === root);
      await act(async () => roots.splice(index, 1)[0].root.unmount());
      fakeDocument.body.removeChild(box);
    },
  };
}

const capabilities = (over: object = {}): object => ({
  ...Object.fromEntries(CONVERSATION_CAPABILITY_NAMES.map((name) => [name, { support: "supported" }])),
  send: { support: "supported", delivery: "guarded-terminal" },
  ...over,
});

const envelope = (id: string, eventId: string, seconds: number): object => ({
  conversationKey: `key-${id}`,
  eventId,
  timestamp: at(seconds),
  source: "transcript",
});
const said = (id: string, eventId: string, seconds: number, text: string): object => ({
  ...envelope(id, eventId, seconds),
  kind: "message",
  role: "user",
  text,
  phase: "final",
});
const planned = (id: string): object => ({
  ...envelope(id, "plan", -80),
  kind: "plan",
  itemId: "plan",
  items: ["completed", "completed", "in_progress", "pending", "pending"].map((state, index) => ({ text: `Step ${index}`, state })),
});
const thread = (id: string): object[] => [said(id, "u1", -90, "Write the report"), planned(id)];

const socketOf = (id: string): Socket => sockets.filter((each) => each.url.endsWith(`/${id}`)).at(-1)!;
async function send(id: string, message: object): Promise<void> {
  await act(async () => socketOf(id).onmessage!({ data: JSON.stringify({ schemaVersion: 1, ...message }) }));
  await flush();
}
const snapshot = (id: string, over: object = {}): Promise<void> =>
  send(id, {
    type: "snapshot",
    identity: { conversationKey: `key-${id}`, instanceId: id, provider: "claude", sessionId: "s", generation: "g", epoch: "e" },
    capabilities: capabilities(),
    status: "running",
    events: thread(id),
    before: null,
    after: { conversationKey: `key-${id}`, epoch: "e", seq: 1 },
    ...over,
  });
const change = (id: string, seq: number, event: object): Promise<void> => send(id, { type: "event", epoch: "e", seq, event });
const statusEvent = (id: string, seq: number, value: string): Promise<void> =>
  change(id, seq, { ...envelope(id, `status-${seq}`, 0), source: "hook", kind: "status", value });

const receipt = (state: string, code?: string): object => ({
  schemaVersion: 1,
  type: "receipt",
  actionId: "action-000001",
  state,
  ...(code !== undefined && { error: { code, message: `Error ${code}`, retryable: false } }),
});

const TURN = at(-84);
const NEXT_TURN = at(0);
const running = async (id: string, extra: Partial<Props> = {}, over: object = {}) => {
  const panel = await mount(id, { turn: TURN, ...extra });
  await snapshot(id, over);
  return panel;
};
const interrupted = async (id: string, extra: Partial<Props> = {}) => {
  const panel = await running(id, extra);
  await panel.press("Stop");
  await stops.at(-1)!.answer(receipt("confirmed"));
  return panel;
};

describe("Working", () => {
  it("counts from the start of the turn through a long gap, until the turn ends", async () => {
    const panel = await running("work");
    expect(panel.text()).toContain("Working1m 24s");
    await flush(600_000);
    expect(panel.text()).toContain("Working11m 24s");
    await statusEvent("work", 2, "idle");
    expect(panel.text()).not.toContain("Working");
  });

  it("goes on after an answered approval, not while one is waiting", async () => {
    const panel = await running("approved", {}, { status: "waiting" });
    expect(panel.text()).toContain("Working");
    await panel.update({ wait: "pending" });
    expect(panel.text()).not.toContain("Working");
  });
});

describe("loading and empty", () => {
  const skeleton = (panel: Awaited<ReturnType<typeof mount>>): number =>
    panel.all().filter((each) => each.getAttribute("class")?.split(" ").includes("skel")).length;

  it("draws a skeleton only after 300 ms", async () => {
    const panel = await mount("slow");
    await flush(299);
    expect(skeleton(panel)).toBe(0);
    await flush(1);
    expect(skeleton(panel)).toBeGreaterThan(0);
    expect(panel.text()).toContain("Loading conversation");
  });

  it("draws none when the content came first", async () => {
    const panel = await mount("fast");
    await flush(200);
    await snapshot("fast");
    await flush(500);
    expect(skeleton(panel)).toBe(0);
  });

  it("welcomes an empty conversation, with the box", async () => {
    const panel = await running("empty", { turn: undefined }, { status: "idle", events: [] });
    expect(panel.text()).toContain("New conversation");
    expect(panel.all().some((each) => each.tagName === "TEXTAREA")).toBe(true);
    expect(panel.named("Open Terminal")).toHaveLength(0);
  });
});

describe("reconnecting", () => {
  it("keeps the thread and comes back by itself", async () => {
    const panel = await running("drop");
    await act(async () => socketOf("drop").onclose!({ code: 1006 }));
    expect(panel.text()).toContain("Write the report");
    expect(panel.text()).toContain("Reconnecting…");
    expect(panel.named("Retry")).toHaveLength(0);
    expect(panel.named("Open Terminal")).toHaveLength(0);
    const before: number = sockets.length;
    await flush(1000);
    expect(sockets.length).toBeGreaterThan(before);
    await snapshot("drop");
    expect(panel.text()).not.toContain("Reconnecting…");
  });

  it("says it under a wait too", async () => {
    const panel = await running("drop-wait", { wait: "pending" });
    await act(async () => socketOf("drop-wait").onclose!({ code: 1006 }));
    expect(panel.text()).toContain("Waiting for your answer");
    expect(panel.text()).toContain("Reconnecting…");
  });
});

describe("Stop", () => {
  it("shows Interrupted with the thread and the plan's count once the stop is confirmed", async () => {
    const panel = await interrupted("stop");
    expect(stops[0].body).toMatchObject({ turnStartedAt: TURN, conversationKey: "key-stop" });
    expect(panel.text()).toContain("Interrupted2/5 steps done");
    expect(panel.text()).toContain("Write the report");
    expect(panel.text()).not.toContain("Working");
    expect(panel.named("Stop")).toHaveLength(0);
  });

  it.each(["uncertain", "no answer"])("shows no Interrupted when the stop is %s", async (outcome) => {
    const id = `doubt-${outcome.replace(" ", "-")}`;
    const panel = await running(id);
    await panel.press("Stop");
    await (outcome === "uncertain" ? stops[0].answer(receipt("uncertain")) : stops[0].fail());
    expect(panel.text()).not.toContain("Interrupted");
    expect(panel.text()).toContain("Working");
    expect(panel.text()).toContain(WARNING);
  });

  it.each(["confirmed", "uncertain"])("leaves the next turn alone when turn 1 is answered %s late", async (state) => {
    const id = `late-${state}`;
    const panel = await running(id);
    await panel.press("Stop");
    await panel.update({ turn: NEXT_TURN });
    await stops[0].answer(receipt(state));
    expect(panel.text()).toContain("Working");
    expect(panel.text()).not.toContain("Interrupted");
    expect(panel.text()).not.toContain(WARNING);
    expect(panel.disabled("Stop")).toBe(false);
  });

  it("takes back its warning when the next turn starts", async () => {
    const panel = await running("warned");
    await panel.press("Stop");
    await stops[0].answer(receipt("uncertain"));
    expect(panel.text()).toContain(WARNING);
    await panel.update({ turn: NEXT_TURN });
    expect(panel.text()).not.toContain(WARNING);
  });

  it("leaves a message that failed after it", async () => {
    const panel = await running("send-warning");
    await panel.press("Stop");
    await stops[0].answer(receipt("uncertain"));
    await statusEvent("send-warning", 2, "idle");
    await panel.type("hello");
    await panel.press("Send");
    await sends[0].answer(receipt("failed", "internal"));
    await panel.update({ turn: NEXT_TURN });
    expect(panel.text()).toContain("Failed: Error internal");
  });

  it("stays off after an unconfirmed stop through an approval of the same turn", async () => {
    const panel = await running("approval");
    await panel.press("Stop");
    await stops[0].answer(receipt("uncertain"));
    await statusEvent("approval", 2, "waiting");
    await statusEvent("approval", 3, "running");
    expect(panel.disabled("Stop")).toBe(true);
  });

  it("keeps Interrupted when older history brings the stopped turn's prompt", async () => {
    const panel = await running("older", {}, { events: [planned("older")], before: "h1" });
    await panel.press("Stop");
    await stops[0].answer(receipt("confirmed"));
    page = {
      schemaVersion: 1,
      type: "page",
      conversationKey: "key-older",
      epoch: "e",
      events: [said("older", "u0", -90, "The first prompt")],
      before: null,
    };
    await panel.press("Load earlier messages");
    expect(panel.text()).toContain("The first prompt");
    expect(panel.text()).toContain("Interrupted");
    expect(panel.named("Continue")).toHaveLength(1);
  });

  it("drops Interrupted when a later message shows up", async () => {
    const panel = await interrupted("later");
    await change("later", 2, said("later", "u2", 60, "Another prompt"));
    expect(panel.text()).not.toContain("Interrupted");
    expect(panel.named("Continue")).toHaveLength(0);
  });

  it("drops it too when the later turn ran while the view was away", async () => {
    const first = await interrupted("away");
    await first.unmount();
    const panel = await mount("away");
    await snapshot("away", { status: "idle", events: [...thread("away"), said("away", "u2", 60, "Another prompt")] });
    expect(panel.text()).not.toContain("Interrupted");
    expect(panel.named("Continue")).toHaveLength(0);
  });

  it("has nothing to show or press where the capabilities say so", async () => {
    const panel = await running("off", {}, { capabilities: capabilities({ interrupt: { support: "unavailable", reason: "why" } }) });
    expect(panel.named("Stop")).toHaveLength(0);
    const readOnly = await running("read-only", {}, { capabilities: capabilities({ send: { support: "unavailable", reason: "why" } }) });
    expect(readOnly.named("Send")).toHaveLength(0);
    expect(readOnly.text()).not.toContain("Working");
  });
});

describe("Continue", () => {
  it("sends one new turn per press and says so", async () => {
    const panel = await interrupted("go");
    await panel.type("half a thought");
    expect(panel.text()).toContain("Sends a new turn");
    await panel.press("Continue", 2);
    expect(sends).toHaveLength(1);
    expect(sends[0].body.text).toBe(CONTINUE);
    expect(panel.draft()).toBe("half a thought");
    expect(panel.named("Continue")).toHaveLength(0);
    expect(panel.text()).toContain("Waiting for the new turn to start.");
    expect(panel.named("Open Terminal")).toHaveLength(0);
    await sends[0].answer(receipt("dispatched"));
    await change("go", 2, said("go", "u2", 30, CONTINUE));
    expect(panel.text()).not.toContain("Interrupted");
    expect(panel.text()).not.toContain("Working");
    await panel.update({ turn: NEXT_TURN });
    expect(panel.text()).toContain("Working0m 0s");
  });

  it("gives Continue back after a refusal, with the draft untouched", async () => {
    const panel = await interrupted("refused-continue");
    await panel.type("half a thought");
    await panel.press("Continue");
    await sends[0].answer(receipt("failed", "busy"));
    expect(panel.named("Continue")).toHaveLength(1);
    expect(panel.draft()).toBe("half a thought");
    expect(panel.named("Open Terminal")).toHaveLength(1);
  });

  it("promises no new turn once MI cannot tell, with one way to the terminal", async () => {
    const panel = await interrupted("pasted");
    await panel.press("Continue");
    await sends[0].answer(receipt("uncertain", "pasted-not-submitted"));
    for (const typed of [false, true]) {
      if (typed) await panel.type("x");
      expect(panel.named("Continue")).toHaveLength(0);
      expect(panel.text()).not.toContain("Waiting for the new turn to start.");
      expect(panel.named("Open Terminal")).toHaveLength(1);
    }
  });
});

describe("changing session and tab", () => {
  it("clears the marks and clocks of the previous one only", async () => {
    const panel = await interrupted("a");
    await panel.update({ instanceId: "b", turn: at(-10) });
    await snapshot("b");
    expect(panel.text()).not.toContain("Interrupted");
    expect(panel.text()).toContain("Working0m 10s");
    await panel.update({ instanceId: "a", turn: TURN });
    await snapshot("a");
    expect(panel.text()).not.toContain("Interrupted");
  });

  it("ignores a pending stop of the previous session", async () => {
    const panel = await running("from");
    await panel.press("Stop");
    await panel.update({ instanceId: "to" });
    await snapshot("to");
    await stops[0].answer(receipt("uncertain"));
    expect(panel.text()).not.toContain(WARNING);
    expect(panel.disabled("Stop")).toBe(false);
  });

  it("starts the loading clock again for another session", async () => {
    const panel = await mount("one");
    await flush(200);
    await panel.update({ instanceId: "two" });
    await flush(200);
    expect(panel.text()).not.toContain("Loading conversation");
    await flush(100);
    expect(panel.text()).toContain("Loading conversation");
  });

  it.each(["before", "after"])("keeps a stop answered %s the tab is back", async (order) => {
    const id = `tab-${order}`;
    const first = await running(id);
    await first.press("Stop");
    await first.unmount();
    if (order === "before") await stops[0].answer(receipt("confirmed"));
    const panel = await mount(id, { turn: TURN });
    await snapshot(id);
    if (order === "after") await stops[0].answer(receipt("confirmed"));
    expect(panel.text()).toContain("Interrupted");
  });

  it.each([
    ["uncertain", "before", WARNING],
    ["uncertain", "after", WARNING],
    ["failed", "before", "Not stopped"],
    ["failed", "after", "Not stopped"],
  ])("shows the warning of a stop answered %s %s the tab is back", async (state, order, title) => {
    const id = `tab-${state}-${order}`;
    const first = await running(id);
    await first.press("Stop");
    await first.unmount();
    if (order === "before") await stops[0].answer(receipt(state, "stop-unconfirmed"));
    const panel = await mount(id, { turn: TURN });
    await snapshot(id);
    if (order === "after") await stops[0].answer(receipt(state, "stop-unconfirmed"));
    expect(panel.text()).toContain(title);
  });
});

describe("focus and the boundary", () => {
  it("leaves the focus on the panel after Stop and Continue", async () => {
    const panel = await running("focus");
    await panel.press("Stop");
    expect(fakeDocument.activeElement?.getAttribute("role")).toBe("tabpanel");
    await stops[0].answer(receipt("confirmed"));
    fakeDocument.activeElement = null;
    await panel.press("Continue");
    expect((fakeDocument.activeElement as FakeElement | null)?.getAttribute("role")).toBe("tabpanel");
  });

  it("leaves it on the thread after loading older messages", async () => {
    const panel = await running("history", {}, { before: "h1" });
    await panel.press("Load earlier messages");
    expect(fakeDocument.activeElement?.getAttribute("role")).toBe("log");
  });

  it("draws the boundary's notice over a child that throws, and Retry draws it again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let broken = true;
    const Child = (): string => {
      if (broken) throw new Error("drawing failed");
      return "drawn again";
    };
    const box: FakeElement = fakeDocument.body.appendChild(fakeDocument.createElement("div"));
    const root: Root = createRoot(box as unknown as Element);
    roots.push({ root, box });
    await act(async () =>
      root.render(
        createElement(ConversationBoundary, { instanceId: "broken", onOpenTerminal: () => {}, children: createElement(Child) }),
      ),
    );
    expect(box.textContent).toContain("The conversation view stopped working");
    broken = false;
    const retry: FakeElement = elements(box).find((each) => each.tagName === "BUTTON" && each.textContent === "Retry")!;
    const key: string = Object.keys(retry).find((each) => each.startsWith("__reactProps$"))!;
    const { onClick } = (retry as unknown as Record<string, { onClick(event: unknown): void }>)[key];
    await act(async () => onClick({ currentTarget: retry }));
    expect(box.textContent).toBe("drawn again");
    vi.restoreAllMocks();
  });
});

describe("Open Terminal, once at most", () => {
  const card = (id: string): object => ({
    requestId: "r1",
    conversationKey: `key-${id}`,
    toolName: "Bash",
    kind: "permission",
    detail: "npm test",
    allowable: true,
    always: [],
    cwd: "/work",
    expiresAt: at(3600),
  });
  const count = (panel: Awaited<ReturnType<typeof mount>>): number => panel.named("Open Terminal").length;

  it("is not there while working, loading or interrupted", async () => {
    expect(count(await running("n-working"))).toBe(0);
    expect(count(await mount("n-loading"))).toBe(0);
    expect(count(await interrupted("n-interrupted"))).toBe(0);
  });

  it("is there once when it could not load, was closed, is read only or waits", async () => {
    const failed = await mount("o-failed");
    await act(async () => socketOf("o-failed").onclose!({ code: 1006 }));
    expect(count(failed)).toBe(1);
    const closed = await running("o-closed");
    await act(async () => socketOf("o-closed").onclose!({ code: 4008 }));
    expect(count(closed)).toBe(1);
    const readOnly = await running("o-read", {}, { capabilities: capabilities({ send: { support: "unavailable", reason: "why" } }) });
    expect(count(readOnly)).toBe(1);
    expect(count(await running("o-wait", { wait: "pending" }))).toBe(1);
  });

  it("is not added by a failed message, which has its own buttons", async () => {
    const panel = await running("o-send", { turn: undefined }, { status: "idle" });
    await panel.type("hello");
    await panel.press("Send");
    expect(count(panel)).toBe(0);
    await sends[0].answer(receipt("failed", "internal"));
    expect(count(panel)).toBe(0);
    await panel.update({ wait: "pending" });
    expect(count(panel)).toBe(1);
  });

  it("is there once with an open card, and with a closed one plus a wait", async () => {
    requests = [card("o-card")];
    const panel = await running("o-card", { wait: "pending" }, { status: "waiting" });
    expect(panel.text()).toContain("Allow Claude to use Bash?");
    // It can be answered here.
    expect(count(panel)).toBe(0);
    requests = [];
    await flush(10_000);
    expect(panel.text()).toContain("No longer open");
    expect(count(panel)).toBe(1);
  });
});

type Panel = Awaited<ReturnType<typeof mount>>;

const said2 = (id: string, seq: number, text: string, extra: object = {}): object => ({
  ...envelope(id, `a${seq}`, seq),
  kind: "message",
  role: "assistant",
  text,
  phase: "final",
  ...extra,
});
const called = (id: string, seq: number, callId: string, name = "read"): object => ({
  ...envelope(id, `c${seq}`, seq),
  kind: "tool_call",
  callId,
  name,
  tool: "read",
});
const returned = (id: string, seq: number, callId: string, extra: object = {}): object => ({
  ...envelope(id, `r${seq}`, seq),
  kind: "tool_result",
  callId,
  status: "success",
  ...extra,
});

const reactHandlers = (node: FakeElement): Record<string, (event?: unknown) => void> => {
  const key: string = Object.keys(node).find((each) => each.startsWith("__reactProps$"))!;
  return (node as unknown as Record<string, Record<string, (event?: unknown) => void>>)[key];
};
const logOf = (panel: Panel): FakeElement => panel.all().find((each) => each.getAttribute("role") === "log")!;
// A thread 1000 px tall in a box of 400: the end is a scrollTop of 600.
const sized = (panel: Panel, height = 1000): FakeElement => {
  const box: FakeElement = logOf(panel);
  box.clientHeight = 400;
  box.scrollHeight = height;
  return box;
};
const scroll = (box: FakeElement, top: number): Promise<void> =>
  act(async () => {
    box.scrollTop = top;
    reactHandlers(box).onScroll();
  });
const fire = (type: string, target: unknown, extra: object = {}): Promise<void> =>
  act(async () => fakeDocument.fire(type, { target, buttons: 0, ...extra }));
const rowsOf = (panel: Panel): FakeElement[] => panel.all().filter((each) => each.getAttribute("data-item") !== null);
const playing = (): number => animations.filter((each) => each.playState !== "finished").length;
const latest = (panel: Panel): number => panel.named("Latest").length;
const words = (size: number): string => Array(size).fill("word").join(" ");

describe("what the phone needs", () => {
  it("reports the person's scroll only, none past the ends, none of its own", async () => {
    const onRead = vi.fn();
    const panel = await running("phone-read", { onRead });
    const box = sized(panel);
    await scroll(box, 300);
    await scroll(box, 250);
    expect(onRead.mock.calls.slice(-1)[0]).toEqual([-50, 250]);
    await scroll(box, 700);
    expect(onRead.mock.calls.slice(-1)[0]).toEqual([350, 700]);
    await scroll(box, 600);
    expect(onRead.mock.calls.slice(-1)[0]).toEqual([0, 600]);
    await scroll(box, 200);
    await panel.press("Latest");
    await scroll(box, box.scrollTop);
    expect(onRead.mock.calls.slice(-1)[0][0]).toBe(0);
    box.scrollHeight = 700;
    box.scrollTop = 300;
    await scroll(box, 300);
    expect(onRead.mock.calls.slice(-1)[0][0]).toBe(0);
  });

  it("says the start when the thread empties", async () => {
    const onRead = vi.fn();
    await running("phone-empty", { onRead });
    onRead.mockClear();
    await snapshot("phone-empty", { events: [] });
    expect(onRead).toHaveBeenCalledWith(0, 0);
  });

  it("draws the empty box as one line with its buttons beside it", async () => {
    const panel = await running("phone-box");
    const box: FakeElement = panel.all().find((each) => each.tagName === "TEXTAREA")!;
    expect(box.getAttribute("class")).not.toContain("max-md:basis-full");
    expect(box.getAttribute("class")).toContain("max-h-[160px]");
    expect(panel.named("Send")).toHaveLength(1);
  });

  it("draws an unsent and a failed message as the same bubble, keeping its own text size", async () => {
    const panel = await running("phone-local", { turn: undefined }, { status: "idle" });
    await write(panel, "not there yet");
    const bubble = (): FakeElement => panel.all().filter((each) => each.tagName === "ARTICLE" && each.textContent.includes("not there yet")).at(-1)!;
    expect(bubble().getAttribute("class")).toContain("max-w-[84%]");
    expect(bubble().getAttribute("class")).not.toContain("max-md:");
    expect(bubble().getAttribute("class")).toContain("text-[15px]");
    expect(elements(bubble()).find((each) => each.textContent === "You")!.getAttribute("class")).toBe("sr-only");
    await sends.at(-1)!.answer(receipt("failed", "send_failed"));
    for (const part of ["Failed", "Retry", "Edit", "Delete"]) expect(bubble().textContent).toContain(part);
  });
});

// Settled reads "a" and "b", and "c" at work.
const atWork = async (id: string) => {
  const events = [
    said(id, "u1", -90, "Go"),
    called(id, 1, "a"),
    returned(id, 2, "a"),
    called(id, 3, "b"),
    returned(id, 4, "b"),
    called(id, 5, "c"),
  ];
  const panel = await running(id, {}, { events });
  let seq = 1;
  const rowsNow = (): FakeElement[] => panel.all().filter((each) => each.tagName === "DETAILS");
  const press = async (node: FakeElement): Promise<void> => {
    await act(async () => reactHandlers(node).onClick({ preventDefault() {} }));
  };
  const group = (): FakeElement => panel.all().find((each) => each.tagName === "BUTTON" && each.getAttribute("aria-expanded") !== null)!;
  return {
    give: async (event: (seq: number) => object): Promise<void> => change(id, ++seq, event(100 + seq)),
    isOpen: (index: number): boolean => rowsNow()[index].getAttribute("open") !== null,
    isHidden: (index: number): boolean => (rowsNow()[index].parentNode as FakeElement).getAttribute("hidden") !== null,
    toggle: (index: number): Promise<void> => press(elements(rowsNow()[index]).find((each) => each.tagName === "SUMMARY")!),
    toggleGroup: (): Promise<void> => press(group()),
    expanded: (): boolean => group().getAttribute("aria-expanded") === "true",
    status: async (value: string): Promise<void> => statusEvent(id, ++seq, value),
  };
};
type AtWork = Awaited<ReturnType<typeof atWork>>;
const finish = (id: string, callId: string) => (seq: number): object => returned(id, seq, callId);
const start = (id: string, callId: string) => (seq: number): object => called(id, seq, callId);

describe("rows stay as the person left them", () => {
  it("keeps an opened row open through its result, the group and the end of the turn", async () => {
    const view: AtWork = await atWork("kept-open");
    expect(view.isOpen(2)).toBe(false);
    await view.toggle(2);
    await view.give(finish("kept-open", "c"));
    expect(view.isOpen(2)).toBe(true);
    await view.give(start("kept-open", "d"));
    expect([view.isOpen(2), view.isHidden(2), view.expanded()]).toEqual([true, false, true]);
    await view.status("idle");
    expect([view.isOpen(2), view.isHidden(2), view.expanded()]).toEqual([true, false, true]);
  });

  it("keeps a closed row closed", async () => {
    const view: AtWork = await atWork("kept-closed");
    await view.toggle(2);
    await view.toggle(2);
    await view.give(finish("kept-closed", "c"));
    await view.give(start("kept-closed", "d"));
    await view.status("idle");
    expect([view.isOpen(2), view.expanded()]).toEqual([false, false]);
  });

  it.each(["after", "before"])("shows a row opened by hand %s the group was closed, which can close again", async (order) => {
    const id = `shut-${order}`;
    const view: AtWork = await atWork(id);
    // The running row is outside the group, so closing the group does not cover it in either order.
    if (order === "before") await view.toggle(2);
    await view.toggleGroup();
    await view.toggleGroup();
    if (order === "after") await view.toggle(2);
    await view.give(finish(id, "c"));
    await view.give(start(id, "d"));
    expect([view.isOpen(2), view.isHidden(2), view.expanded()]).toEqual([true, false, true]);
    await view.toggleGroup();
    expect(view.isHidden(2)).toBe(true);
    await view.give(finish(id, "d"));
    await view.give(start(id, "e"));
    expect(view.expanded()).toBe(false);
  });

  it("shows a row that left a closed group and was opened by hand, when it is back", async () => {
    const view: AtWork = await atWork("back");
    await view.give(finish("back", "c"));
    await view.status("idle");
    await view.toggleGroup();
    await view.toggleGroup();
    await view.status("running");
    await view.toggle(2);
    await view.give(start("back", "d"));
    expect([view.isHidden(2), view.expanded()]).toEqual([false, true]);
  });

  it.each([false, true])("keeps the choice when an answered permission splits the group (reopened: %s)", async (reopened) => {
    const id = `split-${reopened}`;
    const view: AtWork = await atWork(id);
    await view.toggle(0);
    await view.toggleGroup();
    if (reopened) await view.toggleGroup();
    await view.give(() => ({ ...envelope(id, "allowed", 0), source: "hook", kind: "approval", requestId: "c", summary: "Allowed" }));
    expect([view.expanded(), view.isHidden(0)]).toEqual([reopened, !reopened]);
  });
});

describe("motion of what arrives", () => {
  it("fades a live answer in by word, all in under a second, with no setting needed", async () => {
    const panel = await running("m-words", {}, { capabilities: capabilities({ send: { support: "unavailable", reason: "why" } }) });
    expect(animations).toHaveLength(0);
    await change("m-words", 2, said2("m-words", 2, words(50)));
    const [growth, ...fades] = animations;
    expect(growth.options.duration).toBe(180);
    expect(Object.keys(growth.keyframes[0])).toEqual(["height"]);
    expect(fades).toHaveLength(50);
    const end: number = Math.max(...fades.map((fade) => (fade.options.delay ?? 0) + fade.options.duration));
    expect(end).toBeLessThan(1000);
  });

  it("slides a live action in for 180 ms", async () => {
    await running("m-action");
    await change("m-action", 2, called("m-action", 2, "one"));
    expect(animations.map((each) => each.options.duration)).toEqual([180, 180]);
    expect(animations[1].keyframes[0]).toMatchObject({ opacity: 0, transform: "translateY(4px)" });
  });

  it("animates no history, older page, return, own message, hidden page or reduced motion", async () => {
    const first = await running("m-still", {}, { before: "h1", events: [said("m-still", "u1", -90, "Old words")] });
    page = { schemaVersion: 1, type: "page", conversationKey: "key-m-still", epoch: "e", events: [said2("m-still", -200, "Older words")], before: null };
    await first.press("Load earlier messages");
    await change("m-still", 2, said("m-still", "u2", 2, "My own message"));
    await first.unmount();
    const panel = await mount("m-still");
    await snapshot("m-still", { events: [said2("m-still", 3, "Back again")], after: { conversationKey: "key-m-still", epoch: "e", seq: 3 } });
    await act(async () => socketOf("m-still").onclose!({ code: 1006 }));
    await flush(1000);
    await snapshot("m-still", { events: [said2("m-still", 3, "Back again"), said2("m-still", 4, "Missed")], after: { conversationKey: "key-m-still", epoch: "e", seq: 4 } });
    fakeDocument.visibilityState = "hidden";
    await change("m-still", 5, said2("m-still", 5, "While hidden"));
    fakeDocument.visibilityState = "visible";
    vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
    await change("m-still", 6, said2("m-still", 6, "Without motion"));
    vi.mocked(window.matchMedia).mockRestore();
    expect(animations).toHaveLength(0);
    for (const text of ["Back", "Missed", "While", "Without"]) expect(panel.text()).toContain(text);
  });

  it("does not animate again a row that is rebuilt", async () => {
    await running("m-split");
    await change("m-split", 2, called("m-split", 2, "A"));
    await change("m-split", 3, called("m-split", 3, "B"));
    const before: number = animations.length;
    await change("m-split", 4, { ...envelope("m-split", "ok", 4), kind: "approval", requestId: "B", summary: "Allowed" });
    await change("m-split", 5, returned("m-split", 5, "B"));
    expect(animations).toHaveLength(before);

    await running("m-asked");
    await change("m-asked", 2, called("m-asked", 2, "Q", "AskUserQuestion"));
    const asked: number = animations.length;
    await change("m-asked", 3, returned("m-asked", 3, "Q", { answers: [{ question: "Which?", answer: "This" }] }));
    expect(animations).toHaveLength(asked);
  });

  it("does not animate again a plan an older page moves, or a message whose id a later turn repeats", async () => {
    const panel = await running("m-moved", {}, { events: [], before: "h1" });
    await change("m-moved", 2, planned("m-moved"));
    const planOnce: number = animations.length;
    expect(planOnce).toBeGreaterThan(0);
    page = {
      schemaVersion: 1,
      type: "page",
      conversationKey: "key-m-moved",
      epoch: "e",
      events: [{ ...planned("m-moved"), eventId: "plan-old" }, said("m-moved", "u0", -100, "Earlier")],
      before: null,
    };
    await panel.press("Load earlier messages");
    expect(animations).toHaveLength(planOnce);

    await running("m-again", {}, { events: [] });
    await change("m-again", 2, said2("m-again", 2, "One", { itemId: "m", turnId: "t1" }));
    await change("m-again", 3, said("m-again", "u3", 3, "Go on"));
    const before: number = animations.length;
    await change("m-again", 4, said2("m-again", 4, "Two", { itemId: "m", turnId: "t2" }));
    // The growth and the one word of the new message.
    expect(animations).toHaveLength(before + 2);
  });

  it.each(["keydown", "pointerdown"])("completes what is pending on %s, without taking the event", async (type) => {
    const id = `m-${type}`;
    const panel = await running(id);
    await change(id, 2, said2(id, 2, words(10)));
    await change(id, 3, called(id, 3, "one"));
    expect(playing()).toBeGreaterThan(0);
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    await fire(type, logOf(panel), { preventDefault, stopPropagation });
    expect(playing()).toBe(0);
    expect(preventDefault).not.toHaveBeenCalled();
    expect(stopPropagation).not.toHaveBeenCalled();
  });
});

describe("the reading position", () => {
  it("follows 34 px from the end and not 35", async () => {
    const panel = await running("p-near");
    const box = sized(panel);
    await scroll(box, 565);
    expect(latest(panel)).toBe(1);
    await scroll(box, 400);
    await scroll(box, 566);
    expect(latest(panel)).toBe(0);
  });

  it("stops following on a scroll up while something grows, until a scroll down", async () => {
    const panel = await running("p-grow");
    const box = sized(panel);
    await change("p-grow", 2, said2("p-grow", 2, "Growing"));
    await scroll(box, 600);
    // Our own event, read against a height that has grown since.
    box.scrollHeight = 2000;
    await scroll(box, 600);
    expect(latest(panel)).toBe(0);
    box.scrollHeight = 1000;
    await scroll(box, 595);
    expect(latest(panel)).toBe(1);
    for (const each of animations) each.finish();
    await scroll(box, 592);
    expect(latest(panel)).toBe(1);
    await scroll(box, 600);
    expect(latest(panel)).toBe(0);
  });

  // A scroll key moves from where the thread is when it is pressed, not from a half-grown one.
  it("is at the new end before a key acts on it", async () => {
    const panel = await running("p-key");
    const box = sized(panel);
    await change("p-key", 2, said2("p-key", 2, "Growing"));
    box.scrollHeight = 2000;
    await fire("keydown", box);
    expect(box.scrollTop).toBe(2000);
  });

  it.each(["growing", "still"])("never pulls back a drag, with the thread %s", async (state) => {
    const id = `p-drag-${state}`;
    const panel = await running(id);
    const box = sized(panel);
    if (state === "growing") await change(id, 2, said2(id, 2, "Growing"));
    await scroll(box, 600);
    await fire("pointerdown", rowsOf(panel)[0]);
    await scroll(box, 595);
    await fire("pointercancel", rowsOf(panel)[0]);
    await flush(300);
    expect(box.scrollTop).toBe(595);
    expect(latest(panel)).toBe(state === "growing" ? 1 : 0);
  });

  it.each(["a late click", "no click"])("holds the pressed row until %s", async (release) => {
    const id = `p-hold-${release.replaceAll(" ", "-")}`;
    const panel = await running(id);
    const box = sized(panel);
    await scroll(box, 600);
    const row: FakeElement = rowsOf(panel)[0];
    row.offsetTop = 700;
    await fire("pointerdown", row);
    // Something above grows.
    row.offsetTop = 780;
    await change(id, 2, said2(id, 2, "More"));
    expect(box.scrollTop).toBe(680);
    await fire("pointerup", row);
    await flush(50);
    expect(box.scrollTop).toBe(680);
    if (release === "no click") await flush(250);
    else {
      await fire("click", row);
      await flush();
    }
    expect(box.scrollTop).toBe(1000);
  });

  it("keeps what is read in place when a press was on a gap", async () => {
    const panel = await running("p-gap");
    const box = sized(panel);
    const row: FakeElement = rowsOf(panel)[0];
    row.offsetTop = 100;
    row.offsetHeight = 50;
    await scroll(box, 80);
    await fire("pointerdown", box.childNodes[0]);
    row.offsetTop = 300;
    await change("p-gap", 2, said2("p-gap", 2, "More"));
    expect(box.scrollTop).toBe(280);
  });

  // A new text size or column width reflows the thread under the reader.
  it.each([
    [667, 240],
    [800, 200],
  ])("keeps what is read when the thread comes to be %i px wide", async (width: number, top: number) => {
    const id = `p-reflow-${width}`;
    const panel = await running(id);
    const box = sized(panel);
    const content = box.childNodes[0].childNodes[0] as FakeElement;
    content.offsetWidth = 800;
    content.offsetHeight = 1000;
    await scroll(box, 200);
    content.offsetWidth = width;
    content.offsetHeight = 1200;
    box.scrollHeight = 1200;
    await panel.update({});
    expect(box.scrollTop).toBe(top);
  });

  it("does not pull back the first scroll up after a new width at the end", async () => {
    const panel = await running("p-end-reflow");
    const box = sized(panel);
    const content = box.childNodes[0].childNodes[0] as FakeElement;
    content.offsetWidth = 800;
    content.offsetHeight = 1000;
    await scroll(box, 200);
    await scroll(box, 600);
    content.offsetWidth = 667;
    content.offsetHeight = 1200;
    box.scrollHeight = 1200;
    await panel.update({});
    await scroll(box, box.scrollTop);
    await scroll(box, 300);
    expect(box.scrollTop).toBe(300);
  });

  it("animates nothing for 200 events while reading above", async () => {
    const panel = await running("p-batch");
    await scroll(sized(panel), 80);
    for (let seq = 2; seq <= 201; seq += 1)
      await change("p-batch", seq, seq % 2 ? said2("p-batch", seq, "Line") : called("p-batch", seq, `n${seq}`));
    expect(animations).toHaveLength(0);
    expect(latest(panel)).toBe(1);
  });
});

const statusOf = (state: string, call: Call, code?: string): object => ({ ...receipt(state, code), actionId: call.body.actionId });

async function write(panel: Awaited<ReturnType<typeof mount>>, text: string): Promise<void> {
  await panel.type(text);
  await panel.press("Send");
}

async function escape(panel: Awaited<ReturnType<typeof mount>>, over: object = {}): Promise<void> {
  const node: FakeElement = panel.all().find((each) => each.tagName === "TEXTAREA")!;
  const key: string = Object.keys(node).find((each) => each.startsWith("__reactProps$"))!;
  const { onKeyDown } = (node as unknown as Record<string, { onKeyDown(event: unknown): void }>)[key];
  const press = { key: "Escape", keyCode: 27, repeat: false, nativeEvent: {}, preventDefault: () => {}, stopPropagation: () => {} };
  await act(async () => onKeyDown({ ...press, ...over }));
  await flush();
}

describe("held messages", () => {
  const queued = async (id: string) => {
    const panel = await running(id);
    await write(panel, "first one");
    await sends[0].answer(receipt("queued"));
    await write(panel, "second one");
    await sends[1].answer(receipt("queued"));
    return panel;
  };

  it("lists several in order as Queued, with Recover on the last only", async () => {
    const panel = await queued("held");
    expect(panel.text()).toMatch(/Queued.*first one.*Queued.*second one/);
    expect(panel.named("Recover")).toHaveLength(1);
  });

  it("Esc gives back one per press, ignores a held key, then stops the turn", async () => {
    const panel = await queued("esc");
    await escape(panel, { repeat: true });
    expect(sends).toHaveLength(2);
    await escape(panel);
    // Its withdraw is on its way: neither another one nor a stop.
    await escape(panel);
    expect(sends.slice(2).map((each) => each.body.actionId)).toEqual([sends[1].body.actionId]);
    await sends[2].answer(receipt("withdrawn"));
    expect(panel.draft()).toBe("second one");
    await escape(panel);
    await sends[3].answer(receipt("withdrawn"));
    expect(panel.draft()).toBe("first one\nsecond one");
    expect(stops).toHaveLength(0);
    await escape(panel);
    expect(stops).toHaveLength(1);
  });

  it("Stop works with messages held, and they end up failed on themselves", async () => {
    const panel = await queued("stopped");
    await panel.press("Stop");
    expect(stops).toHaveLength(1);
    for (const call of sends.slice(0, 2)) await send("stopped", statusOf("failed", call, "turn-stopped"));
    await stops[0].answer(receipt("confirmed"));
    expect(panel.named("Retry")).toHaveLength(2);
    await panel.press("Retry", 2);
    expect(sends).toHaveLength(3);
    await panel.press("Edit");
    expect(panel.draft()).toBe("second one");
  });

  it("keeps each state over a change of session and back", async () => {
    const panel = await queued("kept-a");
    await write(panel, "third one");
    await sends[2].answer(receipt("uncertain"));
    await panel.update({ instanceId: "kept-b" });
    await snapshot("kept-b");
    expect(panel.text()).not.toContain("first one");
    await panel.update({ instanceId: "kept-a" });
    await snapshot("kept-a");
    expect(panel.text()).toMatch(/Queued.*first one.*Queued.*second one/);
    expect(panel.text()).toContain("Not confirmed");
    expect(panel.named("Retry")).toHaveLength(0);
  });

  it("replaces the row with its event in one paint", async () => {
    const panel = await queued("paint");
    await change("paint", 2, said("paint", "u9", 30, "first one"));
    expect(panel.text().split("first one")).toHaveLength(2);
  });

  it("has no box and no held list where MI cannot type", async () => {
    const panel = await running("no-send", {}, { capabilities: capabilities({ send: { support: "unavailable", reason: "why" } }) });
    expect(panel.named("Send")).toHaveLength(0);
    expect(panel.named("Recover")).toHaveLength(0);
  });
});
