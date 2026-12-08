import { expect, test, type Page } from "@playwright/test";
import type { AgentStatesResponse, Instance } from "../src/types";
import { FIXED_ISO, INSTANCES, THEMES, mockApi, stubTerminalSocket, type SocketStub } from "./fixtures";

const minutesAgo = (minutes: number): string => new Date(Date.parse(FIXED_ISO) - minutes * 60_000).toISOString();
const BASE: Instance = INSTANCES[0];
const instance = (id: string, extra: Partial<Instance> = {}): Instance => ({ ...BASE, id, label: id, tmuxSession: id, ...extra });

const LIST: Instance[] = [
  instance("plain-one"),
  instance("kestra", { orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7 } } }),
  instance("stalled-child", { parentId: "kestra" }),
  instance("waiting-solo"),
];
const NEEDS: AgentStatesResponse = {
  "plain-one": { state: "working", updatedAt: FIXED_ISO },
  "waiting-solo": { state: "waiting", updatedAt: FIXED_ISO, needSince: minutesAgo(3) },
  "stalled-child": { state: "idle", childState: "stalled", updatedAt: FIXED_ISO, needSince: minutesAgo(12) },
};

async function openApp(page: Page, width = 1440, states: AgentStatesResponse = NEEDS): Promise<{ sent: string[]; stub: SocketStub }> {
  await page.setViewportSize({ width, height: width > 767 ? 900 : 844 });
  await page.clock.setFixedTime(FIXED_ISO);
  await mockApi(page, "app");
  await page.route(
    (url) => url.pathname.startsWith("/api/instances"),
    async (route) => {
      const { pathname } = new URL(route.request().url());
      const json = (body: unknown): Promise<void> => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
      if (route.request().method() !== "GET") return route.fallback();
      if (pathname === "/api/instances") return json(LIST);
      if (pathname === "/api/instances/agent-states") return json(states);
      const tail = /^\/api\/instances\/([^/]+)\/terminal-tail$/.exec(pathname);
      if (tail !== null) return json({ lines: [`last line of ${tail[1]}`, "Do you want to proceed?"] });
      return route.fallback();
    },
  );
  const stub: SocketStub = await stubTerminalSocket(page);
  // Registered after the stub on purpose: it records what the app types into a terminal.
  const sent: string[] = [];
  page.on("websocket", (socket) =>
    socket.on("framesent", ({ payload }) => {
      const text = String(payload);
      if (text.includes('"input"')) sent.push(text);
    }),
  );
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  return { sent, stub };
}

const entry = (page: Page, count: number) => page.getByRole("button", { name: `Needs you, ${count} sessions` });
const view = (page: Page) => page.getByRole("region", { name: "Needs you" });
const rows = (page: Page) => view(page).getByRole("listitem");
const header = (page: Page) => page.getByRole("banner");

test("rail counts the needs and the view lists them oldest first", async ({ page }) => {
  await openApp(page);
  await entry(page, 2).click();

  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).first()).toContainText("stalled-child");
  await expect(rows(page).first()).toContainText("stalled");
  await expect(rows(page).first()).toContainText("kestra");
  await expect(rows(page).first()).toContainText("12m stalled");
  await expect(rows(page).first()).toContainText("Idle threshold exceeded");
  await expect(rows(page).nth(1)).toContainText("3m waiting");
  await expect(rows(page).nth(1)).toContainText("last line of waiting-solo · Do you want to proceed?");

  await rows(page).nth(1).getByRole("button", { name: "Respond" }).click();
  await expect(view(page)).toHaveCount(0);
  await expect(header(page).getByText("waiting-solo")).toBeVisible();
});

test("N opens the oldest need, but not while typing in the terminal or renaming", async ({ page }) => {
  const { stub } = await openApp(page);
  await expect(entry(page, 2)).toBeVisible();
  await expect.poll(() => stub.readyIds.has("plain-one")).toBe(true);

  await page.locator(".xterm-helper-textarea:visible, .xterm-helper-textarea").first().focus();
  await page.keyboard.press("n");
  await expect(header(page).getByText("plain-one")).toBeVisible();

  await page.getByTitle("plain-one (double-click to rename)").dblclick();
  await page.keyboard.press("n");
  await expect(page.locator("aside").first().locator("input")).toHaveValue("n");
  await page.keyboard.press("Escape");
  await expect(header(page).getByText("plain-one")).toBeVisible();

  // Leaving the rename may hand the focus back to the terminal a moment later, even after a blur,
  // and then the N is typed into it: leave the terminal again until the shortcut takes.
  await expect(async () => {
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.keyboard.press("n");
    await expect(header(page).getByText("stalled-child")).toBeVisible({ timeout: 500 });
  }).toPass();
});

test("opening the view takes the keyboard away from the terminal", async ({ page }) => {
  const { sent, stub } = await openApp(page);
  await expect.poll(() => stub.readyIds.has("plain-one")).toBe(true);
  await entry(page, 2).click();
  await expect(view(page).getByRole("heading", { name: "Needs you" })).toBeFocused();
  const before = sent.length;
  await page.keyboard.press("x");
  expect(sent.length).toBe(before);
  await page.keyboard.press("Escape");
  await expect(view(page)).toHaveCount(0);
});

test("nothing needs you: empty state, left through the rail", async ({ page }) => {
  await openApp(page, 1440, {});
  await entry(page, 0).click();
  await expect(view(page)).toContainText("No sessions need attention");
  await expect(view(page).getByRole("button", { name: "Close" })).toHaveCount(0);
  await entry(page, 0).click();
  await expect(view(page)).toHaveCount(0);
});

test("mobile: the top bar's Back returns home and the row action opens the terminal", async ({ page }) => {
  await openApp(page, 390);
  await entry(page, 2).click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(view(page)).toHaveCount(0);
  await entry(page, 2).click();
  await rows(page).first().getByRole("button", { name: "Inspect" }).click();
  // A child opens in the side panel, over the list.
  await expect(page.getByRole("dialog", { name: "stalled-child" })).toBeVisible();
  await page.getByRole("button", { name: "Close panel" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await rows(page).nth(1).getByRole("button", { name: "Respond" }).click();
  await expect(view(page)).toHaveCount(0);
  await expect(page.getByText("waiting-solo").first()).toBeVisible();
});

test("mobile: Back closes the view and leaves no dead history entry", async ({ page }) => {
  await openApp(page, 390);
  const historyState = (): Promise<unknown> => page.evaluate(() => window.history.state);

  await entry(page, 2).click();
  await page.goBack();
  await expect(view(page)).toHaveCount(0);
  await expect(entry(page, 2)).toBeVisible();

  // The top bar's Back consumes the same entry the browser's would.
  await entry(page, 2).click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(view(page)).toHaveCount(0);
  await expect.poll(historyState).toBeNull();

  // Opening a session from the view: one Back lands on home, not on the view.
  await entry(page, 2).click();
  await rows(page).nth(1).getByRole("button", { name: "Respond" }).click();
  // The terminal header carries its own Needs you button, so Back is what tells the screens apart.
  await expect(page.getByTitle("Back")).toBeVisible();
  await expect(view(page)).toHaveCount(0);
  await page.goBack();
  await expect(page.getByTitle("Back")).toHaveCount(0);
  await expect(entry(page, 2)).toBeVisible();
  await expect(view(page)).toHaveCount(0);
  await expect.poll(historyState).toBeNull();
});

test("mobile home header at 375", async ({ page }) => {
  await openApp(page, 375);
  await expect(entry(page, 2)).toBeVisible();
  await expect(page).toHaveScreenshot("home-375.png");
});

for (const theme of THEMES) {
  for (const width of [1440, 390]) {
    test(`needs you view, ${theme}, ${width}`, async ({ page }) => {
      await page.addInitScript((stored: string) => localStorage.setItem("ccdash.theme", stored), theme);
      await openApp(page, width);
      await entry(page, 2).click();
      await expect(rows(page).nth(1)).toContainText("last line of");
      await expect(page).toHaveScreenshot(`needs-you-${theme}-${width}.png`);
    });
  }
}
