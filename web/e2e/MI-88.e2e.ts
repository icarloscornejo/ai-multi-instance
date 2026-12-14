// The conversation flags as a person meets them: no tab while off, and back to Terminal when turned off.
import { expect, test, type Locator, type Page, type WebSocketRoute } from "@playwright/test";
import { FIXED_ISO, INSTANCES, mockApi, stubTerminalSocket, THEMES, VIEWPORTS } from "./fixtures";

const tabs = (page: Page): Locator => page.getByRole("tablist", { name: "Session views" }).getByRole("tab");
const OFF = { enabled: false, providers: {} };

async function open(page: Page, width: number, height: number, flags: () => object | undefined): Promise<WebSocketRoute[]> {
  await page.setViewportSize({ width, height });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript(() => localStorage.setItem("ccdash.defaultView", "conversation"));
  await mockApi(page, "app");
  await page.route("**/api/config", (route) =>
    route.fulfill({ json: { locations: ["/repo"], enabledProviders: ["claude", "codex"], configured: true, conversation: flags() } }),
  );
  await stubTerminalSocket(page);
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/conversation/"),
    (socket) => void sockets.push(socket),
  );
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  if (width <= 767) await page.getByText(INSTANCES[0].label, { exact: true }).first().click();
  return sockets;
}

for (const { width, height } of VIEWPORTS) {
  for (const theme of THEMES) {
    const name = `${width}x${height}`;
    test(`with the flag off there is no Conversation tab, ${name} ${theme}`, async ({ page }) => {
      await page.addInitScript((stored: string) => localStorage.setItem("ccdash.theme", stored), theme);
      const sockets = await open(page, width, height, () => OFF);
      await expect(tabs(page)).toHaveText(["Terminal", "Details"]);
      await expect(page.getByRole("tab", { name: "Terminal" })).toHaveAttribute("aria-selected", "true");
      await expect(page).toHaveScreenshot(`flag-off-${name}-${theme}.png`);
      expect(sockets).toHaveLength(0);
    });
  }
}

test("turning it off while it is open returns to Terminal and keeps the stored choice", async ({ page }) => {
  let flags: object | undefined;
  const sockets = await open(page, 1280, 800, () => flags);
  await expect.poll(() => sockets.length).toBe(1);
  flags = OFF;
  sockets[0].send(
    JSON.stringify({ schemaVersion: 1, type: "error", error: { code: "conversation-disabled", message: "Off", retryable: false } }),
  );
  await expect(tabs(page)).toHaveText(["Terminal", "Details"]);
  await expect(page.getByRole("tab", { name: "Terminal" })).toHaveAttribute("aria-selected", "true");
  expect(await page.evaluate(() => localStorage.getItem("ccdash.defaultView"))).toBe("conversation");
  expect(sockets).toHaveLength(1);
});
