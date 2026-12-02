import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  BLOCKED_REQUIRED_UPDATE_STATUS,
  FIXED_ISO,
  INSTANCES,
  mockApi,
  stubTerminalSocket,
  type SocketStub,
} from "./fixtures";

// Behavior of the modal shell on desktop. The look of every modal at every size and theme is in
// screens.e2e.ts; this file covers what a screenshot cannot: keyboard, focus and confirmation.
test.use({ viewport: { width: 1280, height: 800 } });

const FIXED_EPOCH_MS: number = Date.parse(FIXED_ISO);

async function bootApp(page: Page): Promise<{ stub: SocketStub; unmocked: string[] }> {
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript(() => localStorage.setItem("ccdash.theme", "light"));
  const unmocked: string[] = await mockApi(page, "app");
  const stub: SocketStub = await stubTerminalSocket(page);
  return { stub, unmocked };
}

async function loadApp(page: Page, stub: SocketStub): Promise<void> {
  await page.goto("/");
  await expect(page.getByText("feature/checkout").first()).toBeVisible();
  // The terminal focuses itself shortly after it is ready; opening a modal before that would
  // let it steal focus back.
  await expect.poll(() => stub.readyIds.has(INSTANCES[0].id)).toBe(true);
}

const newInstanceButton = (page: Page): Locator => page.getByTitle("New instance").first();

async function openNewInstance(page: Page): Promise<Locator> {
  await newInstanceButton(page).click();
  const dialog: Locator = page.getByRole("dialog", { name: "New instance" });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function focusIsInside(dialog: Locator): Promise<boolean> {
  return dialog.evaluate((element) => element.contains(document.activeElement));
}

test.describe("modal shell", () => {
  test("given New instance is open when Escape is pressed then focus returns to the button that opened it", async ({ page }) => {
    const { stub } = await bootApp(page);
    await loadApp(page, stub);
    await newInstanceButton(page).focus();
    const dialog = await openNewInstance(page);

    await expect(dialog.getByRole("button", { name: "Close dialog" })).toBeVisible();
    await page.keyboard.press("Escape");

    await expect(dialog).toBeHidden();
    await expect(newInstanceButton(page)).toBeFocused();
  });

  test("given Choose source is open over New instance when Escape is pressed twice then each closes in order and focus returns to its opener", async ({ page }) => {
    const { stub } = await bootApp(page);
    await loadApp(page, stub);
    const newInstance = await openNewInstance(page);
    const sourceButton = newInstance.getByRole("button", { name: /Change/ });
    await sourceButton.focus();
    await sourceButton.click();
    const chooseSource = page.getByRole("dialog", { name: "Choose source" });
    await expect(chooseSource.getByRole("button", { name: "Close dialog" })).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(chooseSource).toBeHidden();
    await expect(newInstance).toBeVisible();
    await expect(sourceButton).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(newInstance).toBeHidden();
  });

  test("given a modal is open when Tab is pressed forwards and backwards then focus never leaves the dialog", async ({ page }) => {
    const { stub } = await bootApp(page);
    await loadApp(page, stub);
    const dialog = await openNewInstance(page);

    for (let step = 0; step < 25; step += 1) {
      await page.keyboard.press("Tab");
      expect(await focusIsInside(dialog), `forward step ${step}`).toBe(true);
    }
    for (let step = 0; step < 25; step += 1) {
      await page.keyboard.press("Shift+Tab");
      expect(await focusIsInside(dialog), `backward step ${step}`).toBe(true);
    }
  });

  test("given New instance opens when it appears then the name field keeps the initial focus", async ({ page }) => {
    const { stub } = await bootApp(page);
    await loadApp(page, stub);
    const dialog = await openNewInstance(page);

    await expect(dialog.getByPlaceholder("Session name")).toBeFocused();
  });

  test("given a launch is in flight when Escape, a backdrop click or the close button is tried then the dialog stays", async ({ page }) => {
    const { stub } = await bootApp(page);
    let releaseLaunch: () => void = () => undefined;
    const launchHeld = new Promise<void>((resolve) => {
      releaseLaunch = resolve;
    });
    let launchRequests = 0;
    await page.route(
      (url) => url.pathname === "/api/instances",
      async (route) => {
        if (route.request().method() !== "POST") {
          return route.fallback();
        }
        launchRequests += 1;
        await launchHeld;
        return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "released" }) });
      },
    );
    await loadApp(page, stub);
    const dialog = await openNewInstance(page);
    await dialog.getByPlaceholder("Session name").fill("fresh");
    await dialog.getByLabel("Open shell only").check();
    await dialog.getByRole("button", { name: "Launch" }).click();
    await expect.poll(() => launchRequests).toBe(1);

    await page.keyboard.press("Escape");
    await page.mouse.click(5, 5);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Close dialog" })).toHaveCount(0);

    releaseLaunch();
    await expect(dialog.getByText("released")).toBeVisible();
  });
});

test.describe("confirmations", () => {
  async function openDelete(page: Page): Promise<Locator> {
    await page.getByText("docs-site", { exact: true }).first().click();
    await page.getByRole("complementary", { name: "Inspector" }).getByRole("button", { name: "Close instance" }).click();
    const dialog = page.getByRole("dialog", { name: "Delete instance" });
    await expect(dialog).toBeVisible();
    return dialog;
  }

  test("given Delete instance is open when Cancel is clicked then nothing is deleted, and Delete is a danger button that calls the API only when clicked", async ({ page }) => {
    const { stub } = await bootApp(page);
    const deletes: string[] = [];
    await page.route(
      (url) => /^\/api\/instances\/[^/]+$/.test(url.pathname),
      (route) => {
        if (route.request().method() !== "DELETE") {
          return route.fallback();
        }
        deletes.push(route.request().url());
        return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
      },
    );
    await loadApp(page, stub);

    let dialog = await openDelete(page);
    await expect(dialog.getByRole("button", { name: "Delete", exact: true })).toHaveClass(/text-diff-removed/);
    await expect(dialog.getByRole("button", { name: "Close dialog" })).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    expect(deletes).toEqual([]);

    dialog = await openDelete(page);
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect.poll(() => deletes.length).toBe(1);
  });

  test("given Restart session is open then it offers Cancel and Restart and a close button", async ({ page }) => {
    const { stub } = await bootApp(page);
    await loadApp(page, stub);
    await page.getByText("docs-site", { exact: true }).first().click();
    await page.getByRole("button", { name: "Restart", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Restart session" });

    await expect(dialog.getByRole("button", { name: "Close dialog" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Restart", exact: true })).toBeVisible();
  });

  test("given Clean up is open when branches are selected then the danger button deletes only after it is clicked", async ({ page }) => {
    const { stub } = await bootApp(page);
    const deleteBodies: string[] = [];
    await page.route(
      (url) => url.pathname === "/api/locations/stale-branches/delete",
      (route) => {
        deleteBodies.push(route.request().postData() ?? "");
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ deleted: ["feature/checkout"], failed: [] }),
        });
      },
    );
    await loadApp(page, stub);
    const newInstance = await openNewInstance(page);
    await newInstance.getByRole("button", { name: /Change/ }).click();
    await page.getByRole("button", { name: "Clean up" }).first().click();
    const dialog = page.getByRole("dialog", { name: /Clean up/ });
    const deleteButton = dialog.getByRole("button", { name: /^Delete \d+ branch/ });

    await expect(dialog.getByRole("button", { name: "Close dialog" })).toBeVisible();
    await expect(dialog.getByText("feature/checkout")).toBeVisible();
    await dialog.getByLabel("feature/checkout").check();
    await expect(deleteButton).toHaveClass(/text-diff-removed/);
    expect(deleteBodies).toEqual([]);
    await deleteButton.click();
    await expect.poll(() => deleteBodies.length).toBe(1);
  });

  test("given Reset to origin/main is open inside the update screen when the app re-renders and Escape is pressed then only the reset dialog closes", async ({ page }) => {
    const { stub } = await bootApp(page);
    await page.route(
      (url) => url.pathname === "/api/update/check",
      (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(BLOCKED_REQUIRED_UPDATE_STATUS) }),
    );
    await loadApp(page, stub);
    await page.getByRole("button", { name: "Open update screen" }).click();
    const update = page.getByRole("dialog", { name: "Update", exact: true });
    await expect(update).toBeVisible();
    await page.getByRole("button", { name: "Reset to origin/main" }).click();
    const reset = page.getByRole("dialog", { name: "Reset to origin/main" });
    await expect(reset).toBeVisible();

    // The required-update countdown re-renders the whole app every 250 ms once the clock moves.
    await page.clock.setFixedTime(FIXED_EPOCH_MS + 1000);
    await page.waitForTimeout(600);
    await page.keyboard.press("Escape");

    await expect(reset).toBeHidden();
    await expect(update).toBeVisible();
  });
});
