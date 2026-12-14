// The composer: Enter on a keyboard and on a touch screen, the draft that stays, and the sent message
// from the moment it is confirmed until the transcript has it.
import { expect, test, type Locator, type Page, type Route, type WebSocketRoute } from "@playwright/test";
import { FIXED_ISO, THEMES, VIEWPORTS, mockApi, stubTerminalSocket, type Theme } from "./fixtures";

const off = { support: "unavailable", reason: "why" };
const capabilities = {
  ...Object.fromEntries(["interrupt", "approvals", "questions", "attachments", "slashCommands", "plans", "subagents"].map((name) => [name, off])),
  read: { support: "supported" },
  send: { support: "supported", delivery: "guarded-terminal" },
};
const AFTER: string = new Date(Date.parse(FIXED_ISO) + 5000).toISOString();

const message = (eventId: string, role: "user" | "assistant", text: string, timestamp: string = FIXED_ISO): object => ({
  conversationKey: "k",
  eventId,
  timestamp,
  source: "transcript",
  kind: "message",
  role,
  text,
  phase: "final",
});

const TEXT = "Run the tests.\nThen lint.";

async function open(page: Page, width: number, height: number, theme: Theme = "light") {
  await page.setViewportSize({ width, height });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript((stored: string) => {
    localStorage.setItem("ccdash.theme", stored);
    localStorage.setItem("ccdash.defaultView", "conversation");
  }, theme);
  await mockApi(page, "app");
  await stubTerminalSocket(page);
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/conversation/"),
    (socket) => {
      sockets.push(socket);
      socket.send(
        JSON.stringify({
          schemaVersion: 1,
          type: "snapshot",
          identity: { conversationKey: "k", instanceId: "e2e-1", provider: "claude", sessionId: "s", generation: "g", epoch: "p1" },
          capabilities,
          status: "idle",
          events: [message("e1", "assistant", "The health check is in place.")],
          before: null,
          after: { conversationKey: "k", epoch: "p1", seq: 1 },
        }),
      );
    },
  );
  // Each send is held until the test answers it.
  const posted: Route[] = [];
  await page.route("**/api/instances/*/conversation/send", (route) => void posted.push(route));
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  if (width <= 767) await page.getByText("api-gateway", { exact: true }).first().click();
  return { sockets, posted };
}

const answer = (route: Route, state: string): Promise<void> =>
  route.fulfill({
    json: { schemaVersion: 1, type: "receipt", actionId: (route.request().postDataJSON() as { actionId: string }).actionId, state },
  });

const panel = (page: Page): Locator => page.getByRole("tabpanel", { name: "Conversation" });
const box = (page: Page): Locator => panel(page).getByRole("textbox", { name: "Message" });
const send = (page: Page): Locator => panel(page).getByRole("button", { name: "Send", exact: true });
const mine = (page: Page): Locator => panel(page).getByRole("article", { name: "You" });
const tab = (page: Page, name: string): Locator => page.getByRole("tablist", { name: "Session views" }).getByRole("tab", { name, exact: true });

async function confirm(page: Page, text: string): Promise<void> {
  await box(page).fill(text);
  await send(page).click();
  await panel(page).getByRole("button", { name: "Send now" }).click();
}

test("Enter asks to send, Shift+Enter adds a line, and the draft survives another view", async ({ page }) => {
  await open(page, 1280, 800);
  await box(page).fill("one");
  await box(page).press("Shift+Enter");
  await box(page).pressSequentially("two");
  await expect(box(page)).toHaveValue("one\ntwo");
  await box(page).press("Enter");
  await expect(panel(page).getByRole("button", { name: "Cancel" })).toBeFocused();
  await panel(page).getByRole("button", { name: "Cancel" }).click();
  await expect(box(page)).toHaveValue("one\ntwo");
  await tab(page, "Terminal").click();
  await tab(page, "Conversation").click();
  await expect(box(page)).toHaveValue("one\ntwo");
});

test("shows the message at once and replaces it with the transcript's", async ({ page }) => {
  const { sockets, posted } = await open(page, 1280, 800);
  await confirm(page, TEXT);
  await expect(mine(page)).toContainText("Sending…");
  await expect(box(page)).toHaveValue("");
  await expect(box(page)).toBeFocused();
  // One at a time: a second message waits for the answer to the first.
  await box(page).fill("next");
  await expect(send(page)).toBeDisabled();
  await answer(posted[0], "dispatched");
  await expect(mine(page)).toContainText("Sent, not yet in the transcript");
  await expect(send(page)).toBeEnabled();
  sockets[0].send(JSON.stringify({ schemaVersion: 1, type: "event", epoch: "p1", seq: 2, event: message("e2", "user", TEXT, AFTER) }));
  await expect(mine(page)).not.toContainText("transcript");
  await expect(mine(page)).toHaveCount(1);
  await expect(box(page)).toHaveValue("next");
});

test("keeps an unconfirmed message marked and never sends it again", async ({ page }) => {
  const { posted } = await open(page, 1280, 800);
  await confirm(page, TEXT);
  await answer(posted[0], "uncertain");
  await expect(mine(page)).toContainText("Not confirmed. MI will not send it again");
  await expect(panel(page)).toContainText("It may have been sent");
  await tab(page, "Terminal").click();
  await tab(page, "Conversation").click();
  await expect(mine(page)).toContainText("Not confirmed");
  expect(posted).toHaveLength(1);
});

test.describe("touch screen", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("Enter adds a line and only Send sends", async ({ page }) => {
    await open(page, 390, 844);
    await box(page).fill("one");
    await box(page).press("Enter");
    await box(page).pressSequentially("two");
    await expect(box(page)).toHaveValue("one\ntwo");
    await expect(panel(page).getByRole("button", { name: "Send now" })).toHaveCount(0);
  });

  for (const size of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
    test(`Send stays above the keyboard at ${size.width}x${size.height}`, async ({ page }) => {
      // The real keyboard shrinks window.visualViewport, not the layout viewport.
      await page.addInitScript(() => {
        const fakeViewport = Object.assign(new EventTarget(), { height: window.innerHeight });
        Object.defineProperty(window, "visualViewport", { configurable: true, get: () => fakeViewport });
      });
      await open(page, size.width, size.height);
      await box(page).fill(TEXT);
      const visible: number = size.height - 160;
      await page.evaluate((height) => {
        const viewport = window.visualViewport as unknown as EventTarget & { height: number };
        viewport.height = height;
        viewport.dispatchEvent(new Event("resize"));
      }, visible);
      await expect
        .poll(async () => {
          const bounds = await send(page).boundingBox();
          return bounds === null ? Infinity : bounds.y + bounds.height;
        })
        .toBeLessThanOrEqual(visible);
    });
  }
});

for (const { width, height } of VIEWPORTS) {
  for (const theme of THEMES) {
    test(`an unconfirmed message, ${width}x${height} ${theme}`, async ({ page }) => {
      const { posted } = await open(page, width, height, theme);
      await confirm(page, TEXT);
      await answer(posted[0], "uncertain");
      await expect(mine(page)).toContainText("Not confirmed");
      await expect(page).toHaveScreenshot(`unconfirmed-${width}x${height}-${theme}.png`);
    });
  }
}
