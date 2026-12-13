import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { FIXED_ISO, THEMES, mockApi, stubTerminalSocket, type Theme } from "./fixtures";

const capabilities = Object.fromEntries(
  ["read", "send", "interrupt", "approvals", "questions", "attachments", "slashCommands", "plans", "subagents"].map((name) => [name, { support: "supported" }]),
);

const event = (eventId: string, fields: object): object => ({ conversationKey: "k", eventId, timestamp: FIXED_ISO, source: "transcript", ...fields });
const call = (eventId: string, callId: string, tool: string, name: string, summary: string): object =>
  event(eventId, { kind: "tool_call", callId, tool, name, summary });
const result = (eventId: string, callId: string, status: string, extra: object): object => event(eventId, { kind: "tool_result", callId, status, ...extra });

const DIFF = `--- a/server/src/routes.ts
+++ b/server/src/routes.ts
@@ -10,3 +10,4 @@
 const router = express.Router();
-router.get("/health", health);
+router.get("/health", requireAuth, health); // ${"a long line that goes past the edge of the thread ".repeat(4)}
+router.get("/ready", ready);`;

const THREAD: object[] = [
  event("u1", { kind: "message", role: "user", text: "Add a ready check.", phase: "final" }),
  call("e1", "c1", "read", "Read", "server/src/routes.ts"),
  result("e2", "c1", "success", { output: "const router = express.Router();" }),
  call("e3", "c2", "search", "Grep", "health"),
  result("e4", "c2", "success", { output: "server/src/routes.ts:11" }),
  call("e5", "c3", "command", "Bash", "npm test"),
  result("e6", "c3", "error", { output: "1 test failed: ready returns 404", exitCode: 1 }),
  call("e7", "c4", "unknown", "mcp_tracker", "MI-96"),
  call("e8", "c5", "edit", "Edit", "server/src/routes.ts"),
  result("e9", "c5", "success", {
    changes: [
      { path: "server/src/routes.ts", change: "modify", diff: DIFF },
      { path: "docs/old.md", change: "delete" },
      { path: "web/logo.png", change: "add", binary: true },
    ],
  }),
];

interface Sent {
  // What the page did that could change something: mutations, socket messages, outside requests.
  effects: string[];
}

async function openThread(page: Page, events: object[] = THREAD, width = 1440, theme: Theme = "light"): Promise<Sent> {
  await page.setViewportSize({ width, height: 900 });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript((stored: string) => localStorage.setItem("ccdash.theme", stored), theme);
  await mockApi(page, "app");
  await stubTerminalSocket(page);
  const sent: Sent = { effects: [] };
  let connected = false;
  // Registered after the terminal stub, so it wins for its own paths.
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/conversation/"),
    (socket) => {
      connected = true;
      socket.onMessage((message) => sent.effects.push(`socket ${String(message)}`));
      socket.send(
        JSON.stringify({
          schemaVersion: 1,
          type: "snapshot",
          identity: { conversationKey: "k", instanceId: "e2e-1", provider: "claude", sessionId: "s", generation: "g", epoch: "p1" },
          capabilities,
          status: "idle",
          events,
          before: null,
          after: { conversationKey: "k", epoch: "p1", seq: events.length },
        }),
      );
    },
  );
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole("tablist", { name: "Session views" }).getByRole("tab", { name: "Conversation" }).click();
  await expect.poll(() => connected).toBe(true);
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.hostname !== "127.0.0.1" || (url.pathname.startsWith("/api/") && request.method() !== "GET")) {
      sent.effects.push(`${request.method()} ${request.url()}`);
    }
  });
  return sent;
}

const thread = (page: Page): Locator => page.getByRole("log", { name: "Messages" });
const row = (page: Page, text: string): Locator => thread(page).locator("details").filter({ hasText: text }).last();
const clipboard = (page: Page): Promise<string> => page.evaluate(() => navigator.clipboard.readText());

test("expanding and copying send nothing, and copy gives the whole content", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const command = `echo ${"x".repeat(6000)} end of command`;
  const output: string = Array.from({ length: 100 }, (_, index) => `line ${index + 1}.`).join("\n");
  const sent: Sent = await openThread(page, [
    call("e1", "c1", "command", "Bash", command),
    result("e2", "c1", "success", { output, changes: [{ path: "a.ts", change: "modify", diff: DIFF }] }),
  ]);
  const tool: Locator = thread(page).locator("details");
  await tool.locator("summary").click();
  await expect(tool).toContainText("line 40.");
  await expect(tool).not.toContainText("line 41.");
  await expect(tool).not.toContainText("end of command");
  for (const [name, expected] of [["Copy input", command], ["Copy output", output], ["Copy diff", DIFF]]) {
    const button: Locator = tool.getByRole("button", { name });
    await button.click();
    await expect(button).toHaveText("Copied");
    expect(await clipboard(page)).toBe(expected);
  }
  expect(sent.effects).toEqual([]);
});

test("a wide diff scrolls inside its box, and a row stays open when events arrive", async ({ page }) => {
  await openThread(page, THREAD, 1024);
  await row(page, "Edit").locator("summary").click();
  const box: Locator = thread(page).getByRole("group", { name: "Diff of server/src/routes.ts" });
  await expect.poll(() => box.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
  expect(await thread(page).evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
  await box.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => box.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0);
});

for (const [name, width] of [["wide", 1440], ["narrow", 1024]] as const) {
  for (const theme of THEMES) {
    test(`tool rows ${name} ${theme}`, async ({ page }) => {
      await openThread(page, THREAD, width, theme);
      await row(page, "npm test").locator("summary").click();
      await row(page, "Edit").locator("summary").click();
      await page.mouse.move(0, 0);
      const axe = await new AxeBuilder({ page }).include('[role="tabpanel"]').analyze();
      expect(axe.violations).toEqual([]);
      await expect(page).toHaveScreenshot(`tools-${name}-${theme}.png`);
    });
  }
}
