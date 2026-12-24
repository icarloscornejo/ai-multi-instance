// A Gemini that is not installed shows as not available, with what to do.
import { expect, test } from "@playwright/test";
import { FIXED_ISO, mockApi, stubTerminalSocket, THEMES } from "./fixtures";

for (const theme of THEMES) {
  test(`new instance says Gemini is not available (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: theme });
    await page.clock.setFixedTime(new Date(FIXED_ISO));
    await mockApi(page, "empty");
    await page.route("**/api/config", (route) =>
      route.fulfill({
        json: { locations: ["/work/repo"], enabledProviders: ["claude", "gemini"], configured: true, availability: { gemini: "missing" } },
      }),
    );
    await stubTerminalSocket(page);
    await page.goto("/");
    await page.getByRole("button", { name: /new instance/i }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Agent").selectOption("gemini");
    await expect(dialog.getByText("Gemini is not installed.", { exact: false })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Launch" })).toBeDisabled();
    await expect(dialog).toHaveScreenshot(`new-instance-gemini-missing-${theme}.png`);
  });
}
