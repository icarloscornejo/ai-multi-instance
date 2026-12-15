import { expect, test, type Page } from "@playwright/test";
import type { AgentStatesResponse, Instance } from "../src/types";
import { FIXED_ISO, INSTANCES, mockApi, stubTerminalSocket, type SocketStub } from "./fixtures";

const minutesAgo = (minutes: number): string => new Date(Date.parse(FIXED_ISO) - minutes * 60_000).toISOString();
const BASE: Instance = INSTANCES[0];
const instance = (id: string, extra: Partial<Instance> = {}): Instance => ({ ...BASE, id, label: id, tmuxSession: id, ...extra });

const LIST: Instance[] = [
  instance("plain-one"),
  instance("kestra", { orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7 } } }),
  instance("stalled-child", { parentId: "kestra" }),
  instance("waiting-solo"),
];
const NEEDS: AgentStatesResponse = {
  "plain-one": { state: "working", updatedAt: FIXED_ISO },
  "waiting-solo": { state: "waiting", updatedAt: FIXED_ISO, needSince: minutesAgo(3) },
  "stalled-child": { state: "idle", childState: "stalled", updatedAt: FIXED_ISO, needSince: minutesAgo(12) },
};

async function openApp(page: Page, width = 1440, states: AgentStatesResponse = NEEDS): Promise<{ sent: string[]; stub: SocketStub }> {
  await page.setViewportSize({ width, height: width > 767 ? 900 : 844 });
  await page.clock.setFixedTime(FIXED_ISO);
  await mockApi(page, "app");
  await page.route(
    (url) => url.pathname.startsWith("/api/instances"),
    async (route) => {
      const { pathname } = new URL(route.request().url());
      const json = (body: unknown): Promise<void> => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
      if (route.request().method() !== "GET") return route.fallback();
      if (pathname === "/api/instances") return json(LIST);
      if (pathname === "/api/instances/agent-states") return json(states);
      const tail = /^\/api\/instances\/([^/]+)\/terminal-tail$/.exec(pathname);
      if (tail !== null) return json({ lines: [`last line of ${tail[1]}`, "Do you want to proceed?"] });
      return route.fallback();
    },
  );
  const stub: SocketStub = await stubTerminalSocket(page);
  // Registered after the stub on purpose: it records what the app types into a terminal.
  const sent: string[] = [];
  page.on("websocket", (socket) =>
    socket.on("framesent", ({ payload }) => {
      const text = String(payload);
      if (text.includes('"input"')) sent.push(text);
    }),
  );
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  return { sent, stub };
}

const entry = (page: Page, count: number) => page.getByRole("button", { name: `Needs you, ${count} sessions` });
const view = (page: Page) => page.getByRole("region", { name: "Needs you" });
const rows = (page: Page) => view(page).getByRole("listitem");
const header = (page: Page) => page.getByRole("banner");

test("rail counts the needs and the view lists them oldest first", async ({ page }) => {
  await openApp(page);
  await entry(page, 2).click();

  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).first()).toContainText("stalled-child");
  await expect(rows(page).first()).toContainText("stalled");
  await expect(rows(page).first()).toContainText("kestra");
  await expect(rows(page).first()).toContainText("12m stalled");
  await expect(rows(page).first()).toContainText("Idle threshold exceeded");
  await expect(rows(page).nth(1)).toContainText("3m waiting");
  await expect(rows(page).nth(1)).toContainText("last line of waiting-solo · Do you want to proceed?");

  await rows(page).nth(1).getByRole("button", { name: "Respond" }).click();
  await expect(view(page)).toHaveCount(0);
  await expect(header(page).getByText("waiting-solo")).toBeVisible();
});

test("mobile: the top bar's Back returns home and the row action opens the terminal", async ({ page }) => {
  await openApp(page, 390);
  await entry(page, 2).click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(view(page)).toHaveCount(0);
  await entry(page, 2).click();
  await rows(page).first().getByRole("button", { name: "Inspect" }).click();
  // A child opens in the side panel, over the list.
  await expect(page.getByRole("dialog", { name: "stalled-child" })).toBeVisible();
  await page.getByRole("button", { name: "Close panel" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await rows(page).nth(1).getByRole("button", { name: "Respond" }).click();
  await expect(view(page)).toHaveCount(0);
  await expect(page.getByText("waiting-solo").first()).toBeVisible();
});
