// Prints V4 vs app metrics for one state key, element by element. Usage: node diff.mjs list-1280-light [filter]
import { readFileSync } from "node:fs";
const DIR = "/Users/icarloscornejo/Desktop/mi-comparacion/detalle/A-scratch";
const v4 = JSON.parse(readFileSync(`${DIR}/v4m.json`, "utf8"));
const app = Object.fromEntries(readFileSync(`${DIR}/app-metrics2.jsonl`, "utf8").trim().split("\n").map((l) => { const o = JSON.parse(l); return [o.key, o.metrics]; }));
const [key, filter] = process.argv.slice(2);
const a = v4[key] ?? {}, b = app[key] ?? {};
const names = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((n) => !filter || new RegExp(filter).test(n));
const FIELDS = ["text", "x", "y", "w", "h", "font", "color", "bg", "border", "radius", "pad", "margin", "gap", "display", "grid", "shadow", "svgs", "placeholder"];
// A zero-width border reads the same whatever its style or color.
const norm = (f, v) => {
  if (f === "border" && typeof v === "string") return v.split(" | ").map((s) => (s.startsWith("0px") ? "0" : s)).join(" | ").replace(/^(.+?)( \| \1){3}$/, "$1");
  if (f === "shadow" && typeof v === "string") return v.replace(/rgba\(0, 0, 0, 0\) 0px 0px 0px 0px, /g, "");
  if (f === "font" && typeof v === "string") return v.replace(/ -apple-system$/, "");
  return v;
};
const SKIP = new Set((process.env.SKIP ?? "").split(",").filter(Boolean));
for (const n of names) {
  const x = a[n], y = b[n];
  if (!x && !y) continue;
  if (!x || !y) { console.log(`== ${n}: ${x ? "solo V4" : "solo APP"} :: ${JSON.stringify(x ?? y)}`); continue; }
  const lines = [];
  for (const f of FIELDS) {
    if (SKIP.has(f)) continue;
    const vx = norm(f, x[f]), vy = norm(f, y[f]);
    if (JSON.stringify(vx) !== JSON.stringify(vy)) lines.push(`   ${f}: V4 ${vx ?? "-"}  ||  APP ${vy ?? "-"}`);
  }
  console.log(`== ${n} [${x.text}]${lines.length ? "\n" + lines.join("\n") : " (igual)"}`);
}
