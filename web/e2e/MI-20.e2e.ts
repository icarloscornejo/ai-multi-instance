import { expect, test, type Locator, type Page } from "@playwright/test";
import type { AgentStatesResponse, HistoryRecord, Instance } from "../src/types";
import { FIXED_ISO, INSTANCES, THEMES, mockApi, stubTerminalSocket, type SocketStub } from "./fixtures";

const minutesAgo = (minutes: number): string => new Date(Date.parse(FIXED_ISO) - minutes * 60_000).toISOString();
const BASE: Instance = INSTANCES[0];
const instance = (id: string, extra: Partial<Instance> = {}): Instance => ({ ...BASE, id, label: id, tmuxSession: id, ...extra });
const boss = (jira: boolean): Instance =>
  instance("kestra", {
    orchestrator: {
      config: { idleThresholdMinutes: 10, historyRetentionDays: 7, maxChildren: 40, ...(jira && { jiraProjects: ["ABC"] }) },
    },
  });

const CLOSED: HistoryRecord = {
  branch: null,
  parentName: "kestra",
  startedAt: minutesAgo(60),
  recordId: "r1",
  id: "closed-1",
  label: "shipped-child",
  tag: null,
  repo: "/Users/dev/projects/shop",
  parentId: "kestra",
  parentCreatedAt: FIXED_ISO,
  result: null,
  costUsd: 0.75,
  endedAt: minutesAgo(30),
};

interface Options {
  children?: number;
  jira?: boolean;
  stopped?: boolean;
  width?: number;
}

interface Opened {
  stub: SocketStub;
  sent: string[];
  unmocked: string[];
}

async function openApp(page: Page, { children = 5, jira = false, stopped = false, width = 1440 }: Options = {}): Promise<Opened> {
  await page.setViewportSize({ width, height: width > 767 ? 900 : 844 });
  await page.clock.setFixedTime(FIXED_ISO);
  const unmocked: string[] = await mockApi(page, "app");
  const list: Instance[] = [
    boss(jira),
    ...Array.from({ length: children }, (_unused, index) => instance(`child-${index + 1}`, { parentId: "kestra" })),
  ];
  // Children cycle through waiting, working, idle, stalled and no state at all.
  const states: AgentStatesResponse = {};
  list.slice(1).forEach((child, index) => {
    const kind = index % 5;
    if (kind === 4) return;
    states[child.id] = {
      state: kind === 0 ? "waiting" : kind === 1 ? "working" : "idle",
      updatedAt: minutesAgo(5),
      ...((kind === 0 || kind === 3) && { needSince: minutesAgo(3 + index) }),
      ...(kind === 3 && { childState: "stalled" as const }),
    };
  });
  await page.route(
    (url) => url.pathname.startsWith("/api/instances") || ["/api/history", "/api/ticket-queue"].includes(url.pathname),
    async (route) => {
      const { pathname } = new URL(route.request().url());
      const json = (body: unknown): Promise<void> => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
      if (route.request().method() !== "GET") return route.fallback();
      if (pathname === "/api/ticket-queue")
        return json({ project: "ABC", generatedAt: FIXED_ISO, baseUrl: "https://jira.example", ready: [], blocked: [], sequenced: [] });
      if (pathname === "/api/history") return json(children === 0 ? [] : [CLOSED]);
      if (pathname === "/api/instances") return json(list);
      if (pathname === "/api/instances/agent-states") return json(states);
      if (pathname.endsWith("/terminal-tail")) return json({ lines: ["Do you want to proceed?"] });
      if (pathname.endsWith("/session-data")) return json({ snapshot: null, stale: false, updatedAt: null });
      if (stopped && pathname === "/api/instances/kestra/live-status") return json({ available: false, reason: "no-agent" });
      return route.fallback();
    },
  );
  const stub: SocketStub = await stubTerminalSocket(page);
  const sent: string[] = [];
  page.on("websocket", (socket) =>
    socket.on("framesent", ({ payload }) => {
      const text = String(payload);
      if (text.includes('"input"')) sent.push(text);
    }),
  );
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  return { stub, sent, unmocked };
}

const viewSwitch = (page: Page, name: "Terminal" | "Board"): Locator =>
  page.getByRole("group", { name: "View" }).getByRole("button", { name });
const board = (page: Page): Locator => page.getByRole("region", { name: "Board", exact: true });
const cards = (page: Page): Locator => board(page).locator("[data-board-card]");
const column = (page: Page, name: string): Locator => board(page).getByRole("region", { name, exact: true });
const search = (page: Page): Locator => board(page).getByRole("searchbox", { name: "Search sessions" });

test("the switch keeps one terminal and is remembered on this device", async ({ page }) => {
  const { stub, unmocked } = await openApp(page);
  await expect.poll(() => stub.readyIds.has("kestra")).toBe(true);

  await viewSwitch(page, "Board").click();
  await expect(board(page)).toBeVisible();
  await viewSwitch(page, "Terminal").click();
  await expect(board(page)).toHaveCount(0);
  expect(stub.opens.get("kestra")).toBe(1);

  await viewSwitch(page, "Board").click();
  await page.reload();
  await expect(board(page)).toBeVisible();
  expect(unmocked).toEqual([]);
});

test("5 children: counts, attention, columns, search, filter and inspector", async ({ page }) => {
  const { sent } = await openApp(page);
  await viewSwitch(page, "Board").click();

  await expect(board(page).getByText("5 active child sessions · Live monitoring")).toBeVisible();
  for (const metric of ["5Active", "1Working", "2Needs you", "1Closed today"]) await expect(board(page).getByText(metric, { exact: true })).toBeVisible();
  const attention = board(page).getByRole("region", { name: "Needs your attention" });
  await expect(attention.getByRole("listitem")).toHaveCount(2);
  await expect(attention.getByRole("listitem").first()).toContainText("child-4");
  for (const name of ["Waiting", "Stalled", "Working", "Background", "Delivered", "Idle", "No status", "Completed today"])
    await expect(column(page, name)).toBeVisible();
  await expect(column(page, "Queued")).toHaveCount(0);
  await expect(column(page, "Stalled").locator("[data-board-card]")).toHaveCount(1);
  await expect(column(page, "Completed today")).toContainText("Closed");
  await expect(column(page, "Completed today")).toContainText("$0.75");
  await expect(column(page, "Working")).toContainText("$1.32");
  await expect(board(page).getByRole("combobox", { name: "Group sessions" }).locator("option")).toHaveText(["Status"]);
  await expect(page.locator("[draggable=true]")).toHaveCount(0);

  await page.keyboard.press("/");
  await expect(search(page)).toBeFocused();
  await expect(search(page)).toHaveValue("");
  await search(page).fill("child-2");
  await expect(cards(page)).toHaveCount(1);
  await expect(attention.getByRole("listitem")).toHaveCount(2);
  await search(page).fill("");
  await board(page).getByRole("combobox", { name: "Repository" }).selectOption("shop");
  await expect(cards(page)).toHaveCount(6);
  expect(sent).toEqual([]);

  const inspector = page.locator("aside").nth(1);
  await expect(inspector.getByText("Capacity")).toBeVisible();
  await expect(inspector.getByText("5 / 40")).toBeVisible();

  await board(page).getByRole("combobox", { name: "Repository" }).selectOption("All");
  await cards(page).filter({ hasText: "child-2" }).click();
  // The child opens in the side panel; the board stays underneath.
  await expect(page.getByRole("dialog", { name: "child-2" })).toBeVisible();
  await expect(board(page)).toBeVisible();
});

for (const width of [1440, 390]) {
  test(`History on the board opens the history view and Close returns, ${width}`, async ({ page }) => {
    await openApp(page, { width });
    if (width <= 767) await page.getByRole("button", { name: /kestra \d+ child sessions/ }).click();
    await viewSwitch(page, "Board").click();
    await board(page).getByRole("button", { name: "History" }).click();
    const history = page.getByRole("region", { name: "History" });
    await expect(history).toContainText("shipped-child");
    await expect(board(page)).toHaveCount(0);
    await history.getByRole("button", { name: /^(Workspace|Back to board)$/ }).click();
    await expect(board(page)).toBeVisible();
  });
}

test("/ does nothing under Needs you, and Respond opens the orchestrator's child", async ({ page }) => {
  await openApp(page);
  await viewSwitch(page, "Board").click();
  await page.getByRole("button", { name: "Needs you, 2 sessions" }).click();
  await expect(board(page)).toHaveCount(0);
  await page.keyboard.press("/");
  await page.getByRole("button", { name: "Needs you, 2 sessions" }).click();
  await expect(search(page)).not.toBeFocused();
});

for (const count of [0, 15, 30]) {
  test(`${count} children`, async ({ page }) => {
    await openApp(page, { children: count });
    await viewSwitch(page, "Board").click();
    await expect(board(page).getByText(`${count} active child sessions`, { exact: false })).toBeVisible();
    await expect(cards(page)).toHaveCount(count === 0 ? 0 : count + 1);
    if (count > 0) {
      const last = cards(page).filter({ hasText: `child-${count}` });
      await last.first().scrollIntoViewIfNeeded();
      await expect(last.first()).toBeInViewport();
    }
  });
}

test("Jira configured shows Queued", async ({ page }) => {
  await openApp(page, { jira: true });
  await viewSwitch(page, "Board").click();
  await expect(column(page, "Queued")).toContainText("No tasks");
});

test("stopped parent: red notice and children stay", async ({ page }) => {
  await openApp(page, { stopped: true });
  await viewSwitch(page, "Board").click();
  const notice = board(page).getByRole("status").filter({ hasText: "Orchestrator stopped" });
  await expect(notice).toContainText("5 child sessions remain active");
  await expect(cards(page)).toHaveCount(6);
});

for (const theme of THEMES) {
  for (const width of [1440, 390]) {
    test(`board ${width} ${theme}`, async ({ page }) => {
      await page.addInitScript((stored: string) => {
        localStorage.setItem("ccdash.theme", stored);
        localStorage.setItem("ccdash.boardOrchestrators", '["kestra"]');
      }, theme);
      await openApp(page, { width });
      if (width <= 767) await page.getByRole("button", { name: /kestra \d+ child sessions/ }).click();
      await expect(column(page, "Completed today")).toBeVisible();
      await expect(column(page, "Working")).toContainText("$1.32");
      await expect(board(page)).toContainText("Do you want to proceed?");
      await expect(page).toHaveScreenshot(`board-${width}-${theme}.png`);
    });
  }
}
