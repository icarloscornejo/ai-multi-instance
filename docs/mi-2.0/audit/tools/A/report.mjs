// Builds the group A tables (every check, match or diferencia) from v4m.json and app-metrics2.jsonl.
// Prints markdown to stdout.
import { readFileSync } from "node:fs";

const DIR = "/Users/icarloscornejo/Desktop/mi-comparacion/detalle/A-scratch";
const V4 = JSON.parse(readFileSync(`${DIR}/v4m.json`, "utf8"));
const APP = Object.fromEntries(readFileSync(`${DIR}/app-metrics2.jsonl`, "utf8").trim().split("\n").map((l) => { const o = JSON.parse(l); return [o.key, o.metrics]; }));

const TOKENS = {
  light: { "29, 29, 31": "text", "91, 91, 97": "text2", "134, 134, 139": "text3", "255, 255, 255": "panel", "250, 250, 250": "panel2", "239, 239, 241": "panel3", "245, 245, 247": "bg", "17, 17, 19": "ink", "154, 104, 24": "amber V4", "146, 99, 23": "amber AA", "179, 63, 67": "red", "47, 125, 74": "green", "0, 0, 0, 0.086": "line", "0, 0, 0, 0.14": "line2", "0, 0, 0, 0.055": "soft", "0, 0, 0, 0": "transparente" },
  dark: { "245, 245, 247": "text", "184, 184, 189": "text2", "127, 127, 134": "text3", "21, 21, 22": "panel", "27, 27, 29": "panel2", "36, 36, 38": "panel3", "11, 11, 12": "bg", "208, 160, 75": "amber", "222, 104, 108": "red", "101, 179, 122": "green", "255, 255, 255, 0.086": "line", "255, 255, 255, 0.15": "line2", "255, 255, 255, 0.075": "soft", "0, 0, 0, 0": "transparente" },
};
const FILES = ["WorkspaceHeader.tsx", "MobileTerminalChrome.tsx", "App.tsx", "Board.tsx", "boardModel.ts", "NeedsYou.tsx", "Sidebar.tsx", "primitives.tsx", "ui.ts", "index.css"];
const path = (file) => (file.endsWith(".tsx") && !["App.tsx"].includes(file) ? `web/src/components/${file}` : `web/src/${file}`);

const theme = (key) => (key.includes("dark") ? "dark" : "light");
const tok = (value, th) => {
  if (typeof value !== "string") return value;
  return value.replace(/rgba?\(([^)]+)\)/g, (all, inner) => (TOKENS[th][inner] ? `${TOKENS[th][inner]}` : all));
};
const parseFont = (f) => {
  const m = /^([\d.]+)px\/(\S+) w(\d+) ls(\S+) (.+?)( uppercase)?$/.exec(f ?? "");
  return m ? { fs: m[1], lh: m[2], fw: m[3], ls: m[4], ff: m[5].replace(/"/g, ""), up: !!m[6] } : null;
};
const borderNorm = (v) => (v ?? "").split(" | ").map((s) => (s.startsWith("0px") ? "0" : s)).join(" | ").replace(/^(.+?)( \| \1){3}$/, "$1");
const icons = (svgs) => (svgs ?? "").split(",").filter((s) => s && s !== "0x0");

// Each getter returns [display, comparable].
const GET = {
  wh: (m) => [`${m.w}x${m.h}`, [m.w, m.h]],
  w: (m) => [`${m.w}px`, [m.w]],
  h: (m) => [`${m.h}px`, [m.h]],
  x: (m) => [`x=${m.x}`, [m.x]],
  y: (m) => [`y=${m.y}`, [m.y]],
  font: (m) => { const f = parseFont(m.font); return f ? [`${f.fs}px w${f.fw} ls ${f.ls} ${f.ff}${f.up ? " MAYUS" : ""}`, `${f.fs}|${f.fw}|${f.ls}|${f.ff}|${f.up}`] : ["?", "?"]; },
  fs: (m) => { const f = parseFont(m.font); return [`${f.fs}px`, f.fs]; },
  fw: (m) => { const f = parseFont(m.font); return [`w${f.fw}`, f.fw]; },
  ff: (m) => { const f = parseFont(m.font); return [f.ff, f.ff]; },
  color: (m, th) => [tok(m.color, th), m.color],
  bg: (m, th) => [tok(m.bg, th), m.bg],
  border: (m, th) => [tok(borderNorm(m.border), th), borderNorm(m.border)],
  radius: (m) => [m.radius, m.radius],
  pad: (m) => [m.pad, m.pad],
  gap: (m) => [m.gap, m.gap],
  margin: (m) => [m.margin, m.margin],
  text: (m) => [`"${m.text}"`, m.text],
  ph: (m) => [`"${m.placeholder ?? ""}"`, m.placeholder ?? ""],
  icon: (m) => { const list = icons(m.svgs); return [list.length ? `icono ${list[0]}` : "sin icono", list.length ? list[0] : ""]; },
  display: (m) => [m.display + (m.grid ? ` (${m.grid})` : ""), m.display],
  shadow: (m) => [m.shadow ? m.shadow.replace(/rgba\(0, 0, 0, 0\) 0px 0px 0px 0px, /g, "") : "ninguna", m.shadow ? m.shadow.replace(/rgba\(0, 0, 0, 0\) 0px 0px 0px 0px, /g, "") : ""],
};
const LABEL = { wh: "tamano", w: "ancho", h: "alto", x: "posicion x", y: "posicion y", font: "tipografia", fs: "tamano de letra", fw: "peso", ff: "familia", color: "color de texto", bg: "fondo", border: "borde", radius: "radio", pad: "padding", gap: "gap", margin: "margen", text: "texto", ph: "placeholder", icon: "icono", display: "layout", shadow: "sombra" };
const same = (prop, a, b) => {
  if (Array.isArray(a)) return a.every((v, i) => Math.abs(v - b[i]) <= 1);
  return JSON.stringify(a) === JSON.stringify(b);
};

const screens = [];
let current;
const screen = (title, key, note = "") => { current = { title, key, note, rows: [] }; screens.push(current); };
// Measured check: one row per property.
function m(el, vKey, aKey, props, file, size, opts = {}) {
  const th = theme(current.key);
  const v = V4[opts.vState ?? current.key]?.[vKey], a = APP[opts.aState ?? current.key]?.[aKey];
  if (!v || !a || (opts.visible !== false && v.w === 0 && v.h === 0)) {
    const desc = (x) => (x && !(x.w === 0 && x.h === 0) ? `existe: "${x.text || x.tag}" ${x.w}x${x.h}` : "no existe");
    current.rows.push({ el: `${el}: existe`, v4: desc(v), app: desc(a), res: opts.res ?? "diferencia", file, size: opts.missSize ?? size });
    return;
  }
  for (const p of props) {
    const [dv, cv] = GET[p](v, th), [da, ca] = GET[p](a, th);
    let res = same(p, cv, ca) ? "match" : "diferencia";
    if (res === "diferencia" && opts.decision?.includes(p)) res = "decision de Carlos";
    current.rows.push({ el: `${el}: ${LABEL[p]}`, v4: dv, app: da, res, file: opts.files?.[p] ?? file, size: res === "match" ? "-" : (opts.sizes?.[p] ?? size) });
  }
}
// Manual check, from the screenshots or the source.
const man = (el, v4, app, res, file, size) => current.rows.push({ el, v4, app, res, file, size: res === "match" ? "-" : size });

// ---------------- Desktop 1280 light, Board layout ----------------
screen("Escritorio 1280x800 claro, vista Board", "board-1280-light", "V4: `go('board','o1');filters.layout='Board'`. App: fixture con los mismos datos que el demo V4 (11 hijas, 3 Jira, 4 cerradas hoy).");
const UI = { files: { radius: "ui.ts", pad: "ui.ts", font: "ui.ts", wh: "ui.ts", bg: "ui.ts", border: "ui.ts", shadow: "ui.ts", color: "ui.ts" } };
m("Barra superior (topbar)", "topbar", "topbar", ["h", "bg", "border", "pad", "gap"], "WorkspaceHeader.tsx", "S");
m("Titulo de la barra (crumb)", "crumb", "crumb", ["text", "font", "color"], "WorkspaceHeader.tsx", "S");
m("Switch Terminal/Board", "topSeg", "topSeg", ["x"], "WorkspaceHeader.tsx", "S");
m("Switch Terminal/Board", "topSeg", "topSeg", ["wh", "bg", "radius", "pad", "gap"], "ui.ts", "S");
m("Switch: boton Terminal", "topSegBtn[0]", "topSegBtn[0]", ["text", "wh", "font", "color", "pad", "radius"], "ui.ts", "S");
m("Switch: boton Board (activo)", "topSegBtn[1]", "topSegBtn[1]", ["font", "color", "bg", "shadow"], "ui.ts", "S");
m("Boton inspector", "topInspectorBtn", "topInspectorBtn", ["text", "icon", "wh", "font", "color", "bg", "border", "pad"], "WorkspaceHeader.tsx", "S");
man("Boton ⋯ (Demo controls)", "existe: ⋯ 37x34, abre controles de demo", "no existe", "fuera de alcance", "WorkspaceHeader.tsx", "-");
man("Fondo del area central", "bg (#f5f5f7) heredado de .center", "bg (#f5f5f7) bg-app", "match", "Board.tsx", "-");
m("Contenedor de contenido", "content", "scroll", ["pad"], "Board.tsx", "S");
m("Contenedor de contenido", "content", "content", ["gap"], "Board.tsx", "S");
man("Contenedor de contenido: ancho maximo", "max-width 1450px, centrado", "sin max-width", "diferencia", "Board.tsx", "S");
m("Eyebrow ORCHESTRATION / OVERVIEW", "eyebrow", "eyebrowNone", [], "Board.tsx", "S");
m("Titulo h1 del orquestador", "h1", "h1", ["text", "font", "h", "color", "margin"], "Board.tsx", "S");
m("Subtitulo", "subtitle", "subtitle", ["text", "font", "color"], "Board.tsx", "S");
man("Cabecera: alineacion vertical de los botones", "align-items:flex-end (botones al pie, y=126)", "items-start (boton arriba, y=78)", "diferencia", "Board.tsx", "S");
m("Boton History", "headBtn[0]", "headBtn[0]", ["text"], "Board.tsx", "S");
m("Boton History", "headBtn[0]", "headBtn[0]", ["wh", "font", "color", "bg", "border", "radius", "pad"], "ui.ts", "S");
m("Boton Jira queue", "headBtn[1]", "headBtn[1]", [], "Board.tsx", "L", { missSize: "L" });
m("Linea de metricas (statline)", "statline", "statlineNone", [], "Board.tsx", "M");
man("Metricas: formato", "4 bloques: numero 18px w650 ls -.54 + etiqueta 13px (Active, Working, Needs you en ambar, Closed today), bordes arriba y abajo line, padding 12px 0, gap 18px", "una linea de texto 13px text2: \"11 active · 7 working · 3 need you · 4 closed today\" bajo el h1", "diferencia", "Board.tsx", "M");
m("Encabezado de seccion Sessions + \"11 active shown\"", "sessHead", "sessHeadNone", [], "Board.tsx", "S");
m("Busqueda", "search", "search", ["ph", "w", "h", "font", "color", "bg", "border", "radius", "pad"], "Board.tsx", "S", { files: { font: "ui.ts", color: "ui.ts", bg: "ui.ts", border: "ui.ts", pad: "ui.ts", radius: "ui.ts", h: "ui.ts" } });
m("Filtro Repository (All/api/web/mobile)", "selRepo", "selRepoNone", [], "Board.tsx", "M");
m("Filtro de estado (All/Working/...)", "selStatusNone", "selStatus", [], "Board.tsx", "S");
man("Agrupar por Status/Stages: control", "<select aria-label=\"Group sessions\"> 82x36", "SegmentedControl \"Group by\" 142x36", "diferencia", "Board.tsx", "S");
man("Orden de la barra de filtros", "busqueda, Repository, Group, List/Board", "busqueda, Status, List/Board, Group by", "diferencia", "Board.tsx", "S");
m("Barra de filtros", "toolbar", "toolbar", ["h", "margin"], "Board.tsx", "S");
m("Selector List/Board", "layoutSeg", "layoutSeg", ["wh", "bg", "radius", "pad", "gap"], "ui.ts", "S");
m("Selector List/Board: List", "layoutBtn[0]", "layoutBtn[0]", ["text", "wh", "font", "color", "pad"], "ui.ts", "S");
m("Selector List/Board: Board (activo)", "layoutBtn[1]", "layoutBtn[1]", ["wh", "font", "color", "bg", "shadow"], "ui.ts", "S");
man("Vista por defecto al abrir", "List (filters.layout='List')", "Board", "diferencia", "Board.tsx", "S");
m("Rejilla de columnas", "boardGrid", "boardGrid", ["display", "pad"], "Board.tsx", "M");
man("Rejilla: columnas que no caben a 1280 con inspector", "auto-fit minmax(150px,1fr): 4 columnas y Completed today baja a una segunda fila", "flex en una fila con overflow-x: Completed queda cortada (solo 55px visibles, \"Comple…\")", "diferencia", "Board.tsx", "M");
m("Columna: panel de fondo", "panel[1]", "panelNone", [], "Board.tsx", "S");
man("Columna: panel de fondo (valores V4)", "bg panel3, radius 13px, padding 5px, gap 6px, min-height 52px", "sin panel: tarjetas sobre el fondo", "diferencia", "Board.tsx", "S");
m("Columna: titulo", "groupH3[2]", "groupH3[1]", ["font", "color"], "Board.tsx", "S");
m("Columna: titulo", "groupTitle[0]", "groupH3[0]", ["text"], "Board.tsx", "S");
man("Columna: contador", "span aparte 11px w650 text2 (\"Queued  3\")", "en el mismo h3: \"QUEUED · 3\"", "diferencia", "Board.tsx", "S");
man("Columnas: orden y nombres", "Queued, Waiting / Stalled, Working, Idle, Completed today", "Queued, Working, Waiting, Idle, Completed", "diferencia", "boardModel.ts", "S");
man("Columnas: donde va Stalled", "en \"Waiting / Stalled\" (con atencion)", "en \"Idle\" (IDLE · 2 con TASK-110 stalled)", "diferencia", "boardModel.ts", "S");
m("Tarjeta de sesion (Working)", "row[3]", "row[0]", ["w", "h", "bg", "border", "radius", "pad", "gap"], "Board.tsx", "S");
man("Tarjeta: altura minima", "min-height 100px", "sin min-height (88.5px)", "diferencia", "Board.tsx", "S");
m("Tarjeta: nombre", "rowName[3]", "rowName[0]", ["text", "font", "color"], "Board.tsx", "S");
m("Tarjeta: subtitulo", "rowSub[3]", "rowSub[0]", ["text", "font", "color", "margin"], "boardModel.ts", "M", { files: { font: "Board.tsx", color: "Board.tsx", margin: "Board.tsx" } });
man("Tarjeta: contenido del subtitulo", "nombre de la sesion (si tiene etiqueta) · repo · etapa actual", "solo el repo", "diferencia", "boardModel.ts", "M");
m("Tarjeta: estado", "rowStatus[3]", "rowStatus[0]", ["text", "font", "color", "display"], "Board.tsx", "S");
man("Tarjeta: punto de estado", "punto 6px antes del texto (hueco para Idle)", "sin punto", "diferencia", "Board.tsx", "S");
man("Tarjeta Waiting/Stalled/Completed/Failed: peso del estado", "w750 (los que piden atencion o terminaron)", "w600 igual que el resto", "diferencia", "Board.tsx", "S");
man("Tarjeta Waiting: color del estado", "amber V4 #9a6818", "amber AA #926317", "decision de Carlos", "ui.ts", "-");
man("Atajo / enfoca la busqueda", "si", "si", "match", "Board.tsx", "-");
m("Tarjeta: costo", "rowCost[3]", "rowCost[0]", ["font", "color"], "Board.tsx", "S");
man("Tarjeta: disposicion de estado/costo/tiempo", "3 lineas: estado, costo ($1.20 o \"13k tokens\"), tiempo (\"10m\")", "1 linea: \"working  3m  $1.32\" en mono", "diferencia", "Board.tsx", "S");
man("Tarjeta: que mide el tiempo", "minutos desde que arranco la sesion (min(a.started))", "tiempo en el estado actual (formatWaited)", "diferencia", "Board.tsx", "S");
m("Tarjeta: tiempo", "rowTime[3]", "rowTime[0]", ["font", "color"], "Board.tsx", "S");
m("Tarjeta cerrada (Completed)", "closedRow[0]", "closedRow[0]", ["h", "bg", "border", "radius", "pad"], "Board.tsx", "S");
man("Tarjeta cerrada: interaccion", "<button> que abre el registro (openRecord)", "<div> sin accion", "diferencia", "Board.tsx", "M");
man("Tarjeta cerrada: hora de cierre", "\"12:40\" (24 h)", "\"11:30 AM\"", "diferencia", "Board.tsx", "S");
m("Tarjeta cerrada: estado Completed", "closedStatus[0]", "closedStatus[0]", ["text", "font", "color"], "Board.tsx", "S");
m("Tarjeta cerrada: estado Failed", "closedStatus[2]", "closedStatus[2]", ["text", "color"], "Board.tsx", "S");
m("Tarjeta cerrada: estado Cancelled", "closedStatus[3]", "closedStatus[3]", ["text", "color"], "Board.tsx", "S");
m("Fila Jira (Queued)", "qrow[0]", "qrow[0]", ["w", "h", "bg", "border", "radius", "pad", "gap"], "Board.tsx", "S");
m("Fila Jira: clave", "qrowKey[0]", "qrowKey[0]", ["text", "font", "color"], "Board.tsx", "S");
m("Fila Jira: resumen", "qrowTitle[0]", "qrowTitle[0]", ["text", "font", "color", "margin"], "Board.tsx", "S");
m("Fila Jira: estado", "qrowState[0]", "qrowState[0]", ["text", "font", "color"], "Board.tsx", "S");
m("Fila Jira Blocked: estado", "qrowState[1]", "qrowState[1]", ["text"], "Board.tsx", "S");
m("Fila Jira In sequence: estado", "qrowState[2]", "qrowState[2]", ["text"], "Board.tsx", "S");
man("Fila Jira: linea de detalle", "no existe", "\"Blocked by TASK-100\", \"Waiting for TASK-101 · shared files: src/api.ts\"", "diferencia", "Board.tsx", "S");
man("Fila Jira: interaccion", "div sin accion (cursor default)", "<a> que abre Jira en otra pestana", "diferencia", "Board.tsx", "S");
m("Seccion Activity", "activity", "activityNone", [], "Board.tsx", "L", { missSize: "L" });
man("Seccion Activity: contenido V4", "h2 \"Activity\" 16px w650; filas grid 48px/1fr, hora mono 11px text2, \"<b>TASK-100</b> · Waiting for input\", borde superior line, padding 10px 0; vacio: \"No recent events.\"", "no existe (el server ya expone GET /api/activity, sin uso en web)", "diferencia", "Board.tsx", "L");
// Attention
m("Atencion: titulo", "attnH2", "attnH2", ["text", "font", "color"], "NeedsYou.tsx", "S", { files: { text: "Board.tsx", font: "Board.tsx", color: "Board.tsx" } });
m("Atencion: contador junto al titulo", "attnCount", "attnCountNone", [], "Board.tsx", "S");
m("Atencion: boton \"All sessions →\"", "attnAll", "attnAllNone", [], "Board.tsx", "S");
m("Atencion: lista", "attnList", "attnList", ["bg", "border", "radius"], "NeedsYou.tsx", "S");
m("Atencion: fila Waiting", "attnRow[0]", "attnRow[0]", ["h", "display", "pad", "gap", "border"], "NeedsYou.tsx", "S");
m("Atencion: fila Stalled", "attnRow[2]", "attnRow[2]", ["h"], "NeedsYou.tsx", "S");
m("Atencion: barra lateral de color", "attnBar[0]", "attnBarNone", [], "NeedsYou.tsx", "S");
man("Atencion: barra lateral (valores V4)", "3px de ancho, alto de la fila, ambar (Waiting) o rojo (Stalled), radio 0 3px 3px 0", "no existe", "diferencia", "NeedsYou.tsx", "S");
m("Atencion: nombre", "attnName[0]", "attnName[0]", ["text", "font", "color"], "NeedsYou.tsx", "S");
m("Atencion: estado Waiting", "attnStatus[0]", "attnStatus[0]", ["text", "font"], "primitives.tsx", "S");
m("Atencion: estado Waiting", "attnStatus[0]", "attnStatus[0]", ["color"], "ui.ts", "S", { decision: ["color"] });
m("Atencion: estado Stalled", "attnStatus[2]", "attnStatus[2]", ["text", "color"], "primitives.tsx", "S");
man("Atencion: punto de estado", "punto 6px", "punto 6px", "match", "primitives.tsx", "-");
m("Atencion: nombre del padre en la fila", "attnParent[0]", "attnParentNone", [], "Board.tsx", "S");
m("Atencion: texto del motivo", "attnReason[0]", "attnReason[0]", ["text", "font", "color", "margin"], "NeedsYou.tsx", "M");
man("Atencion: fuente del motivo", "texto de la pregunta (question) si existe; si no, ultimas lineas; Stalled: \"Idle threshold exceeded · session still active\"", "siempre la cola de la terminal (\"Do you want to proceed?\") aunque haya pregunta", "diferencia", "NeedsYou.tsx", "M");
m("Atencion: tiempo de espera", "attnWait[0]", "attnWait[0]", ["text", "fs", "color"], "NeedsYou.tsx", "S");
m("Atencion: tiempo de espera", "attnWait[0]", "attnWait[0]", ["ff"], "index.css", "S");
m("Atencion: boton Respond", "attnBtn[0]", "attnBtn[0]", ["text", "icon"], "NeedsYou.tsx", "S");
m("Atencion: boton Respond", "attnBtn[0]", "attnBtn[0]", ["wh", "font", "color", "bg", "border", "radius", "pad"], "ui.ts", "S");
m("Atencion: boton Inspect", "attnBtn[2]", "attnBtn[2]", ["text", "icon"], "NeedsYou.tsx", "S");
m("Atencion: boton Inspect", "attnBtn[2]", "attnBtn[2]", ["wh", "font", "color", "bg", "border"], "ui.ts", "S");
// Inspector
m("Inspector", "inspector", "inspector", ["w", "bg", "pad"], "Sidebar.tsx", "S");
m("Inspector: titulo", "inspH2", "inspH2", ["text", "font", "color", "margin"], "Sidebar.tsx", "S");
m("Inspector: seccion", "inspSection[0]", "inspSection[1]", ["pad", "gap", "border"], "Sidebar.tsx", "S");
man("Inspector: borde de la primera seccion", "borde superior line tambien en la primera", "sin borde en la primera (first:border-t-0)", "diferencia", "Sidebar.tsx", "S");
m("Inspector: eyebrow de seccion", "inspEyebrow[0]", "inspEyebrow[0]", ["text", "font", "color", "h"], "primitives.tsx", "S");
m("Inspector: estado de la sesion", "inspStatus", "inspStatus", ["font"], "Sidebar.tsx", "S");
man("Inspector: estado de la sesion (forma)", "StatusLabel con punto: \"● Working\" 11px w650", "texto 12px: \"No status · since 3/2/2026\"", "diferencia", "Sidebar.tsx", "S");
m("Inspector: fila de metrica (etiqueta)", "inspMetricKey[0]", "inspMetricKey[1]", ["text", "font", "color"], "primitives.tsx", "S");
m("Inspector: fila de metrica (valor)", "inspMetricVal[0]", "inspMetricVal[1]", ["font", "color", "h"], "primitives.tsx", "S");
man("Inspector: capacidad", "seccion CAPACITY: \"Active children  11 / 13\" + medidor", "en SESSION: \"Capacity  11 of 13\" + medidor", "diferencia", "Sidebar.tsx", "S");
man("Inspector: Idle timeout, History retention, Jira projects", "filas en CAPACITY", "no existen", "decision de Carlos", "Sidebar.tsx", "-");
man("Inspector: Uptime", "fila \"Uptime  11m\"", "no existe", "diferencia", "Sidebar.tsx", "S");
man("Inspector: Location", "\"workspace / web\" mono 13px en una linea + Branch + Remote (Pushed/Local)", "arbol de ruta en varias lineas + Branch con copiar + GitHub updates; sin Remote", "diferencia", "Sidebar.tsx", "M");
m("Inspector: medidor (pista)", "inspMeter[0]", "inspMeter[0]", ["h", "bg", "radius"], "primitives.tsx", "S");
m("Inspector: medidor (relleno)", "inspMeterFill[0]", "inspMeterFill[0]", ["bg", "radius"], "primitives.tsx", "S");
man("Inspector: acciones", "3 botones de ancho completo con borde: Instance settings, Restart, Close instance (rojo)", "2 botones de texto: \"↻ Restart session\", \"✕ Delete instance\" (rojo), fijos al pie", "diferencia", "Sidebar.tsx", "M");
man("Inspector: boton de borrar en texto rojo", "Close instance, texto rojo", "Delete instance, texto rojo sin caja", "decision de Carlos", "Sidebar.tsx", "-");
man("Inspector: boton Instance settings", "existe", "no existe en el inspector de escritorio", "diferencia", "Sidebar.tsx", "S");
man("Inspector: etiqueta del boton de cierre", "\"Close instance\" (hija: \"Cancel session\")", "\"✕ Delete instance\"", "diferencia", "Sidebar.tsx", "S");

// ---------------- Desktop 1280 light, List layout ----------------
screen("Escritorio 1280x800 claro, vista List", "list-1280-light", "V4: `filters.layout='List'` (la vista por defecto del V4). App: boton List.");
m("Grupo (seccion)", "group[1]", "group[1]", ["gap"], "Board.tsx", "S");
man("Grupo: separacion entre grupos", "margin-top 16px", "gap 14px", "diferencia", "Board.tsx", "S");
m("Grupo: titulo", "groupH3[1]", "groupH3[2]", ["font", "color"], "Board.tsx", "S");
m("Grupo: contenedor de filas", "panel[1]", "panelNone", [], "Board.tsx", "M");
man("Grupo: contenedor (valores V4)", "un panel por grupo: bg panel, borde line, radio 13px, filas separadas por borde superior line", "tarjetas sueltas con gap 6px, cada una con borde y radio 12px", "diferencia", "Board.tsx", "M");
m("Fila de sesion", "row[3]", "row[0]", ["h", "display", "pad", "gap", "radius", "border"], "Board.tsx", "M");
m("Fila: nombre", "rowName[3]", "rowName[0]", ["text", "font", "color"], "Board.tsx", "S");
m("Fila: subtitulo", "rowSub[3]", "rowSub[0]", ["text", "font"], "boardModel.ts", "M");
m("Fila: estado", "rowStatus[3]", "rowStatus[0]", ["text", "font", "display"], "Board.tsx", "S");
m("Fila: columna proveedor (Claude Code/Codex CLI)", "rowProvider[3]", "rowProviderNone", [], "Board.tsx", "M");
m("Fila: costo + tiempo", "rowCost[3]", "rowCost[0]", ["font", "h"], "Board.tsx", "S");
m("Fila: flecha", "rowArrow[3]", "rowArrowNone", [], "Board.tsx", "S");
man("Fila: flecha (valores V4)", "chevron 17x17 en columna de 18px", "no existe", "diferencia", "Board.tsx", "S");
m("Fila cerrada", "closedRow[0]", "closedRow[0]", ["h", "display"], "Board.tsx", "M");
man("Fila cerrada: columna de resultado", "\"Changes integrated\", \"Verification failed\", \"By user\"", "no existe (solo la palabra del estado)", "diferencia", "Board.tsx", "M");
m("Fila cerrada: estado", "closedStatus[0]", "closedStatus[0]", ["text", "color"], "Board.tsx", "S");
m("Fila Jira (lista)", "qrow[0]", "qrow[0]", ["h", "display", "pad", "radius", "border"], "Board.tsx", "S");
m("Fila Jira (lista): estado", "qrowState[0]", "qrowState[0]", ["text", "font", "w"], "Board.tsx", "S");
m("Fila Jira (lista): resumen", "qrowTitle[0]", "qrowTitle[0]", ["font"], "Board.tsx", "S");
m("Selector List/Board: List (activo)", "layoutBtn[0]", "layoutBtn[0]", ["font", "bg", "shadow"], "ui.ts", "S");

// ---------------- Desktop 1280 dark ----------------
for (const layout of ["board", "list"]) {
  screen(`Escritorio 1280x800 oscuro, vista ${layout === "board" ? "Board" : "List"}`, `${layout}-1280-dark`, "Solo colores: el layout es el mismo que en claro.");
  m("Barra superior", "topbar", "topbar", ["bg", "border"], "WorkspaceHeader.tsx", "S");
  m("Crumb", "crumb", "crumb", ["color"], "WorkspaceHeader.tsx", "S");
  m("Switch Terminal/Board", "topSeg", "topSeg", ["bg"], "ui.ts", "S");
  m("Switch: Board activo", "topSegBtn[1]", "topSegBtn[1]", ["color", "bg"], "ui.ts", "S");
  m("Switch: Terminal", "topSegBtn[0]", "topSegBtn[0]", ["color"], "ui.ts", "S");
  m("Boton inspector", "topInspectorBtn", "topInspectorBtn", ["color", "bg", "border"], "WorkspaceHeader.tsx", "S");
  m("Titulo h1", "h1", "h1", ["color"], "Board.tsx", "S");
  m("Subtitulo", "subtitle", "subtitle", ["color"], "Board.tsx", "S");
  m("Boton History", "headBtn[0]", "headBtn[0]", ["color", "bg", "border"], "ui.ts", "S");
  m("Atencion: lista", "attnList", "attnList", ["bg", "border"], "NeedsYou.tsx", "S");
  m("Atencion: nombre", "attnName[0]", "attnName[0]", ["color"], "NeedsYou.tsx", "S");
  m("Atencion: estado Waiting", "attnStatus[0]", "attnStatus[0]", ["color"], "ui.ts", "S");
  m("Atencion: estado Stalled", "attnStatus[2]", "attnStatus[2]", ["color"], "ui.ts", "S");
  m("Atencion: motivo", "attnReason[0]", "attnReason[0]", ["color"], "NeedsYou.tsx", "S");
  m("Atencion: tiempo", "attnWait[0]", "attnWait[0]", ["color"], "NeedsYou.tsx", "S");
  m("Atencion: Respond", "attnBtn[0]", "attnBtn[0]", ["color", "bg", "border"], "ui.ts", "S");
  m("Atencion: Inspect", "attnBtn[2]", "attnBtn[2]", ["color", "bg", "border"], "ui.ts", "S");
  m("Busqueda", "search", "search", ["color", "bg", "border"], "ui.ts", "S");
  m("Selector List/Board", "layoutSeg", "layoutSeg", ["bg"], "ui.ts", "S");
  m("Titulo de columna/grupo", "groupH3[0]", "groupH3[0]", ["color"], "Board.tsx", "S");
  m("Fila/tarjeta Jira", "qrow[0]", "qrow[0]", ["bg", "border"], "Board.tsx", "S");
  m("Fila/tarjeta Jira: clave", "qrowKey[0]", "qrowKey[0]", ["color"], "Board.tsx", "S");
  m("Fila/tarjeta Jira: resumen", "qrowTitle[0]", "qrowTitle[0]", ["color"], "Board.tsx", "S");
  m("Tarjeta/fila de sesion", "row[3]", "row[0]", ["bg", "border"], "Board.tsx", "S");
  m("Tarjeta/fila: nombre", "rowName[3]", "rowName[0]", ["color"], "Board.tsx", "S");
  m("Tarjeta/fila: subtitulo", "rowSub[3]", "rowSub[0]", ["color"], "Board.tsx", "S");
  m("Tarjeta/fila: estado Working", "rowStatus[3]", "rowStatus[0]", ["color"], "Board.tsx", "S");
  m("Tarjeta cerrada: Completed", "closedStatus[0]", "closedStatus[0]", ["color"], "Board.tsx", "S");
  m("Tarjeta cerrada: Failed", "closedStatus[2]", "closedStatus[2]", ["color"], "Board.tsx", "S");
  m("Inspector", "inspector", "inspector", ["bg", "border"], "Sidebar.tsx", "S");
  m("Inspector: titulo", "inspH2", "inspH2", ["color"], "Sidebar.tsx", "S");
  m("Inspector: eyebrow", "inspEyebrow[0]", "inspEyebrow[0]", ["color"], "primitives.tsx", "S");
  m("Inspector: valor de metrica", "inspMetricVal[0]", "inspMetricVal[1]", ["color"], "primitives.tsx", "S");
  m("Inspector: medidor pista", "inspMeter[0]", "inspMeter[0]", ["bg"], "primitives.tsx", "S");
  m("Inspector: medidor relleno", "inspMeterFill[0]", "inspMeterFill[0]", ["bg"], "primitives.tsx", "S");
}

// ---------------- Desktop 1440 ----------------
screen("Escritorio 1440x900 claro, Board y List", "board-1440-light", "Solo lo que cambia con el ancho.");
m("Inspector", "inspector", "inspector", ["w"], "Sidebar.tsx", "S");
m("Busqueda", "search", "search", ["w"], "Board.tsx", "S");
m("Rejilla de columnas", "boardGrid", "boardGrid", ["w", "display"], "Board.tsx", "M");
m("Columna Queued", "group[0]", "group[0]", ["w"], "Board.tsx", "S");
m("Columna Completed", "group[4]", "group[4]", ["w", "y"], "Board.tsx", "S");
man("Columnas a 1440", "5 columnas en una fila (161px)", "5 columnas en una fila (167px), sin corte", "match", "Board.tsx", "-");
m("Tarjeta de sesion", "row[3]", "row[0]", ["w", "h"], "Board.tsx", "S");
m("Titulo h1", "h1", "h1", ["font"], "Board.tsx", "S");
m("Fila de lista", "row[3]", "row[0]", ["h"], "Board.tsx", "M", { vState: "list-1440-light", aState: "list-1440-light" });
m("Lista: panel de grupo", "panel[1]", "panelNone", [], "Board.tsx", "M", { vState: "list-1440-light", aState: "list-1440-light" });

// ---------------- Mobile 390 ----------------
for (const th of ["light", "dark"]) {
  screen(`Movil 390x844 ${th === "light" ? "claro" : "oscuro"}`, `board-390-${th}`, "V4: el mismo board en ancho movil (List/Board se oculta). App: se toca Orchestrator 01 en la home movil.");
  if (th === "light") {
    m("Barra superior", "topbar", "mTop", ["h", "pad", "bg", "border"], "MobileTerminalChrome.tsx", "S");
    man("Barra superior: switch Terminal/Board", "dentro de la barra, segunda fila, ancho completo", "fila aparte debajo de la barra, centrado, con borde inferior propio", "diferencia", "App.tsx", "S");
    m("Switch Terminal/Board", "topSeg", "topSeg", ["w", "h", "radius"], "App.tsx", "S", { files: { radius: "ui.ts" } });
    m("Switch: boton Board", "topSegBtn[1]", "topSegBtn[1]", ["wh", "font"], "App.tsx", "S", { files: { font: "ui.ts" } });
    m("Boton atras", "topBackBtn", "mTopBtn[0]", ["wh", "icon"], "MobileTerminalChrome.tsx", "S");
    m("Titulo", "crumb", "mTopTitle", ["text", "font", "color"], "MobileTerminalChrome.tsx", "S");
    m("Boton Needs you con contador", "topNeedsBtn", "mTopNeedsNone", [], "MobileTerminalChrome.tsx", "S");
    m("Boton Settings (⚙)", "topSettingsBtn", "mTopSettingsNone", [], "MobileTerminalChrome.tsx", "S");
    m("Boton inspector/detalles", "topInspectorBtn", "mTopInspNone", [], "MobileTerminalChrome.tsx", "S");
    m("Boton ⋯", "topDemoBtn", "mTopBtn[2]", ["wh"], "MobileTerminalChrome.tsx", "S");
    man("Boton selector de instancias", "no existe", "existe (icono 16x16, 36x36)", "diferencia", "MobileTerminalChrome.tsx", "S");
    m("Contenido", "content", "scroll", ["pad"], "Board.tsx", "S");
    m("Titulo h1", "h1", "h1", ["font"], "Board.tsx", "S");
    m("Boton History", "headBtn[0]", "headBtn[0]", ["wh"], "ui.ts", "S");
    m("Boton Jira queue", "headBtn[1]", "headBtn[1]", [], "Board.tsx", "L");
    m("Atencion: fila", "attnRow[0]", "attnRow[0]", ["h", "pad", "display"], "NeedsYou.tsx", "S");
    m("Atencion: Respond", "attnBtn[0]", "attnBtn[0]", ["wh", "icon"], "NeedsYou.tsx", "S", { files: { wh: "ui.ts" } });
    m("Metricas (statline)", "statline", "statlineNone", [], "Board.tsx", "M");
    m("Busqueda", "search", "search", ["w", "h", "font"], "Board.tsx", "S", { files: { font: "ui.ts" } });
    man("Busqueda en movil", "fila propia, ancho completo (flex 1 1 100%)", "comparte fila con el select de estado (242px)", "diferencia", "Board.tsx", "S");
    m("Select Repository", "selRepo", "selRepoNone", [], "Board.tsx", "M");
    man("Selects en movil: alto", "min-height 42px", "39px", "diferencia", "Board.tsx", "S");
    man("Selector List/Board en movil", "oculto (desktop-only)", "visible (List/Board) y Board apila columnas", "diferencia", "Board.tsx", "S");
    m("Fila Jira", "qrow[0]", "qrow[0]", ["w", "h", "radius", "display"], "Board.tsx", "S");
    man("Fila Jira en movil: estado", "a la derecha de la fila", "debajo del resumen", "diferencia", "Board.tsx", "S");
    m("Tarjeta de sesion", "row[3]", "row[0]", ["w", "h", "radius", "pad"], "Board.tsx", "S");
    man("Tarjeta en movil: disposicion", "fila: nombre/subtitulo a la izquierda, estado y costo/tiempo a la derecha", "columna: nombre, repo, linea de estado", "diferencia", "Board.tsx", "S");
  } else {
    m("Barra superior", "topbar", "mTop", ["bg", "border"], "MobileTerminalChrome.tsx", "S");
    m("Titulo", "crumb", "mTopTitle", ["color"], "MobileTerminalChrome.tsx", "S");
    m("Switch Terminal/Board", "topSeg", "topSeg", ["bg"], "ui.ts", "S");
    man("Contenido: fondo efectivo", "bg #0b0b0c (heredado de .center)", "bg #0b0b0c (bg-app)", "match", "Board.tsx", "-");
    m("Atencion: lista", "attnList", "attnList", ["bg", "border"], "NeedsYou.tsx", "S");
    m("Tarjeta de sesion", "row[3]", "row[0]", ["bg", "border"], "Board.tsx", "S");
    m("Busqueda", "search", "search", ["bg", "border"], "ui.ts", "S");
  }
}

// ---------------- States ----------------
screen("Estado vacio: orquestador sin hijas ni tickets (1280 claro)", "empty-1280-light", "V4: se quitan las hijas, historial y cola de o1. App: fixture sin hijas, cola Jira vacia.");
m("Atencion vacia", "attnEmpty", "attnEmptyNone", [], "Board.tsx", "S");
man("Atencion vacia (valores V4)", "seccion visible con titulo \"Needs your attention 0\" y caja punteada: borde 1px dashed line2, radio 13px, padding 35px 18px, 13px/20.8 text2 centrado: \"You’re all caught up. No sessions need attention.\"", "la seccion no se dibuja", "diferencia", "Board.tsx", "S");
m("Queued vacio: \"No tickets\"", "emptyPanel[0]", "qNote[0]", ["text"], "Board.tsx", "S");
m("Queued vacio: caja", "emptyPanel[0]", "qNote[0]", ["h", "font", "border", "radius", "pad"], "Board.tsx", "S");
m("Columna vacia: \"No sessions\"", "emptyPanel[1]", "emptyPanel[1]", ["text", "fs", "color", "pad", "h"], "Board.tsx", "S");
man("Columna vacia: panel de fondo", "dentro del panel panel3 de la columna", "texto suelto sin panel", "diferencia", "Board.tsx", "S");
man("Activity vacia", "\"No recent events.\" (o eventos de otras hijas)", "no existe", "diferencia", "Board.tsx", "L");
man("Subtitulo con 0 hijas", "\"0 active child sessions · Live monitoring\"", "\"0 active · 0 working · 0 need you · 0 closed today\"", "diferencia", "Board.tsx", "S");
man("Completed vacio a 1280", "Completed today baja a 2a fila, visible", "columna cortada a la derecha (\"COMPLET\", \"No sessio\")", "diferencia", "Board.tsx", "M");

screen("Estado vacio, vista List (1280 claro)", "empty-list-1280-light");
m("Queued vacio: caja", "emptyPanel[0]", "qNote[0]", ["h", "border", "radius", "pad"], "Board.tsx", "S");
m("Grupo vacio: \"No sessions\"", "emptyPanel[1]", "emptyPanel[1]", ["text", "fs", "pad", "h"], "Board.tsx", "S");
man("Grupo vacio: panel", "panel blanco con borde line y radio 13px alrededor de \"No sessions\"", "texto suelto", "diferencia", "Board.tsx", "S");

screen("Sin coincidencias en la busqueda \"zzz\" (1280 claro)", "nomatch-1280-light");
man("Contador \"N active shown\"", "\"0 active shown\"", "no existe", "diferencia", "Board.tsx", "S");
man("Queued con busqueda sin coincidencias", "titulo \"Queued 3\" y caja \"No tickets\" (el contador no filtra)", "\"QUEUED · 0\" y \"No matching tickets\" (la app es mas coherente: no hacer ticket)", "diferencia", "Board.tsx", "-");
man("Boton para limpiar la busqueda", "no existe", "× nativo de input type=search", "diferencia", "Board.tsx", "S");
man("Columnas sin coincidencias", "\"No sessions\" en cada panel de columna", "\"No sessions\" texto suelto", "diferencia", "Board.tsx", "S");
man("Atencion no se filtra con la busqueda", "sigue mostrando las 3", "sigue mostrando las 3", "match", "Board.tsx", "-");

screen("Orquestador detenido (1280 claro)", "stopped-1280-light", "V4: `seed('offline')`. App: live-status del padre `{available:false, reason:'no-agent'}`.");
m("Aviso: caja", "notice", "notice", ["h", "bg", "border", "radius", "pad"], "Board.tsx", "S");
m("Aviso: titulo", "noticeTitle", "noticeTitle", ["text", "font", "color"], "Board.tsx", "S");
m("Aviso: texto", "noticeText", "noticeText", ["text", "font", "color", "margin"], "Board.tsx", "S");
m("Aviso: Restart", "noticeBtn[0]", "noticeBtn[0]", ["text", "bg", "color"], "Board.tsx", "S");
m("Aviso: Restart", "noticeBtn[0]", "noticeBtn[0]", ["wh", "font", "border", "pad"], "ui.ts", "S");
m("Aviso: Open terminal", "noticeBtn[1]", "noticeBtn[1]", [], "Board.tsx", "S");
m("Subtitulo", "subtitle", "subtitle", ["text"], "Board.tsx", "S");
man("Aviso: posicion", "despues de la cabecera y antes de la atencion", "despues de la cabecera y antes de la atencion", "match", "Board.tsx", "-");

screen("Agrupar por etapas (1280 claro)", "stages-1280-light", "V4: `filters.group='Stages'`. App: boton Stages.");
man("Columna Queued en modo etapas", "no se muestra", "se muestra (IMPLEMENTATION.md pide preservar la cola: no hacer ticket)", "diferencia", "boardModel.ts", "-");
man("Columnas de etapa", "Implement, Execute, No stage, Completed today", "Implement, Execute, No stage, Completed (mas Queued)", "diferencia", "boardModel.ts", "S");
man("Etapa en la tarjeta", "subtitulo \"… · api · Implement\"", "no se muestra", "diferencia", "boardModel.ts", "M");
man("Control de agrupacion", "select con \"Stages\" elegido", "segmentado Status/Stages con Stages activo", "diferencia", "Board.tsx", "S");
m("Titulo de columna de etapa", "groupH3[0]", "groupH3[1]", ["text", "font"], "Board.tsx", "S");

screen("Orquestador sin Jira (1280 claro)", "nojira-1280-light", "V4: Orchestrator 02 (sin Jira, 4 hijas). App: Orchestrator 01 sin jiraProjects.");
man("Boton Jira queue", "oculto", "no existe", "match", "Board.tsx", "-");
man("Columna Queued", "oculta", "oculta", "match", "boardModel.ts", "-");
man("Columnas que caben a 1280", "Waiting / Stalled, Working, Idle, Completed today en una fila", "Working, Waiting, Idle, Completed en una fila", "diferencia", "boardModel.ts", "S");
man("Tarjeta cerrada sin result", "\"● Closed\" gris", "\"Closed\" gris", "diferencia", "Board.tsx", "S");

// ---------------- Output ----------------
let id = 0;
const counts = [];
const out = [];
for (const s of screens) {
  const order = (r) => { const i = FILES.indexOf(r.file); return i === -1 ? 99 : i; };
  const rows = s.rows.map((r, i) => ({ ...r, i })).sort((a, b) => order(a) - order(b) || a.i - b.i);
  const tally = { match: 0, diferencia: 0, "decision de Carlos": 0, "fuera de alcance": 0 };
  out.push(`### ${s.title}\n`);
  if (s.note) out.push(`${s.note}\n`);
  out.push("| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |");
  out.push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const r of rows) {
    id += 1;
    tally[r.res] += 1;
    const cell = (v) => String(v).replace(/\|/g, "\\|").replace(/\n/g, " ");
    out.push(`| A-${String(id).padStart(3, "0")} | ${cell(r.el)} | ${cell(r.v4)} | ${cell(r.app)} | ${r.res} | ${path(r.file)} | ${r.size} |`);
  }
  out.push("");
  counts.push(`| ${s.title} | ${tally.match} | ${tally.diferencia} | ${tally["decision de Carlos"]} | ${tally["fuera de alcance"]} |`);
}
console.log("## Conteo por pantalla\n\n| Pantalla | Match | Diferencias | Decision de Carlos | Fuera de alcance |\n| --- | --- | --- | --- | --- |\n" + counts.join("\n") + "\n");
console.log(out.join("\n"));
