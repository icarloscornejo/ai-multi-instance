import { expect, test, type Page } from "@playwright/test";
import { mockApi } from "./fixtures";

async function openLogin(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockApi(page, "login");
  await page.route("**/api/auth/login", (route) => route.fulfill({ status: 401, json: { error: "Incorrect password" } }));
  await page.goto("/");
}

test("the password field and Go share one row, centered", async ({ page }) => {
  await openLogin(page);
  const input = (await page.getByPlaceholder("Password").boundingBox())!;
  const go = (await page.getByRole("button", { name: "Go" }).boundingBox())!;
  const form = (await page.locator("form").boundingBox())!;
  expect(go.y).toBe(input.y);
  expect(go.x - (input.x + input.width)).toBeCloseTo(8, 0);
  expect(form.height).toBe(53);
  expect(form.y).toBe(373.5);
});

test("a wrong password shows the error under the row and focuses the field again", async ({ page }) => {
  await openLogin(page);
  const field = page.getByPlaceholder("Password");
  await expect(page.getByRole("button", { name: "Go" })).toBeDisabled();
  await field.fill("wrong");
  await page.getByRole("button", { name: "Go" }).click();
  const alert = page.getByRole("alert");
  await expect(alert).toHaveText("Incorrect password");
  await expect(field).toBeFocused();
  const row = (await field.boundingBox())!;
  expect((await alert.boundingBox())!.y - (row.y + row.height)).toBeCloseTo(9, 0);
  await expect(alert).toHaveCSS("line-height", "normal");
});
