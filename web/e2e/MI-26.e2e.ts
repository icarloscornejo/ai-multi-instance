import { expect, test, type Page } from "@playwright/test";
import type { ClosedRecord } from "../src/notifications";
import type { AgentStatesResponse, Instance } from "../src/types";
import { FIXED_ISO, INSTANCES, mockApi, stubTerminalSocket } from "./fixtures";

interface Harness {
  states: AgentStatesResponse;
  history: ClosedRecord[];
  instances: Instance[];
  polls: number;
}

const working = { state: "working", updatedAt: FIXED_ISO } as const;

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

async function openSettings(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Settings" }).first().click();
  await expect(page.getByRole("heading", { name: "Notifications" })).toBeVisible();
}

test("settings: defaults, persistence, and permission only on click with denial explained", async ({ page }) => {
  await openApp(page, "default");
  await openSettings(page);
  for (const name of ["Your turn", "Stalled", "Failed"]) await expect(page.getByRole("checkbox", { name })).toBeChecked();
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
