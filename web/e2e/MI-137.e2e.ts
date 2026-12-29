// Text size from 70 to 120%, and the Conversation column whose edges are dragged.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page, type WebSocketRoute } from "@playwright/test";
import { FIXED_ISO, INSTANCES, mockApi, stubTerminalSocket } from "./fixtures";

const KEY = "conv-1";
const ENVELOPE = { conversationKey: KEY, timestamp: FIXED_ISO, source: "transcript" };
const LONG_WORD = "unbroken".repeat(40);

const message = (eventId: string, text: string): object => ({ ...ENVELOPE, eventId, kind: "message", role: "assistant", phase: "final", text });
const RICH: object = message(
  "rich",
  [
    "A short line.",
    "",
    `A long word: ${LONG_WORD}`,
    "",
    "```",
    `const wide = "${"x".repeat(200)}";`,
    "```",
    "",
    "| Name | Value |",
    "| --- | --- |",
    "| one | two |",
  ].join("\n"),
);
const ESSAY: string = Array.from({ length: 150 }, (_, index) => `Paragraph ${index + 1} of the essay, long enough to wrap onto a second line in a narrow column of text on screen.`).join("\n\n");

const QUESTION = {
  conversationKey: KEY,
  requestId: "q1",
  detail: "",
  allowable: false,
  always: [],
  cwd: "/Users/dev/projects/shop",
  expiresAt: new Date(Date.parse(FIXED_ISO) + 60_000).toISOString(),
  toolName: "AskUserQuestion",
  kind: "question",
  questions: [{ question: "Which color should the button be?", header: "Color", multiSelect: false, options: [{ label: "Red" }, { label: "Blue" }] }],
};

interface Options {
  width?: number;
  height?: number;
  view?: "terminal" | "conversation";
  theme?: "light" | "dark";
  events?: object[];
  asking?: boolean;
  stored?: Record<string, string>;
  sidePanel?: boolean;
}

interface Opened {
  // The columns each terminal size frame asked for, per instance.
  cols: Map<string, number[]>;
  // Requests other than reads.
  writes: string[];
  push: (instanceId: string, event: object) => void;
}

async function open(page: Page, options: Options = {}): Promise<Opened> {
  const { width = 1512, height = 900, view = "conversation", theme = "light", events = [RICH], asking = false, stored = {} } = options;
  await page.setViewportSize({ width, height });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript(
    (seed) => {
      if (sessionStorage.getItem("seeded") !== null) return;
      sessionStorage.setItem("seeded", "1");
      for (const [key, value] of Object.entries(seed)) localStorage.setItem(key, value);
    },
    { "ccdash.theme": theme, "ccdash.defaultView": view, ...stored },
  );
  await mockApi(page, "app");
  if (options.sidePanel === true) {
    // The second session is a child of the first, shown in the side panel over it.
    await page.addInitScript(() => history.replaceState({ panel: "e2e-2" }, ""));
    await page.route(
      (url) => url.pathname === "/api/instances",
      (route) => route.fulfill({ json: INSTANCES.map((one) => (one.id === "e2e-2" ? { ...one, parentId: "e2e-1" } : one)) }),
    );
  }
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/") && request.method() !== "GET") writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  await page.route(
    (url) => url.pathname === "/api/instances/agent-states",
    (route) => route.fulfill({ json: { "e2e-1": { state: asking ? "waiting" : "idle", updatedAt: FIXED_ISO, ...(asking && { wait: "pending" }) } } }),
  );
  await page.route(
    (url) => /^\/api\/instances\/[\w-]+\/conversation\//.test(url.pathname),
    (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname.endsWith("/requests")) return route.fulfill({ json: asking && pathname.includes("e2e-1") ? [QUESTION] : [] });
      return route.fulfill({ status: 404, json: {} });
    },
  );
  await stubTerminalSocket(page);
  const cols = new Map<string, number[]>();
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/terminal/"),
    (socket) => {
      const instanceId: string = new URL(socket.url()).pathname.split("/").pop()!;
      socket.onMessage((data) => {
        const frame = JSON.parse(String(data)) as { type: string; cols?: number };
        if (frame.type === "resize") cols.set(instanceId, [...(cols.get(instanceId) ?? []), frame.cols!]);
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
          status: asking ? "waiting" : "idle",
          events: instanceId === "e2e-1" ? events : [message("other", "Nothing here yet.")],
          before: null,
          after: { conversationKey: KEY, epoch: "e1", seq: 0 },
        }),
      );
    },
  );
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  if (width <= 767) await page.getByRole("button", { name: /api-gateway/ }).first().click();
  return {
    cols,
    writes,
    // Kept for the snapshot of a reconnection, as the server would.
    push: (instanceId, event) => {
      events.push(event);
      sockets.get(instanceId)!.send(JSON.stringify({ schemaVersion: 1, type: "event", epoch: "e1", seq: (seq += 1), event }));
    },
  };
}

const banner = (page: Page): Locator => page.getByRole("banner");
const smaller = (scope: Page | Locator): Locator => scope.getByRole("button", { name: /^Decrease .*text size$/ });
const larger = (scope: Page | Locator): Locator => scope.getByRole("button", { name: /^Increase .*text size$/ });
const percent = (page: Page): Locator => banner(page).getByRole("button", { name: /reset .*text size$/ });
const named = (page: Page, name: string): Locator => banner(page).getByText(name, { exact: true });
const tab = (page: Page, name: string): Locator => page.getByRole("tab", { name, exact: true });
const panel = (page: Page): Locator => page.getByRole("tabpanel", { name: "Conversation" });
const log = (page: Page): Locator => panel(page).getByRole("log", { name: "Messages" });
const column = (page: Page): Locator => log(page).locator("h2.sr-only").locator("..");
const input = (page: Page): Locator => panel(page).getByRole("textbox", { name: "Message" });
const band = (page: Page): Locator => panel(page).locator(".convo-band").filter({ has: page.getByRole("textbox", { name: "Message" }) });
const card = (page: Page): Locator => panel(page).getByRole("region", { name: "Claude is asking" });
const edge = (page: Page, side: "left" | "right"): Locator => panel(page).getByRole("separator", { name: `Conversation width, ${side} edge` });
const rect = async (locator: Locator) => (await locator.boundingBox())!;
const widthOf = async (locator: Locator): Promise<number> => Math.round((await rect(locator)).width);
const read = (page: Page, key: string): Promise<string | null> => page.evaluate((name) => localStorage.getItem(name), key);

async function setSize(page: Page, size: number): Promise<void> {
  await percent(page).click();
  for (let step = 100; step > size; step -= 10) await smaller(banner(page)).click();
  for (let step = 100; step < size; step += 10) await larger(banner(page)).click();
}

async function drag(page: Page, side: "left" | "right", dx: number, during?: () => Promise<void>): Promise<void> {
  const box = await rect(edge(page, side));
  // The edge is as tall as the thread: a height that is on screen.
  const at = { x: box.x + box.width / 2, y: 300 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + dx, at.y, { steps: 5 });
  await during?.();
  await page.mouse.up();
}

test("bar: steps, limits, reset, separate sizes, kept on this device only", async ({ page }) => {
  const { writes } = await open(page);
  await input(page).click();
  await expect(percent(page)).toHaveText("100%");
  for (let step = 0; step < 3; step += 1) await smaller(banner(page)).click();
  await expect(percent(page)).toHaveText("70%");
  await expect(smaller(banner(page))).toHaveAttribute("aria-disabled", "true");
  await expect(input(page)).toBeFocused();
  await percent(page).click();
  await expect(percent(page)).toHaveText("100%");
  await setSize(page, 120);
  await expect(larger(banner(page))).toHaveAttribute("aria-disabled", "true");

  await expect(named(page, "Conversation text")).toBeVisible();

  await tab(page, "Terminal").click();
  await expect(named(page, "Terminal text")).toBeVisible();
  await expect(percent(page)).toHaveText("100%");
  await smaller(banner(page)).click();
  await expect(percent(page)).toHaveText("90%");
  await page.reload();
  // The tab chosen is remembered too.
  await expect(percent(page)).toHaveText("90%");
  await tab(page, "Conversation").click();
  await expect(percent(page)).toHaveText("120%");
  expect([await read(page, "ccdash.conversationTextSize"), await read(page, "ccdash.terminalTextSize")]).toEqual(["120", "90"]);
  // The update check is the app's own, on every load.
  expect(writes.filter((each) => !each.endsWith("/api/update/check"))).toEqual([]);

  // The narrowest desktop: nothing in the bar overlaps.
  await page.setViewportSize({ width: 768, height: 900 });
  // No room for the name there: the label and the tooltip still say it.
  await expect(named(page, "Conversation text")).toBeHidden();
  const parts = [tab(page, "Conversation"), smaller(banner(page)), percent(page), larger(banner(page)), banner(page).getByRole("button", { name: "Details" })];
  const boxes = await Promise.all(parts.map(rect));
  for (let index = 1; index < boxes.length; index += 1) {
    expect(boxes[index]!.x).toBeGreaterThanOrEqual(boxes[index - 1]!.x + boxes[index - 1]!.width - 1);
  }
  expect(boxes.at(-1)!.x + boxes.at(-1)!.width).toBeLessThanOrEqual(768);
});

test("terminal: an old zoom, the keys, the real size and the side panel's own", async ({ page }) => {
  const { cols } = await open(page, { view: "terminal", stored: { "ccdash.fontSize": "14.9" } });
  await expect(percent(page)).toHaveText("100%");
  await expect(page.getByRole("main").getByRole("button", { name: /text size/ })).toHaveCount(0);
  await expect(page.locator(".xterm-helper-textarea:focus")).toHaveCount(1);
  const last = (): number => cols.get("e2e-1")!.at(-1)!;
  const sizeTo = async (key: string, shown: string): Promise<void> => {
    await page.keyboard.press(`ControlOrMeta+${key}`);
    await expect(percent(page)).toHaveText(shown);
  };
  const first: number = last();
  await sizeTo("=", "110%");
  await sizeTo("=", "120%");
  await sizeTo("=", "120%");
  await expect.poll(last).toBeLessThan(first);
  const atMax: number = last();
  for (const shown of ["110%", "100%", "90%", "80%", "70%", "70%"]) await sizeTo("-", shown);
  await expect.poll(last).toBeGreaterThan(atMax);
});

test("terminal: the side panel keeps its own size", async ({ page }) => {
  await open(page, { view: "terminal", sidePanel: true, stored: { "ccdash.terminalSize": "70" } });
  const side: Locator = page.locator("[data-session-panel]");
  await smaller(side).click();
  await expect.poll(() => read(page, "ccdash.panelTerminalTextSize")).toBe("90");
  expect(await read(page, "ccdash.terminalTextSize")).toBeNull();
});

test("conversation: everything scales by the same factor and the column keeps its width", async ({ page }) => {
  await open(page, { asking: true });
  await expect(card(page)).toBeVisible();
  const measure = async (): Promise<number[]> => {
    const parts = [
      log(page).getByText("A short line."),
      panel(page).getByRole("button", { name: "Send", exact: true }),
      input(page),
      card(page).getByText("Which color should the button be?"),
      // A code block.
      log(page).locator("pre").first(),
      // An icon.
      panel(page).getByRole("button", { name: "Send", exact: true }).locator("svg"),
    ];
    const heights: number[] = await Promise.all(parts.map(async (part) => (await rect(part)).height));
    // A space: what is between the question and its first option.
    const question = await rect(card(page).getByText("Which color should the button be?"));
    const option = await rect(card(page).getByText("Red", { exact: true }));
    return [...heights, option.y - question.y - question.height];
  };
  const base: number[] = await measure();
  for (const size of [120, 70]) {
    await setSize(page, size);
    for (const [index, height] of (await measure()).entries()) expect(height / base[index]!).toBeCloseTo(size / 100, 1);
    expect(await widthOf(column(page))).toBe(820);
    expect(await widthOf(band(page))).toBe(820);
  }
});

const topText = (page: Page): Promise<string> =>
  log(page).evaluate((box) => {
    const edge: number = box.getBoundingClientRect().top;
    return [...box.querySelectorAll("p")].find((each) => each.getBoundingClientRect().bottom > edge + 4)!.textContent!.slice(0, 20);
  });

test("the text being read stays, through a size, a drag and a return", async ({ page }) => {
  const { push } = await open(page, { events: [message("first", "Start.")] });
  await expect(log(page).getByText("Start.")).toBeVisible();
  push("e2e-1", message("essay", ESSAY));
  await expect(log(page).getByText("Paragraph 150 of the essay")).toBeAttached();
  // The live text grows in: wait for it before choosing a place.
  await expect.poll(() => log(page).evaluate((box) => box.getAnimations({ subtree: true }).length)).toBe(0);
  await log(page).evaluate((box) => {
    const target = [...box.querySelectorAll("p")].find((each) => each.textContent!.startsWith("Paragraph 25 "))!;
    box.scrollTop += target.getBoundingClientRect().top - box.getBoundingClientRect().top;
  });
  await expect.poll(() => topText(page)).toBe("Paragraph 25 of the ");
  for (const size of [120, 70, 100]) {
    await setSize(page, size);
    await expect.poll(() => topText(page)).toBe("Paragraph 25 of the ");
  }
  await drag(page, "right", -200);
  await expect.poll(() => topText(page)).toBe("Paragraph 25 of the ");

  // At the end it stays at the end, and a scroll up from there is not undone.
  const fromEnd = (): Promise<number> => log(page).evaluate((box) => Math.round(box.scrollHeight - box.scrollTop - box.clientHeight));
  await log(page).evaluate((box) => (box.scrollTop = box.scrollHeight));
  await setSize(page, 120);
  await expect.poll(fromEnd).toBeLessThanOrEqual(1);
  await log(page).evaluate((box) => (box.scrollTop -= 300));
  await expect.poll(fromEnd).toBeGreaterThanOrEqual(299);
  await setSize(page, 100);
  await log(page).evaluate((box) => {
    const target = [...box.querySelectorAll("p")].find((each) => each.textContent!.startsWith("Paragraph 25 "))!;
    box.scrollTop += target.getBoundingClientRect().top - box.getBoundingClientRect().top;
  });
  await expect.poll(() => topText(page)).toBe("Paragraph 25 of the ");

  // Left, changed somewhere else, and come back to.
  await page.getByRole("button", { name: /web-app/ }).first().click();
  await expect(log(page).getByText("Nothing here yet.")).toBeVisible();
  await setSize(page, 120);
  await drag(page, "right", 100);
  await page.getByRole("button", { name: /api-gateway/ }).first().click();
  await expect.poll(() => topText(page)).toBe("Paragraph 25 of the ");
});

for (const { width, height, themes } of [
  { width: 390, height: 844, themes: ["light"] },
  { width: 1512, height: 900, themes: ["light", "dark"] },
  { width: 2560, height: 1300, themes: ["light"] },
] as const) {
  for (const theme of themes) {
    for (const size of [70, 120]) {
      test(`nothing is cut at ${size}% in ${width} ${theme}`, async ({ page }) => {
        await open(page, { width, height, theme, asking: true, stored: { "ccdash.conversationTextSize": String(size) } });
        await expect(card(page)).toBeVisible();
        await input(page).fill(`A draft with a long word ${LONG_WORD}`);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
        for (const holder of [band(page), card(page)]) {
          const outer = await rect(holder);
          for (const control of await holder.locator("button:visible, textarea:visible").all()) {
            const inner = await rect(control);
            expect(inner.x).toBeGreaterThanOrEqual(outer.x - 1);
            expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width + 1);
          }
        }
        await card(page).getByText("Blue", { exact: true }).click({ trial: true });
        // Disabled while the question waits, so only its place is checked.
        await expect(panel(page).getByRole("button", { name: "Send", exact: true })).toBeInViewport({ ratio: 1 });
        await expect(panel(page)).toHaveScreenshot(`conversation-${size}-${width}-${theme}.png`);
      });
    }
  }
}

test("both edges drag one width for the column and the message box", async ({ page }) => {
  await open(page, { events: [message("essay", ESSAY)] });
  await banner(page).getByRole("button", { name: "Details" }).click();
  await expect.poll(() => widthOf(column(page))).toBe(820);
  await log(page).evaluate((box) => (box.scrollTop = box.scrollHeight / 2));
  const left = (await rect(column(page))).x;
  await drag(page, "right", 100, async () => {
    await expect(panel(page).getByText("1020 px")).toBeInViewport();
  });
  await expect(panel(page).getByText("1020 px")).toHaveCount(0);
  expect([await widthOf(column(page)), await widthOf(band(page)), Math.round((await rect(column(page))).x)]).toEqual([1020, 1020, Math.round(left - 100)]);
  await drag(page, "left", 50);
  await expect.poll(() => widthOf(column(page))).toBe(920);
  await drag(page, "right", -600);
  await expect.poll(() => widthOf(column(page))).toBe(360);
  await drag(page, "right", 900);
  await expect.poll(() => widthOf(column(page))).toBe(1224);
  await drag(page, "right", -245);
  await expect.poll(() => widthOf(band(page))).toBe(734);
  await page.reload();
  await expect.poll(() => widthOf(column(page))).toBe(734);
  await edge(page, "left").dblclick();
  await expect.poll(() => widthOf(column(page))).toBe(820);
  expect(await read(page, "ccdash.conversationWidth")).toBe("820");
});

test("an empty conversation has both edges too", async ({ page }) => {
  await open(page, { events: [] });
  await expect(input(page)).toBeVisible();
  const status = panel(page).getByRole("status");
  const welcome = await rect(status);
  await expect(status.getByRole("separator")).toHaveCount(0);
  await drag(page, "right", -100);
  await expect.poll(() => widthOf(band(page))).toBe(620);
  await expect(edge(page, "left")).toBeVisible();
  expect(await rect(status)).toEqual(welcome);
});

test("a width larger than the window uses the free space and comes back", async ({ page }) => {
  await open(page, { stored: { "ccdash.conversationWidth": "1900" } });
  await banner(page).getByRole("button", { name: "Details" }).click();
  await expect.poll(() => widthOf(column(page))).toBe(1224);
  await edge(page, "right").click();
  await drag(page, "right", 200);
  expect(await read(page, "ccdash.conversationWidth")).toBe("1900");
  await page.setViewportSize({ width: 2560, height: 1300 });
  await expect.poll(() => widthOf(column(page))).toBe(1900);
});

test("keyboard, screen reader and selection", async ({ page }) => {
  await open(page, { events: [message("m1", "Select this whole line of text.")] });
  const right = edge(page, "right");
  await expect(right).toHaveAttribute("aria-valuenow", "820");
  await expect(right).toHaveAttribute("aria-valuetext", "820 px");
  await edge(page, "left").focus();
  await page.keyboard.press("Tab");
  await expect(right).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(right).toHaveAttribute("aria-valuenow", "840");
  await page.keyboard.press("Shift+Tab");
  await expect(edge(page, "left")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(right).toHaveAttribute("aria-valuenow", "820");
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => widthOf(column(page))).toBe(840);
  expect((await new AxeBuilder({ page }).include('[role="tabpanel"]').analyze()).violations).toEqual([]);

  const line = await rect(log(page).getByText("Select this whole line of text."));
  const words: number = await log(page)
    .getByText("Select this whole line of text.")
    .evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getBoundingClientRect().right;
    });
  await page.mouse.move(line.x + 1, line.y + line.height / 2);
  await page.mouse.down();
  await page.mouse.move(words - 1, line.y + line.height / 2, { steps: 5 });
  await page.mouse.up();
  expect(await page.evaluate(() => String(getSelection()))).toBe("Select this whole line of text.");
  expect(await widthOf(column(page))).toBe(840);
});

test.describe("phone", () => {
  test.use({ isMobile: true, hasTouch: true });

  test("uses the whole width, has no edges, respects the saved size", async ({ page }) => {
    await open(page, { width: 390, height: 844, stored: { "ccdash.conversationTextSize": "120", "ccdash.conversationWidth": "400" } });
    await expect(input(page)).toBeVisible();
    expect(await widthOf(column(page))).toBe(362);
    await expect(panel(page).getByRole("separator")).toHaveCount(0);
    expect(await column(page).evaluate((node) => getComputedStyle(node).zoom)).toBe("1.1");
    await tab(page, "Terminal").click();
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    await page.getByRole("button", { name: "Increase terminal text size" }).click();
    await expect.poll(() => read(page, "ccdash.terminalTextSize")).toBe("110");
    await page.getByRole("button", { name: "Decrease terminal text size" }).click();
    await expect.poll(() => read(page, "ccdash.terminalTextSize")).toBe("100");
    expect(await read(page, "ccdash.conversationTextSize")).toBe("120");
  });
});

test("a browser that cannot save still applies the change until the reload", async ({ page }) => {
  await open(page);
  await expect(input(page)).toBeVisible();
  await page.evaluate(() => {
    // Only the keys of this ticket: the other preferences still throw today.
    const stored = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (/Size|Width/.test(key)) throw new Error("quota");
      stored.call(this, key, value);
    };
  });
  await setSize(page, 120);
  await expect(percent(page)).toHaveText("120%");
  await edge(page, "right").focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => widthOf(column(page))).toBe(840);
  await tab(page, "Terminal").click();
  await smaller(banner(page)).click();
  await expect(percent(page)).toHaveText("90%");
  await page.reload();
  await expect(percent(page)).toHaveText("100%");
  await tab(page, "Conversation").click();
  await expect.poll(() => widthOf(column(page))).toBe(820);
  await expect(percent(page)).toHaveText("100%");
});
