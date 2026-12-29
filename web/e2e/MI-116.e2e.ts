import { expect, test, type Locator, type Page, type WebSocketRoute } from "@playwright/test";
import { FIXED_ISO, isMobileWidth, mockApi, stubTerminalSocket, THEMES, type Theme } from "./fixtures";

const KEY = "e".repeat(32);
const supported = { support: "supported" };
const CAPABILITIES = Object.fromEntries(
  ["read", "send", "interrupt", "approvals", "questions", "attachments", "slashCommands", "plans", "subagents"].map((name) => [name, supported]),
);

let serial = 0;
function event(fields: Record<string, unknown>): Record<string, unknown> {
  serial += 1;
  return { conversationKey: KEY, eventId: `x${serial}`, timestamp: FIXED_ISO, source: "transcript", ...fields };
}
const say = (role: "user" | "assistant", text: string): Record<string, unknown> => event({ kind: "message", role, text, phase: "final" });
const call = (callId: string, tool: string, summary: string, extra: object = {}): Record<string, unknown> =>
  event({ kind: "tool_call", callId, name: tool, tool, summary, ...extra });
const result = (callId: string, status = "success", extra: object = {}): Record<string, unknown> => event({ kind: "tool_result", callId, status, ...extra });
const done = (callId: string, tool: string, summary: string, extra: object = {}): Record<string, unknown>[] => [
  call(callId, tool, summary, extra),
  result(callId, "success", extra),
];
const lines = (size: number): string => Array.from({ length: size }, (_, index) => `output line ${index + 1}`).join("\n");
const paragraphs = (size: number): string => Array.from({ length: size }, (_, index) => `Paragraph ${index + 1} of the answer.`).join("\n\n");

interface Thread {
  log: Locator;
  // The next event of the live stream.
  send(fields: Record<string, unknown>): void;
  // Answers the request for older messages, which waits until then.
  release(events: Record<string, unknown>[]): Promise<void>;
  requested: Promise<void>;
}

interface Options {
  events: Record<string, unknown>[];
  status?: string;
  before?: string | null;
  width?: number;
  height?: number;
  theme?: Theme;
}

async function openThread(page: Page, { events, status = "idle", before = null, width = 1440, height = 900, theme = "light" }: Options): Promise<Thread> {
  await page.setViewportSize({ width, height });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript((choice) => {
    localStorage.setItem("ccdash.defaultView", "conversation");
    localStorage.setItem("ccdash.theme", choice);
  }, theme);
  await mockApi(page, "app");
  await stubTerminalSocket(page);

  let socket: WebSocketRoute | undefined;
  let seq = 1;
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/conversation/"),
    (route) => {
      socket = route;
      route.send(
        JSON.stringify({
          schemaVersion: 1,
          type: "snapshot",
          identity: { conversationKey: KEY, instanceId: "e2e-1", provider: "claude", sessionId: "s", generation: "g", epoch: "p1" },
          capabilities: CAPABILITIES,
          status,
          events,
          before,
          after: { conversationKey: KEY, epoch: "p1", seq },
        }),
      );
    },
  );
  let answer: (older: Record<string, unknown>[]) => void = () => {};
  let asked: () => void = () => {};
  const requested = new Promise<void>((resolve) => (asked = resolve));
  const older = new Promise<Record<string, unknown>[]>((resolve) => (answer = resolve));
  await page.route(
    (url) => url.pathname === "/api/instances/e2e-1/conversation",
    async (route) => {
      asked();
      const body = { schemaVersion: 1, type: "page", conversationKey: KEY, epoch: "p1", events: await older, before: null };
      await route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
    },
  );

  await page.goto("/");
  if (isMobileWidth(width)) await page.getByText("api-gateway", { exact: true }).click();
  const log: Locator = page.getByRole("log", { name: "Messages" });
  await expect(log.getByRole("article").first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return {
    log,
    requested,
    send: (fields) => {
      seq += 1;
      socket?.send(JSON.stringify({ schemaVersion: 1, type: "event", epoch: "p1", seq, event: event(fields) }));
    },
    release: async (page_) => {
      const response = page.waitForResponse((reply) => reply.url().includes("conversation?before="));
      answer(page_);
      await response;
    },
  };
}

const row = (log: Locator, text: string): Locator => log.locator("details").filter({ hasText: text }).last();
const top = (target: Locator): Promise<number> => target.evaluate((node) => node.getBoundingClientRect().top);
const toTop = (log: Locator): Promise<void> => log.evaluate((node) => void (node.scrollTop = 0));

test("keeps what was opened by hand through updates, late results and older pages", async ({ page }) => {
  const thread = await openThread(page, {
    status: "running",
    before: "h1",
    // Short, so that a few rows are enough to leave the end.
    height: 450,
    events: [call("c", "read", "src/c.ts"), result("c", "success", { output: lines(40) })],
  });
  const { log, send } = thread;
  const opened: Locator = row(log, "src/c.ts");
  await expect(opened).not.toHaveAttribute("open");
  await opened.locator("summary").click();
  await expect(opened).toHaveAttribute("open", "");

  send({ kind: "tool_call", callId: "d", name: "read", tool: "read", summary: "src/d.ts" });
  await expect(opened).toHaveAttribute("open", "");

  send({ kind: "tool_result", callId: "d", status: "success" });
  send({ kind: "tool_call", callId: "e", name: "read", tool: "read", summary: "src/e.ts" });
  send({ kind: "tool_call", callId: "f", name: "read", tool: "read", summary: "src/f.ts" });
  const group: Locator = log.getByRole("button", { name: /Read \d files/ });
  await expect(group).toHaveText(/Read 2 files/);
  await expect(group).toHaveAttribute("aria-expanded", "true");
  await expect(opened).toHaveAttribute("open", "");
  await expect(row(log, "src/e.ts")).not.toHaveAttribute("open");
  await expect(row(log, "src/f.ts")).not.toHaveAttribute("open");

  // Closing the row that opened the group leaves the group open.
  await opened.locator("summary").click();
  await expect(group).toHaveAttribute("aria-expanded", "true");
  await opened.locator("summary").click();

  await opened.evaluate((node) => ((node as HTMLElement & { marked?: boolean }).marked = true));
  await toTop(log);
  await expect(page.getByRole("button", { name: "Latest" })).toBeVisible();
  await thread.requested;
  const before: number = await top(opened);
  await thread.release([say("user", "Look at the service."), ...done("a", "read", "src/a.ts"), ...done("b", "read", "src/b.ts")]);
  await expect(group).toHaveText(/Read 4 files/);
  await expect(opened).toHaveAttribute("open", "");
  expect(await opened.evaluate((node) => (node as HTMLElement & { marked?: boolean }).marked)).toBe(true);
  expect(Math.abs((await top(opened)) - before)).toBeLessThanOrEqual(1);

  send({ kind: "tool_result", callId: "e", status: "success" });
  await expect(group).toHaveText(/Read 5 files/);
  await expect(opened).toHaveAttribute("open", "");

  send({ kind: "status", value: "interrupted" });
  await expect(group).toHaveText(/Read 6 files/);
  await expect(group).toContainText("1 unknown");
  // The person opened it: the end of the turn leaves it open.
  await expect(group).toHaveAttribute("aria-expanded", "true");
  await expect(opened).toBeVisible();
});

test("holds the place when an older page folds the row being read", async ({ page }) => {
  const thread = await openThread(page, {
    before: "h1",
    events: [...done("c", "read", "src/c.ts"), say("assistant", paragraphs(40))],
  });
  const summary: Locator = row(thread.log, "src/c.ts").locator("summary");
  await toTop(thread.log);
  await thread.requested;
  const before: number = await top(summary);
  await thread.release([say("user", "Look at the service."), ...done("a", "read", "src/a.ts"), ...done("b", "read", "src/b.ts")]);
  const group: Locator = thread.log.getByRole("button", { name: /Read 3 files/ });
  await expect(group).toBeVisible();
  expect(Math.abs((await top(group)) - before)).toBeLessThanOrEqual(1);
});

test("holds the place when the end of the turn folds what is above", async ({ page }) => {
  const thread = await openThread(page, {
    status: "running",
    events: [
      event({
        kind: "plan",
        itemId: "p",
        items: Array.from({ length: 20 }, (_, index) => ({ id: `s${index}`, text: `Step ${index}`, state: index === 0 ? "in_progress" : "pending" })),
      }),
      say("assistant", paragraphs(40)),
    ],
  });
  const answer: Locator = thread.log.getByText("Paragraph 40 of the answer.");
  await thread.log.evaluate((node) => void (node.scrollTop = node.scrollHeight - node.clientHeight - 150));
  await expect(page.getByRole("button", { name: "Latest" })).toBeVisible();
  const before: number = await top(answer);
  thread.send({ kind: "status", source: "hook", value: "idle" });
  await expect(thread.log.locator("[data-plan]")).not.toHaveAttribute("open");
  expect(Math.abs((await top(answer)) - before)).toBeLessThanOrEqual(1);
});

// One long turn: plan, groups, a failure, a subagent and the answer.
const longTurn = (): Record<string, unknown>[] => [
  say("user", "Add a health check to the service and cover it."),
  say("assistant", "I will read the routes first."),
  event({
    kind: "plan",
    itemId: "p",
    items: ["Read the routes", "Add the endpoint", "Cover it with a test", "Run the suite"].map((text, index) => ({ id: `s${index}`, text, state: "completed" })),
  }),
  ...done("r1", "read", "server/src/app.ts"),
  ...done("r2", "read", "server/src/routes.ts"),
  ...done("r3", "read", "server/src/health.ts"),
  ...done("s1", "search", "health"),
  say("assistant", "The route is missing. Adding it now."),
  ...done("e1", "edit", "server/src/routes.ts"),
  ...done("e2", "edit", "server/src/health.ts"),
  call("c1", "command", "npm test"),
  result("c1", "error", { exitCode: 1, output: "1 test failed" }),
  ...done("c2", "command", "npm test"),
  event({ kind: "subagent", agentId: "a1", label: "Review the routes", status: "completed" }),
  ...done("sr", "read", "server/src/routes.ts", { agentId: "a1" }),
  say("assistant", "The health check is in place and the suite passes."),
];

async function expectTouchTargets(log: Locator): Promise<void> {
  for (const target of await log.locator("summary:visible, button[aria-expanded]:visible").all()) {
    expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  expect(await log.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
}

for (const { width, height } of [
  { width: 1440, height: 900 },
  { width: 1200, height: 900 },
  { width: 390, height: 844 },
  { width: 360, height: 800 },
]) {
  for (const theme of THEMES) {
    test(`long turn at ${width}x${height} in ${theme}`, async ({ page }) => {
      const { log } = await openThread(page, { events: longTurn(), width, height, theme });
      if (isMobileWidth(width)) await expectTouchTargets(log);
      await toTop(log);
      await expect(log).toHaveScreenshot(`long-${width}x${height}-${theme}.png`);
    });
  }
}

test("a long turn at work at 1440x900", async ({ page }) => {
  const { log } = await openThread(page, { status: "running", events: [...longTurn(), call("c3", "command", "npm run build")] });
  await expect(row(log, "npm run build")).not.toHaveAttribute("open");
  await toTop(log);
  await expect(log).toHaveScreenshot("working-1440x900-light.png");
});
