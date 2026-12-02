import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import {
  FIXED_ISO,
  REMOTE_COMMIT,
  REQUIRED_BLOCKED,
  REQUIRED_OPEN,
  THEMES,
  UPDATE_STATES,
  VIEWPORTS,
  installApiTable,
  isMobileWidth,
  mockApi,
  stubTerminalSocket,
  type ApiTable,
  type TableReply,
  type Theme,
} from "./fixtures";

// Screens and states of the login, retry and update family. Unlike screens.e2e.ts this file owns
// its failures on purpose (401, 500, aborted requests), so its console guard lets the browser's
// "Failed to load resource" line through and keeps failing on anything else.

const CHECK = "POST /api/update/check";
const APPLY = "POST /api/update/apply";
const RESET = "POST /api/update/reset";
const LOGIN = "POST /api/auth/login";
const CONFIG = "GET /api/config";
const INSTANCES_LIST = "GET /api/instances";

const AXE_BASELINE: Record<string, string[]> = JSON.parse(
  readFileSync(new URL("./axe-baseline.json", import.meta.url), "utf-8"),
);
const PRINT_AXE = process.env.E2E_PRINT_AXE === "1";

const settle = (page: Page): Promise<void> =>
  page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

const sleep = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

interface PageSetup {
  table: ApiTable;
  unmocked: string[];
  pageErrors: string[];
}

async function setupPage(
  page: Page,
  options: { width: number; height: number; theme: Theme; base: "app" | "login"; fixedTime?: boolean },
): Promise<PageSetup> {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) {
      pageErrors.push(`console.error: ${message.text()}`);
    }
  });
  await page.setViewportSize({ width: options.width, height: options.height });
  if (options.fixedTime !== false) {
    await page.clock.setFixedTime(FIXED_ISO);
  }
  await page.addInitScript(
    ([storedTheme, remoteCommit]: [Theme, string]) => {
      localStorage.setItem("ccdash.theme", storedTheme);
      // The popover opens by itself once per remote commit; seeding keeps it out of the way.
      localStorage.setItem("ccdash.updatePopoverShownCommit", remoteCommit);
    },
    [options.theme, REMOTE_COMMIT] as [Theme, string],
  );
  const unmocked = await mockApi(page, options.base);
  const table = await installApiTable(page);
  await stubTerminalSocket(page);
  return { table, unmocked, pageErrors };
}

async function findHorizontalOverflow(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const offenders: string[] = [];
    const root = document.documentElement;
    if (root.scrollWidth > root.clientWidth) {
      offenders.push(`document ${root.scrollWidth} > ${root.clientWidth}`);
    }
    document.querySelectorAll<HTMLElement>(".overflow-y-auto").forEach((element) => {
      if (element.scrollWidth > element.clientWidth) {
        offenders.push(`${element.tagName.toLowerCase()} ${element.scrollWidth} > ${element.clientWidth}`);
      }
    });
    return offenders;
  });
}

async function expectNoNewAxeRules(page: Page, key: string, include: string): Promise<void> {
  const violated = (await new AxeBuilder({ page }).include(include).analyze()).violations.map((violation) => violation.id).sort();
  if (PRINT_AXE) {
    console.log(`AXE ${JSON.stringify({ [key]: violated })}`);
    return;
  }
  // Only these two are still open; older entries for fixed rules no longer excuse anything.
  const known: string[] = (AXE_BASELINE[key] ?? []).filter((rule) => rule === "color-contrast" || rule === "region");
  expect(violated.filter((ruleId) => !known.includes(ruleId)), "accessibility rules newly violated").toEqual([]);
}

async function finishVisualCheck(
  page: Page,
  setup: PageSetup,
  name: string,
  width: number,
  theme: Theme,
  target: Locator,
  axeInclude: string,
): Promise<void> {
  await settle(page);
  expect(await findHorizontalOverflow(page), "horizontal overflow").toEqual([]);
  expect(setup.pageErrors, "page errors").toEqual([]);
  expect(setup.unmocked, "API calls without a mock").toEqual([]);
  // The mask paints over everything inside the terminal's box, dialog included, so with a dialog
  // open the terminal is hidden instead and the dialog stays in the picture.
  const dialogOpen: boolean = (await page.getByRole("dialog").count()) > 0;
  if (dialogOpen) {
    await page.addStyleTag({ content: ".xterm { visibility: hidden; }" });
  }
  await expect(target).toHaveScreenshot(`${name}-${width}-${theme}.png`, {
    mask: dialogOpen ? [] : [page.locator(".xterm")],
  });
  await expectNoNewAxeRules(page, `states:${name}:${theme}:${width}`, axeInclude);
}

// ---- Login ----

const passwordInput = (page: Page): Locator => page.getByLabel("Password");
const goButton = (page: Page): Locator => page.getByRole("button", { name: /^(Go|…)$/ });

type LoginStep = "empty" | "typed" | "error";

for (const viewport of VIEWPORTS) {
  for (const theme of THEMES) {
    for (const step of ["empty", "typed", "error"] as LoginStep[]) {
      test(`login-${step} ${viewport.width}x${viewport.height} ${theme}`, async ({ page }) => {
        const setup = await setupPage(page, { ...viewport, theme, base: "login" });
        setup.table.set(LOGIN, { status: 401, body: { error: "Incorrect password." } });
        await page.goto("/");
        await expect(passwordInput(page)).toBeVisible();
        if (step !== "empty") {
          await passwordInput(page).fill("wrong-password");
        }
        if (step === "error") {
          await goButton(page).click();
          await expect(page.getByRole("alert")).toHaveText("Incorrect password.");
        }
        await finishVisualCheck(page, setup, `login-${step}`, viewport.width, theme, page.locator("body"), "body");
      });
    }
  }
}

test("login: Go follows the field and the request, the 401 sits between input and Go", async ({ page }) => {
  const setup = await setupPage(page, { width: 1280, height: 800, theme: "light", base: "login" });
  await page.goto("/");
  await expect(passwordInput(page)).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveCount(1);
  await expect(page.getByRole("button")).toHaveCount(1);
  await expect(goButton(page)).toBeDisabled();

  await passwordInput(page).fill("secret");
  await expect(goButton(page)).toBeEnabled();

  const held = setup.table.hold(LOGIN);
  await goButton(page).click();
  await expect(page.getByRole("button", { name: "…" })).toBeDisabled();
  held.release({ status: 401, body: { error: "Incorrect password." } });

  const alert = page.getByRole("alert");
  await expect(alert).toHaveText("Incorrect password.");
  await expect(goButton(page)).toBeEnabled();
  await expect(passwordInput(page)).toHaveValue("secret");
  const inputBox = await passwordInput(page).boundingBox();
  const alertBox = await alert.boundingBox();
  const goBox = await goButton(page).boundingBox();
  expect(inputBox !== null && alertBox !== null && goBox !== null).toBe(true);
  expect(alertBox!.y).toBeGreaterThanOrEqual(inputBox!.y + inputBox!.height - 1);
  expect(goBox!.y).toBeGreaterThanOrEqual(alertBox!.y + alertBox!.height - 1);
});

test("a 401 after the workspace loaded opens the login gate", async ({ page }) => {
  const setup = await setupPage(page, { width: 1280, height: 800, theme: "light", base: "app" });
  await page.goto("/");
  await expect(page.getByTitle("New instance").first()).toBeVisible();
  setup.table.set(INSTANCES_LIST, { status: 401, body: { error: "Unauthorized" } });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByPlaceholder("Password")).toBeVisible();
});

// ---- Connection lost and server error ----

const CONNECTION_HEADING = "Reconnecting to the local server";
const SERVER_HEADING = "Something went wrong on the server";

for (const viewport of VIEWPORTS) {
  for (const theme of THEMES) {
    test(`connection-lost ${viewport.width}x${viewport.height} ${theme}`, async ({ page }) => {
      const setup = await setupPage(page, { ...viewport, theme, base: "app" });
      setup.table.set(CONFIG, { abort: true });
      await page.goto("/");
      await expect(page.getByRole("heading", { name: CONNECTION_HEADING })).toBeVisible({ timeout: 10_000 });
      await finishVisualCheck(page, setup, "connection-lost", viewport.width, theme, page.locator("body"), "body");
    });

    test(`server-error ${viewport.width}x${viewport.height} ${theme}`, async ({ page }) => {
      const setup = await setupPage(page, { ...viewport, theme, base: "app" });
      setup.table.set(INSTANCES_LIST, { status: 500, body: { error: "Unexpected failure" } });
      await page.goto("/");
      await expect(page.getByRole("heading", { name: SERVER_HEADING })).toBeVisible({ timeout: 10_000 });
      await finishVisualCheck(page, setup, "server-error", viewport.width, theme, page.locator("body"), "body");
    });
  }
}

// The 1.5 s display timer arms only when the first load failure is processed, so the specs below
// hold that request, pause the clock, release the failure and wait for a probe on setTimeout
// before moving fake time. Nothing else may move the clock while it is paused.
async function loadFailureOnPausedClock(page: Page, failing: { key: string; reply: TableReply }): Promise<PageSetup> {
  await page.clock.install({ time: new Date(FIXED_ISO) });
  await page.addInitScript(() => {
    const originalSetTimeout = window.setTimeout.bind(window);
    window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
      if (timeout === 1500) {
        (window as unknown as { __loadFailureTimerArmed: boolean }).__loadFailureTimerArmed = true;
      }
      return originalSetTimeout(handler, timeout, ...args);
    }) as typeof window.setTimeout;
  });
  const setup = await setupPage(page, { width: 1280, height: 800, theme: "light", base: "app", fixedTime: false });
  const held = setup.table.hold(failing.key);
  setup.table.set(failing.key, failing.reply);
  await page.goto("/");
  await page.clock.pauseAt(new Date(Date.parse(FIXED_ISO) + 20_000));
  const settled = failing.reply.abort === true
    ? page.waitForEvent("requestfailed", (request) => request.url().endsWith(failing.key.split(" ")[1]))
    : page.waitForResponse((response) => response.url().endsWith(failing.key.split(" ")[1]));
  held.release(failing.reply);
  await settled;
  await page.waitForFunction(() => (window as unknown as { __loadFailureTimerArmed?: boolean }).__loadFailureTimerArmed === true);
  return setup;
}

const FAILURES = [
  { name: "connection lost", key: CONFIG, reply: { abort: true } as TableReply, heading: CONNECTION_HEADING },
  { name: "server error", key: INSTANCES_LIST, reply: { status: 500, body: { error: "Unexpected failure" } } as TableReply, heading: SERVER_HEADING },
];

for (const failure of FAILURES) {
  test(`${failure.name} shows a full screen at 1.5 s, not before`, async ({ page }) => {
    await loadFailureOnPausedClock(page, failure);
    const heading = page.getByRole("heading", { name: failure.heading });
    await page.clock.runFor(0);
    await page.clock.runFor(1499);
    await expect(heading).toHaveCount(0);
    await page.clock.runFor(1);
    await expect(heading).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
}

test("both retry screens are monochrome, with no error color anywhere", async ({ page }) => {
  const redElements = (): Promise<number> =>
    page.evaluate(() => {
      const probe = document.createElement("div");
      probe.style.color = "var(--color-diff-removed)";
      document.body.appendChild(probe);
      const red = getComputedStyle(probe).color;
      probe.remove();
      let offenders = 0;
      document.querySelectorAll<HTMLElement>("body *").forEach((element) => {
        const style = getComputedStyle(element);
        if ([style.color, style.backgroundColor, style.borderTopColor].includes(red)) {
          offenders += 1;
        }
      });
      return offenders;
    });

  const first = await setupPage(page, { width: 1280, height: 800, theme: "light", base: "app" });
  first.table.set(CONFIG, { abort: true });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: CONNECTION_HEADING })).toBeVisible({ timeout: 10_000 });
  expect(await redElements()).toBe(0);

  first.table.clear(CONFIG);
  first.table.set(INSTANCES_LIST, { status: 500, body: { error: "Unexpected failure" } });
  await page.getByRole("button", { name: "Retry now" }).click();
  await expect(page.getByRole("heading", { name: SERVER_HEADING })).toBeVisible({ timeout: 10_000 });
  expect(await redElements()).toBe(0);
});

test("online brings the workspace back by itself, with no retry timer to credit", async ({ page }) => {
  const setup = await loadFailureOnPausedClock(page, FAILURES[0]);
  await page.clock.runFor(0);
  await page.clock.runFor(1500);
  const heading = page.getByRole("heading", { name: CONNECTION_HEADING });
  await expect(heading).toBeVisible();
  // Every request the app already sent must be answered, and none may be on its way.
  await sleep(400);
  const callsBefore = setup.table.calls(CONFIG);
  setup.table.clear(CONFIG);
  await sleep(400);
  expect(setup.table.calls(CONFIG)).toBe(callsBefore);
  await expect(heading).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByTitle("New instance").first()).toBeVisible();
});

test("the automatic retry brings the workspace back once the server answers", async ({ page }) => {
  const setup = await loadFailureOnPausedClock(page, FAILURES[0]);
  await page.clock.runFor(0);
  await page.clock.runFor(1500);
  await expect(page.getByRole("heading", { name: CONNECTION_HEADING })).toBeVisible();
  setup.table.clear(CONFIG);
  for (let step = 0; step < 6; step += 1) {
    await page.clock.runFor(1_000);
    await sleep(100);
  }
  await expect(page.getByTitle("New instance").first()).toBeVisible();
});

// ---- Update modal, reset confirm, banner, popover ----

type UpdateStateName = "checking" | "offline" | "current" | "available" | "applying" | "restart" | "blocked" | "diverged";

interface UpdateStateSpec {
  name: UpdateStateName;
  statusText: RegExp;
  prepare: (table: ApiTable) => void;
  // Runs once the modal is open, for states that need a click or a held request.
  reach?: (page: Page, table: ApiTable) => Promise<void>;
}

const UPDATE_STATE_SPECS: UpdateStateSpec[] = [
  { name: "checking", statusText: /Checking for updates…/, prepare: (table) => table.set(CHECK, { body: UPDATE_STATES.current }) },
  { name: "offline", statusText: /Could not reach update server\./, prepare: (table) => table.set(CHECK, { abort: true }) },
  { name: "current", statusText: /You are up to date\./, prepare: (table) => table.set(CHECK, { body: UPDATE_STATES.current }) },
  { name: "available", statusText: /3 commits behind/, prepare: (table) => table.set(CHECK, { body: UPDATE_STATES.available }) },
  {
    name: "applying",
    statusText: /Applying update/,
    prepare: (table) => table.set(CHECK, { body: UPDATE_STATES.available }),
    reach: async (page, table) => {
      table.hold(APPLY);
      await page.getByRole("button", { name: "Apply update" }).click();
    },
  },
  { name: "restart", statusText: /Update applied\. Restart pending\./, prepare: (table) => table.set(CHECK, { body: UPDATE_STATES.restart }) },
  { name: "blocked", statusText: /Local changes prevent updating\./, prepare: (table) => table.set(CHECK, { body: UPDATE_STATES.blocked }) },
  { name: "diverged", statusText: /Local commits have diverged\./, prepare: (table) => table.set(CHECK, { body: UPDATE_STATES.diverged }) },
];

const updateDialog = (page: Page): Locator => page.getByRole("dialog", { name: "Update" });
const openUpdateButton = (page: Page): Locator => page.getByRole("button", { name: "Open update screen" });

// Every viewport reaches the modal the same way: the first check makes the required banner show
// (the only entry on mobile), the modal's own check then gets the reply under test.
async function openUpdateModal(page: Page, setup: PageSetup, spec: UpdateStateSpec): Promise<void> {
  setup.table.queue(CHECK, { body: REQUIRED_BLOCKED });
  spec.prepare(setup.table);
  await page.goto("/");
  await expect(openUpdateButton(page)).toBeVisible();
  // The checking state is captured with its check still pending: the hold is never released.
  if (spec.name === "checking") {
    setup.table.hold(CHECK);
  }
  await openUpdateButton(page).click();
  await expect(updateDialog(page)).toBeVisible();
  if (spec.reach !== undefined) {
    await expect(page.getByRole("button", { name: "Apply update" })).toBeVisible();
    await spec.reach(page, setup.table);
  }
  await expect(updateDialog(page).getByRole("status")).toHaveText(spec.statusText);
}

for (const spec of UPDATE_STATE_SPECS) {
  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      test(`update-${spec.name} ${viewport.width}x${viewport.height} ${theme}`, async ({ page }) => {
        const setup = await setupPage(page, { ...viewport, theme, base: "app" });
        await openUpdateModal(page, setup, spec);
        await finishVisualCheck(page, setup, `update-${spec.name}`, viewport.width, theme, updateDialog(page), '[role="dialog"]');
      });
    }
  }
}

for (const viewport of VIEWPORTS) {
  test(`update compare puts Current and Latest ${isMobileWidth(viewport.width) ? "stacked" : "side by side"} at ${viewport.width}`, async ({ page }) => {
    const setup = await setupPage(page, { ...viewport, theme: "light", base: "app" });
    await openUpdateModal(page, setup, UPDATE_STATE_SPECS.find((spec) => spec.name === "available")!);
    const current = await updateDialog(page).getByText("Current", { exact: true }).boundingBox();
    const latest = await updateDialog(page).getByText("Latest", { exact: true }).boundingBox();
    expect(current !== null && latest !== null).toBe(true);
    if (isMobileWidth(viewport.width)) {
      expect(latest!.y).toBeGreaterThan(current!.y + current!.height);
    } else {
      expect(latest!.x).toBeGreaterThan(current!.x + current!.width);
      expect(Math.abs(latest!.y - current!.y)).toBeLessThan(4);
    }
  });
}

const UPDATE_FOOTERS: Record<UpdateStateName, string[]> = {
  checking: ["Close"],
  offline: ["Close"],
  current: ["Close"],
  available: ["Close", "Apply update"],
  applying: ["Close"],
  restart: ["Close", "Restart"],
  blocked: ["Close"],
  diverged: ["Close", "Reset and update"],
};

for (const spec of UPDATE_STATE_SPECS) {
  test(`update ${spec.name} shows only the V4 actions and sections`, async ({ page }) => {
    const setup = await setupPage(page, { width: 1280, height: 800, theme: "light", base: "app" });
    await openUpdateModal(page, setup, spec);
    const dialog = updateDialog(page);
    await expect(dialog.locator("[data-update-footer] button")).toHaveText(UPDATE_FOOTERS[spec.name]);
    await expect(dialog.getByRole("button", { name: "Close", exact: true })).toBeEnabled();
    await expect(dialog.getByRole("heading", { name: "What’s new" })).toHaveCount(spec.name === "available" ? 1 : 0);
  });
}

test("an apply that comes back blocked shows the reason and no Apply", async ({ page }) => {
  const setup = await setupPage(page, { width: 1280, height: 800, theme: "light", base: "app" });
  const available = UPDATE_STATE_SPECS.find((spec) => spec.name === "available")!;
  await openUpdateModal(page, setup, available);
  setup.table.set(APPLY, { body: UPDATE_STATES.blocked });
  await page.getByRole("button", { name: "Apply update" }).click();
  await expect(updateDialog(page).getByRole("status")).toHaveText(/Local changes prevent updating\./);
  await expect(page.getByRole("button", { name: "Apply update" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reset and update" })).toHaveCount(0);
});

const RESET_SPEC = UPDATE_STATE_SPECS.find((spec) => spec.name === "diverged")!;
const resetConfirmDialog = (page: Page): Locator => page.getByRole("dialog", { name: "Reset to origin/main" });

for (const viewport of VIEWPORTS) {
  for (const theme of THEMES) {
    test(`reset-confirm ${viewport.width}x${viewport.height} ${theme}`, async ({ page }) => {
      const setup = await setupPage(page, { ...viewport, theme, base: "app" });
      await openUpdateModal(page, setup, RESET_SPEC);
      await page.getByRole("button", { name: "Reset and update" }).click();
      await expect(resetConfirmDialog(page)).toBeVisible();
      await finishVisualCheck(page, setup, "reset-confirm", viewport.width, theme, resetConfirmDialog(page), '[role="dialog"]');
    });
  }
}

test("reset confirm lists the local-only commits, Cancel resets nothing and the destructive button resets", async ({ page }) => {
  const setup = await setupPage(page, { width: 1280, height: 800, theme: "light", base: "app" });
  await openUpdateModal(page, setup, RESET_SPEC);
  await page.getByRole("button", { name: "Reset and update" }).click();
  await expect(resetConfirmDialog(page).getByText("Local experiment")).toBeVisible();
  await expect(resetConfirmDialog(page).getByText("Draft of a new panel")).toBeVisible();
  await resetConfirmDialog(page).getByRole("button", { name: "Cancel" }).click();
  await expect(resetConfirmDialog(page)).toHaveCount(0);
  expect(setup.table.calls(RESET)).toBe(0);

  setup.table.set(RESET, { body: UPDATE_STATES.current });
  await page.getByRole("button", { name: "Reset and update" }).click();
  await resetConfirmDialog(page).getByRole("button", { name: "Discard and reset" }).click();
  await expect.poll(() => setup.table.calls(RESET)).toBe(1);
});

for (const viewport of VIEWPORTS) {
  for (const theme of THEMES) {
    for (const kind of ["countdown", "blocked"] as const) {
      test(`banner-${kind} ${viewport.width}x${viewport.height} ${theme}`, async ({ page }) => {
        const setup = await setupPage(page, { ...viewport, theme, base: "app" });
        setup.table.set(CHECK, { body: kind === "countdown" ? REQUIRED_OPEN : REQUIRED_BLOCKED });
        await page.goto("/");
        const banner = page.getByText(kind === "countdown" ? /Required update installs automatically/ : /Required update is blocked/).locator("..");
        await expect(banner).toBeVisible();
        if (kind === "countdown") {
          await expect(banner).toContainText("5:00");
        } else {
          await expect(banner.getByRole("button", { name: "Open update screen" })).toBeVisible();
        }
        await finishVisualCheck(page, setup, `banner-${kind}`, viewport.width, theme, banner, "body");
      });
    }
  }
}

test("the required update counts down and installs exactly once at zero", async ({ page }) => {
  await page.clock.install({ time: new Date(FIXED_ISO) });
  const setup = await setupPage(page, { width: 1280, height: 800, theme: "light", base: "app", fixedTime: false });
  setup.table.set(CHECK, { body: REQUIRED_OPEN });
  setup.table.set(APPLY, { body: UPDATE_STATES.current });
  await page.goto("/");
  await page.clock.pauseAt(new Date(Date.parse(FIXED_ISO) + 20_000));
  const banner = page.getByText(/Required update installs automatically/).locator("..");
  await expect(banner).toContainText("5:00");
  expect(setup.table.calls(APPLY)).toBe(0);
  // Steps of 10 s let the terminal heartbeat answer in between (it drops the socket after 25 s).
  for (let elapsedSeconds = 0; elapsedSeconds < 290; elapsedSeconds += 10) {
    await page.clock.runFor(10_000);
    await sleep(60);
  }
  expect(setup.table.calls(APPLY)).toBe(0);
  await page.clock.runFor(10_000);
  await expect.poll(() => setup.table.calls(APPLY)).toBe(1);
  await page.clock.runFor(2_000);
  await sleep(100);
  expect(setup.table.calls(APPLY)).toBe(1);
});

for (const viewport of VIEWPORTS.filter((candidate) => !isMobileWidth(candidate.width))) {
  for (const theme of THEMES) {
    test(`update-popover ${viewport.width}x${viewport.height} ${theme}`, async ({ page }) => {
      const setup = await setupPage(page, { ...viewport, theme, base: "app" });
      await page.addInitScript(() => localStorage.removeItem("ccdash.updatePopoverShownCommit"));
      setup.table.set(CHECK, { body: UPDATE_STATES.available });
      await page.goto("/");
      const popover = page.locator("[data-update-popover]");
      await expect(popover).toBeVisible();
      const popoverBox = (await popover.boundingBox())!;
      const buttonBox = (await page.getByTitle("Update available: click for details").boundingBox())!;
      const arrowBox = (await page.locator("[data-popover-arrow]").boundingBox())!;
      expect(popoverBox.x).toBeGreaterThanOrEqual(0);
      expect(popoverBox.x + popoverBox.width).toBeLessThanOrEqual(viewport.width);
      expect(popoverBox.y + popoverBox.height).toBeLessThanOrEqual(buttonBox.y);
      expect(arrowBox.x).toBeGreaterThanOrEqual(buttonBox.x);
      expect(arrowBox.x + arrowBox.width).toBeLessThanOrEqual(buttonBox.x + buttonBox.width);
      await expect(popover).toContainText("3 commits behind");
      await finishVisualCheck(page, setup, "update-popover", viewport.width, theme, popover, "[data-update-popover]");
    });
  }
}
