// Commands in Conversation: the session's own list, running one, the notice for a dialog one and
// following /clear to the new conversation.
import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { FIXED_ISO, mockApi, stubTerminalSocket, THEMES, type Theme } from "./fixtures";

const supported = { support: "supported" };
const LIST = [
  { name: "/clear", description: "Start a new conversation", runs: "composer" },
  { name: "/compact", description: "Summarize the conversation to free context", runs: "composer" },
  { name: "/config", description: "Open settings", runs: "terminal" },
  { name: "/cost", description: "Show usage and cost", runs: "terminal" },
  { name: "/changelog", description: "Write the release notes", runs: "composer" },
  { name: "/team:check", description: "Check the branch with the team's rules", runs: "composer" },
];

const panel = (page: Page) => page.getByRole("tabpanel", { name: "Conversation" });
const box = (page: Page) => panel(page).getByRole("textbox", { name: "Message" });
const commands = (page: Page) => panel(page).getByRole("listbox", { name: "Commands" });
const sendButton = (page: Page) => panel(page).getByRole("button", { name: "Send", exact: true });

interface Mock {
  sends: { text: string; conversationKey: string }[];
  // The hook reported a new session: every view gets its snapshot.
  move: (key: string) => void;
}

const snapshot = (conversationKey: string, events: object[]): string =>
  JSON.stringify({
    schemaVersion: 1,
    type: "snapshot",
    identity: { conversationKey, instanceId: "e2e-1", provider: "claude", sessionId: conversationKey, generation: "g1", epoch: conversationKey },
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
    events,
    before: null,
    after: { conversationKey, epoch: conversationKey, seq: 0 },
  });

const ready = (conversationKey: string) => ({
  conversationKey,
  timestamp: FIXED_ISO,
  source: "transcript",
  eventId: `m-${conversationKey}`,
  kind: "message",
  role: "assistant",
  phase: "final",
  text: "Ready when you are.",
});

async function open(page: Page, theme: Theme = "light"): Promise<Mock> {
  let socket: WebSocketRoute | undefined;
  const mock: Mock = { sends: [], move: (key) => socket!.send(snapshot(key, [])) };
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
  await page.route(
    (url) => url.pathname.startsWith("/api/instances/e2e-1/conversation/"),
    (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname.endsWith("/requests")) return route.fulfill({ json: [] });
      if (pathname.endsWith("/commands")) return route.fulfill({ json: LIST });
      mock.sends.push(route.request().postDataJSON());
      return route.fulfill({ json: { schemaVersion: 1, type: "receipt", actionId: "a1", state: "dispatched" } });
    },
  );
  await stubTerminalSocket(page);
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/conversation/"),
    (route) => {
      socket = route;
      route.send(snapshot("conv-1", [ready("conv-1")]));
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

test.describe("desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("lists what the session has and runs /compact from the box", async ({ page }) => {
    const mock = await open(page);
    await box(page).fill("/team:");
    await expect(commands(page).getByRole("option")).toHaveText([/\/team:check/]);
    await box(page).fill("/compact");
    await box(page).press("Enter");
    await box(page).press("Enter");
    await expect.poll(() => mock.sends.map((each) => each.text)).toEqual(["/compact"]);
  });

  test("says before running why a command stays in Terminal or is refused", async ({ page }) => {
    const mock = await open(page);
    for (const [draft, why] of [["/cost ", "opens a dialog"], ["!ls", "run in the shell"], ["/exit", "closes the agent"]]) {
      await box(page).fill(draft!);
      await expect(panel(page).getByText(why!, { exact: false })).toBeVisible();
      await expect(sendButton(page)).toBeDisabled();
      await box(page).press("Enter");
    }
    expect(mock.sends).toEqual([]);
  });

  test("follows /clear to the new conversation with what was typed meanwhile", async ({ page }) => {
    const mock = await open(page);
    await box(page).fill("/clear");
    await box(page).press("Enter");
    await box(page).press("Enter");
    await expect.poll(() => mock.sends.length).toBe(1);
    await box(page).fill("next task");
    mock.move("conv-2");
    await expect(panel(page).getByText("Ready when you are.")).toHaveCount(0);
    await expect(box(page)).toHaveValue("next task");
    await box(page).press("Enter");
    await expect.poll(() => mock.sends.at(-1)).toMatchObject({ text: "next task", conversationKey: "conv-2" });
    expect(mock.sends).toHaveLength(2);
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

      test("shows the list and the notice as designed", async ({ page }) => {
        await open(page, theme);
        await box(page).fill("/");
        await expect(commands(page).getByRole("option", { name: /\/team:check/ })).toBeAttached();
        await expect(panel(page)).toHaveScreenshot(`list-${size}-${theme}.png`);
        await box(page).fill("/cost ");
        await expect(panel(page)).toHaveScreenshot(`refused-${size}-${theme}.png`);
      });
    });
  }
}
