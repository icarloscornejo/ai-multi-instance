// Side-by-side crops (V4 left, app right) of the worst group C differences.
import { test } from "/Users/icarloscornejo/claude-multi-instance/node_modules/@playwright/test/index.mjs";
import { readFileSync, mkdirSync } from "node:fs";

const SHOTS = "/Users/icarloscornejo/Desktop/mi-comparacion/detalle/C-scratch/shots";
const OUT = "/Users/icarloscornejo/Desktop/mi-comparacion/detalle/C-scratch/recortes";
mkdirSync(OUT, { recursive: true });
const dataUrl = (file: string): string => `data:image/png;base64,${readFileSync(`${SHOTS}/${file}`).toString("base64")}`;

// name: [v4 file, app file, x, y, w, h] in CSS px of the source screenshots.
const CROPS: Record<string, [string, string, number, number, number, number]> = {
  "C-rail-light": ["v4-desk-1280-light.png", "app-desk-1280-light-orch.png", 0, 0, 248, 800],
  "C-rail-dark": ["v4-desk-1280-dark.png", "app-desk-1280-dark-orch.png", 0, 0, 248, 800],
  "C-topbar-tabs-light": ["v4-desk-1280-light.png", "app-desk-1280-light-orch.png", 248, 0, 746, 140],
  "C-zoom-light": ["v4-desk-1280-light.png", "app-desk-1280-light-orch.png", 860, 720, 134, 80],
  "C-inspector-light": ["v4-desk-1280-light.png", "app-desk-1280-light-orch.png", 994, 0, 286, 800],
  "C-inspector-dark": ["v4-desk-1280-dark.png", "app-desk-1280-dark-orch.png", 994, 0, 286, 800],
  "C-mobile-home-light": ["v4-mob-home-light.png", "app-mob-home-light.png", 0, 0, 390, 844],
  "C-mobile-home-dark": ["v4-mob-home-dark.png", "app-mob-home-dark.png", 0, 0, 390, 844],
  "C-mobile-term-top-light": ["v4-mob-term-light.png", "app-mob-term-light.png", 0, 0, 390, 120],
  "C-mobile-term-bottom-light": ["v4-mob-term-light.png", "app-mob-term-light.png", 0, 730, 390, 114],
  "C-mobile-term-bottom-dark": ["v4-mob-term-dark.png", "app-mob-term-dark.png", 0, 730, 390, 114],
};

test("crops", async ({ page }) => {
  for (const [name, [v4, app, x, y, w, h]] of Object.entries(CROPS)) {
    const cell = (label: string, file: string) =>
      `<figure><figcaption>${label}</figcaption><div style="width:${w}px;height:${h}px;background:url(${dataUrl(file)}) -${x}px -${y}px no-repeat"></div></figure>`;
    await page.setViewportSize({ width: 2 * w + 60, height: h + 60 });
    await page.setContent(
      `<style>body{margin:0;display:flex;gap:20px;padding:10px;background:#888;font:600 13px system-ui}figure{margin:0}figcaption{background:#000;color:#fff;padding:4px 8px}</style>${cell("V4 (aprobado)", v4)}${cell("App real", app)}`,
    );
    await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true });
  }
});
