import { expect, test, type Locator, type Page } from "@playwright/test";
import { mockApi } from "./fixtures";

interface LateFont {
  // Input frames the terminal sent.
  keys: string[];
  arrive: () => void;
}

// Opens the app with the terminal font held back until the test says so.
async function openWithLateFont(page: Page): Promise<LateFont> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockApi(page, "app");
  const keys: string[] = [];
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/"),
    (socket) => {
      socket.onMessage((message) => {
        const frame = JSON.parse(String(message)) as { type: string; data?: string };
        if (frame.type === "input") keys.push(frame.data ?? "");
        if (frame.type === "ping") socket.send(Buffer.alloc(0));
      });
    },
  );
  let arrive: () => void = () => {};
  const held: Promise<void> = new Promise((resolve) => (arrive = resolve));
  await page.route(
    (url) => url.pathname.includes("jetbrains-mono") && url.pathname.endsWith(".woff2"),
    async (route) => {
      await held;
      await route.continue();
    },
  );
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByTitle("api-gateway (double-click to rename)")).toBeVisible();
  // Long enough for the open's own focus, two frames after it, to have come and gone.
  await frames(page);
  await expect(page.locator(".xterm")).toHaveCount(0);
  return { keys, arrive };
}

const frames = (page: Page): Promise<void> =>
  page.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())))),
  );
const textarea = (page: Page): Locator => page.locator(".xterm:visible .xterm-helper-textarea");

async function arriveAndSettle(page: Page, font: LateFont): Promise<void> {
  font.arrive();
  await expect(textarea(page)).toHaveCount(1);
  await frames(page);
}

test("a late font still focuses the terminal and the keys reach it", async ({ page }) => {
  const font = await openWithLateFont(page);
  await arriveAndSettle(page, font);
  await expect(textarea(page)).toBeFocused();
  // Typed again until the socket is up: keys only travel once it is.
  await expect(async () => {
    await page.keyboard.press("x");
    expect(font.keys).toContain("x");
  }).toPass();
});

test("picking another session before the font arrives focuses that terminal", async ({ page }) => {
  const font = await openWithLateFont(page);
  await page.getByTitle("web-app (double-click to rename)").click();
  await frames(page);
  await arriveAndSettle(page, font);
  await expect(textarea(page)).toBeFocused();
});

test("a late font does not take the focus from the rename field", async ({ page }) => {
  const font = await openWithLateFont(page);
  await page.getByTitle("api-gateway (double-click to rename)").dblclick();
  const rename: Locator = page.locator("aside").first().locator("input");
  await expect(rename).toBeFocused();
  await arriveAndSettle(page, font);
  await expect(rename).toBeFocused();
});

test("a late font does not take the focus from a dialog", async ({ page }) => {
  const font = await openWithLateFont(page);
  await page.getByTitle("New instance").click();
  const dialog: Locator = page.getByRole("dialog");
  await expect(dialog.locator(":focus")).toHaveCount(1);
  await arriveAndSettle(page, font);
  await expect(dialog.locator(":focus")).toHaveCount(1);
});
