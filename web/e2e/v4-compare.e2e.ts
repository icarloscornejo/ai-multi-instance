// Renders a V4 design screen and the same app screen at the same size, theme, clock and demo data,
// and reports per element the V4 value, the app value and match or difference. A report, not a
// gate: it fails only when it cannot measure. Skipped unless asked for:
//
//   V4_COMPARE=1 E2E_PORT=5301 npx playwright test v4-compare            (every screen below)
//   V4_COMPARE=1 ... npx playwright test v4-compare -g "board 390 dark"  (one of them)
//   V4_PAIRS=pairs.json adds elements without editing this file:
//     { "board": [["card title", "<selector in the V4>", "<selector in the app>"]] }
//
// Selectors are Playwright selectors; the first visible match is measured. Reports go to
// web/test-results/v4-compare/ (JSON plus both screenshots).
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FIXED_ISO, REQUIRED_BLOCKED, THEMES, UPDATE_STATES, isMobileWidth, stubTerminalSocket, type Theme } from "./fixtures";
import { mockDemoApi } from "./v4-demo";

const WIDTHS: Record<number, number> = { 1440: 900, 1280: 800, 390: 844 };
const OUTPUT_DIR: string = join(import.meta.dirname, "../test-results/v4-compare");
const DESIGN_DIR = new URL("../../docs/mi-2.0/design/", import.meta.url);

type Pair = [name: string, v4: string, app: string];

interface CompareScreen {
  design: string;
  // Script run in the V4 page, which exposes its state functions as globals.
  v4?: string;
  app: (page: Page, width: number) => Promise<void>;
  pairs: Pair[];
}

const needsYou = (page: Page) => page.getByRole("button", { name: /^Needs you, / }).first();

async function openBoard(page: Page): Promise<void> {
  // The rail on desktop, the home card on mobile.
  await page.getByRole("button", { name: /^Orchestrator 01/ }).first().click();
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Board" }).click();
  await expect(page.getByRole("region", { name: "Board", exact: true })).toBeVisible();
}

// The side panel of one board card, on one of its tabs.
const openPanel = (ticket: string, tab: string) => async (page: Page): Promise<void> => {
  await openBoard(page);
  await page.locator("button[data-board-card]").filter({ hasText: ticket }).click();
  await page.locator("[data-session-panel]").getByRole("tab", { name: tab, exact: true }).click();
};
const inBoth = (name: string, v4: string, app: string): Pair => [name, `#drawer ${v4}`, `[data-session-panel] ${app}`];
const panelHead: Pair[] = [
  inBoth("head", ".drawer-head", "div:has(> div > #session-panel-title)"),
  inBoth("title", "#drawerTitle", "#session-panel-title"),
  inBoth("subtitle", ".drawer-head .spacer > small", "#session-panel-title + div"),
  inBoth("status", ".drawer-head .status", "#session-panel-title ~ div span:has(> [data-dot])"),
  inBoth("provider and cost", ".drawer-head .row small", "#session-panel-title ~ div > span:last-child"),
  inBoth("previous", '[aria-label="Previous session"]', '[aria-label="Previous session"]'),
  inBoth("open full", 'button[title="Open full terminal"]', 'button:text-is("Open full")'),
  inBoth("close", '[aria-label="Close panel"]', '[aria-label="Close panel"]'),
  inBoth("tab bar", ".tabs", '[role="tablist"]'),
  inBoth("tab on", ".tabs button.on", '[role="tab"][aria-selected="true"]'),
];

const SCREENS: Record<string, CompareScreen> = {
  panel: {
    design: "mi-v4.html",
    v4: "go('board','o1'); openDrawer('a0')",
    app: openPanel("TASK-100", "Terminal"),
    pairs: [
      ...panelHead,
      inBoth("stage band", ".terminal-meta", 'div:has(> h3:text-is("Stage"))'),
      inBoth("stage eyebrow", ".terminal-meta .eyebrow", 'h3:text-is("Stage")'),
      inBoth("stage step", ".step:not(.current)", '[aria-label="Stages"] li:not([aria-current])'),
      inBoth("stage current", ".step.current", '[aria-label="Stages"] li[aria-current]'),
      inBoth("question band", ".question", "div:has(> p)"),
      inBoth("question since", ".question small", "span:text-matches('waiting$')"),
      inBoth("question text", ".question p", "div:has(> p) > p"),
      inBoth("option primary", ".question button.primary", 'button:text-is("Preserve format")'),
      inBoth("option secondary", ".question button:not(.primary)", 'button:text-is("Use new contract")'),
    ],
  },
  "panel-stale": {
    design: "mi-v4.html",
    v4: "go('board','o1'); openDrawer('a1')",
    app: openPanel("TASK-101", "Terminal"),
    pairs: [inBoth("stale band", ".terminal-meta", 'div:text-matches("^External data")')],
  },
  "panel-details": {
    design: "mi-v4.html",
    v4: "go('board','o1'); openDrawer('a0'); setTab(1,true)",
    app: openPanel("TASK-100", "Details"),
    pairs: [
      inBoth("body", ".detail-body", '[role="tabpanel"]'),
      inBoth("heading", ".detail-body h2", '[role="tabpanel"] h2'),
      inBoth("section eyebrow", ".detail-body section .eyebrow", '[role="tabpanel"] section h3'),
      inBoth("metric", ".detail-body .metric", '[role="tabpanel"] section div:has(> div > span)'),
    ],
  },
  "panel-notes": {
    design: "mi-v4.html",
    v4: "go('board','o1'); openDrawer('a0'); setTab(2,true)",
    app: openPanel("TASK-100", "Notes"),
    pairs: [
      inBoth("eyebrow", ".detail-body .eyebrow", '[role="tabpanel"] > h3'),
      inBoth("markdown title", ".detail-body h2", '[role="tabpanel"] div h3'),
      inBoth("paragraph", ".detail-body p", '[role="tabpanel"] p'),
    ],
  },
  "panel-checks": {
    design: "mi-v4.html",
    v4: "go('board','o1'); openDrawer('a0'); setTab(3,true)",
    app: openPanel("TASK-100", "Checks"),
    pairs: [inBoth("th", ".detail-body th", "th"), inBoth("td", ".detail-body td", "td")],
  },
  "panel-values": {
    design: "mi-v4.html",
    v4: "go('board','o1'); openDrawer('a1'); setTab(2,true)",
    app: openPanel("TASK-101", "Artifacts"),
    pairs: [inBoth("metric", ".detail-body .metric", '[role="tabpanel"] > div > div > div')],
  },
  board: {
    design: "mi-v4.html",
    v4: "go('board','o1')",
    app: openBoard,
    pairs: [
      ["title", "#body h1", '[aria-label="Board"] h2'],
      ["search", "#search", 'role=searchbox[name="Search sessions"]'],
    ],
  },
  "needs-you": {
    design: "mi-v4.html",
    v4: "go('attention')",
    app: async (page) => {
      await needsYou(page).click();
      await expect(page.getByRole("region", { name: "Needs you" })).toBeVisible();
    },
    pairs: [
      ["title", "#body h1", '[aria-label="Needs you"] h2'],
      ["first row name", ".attention-row strong", '[aria-label="Needs you"] li strong'],
    ],
  },
  history: {
    design: "mi-v4.html",
    v4: "go('history','o1')",
    app: async (page) => {
      await openBoard(page);
      await page.getByRole("region", { name: "Board" }).getByRole("button", { name: "History", exact: true }).click();
      await expect(page.getByRole("region", { name: "History" })).toBeVisible();
    },
    pairs: [
      ["title", "#body h1", '[aria-label="History"] h2'],
      ["result filter", "#historyResult", 'role=combobox[name="Result"]'],
    ],
  },
};

// One screen per Update state. The required banner is the entry every width has, so the app loads
// with a required update and the dialog's own check then gets the state under test.
function updateScreen(state: string): CompareScreen {
  const dialog: string = '[role="dialog"][aria-label="Update"]';
  const reply = (body: unknown) => ({ contentType: "application/json", body: JSON.stringify(body) });
  const fixture = state === "applying" ? UPDATE_STATES.available : UPDATE_STATES[state as keyof typeof UPDATE_STATES] ?? UPDATE_STATES.current;
  // The commits the design draws, so the cards wrap the same way on both sides.
  const current = { currentCommit: "8b34fd1", currentSubject: "Improve terminal reconnect handling" };
  const latest =
    state === "current"
      ? { remoteCommit: current.currentCommit, remoteSubject: current.currentSubject }
      : { remoteCommit: "c91aa20", remoteSubject: "Add provider status improvements" };
  const checked = { ...fixture, ...current, ...latest };
  return {
    design: "mi-v4.html",
    // The demo-only state picker is not part of the design.
    v4: `go('terminal','m1');update('${state}');clearTimeout(updateTimer);document.querySelector('#modal details').remove()`,
    app: async (page) => {
      // The dialog shows what the app already knows while it re-checks, so the first reply carries
      // the same commits.
      await page.route("**/api/update/check", (route) => route.fulfill(reply({ ...REQUIRED_BLOCKED, ...current, ...latest })));
      await page.reload();
      const open = page.getByRole("button", { name: "Open update screen" });
      await expect(open).toBeVisible();
      await page.route("**/api/update/check", (route) => {
        if (state === "checking") return;
        return state === "offline" ? route.abort() : route.fulfill(reply(checked));
      });
      await open.click();
      if (state === "applying") {
        await page.route("**/api/update/apply", () => {});
        await page.getByRole("button", { name: "Apply update" }).click();
      }
      await expect(page.locator(`${dialog} [role="status"]`)).toBeVisible();
      if (state !== "checking") await expect(page.locator(`${dialog} [role="status"]`)).not.toHaveText("Checking for updates…");
    },
    pairs: [
      ["dialog", "#modal", dialog],
      ["refresh", '#modal [aria-label="Refresh update status"]', `${dialog} [aria-label="Check again"]`],
      ["status", '#modal [role="status"]', `${dialog} [role="status"]`],
      ["current card", "#modal .commit >> nth=0", `${dialog} .grid > div >> nth=0`],
      ["latest card", "#modal .commit >> nth=1", `${dialog} .grid > div >> nth=2`],
      ["current eyebrow", "#modal .commit .eyebrow", `${dialog} .grid > div > span >> nth=0`],
      ["card hash", "#modal .commit code", `${dialog} .grid > div > span >> nth=1`],
      ["card subject", "#modal .commit p", `${dialog} .grid > div > span >> nth=2`],
      ["arrow", "#modal .compare-arrow", `${dialog} .grid > [aria-hidden]`],
      ["close", "#modal .stack > .row:last-child button >> nth=0", `${dialog} [data-update-footer] button >> nth=0`],
      ...(["available", "restart", "diverged"].includes(state)
        ? [["action", "#modal .stack > .row:last-child button >> nth=1", `${dialog} [data-update-footer] button >> nth=1`] as Pair]
        : []),
      ...(state === "available"
        ? ([
            ["what's new", "#modal .stack h2", `${dialog} h2 >> nth=1`],
            ["list", "#modal .stack > .panel", `${dialog} h2 + div`],
            ["list row", "#modal .pref-row >> nth=0", `${dialog} h2 + div > div >> nth=0`],
            ["row hash", "#modal .pref-row code >> nth=0", `${dialog} h2 + div span >> nth=0`],
            ["row text", "#modal .pref-row span >> nth=0", `${dialog} h2 + div span >> nth=1`],
          ] as Pair[])
        : []),
    ],
  };
}

for (const state of ["checking", "offline", "current", "available", "applying", "restart", "blocked", "diverged"]) {
  SCREENS[`update-${state}`] = updateScreen(state);
}

interface Measure {
  text: string;
  box: string;
  position: string;
  font: string;
  color: string;
  background: string;
  border: string;
  radius: string;
  padding: string;
  gap: string;
  icons: string;
}

async function measure(page: Page, selector: string): Promise<Measure | null> {
  const found = page.locator(selector).filter({ visible: true }).first();
  if ((await found.count()) === 0) {
    return null;
  }
  return found.evaluate((element): Measure => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      text: ((element as HTMLElement).innerText ?? "").replace(/\s+/g, " ").trim().slice(0, 80),
      box: `${Math.round(rect.width)}x${Math.round(rect.height)}`,
      position: `${Math.round(rect.x)},${Math.round(rect.y)}`,
      font: `${style.fontSize}/${style.lineHeight} ${style.fontWeight} ${style.letterSpacing} ${style.fontFamily.split(",")[0]} ${style.textTransform}`,
      color: style.color,
      background: style.backgroundColor,
      border: `${style.borderTopWidth} ${style.borderTopWidth === "0px" ? "" : style.borderTopColor}`,
      radius: style.borderTopLeftRadius,
      padding: style.padding,
      gap: style.gap,
      icons: [...element.querySelectorAll("svg")]
        .map((icon) => `${Math.round(icon.getBoundingClientRect().width)}x${Math.round(icon.getBoundingClientRect().height)}`)
        .join(" "),
    };
  });
}

const extraPairs: Record<string, Pair[]> =
  process.env.V4_PAIRS === undefined ? {} : JSON.parse(readFileSync(process.env.V4_PAIRS, "utf-8"));

test.skip(process.env.V4_COMPARE !== "1", "set V4_COMPARE=1 to compare the app against the V4");

for (const [screenName, screen] of Object.entries(SCREENS)) {
  for (const [width, height] of Object.entries(WIDTHS).map(([key, value]) => [Number(key), value])) {
    for (const theme of THEMES) {
      test(`${screenName} ${width} ${theme}`, async ({ page, context }) => {
        const design: Page = await context.newPage();
        for (const target of [design, page]) {
          await target.setViewportSize({ width, height });
          await target.clock.setFixedTime(FIXED_ISO);
          // The V4 applies its own mi-v4-prefs after ami-theme, so both are needed to go dark.
          await target.addInitScript((stored: Theme) => {
            localStorage.setItem("ccdash.theme", stored);
            localStorage.setItem("ami-theme", stored);
            localStorage.setItem("mi-v4-prefs", JSON.stringify({ appearance: stored }));
          }, theme);
        }

        await design.goto(new URL(screen.design, DESIGN_DIR).href);
        if (screen.v4 !== undefined) {
          await design.evaluate(screen.v4);
        }

        const unmocked: string[] = await mockDemoApi(page);
        await stubTerminalSocket(page);
        await page.goto("/");
        if (isMobileWidth(width)) {
          await expect(needsYou(page)).toBeVisible();
        }
        await screen.app(page, width);

        mkdirSync(OUTPUT_DIR, { recursive: true });
        const base: string = join(OUTPUT_DIR, `${screenName}-${width}-${theme}`);
        for (const [side, target] of [["v4", design], ["app", page]] as const) {
          await target.evaluate(() => document.fonts.ready);
          await target.addStyleTag({ content: ".xterm { visibility: hidden; }" });
          await target.screenshot({ path: `${base}-${side}.png`, animations: "disabled" });
        }

        const rows: { element: string; property: string; v4: string; app: string; result: "match" | "diff" }[] = [];
        for (const [element, v4Selector, appSelector] of [...screen.pairs, ...(extraPairs[screenName] ?? [])]) {
          const expected = await measure(design, v4Selector);
          const actual = await measure(page, appSelector);
          if (expected === null || actual === null) {
            const shown = (found: Measure | null): string => (found === null ? "missing" : "present");
            const result = expected === actual ? "match" : "diff";
            rows.push({ element, property: "presence", v4: shown(expected), app: shown(actual), result });
            continue;
          }
          for (const property of Object.keys(expected) as (keyof Measure)[]) {
            const result = expected[property] === actual[property] ? "match" : "diff";
            rows.push({ element, property, v4: expected[property], app: actual[property], result });
          }
        }

        writeFileSync(`${base}.json`, JSON.stringify(rows, null, 2));
        const differences = rows.filter((row) => row.result === "diff");
        console.log(
          [`${screenName} ${width} ${theme}: ${rows.length - differences.length} match, ${differences.length} diff`]
            .concat(differences.map((row) => `  ${row.element} ${row.property}: V4 ${row.v4} | app ${row.app}`))
            .join("\n"),
        );
        // A selector that finds nothing on either side measured nothing.
        expect(rows.filter((row) => row.property === "presence" && row.result === "match"), "pairs that match nothing").toEqual([]);
        expect(unmocked, "API calls without a mock").toEqual([]);
      });
    }
  }
}
