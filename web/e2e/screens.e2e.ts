import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import {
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
  | "setup"
  | "settings"
  | "new-instance";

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

const SCREENS: Record<Screen, ScreenSpec> = {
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
      // Appearance is a Settings-only section.
      await expect(page.getByRole("group", { name: "Appearance" })).toHaveCount(0);
    },
  },
  settings: {
    scenario: "app",
    applies: () => true,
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
      // Guards that already hold before the restyle: helper keys are mobile-only, there is no
      // Notifications section, and the ai.local-only Access section is absent on this host.
      await expect(page.getByRole("heading", { name: "Helper keys" })).toHaveCount(isMobileWidth(width) ? 1 : 0);
      await expect(page.getByText("Notifications")).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Access" })).toHaveCount(0);
    },
  },
  "new-instance": {
    scenario: "app",
    applies: () => true,
    open: async (page) => {
      await waitForMainLoaded(page);
      await Promise.all([
        page.waitForResponse((response) => response.url().includes("/api/locations/branches")),
        page.getByTitle("New instance").click(),
      ]);
      await expect(page.getByRole("dialog", { name: "New instance" })).toBeVisible();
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

for (const [screenName, screen] of Object.entries(SCREENS) as [Screen, ScreenSpec][]) {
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

        await expect(page).toHaveScreenshot(`${screenName}-${viewport.width}-${theme}.png`, {
          mask: screen.hideTerminal === true ? [] : [page.locator(".xterm")],
        });

        const axeKey = `${screenName}:${theme}:${viewport.width}`;
        const violated = (await new AxeBuilder({ page }).analyze()).violations.map((violation) => violation.id).sort();
        testInfo.annotations.push({ type: "axe", description: `${violated.length} rules: ${violated.join(", ")}` });
        if (PRINT_AXE) {
          console.log(`AXE ${JSON.stringify({ [axeKey]: violated })}`);
          return;
        }
        const known = AXE_BASELINE[axeKey] ?? [];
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
