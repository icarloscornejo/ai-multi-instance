import { expect, test, type Page } from "@playwright/test";
import type { ClosedRecord } from "../src/notifications";
import type { AgentStatesResponse, Instance } from "../src/types";
import { FIXED_ISO, INSTANCES, THEMES, mockApi, stubTerminalSocket } from "./fixtures";

interface Harness {
  states: AgentStatesResponse;
  history: ClosedRecord[];
  instances: Instance[];
  polls: number;
}

interface Shown {
  title: string;
  body: string;
}

const working = { state: "working", updatedAt: FIXED_ISO } as const;
const waiting = { state: "waiting", updatedAt: FIXED_ISO, needSince: FIXED_ISO } as const;

async function openApp(page: Page, permission: NotificationPermission = "granted"): Promise<Harness> {
  const harness: Harness = { states: { "e2e-1": working }, history: [], instances: [...INSTANCES], polls: 0 };
  await page.addInitScript((initial: NotificationPermission) => {
    const store = window as unknown as { shown: unknown[]; asked: number };
    store.shown = [];
    store.asked = 0;
    class Fake {
      static permission: NotificationPermission = initial;
      static async requestPermission(): Promise<NotificationPermission> {
        store.asked += 1;
        Fake.permission = "denied";
        return Fake.permission;
      }
      onclick: (() => void) | null = null;
      readonly body: string;
      constructor(
        readonly title: string,
        options: { body: string },
      ) {
        this.body = options.body;
        store.shown.push(this);
      }
      close(): void {}
    }
    Object.defineProperty(window, "Notification", { value: Fake });
  }, permission);
  await mockApi(page, "app");
  await page.route(
    (url) => ["/api/instances", "/api/instances/agent-states", "/api/history"].includes(url.pathname),
    async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const { pathname } = new URL(route.request().url());
      if (pathname === "/api/instances/agent-states") harness.polls += 1;
      const body = pathname === "/api/history" ? harness.history : pathname === "/api/instances" ? harness.instances : harness.states;
      return route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
    },
  );
  await stubTerminalSocket(page);
  await page.goto("/");
  await expect.poll(() => harness.polls).toBeGreaterThan(0);
  return harness;
}

const shown = (page: Page): Promise<Shown[]> =>
  page.evaluate(() => (window as unknown as { shown: Shown[] }).shown.map(({ title, body }) => ({ title, body })));
const clickFirst = (page: Page): Promise<void> =>
  page.evaluate(() => (window as unknown as { shown: { onclick: () => void }[] }).shown[0].onclick());
const hideTab = (page: Page): Promise<void> =>
  page.evaluate(() => void Object.defineProperty(document, "hidden", { get: () => true }));
const morePolls = async (harness: Harness, count: number): Promise<void> => {
  const target = harness.polls + count;
  await expect.poll(() => harness.polls, { timeout: 15_000 }).toBeGreaterThanOrEqual(target);
};
const activeId = (page: Page): Promise<string | null> => page.evaluate(() => localStorage.getItem("ccdash.activeInstanceId"));

async function openSettings(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Settings" }).first().click();
  await expect(page.getByRole("heading", { name: "Notifications" })).toBeVisible();
}

test("settings: defaults, persistence, and permission only on click with denial explained", async ({ page }) => {
  await openApp(page, "default");
  await openSettings(page);
  for (const name of ["Waiting", "Stalled", "Failed"]) await expect(page.getByRole("checkbox", { name })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Completed" })).not.toBeChecked();
  const asked = (): Promise<number> => page.evaluate(() => (window as unknown as { asked: number }).asked);
  expect(await asked()).toBe(0);

  await page.getByRole("button", { name: "Enable notifications" }).click();
  expect(await asked()).toBe(1);
  await expect(page.getByText("Needs you still works", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Enable notifications" })).toHaveCount(0);

  await page.getByRole("checkbox", { name: "Completed" }).check();
  await page.reload();
  await openSettings(page);
  await expect(page.getByRole("checkbox", { name: "Completed" })).toBeChecked();
});

for (const theme of THEMES) {
  for (const width of [1440, 390]) {
    test(`notifications section, ${theme}, ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: width > 767 ? 900 : 844 });
      await page.addInitScript((stored: string) => localStorage.setItem("ccdash.theme", stored), theme);
      await openApp(page, "default");
      await openSettings(page);
      await page.evaluate(() => document.fonts.ready);
      const section = page.locator("section", { has: page.getByRole("heading", { name: "Notifications" }) });
      await expect(section).toHaveScreenshot(`section-${theme}-${width}.png`);
    });
  }
}

test("a click with Settings open keeps it open and selects the session underneath", async ({ page }) => {
  const harness = await openApp(page);
  await openSettings(page);
  harness.states = { "e2e-2": waiting };
  await expect.poll(() => shown(page)).toHaveLength(1);

  await clickFirst(page);
  await expect.poll(() => activeId(page)).toBe("e2e-2");
  await expect(page.getByRole("heading", { name: "Notifications" })).toBeVisible();
});

test("one notification per transition, and a click opens the session", async ({ page }) => {
  const harness = await openApp(page);
  harness.states = { "e2e-1": working, "e2e-2": waiting };
  await expect.poll(() => shown(page)).toEqual([{ title: "web-app", body: "Waiting" }]);
  await morePolls(harness, 2);
  expect(await shown(page)).toHaveLength(1);

  await clickFirst(page);
  await expect.poll(() => activeId(page)).toBe("e2e-2");
});

test("a click on a session that is gone switches nothing", async ({ page }) => {
  const harness = await openApp(page);
  harness.states = { "e2e-2": waiting };
  await expect.poll(() => shown(page)).toHaveLength(1);
  harness.instances = INSTANCES.filter((instance) => instance.id !== "e2e-2");
  await expect(page.getByText("web-app", { exact: true })).toHaveCount(0, { timeout: 15_000 });

  await clickFirst(page);
  expect(await activeId(page)).toBe("e2e-1");
});

test("a failed close notifies, a cancelled one does not", async ({ page }) => {
  const harness = await openApp(page);
  await page.waitForResponse((response) => response.url().includes("/api/history"), { timeout: 15_000 });
  harness.history = [
    { recordId: "r1", id: "gone-1", label: "child-failed", result: { status: "failed", text: "boom" } },
    { recordId: "r2", id: "gone-2", label: "child-cancelled", result: { status: "cancelled" } },
  ];
  await expect.poll(() => shown(page), { timeout: 15_000 }).toEqual([{ title: "child-failed", body: "Failed" }]);
});

test("a hidden tab still notifies", async ({ page }) => {
  const harness = await openApp(page);
  await hideTab(page);
  harness.states = { "e2e-2": waiting };
  await expect.poll(() => shown(page), { timeout: 15_000 }).toHaveLength(1);
});

test("a hidden tab without permission does not poll", async ({ page }) => {
  const harness = await openApp(page, "denied");
  await hideTab(page);
  // Lets a request already in flight land before counting.
  await page.waitForTimeout(500);
  const before = harness.polls;
  await page.waitForTimeout(4_500);
  expect(harness.polls).toBe(before);
});
