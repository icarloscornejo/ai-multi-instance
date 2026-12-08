// Shared controls: centered button labels and chevrons, one select drawing, AA reset confirm.
// MI59_SHOTS=<dir> also writes one capture per criterion.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { AgentStatesResponse, Instance } from "../src/types";
import { BLOCKED_REQUIRED_UPDATE_STATUS, FIXED_ISO, INSTANCES, THEMES, mockApi, stubTerminalSocket, type Theme } from "./fixtures";

const BASE: Instance = INSTANCES[0];
const LIST: Instance[] = [
  { ...BASE, id: "kestra", label: "kestra", tmuxSession: "kestra", orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7 } } },
  { ...BASE, id: "child-1", label: "child-1", tmuxSession: "child-1", parentId: "kestra" },
];
const STATES: AgentStatesResponse = { "child-1": { state: "waiting", updatedAt: FIXED_ISO, needSince: FIXED_ISO } };
const SHOTS: string | undefined = process.env.MI59_SHOTS;

async function open(page: Page, width: number, theme: Theme): Promise<void> {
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
      if (pathname === "/api/instances/agent-states") return json(STATES);
      if (pathname.endsWith("/terminal-tail")) return json({ lines: ["Do you want to proceed?"] });
      if (pathname.endsWith("/session-data")) return json({ snapshot: null, stale: false, updatedAt: null });
      return route.fallback();
    },
  );
  await stubTerminalSocket(page);
}

async function openBoard(page: Page, width: number): Promise<Locator> {
  await page.goto("/");
  // The orchestrator's card by name: once agent states land, the first "kestra" text is a label in the attention row.
  if (width <= 767) await page.getByRole("button", { name: /^kestra / }).click();
  await page.getByRole("button", { name: "Board", exact: true }).first().click();
  const board: Locator = page.getByRole("region", { name: "Board", exact: true });
  await expect(board.getByRole("button", { name: "Respond" })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return board;
}

// Distance between the button's middle and the middle of its text and of its icon.
function offCenter(button: Locator): Promise<number[]> {
  return button.evaluate((element) => {
    const middle = (rect: DOMRect): number => rect.top + rect.height / 2;
    const center: number = middle(element.getBoundingClientRect());
    const range: Range = document.createRange();
    range.selectNodeContents(element.firstChild as Node);
    const parts: DOMRect[] = [range.getBoundingClientRect()];
    const icon: Element | null = element.querySelector("svg");
    if (icon !== null) parts.push(icon.getBoundingClientRect());
    return parts.map((rect) => Math.abs(middle(rect) - center));
  });
}

const drawing = (field: Locator): Promise<Record<string, string>> =>
  field.evaluate((element) => {
    const style: CSSStyleDeclaration = getComputedStyle(element);
    return {
      height: `${element.getBoundingClientRect().height}`,
      appearance: style.appearance,
      radius: style.borderTopLeftRadius,
      paddingLeft: style.paddingLeft,
      fontSize: style.fontSize,
      border: style.borderTopColor,
      chevron: style.backgroundImage.startsWith('url("data:image/svg+xml') ? "svg" : "none",
    };
  });

for (const width of [1440, 390]) {
  for (const theme of THEMES) {
    test(`buttons and selects, ${width} ${theme}`, async ({ page }) => {
      await open(page, width, theme);
      const board: Locator = await openBoard(page, width);

      const respond: Locator = board.getByRole("button", { name: "Respond" });
      await expect(respond).toHaveCSS("border-top-left-radius", "9px");
      await expect(respond).toHaveCSS("display", "flex");
      const offsets: number[] = await offCenter(respond);
      expect(offsets).toHaveLength(2);
      for (const offset of offsets) expect(offset).toBeLessThanOrEqual(1);
      for (const offset of await offCenter(board.getByRole("button", { name: /All sessions/ }))) expect(offset).toBeLessThanOrEqual(1);

      const border: string = (await drawing(board.getByRole("searchbox", { name: "Search sessions" }))).border;
      for (const name of ["Repository", "Group sessions"]) {
        expect(await drawing(board.getByRole("combobox", { name }))).toEqual({
          height: width > 767 ? "36" : "42",
          appearance: "none",
          radius: "9px",
          paddingLeft: "11px",
          fontSize: "13px",
          border,
          chevron: "svg",
        });
      }
      if (SHOTS) {
        await board.getByRole("region", { name: "Needs your attention" }).screenshot({ path: `${SHOTS}/AC1-AC2-buttons-${width}-${theme}.png` });
        const search: Locator = board.getByRole("searchbox", { name: "Search sessions" });
        await search.scrollIntoViewIfNeeded();
        await search.locator("..").screenshot({ path: `${SHOTS}/AC3-selects-${width}-${theme}.png` });
        await page.screenshot({ path: `${SHOTS}/AC4-board-${width}-${theme}.png` });
      }
    });

    test(`reset confirm passes AA on hover, ${width} ${theme}`, async ({ page }) => {
      await open(page, width, theme);
      await page.route(
        (url) => url.pathname === "/api/update/check",
        (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(BLOCKED_REQUIRED_UPDATE_STATUS) }),
      );
      await page.goto("/");
      await page.getByRole("button", { name: "Open update screen" }).click();
      await page.getByRole("button", { name: "Reset and update" }).click();
      const dialog: Locator = page.getByRole("dialog", { name: "Reset to origin/main" });
      await dialog.getByRole("button", { name: "Discard and reset" }).hover();
      // The hover color transitions; scan once it settled.
      await page.waitForTimeout(400);
      const { violations } = await new AxeBuilder({ page }).withRules(["color-contrast"]).analyze();
      expect(violations.flatMap((violation) => violation.nodes.map((node) => node.html))).toEqual([]);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/AC5-reset-hover-${width}-${theme}.png` });
    });
  }
}
