// Group B audit: the V4 drawer, Needs you and History against the real app, measured in one run.
// Prints a diff per state and writes screenshots and side-by-side pairs. Read-only on the repo.
import { expect, test, type Browser, type Page } from "/Users/icarloscornejo/claude-multi-instance/node_modules/@playwright/test/index.mjs";
import type { AgentStatesResponse, HistoryRecord, Instance } from "/Users/icarloscornejo/claude-multi-instance/web/src/types";
import { FIXED_ISO, INSTANCES, mockApi, stubTerminalSocket } from "/Users/icarloscornejo/claude-multi-instance/web/e2e/fixtures";
import { measure } from "./measure.mjs";
import { DETAIL_V4, HISTORY_APP, HISTORY_V4, NEEDS_APP, NEEDS_V4, PANEL_APP, PANEL_V4, RECORD_V4 } from "./specs.mjs";

const DIR = "/Users/icarloscornejo/Desktop/mi-comparacion/detalle/B-scratch";
const V4 = "file:///Users/icarloscornejo/Downloads/mi-2.0-handoff/design/mi-v4.html";
const minutesAgo = (minutes: number): string => new Date(Date.parse(FIXED_ISO) - minutes * 60_000).toISOString();
const BASE: Instance = INSTANCES[0];
const REPOS = ["api", "web", "mobile"];
const TITLES = ["Refine request handling", "Update navigation states", "Add integration coverage", "Review cache behavior", "Improve accessibility labels", "Clean up retry logic", "Validate response schema", "Optimize background sync", "Document API contracts", "Resolve pagination edge cases", "Improve error recovery"];

const boss: Instance = {
  ...BASE, id: "o1", label: "Orchestrator 01", tmuxSession: "o1",
  orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 30, maxChildren: 13, jiraProjects: ["TASK", "CORE"] } },
};
const solo: Instance = { ...BASE, id: "m2", label: "Release review", tmuxSession: "m2" };
const kids: Instance[] = Array.from({ length: 11 }, (_unused, index) => ({
  ...BASE,
  id: `c${index}`,
  label: TITLES[index],
  tmuxSession: `c${index}`,
  parentId: "o1",
  worktree: { sourcePath: `/Users/dev/projects/${REPOS[index % 3]}`, branch: `feature/task-${100 + index}`, created: true },
  ...(index % 4 !== 3 && { tag: { label: `TASK-${100 + index}`, link: `https://jira.example/browse/TASK-${100 + index}` } }),
}));
const states: AgentStatesResponse = { m2: { state: "waiting", updatedAt: minutesAgo(25), needSince: minutesAgo(25) }, o1: { state: "working", updatedAt: minutesAgo(1) } };
kids.forEach((kid, index) => {
  if (index === 0) states[kid.id] = { state: "waiting", updatedAt: minutesAgo(18), needSince: minutesAgo(18) };
  else if (index === 7) states[kid.id] = { state: "waiting", updatedAt: minutesAgo(11), needSince: minutesAgo(11) };
  else if (index === 10) states[kid.id] = { state: "idle", updatedAt: minutesAgo(14), needSince: minutesAgo(4) };
  else if (index === 5) states[kid.id] = { state: "idle", updatedAt: minutesAgo(4) };
  else states[kid.id] = { state: "working", updatedAt: minutesAgo(2) };
});
// The V4 demo's four records of Orchestrator 01.
const history: HistoryRecord[] = [
  { label: "Validate response schema", tag: { label: "TASK-120" }, repo: "mobile", result: { status: "completed", text: "Changes integrated" }, costUsd: 4.8, ended: 30 },
  { label: "Optimize background sync", tag: { label: "TASK-121" }, repo: "api", result: { status: "completed", text: "Changes integrated" }, costUsd: 4.98, ended: 60 },
  { label: "Document API contracts", tag: { label: "TASK-122" }, repo: "web", result: { status: "failed", text: "Verification failed" }, costUsd: null, ended: 90 },
  { label: "Resolve pagination edge cases", tag: null, repo: "mobile", result: { status: "cancelled", text: "By user" }, costUsd: 5.34, ended: 120 },
].map((one, index) => ({
  recordId: `h${index}`, id: `h${index}`, label: one.label, tag: one.tag, branch: `feature/task-${120 + index}`,
  parentName: "Orchestrator 01", parentId: "o1", parentCreatedAt: FIXED_ISO, repo: `/Users/dev/projects/${one.repo}`,
  result: one.result as HistoryRecord["result"], costUsd: one.costUsd, startedAt: minutesAgo(120 + 60 * index), endedAt: minutesAgo(one.ended),
}));
const SESSION_DATA: Record<string, unknown> = {
  c0: {
    stages: { names: ["Research", "Implement", "Validate"], current: 1 },
    question: {
      text: "Should I preserve the existing response format or introduce the new contract?",
      options: [{ label: "Preserve format", text: "Preserve the existing response format." }, { label: "Use new contract", text: "Introduce the new contract." }],
    },
    events: [{ time: Date.parse(FIXED_ISO) - 500_000, text: "Research complete" }],
    tabs: [
      { name: "Notes", type: "markdown", content: "# Implementation notes\nPreserve compatibility with existing clients.\n- Validate edge cases\n- Keep the public interface stable" },
      { name: "Checks", type: "table", columns: ["Check", "Result"], rows: [["Compatibility", "Passed"], ["Integration", "Pending"]] },
    ],
    budget: 5,
  },
  c1: { stages: { names: ["Prepare", "Execute", "Review"], current: 1 }, tabs: [{ name: "Artifacts", type: "key-value", values: { Output: "Draft available", Version: "2" } }] },
};

async function openApp(page: Page, width: number, theme: string): Promise<void> {
  await page.setViewportSize({ width, height: width > 767 ? 800 : 844 });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript((stored: string) => {
    localStorage.setItem("ccdash.theme", stored);
    localStorage.setItem("ccdash.boardOrchestrators", '["o1"]');
    localStorage.setItem("ccdash.updatePopoverShownCommit", "bbbbbbb1234567890abcdef1234567890abcdef0");
  }, theme);
  await mockApi(page, "app");
  await page.route(
    (url) => url.pathname.startsWith("/api/instances") || ["/api/history", "/api/ticket-queue"].includes(url.pathname),
    async (route) => {
      const { pathname } = new URL(route.request().url());
      const json = (body: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
      if (route.request().method() !== "GET") return route.fallback();
      if (pathname === "/api/ticket-queue") return json({ project: "TASK", generatedAt: FIXED_ISO, baseUrl: "https://jira.example", ready: [], blocked: [], sequenced: [] });
      if (pathname === "/api/history") return json(history);
      if (pathname === "/api/instances") return json([boss, solo, ...kids]);
      if (pathname === "/api/instances/agent-states") return json(states);
      if (pathname.endsWith("/terminal-tail")) {
        const id = pathname.split("/")[3];
        return json({ lines: id === "m2" ? ["Review complete. Run the integration suite?"] : ["Working on " + (kids.find((kid) => kid.id === id)?.label ?? id) + ".", "Awaiting confirmation before continuing."] });
      }
      const child = pathname.match(/^\/api\/instances\/([^/]+)\/session-data$/);
      if (child) {
        const snapshot = SESSION_DATA[child[1]] ?? null;
        return json({ snapshot, stale: child[1] === "c1", updatedAt: child[1] === "c1" ? minutesAgo(8) : minutesAgo(1) });
      }
      return route.fallback();
    },
  );
  await stubTerminalSocket(page);
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(800);
}

async function openV4(browser: Browser, width: number, theme: string, script: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height: width > 767 ? 800 : 844 }, locale: "en-US" });
  await page.addInitScript((stored: string) => localStorage.setItem("ami-theme", stored), theme);
  await page.goto(V4);
  await page.waitForTimeout(300);
  // The stored prefs (default light) win over ami-theme on load, so the theme is set after.
  await page.evaluate(`setAppearance('${theme}');${script}`);
  await page.waitForTimeout(400);
  return page;
}

async function openBoard(page: Page, width: number): Promise<void> {
  if (width <= 767) await page.getByText("Orchestrator 01", { exact: true }).first().click();
  else await page.getByText("Orchestrator 01", { exact: true }).first().click();
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Board" }).click();
  await expect(page.getByRole("region", { name: "Board", exact: true })).toBeVisible();
}

async function openPanel(page: Page, width: number, kid: string): Promise<void> {
  await openBoard(page, width);
  await page.getByRole("region", { name: "Board", exact: true }).locator("button[data-board-card]").filter({ hasText: kid }).first().click();
  await expect(page.locator("[data-session-panel]")).toBeVisible();
  await page.waitForTimeout(1200);
}

const PROPS = ["x", "y", "w", "h", "fs", "fw", "lh", "ls", "tt", "ff", "color", "bg", "bt", "bb", "bl", "radius", "pad", "gap", "shadow", "text"];
function diff(label: string, v4: Record<string, Record<string, unknown> | null>, app: Record<string, Record<string, unknown> | null>): void {
  const lines: string[] = [`##### ${label}`];
  for (const key of new Set([...Object.keys(v4), ...Object.keys(app)])) {
    const left = v4[key];
    const right = app[key];
    if (!(key in v4)) { lines.push(`  ${key}: APP-ONLY ${right ? JSON.stringify(right) : "(no visible)"}`); continue; }
    if (!(key in app)) { lines.push(`  ${key}: V4-ONLY ${left ? JSON.stringify(left) : "(no visible)"}`); continue; }
    if (!left || !right) { lines.push(`  ${key}: v4=${left ? JSON.stringify(left) : "MISSING"} | app=${right ? JSON.stringify(right) : "MISSING"}`); continue; }
    const deltas = PROPS.filter((prop) => left[prop] !== right[prop]).map((prop) => `${prop}: ${left[prop]} -> ${right[prop]}`);
    lines.push(`  ${key}: ${deltas.length ? deltas.join(" ; ") : "IGUAL"}`);
  }
  console.log(lines.join("\n"));
}

async function pair(browser: Browser, name: string, left: Buffer, right: Buffer, width: number): Promise<void> {
  const page = await browser.newPage({ viewport: { width: width * 2 + 30, height: 900 } });
  const img = (buffer: Buffer, title: string) => `<div><div style="font:bold 16px sans-serif;background:#000;color:#fff;padding:6px">${title}</div><img src="data:image/png;base64,${buffer.toString("base64")}"></div>`;
  await page.setContent(`<body style="margin:0;background:#888;display:flex;gap:10px;padding:5px">${img(left, "V4 aprobado")}${img(right, "App real (main)")}</body>`);
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${DIR}/pair/${name}.png`, fullPage: true });
  await page.close();
}

type Job = { name: string; v4Script: string; v4Specs: Record<string, string>; appSpecs: Record<string, string>; open: (page: Page, width: number) => Promise<void> };
const JOBS: Job[] = [
  { name: "panel", v4Script: "paused=true;go('board','o1');openDrawer(children('o1')[0].id)", v4Specs: PANEL_V4, appSpecs: PANEL_APP, open: (page, width) => openPanel(page, width, "TASK-100") },
  { name: "panel-stale", v4Script: "paused=true;go('board','o1');openDrawer(children('o1')[1].id)", v4Specs: PANEL_V4, appSpecs: PANEL_APP, open: (page, width) => openPanel(page, width, "TASK-101") },
  { name: "panel-stalled", v4Script: "paused=true;go('board','o1');openDrawer(children('o1').find(x=>display(x)==='Stalled').id)", v4Specs: PANEL_V4, appSpecs: PANEL_APP, open: (page, width) => openPanel(page, width, "TASK-110") },
  {
    name: "needs", v4Script: "paused=true;go('attention')", v4Specs: NEEDS_V4, appSpecs: NEEDS_APP,
    open: async (page) => {
      await page.getByRole("button", { name: /^Needs you,/ }).first().click();
      await expect(page.locator('section[aria-label="Needs you"]')).toBeVisible();
      await page.waitForTimeout(600);
    },
  },
  {
    name: "history", v4Script: "paused=true;go('history','o1')", v4Specs: HISTORY_V4, appSpecs: HISTORY_APP,
    open: async (page, width) => {
      await page.getByRole("button", { name: "History", exact: true }).last().click();
      await expect(page.locator('section[aria-label="History"]')).toBeVisible();
      await page.waitForTimeout(600);
      void width;
    },
  },
];

for (const job of JOBS) {
  for (const width of [1280, 1440, 390]) {
    for (const theme of ["light", "dark"]) {
      test(`${job.name} ${width} ${theme}`, async ({ page, browser }) => {
        const v4 = await openV4(browser, width, theme, job.v4Script);
        const v4Shot = await v4.screenshot({ path: `${DIR}/v4/${job.name}-${width}-${theme}.png` });
        const v4Data = await measure(v4, job.v4Specs);
        await openApp(page, width, theme);
        await job.open(page, width);
        const appShot = await page.screenshot({ path: `${DIR}/app/${job.name}-${width}-${theme}.png` });
        const appData = await measure(page, job.appSpecs);
        diff(`${job.name} ${width} ${theme}`, v4Data, appData);
        await pair(browser, `${job.name}-${width}-${theme}`, v4Shot, appShot, width);
        await v4.close();
      });
    }
  }
}

test("extra zoom pill and wide", async ({ page, browser }) => {
  const v4 = await openV4(browser, 1440, "light", "paused=true;go('board','o1');openDrawer(children('o1')[0].id)");
  console.log("##### extra v4", JSON.stringify(await measure(v4, { pill: "#drawer .terminal-bottom", surface: "#drawer .terminal-surface", dialogShadow: "dialog#drawer" })));
  console.log("##### extra v4 shadow", await v4.evaluate(() => getComputedStyle(document.querySelector("dialog#drawer") as Element).boxShadow + " | " + getComputedStyle(document.querySelector("#drawer .terminal-bottom") as Element).boxShadow));
  await openApp(page, 1440, "light");
  await openPanel(page, 1440, "TASK-100");
  console.log("##### extra app", JSON.stringify(await measure(page, { pill: '[data-session-panel] div:has(> [aria-label="Decrease terminal font size"])', terminalWrap: "[data-session-panel] .xterm" })));
  console.log("##### extra app shadow", await page.evaluate(() => getComputedStyle(document.querySelector("[data-session-panel]") as Element).boxShadow + " | " + getComputedStyle(document.querySelector('[data-session-panel] div:has(> [aria-label="Decrease terminal font size"])') as Element).boxShadow));
  console.log("##### extra app font", await page.evaluate(() => { const m = document.querySelector("[data-session-panel] .xterm-char-measure-element") as HTMLElement | null; return m ? getComputedStyle(m).fontSize + " " + getComputedStyle(m).fontFamily : "none"; }));
  await page.getByRole("button", { name: "Wide panel" }).click();
  await page.waitForTimeout(300);
  console.log("##### extra app wide", JSON.stringify(await measure(page, { panel: "[data-session-panel]", wide: "[data-session-panel] button|Wide panel" })));
  await page.screenshot({ path: `${DIR}/app/panel-wide-1440-light.png` });
  await v4.close();
});

// Side-by-side crops of the worst items, from the screenshots above.
const CROPS: [string, string, number[], number[]][] = [
  ["crop-panel-header", "panel-1280-light", [491, 0, 789, 330], [490, 0, 790, 450]],
  ["crop-panel-header-dark", "panel-1280-dark", [491, 0, 789, 330], [490, 0, 790, 450]],
  ["crop-panel-stalled", "panel-stalled-1280-light", [491, 0, 789, 240], [490, 0, 790, 240]],
  ["crop-panel-stale", "panel-stale-1280-light", [491, 0, 789, 260], [490, 0, 790, 330]],
  ["crop-panel-zoom", "panel-1280-light", [1130, 720, 150, 80], [1130, 720, 150, 80]],
  ["crop-needs-rows", "needs-1280-light", [268, 60, 700, 440], [330, 20, 870, 330]],
  ["crop-history-rows", "history-1280-light", [268, 60, 700, 360], [330, 20, 870, 470]],
];
test("crops", async ({ page }) => {
  const { readFileSync } = await import("node:fs");
  for (const [name, shot, left, right] of CROPS) {
    const box = (side: string, [x, y, w, h]: number[], title: string) =>
      `<div><div style="font:bold 14px sans-serif;background:#000;color:#fff;padding:4px">${title}</div><div style="width:${w}px;height:${h}px;background:url(data:image/png;base64,${readFileSync(`${DIR}/${side}/${shot}.png`).toString("base64")}) -${x}px -${y}px"></div></div>`;
    await page.setContent(`<body style="margin:0;background:#888;display:flex;gap:10px;padding:5px;align-items:flex-start">${box("v4", left, "V4 aprobado")}${box("app", right, "App real (main)")}</body>`);
    await page.waitForTimeout(150);
    await page.screenshot({ path: `${DIR}/pair/${name}.png`, fullPage: true });
  }
});

// Panel tabs: Details and external tabs in V4, external tabs inside the header in the app.
for (const theme of ["light", "dark"]) {
  for (const [index, tab] of [[1, "Details"], [2, "Notes"], [3, "Checks"]] as const) {
    test(`panel tab ${tab} 1280 ${theme}`, async ({ page, browser }) => {
      const v4 = await openV4(browser, 1280, theme, `paused=true;go('board','o1');openDrawer(children('o1')[0].id);setTab(${index},true)`);
      const v4Shot = await v4.screenshot({ path: `${DIR}/v4/tab-${tab}-${theme}.png` });
      const v4Data = await measure(v4, DETAIL_V4);
      await openApp(page, 1280, theme);
      await openPanel(page, 1280, "TASK-100");
      const appTab = page.locator('[data-session-panel] [role="tab"]').filter({ hasText: tab });
      if (await appTab.count()) await appTab.first().click();
      await page.waitForTimeout(300);
      const appShot = await page.screenshot({ path: `${DIR}/app/tab-${tab}-${theme}.png` });
      const appData = await measure(page, {
        tabOn: '[data-session-panel] [role="tab"][aria-selected="true"]',
        body: '[data-session-panel] [role="tabpanel"]',
        h2: '[data-session-panel] [role="tabpanel"] h1, [data-session-panel] [role="tabpanel"] h2, [data-session-panel] [role="tabpanel"] h3',
        p: '[data-session-panel] [role="tabpanel"] p',
        th: '[data-session-panel] [role="tabpanel"] th',
        td: '[data-session-panel] [role="tabpanel"] td',
        metric: '[data-session-panel] [role="tabpanel"] dl > div',
      });
      diff(`tab ${tab} 1280 ${theme}`, v4Data, appData);
      await pair(browser, `tab-${tab}-${theme}`, v4Shot, appShot, 1280);
      await v4.close();
    });
  }
  test(`history record 1280 ${theme}`, async ({ page, browser }) => {
    const v4 = await openV4(browser, 1280, theme, "paused=true;go('history','o1');openRecord(history.filter(x=>x.parent==='o1').sort((a,b)=>b.ended-a.ended)[0].id)");
    const v4Shot = await v4.screenshot({ path: `${DIR}/v4/record-${theme}.png` });
    console.log("##### record v4", JSON.stringify(await measure(v4, RECORD_V4)));
    await openApp(page, 1280, theme);
    await page.getByRole("button", { name: "History", exact: true }).last().click();
    await page.waitForTimeout(500);
    await page.locator('section[aria-label="History"] button', { hasText: "Delete" }).first().click();
    await page.waitForTimeout(300);
    const appShot = await page.screenshot({ path: `${DIR}/app/record-${theme}.png` });
    await pair(browser, `record-${theme}`, v4Shot, appShot, 1280);
    await v4.close();
  });
}
