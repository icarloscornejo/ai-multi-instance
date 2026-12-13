import { expect, test, type Locator, type Page, type WebSocketRoute } from "@playwright/test";
import { FIXED_ISO, THEMES, mockApi, type Theme } from "./fixtures";

const NOT_SENT = "Not sent: input typed while reconnecting.";

interface Bridge {
  socket: WebSocketRoute;
  instanceId: string;
  greeted: boolean;
  // Pings waiting for release(). Before the greeting they merge into one, as server/src/attachBuffer.ts does.
  owed: number;
}

interface Server {
  bridges: Bridge[];
  inputs: string[];
  // false: pings are kept until release(), like a server still attaching or a mute socket.
  answering: boolean;
  release: () => void;
  opens: (instanceId?: string) => number;
  last: (instanceId?: string) => Bridge;
}

function pong(bridge: Bridge): void {
  if (!bridge.greeted) {
    bridge.greeted = true;
    bridge.socket.send("$ npm test\r\n");
  }
  bridge.socket.send(Buffer.alloc(0));
}

async function stubServer(page: Page): Promise<Server> {
  const server: Server = {
    bridges: [],
    inputs: [],
    answering: true,
    release: () => {
      for (const bridge of server.bridges) {
        for (; bridge.owed > 0; bridge.owed--) pong(bridge);
      }
    },
    opens: (instanceId = "e2e-1") => server.bridges.filter((bridge) => bridge.instanceId === instanceId).length,
    last: (instanceId = "e2e-1") => server.bridges.filter((bridge) => bridge.instanceId === instanceId).at(-1) as Bridge,
  };
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/"),
    (socket) => {
      const bridge: Bridge = { socket, instanceId: new URL(socket.url()).pathname.split("/").pop() ?? "", greeted: false, owed: 0 };
      server.bridges.push(bridge);
      socket.onMessage((message) => {
        const frame = JSON.parse(String(message)) as { type: string; data?: string };
        // xterm's focus reports are not keys.
        if (frame.type === "input" && !/^\x1b\[[IO]$/.test(frame.data ?? "")) server.inputs.push(frame.data ?? "");
        if (frame.type !== "ping") return;
        if (server.answering) pong(bridge);
        else bridge.owed = bridge.greeted ? bridge.owed + 1 : 1;
      });
    },
  );
  return server;
}

interface Options {
  width?: number;
  theme?: Theme;
  answering?: boolean;
}

async function openTerminal(page: Page, { width = 1440, theme = "light" as Theme, answering = true }: Options = {}): Promise<Server> {
  await page.setViewportSize({ width, height: width > 767 ? 900 : 844 });
  await page.clock.install({ time: new Date(FIXED_ISO) });
  await page.addInitScript((stored: string) => localStorage.setItem("ccdash.theme", stored), theme);
  await mockApi(page, "app");
  const server = await stubServer(page);
  server.answering = answering;
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  if (width <= 767) await page.getByText("api-gateway").first().click();
  await expect.poll(() => server.opens()).toBe(1);
  if (answering) await expect(screenText(page)).toContainText("npm test");
  return server;
}

const screenText = (page: Page): Locator => page.locator(".xterm:visible .xterm-rows, .xterm:visible .xterm-screen").first();
const compact = (page: Page): Locator => page.getByTestId("reconnect-indicator").filter({ visible: true });
const overlay = (page: Page): Locator => page.getByText("Session disconnected").filter({ visible: true });
const notice = (page: Page): Locator => page.getByText(NOT_SENT).filter({ visible: true });

async function setVisibility(page: Page, state: "hidden" | "visible"): Promise<void> {
  await page.evaluate((next: string) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => next });
    document.dispatchEvent(new Event("visibilitychange"));
    if (next === "visible") {
      window.dispatchEvent(new Event("pageshow"));
      window.dispatchEvent(new Event("focus"));
    }
  }, state);
}

async function type(page: Page, key: string): Promise<void> {
  await page.locator(".xterm:visible .xterm-helper-textarea").focus();
  await page.keyboard.press(key);
}

async function expectQuiet(page: Page): Promise<void> {
  await expect(compact(page)).toHaveCount(0);
  await expect(overlay(page)).toHaveCount(0);
}

// The DOM renderer, so the painted text can be read.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
      return kind === "webgl2" ? null : (original as (...args: unknown[]) => unknown).call(this, kind, ...rest);
    } as typeof original;
  });
});

test("a healthy return opens no socket, shows nothing and delivers keys typed during the probe once", async ({ page }) => {
  const server = await openTerminal(page);
  await setVisibility(page, "hidden");
  await page.clock.runFor(10_000);
  server.answering = false;
  await setVisibility(page, "visible");
  await expect.poll(() => server.last().owed).toBe(1);
  await type(page, "y");
  expect(server.inputs).toEqual([]);
  server.answering = true;
  server.release();
  await expect.poll(() => server.inputs).toEqual(["y"]);
  await page.clock.runFor(10_000);
  expect(server.opens()).toBe(1);
  expect(server.inputs).toEqual(["y"]);
  await expectQuiet(page);
  await expect(notice(page)).toHaveCount(0);
});

test("a mute socket is replaced once after the return, with the screen still painted", async ({ page }) => {
  const server = await openTerminal(page);
  await setVisibility(page, "hidden");
  server.answering = false;
  await setVisibility(page, "visible");
  await expect.poll(() => server.last().owed).toBe(1);
  await page.clock.runFor(1_000);
  expect(server.opens()).toBe(1);
  await page.clock.runFor(1_000);
  await expect.poll(() => server.opens()).toBe(2);
  await expect(screenText(page)).toContainText("npm test");
  await expectQuiet(page);
});

test("a dropped bridge reconnects at once; nothing shows for 3 s, then the indicator, then the overlay", async ({ page }) => {
  const server = await openTerminal(page);
  server.answering = false;
  await server.last().socket.close({ code: 1012 });
  await expect.poll(() => server.opens()).toBe(2);
  await page.clock.runFor(2_500);
  await expectQuiet(page);
  await expect(screenText(page)).toContainText("npm test");
  await page.clock.runFor(1_000);
  await expect(compact(page)).toHaveText("Reconnecting...");
  await expect(overlay(page)).toHaveCount(0);
  await page.clock.runFor(5_000);
  await expect(overlay(page)).toBeVisible();
  server.answering = true;
  server.release();
  await expect(overlay(page)).toHaveCount(0);
  await expect(compact(page)).toHaveCount(0);
});

// A server that answers and exits at once must not restart the indicator clock on every pong.
test("bridges that drop right after their pong still reach the indicator and the overlay", async ({ page }) => {
  const server = await openTerminal(page);
  let opens = 1;
  for (const delayMs of [0, 250, 500, 1_000, 2_000]) {
    await server.last().socket.close({ code: 1012 });
    await page.clock.runFor(delayMs + 100);
    opens += 1;
    await expect.poll(() => server.opens()).toBe(opens);
  }
  server.answering = false;
  await server.last().socket.close({ code: 1012 });
  await expect(compact(page)).toBeVisible();
  await page.clock.runFor(5_000);
  await expect(overlay(page)).toBeVisible();
});

test("the log records the socket events of a drop", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("ccdash.connectionLog.enabled", "1"));
  const server = await openTerminal(page);
  await type(page, "q");
  await server.last().socket.close({ code: 1012, reason: "restarting" });
  await expect.poll(() => server.opens()).toBe(2);
  await page.getByRole("button", { name: "Settings" }).first().click();
  const entries: Locator = page.getByRole("region", { name: "Connection log" }).locator("pre");
  await expect(entries).toContainText("e2e-1 close 1012 restarting");
  await expect(entries).toContainText("e2e-1 retry in 0 ms");
  await expect(entries).toContainText("e2e-1 first frame");
  await expect(entries).not.toContainText("npm test");
});

test("a fatal close shows at once and is never retried", async ({ page }) => {
  const server = await openTerminal(page);
  await server.last().socket.close({ code: 4004, reason: "Unknown instance" });
  await expect(overlay(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "Reconnect now" })).toHaveCount(0);
  await setVisibility(page, "hidden");
  await setVisibility(page, "visible");
  await page.clock.runFor(60_000);
  expect(server.opens()).toBe(1);
});

test("a hidden terminal reconnects only when shown", async ({ page }) => {
  const server = await openTerminal(page);
  await page.getByTitle("web-app (double-click to rename)").click();
  await expect.poll(() => server.opens("e2e-2")).toBe(1);
  await server.last("e2e-1").socket.close({ code: 1012 });
  await page.clock.runFor(10_000);
  expect(server.opens("e2e-1")).toBe(1);
  await page.getByTitle("api-gateway (double-click to rename)").click();
  await expect.poll(() => server.opens("e2e-1")).toBe(2);
  await expectQuiet(page);
});

test("stale input is dropped, shown as not sent and never replayed", async ({ page }) => {
  const server = await openTerminal(page);
  server.answering = false;
  await server.last().socket.close({ code: 1012 });
  await expect.poll(() => server.opens()).toBe(2);
  await type(page, "a");
  await type(page, "Enter");
  await page.clock.runFor(5_500);
  await expect(notice(page)).toBeVisible();
  server.answering = true;
  server.release();
  await page.clock.runFor(2_000);
  expect(server.inputs).toEqual([]);
  await type(page, "b");
  await expect.poll(() => server.inputs).toEqual(["b"]);
  await page.clock.runFor(6_000);
  await expect(notice(page)).toHaveCount(0);
});

test("a key bar press during recovery is delivered once", async ({ page }) => {
  const server = await openTerminal(page, { width: 390 });
  server.answering = false;
  await server.last().socket.close({ code: 1012 });
  await expect.poll(() => server.opens()).toBe(2);
  await page.getByRole("button", { name: "Esc" }).filter({ visible: true }).first().click();
  expect(server.inputs).toEqual([]);
  server.answering = true;
  server.release();
  await expect.poll(() => server.inputs).toEqual(["\x1b"]);
});

test("a wait that ran out while hidden is not shown on return", async ({ page }) => {
  const server = await openTerminal(page);
  server.answering = false;
  await server.last().socket.close({ code: 1012 });
  await expect.poll(() => server.opens()).toBe(2);
  await setVisibility(page, "hidden");
  await page.clock.runFor(10_000);
  await setVisibility(page, "visible");
  await expectQuiet(page);
  await page.clock.runFor(2_500);
  await expectQuiet(page);
});

test("Session actions Ctrl+C during recovery is delivered once", async ({ page }) => {
  const server = await openTerminal(page, { width: 390 });
  server.answering = false;
  await server.last().socket.close({ code: 1012 });
  await expect.poll(() => server.opens()).toBe(2);
  await page.getByRole("button", { name: "Session actions" }).filter({ visible: true }).click();
  await page.getByRole("button", { name: "Send Ctrl+C" }).click();
  expect(server.inputs).toEqual([]);
  server.answering = true;
  server.release();
  await expect.poll(() => server.inputs).toEqual(["\x03"]);
});

test("a quick answer during recovery is refused, not held", async ({ page }) => {
  const server = await openTerminal(page);
  const snapshot = { question: { text: "Keep it?", options: [{ label: "Keep", text: "keep" }] } };
  await page.route("**/session-data", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify({ snapshot, stale: false, updatedAt: FIXED_ISO }) }),
  );
  await page.clock.runFor(10_000);
  const answer: Locator = page.getByRole("button", { name: "Keep", exact: true });
  await expect(answer).toBeEnabled();
  server.answering = false;
  await server.last().socket.close({ code: 1012 });
  await expect.poll(() => server.opens()).toBe(2);
  await answer.click();
  await expect(page.getByText("Nothing was sent: the terminal is not connected.")).toBeVisible();
  server.answering = true;
  server.release();
  await page.clock.runFor(2_000);
  expect(server.inputs).toEqual([]);
});

test("an attach still in flight is left alone on return, and replaced once when it is old", async ({ page }) => {
  const server = await openTerminal(page, { answering: false });
  await setVisibility(page, "hidden");
  await setVisibility(page, "visible");
  await page.clock.runFor(2_000);
  expect(server.opens()).toBe(1);
  await setVisibility(page, "hidden");
  await page.clock.runFor(10_000);
  await setVisibility(page, "visible");
  await expect.poll(() => server.opens()).toBe(2);
  await page.clock.runFor(1_000);
  expect(server.opens()).toBe(2);
});

test("the terminal fonts are requested while the API is still loading", async ({ page }) => {
  await mockApi(page, "app");
  await page.route(
    (url) => url.pathname === "/api/config" || url.pathname === "/api/instances",
    () => {},
  );
  const fonts: Set<string> = new Set();
  page.on("request", (request) => {
    const match = /jetbrains-mono-latin-(400|600)-normal/.exec(request.url());
    if (match !== null) fonts.add(match[1]);
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect.poll(() => [...fonts].sort()).toEqual(["400", "600"]);
});

for (const width of [390, 1440]) {
  for (const theme of THEMES) {
    test(`the connection log is opt-in and lists events at ${width} ${theme}`, async ({ page }) => {
      const server = await openTerminal(page, { width, theme });
      if (width <= 767) await page.goBack();
      const settings: Locator =
        width <= 767 ? page.getByTitle("Settings") : page.getByRole("button", { name: "Settings" }).first();
      await settings.click();
      const section: Locator = page.getByRole("region", { name: "Connection log" });
      const toggle: Locator = section.getByRole("checkbox");
      await expect(toggle).not.toBeChecked();
      await toggle.check();
      await setVisibility(page, "hidden");
      await setVisibility(page, "visible");
      await section.getByRole("button", { name: "Refresh" }).click();
      await expect(section.locator("pre")).toContainText("page hidden");
      await expect(section.locator("pre")).toContainText("page visible");
      expect(server.opens()).toBe(1);
      await section.getByRole("button", { name: "Clear" }).click();
      await section.scrollIntoViewIfNeeded();
      await expect(section).toHaveScreenshot(`connection-log-${width}-${theme}.png`);
    });
  }
}
