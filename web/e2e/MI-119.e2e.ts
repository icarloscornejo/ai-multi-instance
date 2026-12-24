// Permission and question cards above the composer of Conversation, and what stays in the thread.
import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import type { PendingRequest, RequestQuestion } from "../src/types";
import { FIXED_ISO, mockApi, stubTerminalSocket } from "./fixtures";

const KEY = "conv-1";
const ENVELOPE = { conversationKey: KEY, timestamp: FIXED_ISO, source: "transcript" };
const later = (ms: number): string => new Date(Date.parse(FIXED_ISO) + ms).toISOString();

const MESSAGES = Array.from({ length: 30 }, (_, index) => ({
  ...ENVELOPE,
  eventId: `m${index}`,
  kind: "message",
  role: "assistant",
  phase: "final",
  text: `Paragraph ${index + 1} of the notes.`,
}));

const base = { conversationKey: KEY, detail: "", allowable: false, always: [], cwd: "/Users/dev/projects/shop", expiresAt: later(60_000) };

const permission = (requestId: string, extra: Partial<PendingRequest> = {}): PendingRequest => ({
  ...base,
  requestId,
  toolName: "Bash",
  kind: "permission",
  detail: "npm run test -- --reporter=verbose",
  allowable: true,
  always: [{ index: 0, effect: "Always allow for this session: Bash(npm run test:*)" }],
  ...extra,
});

const asking = (requestId: string, questions: RequestQuestion[], extra: Partial<PendingRequest> = {}): PendingRequest => ({
  ...base,
  requestId,
  toolName: "AskUserQuestion",
  kind: "question",
  questions,
  ...extra,
});

const COLOR: RequestQuestion = {
  question: "Which color should the button be?",
  header: "Color",
  multiSelect: false,
  options: [
    { label: "Red", description: "Stands out" },
    { label: "Blue", description: "Matches the header" },
  ],
};
const SIZES: RequestQuestion = {
  question: "Which sizes should it come in?",
  header: "Sizes",
  multiSelect: true,
  options: [{ label: "Small" }, { label: "Medium" }, { label: "Large" }],
};

interface Setup {
  status?: "idle" | "waiting";
  approvals?: "supported" | "unavailable";
  // Leave the clock to the test.
  clock?: boolean;
}

interface Mock {
  requests: PendingRequest[];
  answers: unknown[];
  sends: unknown[];
  events: object[];
  // What agent-states says of the open session.
  wait: boolean;
  reply: object;
  asked: number;
  push: (event: object) => void;
}

const panel = (page: Page) => page.getByRole("tabpanel", { name: "Conversation" });
const log = (page: Page) => panel(page).getByRole("log", { name: "Messages" });
const box = (page: Page) => panel(page).getByRole("textbox", { name: "Message" });
const permissionCard = (page: Page) => panel(page).getByRole("region", { name: "Permission request" });
const questionCard = (page: Page) => panel(page).getByRole("region", { name: "Claude is asking" });
const toTerminal = (page: Page) => panel(page).getByRole("button", { name: "Open Terminal" });
const send = (page: Page) => questionCard(page).getByRole("button", { name: "Send answer" });

// On a phone the session is opened from the list.
async function openSession(page: Page): Promise<void> {
  const row = page.getByRole("button", { name: /api-gateway/ }).first();
  await expect(panel(page).or(row).first()).toBeVisible();
  if (!(await panel(page).isVisible())) await row.click();
  await expect(panel(page).getByText("Paragraph 30 of the notes.")).toBeAttached();
}

async function open(page: Page, setup: Setup = {}): Promise<Mock> {
  let socket: WebSocketRoute | undefined;
  let seq = 0;
  const mock: Mock = {
    requests: [],
    answers: [],
    sends: [],
    events: [...MESSAGES],
    wait: true,
    reply: { state: "dispatched" },
    asked: 0,
    push: (event) => {
      mock.events.push(event);
      socket!.send(JSON.stringify({ schemaVersion: 1, type: "event", epoch: "e1", seq: (seq += 1), event }));
    },
  };
  await page.addInitScript(() => {
    localStorage.setItem("ccdash.theme", "light");
    localStorage.setItem("ccdash.defaultView", "conversation");
  });
  if (setup.clock !== false) await page.clock.setFixedTime(FIXED_ISO);
  await mockApi(page, "app");
  await page.route(
    (url) => url.pathname === "/api/instances/agent-states",
    (route) => route.fulfill({ json: { "e2e-1": { state: mock.wait ? "waiting" : "idle", updatedAt: FIXED_ISO, ...(mock.wait && { wait: "pending" }) } } }),
  );
  await page.route(
    (url) => url.pathname.startsWith("/api/instances/e2e-1/conversation/"),
    (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname.endsWith("/requests")) {
        mock.asked += 1;
        return route.fulfill({ json: mock.requests });
      }
      (pathname.endsWith("/answer") ? mock.answers : mock.sends).push(route.request().postDataJSON());
      return route.fulfill({ json: { schemaVersion: 1, type: "receipt", actionId: "a1", ...mock.reply } });
    },
  );
  await stubTerminalSocket(page);
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/conversation/"),
    (route) => {
      socket = route;
      seq = 0;
      const supported = { support: "supported" };
      const approvals = setup.approvals ?? "supported";
      const answer = approvals === "supported" ? supported : { support: "unavailable", reason: "Off for this session." };
      route.send(
        JSON.stringify({
          schemaVersion: 1,
          type: "snapshot",
          identity: { conversationKey: KEY, instanceId: "e2e-1", provider: "claude", sessionId: "s1", generation: "g1", epoch: "e1" },
          capabilities: {
            read: supported,
            send: { support: "supported", delivery: "guarded-terminal" },
            interrupt: supported,
            approvals: answer,
            questions: answer,
            attachments: supported,
            slashCommands: supported,
            plans: supported,
            subagents: supported,
          },
          status: setup.status ?? "waiting",
          events: mock.events,
          before: null,
          after: { conversationKey: KEY, epoch: "e1", seq: 0 },
        }),
      );
    },
  );
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  await openSession(page);
  return mock;
}

const top = async (page: Page, text: string): Promise<number> => (await log(page).getByText(text).boundingBox())!.y;

const SIZES_OF_SCREEN = [
  { size: "desktop", use: { viewport: { width: 1440, height: 900 } } },
  { size: "phone", use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
];

for (const { size, use } of SIZES_OF_SCREEN) {
  test.describe(size, () => {
    test.use(use);

    test("answers a permission and two questions above the composer, and keeps them", async ({ page }) => {
      const mock = await open(page);
      await log(page).evaluate((element) => (element.scrollTop = 200));
      await expect(panel(page).getByRole("button", { name: "Latest" })).toBeVisible();
      const reading: number = await top(page, "Paragraph 10 of the notes.");

      mock.requests = [permission("p1")];
      const card = permissionCard(page);
      await expect(card).toBeVisible();
      expect(await top(page, "Paragraph 10 of the notes.")).toBe(reading);
      const cardBox = (await card.boundingBox())!;
      expect(cardBox.y + cardBox.height).toBeLessThanOrEqual((await box(page).boundingBox())!.y);
      await expect(log(page).getByRole("region")).toHaveCount(0);
      await expect(toTerminal(page)).toHaveCount(0);

      await box(page).fill("a draft for later");
      await box(page).press("Enter");

      const allow = card.getByRole("button", { name: "Allow once", exact: true });
      await expect(allow).toBeEnabled();
      await expect(card).toHaveScreenshot(`permission-${size}.png`);
      await allow.dblclick();
      await expect.poll(() => mock.answers).toEqual([{ requestId: "p1", conversationKey: KEY, choice: { type: "allow" } }]);
      mock.requests = [];
      await expect(card).toHaveCount(0);
      expect(await top(page, "Paragraph 10 of the notes.")).toBe(reading);
      expect(mock.sends).toEqual([]);
      await expect(box(page)).toHaveValue(/a draft for later/);

      mock.requests = [asking("q1", [COLOR])];
      const other = questionCard(page).getByRole("textbox");
      await expect(questionCard(page).getByRole("radio", { name: /Red/ })).toBeEnabled();
      await expect(questionCard(page)).toHaveScreenshot(`question-${size}.png`);
      await questionCard(page).getByRole("radio", { name: /Red/ }).check();
      await other.fill("Green");
      await expect(questionCard(page).getByRole("radio", { name: /Red/ })).not.toBeChecked();
      await other.press("Enter");
      expect(mock.answers).toHaveLength(1);
      await send(page).click();
      await expect.poll(() => mock.answers.at(-1)).toMatchObject({ choice: { type: "answers", answers: [{ selected: [], other: "Green" }] } });
      mock.requests = [];
      await expect(questionCard(page)).toHaveCount(0);

      mock.requests = [asking("q2", [SIZES])];
      await expect(questionCard(page).getByRole("checkbox", { name: "Small" })).toBeEnabled();
      await questionCard(page).getByRole("checkbox", { name: "Small" }).check();
      await questionCard(page).getByRole("checkbox", { name: "Medium" }).check();
      await expect(questionCard(page)).toHaveScreenshot(`multi-${size}.png`);
      await questionCard(page).getByRole("textbox").fill("Extra large");
      await send(page).click();
      await expect
        .poll(() => mock.answers.at(-1))
        .toMatchObject({ choice: { type: "answers", answers: [{ selected: ["Small", "Medium"], other: "Extra large" }] } });
      mock.requests = [];
      await expect(questionCard(page)).toHaveCount(0);

      mock.push({ ...ENVELOPE, eventId: "c1", kind: "tool_call", callId: "t1", name: "AskUserQuestion", summary: COLOR.question });
      mock.push({
        ...ENVELOPE,
        eventId: "r1",
        kind: "tool_result",
        callId: "t1",
        status: "success",
        answers: [{ question: COLOR.question, answer: "Green" }],
      });
      for (let reopened = 0; reopened < 2; reopened += 1) {
        await expect(log(page).getByText(COLOR.question)).toHaveCount(1);
        await expect(log(page).getByText("Green", { exact: true })).toHaveCount(1);
        if (reopened === 0) {
          await page.reload();
          await openSession(page);
        }
      }

      mock.requests = [permission("p2")];
      await expect(permissionCard(page)).toBeVisible();
      mock.requests = [];
      await expect(panel(page).getByText("No longer open", { exact: true })).toBeVisible();
    });
  });
}

test.describe("protections", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("a card never loses the reader, the draft or the one way out", async ({ page }) => {
    const mock = await open(page, { status: "idle" });
    const last = log(page).getByText("Paragraph 30 of the notes.");
    await expect(last).toBeInViewport();

    mock.requests = [permission("p1", { allowable: false })];
    const card = permissionCard(page);
    await expect(card).toBeVisible();
    await expect(last).toBeInViewport();

    mock.reply = { state: "failed", error: { code: "internal", message: "Try again.", retryable: false } };
    const deny = card.getByRole("button", { name: "Deny" });
    await deny.click();
    const refusal = panel(page).getByText("Not answered");
    await expect(refusal).toBeVisible();
    expect((await refusal.boundingBox())!.y).toBeLessThan((await card.boundingBox())!.y);
    await expect(toTerminal(page)).toHaveCount(1);
    await deny.click();
    await expect.poll(() => mock.answers.length).toBe(2);

    // The wait ends before the card does.
    mock.wait = false;
    for (let read = 0; read < 2; read += 1) await page.waitForResponse("**/api/instances/agent-states");
    await box(page).fill("hello");
    await box(page).press("Enter");
    await expect(panel(page).getByRole("group", { name: "Confirm sending" })).toHaveCount(0);
    await expect(box(page)).toHaveValue("hello");

    await box(page).fill("/model");
    await box(page).press("Enter");
    await expect(panel(page)).toBeVisible();
    await expect(box(page)).toHaveValue("/model");
    await expect(card).toBeVisible();
    expect(mock.sends).toEqual([]);

    mock.requests = [];
    await expect(panel(page).getByText("No longer open", { exact: true })).toBeVisible();
    await expect(last).toBeInViewport();
  });

  test("a card that replaces another starts empty and unarmed", async ({ page }) => {
    await page.clock.install({ time: FIXED_ISO });
    const mock = await open(page, { clock: false });
    await page.clock.pauseAt(later(60_000));
    const expiresAt: string = later(360_000);
    mock.requests = [asking("a", [COLOR], { expiresAt })];
    await page.clock.runFor(1000);
    const red = questionCard(page).getByRole("radio", { name: /Red/ });
    await expect(red).toBeVisible();
    await page.clock.runFor(600);
    await expect(red).toBeEnabled();
    await expect(send(page)).toBeDisabled();
    await red.check();
    await expect(send(page)).toBeEnabled();

    const next: RequestQuestion = { ...COLOR, question: "Which color should the link be?" };
    mock.requests = [asking("b", [next], { expiresAt })];
    await page.clock.runFor(1000);
    await expect(questionCard(page).getByText(next.question)).toBeVisible();
    await expect(red).not.toBeChecked();
    await expect(red).toBeDisabled();
    await send(page).click({ force: true });
    await page.clock.runFor(500);
    await expect(red).toBeDisabled();
    await page.clock.runFor(1000);
    await expect(red).toBeEnabled();
    await expect(send(page)).toBeDisabled();
    expect(mock.answers).toEqual([]);
  });

  test("without the capability nothing is asked and the terminal is the way", async ({ page }) => {
    const mock = await open(page, { approvals: "unavailable" });
    await expect(toTerminal(page)).toHaveCount(1);
    await page.waitForResponse("**/api/instances/agent-states");
    expect(mock.asked).toBe(0);
    await expect(permissionCard(page)).toHaveCount(0);
  });

  test("a request that cannot be answered here has one way to the terminal", async ({ page }) => {
    const mock = await open(page);
    mock.requests = [permission("p1", { allowable: false })];
    await expect(permissionCard(page)).toBeVisible();
    await expect(toTerminal(page)).toHaveCount(1);
  });
});
