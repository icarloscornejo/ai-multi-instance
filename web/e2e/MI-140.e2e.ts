// The menu's groups (drivers under their orchestrator) and the text view of another computer's one.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { AgentStatesResponse, Instance, ReportedConductor } from "../src/types";
import { FIXED_ISO, INSTANCES, mockApi, stubTerminalSocket } from "./fixtures";

const THEMES = ["light", "dark", "snow-country"] as const;
const WIDTHS = [390, 1512] as const;

const instance = (id: string, extra: Partial<Instance> = {}): Instance => ({ ...INSTANCES[0], id, label: id, tmuxSession: id, ...extra });
const LIST: Instance[] = [
  instance("Atlas", { orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 7 } } }),
  instance("ABCD-1234 search", { parentId: "conductor:north" }),
  instance("ABCD-9 cart", { parentId: "conductor:north" }),
  instance("own-notes", { parentId: "Atlas" }),
  instance("lone-kid", { parentId: "conductor:never" }),
  instance("shell-one"),
  instance("shell-two"),
];

const conductor = (name: string, extra: Partial<ReportedConductor> = {}): ReportedConductor => ({
  name,
  orchestrator: { name: "Atlas", computer: "Desk", sameComputer: true },
  children: [],
  reportAgeMs: 0,
  ...extra,
});
const AWAY = { name: "Borealis", computer: "Studio Laptop", sameComputer: false };
const STATES = {
  "ABCD-1234 search": { state: "idle", updatedAt: FIXED_ISO, reported: { state: "orchestrator_silent" } },
  "ABCD-9 cart": { state: "working", updatedAt: FIXED_ISO },
  "own-notes": { state: "idle", updatedAt: FIXED_ISO },
  Atlas: { state: "working", updatedAt: FIXED_ISO },
  conductors: [
    conductor("north"),
    conductor("south"),
    conductor("east", { reportAgeMs: 600_000 }),
    conductor("west", { orchestrator: AWAY }),
    conductor("far", { orchestrator: AWAY }),
  ],
} as unknown as AgentStatesResponse;

interface Opened {
  orders: string[][];
  unmocked: string[];
}

async function openApp(page: Page, width: number, theme: string): Promise<Opened> {
  // Tall on a phone, so the whole Orchestrators section is in the picture and not cut by its scroll area.
  await page.setViewportSize({ width, height: width > 767 ? 900 : 1600 });
  await page.clock.setFixedTime(FIXED_ISO);
  await page.addInitScript((chosen) => localStorage.setItem("ccdash.theme", chosen), theme);
  const unmocked: string[] = await mockApi(page, "app");
  const orders: string[][] = [];
  let list: Instance[] = LIST;
  await page.route(
    (url) => url.pathname.startsWith("/api/instances"),
    async (route) => {
      const request = route.request();
      const { pathname } = new URL(request.url());
      const json = (body: unknown): Promise<void> => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
      if (pathname === "/api/instances/order") {
        const { order } = request.postDataJSON() as { order: string[] };
        orders.push(order);
        list = order.map((id) => list.find((one) => one.id === id) as Instance);
        return json(list);
      }
      if (request.method() !== "GET") return route.fallback();
      if (pathname === "/api/instances") return json(list);
      if (pathname === "/api/instances/agent-states") return json(STATES);
      return route.fallback();
    },
  );
  await stubTerminalSocket(page);
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  return { orders, unmocked };
}

// Every ticket key is on one line, and it and its row's state stay inside the row.
async function keysWhole(scope: Locator): Promise<void> {
  await expect(scope.locator("[data-ticket-key]").first()).toBeVisible();
  const broken: string[] = await scope.locator("[data-ticket-key]").evaluateAll((keys) =>
    keys.flatMap((key) => {
      const range = document.createRange();
      range.selectNodeContents(key);
      const row = (key.closest("button") as HTMLElement).getBoundingClientRect();
      // The wrapper of the StatusLabel.
      const state = key.closest("button")?.querySelector("span:has(> span > svg)");
      const inside = (box: DOMRect): boolean => box.left >= row.left - 0.5 && box.right <= row.right + 0.5;
      // A state that gave way to the key still shows its icon.
      const shown = (box: DOMRect): boolean => box.width >= 12 && inside(box);
      const ok: boolean = range.getClientRects().length === 1 && inside(key.getBoundingClientRect()) && !!state && shown(state.getBoundingClientRect());
      return ok ? [] : [key.textContent ?? ""];
    }),
  );
  expect(broken).toEqual([]);
}

for (const width of WIDTHS) {
  for (const theme of THEMES) {
    test(`menu and text view of another computer at ${width} in ${theme}`, async ({ page }) => {
      const { unmocked } = await openApp(page, width, theme);
      const phone: boolean = width < 768;
      const menu: Locator = phone
        ? page.locator("section").filter({ has: page.getByRole("heading", { name: "Orchestrators" }) })
        : page.getByRole("complementary", { name: "Instances" });
      await expect(menu.getByText("Not reporting")).toBeVisible();
      await keysWhole(menu);
      await expect(menu).toHaveScreenshot(`menu-${width}-${theme}.png`);
      const axe = await new AxeBuilder({ page }).withRules(["color-contrast"]).analyze();
      expect(axe.violations).toEqual([]);

      await page.getByRole("button", { name: /^Borealis \(Studio Laptop\)/ }).click();
      const main = page.getByRole("main");
      await expect(main.getByRole("heading", { name: "Borealis runs on Studio Laptop" })).toBeVisible();
      await expect(main).toHaveScreenshot(`remote-${width}-${theme}.png`);
      for (const role of ["link", "tab", "textbox"] as const) await expect(main.getByRole(role)).toHaveCount(0);
      await expect(main.getByRole("button")).toHaveCount(phone ? 1 : 0);
      await expect(page.getByRole("tablist")).toHaveCount(0);
      if (phone) {
        await main.getByRole("button", { name: "Back" }).click();
        await expect(page.getByRole("heading", { name: "Orchestrators" })).toBeVisible();
      }
      expect(unmocked).toEqual([]);
    });
  }
}

test("the narrowest menu keeps keys, reorder, rename and what was closed", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("ccdash.railWidth", "180"));
  const { orders } = await openApp(page, 1512, "light");
  const menu = page.getByRole("complementary", { name: "Instances" });
  await keysWhole(menu);

  await menu.getByRole("button", { name: "shell-two" }).press("Alt+ArrowUp");
  await expect.poll(() => orders.length).toBe(1);
  expect([...orders[0]].sort()).toEqual(LIST.map((one) => one.id).sort());

  await menu.getByRole("button", { name: /ABCD-9/ }).press("F2");
  await expect(menu.getByRole("textbox", { name: "Instance name" })).toHaveValue("ABCD-9 cart");
  await page.keyboard.press("Escape");

  const north = menu.getByRole("button", { name: /north/ });
  await north.click();
  await page.reload();
  await expect(north).toHaveAttribute("aria-expanded", "false");
  await expect(menu.getByRole("button", { name: /ABCD-9/ })).toHaveCount(0);
});
