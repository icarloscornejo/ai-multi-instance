// Group D audit: renders V4 forms and the real app forms, screenshots and dumps measured styles.
import { expect, test, type Page } from "/Users/icarloscornejo/claude-multi-instance/node_modules/@playwright/test/index.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { FIXED_ISO, mockApi, stubTerminalSocket, type Scenario } from "/Users/icarloscornejo/claude-multi-instance/web/e2e/fixtures";

const OUT = "/Users/icarloscornejo/Desktop/mi-comparacion/detalle/D-scratch/out";
mkdirSync(OUT, { recursive: true });
const V4 = "file:///Users/icarloscornejo/Downloads/mi-2.0-handoff/design/mi-v4.html";
const WIDTHS = [1280, 390] as const;
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

test.use({ launchOptions: { args: ["--host-resolver-rules=MAP ai.local 127.0.0.1"] } });

// Every visible element worth comparing, with box and the styles a designer would check.
async function dump(page: Page, rootSelector: string): Promise<unknown[]> {
  return page.evaluate((selector) => {
    const roots = Array.from(document.querySelectorAll<HTMLElement>(selector));
    const out: unknown[] = [];
    const interesting = (el: HTMLElement): boolean => {
      const tag = el.tagName.toLowerCase();
      if (["input", "select", "button", "label", "h1", "h2", "h3", "p", "small", "code", "pre", "summary", "a", "header", "section", "form", "li", "ol", "svg", "img", "strong", "mark"].includes(tag)) return true;
      if (el.getAttribute("role") === "dialog" || el.getAttribute("role") === "alert" || el.getAttribute("role") === "status") return true;
      const style = getComputedStyle(el);
      if (style.borderTopWidth !== "0px" && style.borderTopStyle !== "none") return true;
      if (style.backgroundColor !== "rgba(0, 0, 0, 0)") return true;
      return Array.from(el.childNodes).some((node) => node.nodeType === 3 && (node.textContent ?? "").trim() !== "");
    };
    for (const root of roots) {
      for (const el of [root, ...Array.from(root.querySelectorAll<HTMLElement>("*"))]) {
        if (el.tagName.toLowerCase() === "path" || el.closest("svg") !== null && el.tagName.toLowerCase() !== "svg") continue;
        if (!interesting(el)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        const style = getComputedStyle(el);
        if (style.visibility === "hidden") continue;
        const ownText = Array.from(el.childNodes).filter((node) => node.nodeType === 3).map((node) => node.textContent ?? "").join("").trim();
        out.push({
          tag: el.tagName.toLowerCase(),
          cls: (typeof el.className === "string" ? el.className : "").slice(0, 60),
          id: el.id || undefined,
          text: (ownText || (["button", "label", "h1", "h2", "h3", "summary"].includes(el.tagName.toLowerCase()) ? (el.textContent ?? "").trim() : "")).slice(0, 70),
          type: (el as HTMLInputElement).type || undefined,
          value: el instanceof HTMLInputElement || el instanceof HTMLSelectElement ? el.value.slice(0, 40) : undefined,
          placeholder: el.getAttribute("placeholder") ?? undefined,
          aria: el.getAttribute("aria-label") ?? undefined,
          disabled: (el as HTMLButtonElement).disabled || undefined,
          checked: el instanceof HTMLInputElement && el.type === "checkbox" ? el.checked : undefined,
          x: Math.round(rect.x * 10) / 10,
          y: Math.round(rect.y * 10) / 10,
          w: Math.round(rect.width * 10) / 10,
          h: Math.round(rect.height * 10) / 10,
          fs: style.fontSize,
          fw: style.fontWeight,
          lh: style.lineHeight,
          ls: style.letterSpacing,
          tt: style.textTransform !== "none" ? style.textTransform : undefined,
          ff: style.fontFamily.split(",")[0],
          color: style.color,
          bg: style.backgroundColor,
          border: `${style.borderTopWidth} ${style.borderTopStyle} ${style.borderTopColor}|${style.borderLeftWidth} ${style.borderLeftColor}`,
          radius: style.borderRadius,
          pad: style.padding,
          margin: style.margin !== "0px" ? style.margin : undefined,
          gap: style.gap !== "normal" ? style.gap : undefined,
          op: style.opacity !== "1" ? style.opacity : undefined,
          shadow: style.boxShadow !== "none" ? style.boxShadow.slice(0, 80) : undefined,
          accent: el instanceof HTMLInputElement && el.type === "checkbox" ? style.accentColor : undefined,
          outline: el === document.activeElement ? `${style.outlineWidth} ${style.outlineStyle} ${style.outlineColor} off ${style.outlineOffset}` : undefined,
          focused: el === document.activeElement || undefined,
        });
      }
    }
    return out;
  }, rootSelector);
}

async function save(page: Page, name: string, root: string, fullPage = false): Promise<void> {
  await page.waitForTimeout(150);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage });
  writeFileSync(`${OUT}/${name}.json`, JSON.stringify(await dump(page, root), null, 0));
}

// ---------- V4 ----------
async function openV4(page: Page, width: number, theme: Theme, script: string): Promise<void> {
  await page.setViewportSize({ width, height: width < 768 ? 844 : 800 });
  await page.addInitScript((t: string) => {
    localStorage.setItem("mi-v4-prefs", JSON.stringify({ appearance: t }));
    localStorage.setItem("ami-theme", t);
  }, theme);
  await page.goto(V4);
  await page.evaluate(`paused=true;${script}`);
  await page.waitForTimeout(300);
}

for (const width of WIDTHS) {
  for (const theme of THEMES) {
    const tag = `${width}-${theme}`;
    test(`v4 login ${tag}`, async ({ page }) => {
      await openV4(page, width, theme, "gate()");
      await save(page, `v4-login-${tag}`, "#secondary");
      await page.fill("#password", "wrong");
      await save(page, `v4-login-filled-${tag}`, "#secondary");
      await page.click("#gateGo");
      await page.waitForTimeout(60);
      await save(page, `v4-login-loading-${tag}`, "#secondary");
      await page.waitForTimeout(600);
      await save(page, `v4-login-error-${tag}`, "#secondary");
    });
    test(`v4 setup ${tag}`, async ({ page }) => {
      await openV4(page, width, theme, "openPrefs(true)");
      await save(page, `v4-setup-${tag}`, "#secondary");
      await save(page, `v4-setup-full-${tag}`, "#secondary", true);
      await page.fill('[aria-label="Location 1"]', "relative/path");
      await save(page, `v4-setup-error-${tag}`, "#secondary");
    });
    test(`v4 settings ${tag}`, async ({ page }) => {
      await openV4(page, width, theme, "settings()");
      await save(page, `v4-settings-${tag}`, "#secondary");
      // Tall viewport so the whole stack (scrolls inside .pref-scroll) is captured at once.
      await page.setViewportSize({ width, height: 2400 });
      await save(page, `v4-settings-tall-${tag}`, "#secondary");
    });
    test(`v4 new instance ${tag}`, async ({ page }) => {
      await openV4(page, width, theme, width < 768 ? "go('home');launch()" : "go('terminal','m1');launch()");
      await save(page, `v4-new-${tag}`, "#modal");
      await page.click("#ladv summary");
      await save(page, `v4-new-adv-${tag}`, "#modal");
      await page.fill("#lname", "Development");
      await save(page, `v4-new-error-${tag}`, "#modal");
      await page.fill("#lname", "fresh-session");
      await page.click("#launchGo");
      await page.waitForTimeout(50);
      await save(page, `v4-new-loading-${tag}`, "#modal");
    });
  }
}

// ---------- App ----------
async function openApp(page: Page, width: number, theme: Theme, scenario: Scenario, aiLocal: boolean, baseURL: string): Promise<void> {
  await page.setViewportSize({ width, height: width < 768 ? 844 : 800 });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript((t: string) => localStorage.setItem("ccdash.theme", t), theme);
  await page.addInitScript(() => Object.defineProperty(Notification, "permission", { get: () => "default" }));
  await mockApi(page, scenario);
  await page.route("**/api/lan-address", (route) => route.fulfill({ json: { url: "http://192.0.2.10" } }));
  await page.route("**/api/tunnel", (route) =>
    route.fulfill({ json: { mode: "quick", state: "stopped", phase: null, url: null, error: null, warning: null } }),
  );
  await stubTerminalSocket(page);
  const port = new URL(baseURL).port;
  await page.goto(aiLocal ? `http://ai.local:${port}/` : "/");
  await page.evaluate(() => document.fonts.ready);
}

const SETUP_ROOT = "body";
const DIALOG_ROOT = '[role="dialog"]';

for (const width of WIDTHS) {
  for (const theme of THEMES) {
    const tag = `${width}-${theme}`;
    test(`app login ${tag}`, async ({ page, baseURL }) => {
      let release: () => void = () => undefined;
      await openApp(page, width, theme, "login", false, baseURL ?? "");
      await expect(page.getByPlaceholder("Password")).toBeVisible();
      await save(page, `app-login-${tag}`, SETUP_ROOT);
      await page.getByPlaceholder("Password").fill("wrong");
      await save(page, `app-login-filled-${tag}`, SETUP_ROOT);
      await page.route("**/api/auth/login", async (route) => {
        await new Promise<void>((resolve) => (release = resolve));
        await route.fulfill({ status: 401, json: { error: "Incorrect password" } });
      });
      await page.getByRole("button", { name: "Go" }).click();
      await save(page, `app-login-loading-${tag}`, SETUP_ROOT);
      release();
      await expect(page.getByRole("alert")).toBeVisible();
      await save(page, `app-login-error-${tag}`, SETUP_ROOT);
    });
    for (const aiLocal of width < 768 ? [false] : [false, true]) {
      const host = aiLocal ? "-ailocal" : "";
      test(`app setup ${tag}${host}`, async ({ page, baseURL }) => {
        await openApp(page, width, theme, "setup", aiLocal, baseURL ?? "");
        await expect(page.getByRole("heading", { name: "Set up your workspace" })).toBeVisible();
        await save(page, `app-setup${host}-${tag}`, SETUP_ROOT);
        await page.route("**/api/locations/exists**", (route) => route.fulfill({ json: { exists: false } }));
        await page.locator('input[placeholder="/Users/your-user/projects/my-repo"]').first().fill("/nope/missing");
        await expect(page.getByText("Folder not found").first()).toBeVisible();
        await save(page, `app-setup-error${host}-${tag}`, SETUP_ROOT);
      });
      test(`app settings ${tag}${host}`, async ({ page, baseURL }) => {
        await openApp(page, width, theme, "app", aiLocal, baseURL ?? "");
        await expect(page.getByTitle("New instance").first()).toBeVisible();
        await (width < 768 ? page.getByTitle("Settings") : page.getByRole("button", { name: "Settings" })).click();
        await expect(page.getByRole("heading", { name: "Your workspace" })).toBeVisible();
        await page.waitForTimeout(600);
        await save(page, `app-settings${host}-${tag}`, SETUP_ROOT);
        await page.setViewportSize({ width, height: 2400 });
        await save(page, `app-settings-tall${host}-${tag}`, SETUP_ROOT);
        let release: () => void = () => undefined;
        await page.route("**/api/config", async (route) => {
          if (route.request().method() !== "PUT") return route.fallback();
          await new Promise<void>((resolve) => (release = resolve));
          await route.fulfill({ status: 500, json: { error: "Could not write the config file" } });
        });
        await page.getByRole("button", { name: "Save" }).click();
        await save(page, `app-settings-saving${host}-${tag}`, SETUP_ROOT);
        release();
        await expect(page.getByText("Could not write the config file")).toBeVisible();
        await save(page, `app-settings-saveerror${host}-${tag}`, SETUP_ROOT);
      });
    }
    test(`app new instance ${tag}`, async ({ page, baseURL }) => {
      await openApp(page, width, theme, "app", false, baseURL ?? "");
      await expect(page.getByTitle("New instance").first()).toBeVisible();
      if (width < 768) await expect(page.getByText("$1.32")).toHaveCount(4);
      await Promise.all([
        page.waitForResponse((response) => response.url().includes("/api/locations/branches")),
        page.getByTitle("New instance").first().click(),
      ]);
      await expect(page.getByPlaceholder("instance-name")).toBeFocused();
      await page.addStyleTag({ content: ".xterm { visibility: hidden; }" });
      await save(page, `app-new-${tag}`, DIALOG_ROOT);
      await page.getByPlaceholder("instance-name").fill("api-gateway");
      await save(page, `app-new-error-${tag}`, DIALOG_ROOT);
      await page.getByPlaceholder("instance-name").fill("fresh-session");
      let release: () => void = () => undefined;
      await page.route("**/api/instances", async (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        await new Promise<void>((resolve) => (release = resolve));
        await route.fulfill({ status: 500, json: { error: "tmux could not start the session" } });
      });
      await page.getByRole("button", { name: "Launch" }).click();
      await page.waitForTimeout(100);
      await save(page, `app-new-loading-${tag}`, DIALOG_ROOT);
      release();
      await expect(page.getByText("tmux could not start the session")).toBeVisible();
      await save(page, `app-new-launcherror-${tag}`, DIALOG_ROOT);
    });
    test(`app branch search ${tag}`, async ({ page, baseURL }) => {
      await openApp(page, width, theme, "app", false, baseURL ?? "");
      await expect(page.getByTitle("New instance").first()).toBeVisible();
      await Promise.all([
        page.waitForResponse((response) => response.url().includes("/api/locations/branches")),
        page.getByTitle("New instance").first().click(),
      ]);
      await page.getByRole("dialog", { name: "New instance" }).getByRole("button", { name: /Change/ }).click();
      await expect(page.getByRole("dialog", { name: "Choose source" })).toBeVisible();
      await expect(page.getByText("feature/checkout").last()).toBeVisible();
      await page.addStyleTag({ content: ".xterm { visibility: hidden; }" });
      await save(page, `app-branch-${tag}`, '[role="dialog"][aria-label="Choose source"]');
      await page.getByPlaceholder("Search or browse...").fill("zzz-none");
      await save(page, `app-branch-create-${tag}`, '[role="dialog"][aria-label="Choose source"]');
    });
    test(`app resume ${tag}`, async ({ page, baseURL }) => {
      await openApp(page, width, theme, "app", false, baseURL ?? "");
      await page.route("**/api/instances/resumable**", (route) => route.fulfill({ json: { hasSession: true } }));
      await expect(page.getByTitle("New instance").first()).toBeVisible();
      await Promise.all([
        page.waitForResponse((response) => response.url().includes("/api/locations/branches")),
        page.getByTitle("New instance").first().click(),
      ]);
      await page.getByRole("button", { name: "Launch" }).click();
      await expect(page.getByRole("dialog", { name: "Resume session?" })).toBeVisible();
      await page.addStyleTag({ content: ".xterm { visibility: hidden; }" });
      await save(page, `app-resume-${tag}`, '[role="dialog"][aria-label="Resume session?"]');
    });
  }
}
