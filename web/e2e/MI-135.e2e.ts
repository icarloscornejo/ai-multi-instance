import { expect, test } from "@playwright/test";
import type { AgentStatesResponse } from "../src/types";
import { FIXED_ISO, INSTANCES, mockApi, stubTerminalSocket } from "./fixtures";

test("the rail names the reported orchestrator", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(FIXED_ISO);
  await mockApi(page, "app");
  await stubTerminalSocket(page);
  const idle = { state: "idle", updatedAt: FIXED_ISO } as const;
  const states: AgentStatesResponse = {
    [INSTANCES[0].id]: { ...idle, reported: { state: "orchestrator_turn", orchestrator: "Atlas" } },
    [INSTANCES[1].id]: { ...idle, reported: { state: "orchestrator_silent", orchestrator: "Atlas" } },
  };
  await page.route((url) => url.pathname === "/api/instances/agent-states", (route) => route.fulfill({ json: states }));
  await page.goto("/");

  await expect(page.getByText("Atlas's turn").first()).toBeVisible();
  await expect(page.getByText("Atlas not answering").first()).toBeVisible();
});
