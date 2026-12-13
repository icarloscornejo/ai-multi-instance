import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page, type WebSocketRoute } from "@playwright/test";
import { FIXED_ISO, THEMES, mockApi, stubTerminalSocket, type Theme } from "./fixtures";

const capabilities = Object.fromEntries(
  ["read", "send", "interrupt", "approvals", "questions", "attachments", "slashCommands", "plans", "subagents"].map((name) => [name, { support: "supported" }]),
);

const event = (eventId: string, fields: object): object => ({ conversationKey: "k", eventId, timestamp: FIXED_ISO, source: "transcript", ...fields });
const say = (eventId: string, role: "user" | "assistant", text: string, extra: object = {}): object =>
  event(eventId, { kind: "message", role, text, phase: "final", ...extra });
const call = (eventId: string, callId: string, name: string, summary: string): object => event(eventId, { kind: "tool_call", callId, name, summary });
const result = (eventId: string, callId: string, status: string, output: string): object => event(eventId, { kind: "tool_result", callId, status, output });

const ANSWER = `## Plan
I will add the **route** and its \`test\`. See [the docs](https://example.com/docs).

1. Add the handler
2. Run the suite

| File | Change |
|------|--------|
| routes.ts | new \`/health\` route |

\`\`\`ts
app.get("/health", (_request, response) => {
  response.json({ ok: true });
});
\`\`\``;

const THREAD: object[] = [
  say("e1", "user", "Add a health check."),
  say("e2", "assistant", ANSWER),
  call("e3", "c1", "Edit", "server/src/routes.ts"),
  result("e4", "c1", "success", "1 file changed"),
  call("e5", "c2", "Bash", "npm test"),
  result("e6", "c2", "error", "1 test failed: health returns 404"),
  event("e7", { kind: "error", code: "api_error", message: "The provider rejected the request." }),
];

interface Server {
  socket?: WebSocketRoute;
}

async function openThread(page: Page, events: object[] = THREAD, width = 1440, theme: Theme = "light", before: string | null = null): Promise<Server> {
  await page.setViewportSize({ width, height: 900 });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript((stored: string) => localStorage.setItem("ccdash.theme", stored), theme);
  await mockApi(page, "app");
  await stubTerminalSocket(page);
  // The older history of a snapshot that has a cursor. Registered after the API mock, so it wins.
  await page.route(
    (url) => url.pathname === "/api/instances/e2e-1/conversation",
    (route) =>
      route.fulfill({
        json: { schemaVersion: 1, type: "page", conversationKey: "k", epoch: "p1", events: [say("o1", "user", "Older question"), say("o2", "assistant", "Older answer")], before: null },
      }),
  );
  const server: Server = {};
  // Registered after the terminal stub, so it wins for its own paths.
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/conversation/"),
    (socket) => {
      server.socket = socket;
      socket.send(
        JSON.stringify({
          schemaVersion: 1,
          type: "snapshot",
          identity: { conversationKey: "k", instanceId: "e2e-1", provider: "claude", sessionId: "s", generation: "g", epoch: "p1" },
          capabilities,
          status: "idle",
          events,
          before,
          after: { conversationKey: "k", epoch: "p1", seq: events.length },
        }),
      );
    },
  );
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole("tablist", { name: "Session views" }).getByRole("tab", { name: "Conversation" }).click();
  await expect.poll(() => server.socket !== undefined).toBe(true);
  return server;
}

const thread = (page: Page): Locator => page.getByRole("log", { name: "Messages" });

test("partials and the final of one item keep one bubble, updated in place", async ({ page }) => {
  const partial = (eventId: string, text: string, phase: string): object => say(eventId, "assistant", text, { itemId: "m1", phase });
  const server = await openThread(page, [say("u1", "user", "Go"), partial("p1", "Working", "partial")]);
  const bubble: Locator = thread(page).getByText(/^Working/);
  await bubble.evaluate((node) => node.setAttribute("data-first", ""));
  const deltas: object[] = [partial("p2", "Working on it", "partial"), partial("p3", "Working on it. Done.", "final"), partial("p4", "Working late", "partial")];
  deltas.forEach((delta, index) => server.socket?.send(JSON.stringify({ schemaVersion: 1, type: "event", epoch: "p1", seq: 3 + index, event: delta })));
  await expect(bubble).toHaveText("Working on it. Done.");
  await expect(bubble).toHaveAttribute("data-first", "");
  await expect(thread(page).getByText(/^Working/)).toHaveCount(1);
});

test("copy puts only the block's content on the clipboard", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openThread(page);
  await thread(page).getByRole("button", { name: "Copy code" }).click();
  await expect(thread(page).getByRole("button", { name: "Copy code" })).toHaveText("Copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    'app.get("/health", (_request, response) => {\n  response.json({ ok: true });\n});',
  );
});

test("hostile text runs nothing and requests nothing", async ({ page }) => {
  const outside: string[] = [];
  const dialogs: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).hostname !== "127.0.0.1") outside.push(request.url());
  });
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  const attack = '<img src=https://evil.test/a.png onerror=alert(1)> ![i](https://evil.test/b.png) <svg onload=alert(2)> [j](javascript:alert(3))';
  await openThread(page, [say("u1", "user", attack), say("a1", "assistant", attack), call("t1", "c", "Bash", attack), result("t2", "c", "success", attack)]);
  await thread(page).locator("summary").click();
  await expect(thread(page)).toContainText("evil.test");
  await expect(thread(page).locator("img, svg, script, a")).toHaveCount(0);
  expect(outside).toEqual([]);
  expect(dialogs).toEqual([]);
});

test("a tool row opens with the keyboard, and repeated ids make no duplicate keys", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await openThread(page, [
    say("x", "assistant", "No item id."),
    say("y", "user", "First", { itemId: "x" }),
    call("t1", "same", "Read", "a.ts"),
    call("t2", "same", "Read", "b.ts"),
    result("t3", "same", "success", "read b"),
    say("z", "user", "Second"),
    say("w", "assistant", "Done."),
  ]);
  const row: Locator = thread(page).locator("details").nth(1);
  await expect(row.getByText("read b")).toBeHidden();
  await row.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(row.getByText("read b")).toBeVisible();
  expect(errors.filter((text) => text.includes("same key"))).toEqual([]);
});

test("an older page that opens the turn on screen does not rebuild it", async ({ page }) => {
  await openThread(page, [call("t1", "c1", "Read", "a.ts"), result("t2", "c1", "success", "read a")], 1440, "light", "h1");
  await thread(page).locator("summary").click();
  await thread(page).getByRole("button", { name: "Load earlier messages" }).click();
  await expect(thread(page)).toContainText("Older question");
  await expect(thread(page).getByText("read a")).toBeVisible();
});

test("a wide table scrolls instead of squeezing, with no accessibility violations", async ({ page }) => {
  const columns: string[] = Array.from({ length: 24 }, (_, index) => `column${index}`);
  const wide = `${columns.join("|")}\n${columns.map(() => "-").join("|")}\n${columns.join("|")}`;
  await openThread(page, [say("a1", "assistant", wide)], 1024);
  const wrapper: Locator = thread(page).locator("table").locator("..");
  await expect.poll(() => wrapper.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
  const axe = await new AxeBuilder({ page }).include('[role="tabpanel"]').analyze();
  expect(axe.violations).toEqual([]);
});

for (const [name, width] of [["wide", 1440], ["narrow", 1024]] as const) {
  for (const theme of THEMES) {
    test(`thread ${name} ${theme}`, async ({ page }) => {
      await openThread(page, THREAD, width, theme);
      await thread(page).locator("summary").last().click();
      await page.mouse.move(0, 0);
      const axe = await new AxeBuilder({ page }).include('[role="tabpanel"]').analyze();
      expect(axe.violations).toEqual([]);
      await expect(page).toHaveScreenshot(`thread-${name}-${theme}.png`);
    });
  }
}
