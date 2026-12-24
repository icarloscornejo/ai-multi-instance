
import { expect, test, type Page } from "@playwright/test";
import {
  FIXED_ISO,
  INSTANCES,
  MOBILE_TERMINAL_TARGET,
  VIEWPORTS,
  mockApi,
  stubTerminalSocket,
  type SocketStub,
} from "./fixtures";

// Every home card has loaded its branch (all five) and its cost (the four with an agent).
async function waitForCardData(page: Page): Promise<void> {
  await expect(page.getByRole("button", { name: /(Claude Code|Codex|Cursor|Custom) · / })).toHaveCount(INSTANCES.length);
}

async function openMobileSettingsSheet(page: Page, stub: SocketStub): Promise<void> {
  await openMobileTerminalOnly(page, stub);
  await page.getByTitle("Session actions").click();
  await page.getByRole("button", { name: "Instance settings" }).click();
}

const TOUCH_TARGET_PX = 36;
const PHONE_VIEWPORTS = VIEWPORTS.filter((viewport) => viewport.width <= 400);

async function openPhoneApp(page: Page, viewport: { width: number; height: number }): Promise<{ stub: SocketStub }> {
  await page.setViewportSize(viewport);
  await page.clock.setFixedTime(FIXED_ISO);
  await mockApi(page, "app");
  const stub = await stubTerminalSocket(page);
  return { stub };
}

async function sizeOf(locator: ReturnType<Page["locator"]>): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error("element has no bounding box");
  }
  return box;
}

for (const viewport of PHONE_VIEWPORTS) {
  test.describe(`phone behavior ${viewport.width}x${viewport.height}`, () => {
    test("home cards are tall enough, show provider and repo, waiting first", async ({ page }) => {
      await openPhoneApp(page, viewport);
      await page.goto("/");
      await waitForCardData(page);
      const cards = page.locator("button", { hasText: "Working" }).or(page.locator("button", { hasText: "Your turn" }));
      const firstCard = page.locator("button", { hasText: "Your turn" });
      for (const card of await cards.all()) {
        expect((await sizeOf(card)).height).toBeGreaterThanOrEqual(74);
      }
      await expect(firstCard).toContainText("api-gateway");
      await expect(firstCard).toContainText("Claude Code · ");
    });

    test("terminal controls are touch sized and the keyboard does not cover the key bar", async ({ page }) => {
      const { stub } = await openPhoneApp(page, viewport);
      // The real keyboard shrinks window.visualViewport, not the layout viewport, so the test
      // stands in a visualViewport it can resize.
      await page.addInitScript(() => {
        const fakeViewport = Object.assign(new EventTarget(), { height: window.innerHeight });
        Object.defineProperty(window, "visualViewport", { configurable: true, get: () => fakeViewport });
        (window as unknown as { fakeViewport: typeof fakeViewport }).fakeViewport = fakeViewport;
      });
      await page.goto("/");
      await openMobileTerminalOnly(page, stub);

      // The header's Settings glyph is narrower than the target by design (V4: 32x40), and so are
      // the other glyph buttons. A− and A+ are 36 wide in their row under the terminal.
      for (const [title, minimumWidth] of [["Back", TOUCH_TARGET_PX], ["Inspector", TOUCH_TARGET_PX], ["Switch instance", 27], ["Session actions", 27]] as const) {
        const box = await sizeOf(page.getByTitle(title));
        expect(box.width, `${title} width`).toBeGreaterThanOrEqual(minimumWidth);
        expect(box.height, `${title} height`).toBeGreaterThanOrEqual(TOUCH_TARGET_PX);
      }
      const zoomOut = page.getByTitle("Decrease text size (Cmd -)").filter({ visible: true });
      const zoomIn = page.getByTitle("Increase text size (Cmd +)").filter({ visible: true });
      for (const control of [zoomOut, zoomIn]) {
        const box = await sizeOf(control);
        expect(box.width).toBeGreaterThanOrEqual(27);
        expect(box.height).toBeGreaterThanOrEqual(TOUCH_TARGET_PX);
      }
      await expect(page.getByTitle("Escape")).toBeVisible();

      const xtermBox = await sizeOf(page.locator(".xterm").filter({ visible: true }));
      expect((await sizeOf(zoomOut)).y, "A- must sit below the xterm rows").toBeGreaterThanOrEqual(xtermBox.y + xtermBox.height - 1);

      const keyboardHeight = 300;
      const visibleHeight = viewport.height - keyboardHeight;
      await page.evaluate((height) => {
        const fakeViewport = (window as unknown as { fakeViewport: EventTarget & { height: number } }).fakeViewport;
        fakeViewport.height = height;
        fakeViewport.dispatchEvent(new Event("resize"));
      }, visibleHeight);
      await expect(page.locator(".h-dvh-full")).toHaveCSS("height", `${visibleHeight}px`);
      const keyBox = await sizeOf(page.getByTitle("Escape"));
      expect(keyBox.y + keyBox.height, "key bar bottom").toBeLessThanOrEqual(visibleHeight);
      expect((await sizeOf(page.getByTitle("Back"))).y, "header stays on screen").toBeGreaterThanOrEqual(0);
    });

    test("settings sheet has the desktop inspector sections", async ({ page }) => {
      const { stub } = await openPhoneApp(page, viewport);
      await page.goto("/");
      await openMobileSettingsSheet(page, stub);
      const dialog = page.getByRole("dialog", { name: MOBILE_TERMINAL_TARGET });
      for (const section of ["Location", "Branch", "Model", "This session", "5-hour limit", "7-day limit"]) {
        await expect(dialog.getByText(section, { exact: true }), section).toBeVisible();
      }
      await dialog.getByText("Advanced", { exact: true }).click();
      await expect(dialog.getByText("Provider", { exact: true })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Restart", exact: true })).toBeVisible();
      await expect(dialog.getByLabel("Label")).toHaveValue(MOBILE_TERMINAL_TARGET);
    });
  });
}

async function openMobileTerminalOnly(page: Page, stub: SocketStub): Promise<void> {
  await expect(page.getByText("Your turn")).toBeVisible();
  await page.getByText(MOBILE_TERMINAL_TARGET, { exact: true }).click();
  await expect(page.getByTitle("Back")).toBeVisible();
  await expect.poll(() => stub.readyIds.has(INSTANCES[1].id)).toBe(true);
}
