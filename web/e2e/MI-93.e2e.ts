import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import type { AgentStatesResponse, Instance } from "../src/types";
import { FIXED_ISO, INSTANCES, THEMES, mockApi, stubTerminalSocket, type SocketStub, type Theme } from "./fixtures";

const BASE: Instance = INSTANCES[0];
const instance = (id: string, extra: Partial<Instance> = {}): Instance => ({ ...BASE, id, label: id, tmuxSession: id, ...extra });

const LIST: Instance[] = [
  instance("kestra", { orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7, maxChildren: 40 } } }),
  instance("child-asked", { parentId: "kestra" }),
  instance("asked"),
  instance("maybe"),
];

const waiting = (wait: "pending" | "possible"): AgentStatesResponse[string] => ({
  state: "waiting",
  updatedAt: FIXED_ISO,
  needSince: FIXED_ISO,
  wait,
});

const STATES: AgentStatesResponse = { asked: waiting("pending"), "child-asked": waiting("pending"), maybe: waiting("possible") };

const capabilities = Object.fromEntries(
  ["read", "send", "interrupt", "approvals", "questions", "attachments", "slashCommands", "plans", "subagents"].map((name) => [name, { support: "supported" }]),
);

const snapshot = (instanceId: string): string =>
  JSON.stringify({
    schemaVersion: 1,
    type: "snapshot",
    identity: { conversationKey: `k-${instanceId}`, instanceId, provider: "claude", sessionId: "s", generation: "g", epoch: "p1" },
    capabilities,
    status: "waiting",
    events: [
      { conversationKey: `k-${instanceId}`, eventId: "e1", timestamp: FIXED_ISO, source: "transcript", kind: "message", role: "assistant", text: "Running the migration.", phase: "final" },
    ],
    before: null,
    after: { conversationKey: `k-${instanceId}`, epoch: "p1", seq: 1 },
  });

async function openApp(page: Page, { width = 1440, theme = "light" }: { width?: number; theme?: Theme } = {}): Promise<SocketStub> {
  await page.setViewportSize({ width, height: width > 767 ? 900 : 844 });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript((value: string) => localStorage.setItem("ccdash.theme", value), theme);
  await mockApi(page, "app");
  await page.route(
    (url) => url.pathname.startsWith("/api/instances"),
    async (route) => {
      const { pathname } = new URL(route.request().url());
      if (route.request().method() !== "GET") return route.fallback();
      if (pathname === "/api/instances") return route.fulfill({ json: LIST });
      if (pathname === "/api/instances/agent-states") return route.fulfill({ json: STATES });
      if (pathname.endsWith("/terminal-tail")) return route.fulfill({ json: { lines: ["Do you want to proceed?"] } });
      return route.fallback();
    },
  );
  const terminals: SocketStub = await stubTerminalSocket(page);
  // Registered after the terminal stub, so it wins for its own paths.
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/conversation/"),
    (socket) => socket.send(snapshot(new URL(socket.url()).pathname.split("/").pop() ?? "")),
  );
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  return terminals;
}

const openNeeds = (page: Page): Promise<void> => page.getByRole("button", { name: /^Needs you/ }).first().click();
const row = (page: Page, name: string) => page.getByRole("main").getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) });

for (const [name, width] of [["desktop", 1440], ["phone", 390]] as const) {
  for (const theme of THEMES) {
    test(`Needs you tells a pending request from a possible wait ${name} ${theme}`, async ({ page }) => {
      await openApp(page, { width, theme });
      // The phone's home lists the needs itself.
      if (width > 767) await openNeeds(page);
      await expect(row(page, "asked")).toContainText("Waiting");
      await expect(row(page, "maybe")).toContainText("Possible wait");
      await expect(row(page, "maybe")).toContainText("Do you want to proceed?");
      // The phone's home has no main landmark.
      const axe = new AxeBuilder({ page });
      expect((await (width > 767 ? axe.include("main") : axe).analyze()).violations).toEqual([]);
      await expect(page).toHaveScreenshot(`needs-${name}-${theme}.png`);
    });
  }
}

for (const where of ["full view", "panel"] as const) {
  test(`a pending notice offers only Open Terminal, which focuses the same terminal (${where})`, async ({ page }) => {
    const id: string = where === "panel" ? "child-asked" : "asked";
    const terminals: SocketStub = await openApp(page);
    await openNeeds(page);
    await row(page, id).getByRole("button").click();
    const scope = where === "panel" ? page.getByRole("dialog") : page.locator("body");
    await expect.poll(() => terminals.readyIds.has(id)).toBe(true);
    await scope.getByRole("tab", { name: "Conversation", exact: true }).click();

    await expect(scope.getByText("Waiting for your answer")).toBeVisible();
    await expect(scope.getByRole("button", { name: /approve|deny/i })).toHaveCount(0);
    if (where === "full view") await expect(page).toHaveScreenshot("conversation-pending.png");
    await scope.getByRole("button", { name: "Open Terminal" }).click();

    await expect(page.locator(".xterm:visible .xterm-helper-textarea")).toBeFocused();
    expect(terminals.opens.get(id)).toBe(1);
  });
}
