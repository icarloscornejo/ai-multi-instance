import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import { dirname } from "node:path";

export interface PortHolder {
  port: number;
  pid: number;
  command: string;
  container: string | null;
}

export interface AlertState {
  firstHeldAt: number | null;
  lastAlertAt: number | null;
}

export const ALERT_AFTER_MS = 60_000;
export const ALERT_REPEAT_MS = 60 * 60_000;

/** Parses `lsof -Fpc` output: `p<pid>` lines each followed by a `c<command>` line. */
export function parseLsof(output: string): Array<{ pid: number; command: string }> {
  const holders: Array<{ pid: number; command: string }> = [];
  let pid: number | null = null;
  for (const line of output.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("c") && pid !== null && Number.isInteger(pid)) {
      holders.push({ pid, command: line.slice(1) });
      pid = null;
    }
  }
  return holders;
}

/** Parses `docker ps --format '{{.Names}}\t{{.Ports}}'`: the container publishing the port, if any. */
export function parseDockerPs(output: string, port: number): string | null {
  const published = new RegExp(`:${port}->`);
  for (const line of output.split("\n")) {
    const [name, ports] = line.split("\t");
    if (name && ports && published.test(ports)) return name;
  }
  return null;
}

export type Exec = (file: string, args: string[]) => string;

const realExec: Exec = (file, args) => {
  try {
    return execFileSync(file, args, { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return "";
  }
};

export function findHolders(port: number, exec: Exec = realExec): PortHolder[] {
  const listeners = parseLsof(exec("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpc"]));
  if (listeners.length === 0) return [];
  // Docker or OrbStack publish through their own helper process, so lsof alone does not name the container.
  const container = parseDockerPs(exec("docker", ["ps", "--format", "{{.Names}}\t{{.Ports}}"]), port);
  return listeners.map((listener) => ({ port, ...listener, container }));
}

export function describeHolder(holder: PortHolder): string {
  const container = holder.container ? `, container ${holder.container}` : "";
  return `port ${holder.port} is held by pid ${holder.pid} (${holder.command})${container}`;
}

/** The alert goes out once the port has been held for a minute, then at most hourly while it stays held. */
export function nextAlertState(state: AlertState, held: boolean, now: number): { state: AlertState; alert: boolean } {
  if (!held) return { state: { firstHeldAt: null, lastAlertAt: null }, alert: false };
  const firstHeldAt = state.firstHeldAt ?? now;
  const waitedLongEnough = now - firstHeldAt >= ALERT_AFTER_MS;
  const repeatDue = state.lastAlertAt === null || now - state.lastAlertAt >= ALERT_REPEAT_MS;
  const alert = waitedLongEnough && repeatDue;
  return { state: { firstHeldAt, lastAlertAt: alert ? now : state.lastAlertAt }, alert };
}

export function renderHeldPage(holders: PortHolder[]): string {
  const reasons = holders.map(describeHolder).join("\n");
  return `The dashboard's dev service is waiting: another process holds a port it needs.\n\n${reasons}\n\nStop that process and the dev service starts by itself within seconds.\n`;
}

/** One line `YYYY-MM-DD HH:MM MI ESPERA <text>` in KESTRA's buzon; skipped when its folder does not exist. */
export function appendBuzonLine(buzonPath: string, text: string, now: Date): boolean {
  if (!existsSync(dirname(buzonPath))) return false;
  const pad = (value: number): string => String(value).padStart(2, "0");
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  appendFileSync(buzonPath, `${stamp} MI ESPERA ${text}\n`);
  return true;
}
