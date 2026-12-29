// The one top bar of the desktop, and what replaced Board.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { HistoryRecord, Instance } from "../src/types";
import { FIXED_ISO, INSTANCES, mockApi, stubTerminalSocket, type SocketStub } from "./fixtures";

const THEMES = ["snow-country", "light", "dark"] as const;
const WIDTHS = [1200, 1512, 1920, 2560] as const;
const LONG = "a-session-name-long-enough-that-no-bar-can-ever-hold-it-whole ".repeat(8).trim();

const instance = (id: string, extra: Partial<Instance> = {}): Instance => ({ ...INSTANCES[0], id, label: id, tmuxSession: id, ...extra });
const BOSS: Instance = instance("kestra", { orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7 } } });
const CHILD: Instance = instance("child-a", { parentId: "kestra" });
const record = (recordId: string, label: string, parentId: string): HistoryRecord => ({
  recordId,
  id: recordId,
  label,
  tag: null,
  repo: "/Users/dev/projects/shop",
  branch: null,
  parentId,
  parentName: parentId,
  parentCreatedAt: FIXED_ISO,
  result: null,
  costUsd: null,
  startedAt: FIXED_ISO,
  endedAt: FIXED_ISO,
});

interface Options {
  list?: Instance[];
  width?: number;
  theme?: (typeof THEMES)[number];
  stopped?: boolean;
  savedBoard?: boolean;
}

interface Opened {
  stub: SocketStub;
  posts: string[];
  errors: string[];
  unmocked: string[];
}

async function openApp(page: Page, { list, width = 1512, theme = "light", stopped = false, savedBoard = false }: Options = {}): Promise<Opened> {
  await page.setViewportSize({ width, height: width > 767 ? 900 : 844 });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript(
    ([chosen, board]) => {
      if (sessionStorage.getItem("seeded") !== null) return;
      sessionStorage.setItem("seeded", "1");
      localStorage.setItem("ccdash.theme", chosen as string);
      if (board) localStorage.setItem("ccdash.boardOrchestrators", '["kestra"]');
    },
    [theme, savedBoard] as const,
  );
  const unmocked: string[] = await mockApi(page, "app");
  const posts: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let instances: Instance[] = list ?? [BOSS, CHILD];
  await page.route(
    (url) => url.pathname.startsWith("/api/instances") || url.pathname === "/api/history",
    async (route) => {
      const request = route.request();
      const { pathname } = new URL(request.url());
      const json = (body: unknown): Promise<void> => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
      if (request.method() === "POST" && /\/(detach|restart)$/.test(pathname)) {
        posts.push(pathname);
        if (pathname.endsWith("/detach")) instances = instances.map((one) => (one.id === "child-a" ? { ...one, parentId: undefined } : one));
        return json({ id: "child-a", detached: true, status: "restarted" });
      }
      if (request.method() !== "GET") return route.fallback();
      if (pathname === "/api/history") return json([record("r1", "mine-closed", "kestra"), record("r2", "other-closed", "someone-else")]);
      if (pathname === "/api/instances") return json(instances);
      if (pathname === "/api/instances/agent-states") return json(stopped ? {} : { "child-a": { state: "idle", updatedAt: FIXED_ISO }, kestra: { state: "working", updatedAt: FIXED_ISO } });
      if (pathname.endsWith("/session-data")) return json({ snapshot: null, stale: false, updatedAt: null });
      if (pathname.endsWith("/live-status") && (stopped || instances.find((one) => pathname.includes(`/${one.id}/`))?.shellOnly === true)) {
        return json({ available: false, reason: "no-agent" });
      }
      if (/\/(live-status|git)$/.test(pathname)) {
        return json(pathname.endsWith("/git") ? { cwd: "/Users/dev/projects/shop", branch: "main" } : { available: true, provider: "claude", updatedAt: FIXED_ISO });
      }
      return route.fallback();
    },
  );
  const stub: SocketStub = await stubTerminalSocket(page);
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  return { stub, posts, errors, unmocked };
}

const bar = (page: Page): Locator => page.getByRole("banner");
const toggle = (page: Page): Locator => bar(page).getByRole("button", { name: "Details", exact: true });
const panel = (page: Page): Locator => page.getByRole("complementary", { name: "Details", exact: true });
const tab = (page: Page, name: string): Locator => page.getByRole("tab", { name, exact: true });
const box = async (locator: Locator) => (await locator.boundingBox())!;

for (const theme of THEMES) {
  for (const width of WIDTHS) {
    test(`one bar at ${width} ${theme}`, async ({ page }) => {
      await openApp(page, { width, theme, list: [instance("s1", { label: LONG })] });
      const title = bar(page).getByTitle(LONG);
      await expect(title).toBeVisible();
      await expect(panel(page)).toBeVisible();
      const header = await box(bar(page));
      expect(header.height).toBe(48);
      expect((await box(page.getByRole("main"))).y).toBe(header.y + 48);
      expect(await title.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);

      // The name and state sit in the middle of the bar, with the panel open or closed.
      const offCenter = async (): Promise<number> => {
        const center = await box(title.locator(".."));
        const whole = await box(bar(page));
        return Math.abs(center.x + center.width / 2 - (whole.x + whole.width / 2));
      };
      const tabsX = (await box(tab(page, "Terminal"))).x;
      expect(await offCenter()).toBeLessThanOrEqual(1);
      await toggle(page).click();
      await expect(panel(page)).toHaveCount(0);
      expect(await offCenter()).toBeLessThanOrEqual(1);
      expect((await box(tab(page, "Terminal"))).x).toBe(tabsX);
      const button = await box(toggle(page));
      expect(button.x + button.width).toBeLessThanOrEqual(width);
      await toggle(page).click();

      expect((await new AxeBuilder({ page }).include("header").analyze()).violations).toEqual([]);
      // The name of the text never covers the session's, with either tab open.
      const namedAfterTitle = async (name: string): Promise<void> => {
        const end = await box(title);
        expect((await box(bar(page).getByText(name, { exact: true }))).x).toBeGreaterThanOrEqual(end.x + end.width);
      };
      await namedAfterTitle("Terminal text");
      await expect(bar(page)).toHaveScreenshot(`bar-${width}-${theme}.png`);
      await tab(page, "Conversation").click();
      await namedAfterTitle("Conversation text");
    });
  }

  test(`phone header at 390 ${theme}, with a saved Board choice`, async ({ page }) => {
    const { errors } = await openApp(page, { width: 390, theme, savedBoard: true });
    await page.getByRole("button", { name: /kestra \d+ child sessions/ }).click();
    for (const name of ["Back", "Menu"]) {
      await expect(page.getByRole("button", { name, exact: true }).first()).toBeVisible();
    }
    for (const name of ["Terminal", "Conversation", "Details"]) await expect(tab(page, name)).toBeVisible();
    await expect(page.getByRole("group", { name: "View" })).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem("ccdash.boardOrchestrators"))).toBeNull();
    expect(errors).toEqual([]);
    await expect(bar(page)).toHaveScreenshot(`phone-390-${theme}.png`);
  });
}

test("keyboard, the saved panel and a plain terminal", async ({ page }) => {
  const list: Instance[] = [instance("s1"), instance("shell", { shellOnly: true }), instance("own", { provider: "custom" })];
  const { stub } = await openApp(page, { list });
  // The terminal takes the focus once it connects: start after that.
  await expect.poll(() => stub.readyIds.has("s1")).toBe(true);
  await expect(page.locator(".xterm-helper-textarea:focus")).toHaveCount(1);
  await tab(page, "Terminal").focus();
  await page.keyboard.press("ArrowRight");
  await expect(tab(page, "Conversation")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(tab(page, "Terminal")).toBeFocused();
  // The shown terminal decides about the focus two frames later: Tab after that.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  // The three text size buttons sit before Details.
  for (let press = 0; press < 4; press += 1) await page.keyboard.press("Tab");
  await expect(toggle(page)).toBeFocused();
  await expect(tab(page, "Details")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(panel(page)).toHaveCount(0);
  await page.reload();
  await expect(toggle(page)).toHaveAttribute("aria-expanded", "false");
  await toggle(page).click();

  for (const id of ["shell", "own"]) {
    await page.getByRole("button", { name: new RegExp(`^${id}\\b`) }).first().click();
    await expect(bar(page).getByTitle(id)).toBeVisible();
    await expect(page.getByRole("tab")).toHaveCount(1);
  }
  await page.getByRole("button", { name: /^shell\b/ }).first().click();
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).getByText("Loading...")).toHaveCount(0);
  await expect(bar(page).getByText("Stopped")).toHaveCount(0);
  await expect(panel(page).getByText("Stopped")).toHaveCount(0);
});

test("below the docked width the same button opens Details over the session", async ({ page }) => {
  const { stub } = await openApp(page, { width: 1100 });
  await expect(panel(page)).toHaveCount(0);
  const width = (await box(page.getByRole("main"))).width;
  await toggle(page).click();
  await expect(panel(page)).toBeVisible();
  const header = await box(bar(page));
  expect((await box(panel(page))).y).toBe(header.y + header.height);
  expect((await box(page.getByRole("main"))).width).toBe(width);
  await toggle(page).click();
  await expect(panel(page)).toHaveCount(0);
  await toggle(page).click();
  await page.reload();
  await expect(panel(page)).toHaveCount(0);
  expect(stub.opens.size).toBe(1);
  // History opened from the overlay is not covered by it.
  await toggle(page).click();
  await panel(page).getByRole("button", { name: "History", exact: true }).click();
  await expect(page.getByRole("button", { name: "Back to session" })).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
});

test("an orchestrator opens on its terminal, and Details has its History", async ({ page }) => {
  const { stub, errors, unmocked } = await openApp(page, { savedBoard: true });
  await expect.poll(() => stub.readyIds.has("kestra")).toBe(true);
  await expect(page.getByRole("group", { name: "View" })).toHaveCount(0);
  await toggle(page).click();
  await toggle(page).click();
  expect(stub.opens.get("kestra")).toBe(1);

  await panel(page).getByRole("button", { name: "History", exact: true }).click();
  await expect(page.getByText("mine-closed").first()).toBeVisible();
  await expect(page.getByText("other-closed")).toHaveCount(0);
  await page.getByRole("button", { name: "Back to session" }).click();
  await expect(bar(page).getByTitle("kestra")).toBeVisible();
  expect(errors).toEqual([]);
  expect(unmocked).toEqual([]);
});

test("a stopped orchestrator can be restarted from Details", async ({ page }) => {
  const { posts } = await openApp(page, { stopped: true });
  await panel(page).getByRole("button", { name: "Restart", exact: true }).click();
  await page.getByRole("dialog", { name: "Restart session" }).getByRole("button", { name: "Restart", exact: true }).click();
  await expect.poll(() => posts).toEqual(["/api/instances/kestra/restart"]);
});

test("a child is detached from Details and the list changes at once", async ({ page }) => {
  const { posts } = await openApp(page);
  await page.getByRole("button", { name: /^child-a\b/ }).first().click();
  await panel(page).getByRole("button", { name: "Detach from orchestrator" }).click();
  await page.getByRole("dialog", { name: "Detach session" }).getByRole("button", { name: "Detach", exact: true }).click();
  // Within 1 s: before the 5 s list refresh.
  await expect(panel(page).getByRole("button", { name: "Detach from orchestrator" })).toHaveCount(0, { timeout: 1000 });
  await expect(panel(page).getByRole("button", { name: "Close instance" })).toBeVisible({ timeout: 1000 });
  expect(posts).toEqual(["/api/instances/child-a/detach"]);
});

test("phone: the orchestrator's History opens from the Details tab", async ({ page }) => {
  await openApp(page, { width: 390 });
  await page.getByRole("button", { name: /kestra \d+ child sessions/ }).click();
  await tab(page, "Details").click();
  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect(page.getByText("mine-closed").first()).toBeVisible();
  await expect(page.getByText("other-closed")).toHaveCount(0);
  await page.goBack();
  await expect(tab(page, "Terminal")).toBeVisible();
});
