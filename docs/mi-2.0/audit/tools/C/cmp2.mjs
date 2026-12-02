// Per element: which measured properties match (within 1px) and which differ.
import { readFileSync } from "node:fs";
const [v4key, appFile] = process.argv.slice(2);
const v4 = JSON.parse(readFileSync("v4.json", "utf8"))[v4key];
const app = JSON.parse(readFileSync(`app-json/${appFile}.json`, "utf8"));
const map = (list) => Object.fromEntries(list.map((e) => [e.label, e]));
const A = map(v4), B = map(app);
const keys = ["x", "y", "w", "h", "fs", "fw", "ls", "color", "bg", "bd", "radius", "pad", "gap", "shadow", "icon", "text"];
const norm = (k, v) => { v = String(v); if (k === "bd") v = v.replace(/ (none|solid)/, "").replace(/^0px .*/, "0"); if (k === "ls" && v === "normal") v = "0px"; if (k === "shadow") v = v.startsWith("rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0)") ? "none?" : v; return v; };
const same = (k, a, b) => ["x", "y", "w", "h"].includes(k) ? Math.abs(Number(a) - Number(b)) <= 1 : norm(k, a) === norm(k, b);
for (const label of Object.keys(A)) {
  const a = A[label], b = B[label];
  if (!b || b.missing || a.missing || a.x === undefined) continue;
  const eq = keys.filter((k) => a[k] !== undefined && same(k, a[k], b[k])).map((k) => `${k}=${a[k]}`);
  const df = keys.filter((k) => a[k] !== undefined && !same(k, a[k], b[k])).length;
  console.log(`${label}: MATCH ${eq.join(" ; ")}  [${df} dif]`);
}
