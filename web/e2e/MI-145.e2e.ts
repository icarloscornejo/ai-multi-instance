// The drawn size of each text size step, on desktop and on a phone.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { FIXED_ISO, INSTANCES, mockApi, stubTerminalSocket } from "./fixtures";

const KEY = "conv-1";
const TEXT = "A short line.";
const MESSAGE = { conversationKey: KEY, timestamp: FIXED_ISO, source: "transcript", eventId: "m1", kind: "message", role: "assistant", phase: "final", text: TEXT };

interface Options {
  width?: number;
  height?: number;
  view?: "terminal" | "conversation";
  stored?: Record<string, string>;
  sidePanel?: boolean;
}

async function open(page: Page, options: Options = {}): Promise<void> {
  const { width = 1512, height = 900, view = "terminal", stored = {}, sidePanel = false } = options;
  await page.setViewportSize({ width, height });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript(
    (seed) => {
      if (sessionStorage.getItem("seeded") !== null) return;
      sessionStorage.setItem("seeded", "1");
      for (const [key, value] of Object.entries(seed)) localStorage.setItem(key, value);
    },
    { "ccdash.theme": "light", "ccdash.defaultView": view, ...stored },
  );
  await mockApi(page, "app");
  if (sidePanel) await page.addInitScript(() => history.replaceState({ panel: "e2e-2" }, ""));
  // A session's own fontSize must not matter.
  await page.route(
    (url) => url.pathname === "/api/instances",
    (route) => route.fulfill({ json: INSTANCES.map((one) => ({ ...one, fontSize: 18, ...(sidePanel && one.id === "e2e-2" && { parentId: "e2e-1" }) })) }),
  );
  await stubTerminalSocket(page);
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/conversation/"),
    (route) => {
      const instanceId: string = new URL(route.url()).pathname.split("/")[3]!;
      const supported = { support: "supported" };
      route.send(
        JSON.stringify({
          schemaVersion: 1,
          type: "snapshot",
          identity: { conversationKey: KEY, instanceId, provider: "claude", sessionId: instanceId, generation: "g1", epoch: "e1" },
          capabilities: {
            read: supported,
            send: { support: "supported", delivery: "guarded-terminal" },
            interrupt: supported,
            approvals: supported,
            questions: supported,
            attachments: supported,
            slashCommands: supported,
            plans: supported,
            subagents: supported,
          },
          status: "idle",
          events: [MESSAGE],
          before: null,
          after: { conversationKey: KEY, epoch: "e1", seq: 0 },
        }),
      );
    },
  );
  // With /dom xterm draws in the DOM, where its font size can be read. The test server has no
  // fallback to index.html, so the page is served here.
  await page.route(
    (url) => url.pathname === "/dom",
    async (route) => route.fulfill({ response: await route.fetch({ url: new URL("/", route.request().url()).href }) }),
  );
  await page.goto("/dom");
  await show(page);
}

// A phone starts on its list of sessions.
async function show(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  if (page.viewportSize()!.width > 767) return;
  const row: Locator = page.getByRole("button", { name: /api-gateway/ }).first();
  const session: Locator = page.getByRole("button", { name: "Menu", exact: true });
  await expect(row.or(session).first()).toBeVisible();
  if (!(await session.isVisible())) await row.click();
}

async function reload(page: Page): Promise<void> {
  await page.reload();
  await show(page);
}

const fontSize = (element: Element): number => parseFloat(getComputedStyle(element).fontSize) * ((element as { currentCSSZoom?: number }).currentCSSZoom ?? 1);
const terminal = (page: Page, scope: Locator = page.getByRole("main")): Locator => scope.locator(".xterm-rows:visible").first();
const panel = (page: Page): Locator => page.getByRole("tabpanel", { name: "Conversation" });
const message = (page: Page): Locator => panel(page).getByText(TEXT);

const drawn = async (locator: Locator, px: number): Promise<void> => {
  await expect(locator).toBeVisible();
  await expect.poll(() => locator.evaluate(fontSize)).toBeCloseTo(px, 2);
};

test("desktop: the terminal is drawn at 14 and 16 px, whatever the session stored", async ({ page }) => {
  await open(page);
  await drawn(terminal(page), 14);
  const larger: Locator = page.getByRole("banner").getByRole("button", { name: "Increase terminal text size" });
  await larger.click();
  await larger.click();
  await drawn(terminal(page), 16);
  await reload(page);
  await drawn(terminal(page), 16);
});

test("desktop: conversation text is as before", async ({ page }) => {
  await open(page, { view: "conversation" });
  await drawn(message(page), 15);
  const larger: Locator = page.getByRole("banner").getByRole("button", { name: "Increase conversation text size" });
  await larger.click();
  await larger.click();
  await drawn(message(page), 18);
  await reload(page);
  await drawn(message(page), 18);
});

test("desktop: the side panel has the same steps and its own size", async ({ page }) => {
  await open(page, { sidePanel: true });
  const side: Locator = page.locator("[data-session-panel]");
  await drawn(terminal(page, side), 14);
  await side.getByRole("button", { name: "Decrease text size" }).click();
  await drawn(terminal(page, side), 13);
  expect(await page.evaluate(() => localStorage.getItem("ccdash.terminalTextSize"))).toBeNull();
});

test.describe("phone", () => {
  test.use({ isMobile: true, hasTouch: true });
  const phone = { width: 390, height: 844 };
  const menu = async (page: Page, button: string): Promise<void> => {
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    const larger: Locator = page.getByRole("button", { name: button });
    await larger.click();
    await larger.click();
    await page.keyboard.press("Escape");
  };

  test("the terminal is drawn at 10.8 and 13.2 px", async ({ page }) => {
    await open(page, phone);
    await drawn(terminal(page), 10.8);
    await menu(page, "Increase terminal text size");
    await drawn(terminal(page), 13.2);
    await reload(page);
    await drawn(terminal(page), 13.2);
  });

  test("conversation text is drawn at 13.5 and 16.5 px", async ({ page }) => {
    await open(page, { ...phone, view: "conversation" });
    await drawn(message(page), 13.5);
    await menu(page, "Increase conversation text size");
    await drawn(message(page), 16.5);
    await reload(page);
    await drawn(message(page), 16.5);
  });

  test("a phone saved at 90% shows 100% with the same text, also after a reload", async ({ page }) => {
    await open(page, { ...phone, view: "conversation", stored: { "ccdash.terminalSize": "90", "ccdash.conversationSize": "90" } });
    for (let load = 0; load < 2; load += 1) {
      await drawn(message(page), 13.5);
      await page.getByRole("button", { name: "Menu", exact: true }).click();
      await expect(page.getByRole("button", { name: "100%, reset conversation text size" })).toBeVisible();
      await expect(page.getByRole("button", { name: "100%, reset terminal text size" })).toBeVisible();
      await page.keyboard.press("Escape");
      await reload(page);
    }
    await page.getByRole("tab", { name: "Terminal", exact: true }).click();
    await drawn(terminal(page), 10.8);
  });

  for (const { size, width, height } of [
    { size: "70", width: 390, height: 844 },
    { size: "100", width: 390, height: 844 },
    { size: "120", width: 390, height: 844 },
    // On its side the phone gets the desktop layout.
    { size: "70", width: 844, height: 390 },
  ]) {
    test(`the message box never makes iPhone zoom, at ${size}% and ${width} px`, async ({ page }) => {
      await open(page, { width, height, view: "conversation", stored: { "ccdash.conversationTextSize": size } });
      const box: Locator = panel(page).getByRole("textbox", { name: "Message" });
      await expect(box).toBeVisible();
      expect(await box.evaluate(fontSize)).toBeGreaterThanOrEqual(15.99);
      const send = (await panel(page).getByRole("button", { name: "Send", exact: true }).boundingBox())!;
      expect(Math.min(send.width, send.height)).toBeGreaterThanOrEqual(43.99);
    });
  }
});
