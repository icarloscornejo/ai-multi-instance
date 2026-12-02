import { readFileSync } from "node:fs";
const [v4key, appFile] = process.argv.slice(2);
const v4 = JSON.parse(readFileSync("v4.json", "utf8"))[v4key];
const app = JSON.parse(readFileSync(`app-json/${appFile}.json`, "utf8"));
const map = (list) => Object.fromEntries(list.map((e) => [e.label, e]));
const A = map(v4), B = map(app);
const keys = ["x","y","w","h","fs","fw","lh","ls","ff","color","bg","bd","bdl","bdr","bdb","radius","pad","gap","shadow","tt","icon","text","aria","display"];
const norm = (k, v) => { if (v === undefined) return v; v = String(v); if (k.startsWith("bd")) v = v.replace(/ (none|solid)/, "").replace(/^0px .*/, "0"); if (k === "ls" && v === "normal") v = "0px"; return v; };
for (const label of [...new Set([...Object.keys(A), ...Object.keys(B)])]) {
  const a = A[label], b = B[label];
  if (!a || !b || a.missing || b.missing) { console.log(`## ${label}: ${!a || a.missing ? "NO EN V4" : "NO EN APP"} :: ${(a && !a.missing ? a.text : b && b.text) ?? ""}`.slice(0, 300)); continue; }
  const diffs = keys.filter((k) => a[k] !== undefined && !(k === "lh" && a[k] === "normal") && norm(k, a[k]) !== norm(k, b[k])).map((k) => `${k}: ${a[k]} | ${b[k]}`);
  console.log(`## ${label}${diffs.length ? "" : " (igual)"}  ${diffs.join(" ;; ")}`);
}
