// Renders the V4 states of group E and dumps their measurements. Read-only on the handoff.
import { chromium } from "/Users/icarloscornejo/claude-multi-instance/node_modules/playwright/index.mjs";
import { readFileSync } from "node:fs";

const DIR = "/Users/icarloscornejo/Desktop/mi-comparacion/detalle/E-scratch";
const V4 = "file:///Users/icarloscornejo/Downloads/mi-2.0-handoff/design/mi-v4.html";
const dumpSource = readFileSync(`${DIR}/dump.js`, "utf-8");
const updates = ["checking", "offline", "current", "available", "applying", "restart", "blocked", "diverged"];
const jobs = [];
for (const s of updates) jobs.push([`update-${s}`, `go('terminal','m1');update('${s}');clearTimeout(updateTimer)`, "#modal"]);
jobs.push(["connection-lost", "retryScreen('connection');clearTimeout(retryTimer)", "#secondary"]);
jobs.push(["server-error", "retryScreen('server');clearTimeout(retryTimer)", "#secondary"]);
jobs.push(["session-actions", "go('terminal','m1');actions('m1')", "#modal"]);
jobs.push(["session-actions-child", "let c=children(parents[0])[0];go('terminal',c.id);actions(c.id)", "#modal"]);
jobs.push(["close-orchestrator", "go('board',parents[0]);control(parents[0],'close')", "#modal"]);
jobs.push(["shortcuts", "go('home');shortcuts()", "#modal"]);
jobs.push(["switcher", "go('home');switcher()", "#modal"]);
jobs.push(["empty-home", "sessions=[];parents=[];go('home')", "#body"]);
jobs.push(["empty-attention", "sessions=sessions.map(a=>({...a,state:'Working',external:a.external?{...a.external,question:null}:a.external}));go('attention')", "#body"]);

const browser = await chromium.launch();
const all = {};
for (const [vw, vh] of [[1280, 800], [390, 844]]) {
  for (const theme of ["light", "dark"]) {
    for (const [name, script, root] of jobs) {
      const page = await browser.newPage({ viewport: { width: vw, height: vh }, locale: "en-US" });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.addInitScript((t) => localStorage.setItem("ami-theme", t), theme);
      await page.goto(V4);
      await page.waitForTimeout(300);
      // setAppearance(prefs.appearance) runs on load and wins over 'ami-theme', so set it after.
      await page.evaluate(`paused=true;setAppearance('${theme}');${script}`);
      await page.waitForTimeout(300);
      await page.evaluate(dumpSource);
      const key = `${name}-${vw}-${theme}`;
      all[key] = await page.evaluate((r) => window.__dump(r), root);
      if (errors.length) all[key].errors = errors;
      await page.screenshot({ path: `${DIR}/v4/${key}.png` });
      await page.close();
    }
  }
}
// JSON goes to stdout; the caller redirects it into the scratchpad.
await browser.close();
console.log(JSON.stringify(all));
