import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { FIXED_ISO, THEMES, mockApi, stubTerminalSocket, type Theme } from "./fixtures";

const capabilities = Object.fromEntries(
  ["read", "send", "interrupt", "approvals", "questions", "attachments", "slashCommands", "plans", "subagents"].map((name) => [name, { support: "supported" }]),
);

const event = (eventId: string, fields: object): object => ({ conversationKey: "k", eventId, timestamp: FIXED_ISO, source: "transcript", ...fields });
const plan = (eventId: string, itemId: string, steps: [string, string][]): object =>
  event(eventId, { kind: "plan", itemId, items: steps.map(([state, text], index) => ({ id: `s${index}`, state, text })) });

const THREAD: object[] = [
  event("u1", { kind: "message", role: "user", text: "Audit the routes.", phase: "final" }),
  plan("p1", "old", [["completed", "List the routes"]]),
  event("u2", { kind: "message", role: "user", text: "Now check them in parallel.", phase: "final" }),
  plan("p2", "now", [["completed", "Start two explorers"], ["in_progress", "Read both reports"], ["pending", "Write the summary"]]),
  event("a1", { kind: "subagent", agentId: "a1", label: "Explore the server routes", status: "running" }),
  event("a2", { kind: "subagent", agentId: "a2", label: "Explore the tests", status: "running" }),
  event("t1", { kind: "message", role: "user", text: "Find every route without auth.", phase: "final", agentId: "a1" }),
  event("c1", { kind: "tool_call", callId: "c", tool: "read", name: "Read", summary: "server/src/routes.ts", agentId: "a1" }),
  event("c2", { kind: "tool_call", callId: "c", tool: "search", name: "Grep", summary: "requireAuth", agentId: "a2" }),
  event("r2", { kind: "tool_result", callId: "c", status: "success", output: "auth.test.ts:12", agentId: "a2" }),
  event("r1", { kind: "tool_result", callId: "c", status: "success", output: "const router = express.Router();", agentId: "a1" }),
  event("m1", { kind: "message", role: "assistant", text: "One route has no auth: `/health`.", phase: "final", agentId: "a1" }),
  event("a3", { kind: "subagent", agentId: "a1", status: "completed" }),
];

// What the page did that could change something: mutations, socket messages, outside requests.
async function openThread(page: Page, width: number, theme: Theme): Promise<string[]> {
  await page.setViewportSize({ width, height: 900 });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript((stored: string) => localStorage.setItem("ccdash.theme", stored), theme);
  await mockApi(page, "app");
  await stubTerminalSocket(page);
  const effects: string[] = [];
  let connected = false;
  // Registered after the terminal stub, so it wins for its own paths.
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/conversation/"),
    (socket) => {
      connected = true;
      socket.onMessage((message) => effects.push(`socket ${String(message)}`));
      socket.send(
        JSON.stringify({
          schemaVersion: 1,
          type: "snapshot",
          identity: { conversationKey: "k", instanceId: "e2e-1", provider: "claude", sessionId: "s", generation: "g", epoch: "p1" },
          capabilities,
          status: "running",
          events: THREAD,
          before: null,
          after: { conversationKey: "k", epoch: "p1", seq: THREAD.length },
        }),
      );
    },
  );
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole("tablist", { name: "Session views" }).getByRole("tab", { name: "Conversation" }).click();
  await expect.poll(() => connected).toBe(true);
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.hostname !== "127.0.0.1" || (url.pathname.startsWith("/api/") && request.method() !== "GET")) {
      effects.push(`${request.method()} ${request.url()}`);
    }
  });
  return effects;
}

for (const [name, width] of [["wide", 1440], ["narrow", 1024]] as const) {
  for (const theme of THEMES) {
    test(`plans and subagents ${name} ${theme}`, async ({ page }) => {
      const effects: string[] = await openThread(page, width, theme);
      const log: Locator = page.getByRole("log", { name: "Messages" });
      const routes: Locator = log.locator('details[data-agent="a1"]');
      await expect(routes).not.toHaveAttribute("open", "");
      await expect(log.getByText("Find every route without auth.")).toBeHidden();
      await routes.locator("summary").first().click();
      await expect(routes.getByText("Find every route without auth.")).toBeVisible();
      await expect(log.locator("details[data-plan][open]")).toContainText("Read both reports");
      await expect(log.getByText("Earlier plan")).toBeVisible();
      await expect(log.getByRole("button", { name: /stop/i })).toHaveCount(0);
      await page.mouse.move(0, 0);
      const axe = await new AxeBuilder({ page }).include('[role="tabpanel"]').analyze();
      expect(axe.violations).toEqual([]);
      await expect(page).toHaveScreenshot(`agents-${name}-${theme}.png`);
      expect(effects).toEqual([]);
    });
  }
}
