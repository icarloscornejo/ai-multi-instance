import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { FIXED_ISO, THEMES, mockApi, stubTerminalSocket, type Theme } from "./fixtures";

// The notice for a CLI version the server's contract kit does not cover.
const capabilities = Object.fromEntries(
  ["read", "send", "interrupt", "approvals", "questions", "attachments", "slashCommands", "plans", "subagents"].map((name) => [name, { support: "supported" }]),
);

const event = (eventId: string, fields: object): object => ({ conversationKey: "k", eventId, timestamp: FIXED_ISO, source: "transcript", ...fields });

const THREAD: object[] = [
  event("e1", { kind: "message", role: "user", text: "Add a health check.", phase: "final" }),
  event("unverified-version", { kind: "unsupported", category: "unverified-version" }),
  event("e2", { kind: "message", role: "assistant", text: "Added the `/health` route.", phase: "final" }),
];

async function openThread(page: Page, width: number, theme: Theme): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript((stored: string) => localStorage.setItem("ccdash.theme", stored), theme);
  await mockApi(page, "app");
  await stubTerminalSocket(page);
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/conversation/"),
    (socket) => {
      socket.send(
        JSON.stringify({
          schemaVersion: 1,
          type: "snapshot",
          identity: { conversationKey: "k", instanceId: "e2e-1", provider: "claude", sessionId: "s", generation: "g", epoch: "p1" },
          capabilities,
          status: "idle",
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
}

for (const [name, width] of [["wide", 1440], ["narrow", 1024]] as const) {
  for (const theme of THEMES) {
    test(`limited ${name} ${theme}`, async ({ page }) => {
      await openThread(page, width, theme);
      await expect(page.getByRole("note")).toContainText("This CLI version is not verified");
      await expect(page.getByRole("log", { name: "Messages" })).toContainText("Added the");
      await page.mouse.move(0, 0);
      const axe = await new AxeBuilder({ page }).include('[role="tabpanel"]').analyze();
      expect(axe.violations).toEqual([]);
      await expect(page).toHaveScreenshot(`limited-${name}-${theme}.png`);
    });
  }
}
