import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { CONVERSATION_CAPABILITY_NAMES } from "../../server/src/conversationContract";
import { FIXED_ISO, mockApi, stubTerminalSocket, THEMES, type Theme } from "./fixtures";

const TURN = new Date(Date.parse(FIXED_ISO) - 84_000).toISOString();
const SIZES = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];

const at = (seconds: number): string => new Date(Date.parse(FIXED_ISO) + seconds * 1000).toISOString();
const said = (eventId: string, seconds: number, role: "user" | "assistant", text: string) => ({
  conversationKey: "k",
  eventId,
  timestamp: at(seconds),
  source: "transcript",
  kind: "message",
  role,
  text,
  phase: "final",
});
const EVENTS = [
  said("u1", -90, "user", "Add a health check to the deploy script."),
  said("a1", -85, "assistant", "I will read the script first."),
];

const snapshotMessage = (status: string): string =>
  JSON.stringify({
    schemaVersion: 1,
    type: "snapshot",
    identity: { conversationKey: "k", instanceId: "e2e-1", provider: "claude", sessionId: "s", generation: "g", epoch: "e" },
    capabilities: {
      ...Object.fromEntries(CONVERSATION_CAPABILITY_NAMES.map((name) => [name, { support: "supported" }])),
      send: { support: "supported", delivery: "guarded-terminal" },
    },
    status,
    events: EVENTS,
    before: null,
    after: { conversationKey: "k", epoch: "e", seq: 1 },
  });

interface Mock {
  sockets: WebSocketRoute[];
  // The send bodies, in order.
  sends: { actionId: string; text: string }[];
  // While false, a new socket gets no snapshot.
  answers: boolean;
  // The state every send is answered with.
  reply: "queued" | "dispatched" | "failed";
}

async function openApp(page: Page, size: (typeof SIZES)[number], theme: Theme, status: "running" | "idle"): Promise<Mock> {
  const mock: Mock = { sockets: [], sends: [], answers: true, reply: status === "running" ? "queued" : "dispatched" };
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
        json: {
          "e2e-1": {
            state: status === "idle" ? "idle" : "working",
            updatedAt: FIXED_ISO,
            ...(status === "running" && { turnStartedAt: TURN }),
          },
        },
      }),
  );
  await page.route(
    (url) => url.pathname.startsWith("/api/instances/e2e-1/conversation"),
    async (route) => {
      const { pathname } = new URL(route.request().url());
      // Asked after a reconnection, for what MI still holds.
      if (pathname.includes("/receipts/")) {
        return route.fulfill({
          json: { schemaVersion: 1, type: "receipt", actionId: pathname.split("/").pop(), state: "queued" },
        });
      }
      if (!pathname.endsWith("/send")) return route.fulfill({ json: [] });
      const body = route.request().postDataJSON() as Mock["sends"][number];
      mock.sends.push(body);
      const error = mock.reply === "failed" ? { code: "internal", message: "MI could not type the message.", retryable: false } : undefined;
      return route.fulfill({
        json: { schemaVersion: 1, type: "receipt", actionId: body.actionId, state: mock.reply, ...(error && { error }) },
      });
    },
  );
  await stubTerminalSocket(page);
  await page.routeWebSocket(/\/ws\/conversation\//, (socket) => {
    mock.sockets.push(socket);
    if (mock.answers) socket.send(snapshotMessage(status));
  });
  await page.goto("/");
  // A phone opens on the list of sessions.
  if (size.width < 768) await page.getByRole("button", { name: /^api-gateway/ }).click();
  await page.evaluate(() => document.fonts.ready);
  return mock;
}

const panel = (page: Page) => page.getByRole("tabpanel", { name: "Conversation" });
const held = (page: Page) => panel(page).getByRole("list", { name: "Held messages" });

async function write(page: Page, text: string): Promise<void> {
  await panel(page).getByRole("textbox", { name: "Message" }).fill(text);
  await panel(page).getByRole("button", { name: "Send" }).click();
}

// The browser says the network is gone while the socket stays silent, and the new one answers nothing.
async function goOffline(page: Page, mock: Mock): Promise<void> {
  mock.answers = false;
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await expect(panel(page)).toContainText("Updating…");
}

test("queued and offline messages reach the agent in order when the connection returns", async ({ page }) => {
  const mock = await openApp(page, SIZES[0], "light", "running");
  await write(page, "Also log the status code.");
  await write(page, "Then run it once.");
  // Both answered: cutting a request in flight is another case.
  await expect(held(page).getByText("Queued")).toHaveCount(2);

  await goOffline(page, mock);
  await write(page, "Keep the output short.");
  await mock.sockets.at(-1)!.close();
  await write(page, "Tell me when it is done.");
  await expect(held(page).getByText("Waiting for connection")).toHaveCount(2);
  expect(mock.sends).toHaveLength(2);

  mock.answers = true;
  // The socket opened while offline was never answered: drop it, and the next one is.
  await mock.sockets.at(-1)!.close();
  await expect(held(page).getByText("Queued")).toHaveCount(4);
  expect(mock.sends.map((each) => each.text)).toEqual([
    "Also log the status code.",
    "Then run it once.",
    "Keep the output short.",
    "Tell me when it is done.",
  ]);

  for (const [index, sent] of mock.sends.entries()) {
    const event = said(`u${index + 2}`, 30 + index, "user", sent.text);
    mock.sockets.at(-1)!.send(JSON.stringify({ schemaVersion: 1, type: "event", epoch: "e", seq: index + 2, event }));
    mock.sockets.at(-1)!.send(
      JSON.stringify({ schemaVersion: 1, type: "receipt", actionId: sent.actionId, state: "confirmed", eventId: event.eventId }),
    );
  }
  await expect(held(page)).toHaveCount(0);
  await expect(panel(page).getByText("Tell me when it is done.")).toHaveCount(1);
});

for (const size of SIZES) {
  for (const theme of THEMES) {
    const shot = (name: string): string => `${name}-${size.width}-${theme}.png`;

    test(`queued and offline ${size.width} ${theme}`, async ({ page }) => {
      const mock = await openApp(page, size, theme, "running");
      await write(page, "Also log the status code.");
      await write(page, "Then run it once.");
      await expect(held(page).getByText("Queued")).toHaveCount(2);
      await expect(panel(page)).toHaveScreenshot(shot("queued"));
      await goOffline(page, mock);
      await mock.sockets.at(-1)!.close();
      await write(page, "Keep the output short.");
      await expect(panel(page)).toContainText("Reconnecting…");
      await expect(held(page)).toContainText("Waiting for connection");
      await expect(panel(page)).toHaveScreenshot(shot("offline"));
    });

    test(`failed ${size.width} ${theme}`, async ({ page }) => {
      const mock = await openApp(page, size, theme, "idle");
      mock.reply = "failed";
      await write(page, "Also log the status code.");
      await expect(panel(page).getByRole("button", { name: "Retry" })).toBeVisible();
      await expect(panel(page)).toHaveScreenshot(shot("failed"));
    });
  }
}
