// Sending from the Conversation view: the one flow from the box to the server, and its confirm step.
import { expect, test, type Locator, type Page, type WebSocketRoute } from "@playwright/test";
import { FIXED_ISO, THEMES, VIEWPORTS, mockApi, stubTerminalSocket, type Theme } from "./fixtures";

const off = { support: "unavailable", reason: "why" };
const capabilities = {
  ...Object.fromEntries(["interrupt", "approvals", "questions", "attachments", "slashCommands", "plans", "subagents"].map((name) => [name, off])),
  read: { support: "supported" },
  send: { support: "supported", delivery: "guarded-terminal" },
};

const snapshot = (instanceId: string, conversationKey: string = `k-${instanceId}`, epoch: string = "p1"): string =>
  JSON.stringify({
    schemaVersion: 1,
    type: "snapshot",
    identity: { conversationKey, instanceId, provider: "claude", sessionId: "s", generation: "g", epoch },
    capabilities,
    status: "idle",
    events: [
      {
        conversationKey,
        eventId: "e1",
        timestamp: FIXED_ISO,
        source: "transcript",
        kind: "message",
        role: "assistant",
        text: "The health check is in place.",
        phase: "final",
      },
    ],
    before: null,
    after: { conversationKey, epoch, seq: 1 },
  });

interface Posted {
  actionId: string;
  conversationKey: string;
  text: string;
}

async function open(
  page: Page,
  width: number,
  height: number,
  theme: Theme,
  state = "dispatched",
  opened: (socket: WebSocketRoute) => void = () => {},
): Promise<Posted[]> {
  await page.setViewportSize({ width, height });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript((stored: string) => {
    localStorage.setItem("ccdash.theme", stored);
    localStorage.setItem("ccdash.defaultView", "conversation");
  }, theme);
  await mockApi(page, "app");
  await stubTerminalSocket(page);
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/conversation/"),
    (socket) => {
      opened(socket);
      socket.send(snapshot(new URL(socket.url()).pathname.split("/").pop() ?? ""));
    },
  );
  const posted: Posted[] = [];
  await page.route("**/api/instances/*/conversation/send", (route) => {
    const body = route.request().postDataJSON() as Posted;
    posted.push(body);
    const error = { code: "busy", message: "The agent is busy.", retryable: true };
    return route.fulfill({
      json: { schemaVersion: 1, type: "receipt", actionId: body.actionId, state, ...(state === "failed" && { error }) },
    });
  });
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  if (width <= 767) await page.getByText("api-gateway").first().click();
  return posted;
}

const panel = (page: Page): Locator => page.getByRole("tabpanel", { name: "Conversation" });
const box = (page: Page): Locator => panel(page).getByRole("textbox", { name: "Message" });
const TEXT = 'Run the tests.\nThen say "done" 🎉';

test("sends only after the confirm step, and empties the box", async ({ page }) => {
  const posted = await open(page, 1280, 800, "light");
  await box(page).fill(TEXT);
  await panel(page).getByRole("button", { name: "Send", exact: true }).click();
  await expect(panel(page)).toContainText("MI cannot see a draft or a menu in the terminal.");
  // A second Enter on a keyboard must not be the confirmation.
  await expect(panel(page).getByRole("button", { name: "Cancel" })).toBeFocused();
  expect(posted).toEqual([]);
  await panel(page).getByRole("button", { name: "Send now" }).click();
  await expect(box(page)).toHaveValue("");
  expect(posted).toEqual([{ actionId: expect.stringMatching(/^[A-Za-z0-9-]{8,64}$/), conversationKey: "k-e2e-1", text: TEXT }]);
});

test("keeps the draft of a refused message and offers the terminal", async ({ page }) => {
  await open(page, 390, 844, "dark", "failed");
  await box(page).fill(TEXT);
  await panel(page).getByRole("button", { name: "Send", exact: true }).click();
  await panel(page).getByRole("button", { name: "Send now" }).click();
  await expect(panel(page)).toContainText("The agent is busy.");
  await expect(box(page)).toHaveValue(TEXT);
  await panel(page).getByRole("button", { name: "Open Terminal" }).click();
  await expect(panel(page)).toHaveCount(0);
});

test("keeps the warning when the conversation changes under the send", async ({ page }) => {
  let socket: WebSocketRoute | undefined;
  await open(page, 1280, 800, "light", "uncertain", (opened) => (socket = opened));
  await page.route("**/api/instances/*/conversation/send", async (route) => {
    socket!.send(snapshot("e2e-1", "k-after-clear", "p2"));
    await expect(box(page)).toHaveValue("");
    await route.fulfill({
      json: { schemaVersion: 1, type: "receipt", actionId: (route.request().postDataJSON() as Posted).actionId, state: "uncertain" },
    });
  });
  await box(page).fill(TEXT);
  await panel(page).getByRole("button", { name: "Send", exact: true }).click();
  await panel(page).getByRole("button", { name: "Send now" }).click();
  await expect(panel(page)).toContainText("It may have been sent");
});

for (const { width, height } of VIEWPORTS) {
  for (const theme of THEMES) {
    test(`the confirm step, ${width}x${height} ${theme}`, async ({ page }) => {
      await open(page, width, height, theme);
      await box(page).fill(TEXT);
      await panel(page).getByRole("button", { name: "Send", exact: true }).click();
      await expect(panel(page).getByRole("button", { name: "Send now" })).toBeVisible();
      await expect(page).toHaveScreenshot(`send-confirm-${width}x${height}-${theme}.png`);
    });
  }
}
