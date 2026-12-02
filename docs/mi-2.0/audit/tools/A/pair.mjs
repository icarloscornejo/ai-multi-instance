// Side by side crop: node pair.mjs <out-name> <v4.png> <app.png> [x,y,w,h] [appX,appY,appW,appH]
// Crops both screenshots (same box unless a second one is given) and puts them next to each other.
import { chromium } from "/Users/icarloscornejo/claude-multi-instance/node_modules/playwright/index.mjs";
import { readFileSync, mkdirSync } from "node:fs";

const DIR = "/Users/icarloscornejo/Desktop/mi-comparacion/detalle/A-scratch";
const [name, v4, app, box, appBox] = process.argv.slice(2);
mkdirSync(`${DIR}/lado`, { recursive: true });
const uri = (file) => `data:image/png;base64,${readFileSync(`${DIR}/${file}`).toString("base64")}`;
const [x, y, w, h] = (box ?? "0,0,0,0").split(",").map(Number);
const [ax, ay, aw, ah] = (appBox ?? box ?? "0,0,0,0").split(",").map(Number);
const cell = (label, src, cx, cy, cw, ch) =>
  `<figure><figcaption>${label}</figcaption><div style="width:${cw || "auto"}px;height:${ch || "auto"}px;overflow:hidden;position:relative">` +
  `<img src="${src}" style="${cw ? `position:absolute;left:-${cx}px;top:-${cy}px` : ""}"></div></figure>`;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
await page.setContent(`<style>body{margin:0;display:inline-flex;gap:16px;padding:10px;background:#888;font:600 15px system-ui}
figure{margin:0}figcaption{background:#000;color:#fff;padding:5px 8px}img{display:block}</style>
${cell("V4 aprobado", uri(v4), x, y, w, h)}${cell("App real (main)", uri(app), ax, ay, aw, ah)}`);
await page.waitForTimeout(200);
const size = await page.evaluate(() => ({ width: Math.ceil(document.body.scrollWidth), height: Math.ceil(document.body.scrollHeight) }));
await page.setViewportSize(size);
await page.screenshot({ path: `${DIR}/lado/${name}.png` });
await browser.close();
console.log(`${DIR}/lado/${name}.png`);
