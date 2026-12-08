import { expect, test, type Locator, type Page } from "@playwright/test";
import type { LiveStatus } from "../src/types";
import { FIXED_ISO, INSTANCES, mockApi, type RecordedRequest } from "./fixtures";

const FIXED_EPOCH_SECONDS: number = Date.parse(FIXED_ISO) / 1000;
const CLAUDE_ID = "e2e-1";
const CODEX_ID = "e2e-3";
const IDLE_ID = "e2e-4";
const HISTORY_LINES = 300;

// Same fields the shared fixture reports, split so each provider shows what it really reports:
// Claude reports cost, Codex reports tokens.
const BASE_STATUS = {
  available: true,
  live: true,
  branch: "feature/checkout",
  gitAdded: 42,
  gitRemoved: 7,
  contextPct: 38,
  contextUsed: 76000,
  contextSize: 200000,
  fiveHourPct: 24,
  fiveHourResetsAt: FIXED_EPOCH_SECONDS + 3 * 3600,
  updatedAt: FIXED_ISO,
} satisfies LiveStatus;

const LIVE_STATUS_BY_ID: Record<string, LiveStatus> = {
  [CLAUDE_ID]: { ...BASE_STATUS, provider: "claude", model: "claude-opus-4-5", effort: "high", sessionCostUsd: 1.32 },
  [CODEX_ID]: {
    ...BASE_STATUS,
    provider: "codex",
    model: "gpt-5-codex",
    inputTokens: 120000,
    outputTokens: 18000,
    sevenDayPct: 51,
    sevenDayResetsAt: FIXED_EPOCH_SECONDS + 3 * 86400,
  },
  [IDLE_ID]: { ...BASE_STATUS, provider: "claude", model: "claude-opus-4-5", sessionCostUsd: 0.4 },
};

interface Opened {
  requests: RecordedRequest[];
  restarts: string[];
}

// Registered after mockApi on purpose: Playwright runs the most recent matching route first.
async function openApp(page: Page, path = "/"): Promise<Opened> {
  const requests: RecordedRequest[] = [];
  const restarts: string[] = [];
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(FIXED_ISO);
  await mockApi(page, "app", { requests });
  await page.route(
    (url) => /^\/api\/instances\/[^/]+\/live-status$/.test(url.pathname),
    (route) => {
      const instanceId: string = new URL(route.request().url()).pathname.split("/")[3];
      const body: LiveStatus = LIVE_STATUS_BY_ID[instanceId] ?? { available: false, reason: "no-agent" };
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    },
  );
  await page.route(
    (url) => /^\/api\/instances\/[^/]+\/restart$/.test(url.pathname),
    (route) => {
      restarts.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
      const body = { ok: true, sessionId: null, versionBefore: null, versionAfter: null, autoMode: "not-applicable" };
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    },
  );
  // The e2e Vite config answers an unknown path with 404, so /dom is served with the page Vite
  // itself returns for / (the raw index.html on disk would lack Vite's react preamble).
  await page.route(
    (url) => url.pathname === "/dom",
    async (route) => {
      const response = await route.fetch({ url: new URL("/", route.request().url()).toString() });
      await route.fulfill({ response });
    },
  );
  // Own socket stub: the shared one sends two lines, too few to scroll up in.
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/"),
    (socket) => {
      let greeted = false;
      socket.onMessage((message) => {
        if (typeof message !== "string" || !message.includes('"ping"')) {
          return;
        }
        if (!greeted) {
          greeted = true;
          for (let line = 1; line <= HISTORY_LINES; line += 1) {
            socket.send(`history line ${line}\r\n`);
          }
        }
        socket.send(Buffer.alloc(0));
      });
    },
  );
  await page.goto(path);
  await expect(page.getByRole("banner").getByText(INSTANCES[0].label)).toBeVisible();
  return { requests, restarts };
}

const inspector = (page: Page): Locator => page.locator("aside").nth(1);
const railRow = (page: Page, label: string): Locator => page.locator("aside").first().getByText(label, { exact: true });

async function renderedFontSize(page: Page): Promise<number> {
  return page.evaluate(() => {
    const rows = document.querySelector(".xterm-rows");
    return rows === null ? 0 : Number.parseFloat(getComputedStyle(rows).fontSize);
  });
}

test("the inspector shows what Claude reports: sections, cost, no tokens", async ({ page }) => {
  await openApp(page);
  const panel: Locator = inspector(page);
  for (const title of ["Session", "Location", "Provider status", "Actions"]) {
    await expect(panel.getByRole("heading", { name: title, exact: true })).toBeVisible();
  }
  await expect(panel.getByText("Session cost")).toBeVisible();
  await expect(panel.getByText("$1.32")).toBeVisible();
  await expect(panel.getByText("5-hour limit")).toBeVisible();
  await expect(panel.getByText("Tokens", { exact: true })).toHaveCount(0);
  await expect(panel.getByText("7-day limit")).toHaveCount(0);
  await expect(panel.getByText("N/A")).toHaveCount(0);
});

test("the inspector shows what Codex reports: tokens and both limits, no cost", async ({ page }) => {
  await openApp(page);
  await railRow(page, "data-pipeline").click();
  const panel: Locator = inspector(page);
  await expect(panel.getByText("Tokens", { exact: true })).toBeVisible();
  await expect(panel.getByText("5-hour limit")).toBeVisible();
  await expect(panel.getByText("7-day limit")).toBeVisible();
  await expect(panel.getByText(/→/)).toHaveCount(2);
  await expect(panel.getByText("Session cost")).toHaveCount(0);
});

test("PR events, Restart and Delete keep their behavior", async ({ page }) => {
  const { requests, restarts } = await openApp(page);
  const panel: Locator = inspector(page);

  await panel.getByRole("checkbox").first().check();
  await expect.poll(() => requests.some((request) => request.method === "PATCH" && request.path === `/api/instances/${CLAUDE_ID}`)).toBe(true);

  // api-gateway is waiting, so Restart is blocked and says why.
  await expect(panel.getByRole("button", { name: "Restart", exact: true })).toBeDisabled();
  await expect(panel.getByText(/Wait until the session is idle/)).toBeVisible();

  await railRow(page, "docs-site").click();
  await panel.getByRole("button", { name: "Restart", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Restart", exact: true }).click();
  await expect.poll(() => restarts).toEqual([`POST /api/instances/${IDLE_ID}/restart`]);

  await panel.getByRole("button", { name: "Close instance" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect.poll(() => requests.some((request) => request.method === "DELETE" && request.path === `/api/instances/${IDLE_ID}`)).toBe(true);
});

test("the desktop terminal has only floating A- and A+, and the zoom persists", async ({ page }) => {
  await openApp(page, "/dom");
  await expect.poll(() => renderedFontSize(page)).toBe(INSTANCES[0].fontSize);

  // Scroll up so the contextual "Scroll to bottom" shows up too.
  await expect(page.locator(".xterm-rows:visible")).toContainText(`history line ${HISTORY_LINES}`);
  // The app forwards wheel ticks to the pane, so the local viewport is scrolled directly.
  const scrollToBottom: Locator = page.getByRole("button", { name: "Scroll to bottom" });
  // Retried, alternating the position: xterm can swallow a scroll event after syncing its own
  // scrollTop, and writing the same value again emits no new event.
  await expect
    .poll(
      async () => {
        await page.evaluate(() => {
          const viewports = [...document.querySelectorAll<HTMLElement>(".xterm-viewport")];
          const viewport = viewports.find((candidate) => candidate.getClientRects().length > 0);
          if (viewport !== undefined) viewport.scrollTop = viewport.scrollTop === 0 ? 100 : 0;
        });
        return scrollToBottom.isVisible();
      },
      { timeout: 20000, intervals: [250, 500, 1000] },
    )
    .toBe(true);
  expect(
    await page.evaluate(() => {
      const viewports = [...document.querySelectorAll(".xterm-viewport")];
      const viewport = viewports.find((candidate) => candidate.getClientRects().length > 0);
      return viewport !== undefined && viewport.scrollTop + viewport.clientHeight < viewport.scrollHeight - 1;
    }),
  ).toBe(true);

  const zoomOut: Locator = page.getByRole("button", { name: "Decrease terminal font size" });
  const zoomIn: Locator = page.getByRole("button", { name: "Increase terminal font size" });
  await expect(zoomOut).toBeVisible();
  await expect(zoomIn).toBeVisible();
  // The session actions live in the header on desktop, not in the floating bar.
  await expect(zoomOut.locator("..").getByRole("button", { name: "Session actions" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^(Esc|Tab|Ctrl|\^C|Enter)/ })).toHaveCount(0);

  // The contextual button clears the floating pair and both sit in the terminal's bottom right.
  const terminalBox = (await page.locator(".xterm:visible").boundingBox())!;
  const scrollBox = (await scrollToBottom.boundingBox())!;
  const inBox = (box: { x: number; y: number; width: number; height: number }): boolean =>
    box.x > terminalBox.x + terminalBox.width / 2 && box.y > terminalBox.y + terminalBox.height / 2;
  for (const control of [zoomOut, zoomIn]) {
    const box = (await control.boundingBox())!;
    expect(inBox(box)).toBe(true);
    // Small on purpose on desktop (6b38dcb).
    expect([box.width, box.height]).toEqual([22, 22]);
    expect(scrollBox.y + scrollBox.height).toBeLessThanOrEqual(box.y);
  }

  await zoomIn.click();
  await expect.poll(() => renderedFontSize(page)).toBe(14);
  expect(await page.evaluate(() => localStorage.getItem("ccdash.fontSize"))).toBe("14");
  await page.reload();
  await expect.poll(() => renderedFontSize(page)).toBe(14);

  await page.getByRole("button", { name: "Decrease terminal font size" }).click();
  await page.getByRole("button", { name: "Decrease terminal font size" }).click();
  await expect.poll(() => renderedFontSize(page)).toBe(12);
  await page.reload();
  await expect.poll(() => renderedFontSize(page)).toBe(12);
});
