// The phone terminal's header, key bar and session dialogs.
import { expect, test, type Page } from "@playwright/test";
import type { Instance } from "../src/types";
import { FIXED_ISO, INSTANCES, mockApi, stubTerminalSocket } from "./fixtures";

const BASE: Instance = INSTANCES[0];
const instance = (id: string, extra: Partial<Instance> = {}): Instance => ({ ...BASE, id, label: id, tmuxSession: id, ...extra });
const LIST: Instance[] = [instance("kestra", { orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7 } } }), instance("child-a", { parentId: "kestra" })];

async function openTerminal(page: Page, label: string): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.setFixedTime(FIXED_ISO);
  await mockApi(page, "app");
  await page.route(
    (url) => url.pathname === "/api/instances",
    (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(LIST) }),
  );
  await stubTerminalSocket(page);
  await page.goto("/");
  await page.getByText(label, { exact: true }).first().click();
  await expect(page.getByTitle("Back")).toBeVisible();
}

const sheet = (page: Page) => page.getByRole("dialog", { name: "Session actions" });
const openActions = (page: Page) => page.getByRole("button", { name: "Session actions" }).click();

test("a child offers detach and cancel instead of close", async ({ page }) => {
  // The phone home lists no children (V4): the terminal's switcher reaches one.
  await openTerminal(page, "kestra");
  await page.getByRole("button", { name: "Switch instance" }).click();
  await page.getByRole("dialog", { name: "Switch instance" }).getByRole("button", { name: /child-a/ }).click();
  await expect(page.locator("header").getByText("child-a")).toBeVisible();
  await openActions(page);
  await expect(sheet(page).getByRole("button")).toHaveText([
    "✕",
    "Send Ctrl+C",
    "Restart",
    "Instance settings",
    "Detach from orchestrator",
    "Cancel session",
  ]);
  await sheet(page).getByRole("button", { name: "Detach from orchestrator" }).click();
  await expect(page.getByRole("dialog", { name: "Detach session" })).toBeVisible();
});

test("a top instance offers close, and the header and bar reach their screens", async ({ page }) => {
  await openTerminal(page, "kestra");
  await openActions(page);
  await expect(sheet(page).getByRole("button", { name: "Close instance" })).toBeVisible();
  await sheet(page).getByRole("button", { name: "Close dialog" }).click();

  await page.getByRole("button", { name: "Inspector" }).click();
  await expect(page.getByRole("dialog", { name: "Details" })).toContainText("Session");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Switch instance" }).click();
  await page.getByRole("dialog", { name: "Switch instance" }).getByRole("button", { name: /child-a/ }).click();
  await expect(page.locator("header").getByText("child-a")).toBeVisible();

  await page.getByRole("button", { name: /^Needs you, / }).click();
  await expect(page.getByRole("region", { name: "Needs you" })).toBeVisible();
});
