import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Instance, TicketQueue } from "../src/types";
import { FIXED_ISO, INSTANCES, THEMES, mockApi, stubTerminalSocket } from "./fixtures";

const boss = (jiraProjects: string[]): Instance => ({
  ...INSTANCES[0],
  id: "kestra",
  label: "kestra",
  tmuxSession: "kestra",
  orchestrator: {
    config: { idleThresholdMinutes: 10, historyRetentionDays: 7, ...(jiraProjects.length > 0 && { jiraProjects }) },
  },
});

const queue = (project: string, extra: Partial<TicketQueue> = {}): TicketQueue => ({
  project,
  generatedAt: FIXED_ISO,
  baseUrl: "https://jira.example",
  ready: [],
  blocked: [],
  sequenced: [],
  ...extra,
});

const MI: TicketQueue = queue("MI", {
  ready: [{ key: "MI-1", summary: "Validate request payloads" }],
  blocked: [{ key: "MI-2", summary: "Review migration ordering", blockedBy: ["MI-1"] }],
  sequenced: [{ key: "MI-3", summary: "Update reference tests", waitingFor: "MI-1", sharedFiles: ["web/src/App.tsx"] }],
});
const ACT: TicketQueue = queue("ACT", { ready: [{ key: "ACT-1", summary: "Tablet games" }] });

type Answer = TicketQueue | 502 | 503;

interface Opened {
  asked: string[];
  answers: Record<string, Answer>;
  unmocked: string[];
}

async function openBoard(
  page: Page,
  projects: string[],
  answers: Record<string, Answer>,
  { width = 1440, fixedTime = false }: { width?: number; fixedTime?: boolean } = {},
): Promise<Opened> {
  await page.setViewportSize({ width, height: width > 767 ? 900 : 844 });
  if (fixedTime) await page.clock.setFixedTime(FIXED_ISO);
  else await page.clock.install({ time: new Date(FIXED_ISO) });
  await page.addInitScript(() => localStorage.setItem("ccdash.boardOrchestrators", '["kestra"]'));
  const unmocked: string[] = await mockApi(page, "app");
  const asked: string[] = [];
  await page.route(
    (url) => ["/api/instances", "/api/history", "/api/ticket-queue"].some((path) => url.pathname.startsWith(path)),
    async (route) => {
      const url = new URL(route.request().url());
      const json = (body: unknown, status = 200): Promise<void> =>
        route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
      if (url.pathname === "/api/ticket-queue") {
        const project: string = url.searchParams.get("project") ?? "";
        asked.push(project);
        const answer: Answer = answers[project];
        if (answer === 503) return json({ error: "jira not configured" }, 503);
        if (answer === 502) return json({ error: "jira request failed" }, 502);
        return json(answer);
      }
      if (url.pathname === "/api/history") return json([]);
      if (url.pathname === "/api/instances") return json([boss(projects)]);
      if (url.pathname === "/api/instances/agent-states") return json({});
      return route.fallback();
    },
  );
  await stubTerminalSocket(page);
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  if (width <= 767) await page.getByText("kestra", { exact: true }).first().click();
  return { asked, answers, unmocked };
}

const board = (page: Page): Locator => page.getByRole("region", { name: "Board", exact: true });
const queued = (page: Page): Locator => board(page).getByRole("region", { name: "Queued", exact: true });

test("rows from every project in both layouts, read-only, and the Queue view", async ({ page }) => {
  // Settings accept a lower-case key; the route does not.
  const { asked, unmocked } = await openBoard(page, ["mi", "ACT"], { MI, ACT });
  const rows = queued(page).locator("[data-queue-row]");
  await expect(rows).toHaveCount(4);
  expect(asked).toEqual(["MI", "ACT"]);
  await expect(rows.nth(0)).toContainText("Validate request payloads");
  await expect(rows.nth(0)).toContainText("Ready");
  await expect(rows.nth(1)).toHaveAttribute("title", "Blocked by MI-1");
  await expect(rows.nth(2)).toHaveAttribute("title", "Waiting for MI-1 · shared files: web/src/App.tsx");
  await expect(queued(page).getByRole("link")).toHaveCount(4);
  await expect(queued(page).getByRole("link").first()).toHaveAttribute("href", "https://jira.example/browse/MI-1");
  // The card opens its own detail, not Jira.
  await rows.nth(1).click();
  await expect(rows.nth(1)).toHaveAttribute("aria-expanded", "true");
  await expect(rows.nth(1)).toContainText("Blocked by MI-1");
  await expect(queued(page)).toContainText("Queued4");

  await board(page).getByRole("button", { name: "Queue", exact: true }).click();
  await expect(board(page).getByRole("region", { name: "Ready" }).locator("[data-queue-row]")).toHaveCount(2);
  await expect(board(page).getByRole("region", { name: "Blocked" })).toContainText("MI-2");
  await board(page).getByRole("button", { name: "Back to board" }).click();

  await board(page).getByRole("group", { name: "Layout" }).getByRole("button", { name: "Board" }).click();
  await expect(rows).toHaveCount(4);
  await board(page).getByRole("searchbox").fill("tablet");
  await expect(rows).toHaveCount(1);
  expect(unmocked).toEqual([]);
});

test("an empty queue says No tasks", async ({ page }) => {
  await openBoard(page, ["MI"], { MI: queue("MI") });
  await expect(queued(page)).toContainText("No tasks");
});

test("not configured is said plainly and the board still works", async ({ page }) => {
  await openBoard(page, ["MI"], { MI: 503 });
  await expect(queued(page)).toContainText("Jira is not configured on this server.");
  await expect(queued(page)).not.toContainText("Loading");
  await expect(queued(page)).not.toContainText("No tasks");
  await expect(board(page).getByRole("region", { name: "Working" })).toBeVisible();
});

test("refreshes each minute, keeping stale rows next to a failure until it recovers", async ({ page }) => {
  const { asked, answers } = await openBoard(page, ["MI", "ACT"], { MI, ACT: 502 });
  const failure = queued(page).getByText("Could not load the queue for ACT.");
  await expect(failure).toBeVisible();
  await expect(queued(page).locator("[data-queue-row]")).toHaveCount(3);
  await page.clock.runFor(30_000);
  expect(asked).toHaveLength(2);

  answers.ACT = ACT;
  answers.MI = 502;
  await page.clock.runFor(31_000);
  await expect(queued(page).getByText("Could not load the queue for MI.")).toBeVisible();
  await expect(failure).toHaveCount(0);
  await expect(queued(page).locator("[data-queue-row]")).toHaveCount(4);

  // Coming back to the tab asks again at once.
  const before: number = asked.length;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect.poll(() => asked.length).toBe(before + 2);
});

test("no Jira projects means no column and no request", async ({ page }) => {
  const { asked, unmocked } = await openBoard(page, [], {});
  await expect(board(page).getByRole("region", { name: "Working" })).toBeVisible();
  await expect(queued(page)).toHaveCount(0);
  expect(asked).toEqual([]);
  expect(unmocked).toEqual([]);
});

for (const theme of THEMES) {
  for (const width of [1440, 390]) {
    test(`queue ${width} ${theme}`, async ({ page }) => {
      await page.addInitScript((stored: string) => localStorage.setItem("ccdash.theme", stored), theme);
      await openBoard(page, ["MI"], { MI }, { width, fixedTime: true });
      await expect(queued(page).locator("[data-queue-row]")).toHaveCount(3);
      await queued(page).scrollIntoViewIfNeeded();
      await expect(page).toHaveScreenshot(`queue-${width}-${theme}.png`);
    });
  }
}
