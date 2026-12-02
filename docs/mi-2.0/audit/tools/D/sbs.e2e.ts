// Side-by-side crops for the D report: V4 left, app right, same crop box on both.
import { test } from "/Users/icarloscornejo/claude-multi-instance/node_modules/@playwright/test/index.mjs";
import { mkdirSync, readFileSync } from "node:fs";

const OUT = "/Users/icarloscornejo/Desktop/mi-comparacion/detalle/D-scratch/out";
const CROPS = "/Users/icarloscornejo/Desktop/mi-comparacion/detalle/D-scratch/lado-a-lado";
mkdirSync(CROPS, { recursive: true });

// [output, v4 file, app file, crop x, y, w, h] (crop optional).
const JOBS: [string, string, string, number?, number?, number?, number?][] = [
  ["D-login-error-1280-light", "v4-login-error-1280-light", "app-login-error-1280-light", 400, 300, 480, 220],
  ["D-login-390-dark", "v4-login-error-390-dark", "app-login-error-390-dark"],
  ["D-setup-1280-light", "v4-setup-1280-light", "app-setup-ailocal-1280-light"],
  ["D-settings-locations-1280-light", "v4-settings-tall-1280-light", "app-settings-tall-ailocal-1280-light", 0, 0, 1280, 420],
  ["D-settings-agents-checkbox-1280-dark", "v4-settings-tall-1280-dark", "app-settings-tall-ailocal-1280-dark", 420, 380, 860, 820],
  ["D-settings-access-1280-light", "v4-settings-tall-1280-light", "app-settings-tall-ailocal-1280-light", 420, 1000, 860, 400],
  ["D-settings-access-app-1280-light", "v4-settings-tall-1280-light", "app-settings-tall-ailocal-1280-light", 640, 200, 640, 720],
  ["D-settings-390-dark", "v4-settings-tall-390-dark", "app-settings-tall-390-dark", 0, 0, 390, 1700],
  ["D-setup-error-1280-light", "v4-setup-error-1280-light", "app-setup-error-1280-light"],
  ["D-new-1280-light", "v4-new-adv-1280-light", "app-new-1280-light", 360, 30, 560, 860],
  ["D-new-1280-dark", "v4-new-adv-1280-dark", "app-new-1280-dark", 360, 30, 560, 860],
  ["D-new-390-light", "v4-new-390-light", "app-new-390-light"],
  ["D-new-error-1280-light", "v4-new-error-1280-light", "app-new-error-1280-light", 360, 30, 560, 860],
  ["D-new-loading-1280-light", "v4-new-loading-1280-light", "app-new-loading-1280-light", 360, 30, 560, 860],
  ["D-branch-search-1280-dark", "v4-new-1280-dark", "app-branch-1280-dark", 360, 30, 560, 740],
  ["D-branch-create-1280-dark", "v4-new-1280-dark", "app-branch-create-1280-dark", 360, 30, 560, 740],
  ["D-resume-1280-light", "v4-new-1280-light", "app-resume-1280-light", 360, 30, 560, 740],
];

const uri = (name: string): string => `data:image/png;base64,${readFileSync(`${OUT}/${name}.png`).toString("base64")}`;

for (const [name, v4, app, x, y, w, h] of JOBS) {
  test(name, async ({ page }) => {
    const crop = w !== undefined ? `object-fit:none;object-position:-${x}px -${y}px;width:${w}px;height:${h}px` : "";
    await page.setViewportSize({ width: 400, height: 300 });
    await page.setContent(`<style>body{margin:0;display:flex;gap:16px;padding:8px;background:#888;font:600 18px system-ui}
      figure{margin:0}figcaption{background:#000;color:#fff;padding:4px 8px}img{display:block;${crop}}</style>
      <figure><figcaption>V4 aprobado</figcaption><img src="${uri(v4)}"></figure>
      <figure><figcaption>App real (main)</figcaption><img src="${uri(app)}"></figure>`);
    await page.waitForTimeout(150);
    await page.screenshot({ path: `${CROPS}/${name}.png`, fullPage: true });
  });
}
