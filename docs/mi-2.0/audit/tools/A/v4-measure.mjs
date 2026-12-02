// Renders the V4 board states headless and dumps computed metrics + screenshots.
import { chromium } from "/Users/icarloscornejo/claude-multi-instance/node_modules/playwright/index.mjs";
import { readFileSync, mkdirSync } from "node:fs";

const DIR = "/Users/icarloscornejo/Desktop/mi-comparacion/detalle/A-scratch";
const V4 = "file:///Users/icarloscornejo/Downloads/mi-2.0-handoff/design/mi-v4.html";
const MEASURE = readFileSync(`${DIR}/measure.js`, "utf8");
mkdirSync(`${DIR}/v4`, { recursive: true });

const P = "paused=true;";
const states = {
  list: `${P}go('board','o1');filters.layout='List';renderBody()`,
  board: `${P}go('board','o1');filters.layout='Board';renderBody()`,
  stages: `${P}go('board','o1');filters.layout='Board';filters.group='Stages';renderBody()`,
  "list-stages": `${P}go('board','o1');filters.layout='List';filters.group='Stages';renderBody()`,
  empty: `${P}go('board','o1');sessions=sessions.filter(x=>x.parent!=='o1');history=history.filter(x=>x.parent!=='o1');queue.o1=[];render();filters.layout='Board';renderBody()`,
  "empty-list": `${P}go('board','o1');sessions=sessions.filter(x=>x.parent!=='o1');history=history.filter(x=>x.parent!=='o1');queue.o1=[];render();filters.layout='List';renderBody()`,
  nomatch: `${P}go('board','o1');filters.layout='Board';filters.search='zzz';renderBody()`,
  stopped: `${P}seed('offline');go('board','o1');filters.layout='Board';renderBody()`,
  nojira: `${P}go('board','o2');filters.layout='Board';renderBody()`,
};

const q = (s) => `document.querySelector(${JSON.stringify(s)})`;
const qa = (s) => `[...document.querySelectorAll(${JSON.stringify(s)})]`;
const PAIRS = `[
 ['topbar', ${q(".topbar")}], ['crumb', ${q(".topbar .crumb")}], ['topSeg', ${q(".topbar .seg")}], ['topSegBtn', ${qa(".topbar .seg button")}],
 ['topInspectorBtn', ${q(".topbar button[aria-label=Inspector]")}], ['topDemoBtn', ${q(".topbar button[aria-label='Demo controls']")}], ['topBackBtn', ${q(".topbar button[aria-label='Back to workspace']")}],
 ['topNeedsBtn', ${q(".topbar button[aria-label^='Needs you']")}], ['topSettingsBtn', ${q(".topbar button[aria-label=Settings]")}],
 ['scroll', ${q("#body")}], ['content', ${q("#body .content")}], ['headline', ${q(".headline")}], ['eyebrow', ${q(".headline .eyebrow")}], ['h1', ${q(".headline h1")}], ['subtitle', ${q(".headline p")}],
 ['headBtn', ${qa(".headline > button")}],
 ['notice', ${q(".notice")}], ['noticeTitle', ${q(".notice strong")}], ['noticeText', ${q(".notice p")}], ['noticeBtn', ${qa(".notice button")}],
 ['attnHead', ${q(".content > section .sectionhead")}], ['attnH2', ${q(".content > section .sectionhead h2")}], ['attnCount', ${q(".content > section .sectionhead h2 .count")}], ['attnAll', ${q(".content > section .sectionhead button")}],
 ['attnList', ${q(".attention-list")}], ['attnRow', ${qa(".attention-row")}], ['attnBar', ${qa(".attention-row .bar")}], ['attnName', ${qa(".attention-row .meta strong")}],
 ['attnStatus', ${qa(".attention-row .meta .status")}], ['attnParent', ${qa(".attention-row .meta .muted")}], ['attnReason', ${qa(".attention-row > div > p")}], ['attnWait', ${qa(".attention-row .waittime")}], ['attnBtn', ${qa(".attention-row .attention-action button")}],
 ['attnEmpty', ${q(".content > section .empty")}],
 ['statline', ${q(".statline")}], ['statItem', ${qa(".statline span")}], ['statNum', ${qa(".statline b")}],
 ['sessHead', ${q(".toolbar")}?.previousElementSibling], ['sessH2', ${q(".toolbar")}?.previousElementSibling?.querySelector('h2')], ['sessShown', ${q(".toolbar")}?.previousElementSibling?.querySelector('.muted')],
 ['toolbar', ${q(".toolbar")}], ['search', ${q("#search")}], ['selRepo', ${q(".toolbar select[aria-label=Repository]")}], ['selGroup', ${q(".toolbar select[aria-label='Group sessions']")}],
 ['layoutSeg', ${q(".toolbar .seg")}], ['layoutBtn', ${qa(".toolbar .seg button")}],
 ['boardGrid', ${q(".toolbar")}?.nextElementSibling], ['group', ${qa(".toolbar + div > .group")}], ['groupTitle', ${qa(".group-title")}], ['groupH3', ${qa(".group-title h3")}], ['groupCount', ${qa(".group-title .count")}],
 ['panel', ${qa(".group .panel")}], ['qrow', ${qa(".group .panel > div.session-row")}], ['qrowKey', ${qa(".group .panel > div.session-row strong")}], ['qrowTitle', ${qa(".group .panel > div.session-row small")}], ['qrowState', ${qa(".group .panel > div.session-row .val")}],
 ['row', ${qa("button.session-row")}], ['rowName', ${qa("button.session-row .main strong")}], ['rowSub', ${qa("button.session-row .main small")}], ['rowStatus', ${qa("button.session-row > .status")}],
 ['rowProvider', ${qa("button.session-row > .val:not(.cost)")}], ['rowCost', ${qa("button.session-row > .cost")}], ['rowTime', ${qa("button.session-row > .cost small")}], ['rowArrow', ${qa("button.session-row .arrow")}],
 ['closedRow', ${qa(".group:last-child button.session-row")}], ['closedStatus', ${qa(".group:last-child button.session-row > .status")}],
 ['emptyPanel', ${qa(".group .panel > div:not(.session-row)")}],
 ['sectionH2', ${qa(".content > section > .sectionhead h2")}],
 ['activity', ${q(".activity")}], ['activityEvent', ${qa(".activity .event")}], ['activityTime', ${qa(".activity .event .mono")}], ['noEvents', ${q(".content > section > p.muted")}],
 ['inspector', ${q("#inspector")}], ['inspH2', ${q("#inspector h2")}], ['inspSection', ${qa("#inspector section")}], ['inspEyebrow', ${qa("#inspector .eyebrow")}],
 ['inspStatus', ${q("#inspector section .status")}], ['inspMetric', ${qa("#inspector .metric")}], ['inspMetricKey', ${qa("#inspector .metric span")}], ['inspMetricVal', ${qa("#inspector .metric strong")}],
 ['inspMeter', ${qa("#inspector .meter")}], ['inspMeterFill', ${qa("#inspector .meter i")}], ['inspMono', ${q("#inspector section .mono")}], ['inspBtn', ${qa("#inspector button")}],
 ['rail', ${q(".rail")}]
]`;

const VIEWPORTS = { 1280: { width: 1280, height: 800 }, 1440: { width: 1440, height: 900 }, 390: { width: 390, height: 844 } };
const browser = await chromium.launch();
const all = {};
for (const [vw, viewport] of Object.entries(VIEWPORTS)) {
  for (const theme of ["light", "dark"]) {
    for (const [state, script] of Object.entries(states)) {
      if (vw === "1440" && !["list", "board"].includes(state)) continue;
      const page = await browser.newPage({ viewport, locale: "en-US" });
      await page.addInitScript((stored) => localStorage.setItem("ami-theme", stored), theme);
      await page.goto(V4);
      await page.waitForTimeout(300);
      await page.evaluate(script);
      // prefs.appearance ("light" by default) wins over ami-theme on load, so the theme is set here.
      await page.evaluate((t) => { setAppearance(t); document.documentElement.dataset.theme = t; }, theme);
      await page.waitForTimeout(250);
      await page.evaluate(MEASURE);
      const key = `${state}-${vw}-${theme}`;
      all[key] = await page.evaluate(`window.__mm(${PAIRS}.filter(Boolean))`);
      await page.screenshot({ path: `${DIR}/v4/${key}.png` });
      if (theme === "light") {
        await page.setViewportSize({ width: viewport.width, height: 2000 });
        await page.waitForTimeout(150);
        await page.screenshot({ path: `${DIR}/v4/${key}-tall.png` });
      }
      await page.close();
    }
  }
}
await browser.close();
console.log(JSON.stringify(all, null, 1));
