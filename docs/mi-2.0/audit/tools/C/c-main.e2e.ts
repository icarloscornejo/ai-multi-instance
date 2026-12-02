// Group C audit: measures the real app shell (desktop main, mobile home, mobile terminal). No snapshots.
import { expect, test, type Page } from "/Users/icarloscornejo/claude-multi-instance/node_modules/@playwright/test/index.mjs";
import type { AgentStatesResponse, Instance } from "/Users/icarloscornejo/claude-multi-instance/web/src/types";
import { FIXED_ISO, INSTANCES, mockApi, stubTerminalSocket } from "/Users/icarloscornejo/claude-multi-instance/web/e2e/fixtures";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

const DIR = "/Users/icarloscornejo/Desktop/mi-comparacion/detalle/C-scratch";
const LIB = readFileSync(`${DIR}/measure-lib.js`, "utf8");
mkdirSync(`${DIR}/shots`, { recursive: true });
mkdirSync(`${DIR}/app-json`, { recursive: true });
const minutesAgo = (minutes: number): string => new Date(Date.parse(FIXED_ISO) - minutes * 60_000).toISOString();

const boss: Instance = {
  ...INSTANCES[0], id: "kestra", label: "Orchestrator 01", tmuxSession: "kestra",
  orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 30, maxChildren: 13, jiraProjects: ["TASK"] } },
};
const kids: Instance[] = Array.from({ length: 8 }, (_unused, index) => ({
  ...INSTANCES[0], id: `c${index}`, label: `Task ${index}`, tmuxSession: `c${index}`, parentId: "kestra",
  worktree: { sourcePath: "/Users/dev/projects/web", branch: `feature/task-${100 + index}`, created: true },
  ...(index !== 1 && { tag: { label: `TASK-${100 + index}`, link: `https://jira.example/browse/TASK-${100 + index}` } }),
}));
const states: AgentStatesResponse = {
  "e2e-1": { state: "waiting", updatedAt: FIXED_ISO, needSince: minutesAgo(3) },
  "e2e-2": { state: "working", updatedAt: FIXED_ISO },
  "e2e-3": { state: "working", updatedAt: FIXED_ISO },
  "e2e-4": { state: "idle", updatedAt: FIXED_ISO },
  kestra: { state: "working", updatedAt: FIXED_ISO },
};
kids.forEach((kid, index) => {
  const kind = index < 2 ? "waiting" : index === 2 ? "stalled" : index === 3 ? "idle" : "working";
  states[kid.id] = { state: kind === "stalled" ? "idle" : kind, updatedAt: minutesAgo(5 + index), ...((kind === "waiting" || kind === "stalled") && { needSince: minutesAgo(4 + index * 7) }) };
});

async function open(page: Page, width: number, height: number, theme: string, orch: boolean): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript((stored: string) => localStorage.setItem("ccdash.theme", stored), theme);
  await mockApi(page, "app");
  if (orch) {
    await page.route((url) => url.pathname.startsWith("/api/instances"), async (route) => {
      const { pathname } = new URL(route.request().url());
      const json = (body: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
      if (route.request().method() !== "GET") return route.fallback();
      if (pathname === "/api/instances") return json([...INSTANCES, boss, ...kids]);
      if (pathname === "/api/instances/agent-states") return json(states);
      if (pathname.endsWith("/terminal-tail")) return json({ lines: ["Do you want to proceed?"] });
      return route.fallback();
    });
  }
  await stubTerminalSocket(page);
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(1800);
  await page.evaluate(LIB);
}

const desktop = () => {
  const q = (s: string) => document.querySelector(s) as HTMLElement | null;
  const qa = (s: string) => [...document.querySelectorAll(s)] as HTMLElement[];
  const m = (window as any).__m;
  const rail = q('aside[aria-label="Instances"]')!;
  const r: any[] = [];
  const mark = rail.querySelector('span[aria-hidden="true"].grid') as HTMLElement;
  const needs = q('button[aria-label^="Needs you"]')!;
  r.push(m(rail, "rail"), m(mark?.parentElement, "brand"), m(mark, "brand-mark"), m(needs, "needs-you"), m(needs.querySelector("svg"), "needs-you-icon"), m(needs.lastElementChild, "needs-you-count"));
  [...rail.querySelectorAll("div")].filter((e) => e.className.includes("uppercase")).forEach((e, i) => r.push(m(e, "rail-label-" + i)));
  const orch = q('[data-row-id="kestra"]');
  r.push(m(orch, "orch-row"), m(orch?.querySelector("button[aria-expanded]"), "orch-collapse"), m(orch?.querySelector('span[title$="child sessions"]'), "orch-count"), m(orch?.querySelector('span[title$="waiting"]'), "orch-waiting"));
  const kidsRows = qa("[data-rail-child]");
  r.push(m(kidsRows[0], "child-row-0"), m(kidsRows[0]?.querySelector("span.inline-flex"), "child-status-0"), m(kidsRows[2], "child-row-2"));
  r.push(m(q('[data-row-id="e2e-2"]'), "instance-row"), m(q('[data-row-id="e2e-2"] button span.shrink-0'), "instance-row-status"));
  r.push(m(q('[data-row-id="e2e-1"]'), "active-row"), m(kidsRows[0], "waiting-row"));
  const add = q('button[title="New instance"]')!;
  r.push(m(add, "new-instance"), m(add.querySelector("svg"), "new-instance-icon"), m(q(".rail-scroll"), "rail-scroll"), m(add.nextElementSibling, "rail-foot"));
  [...(add.nextElementSibling as HTMLElement).querySelectorAll(":scope > button, :scope > div > button")].forEach((e: any) => r.push(m(e, "foot-" + e.innerText.trim().split(/\s+/)[0])));
  const header = q("header")!;
  r.push(m(header.parentElement, "center"), m(header, "topbar"), m(header.querySelector("span"), "crumb"), m(header.querySelectorAll("span")[1], "header-state"));
  header.querySelectorAll("button").forEach((e, i) => r.push({ ...m(e, "top-btn-" + i), aria: e.getAttribute("aria-label") }));
  r.push(m(q('[role="main"]'), "terminal-area"));
  const zoom = qa('button[aria-label="Decrease terminal font size"]').find((e) => e.offsetParent !== null);
  r.push(m(zoom?.parentElement, "zoom-box"), m(zoom, "zoom-btn-0"), m(zoom?.nextElementSibling, "zoom-btn-1"));
  const insp = q('aside[aria-label="Inspector"]');
  if (insp) {
    r.push(m(insp, "inspector"), m(insp.querySelector("h2 + div"), "insp-title"));
    insp.querySelectorAll("section").forEach((e, i) => { r.push(m(e, "insp-section-" + i)); r.push(m(e.querySelector("h3"), "insp-eyebrow-" + i)); });
    const metric = insp.querySelector("section .flex.items-baseline") as HTMLElement;
    r.push(m(metric, "insp-metric"), m(metric?.firstElementChild, "insp-metric-key"), m(metric?.lastElementChild, "insp-metric-val"));
    const meter = insp.querySelector("[data-meter]") as HTMLElement;
    r.push(m(meter, "insp-meter"), m(meter?.firstElementChild, "insp-meter-fill"), m(insp.querySelector('input[aria-label="Command"]'), "insp-command"));
    insp.querySelectorAll("section:last-of-type button").forEach((e: any) => r.push(m(e, "insp-action-" + e.innerText.trim())));
    r.push({ label: "inspector-text", text: (insp as HTMLElement).innerText.replace(/\n+/g, " | ") });
  }
  r.push({ label: "rail-text", text: rail.innerText.replace(/\n+/g, " | ") });
  return r;
};

const mobileHome = () => {
  const m = (window as any).__m, byText = (window as any).__byText;
  const r: any[] = [];
  const title = byText("span", "AI Multi-Instance");
  r.push(m(title?.parentElement, "topbar"), m(title, "crumb"));
  title?.parentElement?.querySelectorAll("button").forEach((e: any, i: number) => r.push({ ...m(e, "top-btn-" + i), aria: e.getAttribute("aria-label") || e.title }));
  const cards = [...document.querySelectorAll("button")].filter((b) => b.className.includes("min-h-[74px]")) as HTMLElement[];
  r.push(m(cards[0]?.parentElement, "content"));
  cards.forEach((c, i) => { if (i < 1 || i === cards.length - 1) { r.push(m(c, "card-" + i), m(c.querySelector("span.block"), "card-name-" + i), m(c.querySelector("span.font-mono"), "card-branch-" + i), m(c.querySelectorAll(".mt-\\[5px\\] > span")[1], "card-small-" + i), m(c.querySelector(":scope > span.shrink-0"), "card-status-" + i), m(c.querySelector(":scope > svg"), "card-arrow-" + i)); } });
  r.push({ label: "card-count", text: String(cards.length) });
  r.push(m(byText("button", "History"), "history-link"), m(document.querySelector('button[title="New instance"]'), "fab"));
  r.push({ label: "body-text", text: document.body.innerText.replace(/\n+/g, " | ").slice(0, 1500) });
  return r;
};

const mobileTerm = () => {
  const m = (window as any).__m;
  const r: any[] = [];
  const header = document.querySelector("header")!;
  r.push(m(header, "topbar"), m(header.querySelector("span"), "crumb"));
  header.querySelectorAll("button").forEach((e: any, i: number) => r.push({ ...m(e, "top-btn-" + i), aria: e.title }));
  r.push(m(document.querySelector('[role="main"]'), "terminal-area"));
  const zoom = ([...document.querySelectorAll('button[aria-label="Decrease terminal font size"]')] as HTMLElement[]).find((e) => e.offsetParent !== null);
  r.push(m(zoom?.parentElement, "zoom-row"), m(zoom, "zoom-btn-0"), m(zoom?.nextElementSibling, "zoom-btn-1"));
  const keybar = [...document.querySelectorAll("div.pb-safe")].pop() as HTMLElement;
  r.push(m(keybar, "keybar"));
  keybar?.querySelectorAll("button").forEach((e: any, i: number) => r.push({ ...m(e, "key-" + i), aria: e.title }));
  return r;
};

const dump = (name: string, data: unknown) => writeFileSync(`${DIR}/app-json/${name}.json`, JSON.stringify(data, null, 1));

for (const theme of ["light", "dark"]) {
  for (const [width, height] of [[1280, 800], [1440, 900]]) {
    for (const orch of [false, true]) {
      test(`desk ${width} ${theme} ${orch ? "orch" : "base"}`, async ({ page }) => {
        await open(page, width, height, theme, orch);
        await expect(page.getByRole("banner").getByText("api-gateway")).toBeVisible();
        dump(`desk-${width}-${theme}-${orch ? "orch" : "base"}`, await page.evaluate(desktop));
        await page.screenshot({ path: `${DIR}/shots/app-desk-${width}-${theme}-${orch ? "orch" : "base"}.png` });
        if (!orch && width === 1280) {
          await page.getByRole("banner").getByRole("button", { name: /inspector/i }).click();
          await page.waitForTimeout(300);
          await page.screenshot({ path: `${DIR}/shots/app-desk-${width}-${theme}-noinsp.png` });
        }
      });
    }
  }
  test(`mobile home ${theme}`, async ({ page }) => {
    await open(page, 390, 844, theme, true);
    dump(`mob-home-${theme}`, await page.evaluate(mobileHome));
    await page.screenshot({ path: `${DIR}/shots/app-mob-home-${theme}.png` });
    await page.setViewportSize({ width: 390, height: 1800 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${DIR}/shots/app-mob-home-${theme}-tall.png` });
  });
  test(`mobile home base ${theme}`, async ({ page }) => {
    await open(page, 390, 844, theme, false);
    dump(`mob-home-base-${theme}`, await page.evaluate(mobileHome));
    await page.screenshot({ path: `${DIR}/shots/app-mob-home-base-${theme}.png` });
  });
  test(`mobile terminal ${theme}`, async ({ page }) => {
    await open(page, 390, 844, theme, false);
    await page.getByText("web-app", { exact: true }).click();
    await expect(page.getByTitle("Back")).toBeVisible();
    await page.waitForTimeout(800);
    await page.evaluate(LIB);
    dump(`mob-term-${theme}`, await page.evaluate(mobileTerm));
    await page.screenshot({ path: `${DIR}/shots/app-mob-term-${theme}.png` });
  });
}
