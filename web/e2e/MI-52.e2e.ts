// Gradient themes Moon haze and Snow country, and the interface mono font.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import type { Instance } from "../src/types";
import { FIXED_ISO, INSTANCES, mockApi, stubTerminalSocket, type Scenario } from "./fixtures";

const PALETTES = ["moon-haze", "snow-country"] as const;
const SIZES = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const;
const LIST: Instance[] = [
  { ...INSTANCES[0], id: "kestra", label: "kestra", tmuxSession: "kestra", orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7 } } },
];

interface OpenOptions {
  scenario?: Scenario;
  theme?: string;
  size?: { width: number; height: number };
  board?: boolean;
}

async function open(page: Page, { scenario = "app", theme, size = SIZES[0], board = false }: OpenOptions): Promise<void> {
  await page.setViewportSize(size);
  await page.clock.setFixedTime(FIXED_ISO);
  // Seeds once: a reload must read what the app itself saved.
  if (theme !== undefined) {
    await page.addInitScript((stored: string) => {
      if (localStorage.getItem("ccdash.theme") === null) localStorage.setItem("ccdash.theme", stored);
    }, theme);
  }
  await mockApi(page, scenario);
  if (board) {
    await page.route((url) => url.pathname === "/api/instances", (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(LIST) }));
    await page.route((url) => url.pathname.startsWith("/api/history"), (route) => route.fulfill({ contentType: "application/json", body: "[]" }));
  }
  await stubTerminalSocket(page);
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
}

// Text that sits in a gradient surface without any solid background between them.
const bareText = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const bare: string[] = [];
    for (const surface of document.querySelectorAll(".gradient-surface")) {
      const walker = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const text: string = node.textContent?.trim() ?? "";
        let element: Element | null = node.parentElement;
        if (text === "" || element === null || element.closest(".sr-only") !== null) continue;
        let solid: boolean = false;
        while (element !== null && element !== surface) {
          const color: string = getComputedStyle(element).backgroundColor;
          if (color.startsWith("rgb(")) solid = true;
          element = element.parentElement;
        }
        if (!solid) bare.push(text);
      }
    }
    return bare;
  });

const contrastViolations = async (page: Page): Promise<string[]> =>
  (await new AxeBuilder({ page }).withRules(["color-contrast"]).analyze()).violations.flatMap((violation) =>
    violation.nodes.map((node) => node.html),
  );

const inkedPixels = (page: Page): Promise<number> =>
  page.locator("canvas.gradient-effect").first().evaluate((canvas: HTMLCanvasElement) => {
    if (canvas.width === 0) return 0;
    const data = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
    let inked = 0;
    for (let index = 3; index < data.length; index += 4) if (data[index] > 0) inked += 1;
    return inked;
  });

async function expectGradientScreen(page: Page, name: string): Promise<void> {
  await expect(page.locator(".gradient-surface").first()).toHaveCSS("background-image", /linear-gradient/);
  expect(await bareText(page), "text straight on the gradient").toEqual([]);
  await expect(page).toHaveScreenshot(`${name}.png`, { mask: [page.locator(".xterm")] });
  expect(await contrastViolations(page)).toEqual([]);
}

for (const palette of PALETTES) {
  for (const size of SIZES) {
    const suffix = `${palette}-${size.width}`;

    test(`login ${suffix}`, async ({ page }) => {
      await open(page, { scenario: "login", theme: palette, size });
      await expect(page.getByPlaceholder("Password")).toBeVisible();
      await expectGradientScreen(page, `login-${suffix}`);
    });

    test(`first-run setup ${suffix}`, async ({ page }) => {
      await open(page, { scenario: "setup", theme: palette, size });
      await expect(page.getByRole("heading", { name: "Set up your workspace" })).toBeVisible();
      await expectGradientScreen(page, `setup-${suffix}`);
    });

    test(`empty home ${suffix}`, async ({ page }) => {
      await open(page, { scenario: "empty", theme: palette, size });
      await expect(page.getByRole("heading", { name: "Your sessions" })).toBeVisible();
      await expectGradientScreen(page, `empty-${suffix}`);
    });

    test(`orchestrator header band ${suffix}`, async ({ page }) => {
      await open(page, { theme: palette, size, board: true });
      await page.getByText("kestra", { exact: true }).first().click();
      await page.getByRole("button", { name: "Board", exact: true }).click();
      await expect(page.getByText("Orchestration / Overview")).toBeVisible();
      await expectGradientScreen(page, `board-${suffix}`);
      await page.getByRole("region", { name: "Board" }).getByRole("button", { name: "History" }).hover();
      expect(await contrastViolations(page)).toEqual([]);
    });

    test(`settings stays solid ${suffix}`, async ({ page }) => {
      await open(page, { theme: palette, size });
      await page.getByRole("button", { name: "Settings" }).first().click();
      await expect(page.getByRole("heading", { name: "Appearance" })).toBeVisible();
      await expect(page.locator(".gradient-surface")).toHaveCount(0);
      await expect(page).toHaveScreenshot(`settings-${suffix}.png`, { fullPage: true });
      expect(await contrastViolations(page)).toEqual([]);
    });
  }

  test(`login error and hover keep AA in ${palette}`, async ({ page }) => {
    await open(page, { scenario: "login", theme: palette });
    await page.route((url) => url.pathname === "/api/auth/login", (route) =>
      route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ error: "Incorrect password" }) }),
    );
    await page.getByPlaceholder("Password").fill("wrong");
    await page.getByRole("button", { name: "Go" }).click();
    await expect(page.getByRole("alert")).toHaveText("Incorrect password");
    await page.getByPlaceholder("Password").fill("again");
    await page.getByRole("button", { name: "Go" }).hover();
    expect(await contrastViolations(page)).toEqual([]);
  });
}

for (const size of SIZES) {
  test(`theme and mono font are picked in Settings and survive a reload at ${size.width}`, async ({ page }) => {
    await open(page, { size });
    const html = page.locator("html");
    const openSettings = () => page.getByRole("button", { name: "Settings" }).first().click();
    await openSettings();
    for (const [label, palette] of [["Dark", null], ["Light", null], ["Snow country", "snow-country"], ["Moon haze", "moon-haze"]] as const) {
      await page.getByRole("radio", { name: label }).check();
      expect(await html.getAttribute("data-palette")).toBe(palette);
    }
    await page.getByRole("radio", { name: "System mono" }).check();
    // Left without Save: appearance is already saved.
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.reload();
    await expect(html).toHaveAttribute("data-palette", "moon-haze");
    await expect(html).toHaveAttribute("data-mono", "system");
    await openSettings();
    await expect(page.getByRole("radio", { name: "Moon haze" })).toBeChecked();
    await expect(page.getByRole("radio", { name: "System mono" })).toBeChecked();
    const family = () => page.getByLabel("Location path").first().evaluate((input) => getComputedStyle(input).fontFamily);
    expect(await family()).toContain("SFMono-Regular");
    await page.getByRole("radio", { name: "JetBrains Mono" }).check();
    expect(await family()).toContain("JetBrains Mono");
  });
}

test("the rail Appearance button cycles the four themes", async ({ page }) => {
  await open(page, {});
  const button = page.getByRole("button", { name: /Appearance/ });
  for (const [title, label] of [["Dark", "Dark"], ["Moon haze", "Moon haze"], ["Snow country", "Snow country"], ["Light", "Light"]]) {
    await expect(button).toHaveAttribute("title", `Switch to ${title}`);
    await button.click();
    await expect(button).toContainText(label);
  }
});

test("the ascii layer draws when Snow country is switched on and only again on resize", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    const counter = window as unknown as { draws: number };
    counter.draws = 0;
    const scale = CanvasRenderingContext2D.prototype.scale;
    CanvasRenderingContext2D.prototype.scale = function (x: number, y: number) {
      if (this.canvas.classList.contains("gradient-effect")) counter.draws += 1;
      scale.call(this, x, y);
    };
  });
  await open(page, { scenario: "empty", theme: "moon-haze" });
  const draws = () => page.evaluate(() => (window as unknown as { draws: number }).draws);
  expect(await draws()).toBe(0);
  // Moon haze to Snow country with the empty state on screen.
  await page.getByRole("button", { name: /Appearance/ }).click();
  await expect.poll(draws).toBe(1);
  expect(await inkedPixels(page)).toBeGreaterThan(1000);
  await page.waitForTimeout(600);
  expect(await draws()).toBe(1);
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect.poll(draws).toBe(2);
});
