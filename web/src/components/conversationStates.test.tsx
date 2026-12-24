// The real panel on the small DOM of test-support, a fake socket and a fake clock.
import { elements, fakeDocument, type FakeElement } from "../../../test-support/fakeDom";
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

  it("leaves a send warning raised after it", async () => {
    const panel = await running("send-warning");
    await panel.press("Stop");
    await stops[0].answer(receipt("uncertain"));
    await statusEvent("send-warning", 2, "idle");
    await panel.type("hello");
    await panel.press("Send");
    await panel.press("Send now");
    await sends[0].answer(receipt("failed", "busy"));
    await panel.update({ turn: NEXT_TURN });
    expect(panel.text()).toContain("Not sent");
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

  it("is there once on the confirm step and after a refused send, also with a wait", async () => {
    const panel = await running("o-send", { turn: undefined }, { status: "idle" });
    await panel.type("hello");
    await panel.press("Send");
    expect(count(panel)).toBe(1);
    await panel.press("Send now");
    await sends[0].answer(receipt("failed", "busy"));
    expect(count(panel)).toBe(1);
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
