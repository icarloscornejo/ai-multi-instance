// Stopping the running turn from the Conversation view: one press, then confirmed or uncertain.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { FIXED_ISO, THEMES, VIEWPORTS, mockApi, stubTerminalSocket, type Theme } from "./fixtures";

const off = { support: "unavailable", reason: "why" };
const guarded = { support: "supported", delivery: "guarded-terminal" };
const capabilities = {
  ...Object.fromEntries(["approvals", "questions", "attachments", "slashCommands", "plans", "subagents"].map((name) => [name, off])),
  read: { support: "supported" },
  send: guarded,
  interrupt: guarded,
};

const snapshot = (instanceId: string): string =>
  JSON.stringify({
    schemaVersion: 1,
    type: "snapshot",
    identity: { conversationKey: `k-${instanceId}`, instanceId, provider: "claude", sessionId: "s", generation: "g", epoch: "p1" },
    capabilities,
    status: "running",
    events: [
      {
        conversationKey: `k-${instanceId}`,
        eventId: "e1",
        timestamp: FIXED_ISO,
        source: "transcript",
        kind: "message",
        role: "user",
        text: "Run the tests.",
        phase: "final",
      },
    ],
    before: null,
    after: { conversationKey: `k-${instanceId}`, epoch: "p1", seq: 1 },
  });

interface Posted {
  actionId: string;
  conversationKey: string;
  turnStartedAt: string;
}

// The receipt is held until `answer` is called, so the requested state can be seen.
async function open(page: Page, width: number, height: number, theme: Theme) {
  await page.setViewportSize({ width, height });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript((stored: string) => {
    localStorage.setItem("ccdash.theme", stored);
    localStorage.setItem("ccdash.defaultView", "conversation");
  }, theme);
  await mockApi(page, "app");
  await stubTerminalSocket(page);
  await page.route("**/api/instances/agent-states", (route) =>
    route.fulfill({ json: { "e2e-1": { state: "working", updatedAt: FIXED_ISO, turnStartedAt: FIXED_ISO } } }),
  );
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/conversation/"),
    (socket) => socket.send(snapshot(new URL(socket.url()).pathname.split("/").pop() ?? "")),
  );
  const posted: Posted[] = [];
  let release: (state: string) => void = () => {};
  const held = new Promise<string>((resolve) => (release = resolve));
  await page.route("**/api/instances/*/conversation/stop", async (route) => {
    const body = route.request().postDataJSON() as Posted;
    posted.push(body);
    const state = await held;
    const error = { code: "stop-unconfirmed", message: "Check the terminal: it may still be running.", retryable: false };
    await route.fulfill({
      json: { schemaVersion: 1, type: "receipt", actionId: body.actionId, state, ...(state !== "confirmed" && { error }) },
    });
  });
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  if (width <= 767) await page.getByText("api-gateway").first().click();
  return { posted, answer: release };
}

const panel = (page: Page): Locator => page.getByRole("tabpanel", { name: "Conversation" });
const stop = (page: Page): Locator => panel(page).getByRole("button", { name: "Stop" });

test("asks once for the turn it shows, and says requested until it is confirmed", async ({ page }) => {
  const { posted, answer } = await open(page, 1280, 800, "light");
  await stop(page).dblclick();
  await expect(panel(page)).toContainText("Stop requested");
  await expect(stop(page)).toBeDisabled();
  answer("confirmed");
  await expect(panel(page)).toContainText("Stop confirmed");
  await expect(stop(page)).toBeDisabled();
  expect(posted).toEqual([
    { actionId: expect.stringMatching(/^[A-Za-z0-9-]{8,64}$/), conversationKey: "k-e2e-1", turnStartedAt: FIXED_ISO },
  ]);
});

test("says an unconfirmed stop is uncertain and offers the terminal", async ({ page }) => {
  const { answer } = await open(page, 390, 844, "dark");
  await stop(page).click();
  answer("uncertain");
  await expect(panel(page)).toContainText("MI could not confirm the stop");
  await expect(panel(page)).not.toContainText("Stop confirmed");
  await panel(page).getByRole("button", { name: "Open Terminal" }).first().click();
  await expect(panel(page)).toHaveCount(0);
});

for (const { width, height } of VIEWPORTS) {
  for (const theme of THEMES) {
    test(`the Stop button, ${width}x${height} ${theme}`, async ({ page }) => {
      await open(page, width, height, theme);
      await expect(stop(page)).toBeEnabled();
      await expect(page).toHaveScreenshot(`stop-${width}x${height}-${theme}.png`);
    });
  }
}
