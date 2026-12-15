// Answering a permission request and a question from the Conversation view.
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

const base = { requestId: "a".repeat(32), conversationKey: "k-e2e-1", expiresAt: FIXED_ISO, cwd: "/Users/dev/code/api-gateway" };

const PERMISSION = {
  ...base,
  toolName: "Bash",
  kind: "permission",
  detail: "npm test -- --run && npm run build",
  allowable: true,
  always: [{ index: 0, effect: "Always allow for this session: Bash(npm test:*)" }],
};

const QUESTION = {
  ...base,
  toolName: "AskUserQuestion",
  kind: "question",
  detail: "",
  allowable: false,
  always: [],
  questions: [
    {
      question: "Which color do you prefer?",
      header: "Color",
      multiSelect: false,
      options: [{ label: "Red", description: "Warm" }, { label: "Blue" }],
    },
    { question: "Which toppings?", header: "Toppings", multiSelect: true, options: [{ label: "Ham" }, { label: "Basil" }] },
  ],
};

async function open(page: Page, width: number, height: number, theme: Theme, request: object): Promise<unknown[]> {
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
    route.fulfill({ json: { "e2e-1": { state: "waiting", wait: "pending", updatedAt: FIXED_ISO, needSince: FIXED_ISO } } }),
  );
  await page.route("**/api/instances/*/conversation/requests", (route) => route.fulfill({ json: [request] }));
  const posted: unknown[] = [];
  await page.route("**/api/instances/*/conversation/answer", (route) => {
    posted.push(route.request().postDataJSON());
    return route.fulfill({ json: { schemaVersion: 1, type: "receipt", actionId: base.requestId, state: "dispatched" } });
  });
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  // The waiting session is also in Needs attention: the list's own row is the one to open.
  if (width <= 767) await page.getByRole("button", { name: /^api-gateway/ }).click();
  return posted;
}

const panel = (page: Page): Locator => page.getByRole("tabpanel", { name: "Conversation" });
const card = (page: Page): Locator => panel(page).getByRole("region", { name: /Permission request|Claude is asking/ });
const sent = (choice: object) => ({ requestId: base.requestId, conversationKey: base.conversationKey, choice });

test("always allow shows its effect, needs a confirmation and answers once", async ({ page }) => {
  const posted = await open(page, 1280, 800, "light", PERMISSION);
  await card(page).getByRole("button", { name: "Always allow…" }).click();
  await expect(card(page)).toContainText("Always allow for this session: Bash(npm test:*)");
  await expect(card(page).getByRole("button", { name: "Cancel" })).toBeFocused();
  expect(posted).toEqual([]);
  await card(page).getByRole("button", { name: "Confirm" }).click();
  await expect(card(page).getByRole("button", { name: "Allow once" })).toBeDisabled();
  expect(posted).toEqual([sent({ type: "always", index: 0, confirmed: true })]);
});

test("a question sends its single, multiple and free text answers", async ({ page }) => {
  const posted = await open(page, 390, 844, "dark", QUESTION);
  const submit = card(page).getByRole("button", { name: "Send answers" });
  await card(page).getByRole("radio", { name: /Red/ }).check();
  await expect(submit).toBeDisabled();
  // Text replaces the single choice and adds to the multiple one.
  await card(page).getByRole("textbox", { name: "Other answer to: Which color do you prefer?" }).fill("Teal");
  await expect(card(page).getByRole("radio", { name: /Red/ })).not.toBeChecked();
  await card(page).getByRole("checkbox", { name: "Basil" }).check();
  await card(page).getByRole("textbox", { name: "Other answer to: Which toppings?" }).fill("Olives");
  await submit.click();
  await expect(submit).toBeDisabled();
  expect(posted).toEqual([
    sent({
      type: "answers",
      answers: [
        { selected: [], other: "Teal" },
        { selected: ["Basil"], other: "Olives" },
      ],
    }),
  ]);
});

for (const { width, height } of VIEWPORTS) {
  for (const theme of THEMES) {
    test(`the request card, ${width}x${height} ${theme}`, async ({ page }) => {
      await open(page, width, height, theme, PERMISSION);
      // Enabled: past the moment a fresh card ignores clicks.
      await expect(card(page).getByRole("button", { name: "Allow once" })).toBeEnabled();
      await expect(page).toHaveScreenshot(`request-${width}x${height}-${theme}.png`);
    });
  }
}

test("the question card on a phone and a desktop", async ({ page }) => {
  await open(page, 390, 844, "light", QUESTION);
  await expect(card(page).getByRole("radio", { name: "Blue" })).toBeEnabled();
  await expect(page).toHaveScreenshot("question-phone.png");
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(card(page).getByRole("button", { name: "Send answers" })).toBeVisible();
  await expect(page).toHaveScreenshot("question-desktop.png");
});
