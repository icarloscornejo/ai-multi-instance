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

type Screen = "login" | "main-desktop" | "mobile-home" | "mobile-terminal" | "settings" | "new-instance";

interface ScreenSpec {
  scenario: Scenario;
  applies: (width: number) => boolean;
  open: (page: Page, stub: SocketStub, width: number) => Promise<void>;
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
    open: async (page, stub) => {
      await expect(page.getByText("feature/checkout").first()).toBeVisible();
      await expect.poll(() => stub.readyIds.has(INSTANCES[0].id)).toBe(true);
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
  settings: {
    scenario: "app",
    applies: () => true,
    open: async (page, _stub, width) => {
      await waitForMainLoaded(page);
      await Promise.all([
        page.waitForResponse((response) => response.url().includes("/api/locations/exists")),
        settingsButton(page, width).click(),
      ]);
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
        await settle(page);

        expect(await findHorizontalOverflow(page), "horizontal overflow").toEqual([]);
        expect(pageErrors, "page errors").toEqual([]);
        expect(unmocked, "API calls without a mock").toEqual([]);

        await expect(page).toHaveScreenshot(`${screenName}-${viewport.width}-${theme}.png`, {
          mask: [page.locator(".xterm")],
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
