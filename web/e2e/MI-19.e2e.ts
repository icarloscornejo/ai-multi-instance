import { expect, test, type Locator, type Page } from "@playwright/test";
import type { AgentStatesResponse, Instance } from "../src/types";
import { FIXED_ISO, INSTANCES, THEMES, mockApi, stubTerminalSocket, type SocketStub } from "./fixtures";

const LONG_NAME = "a-very-long-child-session-name-that-cannot-possibly-fit-in-the-rail";
const BASE: Instance = INSTANCES[0];

const instance = (id: string, extra: Partial<Instance> = {}): Instance => ({ ...BASE, id, label: id, tmuxSession: id, ...extra });
const orchestrator = (id: string): Instance =>
  instance(id, { orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7 } } });
const childrenOf = (parentId: string, count: number): Instance[] =>
  Array.from({ length: count }, (_unused, index) => instance(`${parentId}-child-${index + 1}`, { parentId }));

const NORMAL: Instance[] = [instance("plain-one"), instance("plain-two")];

interface Opened {
  stub: SocketStub;
  orders: string[][];
  unmocked: string[];
}

// The spec owns the instance list: the shared mock only knows its own five ids.
async function openRail(page: Page, list: Instance[], states: Record<string, "waiting" | "working" | "idle"> = {}): Promise<Opened> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(FIXED_ISO);
  const unmocked: string[] = await mockApi(page, "app");
  const orders: string[][] = [];
  let instances: Instance[] = list.map((entry) => ({ ...entry }));
  const agentStates: AgentStatesResponse = Object.fromEntries(
    Object.entries(states).map(([id, state]) => [id, { state, updatedAt: FIXED_ISO }]),
  );
  await page.route(
    (url) => url.pathname.startsWith("/api/instances"),
    async (route) => {
      const request = route.request();
      const { pathname } = new URL(request.url());
      const key = `${request.method()} ${pathname}`;
      const json = (body: unknown): Promise<void> => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
      if (key === "GET /api/instances") return json(instances);
      if (key === "GET /api/instances/agent-states") return json(agentStates);
      if (key === "PUT /api/instances/order") {
        const { order } = request.postDataJSON() as { order: string[] };
        orders.push(order);
        instances = order.map((id) => instances.find((entry) => entry.id === id) as Instance);
        return json(instances);
      }
      const match = /^\/api\/instances\/([^/]+)$/.exec(pathname);
      if (match !== null && request.method() === "PATCH") {
        const body = request.postDataJSON() as Partial<Instance>;
        instances = instances.map((entry) => (entry.id === match[1] ? { ...entry, ...body } : entry));
        return json(instances.find((entry) => entry.id === match[1]));
      }
      return route.fallback();
    },
  );
  const stub: SocketStub = await stubTerminalSocket(page);
  await page.goto("/");
  await expect(page.getByRole("banner").getByText(list[0].label)).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return { stub, orders, unmocked };
}

const rail = (page: Page): Locator => page.locator("aside").first();
const childRows = (page: Page): Locator => rail(page).locator("[data-rail-child]");
const header = (page: Page): Locator => page.getByRole("banner");

async function centerOf(locator: Locator): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("element has no box");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test("0 orchestrators: no Orchestrators section", async ({ page }) => {
  const { unmocked } = await openRail(page, NORMAL);
  await expect(rail(page).getByText("Instances", { exact: true })).toBeVisible();
  await expect(rail(page).getByText("Orchestrators")).toHaveCount(0);
  expect(unmocked).toEqual([]);
});

test("0 children: the group is listed with zero counts", async ({ page }) => {
  await openRail(page, [...NORMAL, orchestrator("kestra")]);
  await expect(rail(page).getByTitle("0 child sessions")).toHaveText("0");
  await expect(rail(page).getByTitle("0 waiting")).toBeVisible();
  await expect(childRows(page)).toHaveCount(0);
});

test("5 children: order, size, selection, collapse and rename", async ({ page }) => {
  const children: Instance[] = childrenOf("kestra", 5);
  children[1] = { ...children[1], tag: { label: "MI-19" } };
  const list: Instance[] = [...NORMAL, orchestrator("kestra"), ...children];
  const { stub } = await openRail(page, list, { "kestra-child-4": "waiting", "kestra-child-1": "working" });

  await expect(childRows(page)).toHaveCount(5);
  await expect(childRows(page).first()).toContainText("kestra-child-4");
  await expect(childRows(page).nth(2)).toContainText("MI-19");
  expect((await childRows(page).first().boundingBox())?.height).toBe(32);

  // The count sits at the far end of the row: the whole row selects, not only the name.
  await rail(page).getByTitle("5 child sessions").click();
  await expect(header(page).getByText("kestra", { exact: true })).toBeVisible();
  await expect.poll(() => stub.readyIds.has("kestra")).toBe(true);

  await rail(page).getByText("kestra-child-3").click();
  await expect(header(page).getByText("kestra-child-3")).toBeVisible();
  await rail(page).getByRole("button", { name: "Collapse kestra" }).click();
  await expect(childRows(page)).toHaveCount(0);
  await expect(header(page).getByText("kestra-child-3")).toBeVisible();
  await page.reload();
  await expect(rail(page).getByRole("button", { name: "Expand kestra" })).toHaveAttribute("aria-expanded", "false");
  await expect(childRows(page)).toHaveCount(0);
  await rail(page).getByRole("button", { name: "Expand kestra" }).click();
  await expect(childRows(page)).toHaveCount(5);

  await rail(page).getByText("MI-19").dblclick();
  await expect(rail(page).locator("input")).toBeFocused();
  await page.keyboard.type("renamed-child");
  await page.keyboard.press("Enter");
  await expect(header(page).getByText("renamed-child")).toBeVisible();
  await page.reload();
  await expect(rail(page).getByTitle("MI-19 · renamed-child (double-click to rename)")).toHaveText("MI-19");
});

test("reorder moves normal instances only", async ({ page }) => {
  const list: Instance[] = [NORMAL[0], orchestrator("kestra"), NORMAL[1], ...childrenOf("kestra", 2)];
  const { orders } = await openRail(page, list);

  const childStart = await centerOf(childRows(page).nth(1));
  await page.mouse.move(childStart.x, childStart.y);
  await page.mouse.down();
  await page.mouse.move(childStart.x, childStart.y - 40, { steps: 12 });
  expect(await childRows(page).nth(1).evaluate((row) => (row as HTMLElement).style.transform)).toBe("");
  await page.mouse.up();

  const from = await centerOf(rail(page).getByText("plain-two"));
  const to = await centerOf(rail(page).getByText("plain-one"));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y - 4, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => orders).toEqual([["plain-two", "kestra", "plain-one", "kestra-child-1", "kestra-child-2"]]);
});

const twoOrchestrators = (count: number): Instance[] => {
  const first: Instance[] = childrenOf("kestra", count);
  first[0] = { ...first[0], label: LONG_NAME };
  return [...NORMAL, orchestrator("kestra"), orchestrator("landing"), ...first, ...childrenOf("landing", count)];
};

test("two orchestrators with 30 children each scroll and truncate", async ({ page }) => {
  await openRail(page, twoOrchestrators(30));
  await expect(childRows(page)).toHaveCount(60);
  for (const name of ["kestra-child-30", "landing-child-30", "plain-two"]) {
    const row = rail(page).getByText(name, { exact: true });
    await row.scrollIntoViewIfNeeded();
    await expect(row).toBeInViewport();
  }
  const long = rail(page).getByText(LONG_NAME);
  await expect(long).toHaveAttribute("title", `${LONG_NAME} (double-click to rename)`);
  expect(await long.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
});

for (const theme of THEMES) {
  test(`rail with two orchestrators, ${theme}`, async ({ page }) => {
    await page.addInitScript((stored: string) => localStorage.setItem("ccdash.theme", stored), theme);
    await openRail(page, twoOrchestrators(5), { "kestra-child-3": "waiting", "kestra-child-2": "working", "landing-child-1": "idle" });
    await expect(childRows(page).first()).toContainText("kestra-child-3");
    await expect(rail(page)).toHaveScreenshot(`rail-${theme}.png`);
  });
}
