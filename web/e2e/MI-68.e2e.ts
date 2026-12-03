import { expect, test, type Locator, type Page } from "@playwright/test";
import type { AgentStatesResponse, HistoryRecord, Instance, SessionData } from "../src/types";
import { FIXED_ISO, INSTANCES, THEMES, mockApi, stubTerminalSocket, type Theme } from "./fixtures";

const minutesAgo = (minutes: number): string => new Date(Date.parse(FIXED_ISO) - minutes * 60_000).toISOString();
const BASE: Instance = INSTANCES[0];
const instance = (id: string, extra: Partial<Instance> = {}): Instance => ({ ...BASE, id, label: id, tmuxSession: id, ...extra });
const BOSS: Instance = instance("kestra", {
  orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7, maxChildren: 40 } },
});
const CHILD_IDS: string[] = ["working-kid", "waiting-kid", "stalled-kid", "unknown-kid"];
const LIST: Instance[] = [BOSS, ...CHILD_IDS.map((id) => instance(id, { parentId: "kestra", tag: { label: id.toUpperCase() } }))];
const STATES: AgentStatesResponse = {
  "working-kid": { state: "working", updatedAt: minutesAgo(1) },
  "waiting-kid": { state: "waiting", updatedAt: minutesAgo(2), needSince: minutesAgo(2) },
  "stalled-kid": { state: "idle", childState: "stalled", updatedAt: minutesAgo(20), needSince: minutesAgo(15) },
  "unknown-kid": { state: "working", updatedAt: minutesAgo(1) },
};
const DOER: string[] = ["ac", "plan", "build", "verify", "wrapup"];
const STAGES: Record<string, { names: string[]; current: number }> = {
  "working-kid": { names: DOER, current: 2 },
  "waiting-kid": { names: DOER, current: 1 },
  "stalled-kid": { names: DOER, current: 3 },
  "unknown-kid": { names: ["Inspect", "Prepare", "Verify"], current: 1 },
};
const DONE: HistoryRecord = {
  branch: null,
  parentName: "kestra",
  startedAt: minutesAgo(60),
  recordId: "r1",
  id: "done-kid",
  label: "done-kid",
  tag: null,
  repo: "/Users/dev/projects/shop",
  parentId: "kestra",
  parentCreatedAt: FIXED_ISO,
  result: { status: "completed", text: "Shipped" },
  costUsd: 0.75,
  endedAt: minutesAgo(30),
};

const board = (page: Page): Locator => page.getByRole("region", { name: "Board", exact: true });
const card = (page: Page, title: string): Locator => board(page).locator("[data-board-card]").filter({ hasText: title });
const bar = (page: Page, title: string): Locator => card(page, title).getByRole("img", { name: /stage/i });

async function openBoard(page: Page, width: number, theme: Theme, layout: "Board" | "List"): Promise<void> {
  await page.addInitScript((stored: string) => {
    localStorage.setItem("ccdash.theme", stored);
    localStorage.setItem("ccdash.boardOrchestrators", '["kestra"]');
  }, theme);
  // Tall on purpose: the board scrolls inside its own region, so a short one cuts the last cards off the snapshot.
  await page.setViewportSize({ width, height: 1500 });
  await page.clock.setFixedTime(FIXED_ISO);
  await mockApi(page, "app");
  await page.route(
    (url) => url.pathname.startsWith("/api/instances") || url.pathname === "/api/history",
    async (route) => {
      const { pathname } = new URL(route.request().url());
      const json = (body: unknown): Promise<void> => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
      if (route.request().method() !== "GET") return route.fallback();
      if (pathname === "/api/history") return json([DONE]);
      if (pathname === "/api/instances") return json(LIST);
      if (pathname === "/api/instances/agent-states") return json(STATES);
      if (pathname.endsWith("/terminal-tail")) return json({ lines: ["Do you want to proceed?"] });
      if (pathname.endsWith("/session-data")) {
        const stages = STAGES[pathname.split("/")[3]];
        const data: SessionData = { snapshot: stages ? { stages } : null, stale: false, updatedAt: null };
        return json(data);
      }
      return route.fallback();
    },
  );
  await stubTerminalSocket(page);
  await page.goto("/");
  if (width <= 767) await page.getByRole("button", { name: /kestra \d+ child sessions/ }).click();
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Board" }).click();
  await expect(card(page, "done-kid")).toBeVisible();
  const choice: Locator = board(page).locator('[aria-label="Layout"] button', { hasText: layout });
  // The phone hides the switch, so the event is sent to the hidden button.
  await choice.dispatchEvent("click");
  await expect(choice).toHaveAttribute("aria-pressed", "true");
  await expect(bar(page, "WORKING-KID")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

// The computed value of a theme token, as the browser reports a background.
const token = (page: Page, name: string): Promise<string> =>
  page.evaluate((variable: string) => {
    const probe = document.body.appendChild(document.createElement("div"));
    probe.style.background = `var(${variable})`;
    const color: string = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  }, name);

const EXPECTED: { title: string; label: string; current: number; color: string }[] = [
  { title: "WORKING-KID", label: "Stage 3 of 5: Code", current: 2, color: "--color-ink" },
  { title: "WAITING-KID", label: "Stage 2 of 5: Plan", current: 1, color: "--color-amber" },
  { title: "STALLED-KID", label: "Stage 4 of 5: Test", current: 3, color: "--color-red" },
];
const LABELS: string[] = ["Intake", "Plan", "Code", "Test", "Commit"];

async function expectBars(page: Page): Promise<void> {
  const done: string = await token(page, "--color-text3");
  const pending: string = await token(page, "--color-line2");
  for (const { title, label, current, color } of [...EXPECTED, { title: "done-kid", label: "All 5 stages done", current: 5, color: "" }]) {
    await expect(bar(page, title)).toHaveAccessibleName(label);
    const steps: Locator = bar(page, title).locator("[data-step]");
    await expect(steps).toHaveText(LABELS);
    for (let index = 0; index < LABELS.length; index += 1) {
      const step: Locator = steps.nth(index);
      const state: string = index < current ? "done" : index === current ? "current" : "pending";
      await expect(step).toHaveAttribute("data-step", state);
      await expect(step).toHaveAttribute("aria-hidden", "true");
      await expect(step.locator("i")).toHaveCSS("background-color", state === "done" ? done : state === "pending" ? pending : await token(page, color));
      await expect(step.locator("span")).toHaveCSS("font-weight", state === "current" ? "700" : "400");
      await expect(step.locator("span")).toHaveCSS("color", await token(page, state === "current" ? "--color-txt-primary" : "--color-txt-secondary"));
    }
    // The five labels fit the card: none is clipped and the bar does not stick out.
    const overflow: number = await bar(page, title).evaluate((element) => {
      const edge: number = element.getBoundingClientRect().right;
      const past: number = Math.max(...[...element.querySelectorAll("[data-step]")].map((one) => one.getBoundingClientRect().right - edge));
      const clipped: Element[] = [...element.querySelectorAll("[data-step] span")].filter((one) => one.scrollWidth > one.clientWidth);
      return past > 0.5 ? past : clipped.length;
    });
    expect(overflow, `${title} labels fit`).toBe(0);
  }
  await expect(card(page, "UNKNOWN-KID")).toContainText("Prepare");
  await expect(card(page, "UNKNOWN-KID").getByRole("img", { name: /stage/i })).toHaveCount(0);
  await expect(card(page, "WORKING-KID").locator("small").first()).toHaveText("working-kid · shop");
}

for (const layout of ["Board", "List"] as const) {
  for (const width of [1440, 390]) {
    for (const theme of THEMES) {
      test(`stage bar, ${layout} ${width} ${theme}`, async ({ page }) => {
        await openBoard(page, width, theme, layout);
        await expectBars(page);
        const sessions: Locator = board(page).getByRole("region", { name: "Sessions" });
        await expect(sessions).toHaveScreenshot(`${layout.toLowerCase()}-${width}-${theme}.png`);
      });
    }
  }
}

// Six columns with the queue is the narrowest a board card gets.
for (const width of [768, 1024, 1280]) {
  test(`stage labels fit at ${width}`, async ({ page }) => {
    await openBoard(page, width, "light", "Board");
    await expectBars(page);
  });
}
