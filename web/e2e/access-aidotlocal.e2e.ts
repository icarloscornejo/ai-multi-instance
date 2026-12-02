import { expect, test } from "@playwright/test";
import { mockApi, stubTerminalSocket } from "./fixtures";

// Access (same Wi-Fi, remote access, sign out other devices) is only offered on the ai.local
// host. Chromium resolves that name to loopback for these tests only; the e2e dev server already
// allows it through the app's allowedHosts.
test.use({ launchOptions: { args: ["--host-resolver-rules=MAP ai.local 127.0.0.1"] } });

const AI_LOCAL_HEADINGS = ["Same Wi-Fi network", "Remote access", "Sign out other devices"];

async function openFirstRunOnAiLocal(page: import("@playwright/test").Page, baseURL: string, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 844 });
  await mockApi(page, "setup");
  await stubTerminalSocket(page);
  // Registered after mockApi so these two win over its 404 fallback.
  await page.route("**/api/lan-address", (route) => route.fulfill({ json: { url: "http://192.0.2.10" } }));
  await page.route("**/api/tunnel", (route) =>
    route.fulfill({ json: { mode: "quick", state: "stopped", phase: null, url: null, error: null, warning: null } }),
  );
  const port: string = new URL(baseURL).port;
  await page.goto(`http://ai.local:${port}/`);
  await expect(page.getByRole("heading", { name: "Set up your workspace" })).toBeVisible();
}

test("access sections show on ai.local at desktop width", async ({ page, baseURL }) => {
  await openFirstRunOnAiLocal(page, baseURL ?? "", 1280);
  await expect(page.getByRole("heading", { name: "Access", exact: true })).toBeVisible();
  for (const heading of AI_LOCAL_HEADINGS) {
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
  }
});

test("access sections stay hidden on ai.local at phone width", async ({ page, baseURL }) => {
  await openFirstRunOnAiLocal(page, baseURL ?? "", 400);
  await expect(page.getByRole("heading", { name: "Access", exact: true })).toHaveCount(0);
  for (const heading of AI_LOCAL_HEADINGS) {
    await expect(page.getByRole("heading", { name: heading })).toHaveCount(0);
  }
});
