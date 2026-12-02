// Phone: History has one top bar and Back (browser or system) leaves every full screen view.
import { expect, test, type Page } from "@playwright/test";
import type { Instance } from "../src/types";
import { FIXED_ISO, INSTANCES, mockApi, stubTerminalSocket } from "./fixtures";

test.use({ viewport: { width: 390, height: 844 } });

const BASE: Instance = INSTANCES[0];
const LIST: Instance[] = [
  { ...BASE, id: "kestra", label: "kestra", tmuxSession: "kestra", orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7 } } },
];

const needs = (page: Page) => page.getByRole("region", { name: "Needs you", exact: true });
const history = (page: Page) => page.getByRole("region", { name: "History" });
const boardSwitch = (page: Page) => page.getByRole("button", { name: "Board", exact: true });
const backButton = (page: Page) => page.getByRole("button", { name: "Back", exact: true });
const settingsTitle = (page: Page) => page.getByText("Your workspace");
const historyState = (page: Page): Promise<unknown> => page.evaluate(() => window.history.state);

async function openBoard(page: Page): Promise<void> {
  await page.clock.setFixedTime(FIXED_ISO);
  await mockApi(page, "app");
  await page.route(
    (url) => url.pathname === "/api/instances",
    (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(LIST) }),
  );
  await page.route(
    (url) => url.pathname.startsWith("/api/history"),
    (route) => route.fulfill({ contentType: "application/json", body: "[]" }),
  );
  await stubTerminalSocket(page);
  await page.goto("/");
  await page.getByText("kestra", { exact: true }).first().click();
  await boardSwitch(page).click();
}

const openHistory = (page: Page) => page.getByRole("region", { name: "Board" }).getByRole("button", { name: "History" }).click();

test("desktop: History from a board keeps the Terminal / Board switch, as the V4", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(FIXED_ISO);
  await mockApi(page, "app");
  await page.route(
    (url) => url.pathname === "/api/instances",
    (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(LIST) }),
  );
  await page.route(
    (url) => url.pathname.startsWith("/api/history"),
    (route) => route.fulfill({ contentType: "application/json", body: "[]" }),
  );
  await stubTerminalSocket(page);
  await page.goto("/");
  await boardSwitch(page).click();
  await openHistory(page);
  await expect(history(page)).toBeVisible();
  await expect(page).toHaveScreenshot("history-from-board-1440.png");
  await boardSwitch(page).click();
  await expect(history(page)).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Board" })).toBeVisible();
});

test("History from a board has one top bar and Back returns to the board", async ({ page }) => {
  await openBoard(page);
  await openHistory(page);
  await expect(history(page)).toBeVisible();
  await expect(backButton(page)).toHaveCount(1);
  await expect(boardSwitch(page)).toHaveCount(0);
  await expect(page).toHaveScreenshot("history-from-board-390.png");

  await page.goBack();
  await expect(history(page)).toHaveCount(0);
  await expect(boardSwitch(page)).toBeVisible();
});

test("Needs you tapped again on itself takes one Back to leave", async ({ page }) => {
  await openBoard(page);
  await page.getByRole("button", { name: /^Needs you, / }).first().click();
  await page.getByRole("button", { name: /^Needs you, / }).first().click();
  await page.goBack();
  await expect(needs(page)).toHaveCount(0);
  await expect(boardSwitch(page)).toBeVisible();
});

test("after a reload on History, one Back leaves it", async ({ page }) => {
  await openBoard(page);
  await openHistory(page);
  await page.reload();
  await expect(history(page)).toBeVisible();
  await page.goBack();
  await expect(history(page)).toHaveCount(0);
  await expect(boardSwitch(page)).toBeVisible();
});

test("Back leaves Settings to where it was opened from", async ({ page }) => {
  await openBoard(page);
  await openHistory(page);
  await page.getByRole("main").getByRole("button", { name: "Settings" }).click();
  await expect(settingsTitle(page)).toBeVisible();
  await page.goBack();
  await expect(history(page)).toBeVisible();
  await page.goBack();
  await expect(boardSwitch(page)).toBeVisible();

  // Its own Cancel consumes the same entry.
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(boardSwitch(page)).toBeVisible();
  await page.goBack();
  await expect(boardSwitch(page)).toHaveCount(0);
  await expect.poll(() => historyState(page)).toBeNull();
});
