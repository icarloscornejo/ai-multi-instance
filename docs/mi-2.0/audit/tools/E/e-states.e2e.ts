// Scratch spec for auditor E: renders the app's system states and dialogs and dumps measurements.
import { expect, test, type Locator, type Page } from "/Users/icarloscornejo/claude-multi-instance/node_modules/@playwright/test/index.mjs";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import {
  FIXED_ISO, INSTANCES, REMOTE_COMMIT, REQUIRED_BLOCKED, UPDATE_STATES, installApiTable, mockApi, stubTerminalSocket,
  type ApiTable, type Theme,
} from "/Users/icarloscornejo/claude-multi-instance/web/e2e/fixtures";

const DIR = "/Users/icarloscornejo/Desktop/mi-comparacion/detalle/E-scratch";
const DUMP = readFileSync(`${DIR}/dump.js`, "utf-8");
mkdirSync(`${DIR}/out/app`, { recursive: true });
const CHECK = "POST /api/update/check";
const APPLY = "POST /api/update/apply";

async function setup(page: Page, width: number, height: number, theme: Theme, scenario: "app" | "empty" = "app"): Promise<ApiTable> {
  await page.setViewportSize({ width, height });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript(([t, c]: [string, string]) => {
    localStorage.setItem("ccdash.theme", t);
    localStorage.setItem("ccdash.updatePopoverShownCommit", c);
  }, [theme, REMOTE_COMMIT] as [string, string]);
  await mockApi(page, scenario);
  const table = await installApiTable(page);
  await stubTerminalSocket(page);
  return table;
}

async function capture(page: Page, key: string, root: string): Promise<void> {
  await page.addStyleTag({ content: ".xterm { visibility: hidden; } *{animation-play-state:paused!important}" });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.evaluate(DUMP);
  const data = await page.evaluate((r) => (window as any).__dump(r), root);
  writeFileSync(`${DIR}/out/app/${key}.json`, JSON.stringify(data, null, 1));
  await page.screenshot({ path: `${DIR}/app/${key}.png` });
}

const UPDATE: [string, RegExp, (t: ApiTable) => void, ((p: Page, t: ApiTable) => Promise<void>)?][] = [
  ["checking", /Comparing/, (t) => t.set(CHECK, { body: UPDATE_STATES.current })],
  ["offline", /No connection/, (t) => t.set(CHECK, { abort: true })],
  ["current", /latest version/, (t) => t.set(CHECK, { body: UPDATE_STATES.current })],
  ["available", /3 commits behind/, (t) => t.set(CHECK, { body: UPDATE_STATES.available })],
  ["applying", /Applying update/, (t) => t.set(CHECK, { body: UPDATE_STATES.available }), async (p, t) => { t.hold(APPLY); await p.getByRole("button", { name: "Apply update" }).click(); }],
  ["restart", /Restart pending/, (t) => t.set(CHECK, { body: UPDATE_STATES.restart })],
  ["blocked", /Update blocked/, (t) => t.set(CHECK, { body: UPDATE_STATES.blocked })],
  ["diverged", /diverged/, (t) => t.set(CHECK, { body: UPDATE_STATES.diverged })],
];

const SIZES: [number, number][] = [[1280, 800], [390, 844]];
const THEMES: Theme[] = ["light", "dark"];

for (const [width, height] of SIZES) {
  for (const theme of THEMES) {
    for (const [name, text, prepare, reach] of UPDATE) {
      test(`update-${name}-${width}-${theme}`, async ({ page }) => {
        const table = await setup(page, width, height, theme);
        table.queue(CHECK, { body: REQUIRED_BLOCKED });
        prepare(table);
        await page.goto("/");
        await expect(page.getByRole("button", { name: "Open update screen" })).toBeVisible();
        if (name === "checking") table.hold(CHECK);
        await page.getByRole("button", { name: "Open update screen" }).click();
        const dialog = page.getByRole("dialog", { name: "Update" });
        await expect(dialog).toBeVisible();
        if (reach) { await expect(page.getByRole("button", { name: "Apply update" })).toBeVisible(); await reach(page, table); }
        await expect(dialog.getByRole("status")).toHaveText(text);
        await capture(page, `update-${name}-${width}-${theme}`, '[role="dialog"]');
      });
    }
    test(`reset-confirm-${width}-${theme}`, async ({ page }) => {
      const table = await setup(page, width, height, theme);
      table.queue(CHECK, { body: REQUIRED_BLOCKED });
      table.set(CHECK, { body: UPDATE_STATES.diverged });
      await page.goto("/");
      await page.getByRole("button", { name: "Open update screen" }).click();
      await page.getByRole("button", { name: "Reset to origin/main" }).click();
      await expect(page.getByRole("dialog", { name: "Reset to origin/main" })).toBeVisible();
      await capture(page, `reset-confirm-${width}-${theme}`, '[role="dialog"][aria-label="Reset to origin/main"]');
    });
    test(`connection-lost-${width}-${theme}`, async ({ page }) => {
      const table = await setup(page, width, height, theme);
      table.set("GET /api/config", { abort: true });
      await page.goto("/");
      await expect(page.getByRole("heading", { name: "Reconnecting to the local server" })).toBeVisible({ timeout: 10_000 });
      await capture(page, `connection-lost-${width}-${theme}`, "main");
    });
    test(`server-error-${width}-${theme}`, async ({ page }) => {
      const table = await setup(page, width, height, theme);
      table.set("GET /api/instances", { status: 500, body: { error: "x" } });
      await page.goto("/");
      await expect(page.getByRole("heading", { name: "Something went wrong on the server" })).toBeVisible({ timeout: 10_000 });
      await capture(page, `server-error-${width}-${theme}`, "main");
    });
    const openDocs = async (page: Page): Promise<void> => {
      await page.goto("/");
      await page.getByText("docs-site", { exact: true }).first().click();
      if (width <= 767) await expect(page.getByTitle("Back")).toBeVisible();
      else await expect(page.getByText("$1.32")).toBeVisible();
    };
    test(`delete-confirm-${width}-${theme}`, async ({ page }) => {
      await setup(page, width, height, theme);
      await openDocs(page);
      if (width <= 767) {
        await page.getByTitle("More").click();
        await capture(page, `action-sheet-${width}-${theme}`, '[role="dialog"]');
        await page.getByRole("button", { name: "Close instance" }).click();
      } else {
        await page.getByRole("button", { name: /Delete instance/ }).click();
      }
      await expect(page.getByRole("dialog", { name: "Delete instance" })).toBeVisible();
      await capture(page, `delete-confirm-${width}-${theme}`, '[role="dialog"][aria-label="Delete instance"]');
    });
    test(`restart-confirm-${width}-${theme}`, async ({ page }) => {
      await setup(page, width, height, theme);
      await page.route((url) => /\/api\/instances\/[^/]+\/restart$/.test(url.pathname), (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) }));
      await openDocs(page);
      if (width <= 767) {
        await page.getByTitle("More").click();
        await page.getByRole("button", { name: "Instance settings" }).click();
      }
      await page.getByRole("button", { name: /Restart session/ }).click();
      await expect(page.getByRole("dialog", { name: "Restart session" })).toBeVisible();
      await capture(page, `restart-confirm-${width}-${theme}`, '[role="dialog"][aria-label="Restart session"]');
      await page.getByRole("dialog", { name: "Restart session" }).getByRole("button", { name: "Restart" }).click();
      const notice = page.locator("div.fixed[role=status]");
      await expect(notice).toBeVisible({ timeout: 10_000 });
      await capture(page, `toast-restart-${width}-${theme}`, "div.fixed[role=status]");
    });
    test(`delete-orchestrator-${width}-${theme}`, async ({ page }) => {
      await setup(page, width, height, theme);
      const boss = { ...INSTANCES[0], id: "orch-1", label: "boss", orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 30, maxChildren: 4 } } };
      const kid = { ...INSTANCES[1], id: "kid-1", label: "kid-a", parentId: "orch-1" };
      await page.route((url) => url.pathname === "/api/instances", (route) => route.fulfill({ json: [boss, kid] }));
      await page.goto("/");
      await page.getByText("boss", { exact: true }).first().click();
      if (width <= 767) {
        await page.getByTitle("More").click().catch(() => {});
        await page.screenshot({ path: `${DIR}/app/orch-more-${width}-${theme}.png` });
        await page.getByRole("button", { name: /Close instance|Delete instance/ }).first().click();
      } else {
        await page.getByRole("button", { name: /Delete instance/ }).click();
      }
      await expect(page.getByRole("dialog", { name: "Delete instance" })).toBeVisible();
      await capture(page, `delete-orchestrator-${width}-${theme}`, '[role="dialog"][aria-label="Delete instance"]');
    });
    test(`empty-${width}-${theme}`, async ({ page }) => {
      await setup(page, width, height, theme, "empty");
      await page.goto("/");
      await expect(page.getByText("No active instances").first()).toBeVisible();
      await capture(page, `empty-${width}-${theme}`, "body");
    });
    test(`needs-empty-${width}-${theme}`, async ({ page }) => {
      await setup(page, width, height, theme, "empty");
      await page.goto("/");
      await expect(page.getByText("No active instances").first()).toBeVisible();
      const needs = page.getByRole("button", { name: /Needs you/ }).first();
      await needs.click({ timeout: 3000 }).catch(() => {});
      await capture(page, `needs-empty-${width}-${theme}`, "body");
    });
  }
}
