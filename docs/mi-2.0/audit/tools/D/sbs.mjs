// Side-by-side: V4 left, app right, same scale. Args: out a b [labelA labelB]
import { chromium } from "/Users/icarloscornejo/claude-multi-instance/node_modules/playwright/index.mjs";
import { writeFileSync } from "node:fs";
const [out, a, b, cropW, cropH] = process.argv.slice(2);
const crop = cropW ? `object-fit:none;object-position:0 0;width:${cropW}px;height:${cropH}px` : "";
const html = `<style>body{margin:0;display:flex;gap:16px;padding:8px;background:#888;font:600 18px system-ui}figure{margin:0}figcaption{background:#000;color:#fff;padding:4px 8px}img{display:block;${crop}}</style>
<figure><figcaption>V4 aprobado</figcaption><img src="file://${a}"></figure><figure><figcaption>App real (main)</figcaption><img src="file://${b}"></figure>`;
const tmp = "/Users/icarloscornejo/Desktop/mi-comparacion/detalle/D-scratch/sbs.html";
writeFileSync(tmp, html);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
await page.goto("file://" + tmp);
await page.waitForTimeout(200);
await page.screenshot({ path: out, fullPage: true });
await browser.close();
