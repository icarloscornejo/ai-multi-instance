// Every scene of the Conversation timeline in three themes and four sizes. With MI125_DESIGN=<html> and
// MI125_OUT=<dir> it also writes each screen next to the same scene of that design, to review by eye.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { CONVERSATION_CAPABILITY_NAMES, type PendingRequest } from "../../server/src/conversationContract";
import { FIXED_ISO, mockApi, stubTerminalSocket } from "./fixtures";

const THEMES = ["snow-country", "light", "dark"] as const;
type Theme = (typeof THEMES)[number];
const SIZES = [
  { width: 1440, height: 900 },
  { width: 1200, height: 900 },
  { width: 390, height: 844 },
  { width: 360, height: 800 },
] as const;
type Size = (typeof SIZES)[number];
const SCENES = ["long", "working", "idle", "queued", "permission", "question", "multi", "confirming", "commands", "attached", "empty", "loading", "offline", "interrupted", "failed"] as const;
type Scene = (typeof SCENES)[number];

const KEY = "k";
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
let sequence = 0;
const event = (kind: string, extra: object) => {
  sequence += 1;
  return { conversationKey: KEY, eventId: `e${sequence}`, timestamp: new Date(Date.parse(FIXED_ISO) - 90_000 + sequence * 1000).toISOString(), source: "transcript", kind, ...extra };
};
const say = (role: "user" | "assistant", text: string) => event("message", { role, text, phase: "final" });
const call = (callId: string, name: string, tool: string, summary: string) => event("tool_call", { callId, name, tool, summary });
const done = (callId: string, extra: object = {}) => event("tool_result", { callId, status: "success", output: "ok\n", ...extra });
const plan = (completed: number, state = "in_progress") =>
  event("plan", {
    itemId: "plan",
    items: ["Read the deploy script", "Add the health check", "Cover it with a test", "Run the suite", "Update the notes"].map((text, index) => ({
      text,
      state: index < completed ? "completed" : index === completed ? state : "pending",
    })),
  });

const opening = () => [say("user", "Add a health check to the deploy script and run the tests."), say("assistant", "I will read the script and its tests first.")];
const reading = () => [
  call("c1", "Read", "read", "scripts/deploy.sh"),
  done("c1"),
  call("c2", "Grep", "search", "health"),
  done("c2"),
  call("c3", "Bash", "command", "npm test"),
  done("c3", { status: "error", exitCode: 1, output: "1 failing\n  deploy waits for the health check\n" }),
  call("c4", "Edit", "edit", "scripts/deploy.sh"),
  done("c4", { changes: [{ path: "scripts/deploy.sh", change: "modify", diff: "@@ -1 +1,2 @@\n-restart\n+restart\n+curl --fail http://localhost/health\n" }] }),
];
const longTurn = () => [...opening(), ...reading(), plan(3), event("subagent", { agentId: "s1", label: "Check the rollback", status: "running" })];
const workingTurn = () => [...opening(), call("c1", "Read", "read", "scripts/deploy.sh"), done("c1"), plan(1), call("c5", "Bash", "command", "npm test")];
const idleTurn = () => [...opening(), ...reading(), plan(5), say("assistant", "Done. The script now waits for the health check, and the suite passes.\n\n- `scripts/deploy.sh` checks `/health`\n- One test covers it")];

const events: Record<Scene, () => object[]> = {
  long: longTurn,
  working: workingTurn,
  idle: idleTurn,
  queued: longTurn,
  permission: longTurn,
  question: longTurn,
  multi: longTurn,
  confirming: idleTurn,
  commands: idleTurn,
  attached: idleTurn,
  empty: () => [],
  loading: () => [],
  offline: longTurn,
  interrupted: () => [...opening(), ...reading(), plan(3)],
  failed: idleTurn,
};
const statusOf: Partial<Record<Scene, "running" | "waiting">> = { long: "running", working: "running", queued: "running", offline: "running", interrupted: "running", permission: "waiting", question: "waiting", multi: "waiting" };

const request = (kind: "permission" | "question", extra: Partial<PendingRequest>): PendingRequest => ({
  requestId: "r1",
  conversationKey: KEY,
  toolName: kind === "permission" ? "Bash" : "AskUserQuestion",
  kind,
  detail: kind === "permission" ? "curl --fail https://staging.example.com/health" : "",
  allowable: true,
  always: [],
  cwd: "/work/api-gateway",
  expiresAt: "2026-03-02T12:05:00.000Z",
  ...extra,
});
const requests: Partial<Record<Scene, PendingRequest>> = {
  permission: request("permission", {}),
  question: request("question", { questions: [{ question: "Which environment first?", header: "Environment", multiSelect: false, options: [{ label: "Staging" }, { label: "Production" }] }] }),
  multi: request("question", { questions: [{ question: "Which checks should run?", header: "Checks", multiSelect: true, options: [{ label: "Health" }, { label: "Version" }, { label: "Database" }] }] }),
};

interface Mock {
  sockets: WebSocketRoute[];
  down: boolean;
  snapshot: string;
}

async function openScene(page: Page, scene: Scene, size: Size, theme: Theme): Promise<Mock> {
  sequence = 0;
  const mock: Mock = { sockets: [], down: false, snapshot: "" };
  const status = statusOf[scene] ?? "idle";
  const supported = { support: "supported" };
  const snapshot = JSON.stringify({
    schemaVersion: 1,
    type: "snapshot",
    identity: { conversationKey: KEY, instanceId: "e2e-1", provider: "claude", sessionId: "s", generation: "g", epoch: "e" },
    capabilities: { ...Object.fromEntries(CONVERSATION_CAPABILITY_NAMES.map((name) => [name, supported])), send: { ...supported, delivery: "guarded-terminal" } },
    status,
    events: events[scene](),
    before: null,
    after: { conversationKey: KEY, epoch: "e", seq: 1 },
  });
  mock.snapshot = snapshot;
  await page.setViewportSize(size);
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript((chosen) => {
    localStorage.setItem("ccdash.theme", chosen);
    localStorage.setItem("ccdash.defaultView", "conversation");
  }, theme);
  await mockApi(page, "app");
  await page.route(
    (url) => url.pathname === "/api/instances/agent-states",
    (route) =>
      route.fulfill({ json: { "e2e-1": { state: status === "running" ? "working" : status, updatedAt: FIXED_ISO, ...(status === "waiting" && { wait: "pending" }), ...(status === "running" &&{ turnStartedAt: "2026-03-02T11:58:36.000Z" }) } } }),
  );
  await page.route(
    (url) => url.pathname.startsWith("/api/instances/e2e-1/conversation"),
    async (route) => {
      const { pathname } = new URL(route.request().url());
      const receipt = (actionId: string, state: string, extra: object = {}) => ({ schemaVersion: 1, type: "receipt", actionId, state, ...extra });
      if (pathname.endsWith("/requests")) return route.fulfill({ json: requests[scene] ? [requests[scene]] : [] });
      if (pathname.endsWith("/stop")) return route.fulfill({ json: receipt("action-000001", "confirmed") });
      if (pathname.includes("/receipts/")) return route.fulfill({ json: receipt(pathname.split("/").pop()!, "queued") });
      if (pathname.endsWith("/commands")) {
        return route.fulfill({ json: { commands: ["clear", "compact", "context", "review"].map((name) => ({ name, source: "builtin", description: `The ${name} command`, runs: "conversation" })) } });
      }
      if (pathname.endsWith("/images")) return route.fulfill({ json: { path: "/tmp/pasted.png" } });
      if (pathname.endsWith("/send")) {
        const { actionId } = route.request().postDataJSON() as { actionId: string };
        if (scene === "confirming") return route.fulfill({ json: receipt(actionId, "failed", { error: { code: "terminal-draft", message: "The Terminal has a draft.", retryable: true }, draft: { revision: "r1" } }) });
        if (scene === "failed") return route.fulfill({ json: receipt(actionId, "failed", { error: { code: "rejected", message: "The agent did not take it.", retryable: false } }) });
        return route.fulfill({ json: receipt(actionId, "queued") });
      }
      return route.fulfill({ json: [] });
    },
  );
  await stubTerminalSocket(page);
  await page.routeWebSocket(/\/ws\/conversation\//, (socket) => {
    if (mock.down) return void socket.close();
    mock.sockets.push(socket);
    if (scene !== "loading") socket.send(mock.snapshot);
  });
  await page.goto("/");
  if (size.width < 768) await page.getByRole("button", { name: /^api-gateway/ }).click();
  await page.evaluate(() => document.fonts.ready);
  return mock;
}

const panel = (page: Page) => page.getByRole("tabpanel", { name: "Conversation" });
const box = (page: Page) => panel(page).getByRole("textbox", { name: "Message" });

// Brings the panel to the scene, and waits for what tells it apart.
async function reach(page: Page, scene: Scene, mock: Mock): Promise<void> {
  const shows = (words: string | RegExp) => expect(panel(page)).toContainText(words);
  const send = async (text: string) => {
    await box(page).fill(text);
    await panel(page).getByRole("button", { name: "Send", exact: true }).click();
  };
  if (scene === "long" || scene === "working") return shows("Working");
  if (scene === "idle") return shows("the suite passes");
  if (scene === "empty") return shows("New conversation");
  if (scene === "loading") return shows("Loading conversation");
  if (scene === "queued") {
    await send("Then update the changelog.");
    await send("And open a pull request.");
    return shows("Queued");
  }
  if (scene === "permission") return expect(panel(page).getByRole("region", { name: "Permission request" })).toContainText("staging.example.com");
  if (scene === "question") return shows("Which environment first?");
  if (scene === "multi") return shows("Which checks should run?");
  if (scene === "confirming") {
    await send("Ship it to staging.");
    return shows("Replace the draft in Terminal?");
  }
  if (scene === "commands") {
    await box(page).fill("/");
    return expect(panel(page).getByRole("listbox", { name: "Commands" })).toBeVisible();
  }
  if (scene === "attached") {
    await panel(page).getByLabel("Images to attach").setInputFiles({ name: "shot.png", mimeType: "image/png", buffer: PIXEL });
    await box(page).fill("Why is this chart empty?");
    return expect(panel(page).getByRole("list", { name: "Attached images" })).toBeVisible();
  }
  if (scene === "failed") {
    await send("Ship it to staging.");
    return expect(panel(page).getByRole("button", { name: "Retry" })).toBeVisible();
  }
  if (scene === "offline") {
    await shows("Working");
    mock.down = true;
    await mock.sockets.at(-1)!.close();
    await send("Then update the changelog.");
    return shows("Waiting for connection");
  }
  await panel(page).getByRole("button", { name: "Stop" }).click();
  return shows("Interrupted");
}

// No horizontal overflow, the box and its actions on screen and big enough to touch, thread and box aligned.
async function check(page: Page, scene: Scene, size: Size): Promise<void> {
  const problems = await page.evaluate(
    ({ phone, width, height }) => {
      const found: string[] = [];
      const root = document.querySelector<HTMLElement>('[role="tabpanel"][aria-label="Conversation"]')!;
      if (document.documentElement.scrollWidth > width) found.push("the page overflows");
      if (root.scrollWidth > root.clientWidth) found.push("the panel overflows");
      const composer = root.querySelector('textarea[aria-label="Message"]');
      for (const element of composer?.parentElement?.querySelectorAll<HTMLElement>("textarea, button") ?? []) {
        const rect = element.getBoundingClientRect();
        const name = element.getAttribute("aria-label") ?? element.textContent ?? "";
        if (rect.width === 0) continue;
        if (rect.right > width + 0.5 || rect.bottom > height + 0.5 || rect.left < -0.5) found.push(`${name} is off screen`);
        if (phone && element.tagName === "BUTTON" && (rect.height < 44 || rect.width < 44)) found.push(`${name} is ${rect.width}x${rect.height}`);
      }
      return found;
    },
    { phone: size.width < 768, width: size.width, height: size.height },
  );
  expect(problems, `${scene}`).toEqual([]);
}

const measure = (page: Page, selectors: Record<string, string>) =>
  page.evaluate((each) => {
    return Object.fromEntries(
      Object.entries(each).map(([name, selector]) => {
        const element = document.querySelector<HTMLElement>(selector);
        if (element === null) return [name, null];
        const style = getComputedStyle(element);
        return [name, { width: Math.round(element.getBoundingClientRect().width), size: style.fontSize, radius: style.borderRadius, padding: style.padding, color: style.color, background: style.backgroundColor }];
      }),
    );
  }, selectors);

const design = process.env.MI125_DESIGN;
const out = process.env.MI125_OUT;
const SNAPSHOTS: Scene[] = ["idle", "permission", "queued", "interrupted"];

for (const theme of THEMES) {
  for (const size of SIZES) {
    test(`every scene at ${size.width} ${theme}`, async ({ browser, baseURL }) => {
      test.setTimeout(180_000);
      for (const scene of SCENES) {
        const context = await browser.newContext({ baseURL, viewport: size, hasTouch: size.width < 768, isMobile: size.width < 768 });
        const page = await context.newPage();
        const mock = await openScene(page, scene, size, theme);
        await reach(page, scene, mock);
        await check(page, scene, size);
        if (theme === "snow-country" && (size.width === 1440 || size.width === 390) && SNAPSHOTS.includes(scene)) {
          await expect(panel(page)).toHaveScreenshot(`${scene}-${size.width}.png`);
        }
        if (design !== undefined && out !== undefined) {
          mkdirSync(out, { recursive: true });
          const name = `${scene}-${theme}-${size.width}`;
          await page.screenshot({ path: path.join(out, `${name}-mi.png`) });
          const suffix = theme === "snow-country" ? "" : `-${theme}`;
          const other = await context.newPage();
          await other.setViewportSize(size);
          await other.goto(`${pathToFileURL(design).href}#${scene}${suffix}`);
          await other.evaluate(() => document.fonts.ready);
          await other.waitForTimeout(400);
          await other.screenshot({ path: path.join(out, `${name}-design.png`) });
          const figures = { mi: await measure(page, { text: "article p", thread: "article", box: "textarea" }), design: await measure(other, { text: "article p, main p", thread: "article, main section", box: "textarea" }) };
          writeFileSync(path.join(out, `${name}.json`), JSON.stringify(figures, null, 2));
        }
        await context.close();
      }
    });
  }
}

// Settings, where the theme is changed, and the Terminal tab both take the thread off the screen.
test("what was opened by hand is still open after leaving the tab", async ({ page }) => {
  await openScene(page, "idle", SIZES[0], "light");
  const action = panel(page).locator("details").filter({ hasText: "npm test" });
  await action.locator("summary").click();
  await expect(action).toHaveAttribute("open", "");
  const views = page.getByRole("tablist", { name: "Session views" });
  await views.getByRole("tab", { name: "Terminal" }).click();
  await views.getByRole("tab", { name: "Conversation" }).click();
  await expect(action).toHaveAttribute("open", "");
});

// /resume changes the conversation under a thread that stays on screen.
test("what was opened by hand comes back with its conversation", async ({ page }) => {
  const mock = await openScene(page, "idle", SIZES[0], "light");
  const action = panel(page).locator("details").filter({ hasText: "npm test" });
  const views = page.getByRole("tablist", { name: "Session views" });
  const first = mock.snapshot;
  await action.locator("summary").click();
  await expect(action).toHaveAttribute("open", "");
  mock.snapshot = first.replaceAll(`"conversationKey":"${KEY}"`, '"conversationKey":"other"').replace("Add a health check", "Another conversation");
  mock.sockets.at(-1)!.send(mock.snapshot);
  await expect(panel(page).getByText("Another conversation")).toBeVisible();
  await views.getByRole("tab", { name: "Terminal" }).click();
  await views.getByRole("tab", { name: "Conversation" }).click();
  await expect(panel(page).getByText("Another conversation")).toBeVisible();
  mock.snapshot = first;
  mock.sockets.at(-1)!.send(first);
  await expect(panel(page).getByText("Add a health check")).toBeVisible();
  await expect(action).toHaveAttribute("open", "");
});

// One sheet per scene, theme and pair of sizes, design on the left of each: what is opened to review.
test("contact sheets", async ({ browser }) => {
  test.skip(design === undefined || out === undefined, "only when comparing with the design");
  test.setTimeout(600_000);
  const page = await browser.newPage();
  const sheet = async (name: string, widths: number[], shown: number) => {
    const rows = widths
      .map((width) => `<div style="display:flex;gap:12px;margin-bottom:12px">${["design", "mi"].map((side) => `<img style="width:${shown}px;align-self:flex-start;border:1px solid red" src="${pathToFileURL(path.join(out!, `${name}-${width}-${side}.png`)).href}">`).join("")}</div>`)
      .join("");
    const html = path.join(out!, "sheet.html");
    writeFileSync(html, `<body style="margin:0;padding:8px;background:#888;width:max-content">${rows}</body>`);
    await page.goto(pathToFileURL(html).href);
    await page.screenshot({ path: path.join(out!, "sheets", `${name}-${widths[0]}.png`), fullPage: true });
  };
  mkdirSync(path.join(out!, "sheets"), { recursive: true });
  await page.setViewportSize({ width: 100, height: 100 });
  for (const scene of SCENES) {
    for (const theme of THEMES) {
      await sheet(`${scene}-${theme}`, [1440, 1200], 720);
      await sheet(`${scene}-${theme}`, [390, 360], 390);
    }
  }
});
