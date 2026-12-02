import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { ClosedRecord } from "../src/notifications";
import type { AgentStatesResponse, Instance, SessionData } from "../src/types";
import { FIXED_ISO, INSTANCES, THEMES, VIEWPORTS, isMobileWidth, mockApi, stubTerminalSocket } from "./fixtures";

const LONG = "a-very-long-session-label-that-never-ends-".repeat(3);

const session = (id: string, extra: Partial<Instance> = {}): Instance => ({
  ...INSTANCES[0],
  id,
  label: id,
  tmuxSession: id,
  ...extra,
});
const boss = (id: string): Instance =>
  session(id, { orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7 } } });
const childrenOf = (parentId: string, count: number): Instance[] =>
  Array.from({ length: count }, (_unused, index) => session(`${parentId}-child-${index + 1}`, { parentId }));

const closed = (id: string, status: "completed" | "failed" | "cancelled" | null): ClosedRecord & Record<string, unknown> => ({
  recordId: `r-${id}`,
  id,
  label: id,
  result: status === null ? null : { status, text: `${status} text` },
  tag: null,
  repo: "/Users/dev/projects/shop",
  branch: null,
  parentId: "boss",
  parentCreatedAt: FIXED_ISO,
  parentName: "boss",
  costUsd: 0.5,
  startedAt: "2026-03-02T10:00:00.000Z",
  endedAt: "2026-03-02T11:00:00.000Z",
});

interface World {
  instances: Instance[];
  states: AgentStatesResponse;
  today: ClosedRecord[];
  yesterday: ClosedRecord[];
  sessionData: SessionData;
  historyQueries: string[];
  unmocked: string[];
}

async function openApp(page: Page, initial: Partial<World> = {}, width = 1440, height = 900): Promise<World> {
  await page.setViewportSize({ width, height });
  const world: World = {
    instances: [boss("boss"), ...childrenOf("boss", 3), session("manual")],
    states: {
      "boss-child-1": { state: "waiting", updatedAt: FIXED_ISO, needSince: FIXED_ISO },
      "boss-child-2": { state: "idle", updatedAt: FIXED_ISO, needSince: FIXED_ISO },
      "boss-child-3": { state: "working", updatedAt: FIXED_ISO },
    },
    today: [closed("done-child", "completed")],
    yesterday: [],
    sessionData: { snapshot: null, stale: false },
    historyQueries: [],
    unmocked: [],
    ...initial,
  };
  world.unmocked = await mockApi(page, "app");
  await page.route(
    (url) => url.pathname.startsWith("/api/instances") || url.pathname === "/api/history",
    async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const url = new URL(route.request().url());
      const json = (body: unknown): Promise<void> => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
      if (url.pathname === "/api/history") {
        const from: string = url.searchParams.get("from") ?? "";
        world.historyQueries.push(from);
        return json(from === "yesterday" ? [...world.today, ...world.yesterday] : world.today);
      }
      if (url.pathname === "/api/instances") return json(world.instances);
      if (url.pathname === "/api/instances/agent-states") return json(world.states);
      if (url.pathname.endsWith("/session-data")) return json(world.sessionData);
      if (url.pathname.endsWith("/terminal-tail")) return json({ lines: ["Do you want to proceed?"] });
      if (url.pathname.endsWith("/live-status")) return json({ available: false, reason: "no-agent" });
      if (url.pathname.endsWith("/git")) return json({ cwd: "/Users/dev/projects/shop", branch: "main" });
      return route.fallback();
    },
  );
  await stubTerminalSocket(page);
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  return world;
}

const board = (page: Page): Locator => page.getByRole("region", { name: "Board", exact: true });
const showBoard = async (page: Page): Promise<void> => {
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Board" }).click();
  await expect(board(page)).toBeVisible();
};
const needsEntry = (page: Page): Locator => page.getByRole("button", { name: /^Needs you, / });

// Document level overflow, plus anything that scrolls sideways other than the board's own lane.
const sideOverflow = (page: Page): Promise<number> =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("the board asks for today while notifications also ask for yesterday", async ({ page }) => {
  await page.addInitScript(() => {
    const store = window as unknown as { shown: string[] };
    store.shown = [];
    class Fake {
      static permission: NotificationPermission = "granted";
      constructor(title: string) {
        store.shown.push(title);
      }
      close(): void {}
    }
    Object.defineProperty(window, "Notification", { value: Fake });
  });
  const world = await openApp(page);
  await expect.poll(() => world.historyQueries.includes("yesterday"), { timeout: 15_000 }).toBe(true);
  const shown = (): Promise<string[]> => page.evaluate(() => (window as unknown as { shown: string[] }).shown);

  // The server's day rolls over: what closed a moment before midnight is now yesterday's.
  world.yesterday = [...world.today, closed("late-child", "failed")];
  world.today = [];
  await expect.poll(shown, { timeout: 15_000 }).toEqual(["late-child"]);
  const polls: number = world.historyQueries.length;
  await expect.poll(() => world.historyQueries.length, { timeout: 15_000 }).toBeGreaterThan(polls + 1);
  expect(await shown()).toEqual(["late-child"]);

  world.historyQueries.length = 0;
  await showBoard(page);
  await expect.poll(() => world.historyQueries.includes("today")).toBe(true);
});

for (const theme of [...THEMES, "system"] as const) {
  test(`Board, Needs you and History have no accessibility violations, ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme === "light" ? "light" : "dark" });
    await page.addInitScript((stored: string) => localStorage.setItem("ccdash.theme", stored), theme);
    await openApp(page, { today: [closed("done-child", "completed"), closed("bad-child", "failed")] });
    const scan = async (selector: string): Promise<void> => {
      // Contrast is left out here: dim text moves to text2 in its own follow up, and the light
      // amber is a design decision still open.
      const { violations } = await new AxeBuilder({ page })
        .include(selector)
        .exclude(".xterm")
        .disableRules(["color-contrast"])
        .analyze();
      expect(violations.map((violation) => `${violation.id}: ${violation.nodes[0]?.html}`), selector).toEqual([]);
    };
    if (theme === "system") await expect(page.locator("html")).not.toHaveClass(/light/);
    await showBoard(page);
    await scan('section[aria-label="Board"]');
    await needsEntry(page).click();
    await expect(page.getByRole("region", { name: "Needs you" })).toBeVisible();
    await scan('section[aria-label="Needs you"]');
    await page.getByRole("region", { name: "Needs you" }).getByRole("button", { name: "Close" }).click();
    await board(page).getByRole("button", { name: "History" }).click();
    await expect(page.getByRole("region", { name: "History" })).toContainText("bad-child");
    await scan('section[aria-label="History"]');
    await expect(page.getByRole("main")).toHaveCount(1);
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  });
}

test("from the board, a keyboard user tabs to a rail row and opens it with Enter", async ({ page }) => {
  await openApp(page);
  await showBoard(page);
  const row: Locator = page.locator("aside").first().getByRole("button", { name: /^manual/ });
  for (let step = 0; step < 40; step += 1) {
    await page.keyboard.press("Tab");
    if (await row.evaluate((element) => element === document.activeElement)) break;
  }
  await expect(row).toBeFocused();
  expect(await row.evaluate((element) => getComputedStyle(element).outlineStyle)).toBe("solid");
  await page.keyboard.press("Enter");
  await expect(row).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("banner").getByText("manual")).toBeVisible();
  await expect(page.locator(".xterm-helper-textarea:focus")).toHaveCount(1);
});

test("changes in who needs you are announced, also when the count stays the same", async ({ page }) => {
  const world = await openApp(page, {
    states: { "boss-child-1": { state: "idle", updatedAt: FIXED_ISO, needSince: FIXED_ISO } },
  });
  const announcer: Locator = page.locator("[data-needs-announcer]");
  await expect(announcer).toHaveAttribute("aria-live", "polite");
  await expect(announcer).toContainText("boss-child-1 stalled");
  world.states = { "boss-child-1": { state: "waiting", updatedAt: FIXED_ISO, needSince: FIXED_ISO } };
  await expect(announcer).toContainText("boss-child-1 waiting", { timeout: 15_000 });
});

for (const theme of THEMES) {
  test(`creating a branch in Choose source has a named base branch and no violations, ${theme}`, async ({ page }) => {
    await page.addInitScript((stored: string) => localStorage.setItem("ccdash.theme", stored), theme);
    await openApp(page);
    await page.getByTitle("New instance").first().click();
    await page.getByRole("dialog", { name: "New instance" }).getByRole("button", { name: /Change/ }).click();
    const source: Locator = page.getByRole("dialog", { name: "Choose source" });
    await source.getByPlaceholder("Search or browse...").fill("feature/brand-new");
    await source.getByRole("button", { name: /feature\/brand-new/ }).click();
    await expect(source.getByRole("combobox", { name: "Base branch" })).toBeVisible();
    // Contrast has its own follow up, see the scan of Board, Needs you and History.
    const { violations } = await new AxeBuilder({ page }).include('[role="dialog"]').disableRules(["color-contrast", "region"]).analyze();
    expect(violations.map((violation) => `${violation.id}: ${violation.nodes[0]?.html}`)).toEqual([]);
  });
}

test("reduced motion stops transitions", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openApp(page);
  const duration: number = await needsEntry(page).evaluate((element) => parseFloat(getComputedStyle(element).transitionDuration));
  expect(duration).toBeLessThan(0.001);
});

const SCALE_WORLDS: Record<string, Partial<World>> = {
  "5 children, one orchestrator without Jira": { instances: [boss("boss"), ...childrenOf("boss", 5)] },
  "15 children": { instances: [boss("boss"), ...childrenOf("boss", 15)] },
  "30 children, two orchestrators, long labels": {
    instances: [boss("boss"), ...childrenOf("boss", 30), boss("second"), session(LONG, { parentId: "second" })],
  },
  "15 manual instances": { instances: Array.from({ length: 15 }, (_unused, index) => session(`manual-${index + 1}`)) },
};

for (const viewport of VIEWPORTS) {
  for (const [name, world] of Object.entries(SCALE_WORLDS)) {
    test(`${name} at ${viewport.width}x${viewport.height}`, async ({ page }) => {
      const opened = await openApp(page, { ...world, states: {} }, viewport.width, viewport.height);
      const instances: Instance[] = world.instances ?? [];
      // The mobile home lists no children, they are reached through the orchestrator.
      const listed: Instance[] = isMobileWidth(viewport.width) ? instances.filter((instance) => instance.parentId === undefined) : instances;
      const last: Instance = listed[listed.length - 1];
      const lastRow: Locator = page.getByText(last.label, { exact: true }).first();
      await lastRow.scrollIntoViewIfNeeded();
      await expect(lastRow).toBeInViewport();
      expect(await sideOverflow(page)).toBe(0);

      if (instances[0].orchestrator !== undefined) {
        // On desktop the rail row, on mobile the home card.
        await (isMobileWidth(viewport.width)
          ? page.getByRole("button", { name: /boss \d+ child sessions/ })
          : page.getByText("boss", { exact: true }).first()
        ).click();
        await showBoard(page);
        const own: number = instances.filter((instance) => instance.parentId === "boss").length;
        await expect(board(page).getByText(`${own} active`, { exact: false })).toBeVisible();
        await expect(board(page).getByRole("region", { name: "Queued", exact: true })).toHaveCount(0);
        const lastCard: Locator = board(page).locator("[data-board-card]").filter({ hasText: `boss-child-${own}` }).first();
        await lastCard.scrollIntoViewIfNeeded();
        await expect(lastCard).toBeInViewport();
        expect(await sideOverflow(page)).toBe(0);
      }
      expect(opened.unmocked).toEqual([]);
    });
  }

  test(`closed results are written out at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    const records: ClosedRecord[] = [closed("no-result", null), closed("failed-one", "failed"), closed("cancelled-one", "cancelled")];
    const world = await openApp(page, { today: records }, viewport.width, viewport.height);
    if (isMobileWidth(viewport.width)) await page.getByRole("button", { name: /boss \d+ child sessions/ }).click();
    await showBoard(page);
    await board(page).getByRole("button", { name: "History" }).click();
    const history: Locator = page.getByRole("region", { name: "History" });
    for (const text of ["no-result", "Closed", "Failed", "Cancelled"]) await expect(history.getByText(text).filter({ visible: true }).first()).toBeVisible();
    expect(await sideOverflow(page)).toBe(0);
    expect(world.unmocked).toEqual([]);
  });
}

for (const [name, sessionData] of Object.entries({
  "invalid data with no good snapshot": { snapshot: null, stale: true },
  "no data at all": { snapshot: null, stale: false },
} satisfies Record<string, SessionData>)) {
  test(`${name} leaves the session usable`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await openApp(page, { sessionData });
    await expect(page.getByRole("banner").getByText("boss")).toBeVisible();
    expect(errors).toEqual([]);
  });
}

// text3 does not reach AA at small sizes, so no small text may use it. The amber findings are left
// out on purpose: that color is still a design decision.
const TEXT3: string[] = ["#86868b", "#7f7f86"];
for (const theme of THEMES) {
  test(`no small text is drawn in the dim color, ${theme}`, async ({ page }) => {
    await page.addInitScript((stored: string) => localStorage.setItem("ccdash.theme", stored), theme);
    await openApp(page);
    const dimText = async (): Promise<string[]> => {
      const { violations } = await new AxeBuilder({ page }).exclude(".xterm").withRules(["color-contrast"]).analyze();
      return violations
        .flatMap((violation) => violation.nodes)
        .filter((node) => TEXT3.includes((node.any[0]?.data as { fgColor?: string } | undefined)?.fgColor ?? ""))
        .map((node) => node.html);
    };
    await expect(page.getByRole("banner").getByText("boss")).toBeVisible();
    expect(await dimText(), "terminal view").toEqual([]);
    await showBoard(page);
    expect(await dimText(), "board").toEqual([]);
    await board(page).getByRole("button", { name: "History" }).click();
    await expect(page.getByRole("region", { name: "History" })).toContainText("done-child");
    expect(await dimText(), "history").toEqual([]);
    await page.getByRole("region", { name: "History" }).getByRole("button", { name: /^(Workspace|Back to board)$/ }).click();
    await page.getByTitle("New instance").first().click();
    await expect(page.getByRole("dialog", { name: "New instance" })).toBeVisible();
    expect(await dimText(), "new instance").toEqual([]);
  });
}
