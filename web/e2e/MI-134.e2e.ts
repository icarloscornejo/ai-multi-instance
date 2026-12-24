import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { FIXED_ISO, INSTANCES, mockApi, stubTerminalSocket } from "./fixtures";

const NAMES = ["Your turn", "Attention", "Working", "Delivered", "Idle", "Offline"];
const STATES = [
  { state: "waiting" },
  { state: "idle", childState: "limited" },
  { state: "working" },
  { state: "idle", childState: "delivered" },
  { state: "idle" },
  { state: "idle", childState: "ended" },
];
const SESSIONS = STATES.map((_state, index) => ({ ...INSTANCES[0], id: `chip-${index}`, label: `session-${index}`, tmuxSession: `e2e-chip-${index}` }));
const REPLY = Object.fromEntries(STATES.map((state, index) => [`chip-${index}`, { ...state, updatedAt: FIXED_ISO }]));

async function open(page: Page, theme: string, online: { value: boolean } = { value: true }): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript((value) => localStorage.setItem("ccdash.theme", value), theme);
  await mockApi(page, "app");
  await page.route("**/api/instances", (route) => route.fulfill({ json: SESSIONS }));
  await page.route("**/api/instances/agent-states", (route) => (online.value ? route.fulfill({ json: REPLY }) : route.abort()));
  await stubTerminalSocket(page);
  await page.goto("/");
}

for (const theme of ["light", "dark", "moon-haze"]) {
  test(`chips show a name and an icon in ${theme}`, async ({ page }) => {
    await page.clock.setFixedTime(FIXED_ISO);
    await open(page, theme);
    for (const name of NAMES) await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
    await expect(page).toHaveScreenshot(`chips-${theme}.png`, { clip: { x: 0, y: 0, width: 360, height: 900 } });
    const contrast = await new AxeBuilder({ page }).exclude(".xterm").withRules(["color-contrast"]).analyze();
    expect(contrast.violations.flatMap((violation) => violation.nodes.map((node) => node.html))).toEqual([]);
  });
}

test("chips stop looking current while MI is not connected, and recover", async ({ page }) => {
  const online = { value: true };
  await open(page, "dark", online);
  await expect(page.getByText("Working", { exact: true }).first()).toBeVisible();
  online.value = false;
  await expect(page.getByText("Working?", { exact: true }).first()).toBeVisible({ timeout: 15_000 });
  online.value = true;
  await expect(page.getByText("Working?", { exact: true })).toHaveCount(0);
});
