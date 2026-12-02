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
import { FIXED_ISO, THEMES, isMobileWidth, stubTerminalSocket, type Theme } from "./fixtures";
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
  await page.getByRole("button", { name: /Orchestrator 01/ }).first().click();
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Board" }).click();
  await expect(page.getByRole("region", { name: "Board", exact: true })).toBeVisible();
}

const SCREENS: Record<string, CompareScreen> = {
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
