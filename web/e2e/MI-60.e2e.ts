// The phone key bar is back to its look before MI-42: only helper keys, joined edge to edge.
import { expect, test, type Page } from "@playwright/test";
import { FIXED_ISO, mockApi, stubTerminalSocket } from "./fixtures";

const DEFAULT_KEYS: string[] = ["Esc", "Tab", "⇧Tab", "^C", "↑", "↓", "Enter"];

async function openTerminal(page: Page, theme: string): Promise<void> {
  await page.addInitScript((stored: string) => localStorage.setItem("ccdash.theme", stored), theme);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.setFixedTime(FIXED_ISO);
  await mockApi(page, "app");
  await stubTerminalSocket(page);
  await page.goto("/");
  await page.getByText("api-gateway", { exact: true }).first().click();
  await expect(page.getByTitle("Back")).toBeVisible();
}

for (const theme of ["light", "dark"]) {
  test(`the phone key bar holds only the joined helper keys, ${theme}`, async ({ page }, testInfo) => {
    await openTerminal(page, theme);
    const bar = page.getByTitle("Escape").locator("..");
    await expect(bar.getByRole("button")).toHaveText(DEFAULT_KEYS);

    const boxes = await bar.getByRole("button").evaluateAll((nodes) =>
      nodes.map((node) => {
        const box = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return { left: box.left, right: box.right, height: box.height, divider: style.borderRightWidth, weight: style.fontWeight };
      }),
    );
    boxes.forEach((box, index) => {
      expect(box.height).toBe(52);
      expect(box.weight).toBe("600");
      expect(box.divider).toBe(index === boxes.length - 1 ? "0px" : "1px");
      if (index > 0) expect(box.left).toBeCloseTo(boxes[index - 1].right, 0);
    });

    const zoomOut = page.getByRole("button", { name: "Decrease terminal font size" }).filter({ visible: true });
    await expect(zoomOut).toBeVisible();
    expect((await zoomOut.boundingBox())!.y).toBeLessThan((await bar.boundingBox())!.y);

    const header = page.locator("header");
    await expect(header.getByRole("button", { name: "Switch instance" })).toBeVisible();
    await header.getByRole("button", { name: "Session actions" }).click();
    await expect(page.getByRole("dialog", { name: "Session actions" })).toBeVisible();
    await page.getByRole("dialog", { name: "Session actions" }).getByRole("button", { name: "Close dialog" }).click();
    await header.getByRole("button", { name: "Switch instance" }).click();
    await expect(page.getByRole("dialog", { name: "Switch instance" })).toBeVisible();
    await page.keyboard.press("Escape");

    await page.screenshot({ path: testInfo.outputPath(`terminal-390-${theme}.png`) });
  });
}
