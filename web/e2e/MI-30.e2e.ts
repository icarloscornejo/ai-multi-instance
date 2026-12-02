import { expect, test } from "@playwright/test";
import type { Instance } from "../src/types";
import { INSTANCES, THEMES, mockApi, stubTerminalSocket } from "./fixtures";

const BASE: Instance = INSTANCES[0];
const instance = (id: string, extra: Partial<Instance> = {}): Instance => ({ ...BASE, id, label: id, tmuxSession: id, ...extra });
const LIST: Instance[] = [
  instance("kestra", { orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7, maxChildren: 40 } } }),
  instance("child-1", { parentId: "kestra" }),
];

for (const theme of THEMES) {
  for (const width of [1440, 390]) {
    test(`stopped orchestrator: Restart posts once, ${width} ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: width > 767 ? 900 : 844 });
      await page.addInitScript((stored: string) => {
        localStorage.setItem("ccdash.theme", stored);
        localStorage.setItem("ccdash.boardOrchestrators", '["kestra"]');
      }, theme);
      await mockApi(page, "app");
      const posts: string[] = [];
      let answer = (): void => undefined;
      const held = new Promise<void>((resolve) => (answer = resolve));
      await page.route(
        (url) => url.pathname.startsWith("/api/instances") || url.pathname === "/api/history",
        async (route) => {
          const { pathname } = new URL(route.request().url());
          const json = (body: unknown): Promise<void> => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
          if (route.request().method() === "POST" && pathname.endsWith("/restart")) {
            posts.push(pathname);
            await held;
            return json({ ok: true, sessionId: null, versionBefore: null, versionAfter: null, autoMode: "not-applicable", commandSource: "launch" });
          }
          if (route.request().method() !== "GET") return route.fallback();
          if (pathname === "/api/history") return json([]);
          if (pathname === "/api/instances") return json(LIST);
          if (pathname === "/api/instances/agent-states") return json({});
          if (pathname.endsWith("/session-data")) return json({ snapshot: null, stale: false, updatedAt: null });
          if (pathname === "/api/instances/kestra/live-status") return json({ available: false, reason: "no-agent" });
          return route.fallback();
        },
      );
      await stubTerminalSocket(page);
      await page.goto("/");
      await page.evaluate(() => document.fonts.ready);
      if (width <= 767) await page.getByText("kestra", { exact: true }).first().click();

      const notice = page.getByRole("region", { name: "Board", exact: true }).getByRole("status").filter({ hasText: "Orchestrator stopped" });
      await expect(notice.getByRole("button", { name: "Open terminal" })).toBeVisible();
      await expect(notice).toHaveScreenshot(`stopped-${width}-${theme}.png`);

      await notice.getByRole("button", { name: "Restart" }).dblclick();
      await expect(notice.getByRole("button", { name: "Restarting..." })).toBeDisabled();
      expect(posts).toEqual(["/api/instances/kestra/restart"]);

      answer();
      await expect(page.getByText("kestra restarted.")).toBeVisible();
    });
  }
}
