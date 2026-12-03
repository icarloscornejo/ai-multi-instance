import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { AgentStatesResponse, ChildState, Instance } from "../src/types";
import { FIXED_ISO, INSTANCES, THEMES, mockApi, stubTerminalSocket, type Theme } from "./fixtures";

const minutesAgo = (minutes: number): string => new Date(Date.parse(FIXED_ISO) - minutes * 60_000).toISOString();
const BASE: Instance = INSTANCES[0];
const instance = (id: string, extra: Partial<Instance> = {}): Instance => ({ ...BASE, id, label: id, tmuxSession: id, ...extra });
const BOSS: Instance = instance("kestra", {
  orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7, maxChildren: 40 } },
});

const FIVE: ChildState[] = ["waiting", "stalled", "working", "background", "delivered"];
const ALL_STATES: ChildState[] = [...FIVE, "idle"];
const name = (state: ChildState): string => state.charAt(0).toUpperCase() + state.slice(1);
const kid = (state: ChildState): string => `${state}-kid`;

const LIST: Instance[] = [BOSS, ...ALL_STATES.map((state) => instance(kid(state), { parentId: "kestra", tag: { label: kid(state).toUpperCase() } }))];
const STATES: AgentStatesResponse = Object.fromEntries(
  ALL_STATES.map((childState) => [
    kid(childState),
    {
      state: childState === "waiting" || childState === "working" ? childState : "idle",
      childState,
      updatedAt: minutesAgo(20),
      ...((childState === "waiting" || childState === "stalled") && { needSince: minutesAgo(12) }),
      ...(childState === "delivered" && { deliveredAt: minutesAgo(5) }),
    },
  ]),
);
const COLOR: Record<ChildState, string> = {
  waiting: "--color-status-warn",
  stalled: "--color-diff-removed",
  working: "--color-status-info",
  background: "--color-txt-secondary",
  delivered: "--color-diff-added",
  idle: "--color-txt-secondary",
};

const board = (page: Page): Locator => page.getByRole("region", { name: "Board", exact: true });

async function open(page: Page, width: number, theme: Theme): Promise<void> {
  await page.addInitScript((stored: string) => {
    localStorage.setItem("ccdash.theme", stored);
    localStorage.setItem("ccdash.boardOrchestrators", '["kestra"]');
  }, theme);
  // Tall on purpose: the board scrolls inside its own region.
  await page.setViewportSize({ width, height: 1500 });
  await page.clock.setFixedTime(FIXED_ISO);
  await mockApi(page, "app");
  await page.route(
    (url) => url.pathname.startsWith("/api/instances") || url.pathname === "/api/history",
    async (route) => {
      const { pathname } = new URL(route.request().url());
      const json = (body: unknown): Promise<void> => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
      if (route.request().method() !== "GET") return route.fallback();
      if (pathname === "/api/history") return json([]);
      if (pathname === "/api/instances") return json(LIST);
      if (pathname === "/api/instances/agent-states") return json(STATES);
      if (pathname.endsWith("/terminal-tail")) return json({ lines: ["Do you want to proceed?"] });
      return route.fallback();
    },
  );
  await stubTerminalSocket(page);
  await page.goto("/");
}

async function openBoard(page: Page, width: number, theme: Theme, layout: "Board" | "List"): Promise<void> {
  await open(page, width, theme);
  if (width <= 767) await page.getByRole("button", { name: /kestra \d+ child sessions/ }).click();
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Board" }).click();
  const choice: Locator = board(page).locator('[aria-label="Layout"] button', { hasText: layout });
  // The phone hides the switch, so the event is sent to the hidden button.
  await choice.dispatchEvent("click");
  await expect(choice).toHaveAttribute("aria-pressed", "true");
  await expect(board(page).locator("[data-board-card]")).toHaveCount(ALL_STATES.length);
  await page.evaluate(() => document.fonts.ready);
}

// The computed value of a theme token, as the browser reports a color.
const token = (page: Page, variable: string): Promise<string> =>
  page.evaluate((property: string) => {
    const probe = document.body.appendChild(document.createElement("div"));
    probe.style.color = `var(${property})`;
    const color: string = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, variable);

for (const width of [1440, 390]) {
  for (const theme of THEMES) {
    for (const layout of ["Board", "List"] as const) {
      test(`five states, ${layout} ${width} ${theme}`, async ({ page }) => {
        await openBoard(page, width, theme, layout);
        const sessions: Locator = board(page).getByRole("region", { name: "Sessions" });
        for (const state of ALL_STATES) {
          const column: Locator = sessions.getByRole("region", { name: name(state), exact: true });
          await expect(column.locator("[data-board-card]")).toContainText(kid(state).toUpperCase());
          await expect(column.getByRole("heading", { name: name(state) })).toHaveCSS("color", await token(page, COLOR[state]));
          await expect(column.locator("[data-board-card]").getByText(name(state), { exact: true })).toHaveCSS("color", await token(page, COLOR[state]));
        }
        const { violations } = await new AxeBuilder({ page }).include('section[aria-label="Sessions"]').withRules("color-contrast").analyze();
        expect(violations).toEqual([]);
        await expect(sessions).toHaveScreenshot(`${layout.toLowerCase()}-${width}-${theme}.png`);
      });
    }

    test(`filtered board keeps the state columns, ${width} ${theme}`, async ({ page }) => {
      await openBoard(page, width, theme, "Board");
      await board(page).getByRole("searchbox", { name: "Search sessions" }).fill("delivered");
      const sessions: Locator = board(page).getByRole("region", { name: "Sessions" });
      await expect(sessions.locator("[data-board-card]")).toHaveCount(1);
      for (const state of FIVE) await expect(sessions.getByRole("region", { name: name(state), exact: true })).toBeVisible();
      await expect(sessions).toHaveScreenshot(`filtered-${width}-${theme}.png`);
    });

    test(`only waiting and stalled ask for you, ${width} ${theme}`, async ({ page }) => {
      await openBoard(page, width, theme, "Board");
      const attention: Locator = board(page).getByRole("region", { name: "Needs your attention" });
      await expect(attention).toContainText("WAITING-KID");
      await expect(attention).toContainText("STALLED-KID");
      await expect(attention).not.toContainText("DELIVERED-KID");
      await expect(attention).not.toContainText("BACKGROUND-KID");
    });
  }
}

for (const theme of THEMES) {
  test(`state chips in the rail, 1440 ${theme}`, async ({ page }) => {
    await open(page, 1440, theme);
    const rail: Locator = page.getByRole("complementary", { name: "Instances" });
    for (const state of ALL_STATES) await expect(rail.getByText(name(state), { exact: true })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await expect(rail).toHaveScreenshot(`rail-${theme}.png`);
  });

  test(`state chips in the instance switcher, 390 ${theme}`, async ({ page }) => {
    await openBoard(page, 390, theme, "Board");
    await board(page).locator("[data-board-card]").filter({ hasText: "DELIVERED-KID" }).click();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Switch instance" }).click();
    const dialog: Locator = page.getByRole("dialog", { name: "Switch instance" });
    for (const state of ALL_STATES) await expect(dialog.getByText(name(state), { exact: true })).toBeVisible();
    await expect(dialog).toHaveScreenshot(`switcher-${theme}.png`);
  });
}
