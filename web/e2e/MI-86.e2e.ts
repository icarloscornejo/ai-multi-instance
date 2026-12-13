import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page, type WebSocketRoute } from "@playwright/test";
import { FIXED_ISO, INSTANCES, THEMES, mockApi, stubTerminalSocket, type Theme } from "./fixtures";

// Phones and touch tablets: coarse pointer, no hover.
test.use({ hasTouch: true, isMobile: true });

const capabilities = Object.fromEntries(
  ["read", "send", "interrupt", "approvals", "questions", "attachments", "slashCommands", "plans", "subagents"].map((name) => [name, { support: "supported" }]),
);

const event = (eventId: string, fields: object): object => ({ conversationKey: "k", eventId, timestamp: FIXED_ISO, source: "transcript", ...fields });
const say = (eventId: string, role: "user" | "assistant", text: string): object => event(eventId, { kind: "message", role, text, phase: "final" });

const LONG: string = "a_very_long_identifier_that_cannot_wrap_".repeat(8);
const CODE: string = `\`\`\`ts\nconst ${LONG} = 1;\n\`\`\``;
// Enough columns that it cannot fit by wrapping, at any of the widths.
const TABLE: string = `| ${"Column name |".repeat(20)}\n|${" --- |".repeat(20)}\n| ${"some value here |".repeat(20)}`;
const DIFF: string = `@@ -1,2 +1,2 @@\n-const old = 1;\n+const ${LONG} = 2;`;

const THREAD: object[] = [
  say("u1", "user", `Run this:\n${CODE}`),
  say("a1", "assistant", `${TABLE}\n\nAnd the code:\n\n${CODE}`),
  ...Array.from({ length: 30 }, (_, index) => say(`f${index}`, index % 2 ? "assistant" : "user", `Filler message number ${index}.`)),
  event("e1", { kind: "tool_call", callId: "c1", tool: "edit", name: "Edit", summary: "server/src/routes.ts" }),
  event("e2", { kind: "tool_result", callId: "c1", status: "success", changes: [{ path: "server/src/routes.ts", change: "modify", diff: DIFF }] }),
  say("last", "assistant", "All tests pass."),
];

async function open(page: Page, width: number, height: number, theme: Theme = "light", needs = 0): Promise<WebSocketRoute[]> {
  await page.setViewportSize({ width, height });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript((stored: string) => localStorage.setItem("ccdash.theme", stored), theme);
  await mockApi(page, "app");
  if (needs > 0) {
    // More sessions than the fixture has, so the count can reach two digits.
    const extra = Array.from({ length: needs - INSTANCES.length }, (_, index) => ({ ...INSTANCES[0], id: `extra-${index}`, label: `extra-${index}` }));
    await page.route(
      (url) => url.pathname === "/api/instances",
      (route) => route.fulfill({ json: [...INSTANCES, ...extra] }),
    );
    const waiting = [...INSTANCES, ...extra].map((instance) => [instance.id, { state: "waiting", updatedAt: FIXED_ISO, needSince: FIXED_ISO }]);
    await page.route("**/api/instances/agent-states", (route) => route.fulfill({ json: Object.fromEntries(waiting) }));
  }
  await stubTerminalSocket(page);
  const sockets: WebSocketRoute[] = [];
  // Registered after the terminal stub, so it wins for its own paths. Every connection gets the
  // whole thread again, as a reconnect does.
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
          events: THREAD,
          before: null,
          after: { conversationKey: "k", epoch: "p1", seq: THREAD.length },
        }),
      );
    },
  );
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  if (width <= 767) {
    // With sessions waiting, the home lists them first, and there only Respond opens one.
    if (needs > 0) await page.getByRole("listitem").filter({ hasText: "api-gateway" }).getByRole("button", { name: "Respond" }).click();
    else await page.getByText("api-gateway", { exact: true }).first().click();
  }
  return sockets;
}

const tab = (page: Page, name: string): Locator => page.getByRole("tablist", { name: "Session views" }).getByRole("tab", { name, exact: true });
const conversation = (page: Page): Locator => page.getByRole("tabpanel", { name: "Conversation" });
const thread = (page: Page): Locator => page.getByRole("log", { name: "Messages" });
const keyBar = (page: Page): Locator => page.getByTitle("Escape", { exact: true });
const editRow = (page: Page): Locator => thread(page).locator("details summary");

async function openConversation(page: Page, width = 390, height = 844, theme: Theme = "light", needs = 0): Promise<WebSocketRoute[]> {
  const sockets = await open(page, width, height, theme, needs);
  await tab(page, "Conversation").click();
  await expect(conversation(page)).toContainText("All tests pass.");
  return sockets;
}

const overflow = (locator: Locator): Promise<number> => locator.evaluate((node) => node.scrollWidth - node.clientWidth);

test("the test browser reports a coarse pointer", async ({ page }) => {
  await page.goto("/");
  expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
});

test("a phone has the Conversation tab, and it shows the thread", async ({ page }) => {
  await open(page, 390, 844);
  await expect(page.getByRole("tablist", { name: "Session views" }).getByRole("tab")).toHaveText(["Terminal", "Conversation", "Details"]);
  await tab(page, "Conversation").click();
  await expect(conversation(page)).toContainText("All tests pass.");
});

for (const [width, height] of [[320, 568], [430, 932], [667, 375], [844, 390]] as const) {
  test(`at ${width}x${height} only code, diffs and tables scroll sideways`, async ({ page }) => {
    await openConversation(page, width, height);
    await editRow(page).click();
    expect(await overflow(page.locator("html"))).toBeLessThanOrEqual(0);
    expect(await overflow(thread(page))).toBeLessThanOrEqual(0);
    const boxes: Locator[] = [
      thread(page).getByRole("group", { name: "Code" }).first(),
      thread(page).getByRole("group", { name: "Code" }).last(),
      thread(page).getByRole("group", { name: "Diff of server/src/routes.ts" }),
      thread(page).locator("table").locator(".."),
    ];
    for (const box of boxes) {
      await expect.poll(() => overflow(box)).toBeGreaterThan(0);
      const bounds = await box.boundingBox();
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    }
  });
}

test("a phone opens a session on the view chosen as the default", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("ccdash.defaultView", "conversation"));
  await open(page, 390, 844);
  await expect(tab(page, "Conversation")).toHaveAttribute("aria-selected", "true");
  await expect(conversation(page)).toContainText("All tests pass.");
  await expect(keyBar(page)).toHaveCount(0);
});

test("the key bar only shows on the Terminal tab", async ({ page }) => {
  await open(page, 390, 844);
  await expect(keyBar(page)).toBeVisible();
  for (const name of ["Conversation", "Details"]) {
    await tab(page, name).click();
    await expect(keyBar(page)).toHaveCount(0);
  }
  await tab(page, "Terminal").click();
  await expect(keyBar(page)).toBeVisible();
});

test("back to MobileHome and reopening keeps the tab and the reading position", async ({ page }) => {
  await openConversation(page);
  await thread(page).evaluate((node) => (node.scrollTop = 400));
  await expect(page.getByRole("button", { name: "Latest" })).toBeVisible();
  const left: number = await thread(page).evaluate((node) => node.scrollTop);
  await page.getByRole("button", { name: "Back" }).click();
  await expect(conversation(page)).toHaveCount(0);
  await page.getByText("api-gateway").first().click();
  await expect(tab(page, "Conversation")).toHaveAttribute("aria-selected", "true");
  await expect(conversation(page)).toContainText("All tests pass.");
  await expect.poll(() => thread(page).evaluate((node) => node.scrollTop)).toBe(left);
});

test("the conversation stays clear of the safe area insets", async ({ page }) => {
  await openConversation(page);
  // Chromium cannot emulate insets: the variables env() feeds are set instead.
  await page.addStyleTag({ content: ":root{--safe-bottom:34px;--safe-left:20px;--safe-right:20px}" });
  await expect(conversation(page)).toHaveCSS("padding-bottom", "34px");
  await expect(page.locator("#root > div")).toHaveCSS("padding-left", "20px");
  await expect(page.locator("#root > div")).toHaveCSS("padding-right", "20px");
});

async function expectTappable(locator: Locator, minHeight: number): Promise<void> {
  const count: number = await locator.count();
  expect(count).toBeGreaterThan(0);
  for (let index = 0; index < count; index++) {
    const bounds = await locator.nth(index).boundingBox();
    expect(bounds, "every control is drawn").not.toBeNull();
    if (bounds === null) continue;
    expect.soft(Math.round(bounds.height), `height of ${await locator.nth(index).innerText()}`).toBeGreaterThanOrEqual(minHeight);
    expect.soft(Math.round(bounds.width), `width of ${await locator.nth(index).innerText()}`).toBeGreaterThanOrEqual(40);
  }
}

for (const [width, height] of [[320, 568], [390, 844], [844, 390]] as const) {
  test(`controls are big enough to tap at ${width}x${height}`, async ({ page }) => {
    await openConversation(page, width, height, "light", 12);
    await editRow(page).click();
    await thread(page).evaluate((node) => (node.scrollTop = 0));
    await expectTappable(conversation(page).locator("button, summary"), 44);
    await expectTappable(page.getByRole("tablist", { name: "Session views" }).getByRole("tab"), 40);
    // Wider than 767 px is the desktop shell, without the phone header.
    if (width > 767) return;
    const header: Locator = page.getByRole("banner");
    await expectTappable(header.getByRole("button"), 44);
    // One row of buttons.
    expect((await header.boundingBox())!.height).toBeLessThan(80);
  });
}

test("a desktop and a phone show the same messages, also new ones", async ({ browser, page }) => {
  const context = await browser.newContext({ hasTouch: false, isMobile: false });
  const desktop: Page = await context.newPage();
  const sockets = [...(await openConversation(page)), ...(await openConversation(desktop, 1440, 900))];
  const messages = (shown: Page): Promise<string[]> => thread(shown).locator("article").allTextContents();
  expect(await messages(page)).toEqual(await messages(desktop));
  const added: object = say("new", "assistant", "One more thing.");
  for (const socket of sockets) {
    socket.send(JSON.stringify({ schemaVersion: 1, type: "event", epoch: "p1", seq: THREAD.length + 1, event: added }));
  }
  for (const shown of [page, desktop]) await expect(thread(shown)).toContainText("One more thing.");
  expect(await messages(page)).toEqual(await messages(desktop));
  await context.close();
});

test("the header, the tabs and the end of the thread stay in view when the viewport changes", async ({ page }) => {
  await openConversation(page);
  for (const [width, height] of [[390, 600], [667, 375]] as const) {
    await page.setViewportSize({ width, height });
    await expect(page.getByRole("banner")).toBeInViewport({ ratio: 1 });
    await expect(tab(page, "Conversation")).toBeInViewport({ ratio: 1 });
    await expect(thread(page).getByText("All tests pass.")).toBeInViewport({ ratio: 1 });
  }
});

for (const [width, height] of [[320, 568], [390, 844], [844, 390]] as const) {
  for (const theme of THEMES) {
    test(`phone conversation ${width}x${height} ${theme}`, async ({ page }) => {
      await openConversation(page, width, height, theme);
      await editRow(page).click();
      await expect(page.getByRole("button", { name: "Latest" })).toHaveCount(0);
      const axe = await new AxeBuilder({ page }).include('[role="tabpanel"]').include('[role="tablist"]').analyze();
      expect(axe.violations).toEqual([]);
      await expect(page).toHaveScreenshot(`phone-${width}-${theme}.png`);
    });
  }
}
