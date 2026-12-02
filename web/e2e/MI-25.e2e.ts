import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { AgentStatesResponse, Instance, SessionData, SessionSnapshot } from "../src/types";
import { FIXED_ISO, INSTANCES, THEMES, mockApi } from "./fixtures";

const BASE: Instance = INSTANCES[0];
const instance = (id: string, extra: Partial<Instance> = {}): Instance => ({ ...BASE, id, label: id, tmuxSession: id, ...extra });
const LIST: Instance[] = [
  instance("kestra", { orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7 } } }),
  instance("child-a", { parentId: "kestra" }),
];

const SNAPSHOT: SessionSnapshot = {
  stages: { names: ["Inspect", "Prepare", "Verify"], current: 1 },
  question: { text: "Preserve the existing interface?", options: [{ label: "Preserve", text: "Preserve it.\r\n" }] },
  cost: 2.5,
  budget: 5,
  events: [
    { time: Date.parse(FIXED_ISO) - 60_000, text: "Preparation started", severity: "warning", link: "https://example.com/run" },
    { time: Date.parse(FIXED_ISO) - 120_000, text: "x".repeat(400) },
    ...Array.from({ length: 6 }, (_, index) => ({ time: index, text: `Older step ${index}` })),
  ],
  tabs: [
    { name: "Notes", type: "markdown", content: `## Notes\n- **keep** compatibility\n\n${"line\n\n".repeat(80)}` },
    { name: "Checks", type: "table", columns: ["Check", "Result"], rows: [["Compatibility", "Pending"]] },
  ],
};

interface Server {
  data: SessionData;
  states: AgentStatesResponse;
  failRead: boolean;
  // Instance ids whose terminal socket is connected.
  ready: Set<string>;
  // Input frames, each as "<instance id> <data>".
  sent: string[];
  unmocked: string[];
}

async function openApp(page: Page, width = 1440): Promise<Server> {
  await page.setViewportSize({ width, height: width > 767 ? 900 : 844 });
  await page.clock.setFixedTime(FIXED_ISO);
  const server: Server = {
    data: { snapshot: SNAPSHOT, stale: false, updatedAt: FIXED_ISO },
    states: {
      kestra: { state: "waiting", updatedAt: FIXED_ISO },
      "child-a": { state: "waiting", updatedAt: FIXED_ISO },
    },
    failRead: false,
    ready: new Set<string>(),
    sent: [],
    unmocked: await mockApi(page, "app"),
  };
  await page.route(
    (url) => url.pathname.startsWith("/api/instances") || url.pathname === "/api/history",
    async (route) => {
      const { pathname } = new URL(route.request().url());
      const json = (body: unknown): Promise<void> => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
      if (route.request().method() !== "GET") return route.fallback();
      if (pathname === "/api/history") return json([]);
      if (pathname === "/api/instances") return json(LIST);
      if (pathname === "/api/instances/agent-states") return json(server.states);
      if (pathname.endsWith("/terminal-tail")) return json({ lines: [] });
      if (pathname.endsWith("/session-data")) return server.failRead ? route.fulfill({ status: 500 }) : json(server.data);
      return route.fallback();
    },
  );
  const { ready } = server;
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/"),
    (socket) => {
      const id: string = new URL(socket.url()).pathname.split("/").pop() ?? "";
      socket.onMessage((message) => {
        const frame = JSON.parse(String(message)) as { type: string; data?: string };
        if (frame.type === "input") server.sent.push(`${id} ${frame.data}`);
        if (frame.type !== "ping") return;
        if (!ready.has(id)) socket.send(`$ npm test  (${id})\r\n`);
        socket.send(Buffer.alloc(0));
        ready.add(id);
      });
    },
  );
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  return server;
}

async function openPanel(page: Page, server: Server, width = 1440): Promise<Locator> {
  if (width <= 767) await page.getByText("kestra", { exact: true }).first().click();
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Board" }).click();
  await page.getByRole("region", { name: "Board", exact: true }).locator("button[data-board-card]").filter({ hasText: "child-a" }).click();
  const panel: Locator = page.getByRole("dialog", { name: "child-a", exact: true });
  await expect(panel.locator(".xterm:visible")).toHaveCount(1);
  await expect.poll(() => server.ready.has("child-a")).toBe(true);
  return panel;
}

const option = (scope: Locator): Locator => scope.getByRole("button", { name: "Preserve", exact: true });

test("panel shows the supplied data and an option types its literal text once, without Enter", async ({ page }) => {
  const server = await openApp(page);
  const panel = await openPanel(page, server);
  for (const text of ["Inspect", "Prepare", "Current", "Verify", "Preserve the existing interface?"]) {
    await expect(panel).toContainText(text);
  }
  await panel.getByRole("tab", { name: "Details" }).click();
  for (const text of ["External cost", "$2.50", "$5.00", "Preparation started", "warning"]) await expect(panel).toContainText(text);
  await expect(panel.getByRole("link", { name: "Link" })).toHaveAttribute("href", "https://example.com/run");
  await panel.getByRole("tab", { name: "Notes" }).click();
  await expect(panel.getByRole("tabpanel")).toContainText("keep");
  await panel.getByRole("tab", { name: "Checks" }).click();
  await expect(panel.getByRole("cell", { name: "Pending" })).toBeVisible();
  await panel.getByRole("tab", { name: "Checks" }).press("ArrowLeft");
  await expect(panel.getByRole("tab", { name: "Notes" })).toBeFocused();
  await expect(panel.getByRole("tabpanel")).toContainText("keep");

  await option(panel).click();
  await expect(panel).toContainText("Press Enter");
  await expect(option(panel)).toBeDisabled();
  expect(server.sent).toEqual(["child-a Preserve it.  "]);

  await panel.getByRole("button", { name: "Close panel" }).click();
  await page.getByRole("region", { name: "Board", exact: true }).locator("button[data-board-card]").filter({ hasText: "child-a" }).click();
  await expect(option(panel)).toBeDisabled();
  expect(server.sent).toHaveLength(1);
  expect(server.unmocked).toEqual([]);
});

const REFUSALS: [string, (server: Server) => void][] = [
  ["the question changed", (server) => (server.data = { ...server.data, snapshot: { question: { text: "Other?" } } })],
  ["the session is no longer waiting", (server) => (server.states = { "child-a": { state: "working", updatedAt: FIXED_ISO } })],
  ["the data went stale", (server) => (server.data = { ...server.data, stale: true })],
  ["the read fails", (server) => (server.failRead = true)],
  ["the state read has no entry", (server) => (server.states = {})],
];

for (const [name, change] of REFUSALS) {
  test(`nothing is sent when ${name}`, async ({ page }) => {
    const server = await openApp(page);
    const panel = await openPanel(page, server);
    await expect(option(panel)).toBeEnabled();
    // Changed and clicked in one go, before a poll can disable the button.
    change(server);
    await option(panel).click();
    await expect(panel).toContainText("Nothing was sent");
    expect(server.sent).toEqual([]);
  });
}

test("nothing is sent when the panel closes while the answer is being checked", async ({ page }) => {
  const server = await openApp(page);
  const panel = await openPanel(page, server);
  await expect(option(panel)).toBeEnabled();
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/agent-states?fresh=1", async (route) => {
    await held;
    await route.fulfill({ contentType: "application/json", body: JSON.stringify(server.states) });
  });
  const asked = page.waitForRequest("**/agent-states?fresh=1");
  await option(panel).click();
  await asked;
  await panel.getByRole("button", { name: "Close panel" }).click();
  const answered = page.waitForResponse("**/agent-states?fresh=1");
  release();
  await answered;
  await page.getByRole("region", { name: "Board", exact: true }).locator("button[data-board-card]").filter({ hasText: "child-a" }).click();
  // Enabled again only once the abandoned answer released its lock.
  await expect(option(panel)).toBeEnabled();
  expect(server.sent).toEqual([]);
});

test("stale data is gray with its age and disabled", async ({ page }) => {
  const server = await openApp(page);
  server.data = { snapshot: SNAPSHOT, stale: true, updatedAt: new Date(Date.parse(FIXED_ISO) - 5 * 60_000).toISOString() };
  const panel = await openPanel(page, server);
  await expect(panel).toContainText("External data · updated 5m ago · last valid snapshot");
  await expect(option(panel)).toBeDisabled();
});

test("the desktop inspector shows the data and answers the active session", async ({ page }) => {
  const server = await openApp(page);
  const inspector: Locator = page.locator("aside").filter({ hasText: "External data" });
  await expect(inspector).toContainText("Prepare");
  await expect.poll(() => server.ready.has("kestra")).toBe(true);
  await option(inspector).click();
  await expect(inspector).toContainText("Press Enter");
  expect(server.sent).toEqual(["kestra Preserve it.  "]);
});

for (const width of [1440, 390]) {
  test(`long content wraps and leaves room for the terminal, ${width}`, async ({ page }) => {
    const server = await openApp(page, width);
    const panel = await openPanel(page, server, width);
    // The long event is on Details; the room for the terminal is measured on its own tab.
    await panel.getByRole("tab", { name: "Details" }).click();
    await expect(panel).toContainText("x".repeat(40));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const overflowing: boolean = await panel.evaluate((node) =>
      [...node.querySelectorAll("[data-external]")].some((block) => block.scrollWidth > block.clientWidth),
    );
    expect(overflowing).toBe(false);
    await panel.getByRole("tab", { name: "Terminal" }).click();
    const panelHeight: number = (await panel.boundingBox())?.height ?? 0;
    const terminalHeight: number = (await panel.locator(".xterm:visible").boundingBox())?.height ?? 0;
    expect(terminalHeight).toBeGreaterThan(panelHeight * 0.3);
  });
}

test("the mobile settings sheet shows the data", async ({ page }) => {
  await openApp(page, 390);
  await page.getByText("kestra", { exact: true }).first().click();
  await page.getByRole("button", { name: "Session actions" }).click();
  await page.getByText("Instance settings").click();
  await expect(page.getByRole("dialog")).toContainText("External data");
  await expect(page.getByRole("dialog")).toContainText("Prepare");
});

for (const theme of THEMES) {
  for (const width of [1440, 390]) {
    test(`external data, ${theme}, ${width}`, async ({ page }) => {
      await page.addInitScript((stored: string) => localStorage.setItem("ccdash.theme", stored), theme);
      const server = await openApp(page, width);
      const panel = await openPanel(page, server, width);
      await expect(option(panel)).toBeEnabled();
      await expect(page).toHaveScreenshot(`external-${theme}-${width}.png`);
      const { violations } = await new AxeBuilder({ page }).include("[data-external]").analyze();
      expect(violations.map((violation) => violation.id)).toEqual([]);
    });
  }
}
