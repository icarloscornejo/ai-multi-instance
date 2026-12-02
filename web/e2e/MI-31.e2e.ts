import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { AgentStatesResponse, Instance } from "../src/types";
import { FIXED_ISO, INSTANCES, THEMES, mockApi, type Theme } from "./fixtures";

const instance = (id: string, extra: Partial<Instance> = {}): Instance => ({ ...INSTANCES[0], id, label: id, tmuxSession: id, ...extra });
const list = (): Instance[] => [
  instance("plain-one"),
  instance("kestra", { orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7 } } }),
  instance("plain-two"),
  instance("child-a", { parentId: "kestra" }),
];
const STATES: AgentStatesResponse = { "child-a": { state: "idle", updatedAt: FIXED_ISO } };
const EXIT = "Control+Shift+Period";

interface World {
  // Input frames without xterm's focus reports (ESC[I, ESC[O), which are not keys.
  keys: string[];
  orders: string[][];
  renames: string[];
  releaseDetach: () => void;
}

async function openApp(page: Page, { theme = "light" as Theme, deleteWarning = "", width = 1440 } = {}): Promise<World> {
  await page.setViewportSize({ width, height: width > 767 ? 900 : 844 });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript((stored: string) => localStorage.setItem("ccdash.theme", stored), theme);
  await mockApi(page, "app");
  let release: () => void = () => {};
  const held: Promise<void> = new Promise((resolve) => (release = resolve));
  const world: World = { keys: [], orders: [], renames: [], releaseDetach: () => release() };
  let instances: Instance[] = list();
  await page.route(
    (url) => url.pathname.startsWith("/api/instances") || url.pathname === "/api/history",
    async (route) => {
      const request = route.request();
      const method: string = request.method();
      const { pathname } = new URL(request.url());
      const json = (body: unknown): Promise<void> => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
      const one = /^\/api\/instances\/([^/]+)(\/detach)?$/.exec(pathname);
      if (method === "PUT" && pathname === "/api/instances/order") {
        const { order } = request.postDataJSON() as { order: string[] };
        world.orders.push(order);
        instances = order.map((id) => instances.find((entry) => entry.id === id) as Instance);
        return json(instances);
      }
      if (one !== null && method === "PATCH") {
        const body = request.postDataJSON() as Partial<Instance>;
        world.renames.push(`${one[1]} ${body.label}`);
        instances = instances.map((entry) => (entry.id === one[1] ? { ...entry, ...body } : entry));
        return json(instances.find((entry) => entry.id === one[1]));
      }
      if (one !== null && method === "POST" && one[2] !== undefined) {
        await held;
        instances = instances.map((entry) => (entry.id === one[1] ? { ...entry, parentId: undefined } : entry));
        return json({ id: one[1], detached: true });
      }
      if (one !== null && method === "DELETE") {
        instances = instances.filter((entry) => entry.id !== one[1]);
        return json({ warning: deleteWarning });
      }
      if (method !== "GET") return route.fallback();
      if (pathname === "/api/history") return json([]);
      if (pathname === "/api/instances") return json(instances);
      if (pathname === "/api/instances/agent-states") return json(STATES);
      if (pathname.endsWith("/session-data")) return json({ snapshot: null, stale: false, updatedAt: null });
      return route.fallback();
    },
  );
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/"),
    (socket) => {
      let greeted = false;
      socket.onMessage((message) => {
        const frame = JSON.parse(String(message)) as { type: string; data?: string };
        if (frame.type === "input" && !/^\x1b\[[IO]$/.test(frame.data ?? "")) world.keys.push(frame.data ?? "");
        if (frame.type !== "ping") return;
        // Little output, so the xterm viewport never becomes a tab stop of its own.
        if (!greeted) socket.send("$ ok\r\n");
        greeted = true;
        socket.send(Buffer.alloc(0));
      });
    },
  );
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  // The desktop terminal may take the focus a couple of frames after it mounts; a test that
  // focuses something earlier would lose it to that.
  if (width > 767) {
    await expect(textarea(page)).toHaveCount(1);
    await page.evaluate(
      () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())))),
    );
  }
  return world;
}

const rail = (page: Page): Locator => page.locator("aside").first();
const row = (page: Page, name: string): Locator => rail(page).getByRole("button", { name: new RegExp(`^${name}`) });
const textarea = (page: Page): Locator => page.locator(".xterm:visible .xterm-helper-textarea");
const panel = (page: Page): Locator => page.getByRole("dialog", { name: "child-a", exact: true });
const button = (scope: Locator | Page, name: string): Locator => scope.getByRole("button", { name, exact: true });

async function openPanel(page: Page): Promise<Locator> {
  await row(page, "kestra").click();
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Board" }).click();
  const card: Locator = page.locator("button[data-board-card]").filter({ hasText: "child-a" });
  await card.focus();
  await page.keyboard.press("Enter");
  await expect(panel(page).getByRole("heading", { name: "child-a" })).toBeFocused();
  await expect(panel(page).locator(".xterm:visible")).toHaveCount(1);
  return card;
}

async function scan(page: Page, selector: string, disabled: string[] = []): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).include(selector).exclude(".xterm").disableRules(disabled).analyze();
  expect(violations.map((violation) => `${violation.id}: ${violation.nodes[0]?.html}`), selector).toEqual([]);
}

test("the exit shortcut leaves the terminal without typing, plain Tab still goes to the agent", async ({ page }) => {
  const world = await openApp(page);
  await textarea(page).focus();
  await page.keyboard.press("Tab");
  await expect.poll(() => world.keys).toEqual(["\t"]);
  await expect(textarea(page)).toBeFocused();
  await page.keyboard.press(EXIT);
  await expect(page.getByRole("banner").locator("button[aria-expanded]")).toBeFocused();
  expect(world.keys).toEqual(["\t"]);
});

test("Settings no longer lists the shortcuts", async ({ page }) => {
  await openApp(page);
  await button(page, "Settings").click();
  await expect(page.getByRole("heading", { name: "Your workspace" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Keyboard shortcuts" })).toHaveCount(0);
});

test("first run Setup has no shortcut list", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockApi(page, "setup");
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Agents" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Keyboard shortcuts" })).toHaveCount(0);
});

test("F2 renames a normal and a child row, focus comes back to the row", async ({ page }) => {
  const world = await openApp(page);
  for (const [name, next] of [["plain-two", "renamed-two"], ["child-a", "renamed-child"]]) {
    await row(page, name).focus();
    await page.keyboard.press("F2");
    await expect(rail(page).getByRole("textbox", { name: "Instance name" })).toBeFocused();
    await scan(page, "aside", ["color-contrast"]);
    await page.keyboard.type(next);
    await page.keyboard.press("Enter");
    await expect(row(page, next)).toBeFocused();
  }
  await expect.poll(() => world.renames).toEqual(["plain-two renamed-two", "child-a renamed-child"]);

  await row(page, "plain-one").focus();
  for (const key of ["Escape", "Enter"]) {
    await page.keyboard.press("F2");
    if (key === "Enter") await page.keyboard.press("Backspace");
    else await page.keyboard.type("discarded");
    await page.keyboard.press(key);
    await expect(row(page, "plain-one")).toBeFocused();
  }
  expect(world.renames).toHaveLength(2);

  // Tab commits on blur and focus keeps moving forward.
  await page.keyboard.press("F2");
  await page.keyboard.type("tabbed");
  await page.keyboard.press("Tab");
  await expect.poll(() => world.renames.at(-1)).toBe("plain-one tabbed");
  await expect(row(page, "tabbed")).not.toBeFocused();
  await expect(textarea(page)).not.toBeFocused();
  await scan(page, "aside", ["color-contrast"]);
});

test("Alt+arrows reorder normal instances only", async ({ page }) => {
  const world = await openApp(page);
  await row(page, "plain-one").focus();
  await page.keyboard.press("Alt+ArrowUp");
  await page.keyboard.press("Alt+ArrowDown");
  await expect.poll(() => world.orders).toEqual([["plain-two", "kestra", "plain-one", "child-a"]]);
  await expect(row(page, "plain-one")).toBeFocused();
  await expect(rail(page).locator("[data-move-announcer]")).toHaveText("plain-one moved to position 2 of 2");
  await page.keyboard.press("Alt+ArrowDown");
  await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(() => world.orders.at(-1)).toEqual(["plain-one", "kestra", "plain-two", "child-a"]);
  await expect(row(page, "plain-one")).toBeFocused();
  for (const name of ["kestra", "child-a"]) {
    await row(page, name).focus();
    await page.keyboard.press("Alt+ArrowUp");
    await page.keyboard.press("Alt+ArrowDown");
  }
  expect(world.orders).toHaveLength(2);
});

test("focus cycles inside the side panel and returns to the opener", async ({ page }) => {
  const world = await openApp(page);
  const card: Locator = await openPanel(page);
  const open: Locator = panel(page);
  const first: Locator = button(open, "Previous session");
  const last: Locator = open.locator("button:visible").filter({ hasText: "A+" });

  // The title has nothing before it: Shift+Tab wraps to the last control.
  await page.keyboard.press("Shift+Tab");
  await expect(last).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(first).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(last).toBeFocused();

  // Forward reaches the terminal, which keeps Tab; the shortcut leaves it inside the panel.
  await first.focus();
  for (let step = 0; step < 20; step += 1) {
    if (await textarea(page).evaluate((element) => element === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(textarea(page)).toBeFocused();
  await page.keyboard.press(EXIT);
  await expect(button(open, "Detach")).toBeFocused();
  expect(world.keys).toEqual([]);

  // A control that unmounts drops focus to the body.
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.keyboard.press("Tab");
  await expect(first).toBeFocused();
  await scan(page, "[data-session-panel]", ["color-contrast"]);

  await page.keyboard.press("Escape");
  await expect(card).toBeFocused();
});

test("the Detach confirm keeps the cycle, also while the request is pending", async ({ page }) => {
  const world = await openApp(page);
  await openPanel(page);
  await button(panel(page), "Detach").click();
  const confirm: Locator = page.getByRole("dialog", { name: "Detach session" });
  await button(confirm, "Detach").focus();
  await page.keyboard.press("Tab");
  await expect(button(confirm, "Close dialog")).toBeFocused();
  await button(confirm, "Detach").click();
  await expect(button(confirm, "Detach")).toBeDisabled();
  await page.keyboard.press("Tab");
  await expect(button(confirm, "Close dialog")).toBeFocused();
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.keyboard.press("Shift+Tab");
  await expect(button(confirm, "Keep linked")).toBeFocused();
  world.releaseDetach();
});

// The WebGL renderer leaves no text to measure, so the saved size per scope is what is checked.
const savedSize = (page: Page, key: string): Promise<string | null> => page.evaluate((name) => localStorage.getItem(name), key);

test("the panel terminal zooms on its own, the main view keeps its size", async ({ page }) => {
  await openApp(page);
  await openPanel(page);
  await button(panel(page), "Increase terminal font size").click();
  await expect.poll(() => savedSize(page, "ccdash.panelFontSize")).toBe("14");
  expect(await savedSize(page, "ccdash.fontSize")).toBeNull();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await row(page, "plain-one").click();
  await button(page, "Decrease terminal font size").click();
  await expect.poll(() => savedSize(page, "ccdash.fontSize")).toBe("12");
  expect(await savedSize(page, "ccdash.panelFontSize")).toBe("14");
});

test("a Cancel session warning keeps focus in its dialog after the panel is gone", async ({ page }) => {
  await openApp(page, { deleteWarning: "The worktree could not be removed." });
  await openPanel(page);
  await button(panel(page), "Cancel session").click();
  const confirm: Locator = page.getByRole("dialog").last();
  await button(confirm, "Cancel session").click();
  await expect(confirm).toContainText("could not be removed");
  await expect(panel(page)).toHaveCount(0);
  for (let step = 0; step < 4; step += 1) {
    await page.keyboard.press("Tab");
    expect(await confirm.evaluate((dialog) => dialog.contains(document.activeElement))).toBe(true);
  }
  // The opener card went with the child, so the screen underneath takes the focus.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("region", { name: "Board", exact: true }).locator("h2")).toBeFocused();
});

// WCAG contrast of the top border against what surrounds the field.
function borderContrast(field: Locator): Promise<{ ratio: number; color: string }> {
  return field.evaluate((element) => {
    type Rgba = [number, number, number, number];
    const parse = (value: string): Rgba => {
      const parts: number[] = (value.match(/[\d.]+/g) ?? []).map(Number);
      return [parts[0], parts[1], parts[2], parts[3] ?? 1];
    };
    const over = (top: Rgba, base: Rgba): Rgba => [0, 1, 2].map((i) => top[i] * top[3] + base[i] * (1 - top[3])).concat(1) as Rgba;
    const layers: Rgba[] = [];
    for (let node = element.parentElement; node !== null; node = node.parentElement) {
      layers.unshift(parse(getComputedStyle(node).backgroundColor));
    }
    const surface: Rgba = layers.reduce((base, layer) => over(layer, base), [255, 255, 255, 1] as Rgba);
    const color: string = getComputedStyle(element).borderTopColor;
    const luminance = (rgb: Rgba): number =>
      [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
        const channel: number = rgb[i] / 255;
        return sum + weight * (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
      }, 0);
    const [high, low] = [luminance(over(parse(color), surface)), luminance(surface)].sort((a, b) => b - a);
    return { ratio: (high + 0.05) / (low + 0.05), color };
  });
}

async function expectBorders(fields: Locator): Promise<void> {
  await expect(fields.first()).toBeVisible();
  // Autofocus would measure the focus color instead of the resting one.
  await fields.page().evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (const field of await fields.all()) {
    const { ratio } = await borderContrast(field);
    expect(ratio, await field.evaluate((element) => element.outerHTML.slice(0, 120))).toBeGreaterThanOrEqual(3);
  }
}

const FIELDS = 'input:not([type="checkbox"]):not([type="radio"]):visible, select:visible';

for (const theme of THEMES) {
  test(`field borders reach 3:1, ${theme}`, async ({ page }) => {
    await openApp(page, { theme });
    await page.getByTitle("New instance").first().click();
    const create: Locator = page.getByRole("dialog", { name: "New instance" });
    await expectBorders(create.locator(FIELDS));
    const picker: Locator = create.getByRole("button", { name: /Change/ });
    await expectBorders(picker);

    // The taken name keeps its red border, focused or not.
    const name: Locator = create.locator("input:visible").first();
    await name.fill("plain-one");
    const red: string = await page.evaluate(() => {
      const probe: HTMLElement = document.body.appendChild(document.createElement("div"));
      probe.style.color = "var(--color-diff-removed)";
      const color: string = getComputedStyle(probe).color;
      probe.remove();
      return color;
    });
    await expect.poll(async () => (await borderContrast(name)).color).toBe(red);
    await name.blur();
    await expect.poll(async () => (await borderContrast(name)).color).toBe(red);
    expect((await borderContrast(name)).ratio).toBeGreaterThanOrEqual(3);

    await picker.click();
    const source: Locator = page.getByRole("dialog", { name: "Choose source" });
    await source.getByPlaceholder("Search or browse...").fill("feature/brand-new");
    await source.getByRole("button", { name: /feature\/brand-new/ }).click();
    await expectBorders(source.locator(FIELDS));
    await scan(page, '[role="dialog"]', ["color-contrast", "region"]);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");

    await button(page, "History").click();
    await expectBorders(page.getByRole("region", { name: "History" }).locator(FIELDS));
    await button(page, "Settings").click();
    await expectBorders(page.locator(FIELDS));
  });

  test(`gate and mobile sheet borders reach 3:1, ${theme}`, async ({ page }) => {
    await openApp(page, { theme, width: 390 });
    await page.getByText("plain-one", { exact: true }).first().click();
    await page.getByTitle("More").click();
    await button(page, "Instance settings").click();
    await expectBorders(page.getByRole("textbox", { name: "Label" }));

    const gate: Page = await page.context().newPage();
    await gate.addInitScript((stored: string) => localStorage.setItem("ccdash.theme", stored), theme);
    await mockApi(gate, "login");
    await gate.goto("/");
    await expectBorders(gate.getByRole("textbox", { name: "Password" }).or(gate.getByLabel("Password")));
  });
}
