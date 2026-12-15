// The request card when someone else answers, and that nothing approves by accident.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { FIXED_ISO, THEMES, VIEWPORTS, mockApi, stubTerminalSocket, type Theme } from "./fixtures";

const off = { support: "unavailable", reason: "why" };
const native = { support: "supported", delivery: "native" };
const capabilities = {
  ...Object.fromEntries(["send", "interrupt", "attachments", "slashCommands", "plans", "subagents"].map((name) => [name, off])),
  read: { support: "supported" },
  approvals: native,
  questions: native,
};

const snapshot = (instanceId: string): string =>
  JSON.stringify({
    schemaVersion: 1,
    type: "snapshot",
    identity: { conversationKey: `k-${instanceId}`, instanceId, provider: "claude", sessionId: "s", generation: "g", epoch: "p1" },
    capabilities,
    status: "waiting",
    events: [
      {
        conversationKey: `k-${instanceId}`,
        eventId: "e1",
        timestamp: FIXED_ISO,
        source: "transcript",
        kind: "message",
        role: "assistant",
        text: "I need to run the tests.",
        phase: "final",
      },
    ],
    before: null,
    after: { conversationKey: `k-${instanceId}`, epoch: "p1", seq: 1 },
  });

const PERMISSION = {
  requestId: "a".repeat(32),
  conversationKey: "k-e2e-1",
  // Well ahead of the fixed clock: an answered request, not an expired one.
  expiresAt: new Date(Date.parse(FIXED_ISO) + 60_000).toISOString(),
  toolName: "Bash",
  kind: "permission",
  detail: "npm test -- --run && npm run build",
  allowable: true,
  always: [{ index: 0, effect: "Always allow for this session: Bash(npm test:*)" }],
  cwd: "/Users/dev/code/api-gateway",
};

interface Session {
  posted: unknown[];
  answerElsewhere: () => void;
}

async function open(page: Page, width: number, height: number, theme: Theme): Promise<Session> {
  let waiting = true;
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
    (socket) => socket.send(snapshot(new URL(socket.url()).pathname.split("/").pop() ?? "")),
  );
  await page.route("**/api/instances/agent-states*", (route) =>
    route.fulfill({
      json: { "e2e-1": waiting ? { state: "waiting", wait: "pending", updatedAt: FIXED_ISO, needSince: FIXED_ISO } : { state: "working", updatedAt: FIXED_ISO } },
    }),
  );
  await page.route("**/api/instances/*/conversation/requests", (route) => route.fulfill({ json: waiting ? [PERMISSION] : [] }));
  const posted: unknown[] = [];
  await page.route("**/api/instances/*/conversation/answer", (route) => {
    posted.push(route.request().postDataJSON());
    return route.fulfill({ json: { schemaVersion: 1, type: "receipt", actionId: PERMISSION.requestId, state: "dispatched" } });
  });
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  // The waiting session is also in Needs attention: the list's own row is the one to open.
  if (width <= 767) await page.getByRole("button", { name: /^api-gateway/ }).click();
  return { posted, answerElsewhere: () => (waiting = false) };
}

const panel = (page: Page): Locator => page.getByRole("tabpanel", { name: "Conversation" });
const card = (page: Page): Locator => panel(page).getByRole("region", { name: /Permission request/ });

// The card must outlive the wait that brought it, so both are waited for.
async function closedAfterTheWait(page: Page): Promise<void> {
  await expect(panel(page)).not.toContainText("Waiting for your answer", { timeout: 20_000 });
  await expect(card(page)).toContainText("No longer open");
}

test("Enter approves nothing, and an answer from elsewhere leaves no button to press", async ({ page }) => {
  const session = await open(page, 1280, 800, "light");
  await expect(card(page).getByRole("button", { name: "Allow once" })).toBeEnabled();
  await page.keyboard.press("Enter");

  session.answerElsewhere();
  await closedAfterTheWait(page);
  await expect(card(page).getByRole("button")).toHaveText(["Open Terminal", "Dismiss"]);
  expect(session.posted).toEqual([]);
  await card(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(card(page)).toHaveCount(0);
});

test("a late answer closes the card, and dismissing it leaves no message behind", async ({ page }) => {
  await open(page, 1280, 800, "light");
  await page.route("**/api/instances/*/conversation/answer", (route) =>
    route.fulfill({
      json: {
        schemaVersion: 1,
        type: "receipt",
        actionId: PERMISSION.requestId,
        state: "failed",
        error: { code: "already-answered", message: "That request was already answered.", retryable: false },
      },
    }),
  );
  await card(page).getByRole("button", { name: "Allow once" }).click();
  await card(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(panel(page)).not.toContainText("Not answered");
});

for (const { width, height } of VIEWPORTS) {
  for (const theme of THEMES) {
    test(`the closed card, ${width}x${height} ${theme}`, async ({ page }) => {
      const session = await open(page, width, height, theme);
      await expect(card(page).getByRole("button", { name: "Allow once" })).toBeEnabled();
      session.answerElsewhere();
      await closedAfterTheWait(page);
      await expect(page).toHaveScreenshot(`closed-${width}x${height}-${theme}.png`);
    });
  }
}
