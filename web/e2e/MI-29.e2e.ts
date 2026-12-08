import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page, type Route } from "@playwright/test";
import type { HistoryRecord } from "../src/history";
import { FIXED_ISO, THEMES, mockApi, stubTerminalSocket } from "./fixtures";

const BASE: HistoryRecord = {
  recordId: "r1",
  id: "checkout-1",
  parentId: "kestra-1",
  parentCreatedAt: "2026-03-01T00:00:00.000Z",
  label: "checkout-flow",
  tag: { label: "MI-12" },
  repo: "/Users/dev/projects/shop",
  branch: "feature/checkout",
  parentName: "kestra",
  result: { status: "completed", text: "Merged the checkout flow" },
  costUsd: 1.32,
  startedAt: "2026-03-02T09:00:00.000Z",
  endedAt: "2026-03-02T11:30:00.000Z",
};
const RECORDS: HistoryRecord[] = [
  BASE,
  {
    ...BASE,
    recordId: "r2",
    id: "scratch-1",
    parentId: null,
    parentCreatedAt: null,
    label: "scratch-notes",
    tag: null,
    repo: "/Users/dev/projects/api",
    branch: null,
    parentName: null,
    result: null,
    costUsd: null,
    startedAt: "2026-03-01T07:00:00.000Z",
    endedAt: "2026-03-01T08:00:00.000Z",
  },
];

interface HistoryMock {
  records: HistoryRecord[];
  // Every /api/history request, as "METHOD path?query".
  calls: string[];
  // Every non-GET request the app sends anywhere.
  mutations: string[];
  listStatus: number;
  deleteStatus: number;
  // While set, the list answer waits for it.
  gate: Promise<void> | null;
}

async function openApp(page: Page, width = 1440, setup: Partial<HistoryMock> = {}): Promise<HistoryMock> {
  const mock: HistoryMock = { records: [...RECORDS], calls: [], mutations: [], listStatus: 200, deleteStatus: 204, gate: null, ...setup };
  await page.setViewportSize({ width, height: width > 767 ? 900 : 844 });
  await page.clock.setFixedTime(FIXED_ISO);
  await mockApi(page, "app");
  page.on("request", (request) => {
    const { pathname, search } = new URL(request.url());
    if (pathname.startsWith("/api/") && request.method() !== "GET" && pathname !== "/api/update/check") {
      mock.mutations.push(`${request.method()} ${pathname}${search}`);
    }
  });
  await page.route(
    (url) => url.pathname.startsWith("/api/history"),
    async (route: Route) => {
      const request = route.request();
      const { pathname, search } = new URL(request.url());
      mock.calls.push(`${request.method()} ${pathname}${search}`);
      const fail = (status: number): Promise<void> => route.fulfill({ status, contentType: "application/json", body: '{"error":"History is unavailable."}' });
      if (request.method() === "DELETE") {
        if (mock.deleteStatus !== 204) return fail(mock.deleteStatus);
        mock.records = pathname === "/api/history" ? [] : mock.records.filter((entry) => !pathname.endsWith(`/${entry.recordId}`));
        return route.fulfill({ status: 204 });
      }
      if (mock.gate !== null) await mock.gate;
      if (mock.listStatus !== 200) return fail(mock.listStatus);
      // The server's Mac is a day behind the browser here: Today must follow the server.
      return route.fulfill({ contentType: "application/json", headers: { "X-Server-Today": "2026-03-01" }, body: JSON.stringify(mock.records) });
    },
  );
  await stubTerminalSocket(page);
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  return mock;
}

const view = (page: Page) => page.getByRole("region", { name: "History" });
const rows = (page: Page) => view(page).getByRole("listitem");
const entry = (page: Page) => page.getByRole("button", { name: "History", exact: true });
const heading = (page: Page) => view(page).getByRole("heading", { name: "History" });
const dialog = (page: Page) => page.getByRole("dialog");
// Delete lives inside the record of the first row.
async function askDelete(page: Page): Promise<void> {
  await rows(page).first().getByRole("button").click();
  await dialog(page).getByRole("button", { name: "Delete record" }).click();
}

test("lists closed sessions with every field", async ({ page }) => {
  await openApp(page);
  await entry(page).click();
  await expect(heading(page)).toBeFocused();
  await expect(rows(page)).toHaveCount(2);
  for (const text of ["MI-12", "checkout-flow · shop", "Completed", "Merged the checkout flow", "$1.32"]) {
    await expect(rows(page).first()).toContainText(text);
  }
  for (const text of ["scratch-notes", "api", "Closed", "-"]) {
    await expect(rows(page).nth(1)).toContainText(text);
  }
  await rows(page).first().getByRole("button").click();
  for (const text of ["Read-only record", "kestra", "shop","feature/checkout", "3/2/2026", "Terminal output is not retained."]) {
    await expect(dialog(page)).toContainText(text);
  }
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  // The rail plus the Workspace inspector: History never shows a live session's own.
  await expect(page.locator("aside")).toHaveCount(2);
  await expect(page.getByRole("complementary", { name: "Inspector" }).getByRole("heading", { name: "Workspace" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(view(page)).toHaveCount(0);
});

test("filters by repo and result in the browser and by date on the server", async ({ page }) => {
  const mock = await openApp(page);
  await entry(page).click();
  await view(page).getByLabel("Repository").selectOption("/Users/dev/projects/api");
  await expect(rows(page)).toHaveCount(1);
  await view(page).getByLabel("Result").selectOption("completed");
  await expect(rows(page)).toHaveCount(0);
  await expect(view(page)).toContainText("No sessions");
  await view(page).getByLabel("Result").selectOption("");
  await view(page).getByLabel("Date").selectOption("today");
  await expect.poll(() => mock.calls.at(-1)).toBe("GET /api/history?from=2026-03-01&to=2026-03-01");
  await view(page).getByLabel("Date").selectOption("earlier");
  await expect.poll(() => mock.calls.at(-1)).toBe("GET /api/history?to=2026-02-28");
});

test("has no accessibility violations", async ({ page }) => {
  await openApp(page);
  await entry(page).click();
  await expect(rows(page)).toHaveCount(2);
  const { violations } = await new AxeBuilder({ page }).include('section[aria-label="History"]').analyze();
  expect(violations).toEqual([]);
});

test("loading, then empty", async ({ page }) => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await openApp(page, 1440, { records: [], gate });
  await entry(page).click();
  await expect(view(page)).toContainText("Loading history");
  await expect(view(page).getByRole("button", { name: "Clear history" })).toBeDisabled();
  release();
  await expect(view(page)).toContainText("No sessions");
  await expect(view(page).getByRole("button", { name: "Clear history" })).toBeDisabled();
});

test("error state retries", async ({ page }) => {
  const mock = await openApp(page, 1440, { listStatus: 500 });
  await entry(page).click();
  await expect(view(page)).toContainText("History is unavailable.");
  mock.listStatus = 200;
  await view(page).getByRole("button", { name: "Retry" }).click();
  await expect(rows(page)).toHaveCount(2);
});

test("delete one and delete all, each confirmed, never touching a session", async ({ page }) => {
  const mock = await openApp(page);
  await entry(page).click();

  await askDelete(page);
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  expect(mock.mutations).toEqual([]);

  await askDelete(page);
  await dialog(page).getByRole("button", { name: "Delete" }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(heading(page)).toBeFocused();

  await view(page).getByRole("button", { name: "Clear history" }).click();
  await expect(dialog(page)).toContainText("including those hidden by the filters");
  await dialog(page).getByRole("button", { name: "Delete all" }).click();
  await expect(view(page)).toContainText("No sessions");
  await expect(heading(page)).toBeFocused();
  expect(mock.mutations).toEqual(["DELETE /api/history/r1?confirm=yes", "DELETE /api/history?confirm=all"]);
});

test("a failed delete stays in the dialog and Escape closes only the dialog", async ({ page }) => {
  await openApp(page, 1440, { deleteStatus: 500 });
  await entry(page).click();
  await askDelete(page);
  await dialog(page).getByRole("button", { name: "Delete" }).click();
  await expect(dialog(page)).toContainText("History is unavailable.");
  // Focus is back inside the dialog, so Tab stays trapped there.
  await expect(dialog(page).getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(view(page)).toHaveCount(1);
});

test("phone: opens from home and Back closes it", async ({ page }) => {
  await openApp(page, 390);
  // The layout rule, not exact pixels (screens.e2e captures this home): History comes after the
  // last session and is reachable without scrolling sideways.
  const lastCard = page.getByRole("button", { name: /^scratch/ });
  await expect(lastCard).toBeVisible();
  await entry(page).scrollIntoViewIfNeeded();
  await expect(entry(page)).toBeInViewport();
  const [cardBox, entryBox] = [await lastCard.boundingBox(), await entry(page).boundingBox()];
  expect(entryBox!.y).toBeGreaterThanOrEqual(cardBox!.y + cardBox!.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await entry(page).click();
  await expect(rows(page)).toHaveCount(2);
  await page.goBack();
  await expect(view(page)).toHaveCount(0);
  await entry(page).click();
  await view(page).getByRole("button", { name: "Workspace" }).click();
  await expect(view(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.history.state)).toBeNull();
});

for (const theme of THEMES) {
  for (const width of [1440, 390]) {
    test(`history view, ${theme}, ${width}`, async ({ page }) => {
      await page.addInitScript((stored: string) => localStorage.setItem("ccdash.theme", stored), theme);
      await openApp(page, width);
      await entry(page).click();
      await expect(rows(page)).toHaveCount(2);
      await expect(page).toHaveScreenshot(`history-${theme}-${width}.png`);
    });
  }
}
