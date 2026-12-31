// The ring around the message box: only while the session works, without moving anything.
import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { CONVERSATION_CAPABILITY_NAMES } from "../../server/src/conversationContract";
import { FIXED_ISO, mockApi, stubTerminalSocket } from "./fixtures";

interface Mock {
  // What the agent-states feed says of the first session.
  state: "working" | "waiting" | "idle";
  wait?: "pending";
  status: string;
  socket?: WebSocketRoute;
}

const snapshot = (instanceId: string, status: string): string =>
  JSON.stringify({
    schemaVersion: 1,
    type: "snapshot",
    identity: { conversationKey: instanceId, instanceId, provider: "claude", sessionId: "s", generation: "g", epoch: "e" },
    capabilities: {
      ...Object.fromEntries(CONVERSATION_CAPABILITY_NAMES.map((name) => [name, { support: "supported" }])),
      send: { support: "supported", delivery: "guarded-terminal" },
    },
    status,
    events: [{ conversationKey: instanceId, eventId: "u1", timestamp: FIXED_ISO, source: "transcript", kind: "message", role: "user", phase: "final", text: "Run the tests." }],
    before: null,
    after: { conversationKey: instanceId, epoch: "e", seq: 1 },
  });

async function open(page: Page, stored: Record<string, string> = {}): Promise<Mock> {
  const mock: Mock = { state: "working", status: "running" };
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(
    (seed) => {
      for (const [key, value] of Object.entries(seed)) localStorage.setItem(key, value);
    },
    { "ccdash.defaultView": "conversation", ...stored },
  );
  await mockApi(page, "app");
  await page.route(
    (url) => url.pathname === "/api/instances/agent-states",
    (route) =>
      route.fulfill({
        json: {
          "e2e-1": { state: mock.state, updatedAt: FIXED_ISO, ...(mock.state !== "idle" && { turnStartedAt: FIXED_ISO }), ...(mock.wait && { wait: mock.wait }) },
          "e2e-2": { state: "idle", updatedAt: FIXED_ISO },
        },
      }),
  );
  await page.route(
    (url) => /^\/api\/instances\/[\w-]+\/conversation\//.test(url.pathname),
    (route) =>
      route.fulfill({
        json: new URL(route.request().url()).pathname.endsWith("/stop")
          ? { schemaVersion: 1, type: "receipt", actionId: "action-000001", state: "confirmed" }
          : [],
      }),
  );
  await stubTerminalSocket(page);
  await page.routeWebSocket(/\/ws\/conversation\//, (socket) => {
    const instanceId: string = new URL(socket.url()).pathname.split("/")[3]!;
    if (instanceId === "e2e-1") mock.socket = socket;
    socket.send(snapshot(instanceId, instanceId === "e2e-1" ? mock.status : "idle"));
  });
  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
  return mock;
}

const ring = (page: Page) => page.locator(".ui-working");
const messageBox = (page: Page) => page.getByRole("textbox", { name: "Message" }).locator("..");

// Both sources, like the real app: the socket and the agent-states poll.
function move(mock: Mock, state: Mock["state"], status: string, wait?: "pending"): void {
  Object.assign(mock, { state, status, wait });
  mock.socket!.send(snapshot("e2e-1", status));
}

for (const size of ["70", "100", "120"]) {
  test(`the ring follows the session and never moves the box, at ${size}% text`, async ({ page }) => {
    const mock = await open(page, { "ccdash.conversationSize": size });
    await expect(ring(page)).toBeVisible();
    const working = await messageBox(page).boundingBox();
    const around = (await ring(page).boundingBox())!;
    for (const edge of ["x", "y", "width", "height"] as const) expect(Math.abs(around[edge] - working![edge])).toBeLessThanOrEqual(1);

    move(mock, "waiting", "waiting", "pending");
    await expect(ring(page)).toHaveCount(0);
    expect(await messageBox(page).boundingBox()).toEqual(working);

    move(mock, "working", "running");
    await expect(ring(page)).toBeVisible();
    await page.getByRole("button", { name: "Stop" }).click();
    await expect(ring(page)).toHaveCount(0);
  });
}

test("an idle session shows no ring while another one works", async ({ page }) => {
  await open(page);
  await expect(ring(page)).toBeVisible();
  await page.getByRole("button", { name: /^web-app/ }).click();
  await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
  await expect(ring(page)).toHaveCount(0);
  await page.getByRole("button", { name: /^api-gateway/ }).click();
  await expect(ring(page)).toBeVisible();
});

// The colours the ring is painted with, and how many animations move it.
const paint = (page: Page) =>
  ring(page).evaluate((element) => {
    const probe = document.body.appendChild(document.createElement("span"));
    probe.style.color = "var(--color-status-ok)";
    const themed = getComputedStyle(probe).color;
    probe.remove();
    const gradient = getComputedStyle(element).backgroundImage.split("conic-gradient")[1] ?? "";
    return { themed, colours: [...new Set(gradient.match(/rgba?\([^)]*\)/g))], running: element.getAnimations().length };
  });

for (const theme of ["light", "dark", "moon-haze", "snow-country"]) {
  test(`${theme}: the theme's colour, moving unless motion is reduced`, async ({ page }) => {
    await open(page, { "ccdash.theme": theme });
    await expect(ring(page)).toBeVisible();
    const moving = await paint(page);
    expect(moving.colours).toContain(moving.themed);
    expect(moving.running).toBe(1);

    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect.poll(async () => (await paint(page)).running).toBe(0);
    expect((await paint(page)).colours).toEqual([moving.themed]);
  });
}
