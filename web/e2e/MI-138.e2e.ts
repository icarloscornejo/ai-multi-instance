// The phone: one row that hides while reading, a one line message box and your messages at the right.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page, type WebSocketRoute } from "@playwright/test";
import { FIXED_ISO, INSTANCES, mockApi, stubTerminalSocket } from "./fixtures";

const KEY = "conv-1";
const THEMES = ["light", "dark", "snow-country"] as const;
const ENVELOPE = { conversationKey: KEY, timestamp: FIXED_ISO, source: "transcript" };

const message = (eventId: string, role: "user" | "assistant", text: string): object => ({ ...ENVELOPE, eventId, kind: "message", role, phase: "final", text });
const OWN: object = message("own", "user", `Look at ${"unbroken".repeat(30)}\n\n\`\`\`\nconst wide = "${"x".repeat(150)}";\n\`\`\``);
const ESSAY: object = message(
  "essay",
  "assistant",
  Array.from({ length: 60 }, (_, index) => `Paragraph ${index + 1}, long enough to wrap onto a second line in the narrow column of a phone.`).join("\n\n"),
);

interface Options {
  width?: number;
  height?: number;
  theme?: (typeof THEMES)[number];
  events?: object[];
  parent?: boolean;
  stored?: Record<string, string>;
}

async function open(page: Page, options: Options = {}) {
  const { width = 390, height = 844, theme = "light", events = [OWN, ESSAY], stored = {} } = options;
  await page.setViewportSize({ width, height });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript(
    (seed) => {
      if (sessionStorage.getItem("seeded") !== null) return;
      sessionStorage.setItem("seeded", "1");
      for (const [key, value] of Object.entries(seed)) localStorage.setItem(key, value);
    },
    { "ccdash.theme": theme, "ccdash.defaultView": "conversation", ...stored },
  );
  await mockApi(page, "app");
  if (options.parent === true) {
    // The first session is a child of the second, opened full, so the menu and Details act on a child.
    await page.route(
      (url) => url.pathname === "/api/instances",
      (route) => route.fulfill({ json: INSTANCES.map((one) => (one.id === "e2e-1" ? { ...one, parentId: "e2e-2" } : one)) }),
    );
  }
  await page.route(
    (url) => url.pathname === "/api/instances/agent-states",
    (route) => route.fulfill({ json: { "e2e-1": { state: "idle", updatedAt: FIXED_ISO } } }),
  );
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/") && request.method() !== "GET") writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  await page.route(
    (url) => /^\/api\/instances\/[\w-]+\/(conversation\/|detach)/.test(url.pathname),
    (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname.endsWith("/requests")) return route.fulfill({ json: [] });
      return route.fulfill({ status: 404, json: {} });
    },
  );
  await stubTerminalSocket(page);
  const typed: string[] = [];
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/terminal/"),
    (socket) => {
      socket.onMessage((data) => {
        const frame = JSON.parse(String(data)) as { type: string; data?: string };
        if (frame.type === "input") typed.push(frame.data!);
        if (frame.type === "ping") socket.send(Buffer.alloc(0));
      });
    },
  );
  const sockets = new Map<string, WebSocketRoute>();
  let seq = 0;
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/conversation/"),
    (route) => {
      const instanceId: string = new URL(route.url()).pathname.split("/")[3]!;
      sockets.set(instanceId, route);
      const supported = { support: "supported" };
      route.send(
        JSON.stringify({
          schemaVersion: 1,
          type: "snapshot",
          identity: { conversationKey: KEY, instanceId, provider: "claude", sessionId: instanceId, generation: "g1", epoch: "e1" },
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
          after: { conversationKey: KEY, epoch: "e1", seq: 0 },
        }),
      );
    },
  );
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  if (width <= 767) await page.getByRole("button", { name: /api-gateway/ }).first().click();
  await expect(log(page)).toBeVisible();
  return {
    writes,
    typed,
    push: (event: object): void => sockets.get("e2e-1")!.send(JSON.stringify({ schemaVersion: 1, type: "event", epoch: "e1", seq: (seq += 1), event })),
  };
}

const row = (page: Page): Locator => page.locator("header[data-phone-row]");
const log = (page: Page): Locator => page.getByRole("log", { name: "Messages" });
const input = (page: Page): Locator => page.getByRole("textbox", { name: "Message" });
const menu = (page: Page): Locator => page.getByRole("dialog", { name: "Menu" });
const own = (page: Page): Locator => page.getByRole("article", { name: "You" }).first();
const rect = async (locator: Locator) => (await locator.boundingBox())!;
const HIDDEN = /-translate-y-full/;

// Once no transition is running.
const settled = (page: Page): Promise<unknown> => row(page).evaluate((node) => Promise.all(node.getAnimations().map((each) => each.finished)));
const scrollTo = (page: Page, top: number): Promise<void> =>
  log(page).evaluate(async (node, value) => {
    node.scrollTop = value;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  }, top);
const scrollBy = async (page: Page, by: number): Promise<void> => scrollTo(page, (await log(page).evaluate((node) => node.scrollTop)) + by);
// What a finger would touch in the middle of the log's top 49 px.
const atTheTop = async (page: Page): Promise<string> => {
  const box = await rect(log(page));
  return page.evaluate(([x, y]) => (document.elementFromPoint(x, y)!.closest("[data-phone-row]") ? "row" : (document.elementFromPoint(x, y)!.closest('[role="log"]') ? "log" : "other")), [box.x + box.width / 2, box.y + 24]);
};

// Each text's name ends before its buttons, which keep their touch size.
async function textRowsFit(page: Page, width: number): Promise<void> {
  for (const name of ["Terminal text", "Conversation text"]) {
    const label = menu(page).getByText(name, { exact: true });
    const buttons = await label.locator("..").getByRole("button").all();
    expect(await label.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    expect((await rect(label)).x + (await rect(label)).width).toBeLessThanOrEqual((await rect(buttons[0]!)).x + 1);
    for (const button of buttons) {
      const box = await rect(button);
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
  }
}

test.use({ isMobile: true, hasTouch: true });

for (const theme of THEMES) {
  for (const [width, height] of [[360, 800], [390, 844]] as const) {
    test(`phone ${width}x${height}, ${theme}: one row, the reading height, the bubble, the box and the menu`, async ({ page }) => {
      await open(page, { width, height, theme });
      await scrollTo(page, 0);
      expect((await rect(row(page))).height).toBe(49);
      for (const name of ["Back", "Menu"]) await expect(row(page).getByRole("button", { name, exact: true })).toBeVisible();
      for (const name of ["Terminal", "Conversation", "Details"]) await expect(row(page).getByRole("tab", { name, exact: true })).toBeVisible();
      for (const button of await row(page).getByRole("button").or(row(page).getByRole("tab")).all()) {
        const box = await rect(button);
        expect(box.width).toBeGreaterThanOrEqual(40);
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
      }

      const bubble = await rect(own(page));
      const column = await rect(log(page).locator("h2.sr-only").locator(".."));
      expect(bubble.width).toBeLessThanOrEqual(column.width * 0.84 + 1);
      expect(bubble.x + bubble.width).toBeCloseTo(column.x + column.width, 0);
      expect((await rect(page.getByRole("article", { name: "Claude" }))).x).toBeCloseTo(column.x, 0);
      // There for a screen reader, one px on screen.
      expect((await rect(own(page).getByText("You", { exact: true }))).width).toBeLessThanOrEqual(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);

      const boxHeight: number = (await rect(input(page))).height;
      expect(boxHeight).toBeLessThanOrEqual(46);
      const send = await rect(page.getByRole("button", { name: "Send", exact: true }));
      const attach = await rect(page.getByRole("button", { name: /attach/i }).first());
      expect(Math.abs(send.y - (await rect(input(page))).y)).toBeLessThanOrEqual(2);
      expect(Math.abs(attach.y - send.y)).toBeLessThanOrEqual(2);

      if (width === 390) {
        const reading: number = await log(page).evaluate((node) => node.clientHeight);
        // The row lies over the log: 700 with it, and the 749 without it once it left.
        expect(reading - 49).toBeGreaterThanOrEqual(700);
        expect(await atTheTop(page)).toBe("row");
        await scrollBy(page, 100);
        await expect(row(page)).toHaveClass(HIDDEN);
        await settled(page);
        expect(await atTheTop(page)).toBe("log");
        await scrollTo(page, 0);
        await settled(page);
        await expect(page).toHaveScreenshot(`conversation-390-${theme}.png`);
      }

      await input(page).fill(Array(12).fill("one more line").join("\n"));
      // 160 px at a phone's 0.9.
      expect((await rect(input(page))).height).toBe(144);
      await input(page).fill("not there yet");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      // Its delivery note and its buttons stay in its bubble.
      await expect(page.getByRole("article", { name: "You" }).filter({ hasText: "not there yet" })).toBeVisible();

      await row(page).getByRole("button", { name: "Menu" }).click();
      await expect(menu(page).getByRole("button")).toHaveText([/A−/, /100%/, /A\+/, /A−/, /100%/, /A\+/, /Needs you/, /Switch session/, /Settings/, /Restart/, /Close session/]);
      await textRowsFit(page, width);
      const axe = await new AxeBuilder({ page }).include("header[data-phone-row]").include('[role="dialog"]').include('[role="log"]').analyze();
      expect(axe.violations.filter((each) => each.impact === "serious" || each.impact === "critical")).toEqual([]);
      if (width === 390) await expect(page).toHaveScreenshot(`menu-390-${theme}.png`);
    });
  }

  test(`820x1180, ${theme}: the desktop bar and your messages at the right`, async ({ page }) => {
    await open(page, { width: 820, height: 1180, theme });
    await scrollTo(page, 0);
    await expect(row(page)).toHaveCount(0);
    await expect(own(page)).toHaveCSS("border-left-width", "0px");
    expect((await rect(own(page).getByText("You", { exact: true }))).width).toBeLessThanOrEqual(1);
    const bubble = await rect(own(page));
    const column = await rect(log(page).locator("h2.sr-only").locator(".."));
    expect(bubble.width).toBeLessThanOrEqual(column.width * 0.84 + 1);
    expect(bubble.x + bubble.width).toBeCloseTo(column.x + column.width, 0);
    expect(await log(page).evaluate((node) => node.clientHeight)).toBeGreaterThanOrEqual(700);
    await scrollBy(page, 200);
    await expect(page.getByRole("banner")).toBeInViewport();
  });
}

test("on a 320 px phone each text's name and buttons fit in the menu", async ({ page }) => {
  await open(page, { width: 320, height: 640 });
  await row(page).getByRole("button", { name: "Menu" }).click();
  await textRowsFit(page, 320);
});

test("reading down hides the row without moving the text, and a small move up, the start, focus and a dialog bring it back", async ({ page }) => {
  const app = await open(page);
  await scrollTo(page, 0);
  const paragraph: Locator = log(page).getByText("Paragraph 20,", { exact: false });
  const height: number = await log(page).evaluate((node) => node.clientHeight);
  const before: number = (await rect(paragraph)).y;
  await scrollBy(page, 100);
  await expect(row(page)).toHaveClass(HIDDEN);
  await settled(page);
  expect((await rect(paragraph)).y).toBeCloseTo(before - 100, 0);
  expect(await log(page).evaluate((node) => node.clientHeight)).toBe(height);

  await scrollBy(page, -10);
  await expect(row(page)).not.toHaveClass(HIDDEN);
  await scrollBy(page, 100);
  await expect(row(page)).toHaveClass(HIDDEN);
  await scrollTo(page, 0);
  await expect(row(page)).not.toHaveClass(HIDDEN);

  await scrollBy(page, 100);
  await row(page).getByRole("button", { name: "Back" }).focus();
  await expect(row(page)).not.toHaveClass(HIDDEN);

  // At the end, a move up small enough to still be following must not be pulled back. These two polls
  // draw App, which pulls such a reader to the end today: held, so only the row is measured.
  await page.route(
    (url) => url.pathname === "/api/instances/agent-states" || url.pathname === "/api/instances/pr-events",
    () => {},
  );
  await scrollTo(page, 100_000);
  await expect(row(page)).toHaveClass(HIDDEN);
  await scrollBy(page, -20);
  await expect(row(page)).not.toHaveClass(HIDDEN);
  await settled(page);
  expect(await log(page).evaluate((node) => Math.round(node.scrollHeight - node.clientHeight - node.scrollTop))).toBe(20);

  // Following the end: new events do not bring the row back.
  await scrollTo(page, 100_000);
  await expect(row(page)).toHaveClass(HIDDEN);
  app.push(message("later", "assistant", "One more answer.\n\nWith a second paragraph."));
  await expect(log(page).getByText("With a second paragraph.")).toBeInViewport();
  await expect(row(page)).toHaveClass(HIDDEN);

  await scrollBy(page, -40);
  await row(page).getByRole("tab", { name: "Details" }).click();
  const details: Locator = page.getByRole("tabpanel", { name: "Details" });
  expect((await rect(details)).y).toBeGreaterThanOrEqual(48);
});

test("a dialog brings the row back", async ({ page }) => {
  const call: object = { ...ENVELOPE, eventId: "call", kind: "tool_call", callId: "c1", name: "Bash" };
  const result: object = { ...ENVELOPE, eventId: "result", kind: "tool_result", callId: "c1", status: "ok", output: "line\n".repeat(30) };
  await open(page, { events: [ESSAY, call, result, message("after", "assistant", Array(40).fill("And more.").join("\n\n"))] });
  await log(page).locator("summary").last().click();
  const full: Locator = log(page).getByRole("button", { name: "View full output" });
  await scrollTo(page, 0);
  // In view before the click, as under a finger: the click itself must not scroll.
  await full.evaluate(async (node) => {
    node.scrollIntoView({ block: "center" });
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  await expect(row(page)).toHaveClass(HIDDEN);
  await full.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(row(page)).not.toHaveClass(HIDDEN);
});

test("with less motion asked for, the row leaves at once", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page);
  await scrollTo(page, 0);
  expect(await row(page).evaluate((node) => parseFloat(getComputedStyle(node).transitionDuration))).toBeLessThanOrEqual(0.00001);
  await scrollBy(page, 100);
  await expect(row(page)).toHaveClass(HIDDEN);
});

test("with the keyboard open the box stays on screen and the row does not change, below the safe areas", async ({ page }) => {
  await page.addInitScript(() => {
    const fakeViewport = Object.assign(new EventTarget(), { height: window.innerHeight });
    Object.defineProperty(window, "visualViewport", { configurable: true, get: () => fakeViewport });
    (window as unknown as { fakeViewport: typeof fakeViewport }).fakeViewport = fakeViewport;
  });
  await open(page);
  await page.addStyleTag({ content: ":root { --safe-top: 47px; --safe-bottom: 34px; }" });
  expect((await rect(row(page))).y).toBe(47);
  await scrollTo(page, 0);
  await scrollBy(page, 100);
  await expect(row(page)).toHaveClass(HIDDEN);
  await row(page).evaluate((node) => {
    const seen = window as unknown as { changes: number };
    seen.changes = 0;
    new MutationObserver(() => (seen.changes += 1)).observe(node, { attributes: true, attributeFilter: ["class"] });
  });
  await input(page).focus();
  const openAndClose = async (): Promise<void> => {
    for (const height of [544, 844]) {
      await page.evaluate((value) => {
        const viewport = (window as unknown as { fakeViewport: EventTarget & { height: number } }).fakeViewport;
        viewport.height = value;
        viewport.dispatchEvent(new Event("resize"));
      }, height);
      await expect(page.locator(".h-dvh-full")).toHaveJSProperty("offsetHeight", height);
      const box = await rect(input(page));
      expect(box.y + box.height).toBeLessThanOrEqual(height - 34);
    }
  };
  const changes = (): Promise<number> => page.evaluate(() => (window as unknown as { changes: number }).changes);
  await openAndClose();
  expect(await changes()).toBe(0);
  await scrollBy(page, -20);
  await expect(row(page)).not.toHaveClass(HIDDEN);
  const shown: number = await changes();
  await openAndClose();
  expect(await changes()).toBe(shown);
});

test("what the old bars did is in the menu and in Details", async ({ page }) => {
  const app = await open(page, { parent: true });
  const openMenu = (): Promise<void> => row(page).getByRole("button", { name: "Menu" }).click();

  await openMenu();
  const sizes = () => page.evaluate(() => [localStorage.getItem("ccdash.conversationTextSize"), localStorage.getItem("ccdash.terminalTextSize")]);
  await menu(page).getByRole("button", { name: "Increase conversation text size" }).click();
  expect(await sizes()).toEqual(["110", null]);
  await menu(page).getByRole("button", { name: "Increase terminal text size" }).click();
  expect(await sizes()).toEqual(["110", "110"]);
  await expect(menu(page).getByRole("button", { name: "Restart" })).toBeEnabled();
  await menu(page).getByRole("button", { name: "Cancel session" }).click();
  await expect(page.getByRole("dialog", { name: /Cancel/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await openMenu();
  await menu(page).getByRole("button", { name: "Restart" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await openMenu();
  await menu(page).getByRole("button", { name: "Switch session" }).click();
  await expect(page.getByRole("dialog", { name: "Switch session" })).toBeVisible();
  await page.keyboard.press("Escape");

  await row(page).getByRole("tab", { name: "Details" }).click();
  const details: Locator = page.getByRole("tabpanel", { name: "Details" });
  await details.getByRole("textbox", { name: "Label" }).fill("renamed");
  await details.getByRole("textbox", { name: "Label" }).blur();
  await expect.poll(() => app.writes).toContain("PATCH /api/instances/e2e-1");
  await expect(details.getByRole("button", { name: "Detach from orchestrator" })).toBeVisible();
  await details.getByRole("button", { name: "Send Ctrl+C" }).click();
  await expect.poll(() => app.typed).toContain("\u0003");

  await openMenu();
  await menu(page).getByRole("button", { name: /^Needs you/ }).click();
  await expect(row(page)).toHaveCount(0);
  await page.goBack();
  await openMenu();
  await menu(page).getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { name: "Appearance" })).toBeVisible();
});

test("at 70 and 120% the empty box keeps one line and nothing spills at 360", async ({ page }) => {
  for (const size of ["70", "120"]) {
    await open(page, { width: 360, height: 800, stored: { "ccdash.conversationTextSize": size } });
    expect((await rect(input(page))).height).toBeLessThanOrEqual(56);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
    await page.evaluate(() => sessionStorage.clear());
    await page.evaluate(() => localStorage.clear());
  }
});
