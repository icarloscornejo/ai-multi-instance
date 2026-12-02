import { expect, test, type Locator, type Page } from "@playwright/test";
import { FIXED_ISO, INSTANCES, isMobileWidth, mockApi, stubTerminalSocket, THEMES, type RecordedRequest, type Theme } from "./fixtures";
import type { Instance } from "../src/types";

const BOSS: Instance = {
  ...INSTANCES[0],
  id: "orch-1",
  label: "boss",
  tmuxSession: "e2e-boss",
  orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 30, maxChildren: 4 } },
};
const KID: Instance = { ...INSTANCES[1], id: "kid-1", label: "kid-a", tmuxSession: "e2e-kid", parentId: "orch-1" };

interface Boot {
  requests: RecordedRequest[];
  posts: Record<string, unknown>[];
  deletes: string[];
}

async function boot(page: Page, theme: Theme = "light"): Promise<Boot> {
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript((value) => localStorage.setItem("ccdash.theme", value), theme);
  const state: Boot = { requests: [], posts: [], deletes: [] };
  await mockApi(page, "app", { requests: state.requests });
  let instances: Instance[] = [BOSS, KID];
  await page.route(
    (url) => url.pathname === "/api/instances" || url.pathname === "/api/instances/orch-1",
    async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() === "GET") return route.fulfill({ json: instances });
      if (request.method() === "POST") {
        state.posts.push(request.postDataJSON() as Record<string, unknown>);
        return route.fulfill({ status: 409, json: { error: "stopped by the test" } });
      }
      if (request.method() === "DELETE") {
        state.deletes.push(url.search);
        instances = url.search === "?children=close" ? [] : [{ ...KID, parentId: undefined }];
        return route.fulfill({ status: 204 });
      }
      if (request.method() === "PATCH") {
        const body = request.postDataJSON() as Partial<Instance>;
        state.requests.push({ method: "PATCH", path: url.pathname, body });
        instances = instances.map((instance) => (instance.id === "orch-1" ? { ...instance, ...body } : instance));
        return route.fulfill({ json: instances[0] });
      }
      return route.fallback();
    },
  );
  await stubTerminalSocket(page);
  await page.goto("/");
  await expect(page.getByText("boss").first()).toBeVisible();
  return state;
}

async function openNewInstance(page: Page): Promise<Locator> {
  await page.getByTitle("New instance").first().click();
  const dialog: Locator = page.getByRole("dialog", { name: "New instance" });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function openDelete(page: Page): Promise<Locator> {
  await page.getByText("boss", { exact: true }).first().click();
  await page.getByRole("button", { name: /Delete instance/ }).click();
  const dialog: Locator = page.getByRole("dialog", { name: "Delete instance" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe("orchestrator", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("creates with the defaults and the optional values, with no way to launch children", async ({ page }) => {
    const { posts } = await boot(page);
    const dialog = await openNewInstance(page);
    await dialog.getByPlaceholder("instance-name").fill("lead");
    await dialog.getByLabel("Orchestrator", { exact: true }).check();
    await expect(dialog.getByLabel("Idle threshold (minutes)")).toHaveValue("10");
    await expect(dialog.getByLabel("History retention (days)")).toHaveValue("30");
    await expect(dialog.getByRole("button", { name: /child/i })).toHaveCount(0);

    await dialog.getByLabel("Max children").fill("0");
    await expect(dialog.getByRole("button", { name: "Launch" })).toBeDisabled();
    await dialog.getByLabel("Max children").fill("3");
    await dialog.getByLabel("Jira projects").fill("MI, ACT");
    await dialog.getByRole("button", { name: "Launch" }).click();

    await expect.poll(() => posts.length).toBe(1);
    expect(posts[0].orchestrator).toEqual({ config: { idleThresholdMinutes: 10, historyRetentionDays: 30, maxChildren: 3, jiraProjects: ["MI", "ACT"] } });
    expect(posts[0]).not.toHaveProperty("parentId");
  });

  test("shell only drops the option from the launch", async ({ page }) => {
    const { posts } = await boot(page);
    const dialog = await openNewInstance(page);
    await dialog.getByPlaceholder("instance-name").fill("lead");
    await dialog.getByLabel("Orchestrator", { exact: true }).check();
    await dialog.getByLabel("Max children").fill("0");
    await dialog.getByLabel("Open shell only").check();
    await dialog.getByRole("button", { name: "Launch" }).click();
    await expect.poll(() => posts.length).toBe(1);
    expect(posts[0]).not.toHaveProperty("orchestrator");
  });

  test("edits the settings, can clear an optional value and offers no flag toggle", async ({ page }) => {
    const { requests } = await boot(page);
    await page.getByText("boss", { exact: true }).first().click();
    await expect(page.getByLabel("Max children")).toHaveValue("4");
    await expect(page.getByLabel("Orchestrator", { exact: true })).toHaveCount(0);
    const save = page.getByRole("button", { name: "Save orchestrator" });
    await expect(save).toBeDisabled();
    await page.getByLabel("History retention (days)").fill("0");
    await expect(save).toBeDisabled();
    await page.getByLabel("History retention (days)").fill("7");
    await page.getByLabel("Max children").fill("");
    await save.click();

    await expect.poll(() => requests.length).toBe(1);
    expect(requests[0].body).toEqual({ orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7 } } });
    await expect(page.getByLabel("Max children")).toHaveValue("");
  });

  for (const [choice, query] of [["Close them", "?children=close"], ["Detach them", "?children=detach"]] as const) {
    test(`deletes with "${choice}" only once a choice is made`, async ({ page }) => {
      const { deletes } = await boot(page);
      const dialog = await openDelete(page);
      const confirm = dialog.getByRole("button", { name: "Delete", exact: true });
      await expect(confirm).toBeDisabled();
      await dialog.getByLabel(choice).check();
      await confirm.click();
      await expect(dialog).toBeHidden();
      expect(deletes).toEqual([query]);
      const kid: Locator = page.getByText("kid-a", { exact: true });
      if (query === "?children=close") await expect(kid).toHaveCount(0);
      else await expect(kid.first()).toBeVisible();
    });
  }
});

for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  for (const theme of THEMES) {
    test.describe(`${viewport.width} ${theme}`, () => {
      test.use({ viewport });

      test("New instance with the orchestrator fields", async ({ page }) => {
        await boot(page, theme);
        const dialog = await openNewInstance(page);
        await dialog.getByLabel("Orchestrator", { exact: true }).check();
        await dialog.getByLabel("History retention (days)").scrollIntoViewIfNeeded();
        await expect(page).toHaveScreenshot(`mi22-new-orchestrator-${viewport.width}-${theme}.png`);
      });

      test("Delete dialog with the two choices", async ({ page }) => {
        // The phone has its own route into the dialog; the desktop one covers its look here.
        test.skip(isMobileWidth(viewport.width), "desktop only");
        await boot(page, theme);
        await openDelete(page);
        await expect(page).toHaveScreenshot(`mi22-delete-orchestrator-${viewport.width}-${theme}.png`);
      });
    });
  }
}
