// Run by scripts/dev-service.sh before it starts the dev stack. Exit 0: the ports are free. Exit 1: some
// are held; it logged who holds them, alerted when due, and served the reason on :3001 for 10 s (the
// retry interval) so the page behind Caddy says why instead of the generic "Start it with".
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import {
  appendBuzonLine, describeHolder, findHolders, nextAlertState, renderHeldPage, type AlertState,
} from "./heldPort.js";

const [stateFile, ...portArguments] = process.argv.slice(2);
const ports = portArguments.map(Number);
const SERVER_PORT = 3001;
const RETRY_MS = 10_000;
const buzonPath = process.env.MI_BUZON ?? join(homedir(), "Desktop/Work/Orquestador/eventos/buzon-drvr.log");

const holders = ports.flatMap((port) => findHolders(port));
let previous: AlertState = { firstHeldAt: null, lastAlertAt: null };
try { previous = JSON.parse(readFileSync(stateFile, "utf8")) as AlertState; } catch { /* first run */ }
const { state, alert } = nextAlertState(previous, holders.length > 0, Date.now());
writeFileSync(stateFile, JSON.stringify(state));

if (holders.length === 0) process.exit(0);

const stamp = (): string => new Date().toISOString().slice(0, 19);
for (const holder of holders) console.log(`[${stamp()}] ${describeHolder(holder)}, not starting (will retry)`);
if (alert) {
  const text = `el dev service de MI no arranca: ${holders.map(describeHolder).join("; ")}`;
  if (!appendBuzonLine(buzonPath, text, new Date())) console.log(`[${stamp()}] alert skipped: ${buzonPath} has no folder`);
}

const heldPortSet = new Set(holders.map((holder) => holder.port));
if (heldPortSet.has(SERVER_PORT)) process.exit(1);
const page = createServer((_request, response) => {
  response.writeHead(503, { "content-type": "text/plain; charset=utf-8" }).end(renderHeldPage(holders));
});
page.on("error", () => process.exit(1));
page.listen(SERVER_PORT, "127.0.0.1", () => setTimeout(() => process.exit(1), RETRY_MS));
