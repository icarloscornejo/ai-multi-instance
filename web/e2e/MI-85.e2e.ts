import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page, type Route, type WebSocketRoute } from "@playwright/test";
import { FIXED_ISO, THEMES, mockApi, stubTerminalSocket, type SocketStub, type Theme } from "./fixtures";

const supported = Object.fromEntries(
  ["read", "send", "interrupt", "approvals", "questions", "attachments", "slashCommands", "plans", "subagents"].map((name) => [name, { support: "supported" }]),
);

const say = (instanceId: string, eventId: string, text: string, extra: object = {}): object => ({
  conversationKey: `k-${instanceId}`,
  eventId,
  timestamp: FIXED_ISO,
  source: "transcript",
  kind: "message",
  role: "assistant",
  text,
  phase: "final",
  ...extra,
});

const thread = (instanceId: string, first: number, last: number): object[] =>
  Array.from({ length: last - first + 1 }, (_, index) => say(instanceId, `e${first + index}`, `Message ${first + index} of ${instanceId}.\nSecond line.`));

const snapshot = (instanceId: string, events: object[], extra: object = {}): string =>
  JSON.stringify({
    schemaVersion: 1,
    type: "snapshot",
    identity: { conversationKey: `k-${instanceId}`, instanceId, provider: "claude", sessionId: "s", generation: "g", epoch: "p1" },
    capabilities: supported,
    status: "idle",
    events,
    before: null,
    after: { conversationKey: `k-${instanceId}`, epoch: "p1", seq: events.length },
    ...extra,
  });

const delta = (seq: number, event: object): string => JSON.stringify({ schemaVersion: 1, type: "event", epoch: "p1", seq, event });

const olderPage = (before: string | null): object => ({
  schemaVersion: 1,
  type: "page",
  conversationKey: "k-e2e-1",
  epoch: "p1",
  events: thread("e2e-1", 1, 20),
  before,
});

interface Server {
  terminals: SocketStub;
  sockets: WebSocketRoute[];
  // What a new conversation socket gets. null: nothing.
  answer: ((instanceId: string) => string) | null;
  mutations: string[];
}

interface OpenOptions {
  width?: number;
  theme?: Theme;
  // Answers the older history requests of e2e-1.
  older?: (route: Route) => Promise<void>;
}

async function openApp(page: Page, answer: Server["answer"], { width = 1440, theme = "light", older }: OpenOptions = {}): Promise<Server> {
  await page.setViewportSize({ width, height: 900 });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript((stored: string) => localStorage.setItem("ccdash.theme", stored), theme);
  await mockApi(page, "app");
  // Registered after the API mock, so it wins for its own path.
  if (older !== undefined) await page.route((url) => url.pathname === "/api/instances/e2e-1/conversation", older);
  const server: Server = { terminals: await stubTerminalSocket(page), sockets: [], answer, mutations: [] };
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/conversation/"),
    (socket) => {
      server.sockets.push(socket);
      if (server.answer !== null) socket.send(server.answer(new URL(socket.url()).pathname.split("/").pop() ?? ""));
    },
  );
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(() => server.terminals.readyIds.has("e2e-1")).toBe(true);
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/") && request.method() !== "GET") server.mutations.push(`${request.method()} ${pathname}`);
  });
  await tab(page, "Conversation").click();
  return server;
}

const long = (instanceId: string): string => snapshot(instanceId, thread(instanceId, 21, 50));
const longWithHistory = (instanceId: string): string => snapshot(instanceId, thread(instanceId, 21, 50), { before: "h1" });

const tab = (page: Page, name: string): Locator => page.getByRole("tablist", { name: "Session views" }).getByRole("tab", { name, exact: true });
const panel = (page: Page): Locator => page.getByRole("tabpanel", { name: "Conversation" });
const log = (page: Page): Locator => page.getByRole("log", { name: "Messages" });
const notice = (page: Page): Locator => panel(page).getByRole("status");
const latest = (page: Page): Locator => panel(page).getByRole("button", { name: "Latest" });
const button = (page: Page, name: string): Locator => panel(page).getByRole("button", { name, exact: true });

const fromEnd = (page: Page): Promise<number> => log(page).evaluate((node) => Math.round(node.scrollHeight - node.scrollTop - node.clientHeight));
const scrollTop = (page: Page): Promise<number> => log(page).evaluate((node) => Math.round(node.scrollTop));
const scrollLog = (page: Page, top: number): Promise<void> =>
  log(page).evaluate((node, value) => {
    node.scrollTop = value;
  }, top);
// Where a message sits inside the scroll area.
const offsetOf = (page: Page, text: string): Promise<number> =>
  log(page)
    .getByText(text)
    .evaluate((node) => Math.round(node.getBoundingClientRect().top - node.closest('[role="log"]')!.getBoundingClientRect().top));

const tall: string = Array.from({ length: 20 }, (_, index) => `Streamed line ${index}`).join("\n");

test("follows new content only from the end, and Latest returns there", async ({ page }) => {
  const server = await openApp(page, long);
  await expect(log(page)).toContainText("Message 50 of e2e-1.");
  await expect.poll(() => fromEnd(page)).toBeLessThan(2);
  await expect(latest(page)).toHaveCount(0);
  server.sockets[0].send(delta(31, say("e2e-1", "e51", tall, { itemId: "i", phase: "partial" })));
  await expect(log(page)).toContainText("Streamed line 19");
  await expect.poll(() => fromEnd(page)).toBeLessThan(2);
  server.sockets[0].send(delta(32, say("e2e-1", "e52", `${tall}\n${tall}`, { itemId: "i", phase: "partial" })));
  await expect.poll(() => fromEnd(page)).toBeLessThan(2);

  await scrollLog(page, 200);
  await expect(latest(page)).toBeVisible();
  server.sockets[0].send(delta(33, say("e2e-1", "e53", "Arrived while reading.")));
  await expect(log(page)).toContainText("Arrived while reading.");
  expect(await scrollTop(page)).toBe(200);
  await latest(page).click();
  await expect.poll(() => fromEnd(page)).toBeLessThan(2);
  await expect(latest(page)).toHaveCount(0);
  await expect(log(page)).toBeFocused();
});

test("growth and a shorter window never hide what is below the thread", async ({ page }) => {
  const readOnly = (instanceId: string): string =>
    snapshot(instanceId, thread(instanceId, 21, 50), {
      capabilities: { ...supported, send: { support: "unavailable", reason: "Sending is not confirmed for this CLI version" } },
    });
  const server = await openApp(page, readOnly);
  await expect(button(page, "Open Terminal")).toBeInViewport();
  server.sockets[0].send(delta(31, say("e2e-1", "e51", tall)));
  await page.setViewportSize({ width: 1440, height: 500 });
  await expect(button(page, "Open Terminal")).toBeInViewport();
  await expect.poll(() => fromEnd(page)).toBeLessThan(2);
  expect(await page.evaluate(() => document.scrollingElement!.scrollHeight - window.innerHeight)).toBeLessThanOrEqual(0);
});

test("loads earlier messages near the top without moving what is on screen", async ({ page }) => {
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let asked: number = 0;
  await openApp(page, longWithHistory, {
    older: async (route) => {
      asked += 1;
      await held;
      await route.fulfill({ json: olderPage(null) });
    },
  });
  await expect.poll(() => fromEnd(page)).toBeLessThan(2);
  await expect(button(page, "Load earlier messages")).toBeAttached();
  expect(asked).toBe(0);
  await scrollLog(page, 60);
  await expect(log(page)).toContainText("Loading earlier messages");
  const before: number = await offsetOf(page, "Message 22 of e2e-1.");
  release();
  await expect(log(page)).toContainText("Message 1 of e2e-1.");
  await expect.poll(async () => Math.abs((await offsetOf(page, "Message 22 of e2e-1.")) - before)).toBeLessThanOrEqual(1);
  await expect(log(page).getByText("Message 21 of e2e-1.")).toHaveCount(1);
  await expect(button(page, "Load earlier messages")).toHaveCount(0);
  expect(asked).toBe(1);
});

test("a button that goes away leaves the focus on the thread", async ({ page }) => {
  await openApp(page, (id) => snapshot(id, thread(id, 21, 23), { before: "h1" }), {
    older: (route) => route.fulfill({ json: olderPage(null) }),
  });
  await button(page, "Load earlier messages").click();
  await expect(log(page)).toContainText("Message 1 of e2e-1.");
  await expect(log(page)).toBeFocused();
});

test("says when a page fails, asks no more until Retry", async ({ page }) => {
  let asked: number = 0;
  await openApp(page, longWithHistory, {
    older: (route) => {
      asked += 1;
      return route.fulfill({ json: asked === 1 ? { nonsense: true } : olderPage(null) });
    },
  });
  await expect.poll(() => fromEnd(page)).toBeLessThan(2);
  await scrollLog(page, 60);
  await expect(log(page)).toContainText("Could not load earlier messages");
  await scrollLog(page, 40);
  await page.waitForTimeout(300);
  expect(asked).toBe(1);
  await log(page).getByRole("button", { name: "Retry" }).click();
  await expect(log(page)).toContainText("Message 1 of e2e-1.");
  expect(asked).toBe(2);
});

test("keeps each instance where it was left, across instances and tabs", async ({ page }) => {
  await openApp(page, long);
  await expect.poll(() => fromEnd(page)).toBeLessThan(2);
  await scrollLog(page, 300);
  await expect(latest(page)).toBeVisible();
  await page.getByRole("button", { name: /web-app/ }).first().click();
  await tab(page, "Conversation").click();
  await expect(log(page)).toContainText("Message 50 of e2e-2.");
  await expect.poll(() => fromEnd(page)).toBeLessThan(2);
  await page.getByRole("button", { name: /api-gateway/ }).first().click();
  await tab(page, "Conversation").click();
  await expect(log(page)).toContainText("Message 50 of e2e-1.");
  await expect.poll(() => scrollTop(page)).toBe(300);
  await tab(page, "Terminal").click();
  await tab(page, "Conversation").click();
  await expect.poll(() => scrollTop(page)).toBe(300);
});

const withRead = (support: string, reason: string) => (instanceId: string): string =>
  snapshot(instanceId, [], { capabilities: { ...supported, read: { support, reason } } });

const states: { name: string; answer: Server["answer"]; says: string[]; buttons: string[] }[] = [
  { name: "loading", answer: null, says: ["Loading the conversation"], buttons: [] },
  {
    name: "missing source",
    answer: withRead("unknown", "The agent has not written a transcript yet"),
    says: ["Waiting for conversation", "has not written a transcript yet"],
    buttons: ["Open Terminal"],
  },
  {
    name: "unsupported",
    answer: withRead("unavailable", "Custom commands are terminal only"),
    says: ["Conversation is not available for this session", "Custom commands are terminal only"],
    buttons: ["Open Terminal"],
  },
  { name: "empty", answer: (id) => snapshot(id, []), says: ["No messages yet"], buttons: ["Open Terminal"] },
  {
    name: "error",
    answer: () => JSON.stringify({ schemaVersion: 1, type: "error", error: { code: "boom", message: "The transcript is unreadable", retryable: true } }),
    says: ["Could not load the conversation", "The transcript is unreadable"],
    buttons: ["Retry", "Open Terminal"],
  },
];

for (const state of states) {
  test(`${state.name} has its own words and buttons`, async ({ page }) => {
    await openApp(page, state.answer);
    for (const words of state.says) await expect(notice(page)).toContainText(words);
    await expect(panel(page).getByRole("button")).toHaveText(state.buttons);
  });
}

test("marks incomplete history at the top of the thread, with Retry", async ({ page }) => {
  const server = await openApp(page, (id) => snapshot(id, thread(id, 21, 23), { incomplete: true }));
  await expect(log(page)).toContainText("Older history is missing");
  await log(page).getByRole("button", { name: "Retry" }).click();
  await expect.poll(() => server.sockets.length).toBe(2);
});

test("stale content says when it was last current and stops asking for history", async ({ page }) => {
  const server = await openApp(page, longWithHistory);
  await expect(log(page)).toContainText("Message 50 of e2e-1.");
  server.answer = null;
  await server.sockets[0].close({ code: 1012 });
  await expect(notice(page)).toContainText("Showing the last content received.");
  await expect(notice(page)).toContainText("Last up to date at 12:00.");
  await expect(button(page, "Load earlier messages")).toBeDisabled();
});

test("Retry only reads again, and Open Terminal goes to the Terminal tab", async ({ page }) => {
  const server = await openApp(page, long);
  await expect(log(page)).toContainText("Message 50 of e2e-1.");
  server.answer = null;
  await server.sockets[0].close({ code: 4008 });
  await expect(button(page, "Retry")).toBeVisible();
  server.answer = long;
  await button(page, "Retry").click();
  await expect(notice(page)).toHaveText("");
  expect(server.sockets).toHaveLength(2);
  expect(server.mutations).toEqual([]);
  expect(server.terminals.opens.get("e2e-1")).toBe(1);

  server.answer = null;
  await server.sockets[1].close({ code: 4008 });
  await button(page, "Open Terminal").click();
  await expect(tab(page, "Terminal")).toHaveAttribute("aria-selected", "true");
  // xterm would take the focus two frames after showing.
  await page.waitForTimeout(300);
  await expect(tab(page, "Terminal")).toBeFocused();
  await expect(page.locator(".xterm:visible")).toHaveCount(1);
});

test("a crash in the conversation view leaves the terminal working", async ({ page }) => {
  // Fails only the call made by the conversation's own time formatter.
  await page.addInitScript(() => {
    const original = Date.prototype.toLocaleTimeString;
    Date.prototype.toLocaleTimeString = function (this: Date, ...args) {
      if ((window as { breakClock?: boolean }).breakClock && new Error().stack?.includes("conversationView")) throw new Error("broken");
      return original.apply(this, args as []);
    };
  });
  const server = await openApp(page, long);
  await expect(log(page)).toContainText("Message 50 of e2e-1.");
  await page.evaluate(() => ((window as { breakClock?: boolean }).breakClock = true));
  server.answer = null;
  await server.sockets[0].close({ code: 1012 });
  await expect(panel(page)).toContainText("The conversation view stopped working");
  await expect(tab(page, "Terminal")).toBeEnabled();
  await page.evaluate(() => ((window as { breakClock?: boolean }).breakClock = false));
  server.answer = long;
  await button(page, "Retry").click();
  await expect(log(page)).toContainText("Message 50 of e2e-1.");

  await page.evaluate(() => ((window as { breakClock?: boolean }).breakClock = true));
  server.answer = null;
  await server.sockets[server.sockets.length - 1].close({ code: 1012 });
  await button(page, "Open Terminal").click();
  await expect(page.locator(".xterm:visible")).toHaveCount(1);
  expect(server.mutations).toEqual([]);
});

for (const [name, width] of [["wide", 1440], ["narrow", 1024]] as const) {
  for (const theme of THEMES) {
    test(`conversation error ${name} ${theme}`, async ({ page }) => {
      await openApp(page, states[states.length - 1].answer, { width, theme });
      await expect(button(page, "Retry")).toBeVisible();
      const axe = await new AxeBuilder({ page }).include('[role="tabpanel"]').analyze();
      expect(axe.violations).toEqual([]);
      await expect(page).toHaveScreenshot(`conversation-error-${name}-${theme}.png`);
    });

    test(`conversation stale ${name} ${theme}`, async ({ page }) => {
      const server = await openApp(page, longWithHistory, { width, theme });
      await expect.poll(() => fromEnd(page)).toBeLessThan(2);
      server.answer = null;
      await server.sockets[0].close({ code: 1012 });
      await expect(notice(page)).toContainText("Last up to date at 12:00.");
      await scrollLog(page, 400);
      await expect(latest(page)).toBeVisible();
      const axe = await new AxeBuilder({ page }).include('[role="tabpanel"]').analyze();
      expect(axe.violations).toEqual([]);
      await expect(page).toHaveScreenshot(`conversation-stale-${name}-${theme}.png`);
    });
  }
}
