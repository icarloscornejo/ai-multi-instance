// /model, /resume, /permissions and /config opened inside Conversation.
import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { FIXED_ISO, mockApi, stubTerminalSocket, THEMES, type Theme } from "./fixtures";

const PNG: Buffer = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
  "base64",
);
const OTHER = "22222222-2222-4222-8222-222222222222";
const supported = { support: "supported" };

interface Mock {
  sends: string[];
  model: string;
  // Puts the tab on another conversation, as the live stream does after a move.
  move: (conversationKey: string, text: string) => void;
}

const panel = (page: Page) => page.getByRole("tabpanel", { name: "Conversation" });
const box = (page: Page) => panel(page).getByRole("textbox", { name: "Message" });
const attached = (page: Page) => panel(page).getByRole("list", { name: "Attached images" }).getByRole("listitem");
const opened = (page: Page, name: string) => panel(page).getByRole("group", { name });

const snapshot = (instanceId: string, conversationKey: string, text: string): string =>
  JSON.stringify({
    schemaVersion: 1,
    type: "snapshot",
    identity: { conversationKey, instanceId, provider: "claude", sessionId: instanceId, generation: "g1", epoch: conversationKey },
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
    status: "idle",
    events: [{ conversationKey, timestamp: FIXED_ISO, source: "transcript", eventId: "m1", kind: "message", role: "assistant", phase: "final", text }],
    before: null,
    after: { conversationKey, epoch: conversationKey, seq: 0 },
  });

const PANELS: Record<string, (mock: Mock) => object> = {
  model: (mock) => ({
    present: mock.model,
    options: ["Opus", "Fable", "Sonnet", "Haiku"].map((label) => ({
      label,
      line: `/config model=${label.toLowerCase()}`,
      ...(mock.model.startsWith(label) && { current: true }),
    })),
  }),
  resume: () => ({
    options: [
      { label: "Rate limiter for the gateway", line: "/resume 11111111-1111-4111-8111-111111111111", current: true },
      { label: "Header fix", line: `/resume ${OTHER}` },
    ],
  }),
  permissions: () => ({
    present: "accept-edits",
    facts: [
      { group: "Allow", label: "Bash(npm test:*)", value: "", file: ".claude/settings.json" },
      { group: "Deny", label: "Read(.env)", value: "", file: "settings.json" },
    ],
  }),
};

async function open(page: Page, theme: Theme = "light"): Promise<Mock> {
  let socket: WebSocketRoute | undefined;
  let instanceId = "";
  const mock: Mock = { sends: [], model: "Sonnet 5.6", move: (key, text) => socket!.send(snapshot(instanceId, key, text)) };
  await page.addInitScript((chosen) => {
    localStorage.setItem("ccdash.theme", chosen);
    localStorage.setItem("ccdash.defaultView", "conversation");
  }, theme);
  await page.clock.setFixedTime(FIXED_ISO);
  await mockApi(page, "app");
  await page.route(
    (url) => url.pathname === "/api/instances/agent-states",
    (route) => route.fulfill({ json: { "e2e-1": { state: "idle", updatedAt: FIXED_ISO } } }),
  );
  await page.route("**/api/pasted-images", (route) => route.fulfill({ json: { path: "/tmp/pasted/1.png" } }));
  await page.route(
    (url) => /^\/api\/instances\/[\w-]+\/conversation\//.test(url.pathname),
    (route) => {
      const path: string = new URL(route.request().url()).pathname;
      if (path.endsWith("/requests")) return route.fulfill({ json: [] });
      if (path.endsWith("/commands")) return route.fulfill({ status: 404, json: {} });
      const name: string | undefined = /\/commands\/(\w+)$/.exec(path)?.[1];
      if (name !== undefined) return route.fulfill({ json: { conversationKey: "conv", ...PANELS[name]!(mock) } });
      const body = route.request().postDataJSON() as { text: string; actionId: string };
      mock.sends.push(body.text);
      if (body.text === "/config model=opus") mock.model = "Opus 5.6";
      const resumed: boolean = body.text.startsWith("/resume ");
      if (resumed) mock.move("conv-other", "This is the header fix.");
      return route.fulfill({ json: { schemaVersion: 1, type: "receipt", actionId: body.actionId, state: resumed ? "confirmed" : "dispatched" } });
    },
  );
  await stubTerminalSocket(page);
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/conversation/"),
    (route) => {
      socket = route;
      instanceId = new URL(route.url()).pathname.split("/")[3]!;
      route.send(snapshot(instanceId, "conv-first", "Ready when you are."));
    },
  );
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  const row = page.getByRole("button", { name: /api-gateway/ }).first();
  await expect(panel(page).or(row).first()).toBeVisible();
  if (!(await panel(page).isVisible())) await row.click();
  await expect(box(page)).toBeVisible();
  return mock;
}

async function ask(page: Page, command: string): Promise<void> {
  await box(page).fill(command);
  // The command list is closed first; the button, because Enter adds a line on touch.
  await box(page).press("Escape");
  await panel(page).getByRole("button", { name: "Send", exact: true }).click();
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("a model is chosen in the tab and claimed only once it is the present one", async ({ page }) => {
    const mock = await open(page);
    await ask(page, "/model");
    const models = opened(page, "Model");
    await expect(models.getByRole("button", { name: /Sonnet/ })).toBeDisabled();
    await models.getByRole("button", { name: "Opus" }).click();
    await page.clock.runFor(2000);
    await expect(models.getByText("Now using Opus.")).toBeVisible();
    expect(mock.sends).toEqual(["/config model=opus"]);
  });

  test("leaving a panel halfway types nothing", async ({ page }) => {
    const mock = await open(page);
    await ask(page, "/resume");
    await expect(opened(page, "Resume a conversation")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(opened(page, "Resume a conversation")).toHaveCount(0);
    await expect(box(page)).toBeFocused();
    expect(mock.sends).toEqual([]);
  });

  test("resuming moves the tab, and an attached image stays with the conversation it was for", async ({ page }) => {
    const mock = await open(page);
    const chooser = page.waitForEvent("filechooser");
    await panel(page).getByRole("button", { name: "Attach" }).click();
    await (await chooser).setFiles({ name: "shot.png", mimeType: "image/png", buffer: PNG });
    await ask(page, "/resume");
    await opened(page, "Resume a conversation").getByRole("button", { name: "Header fix" }).click();
    await expect(panel(page).getByText("This is the header fix.")).toBeVisible();
    expect(mock.sends).toEqual([`/resume ${OTHER}`]);
    await expect(attached(page)).toHaveCount(0);
    mock.move("conv-first", "Ready when you are.");
    await expect(attached(page)).toHaveCount(1);
  });
});

const SCREENS = [
  { size: "desktop", use: { viewport: { width: 1440, height: 900 } } },
  { size: "phone", use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
];

for (const { size, use } of SCREENS) {
  for (const theme of THEMES) {
    test.describe(`${size} ${theme}`, () => {
      test.use(use);

      test("shows the models and the permissions", async ({ page }) => {
        await open(page, theme);
        await ask(page, "/model");
        await expect(opened(page, "Model").getByRole("button", { name: "Opus" })).toBeVisible();
        await expect(panel(page)).toHaveScreenshot(`model-${size}-${theme}.png`);
        await opened(page, "Model").getByRole("button", { name: "Close" }).click();
        await ask(page, "/permissions");
        await expect(opened(page, "Permissions").getByText("Read(.env)")).toBeVisible();
        await expect(panel(page)).toHaveScreenshot(`permissions-${size}-${theme}.png`);
      });
    });
  }
}
