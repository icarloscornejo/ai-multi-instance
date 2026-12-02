// Group A audit: the real Board/List with data mirroring the V4 demo ("15" scenario, Orchestrator 01).
// Prints one "@@M <json>" line per state with computed metrics; screenshots to A-scratch/app.
import { expect, test, type Page } from "/Users/icarloscornejo/claude-multi-instance/node_modules/@playwright/test/index.mjs";
import type { AgentStatesResponse, HistoryRecord, Instance } from "/Users/icarloscornejo/claude-multi-instance/web/src/types";
import { FIXED_ISO, INSTANCES, mockApi, stubTerminalSocket } from "/Users/icarloscornejo/claude-multi-instance/web/e2e/fixtures";

const DIR = "/Users/icarloscornejo/Desktop/mi-comparacion/detalle/A-scratch";
const minutesAgo = (minutes: number): string => new Date(Date.parse(FIXED_ISO) - minutes * 60_000).toISOString();
const BASE: Instance = INSTANCES[0];
const REPOS = ["api", "web", "mobile"];
const TITLES = ["Refine request handling", "Update navigation states", "Add integration coverage", "Review cache behavior", "Improve accessibility labels", "Clean up retry logic", "Validate response schema", "Optimize background sync", "Document API contracts", "Resolve pagination edge cases", "Improve error recovery", "Audit storage limits"];

interface Scenario { children: boolean; jiraEmpty?: boolean; stopped?: boolean; noJira?: boolean }

function data({ children, jiraEmpty = false, stopped = false, noJira = false }: Scenario) {
  const boss: Instance = {
    ...BASE, id: "o1", label: "Orchestrator 01", tmuxSession: "o1",
    orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 30, maxChildren: 13, ...(noJira ? {} : { jiraProjects: ["TASK"] }) } },
  };
  const kids: Instance[] = children
    ? Array.from({ length: 11 }, (_unused, index) => ({
        ...BASE, id: `a${index}`, label: TITLES[index % 12], tmuxSession: `a${index}`, parentId: "o1",
        worktree: { sourcePath: `/Users/dev/projects/${REPOS[index % 3]}`, branch: `feature/task-${100 + index}`, created: true },
        ...(index % 4 !== 3 && { tag: { label: `TASK-${100 + index}`, link: `https://jira.example/browse/TASK-${100 + index}` } }),
      }))
    : [];
  const states: AgentStatesResponse = {};
  kids.forEach((kid, index) => {
    const kind = index % 7 === 0 ? "waiting" : index === 10 ? "stalled" : index % 5 === 0 ? "idle" : "working";
    states[kid.id] = {
      state: kind === "stalled" ? "idle" : kind,
      updatedAt: minutesAgo(2 + index),
      ...((kind === "waiting" || kind === "stalled") && { needSince: minutesAgo(18 - index) }),
    };
  });
  const history: HistoryRecord[] = children
    ? ["completed", "completed", "failed", "cancelled"].map((result, index) => ({
        recordId: `h${index}`, id: `h${index}`, label: TITLES[(index + 6) % 12], tag: { label: `TASK-${120 + index}` }, branch: null,
        parentName: "Orchestrator 01", parentId: "o1", parentCreatedAt: FIXED_ISO, repo: `/Users/dev/projects/${REPOS[index % 3]}`,
        result: { status: result as "completed" }, costUsd: 4.8 + index * 0.18, startedAt: minutesAgo(200), endedAt: minutesAgo(30 + index * 30),
      }))
    : [];
  return { boss, kids, states, history, jiraEmpty, stopped };
}

async function open(page: Page, theme: string, width: number, scenario: Scenario): Promise<void> {
  const { boss, kids, states, history, jiraEmpty, stopped } = data(scenario);
  await page.setViewportSize({ width, height: width === 1440 ? 900 : width === 390 ? 844 : 800 });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript((stored: string) => {
    localStorage.setItem("ccdash.theme", stored);
    localStorage.setItem("ccdash.boardOrchestrators", '["o1"]');
  }, theme);
  await mockApi(page, "app");
  await page.route(
    (url) => url.pathname.startsWith("/api/instances") || ["/api/history", "/api/ticket-queue"].includes(url.pathname),
    async (route) => {
      const { pathname } = new URL(route.request().url());
      const json = (body: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
      if (route.request().method() !== "GET") return route.fallback();
      if (pathname === "/api/ticket-queue")
        return json(
          jiraEmpty
            ? { project: "TASK", generatedAt: FIXED_ISO, baseUrl: "https://jira.example", ready: [], blocked: [], sequenced: [] }
            : {
                project: "TASK", generatedAt: FIXED_ISO, baseUrl: "https://jira.example",
                ready: [{ key: "TASK-201", summary: "Validate request payloads" }],
                blocked: [{ key: "TASK-202", summary: "Review migration ordering", blockedBy: ["TASK-100"] }],
                sequenced: [{ key: "TASK-203", summary: "Update reference tests", waitingFor: "TASK-101", sharedFiles: ["src/api.ts"] }],
              },
        );
      if (pathname === "/api/history") return json(history);
      if (pathname === "/api/instances") return json([boss, ...kids]);
      if (pathname === "/api/instances/agent-states") return json(states);
      if (stopped && pathname === "/api/instances/o1/live-status") return json({ available: false, reason: "no-agent" });
      if (pathname.endsWith("/terminal-tail")) return json({ lines: ["Do you want to proceed?"] });
      const child = pathname.match(/^\/api\/instances\/(a\d+)\/session-data$/);
      if (child) {
        const index = Number(child[1].slice(1));
        const stages = index === 0 ? { names: ["Research", "Implement", "Validate"], current: 1 } : index === 1 ? { names: ["Prepare", "Execute", "Review"], current: 1 } : undefined;
        return json({
          snapshot: stages === undefined ? null : {
            stages,
            ...(index === 0 && { question: { text: "Should I preserve the existing response format or introduce the new contract?" } }),
          },
          stale: false,
          updatedAt: minutesAgo(1),
        });
      }
      return route.fallback();
    },
  );
  await stubTerminalSocket(page);
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  if (width <= 767) await page.getByText("Orchestrator 01", { exact: true }).first().click();
  await expect(page.getByRole("region", { name: "Board", exact: true })).toBeVisible();
  await page.waitForTimeout(1200);
}

const PAIRS = `(() => {
 const q = (s, r = document) => r.querySelector(s); const qa = (s, r = document) => [...r.querySelectorAll(s)];
 const board = q('section[aria-label=Board]'); const head = q('[role=group][aria-label=View]')?.closest('header');
 const attn = q('section[aria-label="Needs your attention"]', board); const search = q('input[type=search]', board);
 const toolbar = search?.parentElement; const cols = q('section[aria-label=Completed]', board)?.parentElement;
 const insp = q('aside[aria-label=Inspector]'); const queued = q('section[aria-label=Queued]', board);
 const btn = (root, text) => root && qa('button', root).find((b) => b.innerText.trim() === text);
 return [
  ['topbar', head], ['crumb', head && q(':scope > span', head)], ['topState', head && qa(':scope > span', head)[1]], ['topSeg', q('[role=group][aria-label=View]')], ['topSegBtn', qa('[role=group][aria-label=View] button')],
  ['topInspectorBtn', head && q('button[aria-expanded]', head)],
  ['scroll', board], ['content', board?.firstElementChild], ['headline', board?.firstElementChild?.firstElementChild], ['h1', q('h2', board)], ['subtitle', q('h2 + p', board)],
  ['headBtn', btn(board, 'History') ? [btn(board, 'History')] : []],
  ['notice', q('[role=status]', board)], ['noticeTitle', q('[role=status] strong', board)], ['noticeText', q('[role=status] p', board)], ['noticeBtn', board ? qa('[role=status] button', board) : []],
  ['attnH2', attn && q('h3', attn)], ['attnList', attn && q('ul', attn)], ['attnRow', attn ? qa('li', attn) : []], ['attnName', attn ? qa('li strong', attn) : []],
  ['attnStatus', attn ? qa('li strong + span', attn) : []], ['attnReason', attn ? qa('li pre', attn) : []], ['attnWait', attn ? qa('li span.font-mono', attn) : []], ['attnBtn', attn ? qa('li button', attn) : []],
  ['toolbar', toolbar], ['search', search], ['selStatus', board && q('select[aria-label=Status]', board)],
  ['layoutSeg', board && q('[role=group][aria-label=Layout]', board)], ['layoutBtn', board ? qa('[role=group][aria-label=Layout] button', board) : []],
  ['groupSeg', board && q('[role=group][aria-label="Group by"]', board)], ['groupBtn', board ? qa('[role=group][aria-label="Group by"] button', board) : []],
  ['boardGrid', cols], ['group', cols ? qa(':scope > section', cols) : []], ['groupH3', cols ? qa(':scope > section > h3', cols) : []],
  ['qrow', queued ? qa('a', queued) : []], ['qrowKey', queued ? qa('a strong', queued) : []], ['qrowTitle', queued ? qa('a > span:nth-of-type(1)', queued) : []], ['qrowState', queued ? qa('a > span:nth-of-type(2)', queued) : []], ['qrowDetail', queued ? qa('a > span:nth-of-type(3)', queued) : []], ['qNote', queued ? qa(':scope > p', queued) : []],
  ['row', board ? qa('button[data-board-card]', board) : []], ['rowName', board ? qa('button[data-board-card] strong', board) : []], ['rowSub', board ? qa('button[data-board-card] > span:nth-of-type(1)', board) : []],
  ['rowStatus', board ? qa('button[data-board-card] > span:nth-of-type(2) > span:nth-of-type(1)', board) : []], ['rowTime', board ? qa('button[data-board-card] > span:nth-of-type(2) > span:nth-of-type(2)', board) : []], ['rowCost', board ? qa('button[data-board-card] > span:nth-of-type(2) > span:nth-of-type(3)', board) : []],
  ['closedRow', board ? qa('div[data-board-card]', board) : []], ['closedStatus', board ? qa('div[data-board-card] > span:nth-of-type(2) > span:nth-of-type(1)', board) : []],
  ['emptyPanel', cols ? qa(':scope > section > p', cols) : []],
  ['inspector', insp], ['inspH2', insp && q(':scope > div', insp)], ['inspSection', insp ? qa(':scope > section', insp) : []], ['inspEyebrow', insp ? qa('h3', insp) : []],
  ['inspStatus', insp && q('section > div.text-\\\\[12px\\\\]', insp)], ['inspMetric', insp ? qa('div.items-baseline', insp) : []], ['inspMetricKey', insp ? qa('div.items-baseline > span:first-child', insp) : []], ['inspMetricVal', insp ? qa('div.items-baseline > span:last-child', insp) : []],
  ['inspMeter', insp ? qa('[data-meter]', insp) : []], ['inspMeterFill', insp ? qa('[data-meter] > div', insp) : []], ['inspBtn', insp ? qa('button', insp) : []],
  ['mTop', head ? null : q('header')], ['mTopBtn', head ? [] : qa('header button')], ['mTopTitle', head ? null : q('header span, header div.min-w-0')],
  ['mSegRow', head ? null : q('[role=group][aria-label=View]')?.parentElement],
 ];
})()`;

const STATES: [string, Scenario, (page: Page) => Promise<void>][] = [
  ["board", { children: true }, async () => {}],
  ["list", { children: true }, async (page) => page.getByRole("region", { name: "Board", exact: true }).getByRole("button", { name: "List" }).click()],
  ["stages", { children: true }, async (page) => page.getByRole("region", { name: "Board", exact: true }).getByRole("button", { name: "Stages" }).click()],
  ["empty", { children: false, jiraEmpty: true }, async () => {}],
  ["empty-list", { children: false, jiraEmpty: true }, async (page) => page.getByRole("region", { name: "Board", exact: true }).getByRole("button", { name: "List" }).click()],
  ["nomatch", { children: true }, async (page) => page.getByRole("searchbox", { name: "Search sessions" }).fill("zzz")],
  ["stopped", { children: true, stopped: true }, async () => {}],
  ["nojira", { children: true, noJira: true }, async () => {}],
];

for (const width of [1280, 1440, 390]) {
  for (const theme of ["light", "dark"]) {
    for (const [state, scenario, act] of STATES) {
      if (width === 1440 && !["list", "board"].includes(state)) continue;
      test(`${state}-${width}-${theme}`, async ({ page }) => {
        await open(page, theme, width, scenario);
        await act(page);
        await page.waitForTimeout(300);
        await page.addScriptTag({ path: `${DIR}/measure.js` });
        const metrics = await page.evaluate(`window.__mm(${PAIRS})`);
        console.log("@@M " + JSON.stringify({ key: `${state}-${width}-${theme}`, metrics }));
        await page.screenshot({ path: `${DIR}/app/${state}-${width}-${theme}.png` });
        if (theme === "light") {
          await page.setViewportSize({ width, height: 2000 });
          await page.waitForTimeout(300);
          await page.screenshot({ path: `${DIR}/app/${state}-${width}-${theme}-tall.png` });
        }
      });
    }
  }
}
