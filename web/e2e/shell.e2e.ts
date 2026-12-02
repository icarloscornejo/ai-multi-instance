import { expect, test, type Locator, type Page } from "@playwright/test";
import { INSTANCES, mockApi, stubTerminalSocket, type MockOptions, type RecordedRequest, type Scenario, type SocketStub } from "./fixtures";

const HEIGHT = 900;
const FIRST_ID = INSTANCES[0].id;

interface Opened {
  page: Page;
  stub: SocketStub;
  unmocked: string[];
  requests: RecordedRequest[];
}

async function openShell(
  page: Page,
  width: number,
  options: { scenario?: Scenario; height?: number; updateAvailable?: boolean } = {},
): Promise<Opened> {
  const requests: RecordedRequest[] = [];
  const mockOptions: MockOptions = { requests, updateAvailable: options.updateAvailable };
  await page.setViewportSize({ width, height: options.height ?? HEIGHT });
  const unmocked: string[] = await mockApi(page, options.scenario ?? "app", mockOptions);
  const stub: SocketStub = await stubTerminalSocket(page);
  await page.goto("/");
  if ((options.scenario ?? "app") === "app") {
    await expect(page.getByRole("banner").getByText(INSTANCES[0].label)).toBeVisible();
    await expect.poll(() => stub.readyIds.has(FIRST_ID)).toBe(true);
  }
  return { page, stub, unmocked, requests };
}

const rail = (page: Page): Locator => page.locator("aside").first();
// The inspector is the second aside; it is absent while hidden.
const inspector = (page: Page): Locator => page.locator("aside").nth(1);
const header = (page: Page): Locator => page.getByRole("banner");
const inspectorToggle = (page: Page): Locator => header(page).getByRole("button", { name: /inspector/i });

async function boxOf(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error("element has no box");
  }
  return box;
}

test("rail, rows, header and inspector have the V4 sizes", async ({ page }) => {
  const { unmocked } = await openShell(page, 1440);
  expect((await boxOf(rail(page))).width).toBe(248);
  expect((await boxOf(rail(page).locator("div.group").first())).height).toBe(37);
  expect((await boxOf(header(page))).height).toBe(58);
  expect((await boxOf(inspector(page))).width).toBe(286);
  expect(unmocked).toEqual([]);
});

test("hiding the inspector is remembered on the device and does not reconnect the terminal", async ({ page }) => {
  const { stub } = await openShell(page, 1440);
  const opensBefore = stub.opens.get(FIRST_ID);
  await inspectorToggle(page).click();
  await expect(page.locator("aside")).toHaveCount(1);
  await expect(inspectorToggle(page)).toHaveAttribute("aria-expanded", "false");
  expect(stub.opens.get(FIRST_ID)).toBe(opensBefore);

  await page.reload();
  await expect(page.locator("aside")).toHaveCount(1);
  await expect(inspectorToggle(page)).toHaveAttribute("aria-expanded", "false");

  await inspectorToggle(page).click();
  await expect(page.locator("aside")).toHaveCount(2);
  expect((await boxOf(inspector(page))).width).toBe(286);
});

test("at 1150 px and below the details open as an overlay that never changes the saved choice", async ({ page }) => {
  await openShell(page, 1024, { height: 600 });
  await expect(page.locator("aside")).toHaveCount(1);

  await inspectorToggle(page).click();
  await expect(page.locator("aside")).toHaveCount(2);
  const overlay = await boxOf(inspector(page));
  expect(overlay.width).toBe(286);
  expect(overlay.x + overlay.width).toBe(1024);
  expect(overlay.y).toBeGreaterThanOrEqual(58);
  // The last action stays reachable by scrolling the overlay itself.
  const lastAction = inspector(page).getByRole("button", { name: "Close instance" });
  await lastAction.scrollIntoViewIfNeeded();
  expect((await boxOf(lastAction)).y + (await boxOf(lastAction)).height).toBeLessThanOrEqual(600);
  // The header button is still on top and clickable.
  await inspectorToggle(page).click();
  await expect(page.locator("aside")).toHaveCount(1);

  await inspectorToggle(page).click();
  await page.reload();
  await expect(page.locator("aside")).toHaveCount(1);
  expect(await page.evaluate(() => localStorage.getItem("ccdash.inspectorVisible"))).toBeNull();
});

test("the breakpoint is 1150 px and an open overlay does not come back after crossing it", async ({ page }) => {
  await openShell(page, 1150);
  await expect(page.locator("aside")).toHaveCount(1);
  await inspectorToggle(page).click();
  await expect(page.locator("aside")).toHaveCount(2);

  await page.setViewportSize({ width: 1151, height: HEIGHT });
  await expect(page.locator("aside")).toHaveCount(2);
  const docked = await boxOf(inspector(page));
  expect(docked.width).toBe(286);
  // Polled: under load the header can still have its old width right after the inspector docks.
  await expect.poll(async () => (await boxOf(page.getByRole("banner"))).width).toBeLessThan(1151 - 248);

  await page.setViewportSize({ width: 1150, height: HEIGHT });
  await expect(page.locator("aside")).toHaveCount(1);
});

test("rename, reorder and close keep working in the new rail", async ({ page }) => {
  const { requests } = await openShell(page, 1440);

  const secondLabel = rail(page).getByText("web-app", { exact: true });
  await secondLabel.click();
  await expect(header(page).getByText("web-app")).toBeVisible();
  await secondLabel.dblclick();
  // The row is aria-disabled while renaming (drag is off), which makes Playwright refuse fill();
  // the input is already focused with its text selected, so typing replaces it as a person would.
  await expect(rail(page).locator("input")).toBeFocused();
  await page.keyboard.type("web-app-2");
  await page.keyboard.press("Enter");
  await expect(header(page).getByText("web-app-2")).toBeVisible();
  expect(requests.find((request) => request.method === "PATCH")?.body).toEqual({ label: "web-app-2" });

  const first = await boxOf(rail(page).getByText("api-gateway", { exact: true }));
  const second = await boxOf(rail(page).getByText("web-app-2", { exact: true }));
  await page.mouse.move(second.x + 4, second.y + second.height / 2);
  await page.mouse.down();
  await page.mouse.move(first.x + 4, first.y - 4, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => requests.find((request) => request.method === "PUT")?.body).toEqual({
    order: ["e2e-2", "e2e-1", "e2e-3", "e2e-4", "e2e-5"],
  });

  const activeRow = rail(page).locator("div.group", { hasText: "web-app-2" });
  await activeRow.hover();
  await activeRow.getByTitle("Close instance").click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(rail(page).getByText("web-app-2")).toHaveCount(0);
  expect(requests.some((request) => request.method === "DELETE" && request.path === "/api/instances/e2e-2")).toBe(true);
  // The first remaining instance takes over.
  await expect(header(page).getByText("api-gateway")).toBeVisible();
});

test("the update popover opens on screen and Later closes it", async ({ page }) => {
  await openShell(page, 1440, { updateAvailable: true });
  const popover = page.getByText(/Update available/);
  await expect(popover).toBeVisible();
  const box = await boxOf(page.locator("div.absolute.z-50", { has: popover }));
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(1440);
  await page.getByRole("button", { name: "Later" }).click();
  await expect(popover).toBeHidden();
});

test("the empty state offers New instance and opens the dialog", async ({ page }) => {
  const { unmocked } = await openShell(page, 1440, { scenario: "empty" });
  await expect(page.getByText("No standalone instances.")).toBeVisible();
  await Promise.all([
    page.waitForResponse((response) => response.url().includes("/api/locations/branches")),
    page.getByRole("button", { name: "＋ New instance" }).click(),
  ]);
  await expect(page.getByRole("dialog", { name: "New instance" })).toBeVisible();
  expect(unmocked).toEqual([]);
});
