// Writes docs/mi-2.0/export/: every app screen as one self contained HTML file with the name of its
// handoff file and the V4 demo data, plus index.html showing each V4 screen next to its export.
// Skipped unless asked for:
//
//   V4_EXPORT=1 E2E_PORT=5301 npx playwright test v4-export
//   V4_EXPORT=1 V4_SHOTS=<dir> ... also screenshots every export and its V4 side by side into <dir>
//
// An export holds one static copy of the app's DOM per width and theme, each in its own iframe, so
// the app's media queries keep working. Light shows by default, "#dark" shows dark (CSS only).
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FIXED_ISO, REQUIRED_BLOCKED, THEMES, UPDATE_STATES, isMobileWidth, mockApi, type Theme } from "./fixtures";
import { mockDemoApi } from "./v4-demo";

const DESIGN_DIR: string = join(import.meta.dirname, "../../docs/mi-2.0/design");
const EXPORT_DIR: string = join(import.meta.dirname, "../../docs/mi-2.0/export");
const SHOTS_DIR: string | undefined = process.env.V4_SHOTS;

const HEIGHTS: Record<number, number> = { 1440: 900, 390: 844 };
const BOTH: number[] = [1440, 390];
const DESKTOP: number[] = [1440];
const MOBILE: number[] = [390];
// The locations the V4 prototype has in its settings.
const V4_LOCATIONS: string[] = ["/workspace/service", "/workspace/client"];

type Scenario = "app" | "login" | "setup";

interface ExportScreen {
  name: string;
  widths: number[];
  // The handoff file the V4 side is built from, and the call that brings it to this screen. The
  // numbered handoff files already make their own call.
  design?: string;
  v4?: string;
  scenario?: Scenario;
  // Routes added on top of the demo mocks, before the page loads.
  prepare?: (page: Page) => Promise<unknown>;
  open: (page: Page, width: number) => Promise<void>;
}

const reply = (body: unknown) => ({ contentType: "application/json", body: JSON.stringify(body) });
const needsYou = (page: Page) => page.getByRole("button", { name: /^Needs you, / }).first();

async function openBoard(page: Page, layout: "Board" | "List" = "Board"): Promise<void> {
  // Anchored: the rail also has an "Expand Orchestrator 01" button.
  await page.getByRole("button", { name: /^Orchestrator 01/ }).first().click();
  // "View" is Terminal / Board; "Layout" is List / Board, which the phone does not have.
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Board" }).click();
  await expect(page.getByRole("region", { name: "Board", exact: true })).toBeVisible();
  const toggle = page.getByRole("group", { name: "Layout" });
  if (await toggle.isVisible()) {
    await toggle.getByRole("button", { name: layout }).click();
  }
}

async function openMobileTerminal(page: Page, width: number): Promise<void> {
  if (isMobileWidth(width)) {
    await page.getByText("Development", { exact: true }).first().click();
    await expect(page.getByTitle("Back")).toBeVisible();
  }
}

async function openSettings(page: Page, width: number): Promise<void> {
  await (isMobileWidth(width) ? page.getByTitle("Settings") : page.getByRole("button", { name: "Settings" })).first().click();
  await expect(page.getByRole("heading", { name: "Your workspace" })).toBeVisible();
}

async function openNewInstance(page: Page): Promise<void> {
  await page.getByTitle("New instance").first().click();
  const dialog = page.getByRole("dialog", { name: "New instance" });
  await expect(dialog.getByRole("button", { name: /Change/ })).toBeEnabled();
}

// The commits the design draws.
const CURRENT = { currentCommit: "8b34fd1", currentSubject: "Improve terminal reconnect handling" };
const LATEST = { remoteCommit: "c91aa20", remoteSubject: "Add provider status improvements" };

async function openUpdate(page: Page, width: number): Promise<void> {
  await openMobileTerminal(page, width);
  // A required update's banner is the entry every width has.
  await page.route("**/api/update/check", (route) => route.fulfill(reply({ ...REQUIRED_BLOCKED, ...CURRENT, ...LATEST })));
  await page.reload();
  await openMobileTerminal(page, width);
  const open = page.getByRole("button", { name: "Open update screen" });
  await expect(open).toBeVisible();
  await page.route("**/api/update/check", (route) => route.fulfill(reply({ ...UPDATE_STATES.available, ...CURRENT, ...LATEST })));
  await open.click();
  await expect(page.getByRole("dialog", { name: "Update" }).getByRole("button", { name: "Apply update" })).toBeVisible();
  // The dialog's check answers with an optional update, so the banner leaves on its own.
  await expect(open).toBeHidden();
}

const login: ExportScreen["open"] = async (page) => {
  await expect(page.getByPlaceholder("Password")).toBeVisible();
};
// First run starts with one empty location: type the two the design draws.
const setup: ExportScreen["open"] = async (page) => {
  await expect(page.getByRole("heading", { name: "Set up your workspace" })).toBeVisible();
  const inputs = page.getByPlaceholder("/Users/your-user/projects/my-repo");
  await inputs.first().fill(V4_LOCATIONS[0]);
  await page.getByRole("button", { name: /Add location/ }).click();
  await page.getByRole("textbox").nth(1).fill(V4_LOCATIONS[1]);
  await page.getByRole("textbox").nth(1).blur();
};
const retry = (heading: string): ExportScreen["open"] => async (page) => {
  await expect(page.getByRole("heading", { name: heading })).toBeVisible({ timeout: 10_000 });
};
const connectionLost: Pick<ExportScreen, "prepare" | "open"> = {
  prepare: (page) => page.route("**/api/config", (route) => route.abort("failed")),
  open: retry("Reconnecting to the local server"),
};
const serverError: Pick<ExportScreen, "prepare" | "open"> = {
  prepare: (page) => page.route("**/api/instances", (route) => route.fulfill({ ...reply({ error: "Unexpected failure" }), status: 500 })),
  open: retry("Something went wrong on the server"),
};
const withV4Locations = (page: Page): Promise<unknown> =>
  page.route("**/api/config", (route) =>
    route.fulfill(reply({ locations: V4_LOCATIONS, enabledProviders: ["claude", "codex", "cursor", "custom"], configured: true })),
  );

const SCREENS: ExportScreen[] = [
  { name: "01-login-v4", widths: DESKTOP, scenario: "login", open: login },
  { name: "02-setup-v4", widths: DESKTOP, scenario: "setup", open: setup },
  { name: "04-new-instance-v4", widths: DESKTOP, open: openNewInstance },
  { name: "05-settings-v4", widths: DESKTOP, prepare: withV4Locations, open: openSettings },
  { name: "06-update-v4", widths: DESKTOP, open: openUpdate },
  { name: "07-connection-lost-v4", widths: DESKTOP, ...connectionLost },
  { name: "08-server-error-v4", widths: DESKTOP, ...serverError },
  { name: "09-login-mobile-v4", widths: MOBILE, scenario: "login", open: login },
  { name: "10-setup-mobile-v4", widths: MOBILE, scenario: "setup", open: setup },
  { name: "13-new-instance-mobile-v4", widths: MOBILE, open: openNewInstance },
  { name: "14-settings-mobile-v4", widths: MOBILE, prepare: withV4Locations, open: openSettings },
  { name: "15-update-mobile-v4", widths: MOBILE, open: openUpdate },
  { name: "16-connection-lost-mobile-v4", widths: MOBILE, ...connectionLost },
  { name: "17-server-error-mobile-v4", widths: MOBILE, ...serverError },
  // The design opens on the first orchestrator's list, and on the home on a phone.
  {
    name: "mi-v4",
    widths: BOTH,
    design: "mi-v4",
    open: async (page, width) => {
      if (!isMobileWidth(width)) await openBoard(page, "List");
    },
  },
  { name: "mi-v4-board", widths: BOTH, design: "mi-v4", v4: "filters.layout='Board';go('board','o1')", open: (page) => openBoard(page) },
  // The phone has no List / Board switch.
  { name: "mi-v4-list", widths: DESKTOP, design: "mi-v4", v4: "filters.layout='List';go('board','o1')", open: (page) => openBoard(page, "List") },
  {
    name: "mi-v4-needs-you",
    widths: BOTH,
    design: "mi-v4",
    v4: "go('attention')",
    open: async (page) => {
      await needsYou(page).click();
      await expect(page.getByRole("region", { name: "Needs you" })).toBeVisible();
    },
  },
  {
    name: "mi-v4-side-panel",
    widths: BOTH,
    design: "mi-v4",
    v4: "filters.layout='Board';go('board','o1');openDrawer('a0')",
    open: async (page) => {
      await openBoard(page);
      await page.locator("button[data-board-card]").filter({ hasText: "TASK-100" }).click();
      await expect(page.locator("[data-session-panel]")).toBeVisible();
    },
  },
  {
    name: "mi-v4-history",
    widths: BOTH,
    design: "mi-v4",
    v4: "go('history','o1')",
    open: async (page) => {
      await openBoard(page);
      await page.getByRole("region", { name: "Board" }).getByRole("button", { name: "History", exact: true }).click();
      await expect(page.getByRole("region", { name: "History" })).toBeVisible();
    },
  },
  {
    name: "mi-v4-workspace",
    widths: DESKTOP,
    design: "mi-v4",
    v4: "go('home')",
    open: async (page) => {
      await page.getByRole("complementary", { name: "Instances" }).getByRole("button", { name: /^Workspace/ }).click();
    },
  },
  { name: "mi-v4-mobile-home", widths: MOBILE, design: "mi-v4", v4: "go('home')", open: async () => undefined },
  { name: "mi-v4-mobile-terminal", widths: MOBILE, design: "mi-v4", v4: "go('terminal','m1')", open: openMobileTerminal },
];

// The V4 side of a screen: the handoff file plus its state call, with the theme taken from the hash.
function writeDesignCopy(screen: ExportScreen): void {
  const source: string = readFileSync(join(DESIGN_DIR, `${screen.design ?? screen.name}.html`), "utf-8");
  const calls: string = `setAppearance(location.hash==='#dark'?'dark':'light');${screen.v4 ?? ""}`;
  const marker = "</body></html>";
  expect(source, "handoff file ends as expected").toContain(marker);
  // Same clock and time zone as the app side, or the history times differ.
  const clock: string = `<script>{const Real=Date,now=${Date.parse(FIXED_ISO)};Date=class extends Real{constructor(...args){super(...(args.length?args:[now]))}static now(){return now}};for(const name of ['toLocaleString','toLocaleTimeString','toLocaleDateString','toDateString']){const original=Real.prototype[name];Real.prototype[name]=name==='toDateString'?function(){return original.call(new Real(this.getTime()+this.getTimezoneOffset()*60000))}:function(locale,options){return original.call(this,locale,{...options,timeZone:'UTC'})}}}</script>`;
  const copy: string = source.replace("<head>", () => `<head>${clock}`).replace(marker, () => `<script>${calls}</script>${marker}`);
  writeFileSync(join(EXPORT_DIR, "v4", `${screen.name}.html`), copy);
}

// The V4 terminals' own text, so both sides show the same lines.
async function readV4Logs(page: Page): Promise<Record<string, string>> {
  await page.goto(`file://${join(DESIGN_DIR, "mi-v4.html")}`);
  // A string: the prototype's `get` is a lexical global, not a window property.
  return page.evaluate<Record<string, string>>('Object.fromEntries(["m1","m2","o1","o2","a0"].map((id) => [id, get(id).log.join("\\n\\n")]))');
}

async function openApp(page: Page, screen: ExportScreen, width: number, theme: Theme, logs: Record<string, string>): Promise<void> {
  await page.setViewportSize({ width, height: HEIGHTS[width] });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript((stored: Theme) => {
    localStorage.setItem("ccdash.theme", stored);
    // As in the design: only the first orchestrator is open in the rail, and no update popover.
    localStorage.setItem("ccdash.collapsedOrchestrators", JSON.stringify(["o2"]));
    localStorage.setItem("ccdash.updatePopoverShownCommit", "c91aa20");
    // Without WebGL xterm renders real DOM rows, which a static copy keeps.
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      return type.startsWith("webgl") ? null : (original as (...args: unknown[]) => unknown).call(this, type, ...rest);
    } as typeof original;
  }, theme);
  if ((screen.scenario ?? "app") === "app") {
    await mockDemoApi(page);
  } else {
    await mockApi(page, screen.scenario ?? "app");
  }
  await screen.prepare?.(page);
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/"),
    (socket) => {
      const log: string = logs[new URL(socket.url()).pathname.split("/").pop() ?? ""] ?? "";
      let greeted = false;
      socket.onMessage((message) => {
        if (typeof message !== "string" || !message.includes('"ping"')) return;
        if (!greeted) socket.send(`${log.replace(/\n/g, "\r\n")}\r\n\r\n❯ `);
        greeted = true;
        socket.send(Buffer.alloc(0));
      });
    },
  );
  await page.goto("/");
  if ((screen.scenario ?? "app") === "app" && screen.prepare === undefined && isMobileWidth(width)) {
    await expect(needsYou(page)).toBeVisible();
  }
  await screen.open(page, width);
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
  // Terminal rows paint a few frames after their data arrives.
  await page.waitForTimeout(600);
}

// The current page as one HTML document without scripts: CSS and fonts inlined, form state kept.
function serialize(page: Page): Promise<string> {
  return page.evaluate(async () => {
    for (const input of document.querySelectorAll("input")) {
      if (input.type === "checkbox" || input.type === "radio") input.toggleAttribute("checked", input.checked);
      else input.setAttribute("value", input.value);
    }
    for (const option of document.querySelectorAll("option")) option.toggleAttribute("selected", option.selected);
    for (const area of document.querySelectorAll("textarea")) area.textContent = area.value;

    // Every instance keeps its terminal mounted, each with its own 256 colour rules.
    const shownOwners: string[] = [...document.querySelectorAll('[class*="xterm-dom-renderer-owner-"]')]
      .filter((element) => element.checkVisibility({ checkVisibilityCSS: true }))
      .flatMap((element) => [...element.classList].filter((name) => name.startsWith("xterm-dom-renderer-owner-")));

    let css: string = [...document.styleSheets]
      .flatMap((sheet) => [...sheet.cssRules].map((rule) => rule.cssText))
      .filter((rule) => {
        const owner: string | undefined = /xterm-dom-renderer-owner-\d+/.exec(rule)?.[0];
        return owner === undefined || shownOwners.includes(owner);
      })
      // The demo data is Latin: the other font subsets would only add weight.
      .filter((rule) => !(rule.startsWith("@font-face") && /cyrillic|greek|vietnamese/.test(rule)))
      .join("\n")
      .replace(/,\s*url\([^)]*\.woff["']?\)\s*format\(["']woff["']\)/g, "");
    const urls = new Set([...css.matchAll(/url\(["']?(?!data:|#)([^"')]+)["']?\)/g)].map((match) => match[1]));
    for (const url of urls) {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Cannot inline ${url}: ${response.status}`);
      const blob = await response.blob();
      const data = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.readAsDataURL(blob);
      });
      css = css.replaceAll(url, data);
    }

    const root = document.documentElement.cloneNode(true) as HTMLElement;
    for (const node of root.querySelectorAll("script, style, link, noscript")) node.remove();
    const style = document.createElement("style");
    style.textContent = `${css}\n*{animation:none!important;transition:none!important}`;
    root.querySelector("head")?.append(style);
    return `<!doctype html>${root.outerHTML}`;
  });
}

const escapeAttribute = (value: string): string => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");

interface Variant {
  width: number;
  theme: Theme;
  html: string;
}

function wrap(screen: ExportScreen, variants: Variant[]): string {
  const size = (width: number): string => (screen.widths.length === 1 ? "any" : isMobileWidth(width) ? "narrow" : "wide");
  const frames: string = variants
    .map(
      ({ width, theme, html }) =>
        `<iframe class="${theme} ${size(width)}" title="${screen.name} ${width} ${theme}" sandbox srcdoc="${escapeAttribute(html)}"></iframe>`,
    )
    .join("\n");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${screen.name} (app export)</title><style>
html,body{margin:0;height:100%;overflow:hidden}
iframe{display:none;border:0;width:100%;height:100%}
.light.any,.light.wide{display:block}
#dark:target~.light{display:none}
#dark:target~.dark.any,#dark:target~.dark.wide{display:block}
@media(max-width:767px){.light.wide,#dark:target~.dark.wide{display:none}.light.narrow,#dark:target~.dark.narrow{display:block}#dark:target~.light.narrow{display:none}}
</style></head><body><i id="dark"></i>
${frames}
</body></html>
`;
}

function indexPage(): string {
  const sections: string = SCREENS.map((screen) => {
    const rows: string = screen.widths
      .flatMap((width) =>
        THEMES.map((theme) => {
          const hash: string = theme === "dark" ? "#dark" : "";
          const side = (label: string, href: string): string =>
            `<figure><figcaption><a href="${href}">${label}</a></figcaption><div class="box w${width}"><iframe loading="lazy" title="${screen.name} ${label} ${width} ${theme}" src="${href}"></iframe></div></figure>`;
          return `<h3>${width} ${theme}</h3><div class="pair">${side("V4", `v4/${screen.name}.html${hash}`)}${side("App", `${screen.name}.html${hash}`)}</div>`;
        }),
      )
      .join("\n");
    return `<section id="${screen.name}"><h2>${screen.name}</h2>\n${rows}</section>`;
  }).join("\n");
  const links: string = SCREENS.map((screen) => `<a href="#${screen.name}">${screen.name}</a>`).join(" ");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>MI 2.0: V4 next to the app</title><style>
body{margin:24px;font:14px -apple-system,system-ui,sans-serif;background:#e8e8ea;color:#1d1d1f}
nav a{margin-right:12px;white-space:nowrap}
.pair{display:flex;gap:16px;flex-wrap:wrap}
figure{margin:0}
.box{overflow:hidden;background:#fff;border:1px solid #bbb}
iframe{border:0;transform-origin:0 0}
.w1440{width:648px;height:405px}.w1440 iframe{width:1440px;height:900px;transform:scale(.45)}
.w390{width:390px;height:844px}.w390 iframe{width:390px;height:844px}
</style></head><body><h1>V4 (left) next to the running app (right)</h1>
<p>Same demo data on both sides. A caption opens that file full size; add <code>#dark</code> to its address for dark. The app files are static copies written by <code>web/e2e/v4-export.e2e.ts</code>.</p>
<nav>${links}</nav>
${sections}
</body></html>
`;
}

test.skip(process.env.V4_EXPORT !== "1", "set V4_EXPORT=1 to write docs/mi-2.0/export/");

test.beforeAll(() => {
  mkdirSync(join(EXPORT_DIR, "v4"), { recursive: true });
});

for (const screen of SCREENS) {
  test(`export ${screen.name}`, async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    const variants: Variant[] = [];
    for (const width of screen.widths) {
      for (const theme of THEMES) {
        const context = await browser.newContext({ baseURL, locale: "en-US", timezoneId: "UTC" });
        const page = await context.newPage();
        const logs = await readV4Logs(page);
        await openApp(page, screen, width, theme, logs);
        variants.push({ width, theme, html: await serialize(page) });
        await context.close();
      }
    }
    writeDesignCopy(screen);
    writeFileSync(join(EXPORT_DIR, `${screen.name}.html`), wrap(screen, variants));
    writeFileSync(join(EXPORT_DIR, "index.html"), indexPage());

    if (SHOTS_DIR === undefined) return;
    mkdirSync(SHOTS_DIR, { recursive: true });
    for (const width of screen.widths) {
      for (const theme of THEMES) {
        // Offline and from disk, as the owner opens them.
        const context = await browser.newContext({ offline: true, viewport: { width, height: HEIGHTS[width] } });
        for (const [side, folder] of [["v4", "v4/"], ["app", ""]]) {
          const page = await context.newPage();
          const url: string = `file://${join(EXPORT_DIR, `${folder}${screen.name}.html`)}${theme === "dark" ? "#dark" : ""}`;
          await page.goto(url);
          await page.waitForTimeout(300);
          await page.screenshot({ path: join(SHOTS_DIR, `${screen.name}-${width}-${theme}-${side}.png`) });
          await page.close();
        }
        await context.close();
      }
    }
  });
}
