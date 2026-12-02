// New instance and its sub dialogs behave and read like the V4 (docs/mi-2.0/design/mi-v4.html).
import { expect, test, type Locator, type Page } from "@playwright/test";
import { FIXED_ISO, mockApi, stubTerminalSocket } from "./fixtures";

test.use({ viewport: { width: 1280, height: 800 } });

async function openNewInstance(page: Page): Promise<Locator> {
  await page.clock.setFixedTime(FIXED_ISO);
  await mockApi(page, "app");
  await stubTerminalSocket(page);
  await page.goto("/");
  await expect(page.getByText("feature/checkout").first()).toBeVisible();
  await page.getByTitle("New instance").first().click();
  const dialog: Locator = page.getByRole("dialog", { name: "New instance" });
  await expect(dialog.getByRole("button", { name: /Change/ })).toBeEnabled();
  return dialog;
}

test("starts prefilled, with Advanced folded and the preview always visible", async ({ page }) => {
  const dialog = await openNewInstance(page);
  const name = dialog.getByPlaceholder("Session name");
  await expect(name).toHaveValue("shop");
  await expect(dialog.getByRole("button", { name: "Launch" })).toBeEnabled();
  await expect(dialog.getByLabel("Agent")).toHaveJSProperty("tagName", "SELECT");
  await expect(dialog.getByLabel("Executable")).toBeHidden();
  await expect(dialog.getByTestId("launch-preview")).toHaveText("claude --model 'opusplan' --effort high");

  await name.fill("");
  await expect(name).toHaveValue("");
  await expect(dialog.getByRole("button", { name: "Launch" })).toBeDisabled();

  await dialog.getByText("Advanced launch options").click();
  await expect(dialog.getByLabel("Executable")).toHaveValue("");
  await expect(dialog.getByLabel("Model (optional)")).toHaveValue("opusplan");
  await expect(dialog.getByLabel("Effort")).toHaveValue("high");

  await dialog.getByLabel("Agent").selectOption("codex");
  await expect(dialog.getByLabel("Model (optional)")).toHaveValue("");
  await dialog.getByLabel("Agent").selectOption("claude");
  await expect(dialog.getByTestId("launch-preview")).toHaveText("claude --model 'opusplan' --effort high");

  await dialog.getByLabel("Open shell only").check();
  await expect(dialog.getByTestId("launch-preview")).toHaveText("$SHELL");
  await expect(dialog.getByText("Advanced launch options")).toBeHidden();
  await expect(dialog.getByLabel("Agent")).toBeDisabled();
});

test("a custom agent opens Advanced, where its command is required", async ({ page }) => {
  const dialog = await openNewInstance(page);
  await dialog.getByPlaceholder("Session name").fill("fresh");
  await dialog.getByLabel("Agent").selectOption("custom");
  await expect(dialog.getByLabel("Command")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Launch" })).toBeDisabled();
});

test("Choose source does not darken the dialog underneath a second time", async ({ page }) => {
  const dialog = await openNewInstance(page);
  await dialog.getByRole("button", { name: /Change/ }).click();
  const overlay = page.getByRole("dialog", { name: "Choose source" }).locator("..");
  await expect(overlay).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
});
