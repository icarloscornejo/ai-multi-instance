import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page, type WebSocketRoute } from "@playwright/test";
import { FIXED_ISO, THEMES, mockApi, stubTerminalSocket, type SocketStub, type Theme } from "./fixtures";

const AT: string = FIXED_ISO;
const capabilities = Object.fromEntries(
  ["read", "send", "interrupt", "approvals", "questions", "attachments", "slashCommands", "plans", "subagents"].map((name) => [name, { support: "supported" }]),
);

const event = (instanceId: string, eventId: string, extra: object): object => ({
  conversationKey: `k-${instanceId}`,
  eventId,
  timestamp: AT,
  source: "transcript",
  ...extra,
});

const say = (instanceId: string, eventId: string, role: "user" | "assistant", text: string): object =>
  event(instanceId, eventId, { kind: "message", role, text, phase: "final" });

const snapshot = (instanceId: string, events: object[], extra: object = {}): string =>
  JSON.stringify({
    schemaVersion: 1,
    type: "snapshot",
    identity: { conversationKey: `k-${instanceId}`, instanceId, provider: "claude", sessionId: "s", generation: "g", epoch: "p1" },
    capabilities,
    status: "idle",
    events,
    before: null,
    after: { conversationKey: `k-${instanceId}`, epoch: "p1", seq: events.length },
    ...extra,
  });

const thread = (instanceId: string): object[] => [
  say(instanceId, "e1", "user", `Add a health check to ${instanceId}.`),
  say(instanceId, "e2", "assistant", "I will add the route and its test.\nThen I run the suite."),
  event(instanceId, "e3", { kind: "tool_call", callId: "c1", name: "Edit" }),
  event(instanceId, "e4", { kind: "tool_result", callId: "c1", status: "success" }),
  say(instanceId, "e5", "assistant", "Done. All tests pass."),
];

interface Server {
  terminals: SocketStub;
  conversations: { instanceId: string; socket: WebSocketRoute }[];
  // false: a conversation socket opens and gets nothing.
  answering: boolean;
  // Non GET calls after the page loaded.
  mutations: string[];
}

// needs: api-gateway has been waiting for the person, so the N shortcut opens it.
async function openApp(page: Page, width = 1440, theme: Theme = "light", needs = false): Promise<Server> {
  await page.setViewportSize({ width, height: width > 767 ? 900 : 844 });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript((stored: string) => localStorage.setItem("ccdash.theme", stored), theme);
  await mockApi(page, "app");
  if (needs) {
    await page.route("**/api/instances/agent-states", (route) =>
      route.fulfill({ json: { "e2e-1": { state: "waiting", updatedAt: FIXED_ISO, needSince: FIXED_ISO } } }),
    );
  }
  const server: Server = { terminals: await stubTerminalSocket(page), conversations: [], answering: true, mutations: [] };
  // Registered after the terminal stub, so it wins for its own paths.
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/conversation/"),
    (socket) => {
      const instanceId: string = new URL(socket.url()).pathname.split("/").pop() ?? "";
      server.conversations.push({ instanceId, socket });
      if (server.answering) socket.send(snapshot(instanceId, thread(instanceId)));
    },
  );
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  if (width <= 767) await page.getByText("api-gateway").first().click();
  await expect.poll(() => server.terminals.readyIds.has("e2e-1")).toBe(true);
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/") && request.method() !== "GET") server.mutations.push(`${request.method()} ${pathname}`);
  });
  return server;
}

const tab = (page: Page, name: string): Locator => page.getByRole("tablist", { name: "Session views" }).getByRole("tab", { name, exact: true });
const conversation = (page: Page): Locator => page.getByRole("tabpanel", { name: "Conversation" });
const terminal = (page: Page): Locator => page.locator(".xterm:visible");
const xtermInput = (page: Page): Locator => page.locator(".xterm:visible .xterm-helper-textarea");

test("switching views keeps the same xterm, opens no terminal socket and asks the server for nothing else", async ({ page }) => {
  const server = await openApp(page);
  await expect(page.getByRole("tablist", { name: "Session views" }).getByRole("tab")).toHaveText(["Terminal", "Conversation", "Details"]);
  await terminal(page).evaluate((node) => node.setAttribute("data-first", ""));
  expect(server.conversations).toHaveLength(0);
  for (const name of ["Conversation", "Details", "Conversation", "Terminal"]) await tab(page, name).click();
  await expect(terminal(page)).toHaveAttribute("data-first", "");
  expect(server.terminals.opens.get("e2e-1")).toBe(1);
  expect(server.mutations).toEqual([]);
});

test("shows the conversation of the selected session only", async ({ page }) => {
  const server = await openApp(page);
  await tab(page, "Conversation").click();
  await expect(conversation(page)).toContainText("Add a health check to e2e-1.");
  await expect(terminal(page)).toHaveCount(0);
  await page.getByRole("button", { name: /web-app/ }).first().click();
  await tab(page, "Conversation").click();
  await expect(conversation(page)).toContainText("Add a health check to e2e-2.");
  await expect(conversation(page)).not.toContainText("e2e-1");
  expect(server.conversations.map((entry) => entry.instanceId)).toEqual(["e2e-1", "e2e-2"]);
});

test("keeps the content, marked stale, until the reconnect snapshot", async ({ page }) => {
  const server = await openApp(page);
  await tab(page, "Conversation").click();
  await expect(conversation(page)).toContainText("All tests pass.");
  const stale: Locator = conversation(page).getByRole("status");
  await expect(stale).toHaveText("");
  server.answering = false;
  await server.conversations[0].socket.close({ code: 1012 });
  await expect(stale).toContainText("Showing the last content received.");
  await expect(conversation(page)).toContainText("All tests pass.");
  await expect.poll(() => server.conversations.length).toBe(2);
  server.conversations[1].socket.send(snapshot("e2e-1", [...thread("e2e-1"), say("e2e-1", "e6", "assistant", "Back again.")]));
  await expect(stale).toHaveText("");
  await expect(conversation(page)).toContainText("Back again.");
});

test("says why when this session cannot be read", async ({ page }) => {
  const server = await openApp(page);
  server.answering = false;
  await tab(page, "Conversation").click();
  await expect(conversation(page)).toContainText("Loading the conversation");
  await expect.poll(() => server.conversations.length).toBe(1);
  server.conversations[0].socket.send(
    snapshot("e2e-1", [], { capabilities: { ...capabilities, read: { support: "unavailable", reason: "Custom commands are terminal only" } } }),
  );
  await expect(conversation(page)).toContainText("Conversation is not available for this session");
  await expect(conversation(page)).toContainText("Custom commands are terminal only");
  await tab(page, "Terminal").click();
  await expect(terminal(page)).toHaveCount(1);
});

test("arrows, Home and End move selection and focus along the tabs; a click still focuses the terminal", async ({ page }) => {
  await openApp(page);
  await tab(page, "Conversation").click();
  await page.keyboard.press("ArrowLeft");
  await expect(tab(page, "Terminal")).toHaveAttribute("aria-selected", "true");
  // xterm would take the focus two frames after showing.
  await page.waitForTimeout(300);
  await expect(tab(page, "Terminal")).toBeFocused();
  await page.keyboard.press("End");
  await expect(tab(page, "Details")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(tab(page, "Conversation")).toBeFocused();
  await expect(conversation(page)).toBeVisible();
  await page.keyboard.press("Home");
  await page.waitForTimeout(300);
  await expect(tab(page, "Terminal")).toBeFocused();
  await tab(page, "Details").click();
  await tab(page, "Terminal").click();
  await expect(xtermInput(page)).toBeFocused();
});

test("deleting a session chosen by keyboard still focuses the next terminal", async ({ page }) => {
  await openApp(page);
  await tab(page, "Conversation").click();
  await page.keyboard.press("ArrowLeft");
  await page.getByRole("complementary", { name: "Inspector" }).getByRole("button", { name: "Close instance" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(xtermInput(page)).toBeFocused();
});

test("the N shortcut from a keyboard chosen tab focuses the terminal it opens", async ({ page }) => {
  await openApp(page, 1440, "light", true);
  await page.getByRole("button", { name: /web-app/ }).first().click();
  await tab(page, "Conversation").click();
  await page.keyboard.press("ArrowLeft");
  await expect(tab(page, "Terminal")).toBeFocused();
  await expect(page.getByRole("button", { name: /^Needs you/ })).toContainText("1");
  await page.keyboard.press("n");
  await expect(page.getByRole("banner")).toContainText("api-gateway");
  await expect(xtermInput(page)).toBeFocused();
});

test("narrowing the window to a phone keeps the Conversation tab", async ({ page }) => {
  await openApp(page);
  await tab(page, "Conversation").click();
  await expect(conversation(page)).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  // Narrowing lands on the phone home; the session is one tap away.
  await expect(page.getByRole("tablist", { name: "Session views" })).toHaveCount(0);
  await page.getByText("api-gateway").first().click();
  await expect(tab(page, "Conversation")).toHaveAttribute("aria-selected", "true");
  await expect(conversation(page)).toBeVisible();
  await expect(terminal(page)).toHaveCount(0);
  await expect(page.getByTitle("Escape", { exact: true })).toHaveCount(0);
  await tab(page, "Terminal").click();
  await expect(terminal(page)).toHaveCount(1);
  await expect(page.getByTitle("Escape", { exact: true })).toBeVisible();
});

for (const [name, width] of [["wide", 1440], ["narrow", 1024]] as const) {
  for (const theme of THEMES) {
    test(`conversation tab ${name} ${theme}`, async ({ page }) => {
      await openApp(page, width, theme);
      await tab(page, "Conversation").click();
      await expect(conversation(page)).toContainText("All tests pass.");
      const axe = await new AxeBuilder({ page }).include('[role="tabpanel"]').include('[role="tablist"]').analyze();
      expect(axe.violations).toEqual([]);
      await expect(page).toHaveScreenshot(`conversation-${name}-${theme}.png`);
    });
  }
}
