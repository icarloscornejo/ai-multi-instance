// The short Details panel, on the desktop and on a phone.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Instance, LiveStatus } from "../src/types";
import { FIXED_ISO, INSTANCES, mockApi, stubTerminalSocket } from "./fixtures";

const THEMES = ["snow-country", "light", "dark"] as const;
type Theme = (typeof THEMES)[number];
const STARTED = new Date(Date.parse(FIXED_ISO) - 34 * 60_000).toISOString();
const NOW_SECONDS = Date.parse(FIXED_ISO) / 1000;

const instance = (id: string, extra: Partial<Instance> = {}): Instance => ({
  ...INSTANCES[0],
  id,
  label: id,
  tmuxSession: id,
  createdAt: STARTED,
  ...extra,
});
const LIST: Instance[] = [
  instance("atlas", { orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7 } } }),
  instance("kid-a", { parentId: "conductor:north" }),
  instance("kid-b", { parentId: "conductor:north" }),
];
const conductor = (name: string, children: string[]) => ({
  name,
  orchestrator: { name: "atlas", computer: "here", sameComputer: true },
  children,
  reportAgeMs: 0,
});
const STATES = {
  atlas: { state: "working", updatedAt: FIXED_ISO },
  "kid-a": { state: "working", updatedAt: FIXED_ISO },
  "kid-b": { state: "idle", updatedAt: FIXED_ISO },
  conductors: [conductor("north", ["kid-a", "kid-b"]), conductor("south", [])],
};
const LIVE: LiveStatus = {
  available: true,
  provider: "claude",
  model: "claude-opus-4-5",
  effort: "high",
  branch: "main",
  upstream: { branch: "main", state: "tracking", ahead: 0, behind: 0, remoteName: "origin", pushRef: "origin/main" },
  contextUsed: 76000,
  contextSize: 200000,
  contextPct: 38,
  sessionCostUsd: 1.84,
  dayTotalUsd: 41.2,
  fiveHourPct: 24,
  fiveHourResetsAt: NOW_SECONDS + 3 * 3600,
  sevenDayPct: 51,
  sevenDayResetsAt: NOW_SECONDS + 3 * 86400,
  updatedAt: FIXED_ISO,
};
const SESSION_DATA = {
  snapshot: {
    stages: { names: ["plan", "tests", "code", "review", "commit"], current: 2 },
    cost: 9.99,
    events: [{ time: 1, text: "gate passed" }],
    tabs: [{ name: "Producer tab", type: "markdown", content: "body" }],
  },
  stale: false,
  updatedAt: FIXED_ISO,
};

async function openApp(page: Page, theme: Theme, phone: boolean): Promise<string[]> {
  await page.setViewportSize(phone ? { width: 390, height: 1100 } : { width: 1440, height: 900 });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript((chosen) => localStorage.setItem("ccdash.theme", chosen), theme);
  const unmocked: string[] = await mockApi(page, "app");
  await page.route(
    (url) => url.pathname.startsWith("/api/instances"),
    async (route) => {
      const { pathname } = new URL(route.request().url());
      const json = (body: unknown): Promise<void> => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
      if (route.request().method() !== "GET") return route.fallback();
      if (pathname === "/api/instances") return json(LIST);
      if (pathname === "/api/instances/agent-states") return json(STATES);
      if (pathname.endsWith("/session-data")) return json(SESSION_DATA);
      if (pathname.endsWith("/live-status")) return json(LIVE);
      if (pathname.endsWith("/git")) return json({ cwd: "/Users/dev/projects/shop", branch: "main" });
      return route.fallback();
    },
  );
  await stubTerminalSocket(page);
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  return unmocked;
}

async function checkPanel(page: Page, panel: Locator, sections: string[], name: string): Promise<void> {
  await expect(panel.locator("h3")).toHaveText(sections);
  await expect(panel.getByText(/External|gate passed|Producer tab|9\.99/)).toHaveCount(0);
  await expect(panel.getByLabel("Command")).toBeHidden();
  expect((await new AxeBuilder({ page }).include('[data-details]').analyze()).violations).toEqual([]);
  await expect(panel).toHaveScreenshot(`${name}.png`);
}

const ORCHESTRATOR = ["Session", "Drivers", "Limits", "Cost", "Location", "Advanced"];
const CHILD = ["Session", "Ticket", "Limits", "Cost", "Location", "Advanced"];

test("Advanced opens by keyboard, saves the command and starts closed again", async ({ page }) => {
  await openApp(page, "light", false);
  const patches: unknown[] = [];
  await page.route("**/api/instances/atlas", (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    patches.push(route.request().postDataJSON());
    return route.fulfill({ json: LIST[0] });
  });
  const panel = page.getByRole("complementary", { name: "Details", exact: true });
  const command = panel.getByLabel("Command");
  await panel.locator("summary").press("Enter");
  await command.fill("claude --verbose");
  await command.blur();
  await expect.poll(() => patches).toEqual([{ command: "claude --verbose" }]);
  await page.reload();
  await expect(panel.locator("summary")).toBeVisible();
  await expect(command).toBeHidden();
});

for (const theme of THEMES) {
  test(`orchestrator on the desktop, ${theme}`, async ({ page }) => {
    const unmocked = await openApp(page, theme, false);
    const panel = page.getByRole("complementary", { name: "Details", exact: true });
    await expect(panel.getByText("2 children")).toBeVisible();
    await expect(panel.getByText("Free")).toBeVisible();
    await checkPanel(page, panel, ORCHESTRATOR, `orchestrator-desktop-${theme}`);
    await panel.getByText("Advanced").click();
    await expect(panel.getByLabel("Command")).toBeVisible();
    expect(unmocked).toEqual([]);
  });

  test(`child on the desktop, ${theme}`, async ({ page }) => {
    await openApp(page, theme, false);
    await page.getByRole("button", { name: /^kid-a\b/ }).first().click();
    const panel = page.getByRole("complementary", { name: "Details", exact: true });
    await expect(panel.getByText("code, 3 of 5")).toBeVisible();
    await checkPanel(page, panel, CHILD, `child-desktop-${theme}`);
  });

  test(`orchestrator on a phone, ${theme}`, async ({ page }) => {
    await openApp(page, theme, true);
    await page.getByRole("button", { name: /^atlas\b/ }).first().click();
    await page.getByRole("tab", { name: "Details", exact: true }).click();
    await checkPanel(page, page.getByRole("tabpanel", { name: "Details" }), ORCHESTRATOR, `orchestrator-phone-${theme}`);
  });

  test(`child in the side panel on a phone, ${theme}`, async ({ page }) => {
    await openApp(page, theme, true);
    await page.locator("summary", { hasText: "north" }).click();
    await page.getByRole("button", { name: /^kid-a\b/ }).first().click();
    const side = page.getByRole("dialog", { name: "kid-a", exact: true });
    await side.getByRole("tab", { name: "Details", exact: true }).click();
    await expect(side.getByRole("button", { name: "Send Ctrl+C" })).toBeVisible();
    await checkPanel(page, side.getByRole("tabpanel"), CHILD, `child-phone-${theme}`);
  });
}
