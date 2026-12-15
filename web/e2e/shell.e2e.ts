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
const header = (page: Page): Locator => page.getByRole("banner");

async function boxOf(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error("element has no box");
  }
  return box;
}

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

test("the empty state offers New instance and opens the dialog", async ({ page }) => {
  const { unmocked } = await openShell(page, 1440, { scenario: "empty" });
  await expect(page.getByText("No standalone instances.")).toBeVisible();
  await Promise.all([
    page.waitForResponse((response) => response.url().includes("/api/locations/branches")),
    page.getByRole("button", { name: "＋ New instance" }).click(),
  ]);
  const dialog = page.getByRole("dialog", { name: "New instance" });
  await expect(dialog).toBeVisible();
  await dialog.getByPlaceholder("Session name").fill("fresh-session");
  await dialog.getByRole("button", { name: "Launch" }).click();
  await expect(dialog).toBeHidden();
  await expect(rail(page).getByText("fresh-session", { exact: true })).toBeVisible();
  await expect(page.getByText("No standalone instances.")).toHaveCount(0);
  // The opened session reads its own git and live status, which the empty scenario does not mock.
  expect(unmocked.filter((call) => !/^GET \/api\/instances\/created-1\/(git|live-status)$/.test(call))).toEqual([]);
});
