// The detail of an action in the Conversation tab: the preview, the full view, keyboard and copy.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { CONVERSATION_CAPABILITY_NAMES, CONVERSATION_SCHEMA_VERSION } from "../../server/src/conversationContract";
import { FIXED_ISO, mockApi, stubTerminalSocket } from "./fixtures";

// 50,000 lines inside the 65,536 characters the server lets through: the worst page for the browser.
const LONG: string = [...Array.from({ length: 49_999 }, (_, index) => (index % 4 === 0 ? String(index % 10) : "")), "last line"].join("\n");
// Several runs, and no newline at the end: Chromium leaves a final one out of a selection.
const DIFF = "@@ -1,4 +1,4 @@\n export const total = 0;\n\n-const rate = 1;\n+const rate = 2;\n export default total;";
const FAILURE = `Running 3 tests\n${"checking the cart\n".repeat(20)}AssertionError: expected 2, received 3\n    at cart.test.js:7`;

const event = (eventId: string, fields: object): object => ({ conversationKey: "k", eventId, timestamp: FIXED_ISO, source: "transcript", ...fields });
const EVENTS: object[] = [
  event("e1", { kind: "message", role: "user", text: "Run the tests and fix the rate.", phase: "final" }),
  event("e2", { kind: "tool_call", callId: "c1", name: "Bash", tool: "command", summary: "npm test" }),
  event("e3", { kind: "tool_result", callId: "c1", status: "error", exitCode: 1, output: FAILURE }),
  event("e4", { kind: "tool_call", callId: "c2", name: "Edit", tool: "edit" }),
  event("e5", {
    kind: "tool_result",
    callId: "c2",
    status: "success",
    changes: [
      { path: "src/rate.js", change: "modify", diff: DIFF },
      { path: "src/old.js", change: "delete" },
    ],
  }),
  event("e6", { kind: "tool_call", callId: "c3", name: "Bash", tool: "command", summary: "cat build.log" }),
  event("e7", { kind: "tool_result", callId: "c3", status: "success", output: LONG }),
];

const SNAPSHOT: object = {
  schemaVersion: CONVERSATION_SCHEMA_VERSION,
  type: "snapshot",
  identity: { conversationKey: "k", instanceId: "e2e-1", provider: "claude", sessionId: "s", generation: "g", epoch: "a" },
  capabilities: Object.fromEntries(
    CONVERSATION_CAPABILITY_NAMES.map((name) => [name, { support: name === "read" || name === "interrupt" ? "supported" : "unsupported" }]),
  ),
  status: "running",
  events: EVENTS,
  before: null,
  after: { conversationKey: "k", epoch: "a", seq: 1 },
};

interface Sent {
  requests: string[];
  typed: string[];
}

async function openConversation(page: Page): Promise<Sent> {
  const sent: Sent = { requests: [], typed: [] };
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(FIXED_ISO);
  await mockApi(page, "app");
  page.on("request", (request) => {
    if (request.method() !== "GET") sent.requests.push(new URL(request.url()).pathname);
  });
  await stubTerminalSocket(page);
  // Both registered after the stub's catch-all, so they win.
  await page.routeWebSocket(/\/ws\/terminal\//, (socket) =>
    socket.onMessage((message) => {
      sent.typed.push(String(message));
      // An empty binary frame is the server's pong.
      if (String(message).includes('"ping"')) socket.send(Buffer.alloc(0));
    }),
  );
  await page.routeWebSocket(/\/ws\/conversation\//, (socket) => socket.send(JSON.stringify(SNAPSHOT)));
  await page.goto("/");
  await page.getByRole("tablist", { name: "Session views" }).getByRole("tab", { name: "Conversation" }).click();
  await page.evaluate(() => document.fonts.ready);
  return sent;
}

const row = (page: Page, text: string): Locator => page.locator("details", { has: page.locator("summary", { hasText: text }) });

test("an action shows a short preview and a full view that holds the focus and gives it back", async ({ page }) => {
  const sent: Sent = await openConversation(page);
  const command: Locator = row(page, "npm test");
  await command.locator("summary").click();

  const preview: Locator = command.getByRole("group", { name: "Command detail" });
  const size = await preview.evaluate((node) => ({
    height: node.getBoundingClientRect().height,
    scroll: node.scrollHeight,
    overscroll: getComputedStyle(node).overscrollBehaviorY,
  }));
  expect(size.height).toBeLessThanOrEqual(140);
  expect(size.scroll).toBeGreaterThan(140);
  expect(size.overscroll).toBe("contain");

  const opener: Locator = command.getByRole("button", { name: "View full output: Command" });
  await opener.focus();
  const typedBefore: number = sent.typed.length;
  await page.keyboard.press("Enter");
  const dialog: Locator = page.getByRole("dialog", { name: "Command" });
  const close: Locator = dialog.getByRole("button", { name: "Close dialog" });
  await expect(close).toBeFocused();
  expect((await dialog.boundingBox())?.width).toBe(940);
  // The narrowest desktop: at a phone width the app goes home and the thread, dialog included, unmounts.
  await page.setViewportSize({ width: 768, height: 844 });
  await expect.poll(async () => (await dialog.boundingBox())?.width).toBeLessThanOrEqual(768 * 0.94);
  await page.setViewportSize({ width: 1440, height: 900 });

  // More presses than it has controls, both ways: the focus never leaves.
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let press = 0; press < 6; press += 1) {
      await page.keyboard.press(key);
      expect(await dialog.evaluate((node) => node.contains(document.activeElement))).toBe(true);
    }
  }

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  await opener.click();
  await close.click();
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();

  // The turn is running: Esc in the full view must not have stopped it.
  expect(sent.requests.filter((path) => path.includes("/conversation/"))).toEqual([]);
  expect(sent.typed.slice(typedBefore).filter((data) => data.includes('"type":"input"'))).toEqual([]);
});

test("a 50,000 line output opens without freezing, and copies or selects exactly", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openConversation(page);
  await page.evaluate(() => {
    (window as unknown as { longest: number }).longest = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const seen = window as unknown as { longest: number };
        seen.longest = Math.max(seen.longest, entry.duration);
      }
    }).observe({ type: "longtask" });
  });

  const long: Locator = row(page, "cat build.log");
  // The last action of a running turn is already open.
  await expect(long).toHaveAttribute("open", "");
  await long.getByRole("button", { name: "View full output: Command" }).click();
  const dialog: Locator = page.getByRole("dialog", { name: "Command" });
  const full: Locator = dialog.getByRole("group", { name: "Full Command" });
  await full.evaluate((node) => node.scrollTo(0, node.scrollHeight));
  const end = await full.evaluate((node) => ({ top: node.scrollTop, height: node.scrollHeight }));
  expect(end.height).toBeGreaterThan(50_000 * 20);
  expect(end.top).toBeGreaterThan(end.height - 900);
  expect(await page.evaluate(() => (window as unknown as { longest: number }).longest)).toBeLessThan(1000);

  const copy: Locator = dialog.getByRole("button", { name: "Copy output" });
  await copy.click();
  await expect(copy).toHaveText("Copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(LONG);

  // Both ways of copying refused.
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error("denied"));
    document.execCommand = () => false;
  });
  const selected = (): Promise<string> => page.evaluate(() => getSelection()?.toString() ?? "");
  await expect(copy).toHaveText("Copy");
  await copy.click();
  await expect(copy).toHaveText("Selected, copy it by hand");
  expect(await selected()).toBe(LONG);
  await page.keyboard.press("Escape");

  const edit: Locator = row(page, "src/rate.js");
  await edit.locator("summary").click();
  await edit.getByRole("button", { name: "View full diff: Edit" }).click();
  await page.getByRole("button", { name: "Copy diff of src/rate.js" }).click();
  expect(await selected()).toBe(DIFF);
});
