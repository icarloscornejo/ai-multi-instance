// Terminal and Details tabs, the desktop Workspace view and the phone's switch inside the header.
import { expect, test, type Page } from "@playwright/test";
import type { Instance } from "../src/types";
import { FIXED_ISO, INSTANCES, mockApi, stubTerminalSocket } from "./fixtures";

const BASE: Instance = INSTANCES[0];
const instance = (id: string, extra: Partial<Instance> = {}): Instance => ({ ...BASE, id, label: id, tmuxSession: id, ...extra });
const LIST: Instance[] = [
  instance("solo"),
  instance("kestra", { orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7 } } }),
];

async function open(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 844 });
  await page.clock.setFixedTime(FIXED_ISO);
  await mockApi(page, "app");
  await page.route(
    (url) => url.pathname === "/api/instances",
    (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(LIST) }),
  );
  await stubTerminalSocket(page);
  await page.goto("/");
}

test("Details swaps the terminal for the inspector and back", async ({ page }) => {
  await open(page, 1280);
  await page.getByRole("tab", { name: "Details" }).click();
  const details = page.getByRole("tabpanel", { name: "Details" });
  await expect(details.getByRole("heading", { name: "Instance details" })).toBeVisible();
  await expect(page.locator(".xterm:visible")).toHaveCount(0);
  await page.getByRole("tab", { name: "Terminal" }).click();
  await expect(details).toHaveCount(0);
  await expect(page.locator(".xterm:visible")).toHaveCount(1);
});

test("the rail's Workspace row opens the view, and an orchestrator card opens its board", async ({ page }) => {
  await open(page, 1280);
  await page.getByRole("button", { name: "Workspace", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Your sessions" })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Inspector" }).getByRole("heading", { name: "Workspace" })).toBeVisible();
  await page.getByRole("main").getByRole("button", { name: /kestra/ }).click();
  await expect(page.getByRole("region", { name: "Board", exact: true })).toBeVisible();
});

test("on a phone the Terminal/Board switch sits inside the header", async ({ page }) => {
  await open(page, 390);
  await page.getByRole("button", { name: /kestra/ }).first().click();
  const header = page.getByRole("banner");
  await expect(header.getByRole("group", { name: "View" })).toBeVisible();
  expect((await header.boundingBox())!.height).toBe(104);
});
