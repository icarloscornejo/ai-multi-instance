import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { AgentStatesResponse, Instance } from "../src/types";
import { FIXED_ISO, INSTANCES, THEMES, mockApi, type RecordedRequest, type SocketStub } from "./fixtures";

const minutesAgo = (minutes: number): string => new Date(Date.parse(FIXED_ISO) - minutes * 60_000).toISOString();
const BASE: Instance = INSTANCES[0];
const instance = (id: string, extra: Partial<Instance> = {}): Instance => ({ ...BASE, id, label: id, tmuxSession: id, ...extra });
const list = (): Instance[] => [
  instance("kestra", { orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7 } } }),
  instance("child-a", { parentId: "kestra", worktree: { sourcePath: "/Users/dev/projects/shop", branch: "MI-1-a", created: true } }),
  instance("child-b", { parentId: "kestra" }),
];
const STATES: AgentStatesResponse = {
  "child-a": { state: "idle", updatedAt: minutesAgo(5) },
  "child-b": { state: "waiting", updatedAt: minutesAgo(3), needSince: minutesAgo(3) },
};

interface Opened {
  stub: SocketStub;
  // Input frames, each as "<instance id> <data>".
  sent: string[];
  requests: RecordedRequest[];
  unmocked: string[];
}

async function openApp(page: Page, { width = 1440, deleteWarning = "" } = {}): Promise<Opened> {
  await page.setViewportSize({ width, height: width > 767 ? 900 : 844 });
  await page.clock.setFixedTime(FIXED_ISO);
  const requests: RecordedRequest[] = [];
  const unmocked: string[] = await mockApi(page, "app", { requests });
  let instances: Instance[] = list();
  await page.route(
    (url) => url.pathname.startsWith("/api/instances") || url.pathname === "/api/history",
    async (route) => {
      const request = route.request();
      const method: string = request.method();
      const { pathname } = new URL(request.url());
      const json = (body: unknown): Promise<void> => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
      const target = /^\/api\/instances\/([^/]+)(\/detach)?$/.exec(pathname);
      if (target !== null && (method === "DELETE" || (method === "POST" && target[2] !== undefined))) {
        requests.push({ method, path: pathname, body: null });
        if (method === "DELETE") {
          instances = instances.filter((one) => one.id !== target[1]);
          return deleteWarning === "" ? route.fulfill({ status: 204 }) : json({ warning: deleteWarning });
        }
        instances = instances.map((one) => (one.id === target[1] ? { ...one, parentId: undefined } : one));
        return json({ id: target[1], detached: true });
      }
      if (method !== "GET") return route.fallback();
      if (pathname === "/api/history") return json([]);
      if (pathname === "/api/instances") return json(instances);
      if (pathname === "/api/instances/agent-states") return json(STATES);
      if (pathname.endsWith("/terminal-tail")) return json({ lines: ["Do you want to proceed?"] });
      if (pathname.endsWith("/session-data")) return json({ snapshot: null, stale: false, updatedAt: null });
      return route.fallback();
    },
  );
  // Own terminal stub: the shared one does not keep what the app types.
  const stub: SocketStub = { readyIds: new Set<string>(), opens: new Map<string, number>() };
  const sent: string[] = [];
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/"),
    (socket) => {
      const id: string = new URL(socket.url()).pathname.split("/").pop() ?? "";
      stub.opens.set(id, (stub.opens.get(id) ?? 0) + 1);
      socket.onMessage((message) => {
        const frame = JSON.parse(String(message)) as { type: string; data?: string };
        if (frame.type === "input") sent.push(`${id} ${frame.data}`);
        if (frame.type !== "ping") return;
        if (!stub.readyIds.has(id)) socket.send(`$ npm test  (${id})\r\n  12 passing\r\n`);
        // An empty binary frame is the server's pong.
        socket.send(Buffer.alloc(0));
        stub.readyIds.add(id);
      });
    },
  );
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  return { stub, sent, requests, unmocked };
}

const board = (page: Page): Locator => page.getByRole("region", { name: "Board", exact: true });
const card = (page: Page, name: string): Locator => board(page).locator("button[data-board-card]").filter({ hasText: name });
const panel = (page: Page, name: string): Locator => page.getByRole("dialog", { name, exact: true });
const button = (scope: Locator, name: string): Locator => scope.getByRole("button", { name, exact: true });
const details = (scope: Locator): Promise<void> => scope.getByRole("tab", { name: "Details", exact: true }).click();

async function openBoard(page: Page, width = 1440): Promise<void> {
  if (width <= 767) await page.getByRole("button", { name: /kestra \d+ child sessions/ }).click();
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Board" }).click();
}

test("a card opens the panel over the board; wide, switch, close, one socket each", async ({ page }) => {
  const { stub, sent, unmocked } = await openApp(page);
  await openBoard(page);
  await card(page, "child-a").click();

  const first = panel(page, "child-a");
  for (const text of ["Idle", "Claude Code · $1.32", "child-a · kestra"]) await expect(first).toContainText(text);
  await expect(first.getByRole("heading", { name: "child-a" })).toBeFocused();
  await details(first);
  for (const text of ["shop", "feature/checkout", "claude-opus-4-5", "Uptime"]) await expect(first.getByRole("tabpanel")).toContainText(text);
  await expect(first.locator(".xterm:visible")).toHaveCount(0);
  await first.getByRole("tab", { name: "Terminal" }).click();
  await expect(first.locator(".xterm:visible")).toHaveCount(1);
  await expect(board(page)).toBeVisible();
  await expect.poll(() => stub.readyIds.has("child-a")).toBe(true);

  const narrow: number = (await first.boundingBox())?.width ?? 0;
  await button(first, "Wide panel").click();
  expect((await first.boundingBox())?.width ?? 0).toBeGreaterThan(narrow);

  await first.getByRole("heading").focus();
  await page.keyboard.press("j");
  await expect(panel(page, "child-b")).toBeVisible();
  await page.keyboard.press("j");
  await expect(first).toBeVisible();
  await page.keyboard.press("k");
  await expect(panel(page, "child-b")).toBeVisible();
  await expect.poll(() => stub.readyIds.has("child-b")).toBe(true);

  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(card(page, "child-a")).toBeFocused();
  await card(page, "child-a").click();
  expect(stub.opens.get("child-a")).toBe(1);
  expect(stub.opens.get("child-b")).toBe(1);
  expect(sent).toEqual([]);
  expect(unmocked).toEqual([]);
});

test("shortcuts stay in the terminal, Ctrl+C reaches only the child, Open full keeps its socket", async ({ page }) => {
  const { stub, sent } = await openApp(page);
  await expect.poll(() => stub.readyIds.has("kestra")).toBe(true);
  await openBoard(page);
  await card(page, "child-a").click();
  const open = panel(page, "child-a");
  await expect.poll(() => stub.readyIds.has("child-a")).toBe(true);

  await open.locator(".xterm:visible .xterm-helper-textarea").focus();
  await page.keyboard.press("j");
  await page.keyboard.press("Escape");
  await expect(open).toBeVisible();
  await expect.poll(() => sent).toEqual(["child-a j", "child-a \u001b"]);

  await details(open);
  await button(open, "Send Ctrl+C").click();
  await expect.poll(() => sent.at(-1)).toBe("child-a \u0003");
  await expect(page.locator("input[type=text]:visible")).toHaveCount(0);

  await button(open, "Open full").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(board(page)).toHaveCount(0);
  await expect(page.getByRole("banner").getByText("child-a")).toBeVisible();
  expect(stub.opens.get("child-a")).toBe(1);
});

test("Needs you opens the panel without leaving the list, and Restart needs idle", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "Needs you, 1 sessions" }).click();
  const needs = page.getByRole("region", { name: "Needs you" });
  await needs.getByRole("button", { name: "Respond" }).click();
  const open = panel(page, "child-b");
  await expect(open).toBeVisible();
  await expect(needs).toBeVisible();
  await details(open);
  await expect(button(open, "Restart")).toBeDisabled();
  await open.getByRole("heading", { name: "child-b" }).focus();
  await page.keyboard.press("Escape");
  await expect(open).toHaveCount(0);
  await expect(needs.getByRole("button", { name: "Respond" })).toBeFocused();

  await needs.getByRole("button", { name: "Respond" }).click();
  await button(open, "Next session").click();
  await details(panel(page, "child-a"));
  await expect(button(panel(page, "child-a"), "Restart")).toBeEnabled();
  await button(panel(page, "child-a"), "Restart").click();
  await expect(page.getByRole("dialog", { name: "Restart session" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel(page, "child-a")).toBeVisible();
});

test("Cancel session confirms, keeps its words with a warning, and closes the panel", async ({ page }) => {
  const { requests } = await openApp(page, { deleteWarning: "The worktree was kept." });
  await openBoard(page);
  await card(page, "child-a").click();
  await details(panel(page, "child-a"));
  await button(panel(page, "child-a"), "Cancel session").click();
  const confirm = page.getByRole("dialog", { name: "Cancel session" });
  await expect(button(confirm, "Keep session")).toBeVisible();
  expect(requests).toEqual([]);
  await button(confirm, "Cancel session").click();
  await expect(confirm).toContainText("was cancelled. The worktree was kept.");
  expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual(["DELETE /api/instances/child-a"]);
  await button(confirm, "Close").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(card(page, "child-a")).toHaveCount(0);
});

test("Detach confirms, calls the route and closes the panel at once", async ({ page }) => {
  const { requests } = await openApp(page);
  await openBoard(page);
  await card(page, "child-a").click();
  await details(panel(page, "child-a"));
  await button(panel(page, "child-a"), "Detach from orchestrator").click();
  const confirm = page.getByRole("dialog", { name: "Detach session" });
  expect(requests).toEqual([]);
  await button(confirm, "Detach").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(card(page, "child-a")).toHaveCount(0, { timeout: 2_000 });
  expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual(["POST /api/instances/child-a/detach"]);
});

test("mobile: full screen, key bar types into the child, above the keyboard, Back closes", async ({ page }) => {
  const { stub, sent } = await openApp(page, { width: 390 });
  await openBoard(page, 390);
  await card(page, "child-a").click();
  const open = panel(page, "child-a");
  expect(await open.boundingBox()).toMatchObject({ x: 0, y: 0, width: 390, height: 844 });
  await expect.poll(() => stub.readyIds.has("child-a")).toBe(true);

  await button(open, "Esc").click();
  await expect.poll(() => sent).toEqual(["child-a \u001b"]);

  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport, "height", { configurable: true, get: () => 500 });
    window.visualViewport?.dispatchEvent(new Event("resize"));
  });
  await expect.poll(async () => (await open.boundingBox())?.height).toBe(500);
  const keyBox = await button(open, "Esc").boundingBox();
  expect((keyBox?.y ?? 999) + (keyBox?.height ?? 999)).toBeLessThanOrEqual(500);

  await page.goBack();
  await expect(open).toHaveCount(0);
  await expect(board(page)).toBeVisible();
});

test("mobile: a reload keeps the panel, and Back after Open full returns to the board", async ({ page }) => {
  await openApp(page, { width: 390 });
  await openBoard(page, 390);
  await card(page, "child-a").click();
  await page.reload();
  await expect(panel(page, "child-a")).toBeVisible();
  await button(panel(page, "child-a"), "Open full").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(board(page)).toHaveCount(0);
  await page.goBack();
  await expect(board(page)).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

for (const action of ["Cancel session", "Detach"] as const) {
  test(`mobile: ${action} closes the panel and one Back leaves the board`, async ({ page }) => {
    await openApp(page, { width: 390 });
    await openBoard(page, 390);
    await card(page, "child-a").click();
    await details(panel(page, "child-a"));
    await button(panel(page, "child-a"), action === "Detach" ? "Detach from orchestrator" : action).click();
    await page.getByRole("dialog").last().getByRole("button", { name: action, exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(board(page)).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window.history.state as { panel?: string } | null)?.panel)).toBeUndefined();
    await page.goBack();
    await expect(board(page)).toHaveCount(0);
  });
}

for (const theme of THEMES) {
  for (const width of [1440, 390]) {
    test(`session panel, ${theme}, ${width}`, async ({ page }) => {
      await page.addInitScript((stored: string) => localStorage.setItem("ccdash.theme", stored), theme);
      const { stub } = await openApp(page, { width });
      await openBoard(page, width);
      await card(page, "child-a").click();
      await expect.poll(() => stub.readyIds.has("child-a")).toBe(true);
      await expect(panel(page, "child-a")).toContainText("$1.32");
      await expect(page).toHaveScreenshot(`panel-${theme}-${width}.png`);
      const { violations } = await new AxeBuilder({ page }).include("[data-session-panel]").exclude(".xterm").analyze();
      expect(violations.map((violation) => violation.id)).toEqual([]);
    });
  }
}
