import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { CONVERSATION_CAPABILITY_NAMES } from "../../server/src/conversationContract";
import { FIXED_ISO, mockApi, stubTerminalSocket, THEMES, type Theme } from "./fixtures";

const TURN = new Date(Date.parse(FIXED_ISO) - 84_000).toISOString();
const NEXT_TURN = new Date(Date.parse(FIXED_ISO) - 2_000).toISOString();
const SIZES = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];

const at = (seconds: number): string => new Date(Date.parse(FIXED_ISO) + seconds * 1000).toISOString();
const envelope = (eventId: string, seconds: number) => ({ conversationKey: "k", eventId, timestamp: at(seconds), source: "transcript" });
const EVENTS = [
  { ...envelope("u1", -90), kind: "message", role: "user", text: "Add a health check to the deploy script.", phase: "final" },
  { ...envelope("a1", -85), kind: "message", role: "assistant", text: "I will read the script first.", phase: "final" },
  {
    ...envelope("p1", -80),
    kind: "plan",
    itemId: "plan",
    items: [
      { text: "Read the deploy script", state: "completed" },
      { text: "Add the health check", state: "in_progress" },
      { text: "Run it once", state: "pending" },
    ],
  },
];

const snapshotMessage = (instanceId: string, status: string, events: unknown[]): string =>
  JSON.stringify({
    schemaVersion: 1,
    type: "snapshot",
    identity: { conversationKey: "k", instanceId, provider: "claude", sessionId: "s", generation: "g", epoch: "e" },
    capabilities: {
      ...Object.fromEntries(CONVERSATION_CAPABILITY_NAMES.map((name) => [name, { support: "supported" }])),
      send: { support: "supported", delivery: "guarded-terminal" },
    },
    status,
    events,
    before: null,
    after: { conversationKey: "k", epoch: "e", seq: 1 },
  });

interface Mock {
  sockets: WebSocketRoute[];
  // The send bodies, in order.
  sends: { text: string }[];
  // What the agent-states feed says of the open instance.
  turn: string | null;
  // While false, a new socket gets no snapshot.
  answers: boolean;
}

async function openApp(page: Page, size: (typeof SIZES)[number], theme: Theme, setup: Partial<Mock> = {}, status = "running", events: unknown[] = EVENTS): Promise<Mock> {
  const mock: Mock = { sockets: [], sends: [], turn: TURN, answers: true, ...setup };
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
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          "e2e-1": { state: mock.turn === null ? "idle" : "working", updatedAt: FIXED_ISO, ...(mock.turn !== null && { turnStartedAt: mock.turn }) },
        }),
      }),
  );
  await page.route(
    (url) => url.pathname.startsWith("/api/instances/e2e-1/conversation"),
    async (route) => {
      const { pathname } = new URL(route.request().url());
      const receipt = (state: string) => ({ schemaVersion: 1, type: "receipt", actionId: "action-000001", state });
      if (pathname.endsWith("/stop")) return route.fulfill({ json: receipt("confirmed") });
      if (pathname.endsWith("/send")) {
        mock.sends.push(route.request().postDataJSON() as { text: string });
        return route.fulfill({ json: receipt("dispatched") });
      }
      return route.fulfill({ json: [] });
    },
  );
  await stubTerminalSocket(page);
  await page.routeWebSocket(/\/ws\/conversation\//, (socket) => {
    mock.sockets.push(socket);
    if (mock.answers) socket.send(snapshotMessage("e2e-1", status, events));
  });
  await page.goto("/");
  // A phone opens on the list of sessions.
  if (size.width < 768) await page.getByRole("button", { name: /^api-gateway/ }).click();
  await page.evaluate(() => document.fonts.ready);
  return mock;
}

const panel = (page: Page) => page.getByRole("tabpanel", { name: "Conversation" });

test("Working, Stop, Interrupted, Continue, then a drop it recovers from", async ({ page }) => {
  const mock = await openApp(page, SIZES[0], "light");
  await expect(panel(page)).toContainText("Working1m 24s");
  await panel(page).getByRole("button", { name: "Stop" }).click();
  await expect(panel(page)).toContainText("Interrupted1/3 steps done");
  await panel(page).getByRole("button", { name: "Continue" }).click();
  await expect(panel(page)).toContainText("Waiting for the new turn to start.");
  expect(mock.sends.map((each) => each.text)).toEqual(["Continue from where you were interrupted, with the same context."]);
  mock.turn = NEXT_TURN;
  await expect(panel(page)).toContainText("Working0m 2s");

  mock.answers = false;
  await mock.sockets.at(-1)!.close();
  await expect(panel(page)).toContainText("Reconnecting…");
  await expect(panel(page)).toContainText("I will read the script first.");
  mock.answers = true;
  await expect(panel(page)).not.toContainText("Reconnecting…");
});

for (const size of SIZES) {
  for (const theme of THEMES) {
    const shot = (name: string): string => `${name}-${size.width}-${theme}.png`;

    test(`working and interrupted ${size.width} ${theme}`, async ({ page }) => {
      await openApp(page, size, theme);
      await expect(panel(page)).toContainText("Working1m 24s");
      await expect(panel(page)).toHaveScreenshot(shot("working"));
      await panel(page).getByRole("button", { name: "Stop" }).click();
      await expect(panel(page)).toContainText("Interrupted1/3 steps done");
      await expect(panel(page)).toHaveScreenshot(shot("interrupted"));
    });

    test(`empty ${size.width} ${theme}`, async ({ page }) => {
      await openApp(page, size, theme, { turn: null }, "idle", []);
      await expect(panel(page)).toContainText("New conversation");
      await expect(panel(page)).toHaveScreenshot(shot("empty"));
    });

    test(`loading and reconnecting ${size.width} ${theme}`, async ({ page }) => {
      const mock = await openApp(page, size, theme, { answers: false });
      await expect(panel(page)).toContainText("Loading conversation");
      await expect(panel(page)).toHaveScreenshot(shot("loading"));
      mock.sockets.at(-1)!.send(snapshotMessage("e2e-1", "running", EVENTS));
      await expect(panel(page)).toContainText("Working");
      await mock.sockets.at(-1)!.close();
      await expect(panel(page)).toContainText("Reconnecting…");
      await expect(panel(page)).toHaveScreenshot(shot("reconnecting"));
    });
  }
}
