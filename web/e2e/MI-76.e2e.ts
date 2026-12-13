import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

// The MI 3.0 Conversation View design reference: one self-contained file, opened from disk.
const file = (relative: string): string => fileURLToPath(new URL(relative, import.meta.url));
const PROTOTYPE = file("../../docs/mi-3.0/ux/conversation-view.html");
const PROTOTYPE_URL: string = pathToFileURL(PROTOTYPE).href;
const readRepo = (relative: string): string => readFileSync(file(relative), "utf-8");

const SIZES = {
  wide: { width: 1440, height: 900 },
  narrow: { width: 1024, height: 768 },
  "phone-portrait": { width: 390, height: 844 },
  "phone-landscape": { width: 844, height: 390 },
} as const;
type Layout = keyof typeof SIZES;
const LAYOUTS = Object.keys(SIZES) as Layout[];
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

const PENDING = "Allow Claude to run npm run migrate?";

type Composer = "enabled" | "send-disabled" | "disabled" | "none";
interface StateRow {
  composer: Composer;
  buttons: string[];
  text: string;
  // The reason under the title, where the state must explain itself.
  reason?: string;
  thread: boolean;
}

// The same table as the prototype and its notes.
const STATES: Record<string, StateRow> = {
  idle: { composer: "enabled", buttons: [], text: "Refactor the retry policy", thread: true },
  working: { composer: "send-disabled", buttons: ["Stop"], text: "Working", thread: true },
  waiting: { composer: "none", buttons: ["Open Terminal"], text: "Waiting for conversation", thread: false },
  "read-only": { composer: "none", buttons: ["Open Terminal"], text: "Conversation is read-only for this session", reason: "does not confirm messages sent from here", thread: true },
  "needs-input": { composer: "disabled", buttons: ["Open Terminal"], text: PENDING, thread: true },
  stale: { composer: "disabled", buttons: [], text: "Disconnected. Showing the last content received.", thread: true },
  partial: { composer: "enabled", buttons: [], text: "Older history is missing", thread: true },
  unsupported: { composer: "none", buttons: ["Open Terminal"], text: "Conversation is not available for this session", reason: "no structured transcript", thread: false },
  error: { composer: "none", buttons: ["Retry", "Open Terminal"], text: "Could not load the conversation", thread: false },
};
const STATE_NAMES: string[] = Object.keys(STATES);
const ALL_ACTIONS: string[] = ["Stop", "Retry", "Open Terminal"];

interface OpenOptions {
  layout?: Layout;
  theme?: Theme;
  state?: string;
  view?: "terminal" | "conversation";
  size?: { width: number; height: number };
}

// Bare mode: only the app, at the window size.
async function openBare(page: Page, options: OpenOptions = {}): Promise<void> {
  const { layout, theme = "light", state = "idle", view = "conversation" } = options;
  await page.setViewportSize(options.size ?? SIZES[layout ?? "wide"]);
  const query = new URLSearchParams({ bare: "1", theme, state, view, ...(layout === undefined ? {} : { layout }) });
  await page.goto(`${PROTOTYPE_URL}?${query}`);
}

const frame = (page: Page): Locator => page.locator("#frame");
const tab = (page: Page, name: string): Locator => page.getByRole("tab", { name, exact: true });
const composer = (page: Page): Locator => page.getByRole("textbox", { name: "Message" });
const sendButton = (page: Page): Locator => page.getByRole("button", { name: "Send", exact: true });
const actionButton = (page: Page, name: string): Locator => frame(page).getByRole("button", { name, exact: true });
const userMessages = (page: Page): Locator => page.locator(".msg.user");
const toolRows = (page: Page): Locator => frame(page).locator("details");
const inspectorButton = (page: Page): Locator => page.getByRole("button", { name: "Inspector", exact: true });
const sessionTitle = (page: Page): Locator => page.locator("[data-session-title]");

async function expectInside(locator: Locator, size: { width: number; height: number }, label: string): Promise<void> {
  await expect(locator, label).toBeVisible();
  const box = await locator.boundingBox();
  expect(box, label).not.toBeNull();
  expect(box!.x, `${label} left`).toBeGreaterThanOrEqual(-0.5);
  expect(box!.y, `${label} top`).toBeGreaterThanOrEqual(-0.5);
  expect(box!.x + box!.width, `${label} right`).toBeLessThanOrEqual(size.width + 0.5);
  expect(box!.y + box!.height, `${label} bottom`).toBeLessThanOrEqual(size.height + 0.5);
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow: string[] = await page.evaluate(() => {
    const root: HTMLElement = document.querySelector("#frame")!;
    return [root, ...root.querySelectorAll<HTMLElement>("*")]
      .filter((element) => element.clientWidth > 0 && element.scrollWidth > element.clientWidth + 1)
      .filter((element) => ["auto", "scroll", "visible"].includes(getComputedStyle(element).overflowX))
      .filter((element) => element.closest("pre, textarea") === null)
      .map((element) => `${element.tagName}.${element.className} ${element.scrollWidth} > ${element.clientWidth}`);
  });
  expect(overflow).toEqual([]);
}

// The real Tab order from the top of the page until focus leaves it.
async function tabOrder(page: Page): Promise<string[]> {
  // Focusing the body moves the sequential navigation start back to the top; blur alone keeps it.
  await page.evaluate(() => {
    document.body.tabIndex = -1;
    document.body.focus();
    document.body.removeAttribute("tabindex");
  });
  const order: string[] = [];
  for (let step = 0; step < 40; step += 1) {
    await page.keyboard.press("Tab");
    const name: string | null = await page.evaluate(() => {
      const element = document.activeElement;
      if (element === null || element === document.body) return null;
      // The composer draws its ring like any other control.
      if (getComputedStyle(element).outlineStyle !== "solid") return `no ring: ${element.outerHTML.slice(0, 60)}`;
      if (element.tagName === "SUMMARY") return "tool";
      if (element.getAttribute("role") === "tabpanel") return `panel ${element.getAttribute("aria-label")}`;
      return element.getAttribute("data-session") ?? element.getAttribute("aria-label") ?? element.textContent!.trim();
    });
    if (name === null) return order;
    order.push(name);
  }
  throw new Error(`Focus never left the page: ${order.join(", ")}`);
}

test("is self-contained: nothing but the file is requested and the data says it is fictitious", async ({ page }) => {
  const requests: string[] = [];
  const errors: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => console.error(`CSP ${event.violatedDirective}`));
  });

  await page.goto(PROTOTYPE_URL);
  await page.getByLabel("View", { exact: true }).selectOption("conversation");
  await expect(page.getByText("Fixture data").first()).toBeVisible();
  await composer(page).fill("hello");
  await sendButton(page).click();

  expect(requests.map((url) => url.split("?")[0])).toEqual([PROTOTYPE_URL]);
  expect(errors).toEqual([]);
  await expect(page.locator("input[type=password]")).toHaveCount(0);
  const policy: string | null = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute("content");
  expect(policy?.split(";").map((directive) => directive.trim()).filter(Boolean).sort()).toEqual([
    "default-src 'none'",
    "img-src data:",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
  ]);
});

test("the control bar switches theme, viewport, view and state", async ({ page }) => {
  await page.goto(PROTOTYPE_URL);
  await expect(page.locator("html")).toHaveClass(/light/);
  await expect(tab(page, "Terminal")).toHaveAttribute("aria-selected", "true");

  const background = (): Promise<string> => frame(page).evaluate((element) => getComputedStyle(element).backgroundColor);
  const light: string = await background();
  await page.getByLabel("Theme", { exact: true }).selectOption("dark");
  await expect.poll(background).not.toBe(light);

  for (const layout of LAYOUTS) {
    await page.getByLabel("Viewport", { exact: true }).selectOption(layout);
    await expect(frame(page)).toHaveAttribute("data-layout", layout);
    const size = await frame(page).evaluate((element) => ({ width: (element as HTMLElement).offsetWidth, height: (element as HTMLElement).offsetHeight }));
    expect(size).toEqual(SIZES[layout]);
    // Scaled down to stay inside the window.
    const box = await frame(page).boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width + 0.5);
  }

  await page.getByLabel("View", { exact: true }).selectOption("conversation");
  await expect(tab(page, "Conversation")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tabpanel", { name: "Conversation" })).toBeVisible();

  await page.getByLabel("State", { exact: true }).selectOption("needs-input");
  await expect(frame(page).getByText(PENDING)).toBeVisible();
  await expect(composer(page)).toBeDisabled();
  await expect(actionButton(page, "Open Terminal")).toBeVisible();

  await page.getByLabel("View", { exact: true }).selectOption("terminal");
  await expect(tab(page, "Terminal")).toHaveAttribute("aria-selected", "true");
});

// The values index.css gives each token, with var() aliases resolved per theme.
function cssTokens(css: string): Record<Theme, Map<string, string>> {
  const declarations = (selector: RegExp): [string, string][] => {
    const blocks = [...css.matchAll(new RegExp(`^${selector.source} \\{\\n([\\s\\S]*?)^\\}`, "gm"))];
    return blocks.flatMap((block) =>
      [...block[1].replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(
        (match): [string, string] => [match[1], match[2]],
      ),
    );
  };
  const dark = new Map(declarations(/@theme static/));
  const light = new Map([...dark, ...declarations(/:root\.light/)]);
  return { dark, light };
}

const normalise = (value: string): string => value.replace(/\s+/g, " ").trim();

test("its tokens are the ones in index.css, in both themes", async ({ page }) => {
  const tokens = cssTokens(readRepo("../src/index.css"));
  const html: string = readRepo("../../docs/mi-3.0/ux/conversation-view.html");
  const valueBlocks: string[] = [...html.matchAll(/^\s*:root(?:\.light)? \{\n[\s\S]*?^\s*\}/gm)].map((match) => match[0]);
  const declared: string[] = [...new Set(valueBlocks.flatMap((block) => [...block.matchAll(/(--[\w-]+):/g)].map((match) => match[1])))];
  expect(declared).toContain("--color-panel");
  expect(declared).toContain("--color-ink");
  expect(declared).toContain("--font-mono");

  for (const theme of THEMES) {
    await openBare(page, { theme });
    const computed: Record<string, string> = await page.evaluate(
      (names) => Object.fromEntries(names.map((name) => [name, getComputedStyle(document.documentElement).getPropertyValue(name)])),
      declared,
    );
    for (const name of declared) {
      let expected: string | undefined = tokens[theme].get(name);
      const alias = expected?.match(/^var\((--[\w-]+)\)$/);
      if (alias) expected = tokens[theme].get(alias[1]);
      expect(expected, `${name} exists in index.css`).toBeDefined();
      expect(normalise(computed[name]), `${theme} ${name}`).toBe(normalise(expected!));
    }
  }

  // No color of its own outside the value blocks.
  const rest: string = valueBlocks.reduce((text, block) => text.replace(block, ""), html);
  expect(rest.match(/#[0-9a-f]{3,8}\b|\brgba?\(/gi)).toBeNull();

  await page.goto(`${PROTOTYPE_URL}?bare=1`);
  await expect(page.locator("html")).toHaveClass(/light/);
});

async function expectStateControls(page: Page, state: string, size: { width: number; height: number }): Promise<void> {
  const row: StateRow = STATES[state];
  for (const name of ALL_ACTIONS) {
    if (row.buttons.includes(name)) await expectInside(actionButton(page, name), size, `${state} ${name}`);
    else await expect(actionButton(page, name), `${state} ${name}`).toHaveCount(0);
  }
  if (row.composer === "none") {
    await expect(composer(page)).toHaveCount(0);
    await expect(sendButton(page)).toHaveCount(0);
  } else {
    await expectInside(composer(page), size, `${state} composer`);
    await expectInside(sendButton(page), size, `${state} send`);
  }
}

for (const layout of LAYOUTS) {
  for (const theme of THEMES) {
    test(`every state fits ${layout} ${theme}`, async ({ page }) => {
      for (const state of STATE_NAMES) {
        await openBare(page, { layout, theme, state });
        await expectNoHorizontalOverflow(page);
        for (const name of ["Terminal", "Conversation", "Details"]) await expectInside(tab(page, name), SIZES[layout], `${state} tab ${name}`);
        if (layout === "phone-portrait") await expectInside(page.getByRole("button", { name: "Switch instance" }), SIZES[layout], "switcher");
        else await expectInside(page.getByRole("navigation", { name: "Instances" }), SIZES[layout], "rail");
        await expectStateControls(page, state, SIZES[layout]);
      }
    });
  }
}

test("a small phone held sideways gets the phone shell and still fits", async ({ page }) => {
  const size = { width: 667, height: 375 };
  for (const theme of THEMES) {
    await openBare(page, { theme, state: "needs-input", size });
    await expect(frame(page)).toHaveAttribute("data-layout", "phone-landscape");
    await expect(frame(page)).toHaveAttribute("data-shell", "phone");
    await expectNoHorizontalOverflow(page);
    await expectStateControls(page, "needs-input", size);
    await inspectorButton(page).click();
    await expect(page.getByRole("dialog")).toBeVisible();
  }
});

for (const state of STATE_NAMES) {
  test(`state ${state}`, async ({ page }) => {
    const row: StateRow = STATES[state];
    await openBare(page, { state });
    // Scoped to the panel: the rail also says "Working".
    const panel: Locator = page.getByRole("tabpanel", { name: "Conversation" });
    await expect(panel.getByText(row.text).first()).toBeVisible();
    if (row.reason !== undefined) await expect(panel.getByText(row.reason)).toBeVisible();
    await expect(toolRows(page).first()).toHaveCount(row.thread ? 1 : 0);
    await expectStateControls(page, state, SIZES.wide);
    await expect(actionButton(page, "Approve")).toHaveCount(0);
    await expect(actionButton(page, "Deny")).toHaveCount(0);

    if (row.composer === "enabled") {
      await expect(composer(page)).toBeEnabled();
      const before: number = await userMessages(page).count();
      await composer(page).fill("ship it");
      await sendButton(page).click();
      await expect(userMessages(page)).toHaveCount(before + 1);
      await expect(composer(page)).toHaveValue("");
    }
    if (row.composer === "send-disabled") {
      await expect(sendButton(page)).toBeDisabled();
      const before: number = await userMessages(page).count();
      await composer(page).fill("ship it");
      await composer(page).press("Enter");
      await expect(userMessages(page)).toHaveCount(before);
      await expect(composer(page)).toHaveValue("ship it");
    }
    if (row.composer === "disabled") {
      await expect(composer(page)).toBeDisabled();
      await expect(sendButton(page)).toBeDisabled();
    }
  });
}

test("Stop and Retry return the fixture to idle", async ({ page }) => {
  await openBare(page, { state: "working" });
  await actionButton(page, "Stop").click();
  await expect(frame(page)).toHaveAttribute("data-state", "idle");
  await openBare(page, { state: "error" });
  await actionButton(page, "Retry").click();
  await expect(frame(page)).toHaveAttribute("data-state", "idle");
});

test("Open Terminal shows the terminal view and leaves the request pending", async ({ page }) => {
  await openBare(page, { state: "needs-input" });
  await actionButton(page, "Open Terminal").click();
  await expect(tab(page, "Terminal")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tabpanel", { name: "Terminal" })).toBeVisible();
  await tab(page, "Conversation").click();
  await expect(frame(page).getByText(PENDING)).toBeVisible();
});

test("desktop keeps the rail, the tabs and the inspector of today", async ({ page }) => {
  await openBare(page, { view: "terminal" });
  await expect(page.getByRole("tablist", { name: "Session views" }).getByRole("tab")).toHaveText(["Terminal", "Conversation", "Details"]);
  await expect(tab(page, "Terminal")).toHaveAttribute("aria-selected", "true");

  await tab(page, "Terminal").focus();
  await page.keyboard.press("ArrowRight");
  await expect(tab(page, "Conversation")).toBeFocused();
  await expect(tab(page, "Conversation")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("End");
  await expect(tab(page, "Details")).toBeFocused();
  await expect(page.getByRole("tabpanel", { name: "Details" })).toContainText("Provider");
  await page.keyboard.press("Home");
  await expect(tab(page, "Terminal")).toBeFocused();

  await expect(sessionTitle(page)).toHaveText("api-gateway");
  await page.getByRole("navigation", { name: "Instances" }).getByRole("button", { name: "release-ios" }).click();
  await expect(sessionTitle(page)).toHaveText("release-ios");

  for (const layout of ["wide", "narrow", "phone-landscape"] as const) {
    await openBare(page, { layout });
    const wasOpen: boolean = layout === "wide";
    await expect(inspectorButton(page)).toHaveAttribute("aria-expanded", String(wasOpen));
    await inspectorButton(page).click();
    await expect(inspectorButton(page)).toHaveAttribute("aria-expanded", String(!wasOpen));
    await expect(page.getByRole("complementary", { name: "Instance details" })).toHaveCount(wasOpen ? 0 : 1);
    await inspectorButton(page).click();
    await expect(inspectorButton(page)).toHaveAttribute("aria-expanded", String(wasOpen));
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
});

test("the phone keeps its header: inspector and switcher are modal dialogs", async ({ page }) => {
  await openBare(page, { layout: "phone-portrait" });
  await expect(page.getByRole("navigation", { name: "Instances" })).toHaveCount(0);

  for (const opener of ["Inspector", "Switch instance"]) {
    const trigger: Locator = page.getByRole("button", { name: opener, exact: true });
    const dialog: Locator = page.getByRole("dialog");
    const close: Locator = dialog.getByRole("button", { name: "Close dialog" });

    await trigger.click();
    await expect(dialog).toHaveAttribute("aria-modal", "true");
    await expect(close).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(dialog.locator(":focus"), "Shift+Tab stays inside").toHaveCount(1);
    await page.keyboard.press("Tab");
    await expect(close).toBeFocused();
    await close.click();
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();

    await trigger.click();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();

    await trigger.click();
    await page.mouse.click(5, 5);
    await expect(dialog).toHaveCount(0);
  }

  await page.getByRole("button", { name: "Switch instance" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "release-android" }).click();
  await expect(sessionTitle(page)).toHaveText("release-android");
  await expect(page.getByRole("button", { name: "Switch instance" })).toBeFocused();
});

const ROWS: string[] = ["release-android", "release-ios", "api-gateway", "web-app", "docs-site"];
const TOOLS: string[] = ["tool", "tool", "tool"];

test("the Tab order inside the app is exactly its controls", async ({ page }) => {
  const head: string[] = [...ROWS, "Inspector"];
  await openBare(page, { layout: "narrow", view: "terminal" });
  expect(await tabOrder(page)).toEqual([...head, "Terminal"]);
  await openBare(page, { layout: "narrow" });
  expect(await tabOrder(page)).toEqual([...head, "Conversation", ...TOOLS, "Message", "Send"]);
  await openBare(page, { layout: "narrow", state: "error" });
  expect(await tabOrder(page)).toEqual([...head, "Conversation", "Retry", "Open Terminal"]);
  await tab(page, "Details").click();
  expect(await tabOrder(page)).toEqual([...head, "Details", "panel Details"]);

  await openBare(page, { layout: "phone-portrait", view: "terminal" });
  expect(await tabOrder(page)).toEqual(["Inspector", "Switch instance", "Terminal"]);
  await openBare(page, { layout: "phone-portrait" });
  expect(await tabOrder(page)).toEqual(["Inspector", "Switch instance", "Conversation", ...TOOLS, "Message", "Send"]);

  await page.getByRole("button", { name: "Inspector" }).click();
  await expect(page.getByRole("dialog").getByRole("button")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Switch instance" }).click();
  await expect(page.getByRole("dialog").getByRole("button")).toHaveCount(ROWS.length + 1);
});

test("tool rows start collapsed and toggle by click, Enter and Space, with a visible ring", async ({ page }) => {
  await openBare(page);
  const row: Locator = toolRows(page).first();
  const summary: Locator = row.locator("summary");
  await expect(row).not.toHaveAttribute("open");
  await summary.click();
  await expect(row).toHaveAttribute("open");
  await summary.press("Enter");
  await expect(row).not.toHaveAttribute("open");
  await summary.press("Space");
  await expect(row).toHaveAttribute("open");

  await composer(page).focus();
  await page.keyboard.press("Shift+Tab");
  const ring = await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle);
  expect(ring).toBe("solid");
});

test("Enter sends on desktop, Shift+Enter and composition do not", async ({ page }) => {
  await openBare(page);
  const before: number = await userMessages(page).count();
  await composer(page).fill("first");
  await composer(page).press("Shift+Enter");
  await composer(page).pressSequentially("second");
  await expect(composer(page)).toHaveValue("first\nsecond");
  await composer(page).evaluate((element) => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }));
  });
  await expect(userMessages(page)).toHaveCount(before);
  await composer(page).press("Enter");
  await expect(userMessages(page)).toHaveCount(before + 1);
  await expect(composer(page)).toHaveValue("");
});

for (const layout of ["phone-portrait", "phone-landscape"] as const) {
  test(`Enter adds a line and Send sends on ${layout}`, async ({ page }) => {
    await openBare(page, { layout });
    const before: number = await userMessages(page).count();
    await composer(page).fill("first");
    await composer(page).press("Enter");
    await composer(page).pressSequentially("second");
    await expect(composer(page)).toHaveValue("first\nsecond");
    await expect(userMessages(page)).toHaveCount(before);
    await sendButton(page).click();
    await expect(userMessages(page)).toHaveCount(before + 1);
  });
}

test("the draft survives view, tab, theme and session changes and dies on reload", async ({ page }) => {
  await page.goto(PROTOTYPE_URL);
  await page.getByLabel("View", { exact: true }).selectOption("conversation");
  await composer(page).fill("a draft");
  for (const name of ["Terminal", "Details", "Conversation"]) await tab(page, name).click();
  await page.getByLabel("Theme", { exact: true }).selectOption("dark");
  await frame(page).getByRole("button", { name: "web-app" }).click();
  await expect(composer(page)).toHaveValue("a draft");
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
  await page.reload();
  await page.getByLabel("View", { exact: true }).selectOption("conversation");
  await expect(composer(page)).toHaveValue("");
});

const AUTO = [
  { size: SIZES["phone-portrait"], layout: "phone-portrait", shell: "phone" },
  { size: { width: 667, height: 375 }, layout: "phone-landscape", shell: "phone" },
  { size: SIZES["phone-landscape"], layout: "phone-landscape", shell: "desktop" },
  { size: SIZES.narrow, layout: "narrow", shell: "desktop" },
  { size: SIZES.wide, layout: "wide", shell: "desktop" },
];

test("without a layout parameter the window picks layout and shell", async ({ page }) => {
  for (const { size, layout, shell } of AUTO) {
    await openBare(page, { size });
    await expect(frame(page)).toHaveAttribute("data-layout", layout);
    await expect(frame(page)).toHaveAttribute("data-shell", shell);
  }
});

const LONG_DRAFT: string = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n");

for (const size of [{ width: 390, height: 500 }, { width: 844, height: 220 }]) {
  test(`a long draft keeps Send in view at ${size.width}x${size.height}`, async ({ page }) => {
    await openBare(page, { size });
    await composer(page).fill(LONG_DRAFT);
    await expectInside(composer(page), size, "composer");
    await expectInside(sendButton(page), size, "send");
  });
}

for (const size of [SIZES["phone-portrait"], SIZES["phone-landscape"]]) {
  test(`the keyboard does not cover the composer at ${size.width}x${size.height}`, async ({ page }) => {
    // The real keyboard shrinks window.visualViewport, not the layout viewport.
    await page.addInitScript(() => {
      const fakeViewport = Object.assign(new EventTarget(), { height: window.innerHeight });
      Object.defineProperty(window, "visualViewport", { configurable: true, get: () => fakeViewport });
    });
    await openBare(page, { size });
    const layout: string | null = await frame(page).getAttribute("data-layout");
    await composer(page).fill(LONG_DRAFT);
    const visible: number = size.height > 500 ? size.height - 300 : 220;
    await page.evaluate((height) => {
      const viewport = window.visualViewport as unknown as EventTarget & { height: number };
      viewport.height = height;
      viewport.dispatchEvent(new Event("resize"));
    }, visible);
    await expect(frame(page)).toHaveCSS("height", `${visible}px`);
    await expect(frame(page)).toHaveAttribute("data-layout", layout!);
    await expect(composer(page)).toBeFocused();
    await expectInside(composer(page), { width: size.width, height: visible }, "composer");
    await expectInside(sendButton(page), { width: size.width, height: visible }, "send");
  });
}

test("the notes specify the behavior and ask the open questions", () => {
  const notes: string = readRepo("../../docs/mi-3.0/ux/README.md");
  for (const heading of ["Composer", "Tool rows", "Spacing", "Focus", "Keyboard", "States", "Drawn only", "Open questions"]) {
    expect(notes, heading).toMatch(new RegExp(`^## ${heading}`, "m"));
  }
  expect(notes).toContain("Terminal is the default view");
  const questions: string = notes.slice(notes.indexOf("## Open questions"));
  for (const topic of [/tab order/i, /landscape/i, /Needs you/, /Board card/i, /Terminal\/Board/]) expect(questions).toMatch(topic);
});

for (const layout of LAYOUTS) {
  for (const theme of THEMES) {
    test(`axe ${layout} ${theme}`, async ({ page }) => {
      await openBare(page, { layout, theme, state: "needs-input" });
      await toolRows(page).first().locator("summary").click();
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    });
  }
}

test("axe passes every other state and both phone dialogs", async ({ page }) => {
  for (const state of STATE_NAMES) {
    await openBare(page, { layout: "phone-portrait", state });
    expect((await new AxeBuilder({ page }).analyze()).violations, state).toEqual([]);
  }
  for (const opener of ["Inspector", "Switch instance"]) {
    await page.getByRole("button", { name: opener, exact: true }).click();
    expect((await new AxeBuilder({ page }).analyze()).violations, opener).toEqual([]);
    await page.keyboard.press("Escape");
  }
});

// The request state has the most on screen: it covers every layout and theme.
for (const layout of LAYOUTS) {
  for (const theme of THEMES) {
    test(`snapshot needs-input ${layout} ${theme}`, async ({ page }) => {
      await openBare(page, { layout, theme, state: "needs-input" });
      await expect(page).toHaveScreenshot(`needs-input-${layout}-${theme}.png`);
    });
  }
}
for (const state of STATE_NAMES.filter((name) => name !== "needs-input")) {
  test(`snapshot ${state} phone-portrait light`, async ({ page }) => {
    await openBare(page, { layout: "phone-portrait", state });
    await expect(page).toHaveScreenshot(`${state}-phone-portrait-light.png`);
  });
}
for (const layout of ["wide", "phone-portrait"] as const) {
  test(`snapshot terminal ${layout} light`, async ({ page }) => {
    await openBare(page, { layout, view: "terminal" });
    await expect(page).toHaveScreenshot(`terminal-${layout}-light.png`);
  });
}
