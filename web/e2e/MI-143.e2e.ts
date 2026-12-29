// Your messages at the right of the column at every size, and actions that stay closed until you open them.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page, type WebSocketRoute } from "@playwright/test";
import { FIXED_ISO, isMobileWidth, mockApi, stubTerminalSocket } from "./fixtures";

const KEY = "conv-1";
const THEMES = ["light", "dark", "snow-country"] as const;
type Theme = (typeof THEMES)[number];
const ENVELOPE = { conversationKey: KEY, timestamp: FIXED_ISO, source: "transcript" };
const message = (eventId: string, role: "user" | "assistant", text: string): object => ({ ...ENVELOPE, eventId, kind: "message", role, phase: "final", text });
const call = (callId: string, tool: string, summary: string): object => ({ ...ENVELOPE, eventId: `c-${callId}`, kind: "tool_call", callId, name: tool, tool, summary });
const result = (callId: string): object => ({ ...ENVELOPE, eventId: `r-${callId}`, kind: "tool_result", callId, status: "success" });

const WIDE: object = message("own", "user", `Look at ${"unbroken".repeat(30)}\n\n\`\`\`\nconst wide = "${"x".repeat(150)}";\n\`\`\``);
const AT_WORK: object[] = [
  message("own", "user", "Check the routes, then run the suite."),
  message("said", "assistant", "I will read the two files first and then run every test of the service, which takes a while."),
  call("a", "read", "src/app.ts"),
  result("a"),
  call("b", "read", "src/routes.ts"),
  result("b"),
  call("c", "command", "npm test"),
];

interface Options {
  width: number;
  height: number;
  theme?: Theme;
  events: object[];
  status?: string;
  stored?: Record<string, string>;
}

async function open(page: Page, { width, height, theme = "light", events, status = "running", stored = {} }: Options) {
  await page.setViewportSize({ width, height });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript(
    (seed) => {
      for (const [key, value] of Object.entries(seed)) localStorage.setItem(key, value);
    },
    { "ccdash.theme": theme, "ccdash.defaultView": "conversation", ...stored },
  );
  await mockApi(page, "app");
  await page.route(
    (url) => /^\/api\/instances\/[\w-]+\/conversation\//.test(url.pathname),
    (route) => {
      if (!route.request().url().endsWith("/send")) return route.fulfill({ json: [] });
      const { actionId } = route.request().postDataJSON() as { actionId: string };
      const error = { code: "internal", message: "MI could not type the message.", retryable: false };
      return route.fulfill({ json: { schemaVersion: 1, type: "receipt", actionId, state: "failed", error } });
    },
  );
  await stubTerminalSocket(page);
  let socket: WebSocketRoute | undefined;
  let seq = 0;
  const supported = { support: "supported" };
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/conversation/"),
    (route) => {
      socket = route;
      route.send(
        JSON.stringify({
          schemaVersion: 1,
          type: "snapshot",
          identity: { conversationKey: KEY, instanceId: "e2e-1", provider: "claude", sessionId: "s", generation: "g1", epoch: "e1" },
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
          status,
          events,
          before: null,
          after: { conversationKey: KEY, epoch: "e1", seq: 0 },
        }),
      );
    },
  );
  await page.goto("/");
  if (isMobileWidth(width)) await page.getByRole("button", { name: /api-gateway/ }).first().click();
  const log: Locator = page.getByRole("log", { name: "Messages" });
  await expect(log.getByRole("article").first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return {
    log,
    push: (event: object): void => socket!.send(JSON.stringify({ schemaVersion: 1, type: "event", epoch: "e1", seq: (seq += 1), event })),
  };
}

const own = (log: Locator): Locator => log.getByRole("article", { name: "You" }).first();
const column = (log: Locator): Locator => log.locator("h2.sr-only").locator("..");
const rect = async (locator: Locator) => (await locator.boundingBox())!;
const row = (log: Locator, text: string): Locator => log.locator("details").filter({ hasText: text });

for (const [conversationWidth, conversationSize] of [["360", "70"], ["360", "120"], ["820", "100"], ["1900", "70"], ["1900", "120"]] as const) {
  test(`the bubble keeps to the column at ${conversationWidth} px and ${conversationSize}%`, async ({ page }) => {
    const { log } = await open(page, {
      width: 2560,
      height: 1300,
      events: [WIDE, message("said", "assistant", "word ".repeat(300))],
      status: "idle",
      stored: { "ccdash.conversationWidth": conversationWidth, "ccdash.conversationSize": conversationSize },
    });
    const bubble = await rect(own(log));
    const box = await rect(column(log));
    const agent = await rect(log.getByRole("article", { name: "Claude" }));
    expect(bubble.width).toBeLessThanOrEqual(box.width * 0.84 + 1);
    expect(Math.abs(bubble.x + bubble.width - (box.x + box.width))).toBeLessThanOrEqual(1);
    expect(box.x + box.width).toBeLessThan(2560 - 100);
    expect(Math.abs(agent.x - box.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(agent.width - box.width)).toBeLessThanOrEqual(1);
    expect(await own(log).evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
    expect(await log.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(2560);
  });
}

for (const theme of THEMES) {
  for (const [width, height] of [[1512, 900], [390, 844]] as const) {
    test(`at work ${width}, ${theme}: the bubble and one closed running row`, async ({ page }) => {
      const { log } = await open(page, { width, height, theme, events: AT_WORK });
      expect((await rect(own(log).getByText("You", { exact: true }))).width).toBeLessThanOrEqual(1);
      await expect(row(log, "npm test")).not.toHaveAttribute("open");
      await expect(row(log, "npm test")).toContainText("Running");
      await expect(log.getByRole("button", { name: /Read 2 files/ })).toHaveAttribute("aria-expanded", "false");
      await expect(page).toHaveScreenshot(`conversation-${width}-${theme}.png`);
    });

    test(`a failed message ${width}, ${theme}: its buttons are in the bubble and readable`, async ({ page }) => {
      const { log } = await open(page, { width, height, theme, events: [AT_WORK[0]!], status: "idle" });
      const box: Locator = page.getByRole("textbox", { name: "Message" });
      await box.fill("This one does not arrive.");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      const failed: Locator = log.getByRole("article", { name: "You" }).filter({ hasText: "This one does not arrive." });
      for (const name of ["Retry", "Edit", "Delete"]) await expect(failed.getByRole("button", { name, exact: true })).toBeVisible();
      const axe = await new AxeBuilder({ page }).include('[role="log"]').analyze();
      expect(axe.violations.filter((each) => each.impact === "serious" || each.impact === "critical")).toEqual([]);
    });
  }
}

test("a live action does not open by itself, and one opened by hand stays open", async ({ page }) => {
  const { log, push } = await open(page, { width: 1512, height: 900, events: AT_WORK });
  push(result("c"));
  await expect(row(log, "npm test")).not.toHaveAttribute("open");
  push(call("d", "command", "npm run build"));
  const opened: Locator = row(log, "npm run build");
  await expect(opened).not.toHaveAttribute("open");
  await opened.locator("summary").click();
  push(result("d"));
  push(call("e", "command", "npm run lint"));
  push({ ...ENVELOPE, eventId: "end", source: "hook", kind: "status", value: "idle" });
  await expect(row(log, "npm run lint")).not.toContainText("Running");
  await expect(opened).toHaveAttribute("open", "");
  await expect(opened).toBeVisible();
});
