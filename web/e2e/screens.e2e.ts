import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import {
  BLOCKED_REQUIRED_UPDATE_STATUS,
  FIXED_ISO,
  INSTANCES,
  LOGIN_401_PATHS,
  MOBILE_TERMINAL_TARGET,
  THEMES,
  VIEWPORTS,
  isMobileWidth,
  mockApi,
  stubTerminalSocket,
  type Scenario,
  type SocketStub,
  type Theme,
} from "./fixtures";

type Screen =
  | "login"
  | "main-desktop"
  | "main-desktop-inspector-toggled"
  | "empty"
  | "mobile-home"
  | "mobile-terminal"
  | "mobile-settings-sheet"
  | "setup"
  | "settings"
  | "new-instance"
  | "branch-search"
  | "cleanup-branches"
  | "resume-session"
  | "delete-confirm"
  | "restart-confirm"
  | "reset-confirm";

// The inspector starts docked above this width and closed at or below it (the shell's breakpoint).
const INSPECTOR_DOCKED_ABOVE = 1150;

async function waitForDesktopShell(page: Page, stub: SocketStub, width: number): Promise<void> {
  // The label also appears in the rail and the inspector, so the header is the scope.
  await expect(page.getByRole("banner").getByText(INSTANCES[0].label)).toBeVisible();
  await expect(page.getByRole("banner").getByText("Waiting")).toBeVisible();
  if (width > INSPECTOR_DOCKED_ABOVE) {
    await expect(page.getByText("feature/checkout").first()).toBeVisible();
  }
  await expect.poll(() => stub.readyIds.has(INSTANCES[0].id)).toBe(true);
}

interface ScreenSpec {
  scenario: Scenario;
  applies: (width: number) => boolean;
  // Runs after mockApi and before page.goto, for mocks the app reads on its first request.
  prepare?: (page: Page) => Promise<void>;
  open: (page: Page, stub: SocketStub, width: number) => Promise<void>;
  // A mask paints over everything inside the terminal's box, including an overlay on top of it,
  // so a screen that shows one hides the terminal by CSS instead.
  hideTerminal?: boolean;
}

// Waits two frames so a layout change after the last awaited event has been painted.
const settle = (page: Page): Promise<void> =>
  page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

const settingsButton = (page: Page, width: number) =>
  // Desktop: a text button ("Configure locations" is only its title). Mobile: an icon button.
  isMobileWidth(width) ? page.getByTitle("Settings") : page.getByRole("button", { name: "Settings" });

const SCREENS: Partial<Record<Screen, ScreenSpec>> = {
  login: {
    scenario: "login",
    applies: () => true,
    open: async (page) => {
      await expect(page.getByPlaceholder("Password")).toBeVisible();
    },
  },
  "main-desktop": {
    scenario: "app",
    applies: (width) => !isMobileWidth(width),
    open: (page, stub, width) => waitForDesktopShell(page, stub, width),
  },
  "main-desktop-inspector-toggled": {
    hideTerminal: true,
    scenario: "app",
    applies: (width) => !isMobileWidth(width),
    open: async (page, stub, width) => {
      await waitForDesktopShell(page, stub, width);
      // Wide: Hide closes the docked inspector. Narrow: Show opens the overlay.
      await page.getByRole("banner").getByRole("button", { name: /inspector/i }).click();
      const branch = page.getByText("feature/checkout").first();
      if (width > INSPECTOR_DOCKED_ABOVE) {
        await expect(branch).toBeHidden();
      } else {
        await expect(branch).toBeVisible();
      }
    },
  },
  empty: {
    scenario: "empty",
    applies: (width) => !isMobileWidth(width),
    open: async (page) => {
      await expect(page.getByText("No active instances")).toBeVisible();
    },
  },
  "mobile-home": {
    scenario: "app",
    applies: isMobileWidth,
    open: async (page) => {
      await expect(page.getByText("Waiting")).toBeVisible();
      await expect(page.getByText("Working").first()).toBeVisible();
      await waitForCardData(page);
    },
  },
  "mobile-terminal": {
    scenario: "app",
    applies: isMobileWidth,
    open: async (page, stub) => {
      await expect(page.getByText("Waiting")).toBeVisible();
      await page.getByText(MOBILE_TERMINAL_TARGET, { exact: true }).click();
      await expect(page.getByTitle("Back")).toBeVisible();
      const target = INSTANCES.find((instance) => instance.label === MOBILE_TERMINAL_TARGET);
      await expect.poll(() => stub.readyIds.has(target?.id ?? "")).toBe(true);
    },
  },
  setup: {
    scenario: "setup",
    applies: () => true,
    open: async (page) => {
      await expect(page.getByRole("heading", { name: "Set up your workspace" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Locations" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Agents" })).toBeVisible();
      // Appearance and Notifications are Settings-only sections.
      await expect(page.getByRole("group", { name: "Appearance" })).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Notifications" })).toHaveCount(0);
    },
  },
  "mobile-settings-sheet": {
    scenario: "app",
    applies: isMobileWidth,
    // A mask would be painted over the sheet, so the terminal behind it is hidden instead.
    hideTerminal: true,
    open: async (page, stub) => {
      await openMobileSettingsSheet(page, stub);
      const dialog = page.getByRole("dialog", { name: MOBILE_TERMINAL_TARGET });
      await expect(dialog.getByText("Session cost")).toBeVisible();
      await expect(dialog.getByText("Tokens")).toBeVisible();
    },
  },
  settings: {
    scenario: "app",
    applies: () => true,
    // A fixed permission, so the Notifications text never depends on the browser build.
    prepare: async (page) => {
      await page.addInitScript(() => Object.defineProperty(Notification, "permission", { get: () => "default" }));
    },
    open: async (page, _stub, width) => {
      await waitForMainLoaded(page);
      await Promise.all([
        page.waitForResponse((response) => response.url().includes("/api/locations/exists")),
        settingsButton(page, width).click(),
      ]);
      await expect(page.getByRole("heading", { name: "Your workspace" })).toBeVisible();
      const appearance = page.getByRole("group", { name: "Appearance" });
      await expect(appearance.getByRole("button", { name: "Light" })).toBeVisible();
      await expect(appearance.getByRole("button", { name: "Dark" })).toBeVisible();
      await expect(appearance.getByRole("button", { name: "System" })).toBeVisible();
      // Helper keys are mobile-only and the ai.local-only Access section is absent on this host.
      await expect(page.getByRole("heading", { name: "Helper keys" })).toHaveCount(isMobileWidth(width) ? 1 : 0);
      await expect(page.getByRole("heading", { name: "Notifications" })).toHaveCount(1);
      await expect(page.getByRole("heading", { name: "Access" })).toHaveCount(0);
    },
  },
  "new-instance": {
    scenario: "app",
    applies: () => true,
    open: async (page, _stub, width) => {
      await waitForMainLoaded(page);
      if (isMobileWidth(width)) {
        await waitForCardData(page);
      }
      await Promise.all([
        page.waitForResponse((response) => response.url().includes("/api/locations/branches")),
        page.getByTitle("New instance").click(),
      ]);
      await expect(page.getByRole("dialog", { name: "New instance" })).toBeVisible();
      // The capture includes the focus ring, so wait for it.
      await expect(page.getByPlaceholder("instance-name")).toBeFocused();
    },
  },
};

// Every home card has loaded its branch (all five) and its cost (the four with an agent).
async function waitForCardData(page: Page): Promise<void> {
  await expect(page.getByText("feature/checkout")).toHaveCount(INSTANCES.length);
  await expect(page.getByText("$1.32")).toHaveCount(INSTANCES.length - 1);
}

async function openMobileSettingsSheet(page: Page, stub: SocketStub): Promise<void> {
  await openMobileTerminalOnly(page, stub);
  await page.getByTitle("More").click();
  await page.getByRole("button", { name: "Instance settings" }).click();
}

const openNewInstance = async (page: Page): Promise<void> => {
  await waitForMainLoaded(page);
  await Promise.all([
    page.waitForResponse((response) => response.url().includes("/api/locations/branches")),
    page.getByTitle("New instance").first().click(),
  ]);
  await expect(page.getByRole("dialog", { name: "New instance" })).toBeVisible();
};

const openChooseSource = async (page: Page): Promise<void> => {
  await openNewInstance(page);
  await page.getByRole("dialog", { name: "New instance" }).getByRole("button", { name: /Change/ }).click();
  await expect(page.getByRole("dialog", { name: "Choose source" })).toBeVisible();
};

// docs-site is the only idle instance, so Restart is enabled for it. Desktop selects it in the
// rail and uses the sidebar; mobile opens its terminal and goes through the "More" sheet.
const selectDocsSite = async (page: Page, width: number): Promise<void> => {
  await waitForMainLoaded(page);
  await page.getByText("docs-site", { exact: true }).first().click();
  if (isMobileWidth(width)) {
    await expect(page.getByTitle("Back")).toBeVisible();
  } else {
    // Narrow desktop keeps the inspector closed until the header button opens it as an overlay.
    if (width <= INSPECTOR_DOCKED_ABOVE) {
      await page.getByRole("banner").getByRole("button", { name: /inspector/i }).click();
    }
    // The sidebar fills in from live-status after the click; a snapshot taken before that races.
    await expect(page.getByText("$1.32")).toBeVisible();
    await page.waitForLoadState("networkidle");
  }
};

const MODAL_SCREENS: Partial<Record<Screen, ScreenSpec>> = {
  "branch-search": {
    scenario: "app",
    applies: () => true,
    open: async (page) => openChooseSource(page),
  },
  "cleanup-branches": {
    scenario: "app",
    applies: () => true,
    open: async (page) => {
      await openChooseSource(page);
      await page.getByRole("button", { name: "Clean up" }).first().click();
      await expect(page.getByRole("dialog", { name: /Clean up/ })).toBeVisible();
      await expect(page.getByText("fix/old-login")).toBeVisible();
    },
  },
  "resume-session": {
    scenario: "app",
    applies: () => true,
    prepare: async (page) => {
      await page.route(
        (url) => url.pathname === "/api/instances/resumable",
        (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ hasSession: true }) }),
      );
    },
    open: async (page) => {
      await openNewInstance(page);
      await page.getByRole("button", { name: "Launch" }).click();
      await expect(page.getByRole("dialog", { name: "Resume session?" })).toBeVisible();
    },
  },
  "delete-confirm": {
    scenario: "app",
    applies: () => true,
    open: async (page, _stub, width) => {
      await selectDocsSite(page, width);
      if (isMobileWidth(width)) {
        await page.getByTitle("More").click();
        await page.getByRole("button", { name: "Close instance" }).click();
      } else {
        await page.getByRole("button", { name: /Delete instance/ }).click();
      }
      await expect(page.getByRole("dialog", { name: "Delete instance" })).toBeVisible();
    },
  },
  "restart-confirm": {
    scenario: "app",
    applies: () => true,
    open: async (page, _stub, width) => {
      await selectDocsSite(page, width);
      if (isMobileWidth(width)) {
        await page.getByTitle("More").click();
        await page.getByRole("button", { name: "Instance settings" }).click();
      }
      await page.getByRole("button", { name: /Restart session/ }).click();
      await expect(page.getByRole("dialog", { name: "Restart session" })).toBeVisible();
    },
  },
  "reset-confirm": {
    scenario: "app",
    applies: () => true,
    prepare: async (page) => {
      await page.route(
        (url) => url.pathname === "/api/update/check",
        (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(BLOCKED_REQUIRED_UPDATE_STATUS) }),
      );
    },
    open: async (page) => {
      await page.getByRole("button", { name: "Open update screen" }).click();
      await page.getByRole("button", { name: "Reset to origin/main" }).click();
      await expect(page.getByRole("dialog", { name: "Reset to origin/main" })).toBeVisible();
    },
  },
};

// The "New instance" control exists on both the desktop rail and the mobile home once loaded.
async function waitForMainLoaded(page: Page): Promise<void> {
  await expect(page.getByTitle("New instance").first()).toBeVisible();
}

// Containers that scroll vertically on purpose (dialog, settings, lists, sidebar): their own
// horizontal overflow is checked next to the document's. The mobile key bar scrolls sideways by
// design and is not in this list.
const SCROLL_CONTAINERS = ".overflow-y-auto, .rail-scroll";

async function findHorizontalOverflow(page: Page): Promise<string[]> {
  return page.evaluate((containerSelector) => {
    const offenders: string[] = [];
    const root = document.documentElement;
    if (root.scrollWidth > root.clientWidth) {
      offenders.push(`document ${root.scrollWidth} > ${root.clientWidth}`);
    }
    document.querySelectorAll<HTMLElement>(containerSelector).forEach((element) => {
      if (element.scrollWidth > element.clientWidth) {
        offenders.push(`${element.tagName.toLowerCase()}.${element.className} ${element.scrollWidth} > ${element.clientWidth}`);
      }
    });
    return offenders;
  }, SCROLL_CONTAINERS);
}

// Rule ids that violate today, per screen:theme:width. A rule id that is not listed is a new
// violation and fails; fixing issues only shrinks the list. Regenerate with E2E_PRINT_AXE=1.
const AXE_BASELINE: Record<string, string[]> = JSON.parse(
  readFileSync(new URL("./axe-baseline.json", import.meta.url), "utf-8"),
);
const PRINT_AXE = process.env.E2E_PRINT_AXE === "1";

for (const [screenName, screen] of Object.entries({ ...SCREENS, ...MODAL_SCREENS }) as [Screen, ScreenSpec][]) {
  for (const viewport of VIEWPORTS.filter((candidate) => screen.applies(candidate.width))) {
    for (const theme of THEMES) {
      const title = `${screenName} ${viewport.width}x${viewport.height} ${theme}`;
      test(title, async ({ page }, testInfo) => {
        const pageErrors: string[] = [];
        page.on("pageerror", (error) => pageErrors.push(error.message));
        page.on("console", (message) => {
          if (message.type() !== "error") {
            return;
          }
          const failedUrl: string = message.location().url;
          const intentional401 =
            message.text().startsWith("Failed to load resource") &&
            LOGIN_401_PATHS.some((path) => failedUrl.endsWith(path));
          if (!(screen.scenario === "login" && intentional401)) {
            pageErrors.push(`console.error: ${message.text()}`);
          }
        });

        await page.setViewportSize(viewport);
        await page.clock.setFixedTime(FIXED_ISO);
        await page.addInitScript((storedTheme: Theme) => localStorage.setItem("ccdash.theme", storedTheme), theme);
        const unmocked = await mockApi(page, screen.scenario);
        await screen.prepare?.(page);
        const stub = await stubTerminalSocket(page);
        await page.goto("/");
        await page.evaluate(() => document.fonts.ready);

        await screen.open(page, stub, viewport.width);
        if (screen.hideTerminal === true) {
          await page.addStyleTag({ content: ".xterm { visibility: hidden; }" });
        }
        await settle(page);

        expect(await findHorizontalOverflow(page), "horizontal overflow").toEqual([]);
        expect(pageErrors, "page errors").toEqual([]);
        expect(unmocked, "API calls without a mock").toEqual([]);

        // The mask paints over everything inside the terminal's box, dialog included, so with a
        // dialog open the terminal is hidden instead and the dialog stays in the picture.
        const dialogOpen: boolean = (await page.getByRole("dialog").count()) > 0;
        if (dialogOpen) {
          await page.addStyleTag({ content: ".xterm { visibility: hidden; }" });
        }
        await expect(page).toHaveScreenshot(`${screenName}-${viewport.width}-${theme}.png`, {
          mask: screen.hideTerminal === true || dialogOpen ? [] : [page.locator(".xterm")],
        });

        const axeKey = `${screenName}:${theme}:${viewport.width}`;
        const violated = (await new AxeBuilder({ page }).analyze()).violations.map((violation) => violation.id).sort();
        testInfo.annotations.push({ type: "axe", description: `${violated.length} rules: ${violated.join(", ")}` });
        if (PRINT_AXE) {
          console.log(`AXE ${JSON.stringify({ [axeKey]: violated })}`);
          return;
        }
        // Only these two are still open; older entries for fixed rules no longer excuse anything.
        const known: string[] = (AXE_BASELINE[axeKey] ?? []).filter((rule) => rule === "color-contrast" || rule === "region");
        expect(
          violated.filter((ruleId) => !known.includes(ruleId)),
          "accessibility rules newly violated",
        ).toEqual([]);
      });
    }
  }
}

// Interactions live outside the screenshot matrix so they cannot change what a snapshot shows.
async function openSettings(page: Page, width: number, theme: Theme): Promise<void> {
  await page.setViewportSize({ width, height: 844 });
  await page.addInitScript((storedTheme: Theme) => localStorage.setItem("ccdash.theme", storedTheme), theme);
  await mockApi(page, "app");
  await stubTerminalSocket(page);
  await page.goto("/");
  await waitForMainLoaded(page);
  await settingsButton(page, width).click();
  await expect(page.getByRole("heading", { name: "Your workspace" })).toBeVisible();
}

for (const width of [1280, 390]) {
  test(`settings appearance choice applies and persists ${width}`, async ({ page }) => {
    await openSettings(page, width, "light");
    const appearance = page.getByRole("group", { name: "Appearance" });
    await expect(appearance.getByRole("button", { name: "Light" })).toHaveAttribute("aria-pressed", "true");
    await appearance.getByRole("button", { name: "Dark" }).click();
    await expect(appearance.getByRole("button", { name: "Dark" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("html")).not.toHaveClass(/\blight\b/);
    expect(await page.evaluate(() => localStorage.getItem("ccdash.theme"))).toBe("dark");
  });
}

test("settings recovers from removing the last location", async ({ page }) => {
  await openSettings(page, 1280, "light");
  await page.getByTitle("Remove location").click();
  await expect(page.getByText("No locations yet")).toBeVisible();
  await page.getByRole("button", { name: "Add your first location" }).click();
  await expect(page.getByRole("heading", { name: "Locations" })).toBeVisible();
});

const TOUCH_TARGET_PX = 36;
const PHONE_VIEWPORTS = VIEWPORTS.filter((viewport) => viewport.width <= 400);

async function openPhoneApp(page: Page, viewport: { width: number; height: number }): Promise<{ stub: SocketStub }> {
  await page.setViewportSize(viewport);
  await page.clock.setFixedTime(FIXED_ISO);
  await mockApi(page, "app");
  const stub = await stubTerminalSocket(page);
  return { stub };
}

async function sizeOf(locator: ReturnType<Page["locator"]>): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error("element has no bounding box");
  }
  return box;
}

for (const viewport of PHONE_VIEWPORTS) {
  test.describe(`phone behavior ${viewport.width}x${viewport.height}`, () => {
    test("home cards are tall enough, show cost and branch, waiting first", async ({ page }) => {
      await openPhoneApp(page, viewport);
      await page.goto("/");
      await waitForCardData(page);
      const cards = page.locator("button", { hasText: "Working" }).or(page.locator("button", { hasText: "Waiting" }));
      const firstCard = page.locator("button", { hasText: "Waiting" });
      for (const card of await cards.all()) {
        expect((await sizeOf(card)).height).toBeGreaterThanOrEqual(74);
      }
      await expect(firstCard).toContainText("api-gateway");
      await expect(firstCard).toContainText("$1.32");
      await expect(firstCard).toContainText("feature/checkout");
    });

    test("terminal controls are touch sized and the keyboard does not cover the key bar", async ({ page }) => {
      const { stub } = await openPhoneApp(page, viewport);
      // The real keyboard shrinks window.visualViewport, not the layout viewport, so the test
      // stands in a visualViewport it can resize.
      await page.addInitScript(() => {
        const fakeViewport = Object.assign(new EventTarget(), { height: window.innerHeight });
        Object.defineProperty(window, "visualViewport", { configurable: true, get: () => fakeViewport });
        (window as unknown as { fakeViewport: typeof fakeViewport }).fakeViewport = fakeViewport;
      });
      await page.goto("/");
      await openMobileTerminalOnly(page, stub);

      for (const title of ["Back", "Switch instance", "More"]) {
        const box = await sizeOf(page.getByTitle(title));
        expect(box.width, `${title} width`).toBeGreaterThanOrEqual(TOUCH_TARGET_PX);
        expect(box.height, `${title} height`).toBeGreaterThanOrEqual(TOUCH_TARGET_PX);
      }
      const zoomOut = page.getByTitle("Decrease text size (Cmd -)").filter({ visible: true });
      const zoomIn = page.getByTitle("Increase text size (Cmd +)").filter({ visible: true });
      for (const control of [zoomOut, zoomIn]) {
        const box = await sizeOf(control);
        expect(box.width).toBeGreaterThanOrEqual(TOUCH_TARGET_PX);
        expect(box.height).toBeGreaterThanOrEqual(TOUCH_TARGET_PX);
      }
      await expect(page.getByTitle("Escape")).toBeVisible();

      const xtermBox = await sizeOf(page.locator(".xterm").filter({ visible: true }));
      expect((await sizeOf(zoomOut)).y, "A- must sit below the xterm rows").toBeGreaterThanOrEqual(xtermBox.y + xtermBox.height - 1);

      const keyboardHeight = 300;
      const visibleHeight = viewport.height - keyboardHeight;
      await page.evaluate((height) => {
        const fakeViewport = (window as unknown as { fakeViewport: EventTarget & { height: number } }).fakeViewport;
        fakeViewport.height = height;
        fakeViewport.dispatchEvent(new Event("resize"));
      }, visibleHeight);
      await expect(page.locator(".h-dvh-full")).toHaveCSS("height", `${visibleHeight}px`);
      const keyBox = await sizeOf(page.getByTitle("Escape"));
      expect(keyBox.y + keyBox.height, "key bar bottom").toBeLessThanOrEqual(visibleHeight);
      expect((await sizeOf(page.getByTitle("Back"))).y, "header stays on screen").toBeGreaterThanOrEqual(0);
    });

    test("settings sheet has the desktop inspector sections", async ({ page }) => {
      const { stub } = await openPhoneApp(page, viewport);
      await page.goto("/");
      await openMobileSettingsSheet(page, stub);
      const dialog = page.getByRole("dialog", { name: MOBILE_TERMINAL_TARGET });
      for (const section of ["Location", "Provider", "Branch", "Model", "Effort", "Tokens", "Session cost", "5-hour limit", "7-day limit"]) {
        await expect(dialog.getByText(section, { exact: true }), section).toBeVisible();
      }
      await expect(dialog.getByRole("button", { name: /Restart session/ })).toBeVisible();
      await expect(dialog.getByLabel("Label")).toHaveValue(MOBILE_TERMINAL_TARGET);
    });
  });
}

async function openMobileTerminalOnly(page: Page, stub: SocketStub): Promise<void> {
  await expect(page.getByText("Waiting")).toBeVisible();
  await page.getByText(MOBILE_TERMINAL_TARGET, { exact: true }).click();
  await expect(page.getByTitle("Back")).toBeVisible();
  await expect.poll(() => stub.readyIds.has(INSTANCES[1].id)).toBe(true);
}
