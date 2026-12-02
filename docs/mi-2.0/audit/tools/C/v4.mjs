import { chromium } from "/Users/icarloscornejo/claude-multi-instance/node_modules/playwright/index.mjs";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
const DIR = "/Users/icarloscornejo/Desktop/mi-comparacion/detalle/C-scratch";
mkdirSync(`${DIR}/shots`, { recursive: true });
const LIB = readFileSync(`${DIR}/measure-lib.js`, "utf8");
const V4 = "file:///Users/icarloscornejo/Downloads/mi-2.0-handoff/design/mi-v4.html";
const out = {};
const desktop = () => {
  const q = (s) => document.querySelector(s), qa = (s) => [...document.querySelectorAll(s)];
  const rail = q('aside.rail'), top = q('#top'), insp = q('#inspector');
  const r = [];
  r.push(__m(rail, 'rail'), __m(q('.brand'), 'brand'), __m(q('.brand .mark'), 'brand-mark'), __m(q('#inbox'), 'needs-you'),
    __m(q('#inbox .icon'), 'needs-you-icon'), __m(q('#inbox span:last-child'), 'needs-you-count'), __m(q('#rail > .nav'), 'workspace-row'));
  qa('.rail-label').forEach((e, i) => r.push(__m(e, 'rail-label-' + i)));
  r.push(__m(q('.navgroup'), 'orch-group'), __m(q('.navgroup .collapse'), 'orch-collapse'), __m(q('.navgroup .nav'), 'orch-row'),
    __m(q('.navgroup .nav .count'), 'orch-count'), __m(q('.navgroup .nav .icon'), 'orch-icon'));
  const kids = qa('.nav.child'); r.push(__m(kids[0], 'child-row-0'), __m(kids[0]?.querySelector('.status'), 'child-status-0'));
  const plain = qa('#rail > .nav').filter((e) => e.querySelector('.icon') && !e.classList.contains('child'));
  r.push(__m(plain[1], 'instance-row'), __m(plain[1]?.querySelector('.icon'), 'instance-row-icon'), __m(plain[1]?.querySelector('.status'), 'instance-row-status'));
  r.push(__m(q('.nav.active'), 'active-row'), __m(q('.nav.attn'), 'waiting-row'), __m(q('.nav.stall'), 'stalled-row'));
  r.push(__m(q('#rail > button:last-child'), 'new-instance'), __m(q('.rail-scroll'), 'rail-scroll'), __m(q('.rail-foot'), 'rail-foot'));
  qa('.rail-foot .nav').forEach((e) => r.push(__m(e, 'foot-' + e.innerText.trim().split(/\s+/)[1])));
  r.push(__m(q('#themeLabel'), 'foot-theme-value'));
  r.push(__m(q('main.center'), 'center'), __m(top, 'topbar'), __m(q('#top .crumb'), 'crumb'));
  qa('#top button').forEach((e, i) => r.push({ ...__m(e, 'top-btn-' + i), aria: e.getAttribute('aria-label'), display: getComputedStyle(e).display }));
  r.push(__m(q('.tabs'), 'tabs'));
  qa('.tabs button').forEach((e) => r.push(__m(e, 'tab-' + e.innerText.trim())));
  r.push(__m(q('.terminal-surface'), 'terminal-surface'), __m(q('.terminal-bottom'), 'zoom-box'));
  qa('.terminal-bottom .zoom-control').forEach((e, i) => r.push(__m(e, 'zoom-btn-' + i)));
  r.push(__m(insp, 'inspector'), __m(q('#inspector h2'), 'insp-title'));
  qa('#inspector section').forEach((e, i) => { r.push(__m(e, 'insp-section-' + i)); r.push(__m(e.querySelector('.eyebrow'), 'insp-eyebrow-' + i)); });
  r.push(__m(q('#inspector .metric'), 'insp-metric'), __m(q('#inspector .metric span'), 'insp-metric-key'), __m(q('#inspector .metric strong'), 'insp-metric-val'),
    __m(q('#inspector .meter'), 'insp-meter'), __m(q('#inspector .meter i'), 'insp-meter-fill'), __m(q('#inspector .status'), 'insp-status'), __m(q('#inspector .mono'), 'insp-location-mono'));
  qa('#inspector section:last-child button').forEach((e) => r.push(__m(e, 'insp-action-' + e.innerText.trim())));
  r.push({ label: 'inspector-text', text: insp.innerText.replace(/\n+/g, ' | ') });
  r.push({ label: 'rail-text', text: rail.innerText.replace(/\n+/g, ' | ') });
  return r;
};
const mobile = () => {
  const q = (s) => document.querySelector(s), qa = (s) => [...document.querySelectorAll(s)];
  const r = [];
  r.push(__m(q('#top'), 'topbar'), __m(q('#top .crumb'), 'crumb'));
  qa('#top button').forEach((e, i) => r.push({ ...__m(e, 'top-btn-' + i), aria: e.getAttribute('aria-label'), display: getComputedStyle(e).display }));
  r.push(__m(q('.content'), 'content'), __m(q('.content .eyebrow'), 'eyebrow'), __m(q('.content h1'), 'h1'), __m(q('.headline p'), 'headline-p'), __m(q('.headline button.primary'), 'new-instance'));
  qa('.sectionhead').forEach((e, i) => { r.push(__m(e, 'sectionhead-' + i)); r.push(__m(e.querySelector('h2'), 'section-h2-' + i)); });
  r.push(__m(q('.attention-list'), 'attention-list'), __m(q('.attention-row'), 'attention-row'), __m(q('.attention-row .bar'), 'attention-bar'), __m(q('.attention-row strong'), 'attention-name'), __m(q('.attention-row p'), 'attention-p'), __m(q('.attention-row .waittime'), 'attention-wait'), __m(q('.attention-row button.primary'), 'attention-respond'));
  const cards = qa('.mobile-home-card');
  cards.forEach((c, i) => { if (i < 1 || i === cards.length - 1) { r.push(__m(c, 'card-' + i), __m(c.querySelector('strong'), 'card-name-' + i), __m(c.querySelector('small'), 'card-small-' + i), __m(c.querySelector('.status'), 'card-status-' + i), __m(c.querySelector('.icon'), 'card-icon-' + i), __m(c.querySelectorAll('.icon')[1], 'card-arrow-' + i)); } });
  r.push({ label: 'card-count', text: String(cards.length) });
  r.push(__m(q('.home-grid'), 'home-grid'));
  r.push({ label: 'body-text', text: document.querySelector('#body').innerText.replace(/\n+/g, ' | ').slice(0, 1500) });
  return r;
};
const mterm = () => {
  const q = (s) => document.querySelector(s), qa = (s) => [...document.querySelectorAll(s)];
  const r = [];
  r.push(__m(q('#top'), 'topbar'), __m(q('#top .crumb'), 'crumb'));
  qa('#top button').forEach((e, i) => r.push({ ...__m(e, 'top-btn-' + i), aria: e.getAttribute('aria-label'), display: getComputedStyle(e).display }));
  r.push(__m(q('.tabs'), 'tabs'));
  qa('.tabs button').forEach((e) => r.push(__m(e, 'tab-' + e.innerText.trim())));
  r.push(__m(q('.terminal-surface'), 'terminal-surface'), __m(q('.terminal-bottom'), 'keybar'));
  qa('.terminal-bottom button').forEach((e, i) => r.push({ ...__m(e, 'key-' + i), display: getComputedStyle(e).display, aria: e.getAttribute('aria-label') }));
  return r;
};
const browser = await chromium.launch();
const jobs = [
  ["desk-1280", { width: 1280, height: 800 }, "paused=true;go('terminal','m1')", desktop],
  ["desk-1440", { width: 1440, height: 900 }, "paused=true;go('terminal','m1')", desktop],
  ["mob-home", { width: 390, height: 844 }, "paused=true;go('home')", mobile],
  ["mob-term", { width: 390, height: 844 }, "paused=true;go('terminal','m1')", mterm],
];
for (const [name, vp, script, fn] of jobs) for (const theme of ["light", "dark"]) {
  const page = await browser.newPage({ viewport: vp, locale: "en-US" });
  // V4 applies prefs.appearance (mi-v4-prefs) after reading ami-theme, so both must be set.
  await page.addInitScript((t) => { localStorage.setItem("ami-theme", t); localStorage.setItem("mi-v4-prefs", JSON.stringify({ appearance: t })); }, theme);
  await page.goto(V4); await page.waitForTimeout(300);
  await page.evaluate(script); await page.evaluate(LIB); await page.waitForTimeout(300);
  out[`${name}-${theme}`] = await page.evaluate(fn);
  await page.screenshot({ path: `${DIR}/shots/v4-${name}-${theme}.png` });
  if (name === "mob-home") await page.screenshot({ path: `${DIR}/shots/v4-${name}-${theme}-full.png`, fullPage: true });
  if (name === "mob-home") { await page.setViewportSize({ width: 390, height: 2400 }); await page.waitForTimeout(200); await page.screenshot({ path: `${DIR}/shots/v4-${name}-${theme}-tall.png` }); }
  if (name === "desk-1280") { await page.evaluate("inspectorToggle()"); await page.waitForTimeout(200); await page.screenshot({ path: `${DIR}/shots/v4-${name}-${theme}-noinsp.png` }); }
  if (name === "mob-term") { await page.evaluate("tab='Details';renderBody()"); await page.waitForTimeout(200); await page.screenshot({ path: `${DIR}/shots/v4-${name}-${theme}-details.png` }); }
  await page.close();
}
await browser.close();
writeFileSync(`${DIR}/v4.json`, JSON.stringify(out, null, 1));
console.log("ok", Object.keys(out).length);
