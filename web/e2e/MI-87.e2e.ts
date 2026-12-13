import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { AgentStatesResponse, Instance, SessionTab } from "../src/types";
import { FIXED_ISO, INSTANCES, THEMES, mockApi, stubTerminalSocket, type SocketStub, type Theme } from "./fixtures";

const BASE: Instance = INSTANCES[0];
const instance = (id: string, extra: Partial<Instance> = {}): Instance => ({ ...BASE, id, label: id, tmuxSession: id, ...extra });

const LIST: Instance[] = [
  instance("kestra", { orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7, maxChildren: 40 } } }),
  instance("child-wait", { parentId: "kestra" }),
  instance("child-work", { parentId: "kestra" }),
  instance("solo"),
  instance("shell", { provider: "custom", shellOnly: true }),
];

const STATES: AgentStatesResponse = {
  "child-wait": { state: "waiting", updatedAt: FIXED_ISO, needSince: FIXED_ISO },
  "child-work": { state: "working", updatedAt: FIXED_ISO },
};

const EXTERNAL: SessionTab[] = [
  { name: "Conversation", type: "markdown", content: "Producer notes." },
  { name: "Notes", type: "markdown", content: "Other notes." },
];

const capabilities = Object.fromEntries(
  ["read", "send", "interrupt", "approvals", "questions", "attachments", "slashCommands", "plans", "subagents"].map((name) => [name, { support: "supported" }]),
);

const snapshot = (instanceId: string, extra: object = {}): string => {
  const events: object[] = [
    { conversationKey: `k-${instanceId}`, eventId: "e1", timestamp: FIXED_ISO, source: "transcript", kind: "message", role: "assistant", text: `Working on ${instanceId}.`, phase: "final" },
  ];
  return JSON.stringify({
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
};

interface Opened {
  terminals: SocketStub;
  conversations: string[];
}

interface Options {
  width?: number;
  theme?: Theme;
  stored?: Record<string, string>;
  unavailable?: boolean;
}

async function openApp(page: Page, { width = 1440, theme = "light", stored = {}, unavailable = false }: Options = {}): Promise<Opened> {
  await page.setViewportSize({ width, height: width > 767 ? 900 : 844 });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript(
    (entries: [string, string][]) => {
      // Once per tab: a reload must find what the app saved.
      if (sessionStorage.getItem("seeded") !== null) return;
      sessionStorage.setItem("seeded", "1");
      for (const [key, value] of entries) localStorage.setItem(key, value);
    },
    Object.entries({ "ccdash.theme": theme, ...stored }),
  );
  await mockApi(page, "app");
  await page.route(
    (url) => url.pathname.startsWith("/api/instances") || url.pathname === "/api/history",
    async (route) => {
      const { pathname } = new URL(route.request().url());
      if (route.request().method() !== "GET") return route.fallback();
      if (pathname === "/api/history") return route.fulfill({ json: [] });
      if (pathname === "/api/instances") return route.fulfill({ json: LIST });
      if (pathname === "/api/instances/agent-states") return route.fulfill({ json: STATES });
      if (pathname.endsWith("/terminal-tail")) return route.fulfill({ json: { lines: ["Do you want to proceed?"] } });
      if (pathname === "/api/instances/child-work/session-data")
        return route.fulfill({ json: { snapshot: { tabs: EXTERNAL }, stale: false, updatedAt: FIXED_ISO } });
      return route.fallback();
    },
  );
  const opened: Opened = { terminals: await stubTerminalSocket(page), conversations: [] };
  // Registered after the terminal stub, so it wins for its own paths.
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/conversation/"),
    (socket) => {
      const instanceId: string = new URL(socket.url()).pathname.split("/").pop() ?? "";
      opened.conversations.push(instanceId);
      socket.send(
        unavailable
          ? snapshot(instanceId, { events: [], capabilities: { ...capabilities, read: { support: "unavailable", reason: "Terminal only" } } })
          : snapshot(instanceId),
      );
    },
  );
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  return opened;
}

const views = (scope: Page | Locator): Locator => scope.getByRole("tablist", { name: "Session views" });
const tab = (scope: Page | Locator, name: string): Locator => views(scope).getByRole("tab", { name, exact: true });
const panel = (page: Page): Locator => page.getByRole("dialog");
const conversation = (scope: Page | Locator): Locator => scope.getByRole("tabpanel", { name: "Conversation", exact: true });
const xtermInput = (page: Page): Locator => page.locator(".xterm:visible .xterm-helper-textarea");
const session = (page: Page, name: string): Locator => page.getByRole("button", { name: new RegExp(`^${name}\\b`) }).first();
const storedViews = (page: Page): Promise<string | null> => page.evaluate(() => localStorage.getItem("ccdash.instanceViews"));

async function openChild(page: Page, child: string): Promise<void> {
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Board" }).click();
  await page.locator("button[data-board-card]").filter({ hasText: child }).first().click();
  await expect(panel(page).getByRole("heading", { name: child })).toBeVisible();
}

async function openNeed(page: Page, child: string): Promise<void> {
  await page.getByRole("button", { name: /^Needs you/ }).first().click();
  await page.getByRole("main").getByRole("listitem").filter({ hasText: child }).getByRole("button").click();
  await expect(panel(page).getByRole("heading", { name: child })).toBeVisible();
}

test("the panel shows the same conversation as Open full, on the same terminal", async ({ page }) => {
  const opened = await openApp(page);
  await openChild(page, "child-work");
  await expect.poll(() => opened.terminals.readyIds.has("child-work")).toBe(true);
  await expect(views(panel(page)).getByRole("tab")).toHaveText(["Terminal", "Conversation", "Details", "Conversation (external)", "Notes"]);

  await tab(panel(page), "Conversation (external)").click();
  await expect(panel(page)).toContainText("Producer notes.");
  await tab(panel(page), "Conversation").click();
  await expect(conversation(panel(page))).toContainText("Working on child-work.");

  await panel(page).getByRole("button", { name: "Open full" }).click();
  await expect(panel(page)).toHaveCount(0);
  await expect(tab(page, "Conversation")).toHaveAttribute("aria-selected", "true");
  // The inspector has the producer's own tab panel of the same name.
  await expect(conversation(page.getByRole("main"))).toContainText("Working on child-work.");
  expect(opened.terminals.opens.get("child-work")).toBe(1);
  expect(new Set(opened.conversations)).toEqual(new Set(["child-work"]));
});

test("Open full from Details opens Details", async ({ page }) => {
  await openApp(page);
  await openChild(page, "child-work");
  await tab(panel(page), "Details").click();
  await panel(page).getByRole("button", { name: "Open full" }).click();
  await expect(tab(page, "Details")).toHaveAttribute("aria-selected", "true");
});

test("j, k and Escape stay in the terminal and in text fields", async ({ page }) => {
  await openApp(page);
  await openChild(page, "child-work");
  const title: Locator = panel(page).getByRole("heading", { name: "child-work" });
  await xtermInput(page).focus();
  for (const key of ["j", "k", "Escape"]) await page.keyboard.press(key);
  await expect(title).toBeVisible();

  // Stands for the composer the conversation will get.
  await tab(panel(page), "Conversation").click();
  await conversation(panel(page)).evaluate((node) => node.append(document.createElement("textarea")));
  await conversation(panel(page)).locator("textarea").focus();
  for (const key of ["j", "k", "Escape"]) await page.keyboard.press(key);
  await expect(title).toBeVisible();
  await expect(conversation(panel(page)).locator("textarea")).toHaveValue("jk");

  await panel(page).getByRole("log").focus();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
});

test("a waiting child opened from Needs you lands on its terminal and saves nothing", async ({ page }) => {
  await openApp(page, { stored: { "ccdash.defaultView": "conversation" } });
  await openNeed(page, "child-wait");
  await expect(tab(panel(page), "Terminal")).toHaveAttribute("aria-selected", "true");
  await panel(page).getByRole("button", { name: "Open full" }).click();
  await expect(tab(page, "Terminal")).toHaveAttribute("aria-selected", "true");
  expect(await storedViews(page)).toBeNull();
});

test("the default is the terminal, and Appearance changes it", async ({ page }) => {
  await openApp(page);
  await session(page, "solo").click();
  await expect(tab(page, "Terminal")).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "Settings" }).click();
  const group: Locator = page.getByRole("group", { name: "Default session view" });
  await expect(group.getByRole("radio", { name: "Terminal" })).toBeChecked();
  await group.getByRole("radio", { name: "Conversation" }).check();
  await page.reload();
  await session(page, "solo").click();
  await expect(tab(page, "Conversation")).toHaveAttribute("aria-selected", "true");
});

test("a session's own choice survives a refresh and a change of the default", async ({ page }) => {
  await openApp(page);
  await session(page, "solo").click();
  await tab(page, "Conversation").click();
  await page.reload();
  await session(page, "solo").click();
  await expect(tab(page, "Conversation")).toHaveAttribute("aria-selected", "true");
  await tab(page, "Terminal").click();
  await page.evaluate(() => localStorage.setItem("ccdash.defaultView", "conversation"));
  await page.reload();
  await session(page, "solo").click();
  await expect(tab(page, "Terminal")).toHaveAttribute("aria-selected", "true");
});

test("a panel opened on Conversation connects no terminal until its Terminal tab shows", async ({ page }) => {
  const opened = await openApp(page, { stored: { "ccdash.defaultView": "conversation" } });
  await openChild(page, "child-work");
  await expect(conversation(panel(page))).toContainText("Working on child-work.");
  expect(opened.terminals.opens.get("child-work")).toBeUndefined();
  await tab(panel(page), "Terminal").click();
  await expect.poll(() => opened.terminals.opens.get("child-work")).toBe(1);
});

test("a click in the panel is remembered, arrowing through the tabs is not", async ({ page }) => {
  await openApp(page);
  await openChild(page, "child-work");
  await tab(panel(page), "Terminal").focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(tab(panel(page), "Details")).toBeFocused();
  expect(await storedViews(page)).toBeNull();
  await tab(panel(page), "Conversation").click();
  expect(await storedViews(page)).toBe(JSON.stringify({ "child-work": "conversation" }));
});

test("a session that needs the person opens on its terminal from the rail too", async ({ page }) => {
  await openApp(page, { stored: { "ccdash.defaultView": "conversation" } });
  await expect(page.getByRole("button", { name: /^Needs you/ }).first()).toContainText("1");
  await session(page, "child-wait").click();
  await expect(tab(page, "Terminal")).toHaveAttribute("aria-selected", "true");
  await session(page, "child-work").click();
  await expect(tab(page, "Conversation")).toHaveAttribute("aria-selected", "true");
});

test("a shell session shows its terminal and keeps the stored choice", async ({ page }) => {
  const stored: string = JSON.stringify({ shell: "conversation" });
  await openApp(page, { stored: { "ccdash.defaultView": "conversation", "ccdash.instanceViews": stored } });
  await session(page, "shell").click();
  await expect(tab(page, "Terminal")).toHaveAttribute("aria-selected", "true");
  expect(await storedViews(page)).toBe(stored);
});

for (const where of ["full view", "panel"] as const) {
  test(`Open Terminal on an unavailable conversation keeps the choice (${where})`, async ({ page }) => {
    const id: string = where === "panel" ? "child-work" : "solo";
    const stored: string = JSON.stringify({ [id]: "conversation" });
    await openApp(page, { unavailable: true, stored: { "ccdash.instanceViews": stored } });
    if (where === "panel") await openChild(page, id);
    else await session(page, id).click();
    const scope: Page | Locator = where === "panel" ? panel(page) : page;
    await scope.getByRole("button", { name: "Open Terminal" }).click();
    await expect(tab(scope, "Terminal")).toHaveAttribute("aria-selected", "true");
    await expect(tab(scope, "Terminal")).toBeFocused();
    expect(await storedViews(page)).toBe(stored);
  });
}

test("the phone panel has no Conversation tab", async ({ page }) => {
  await openApp(page, { width: 390, stored: { "ccdash.defaultView": "conversation" } });
  await openNeed(page, "child-wait");
  await expect(tab(panel(page), "Terminal")).toHaveAttribute("aria-selected", "true");
  await expect(tab(panel(page), "Conversation")).toHaveCount(0);
});

for (const [name, width] of [["wide", 1440], ["narrow", 1024]] as const) {
  for (const theme of THEMES) {
    test(`panel conversation ${name} ${theme}`, async ({ page }) => {
      await openApp(page, { width, theme });
      await openChild(page, "child-work");
      await tab(panel(page), "Conversation").click();
      await expect(conversation(panel(page))).toContainText("Working on child-work.");
      const axe = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
      expect(axe.violations).toEqual([]);
      await expect(page).toHaveScreenshot(`panel-conversation-${name}-${theme}.png`);
    });
  }
}
