import { expect, test, type Locator } from "@playwright/test";
import type { HistoryRecord } from "../src/history";
import { FIXED_ISO, mockApi, stubTerminalSocket } from "./fixtures";

const BASE: HistoryRecord = {
  recordId: "r1",
  id: "checkout-1",
  parentId: null,
  parentCreatedAt: null,
  label: "Validate response schema",
  tag: { label: "MI-12" },
  repo: "/Users/dev/projects/mobile",
  branch: null,
  parentName: null,
  result: { status: "completed", text: "Changes integrated" },
  costUsd: 4.8,
  startedAt: "2026-03-02T09:00:00.000Z",
  endedAt: "2026-03-02T11:30:00.000Z",
};
// Short status, usage and title: what used to fit on the first line of a phone card.
const RECORDS: HistoryRecord[] = [
  BASE,
  { ...BASE, recordId: "r2", tag: null, label: "Resolve pagination edge cases", result: { status: "cancelled", text: "By user" } },
  { ...BASE, recordId: "r3", result: { status: "failed", text: "Verification failed" }, costUsd: null },
];

const box = async (target: Locator) => (await target.boundingBox())!;

test("phone: every card keeps title and status on top, usage below", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.setFixedTime(FIXED_ISO);
  await mockApi(page, "app");
  await page.route((url) => url.pathname.startsWith("/api/history"), (route) => route.fulfill({ json: RECORDS }));
  await stubTerminalSocket(page);
  await page.goto("/");
  await page.getByRole("button", { name: "History", exact: true }).click();
  const cards = page.getByRole("region", { name: "History" }).getByRole("listitem").getByRole("button");
  await expect(cards).toHaveCount(3);
  for (const card of await cards.all()) {
    const title = await box(card.locator("strong"));
    const status = await box(card.getByText(/^(Completed|Cancelled|Failed)$/));
    const usage = await box(card.getByText(/^(\$4\.80|-)/));
    const chevron = await box(card.locator("svg"));
    expect(status.x).toBeGreaterThan(title.x + title.width);
    expect(usage.x).toBeCloseTo(title.x, 0);
    expect(usage.y).toBeGreaterThan(title.y + title.height);
    expect(chevron.x).toBeGreaterThan(usage.x + usage.width);
    expect(chevron.y).toBeGreaterThan(title.y + title.height);
  }
});
