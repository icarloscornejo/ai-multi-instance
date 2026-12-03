// Board opens in Board layout, and List stays while the view is open.
// MI61_SHOTS=<dir> also writes one capture per criterion.
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Instance } from "../src/types";
import { FIXED_ISO, INSTANCES, THEMES, mockApi, stubTerminalSocket, type Theme } from "./fixtures";

const BASE: Instance = INSTANCES[0];
const LIST: Instance[] = [
  { ...BASE, id: "kestra", label: "kestra", tmuxSession: "kestra", orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7 } } },
  { ...BASE, id: "child-1", label: "child-1", tmuxSession: "child-1", parentId: "kestra" },
];
const SHOTS: string | undefined = process.env.MI61_SHOTS;

async function openBoard(page: Page, width: number, theme: Theme): Promise<Locator> {
  await page.setViewportSize({ width, height: width > 767 ? 900 : 844 });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript((stored: string) => localStorage.setItem("ccdash.theme", stored), theme);
  await mockApi(page, "app");
  await page.route(
    (url) => url.pathname.startsWith("/api/instances") || url.pathname === "/api/history",
    async (route) => {
      const { pathname } = new URL(route.request().url());
      const json = (body: unknown): Promise<void> => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
      if (pathname === "/api/history") return json([]);
      if (pathname === "/api/instances") return json(LIST);
      if (pathname === "/api/instances/agent-states") return json({});
      if (pathname.endsWith("/session-data")) return json({ snapshot: null, stale: false, updatedAt: null });
      return route.fallback();
    },
  );
  await stubTerminalSocket(page);
  await page.goto("/");
  if (width <= 767) await page.getByText("kestra", { exact: true }).first().click();
  await page.getByRole("button", { name: "Board", exact: true }).first().click();
  const board: Locator = page.getByRole("region", { name: "Board", exact: true });
  await expect(board.locator("[data-board-card]")).toHaveCount(1);
  await page.evaluate(() => document.fonts.ready);
  return board;
}

for (const width of [1440, 390]) {
  for (const theme of THEMES) {
    test(`opens in Board layout, ${width} ${theme}`, async ({ page }) => {
      const board: Locator = await openBoard(page, width, theme);
      // The phone hides the switch, so it is read from the DOM rather than by role.
      const layout = (name: string): Locator => board.locator('[aria-label="Layout"] button', { hasText: name });
      const card: Locator = board.locator("[data-board-card]");

      await expect(layout("Board")).toHaveAttribute("aria-pressed", "true");
      await expect(layout("List")).toHaveAttribute("aria-pressed", "false");
      await expect(card).toHaveCSS("padding-left", "11px");
      if (width > 767) await expect(card).toHaveCSS("flex-direction", "column");
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/AC1-board-default-${width}-${theme}.png`, animations: "disabled" });

      // The phone has no switch to press.
      if (width <= 767) return;
      await layout("List").click();
      await expect(layout("List")).toHaveAttribute("aria-pressed", "true");
      await expect(card).toHaveCSS("display", "grid");
      await board.getByRole("searchbox", { name: "Search sessions" }).fill("child");
      await expect(card).toHaveCSS("display", "grid");
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/AC2-list-stays-${width}-${theme}.png`, animations: "disabled" });
    });
  }
}
