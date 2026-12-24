// What conductors report about themselves and their children. Kept apart from the registry:
// it is replaced on every report and losing it costs one report.
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentStateEntry } from "./agentState";
import { actingOrchestrator, isPlainObject } from "./orchestrator";
import { loadState, writeStateFileAtomic } from "./store";
import type { ConductorToken, DashboardState, InstanceRecord, ReportedState } from "./types";

export const REPORTED_STATES: readonly ReportedState[] = [
  "your_turn", "orchestrator_silent", "unattended", "attention", "orchestrator_turn", "checking", "fixing",
  "waiting_answer", "paused", "closing", "merge_train", "testing", "delivered", "working",
];
export const REPORT_FRESH_MS = 5 * 60_000;
const MAX_REPORT_TEXT = 200;
// The states that still ask for the person, so they keep a stalled child's need.
const PERSON_STATES: readonly ReportedState[] = ["your_turn", "orchestrator_silent", "unattended", "attention"];

export interface ReportedOrchestrator {
  name: string;
  computer: string;
  sameComputer: boolean;
}

export interface ConductorReport {
  name: string;
  orchestrator: ReportedOrchestrator;
  children: Record<string, { state: ReportedState; text?: string }>;
}

export interface StoredConductorReport {
  conductorCreatedAt: string;
  receivedAt: string;
  report: ConductorReport;
}

export interface ReportedConductor {
  name: string;
  orchestrator: ReportedOrchestrator;
  children: string[];
  reportAgeMs: number;
}

export type BrowserAgentStates = Record<string, AgentStateEntry | ReportedConductor[]>;

// Why the object is not exactly the listed keys, or null. A trailing "?" marks an optional key.
function shapeError(value: unknown, what: string, keys: string[]): string | null {
  if (!isPlainObject(value)) return `${what} must be an object.`;
  const known: string[] = keys.map((key) => key.replace("?", ""));
  const unknown: string | undefined = Object.keys(value).find((key) => !known.includes(key));
  if (unknown !== undefined) return `${what} has an unknown key: ${unknown.slice(0, 40)}.`;
  const missing: string | undefined = keys.find((key) => !key.endsWith("?") && !Object.hasOwn(value, key));
  return missing === undefined ? null : `${what} needs ${missing}.`;
}

const isName = (value: unknown): boolean => typeof value === "string" && value.trim() !== "" && value.length <= MAX_REPORT_TEXT;

function reportError(raw: unknown): string | null {
  const top: string | null = shapeError(raw, "The report", ["name", "orchestrator", "children"]);
  if (top !== null) return top;
  const { name, orchestrator, children } = raw as Record<string, unknown>;
  if (typeof name !== "string") return "name must be text.";
  const shape: string | null = shapeError(orchestrator, "orchestrator", ["name", "computer", "sameComputer"]);
  if (shape !== null) return shape;
  const boss = orchestrator as Record<string, unknown>;
  for (const key of ["name", "computer"]) {
    if (!isName(boss[key])) return `orchestrator.${key} must be 1 to ${MAX_REPORT_TEXT} characters.`;
  }
  if (typeof boss.sameComputer !== "boolean") return "orchestrator.sameComputer must be true or false.";
  if (!isPlainObject(children)) return "children must be an object.";
  for (const [id, child] of Object.entries(children)) {
    const what = `Child ${id.slice(0, 40)}`;
    const childShape: string | null = shapeError(child, what, ["state", "text?"]);
    if (childShape !== null) return childShape;
    const { state, text } = child as Record<string, unknown>;
    if (!REPORTED_STATES.includes(state as ReportedState)) return `${what} has an unknown state.`;
    if (text !== undefined && (typeof text !== "string" || text.length > MAX_REPORT_TEXT)) return `${what}: text must be text of at most ${MAX_REPORT_TEXT} characters.`;
  }
  return null;
}

export function parseConductorReport(raw: unknown): ConductorReport | { error: string } {
  const error: string | null = reportError(raw);
  return error === null ? (raw as ConductorReport) : { error };
}

// ---- Storage --------------------------------------------------------------------------------

let reportsFile: string = fileURLToPath(new URL("../../data/conductor-reports.json", import.meta.url));
let memory: StoredConductorReport[] | null = null;
// Writes run one at a time, so none is lost.
let queue: Promise<unknown> = Promise.resolve();

export function _useConductorReportsFileForTests(filePath: string): void {
  reportsFile = path.resolve(filePath);
  memory = null;
  queue = Promise.resolve();
}

function isStored(value: unknown): value is StoredConductorReport {
  if (!isPlainObject(value)) return false;
  const { conductorCreatedAt, receivedAt, report } = value;
  return typeof conductorCreatedAt === "string" && typeof receivedAt === "string" && reportError(report) === null;
}

export async function readConductorReports(): Promise<StoredConductorReport[]> {
  if (memory !== null) return memory;
  let stored: StoredConductorReport[] = [];
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(reportsFile, "utf8"));
    if (!isPlainObject(parsed) || !Array.isArray(parsed.reports)) throw new Error("not a list of reports");
    stored = parsed.reports.filter(isStored);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error("[server] could not read the conductor reports, starting empty:", (error as Error).message);
    }
  }
  // A write may have finished while this was reading.
  memory ??= stored;
  return memory;
}

// Rewrites the file with the reports whose conductor still exists. The registry is read inside
// the queue, so a report in flight while its token is revoked cannot come back.
function rewrite(change: (kept: StoredConductorReport[], conductors: ConductorToken[]) => StoredConductorReport[] | null): Promise<boolean> {
  const run = async (): Promise<boolean> => {
    const current: StoredConductorReport[] = await readConductorReports();
    const conductors: ConductorToken[] = (await loadState()).conductors ?? [];
    const kept = current.filter((stored) => conductors.some((entry) => isReportOf(stored, entry)));
    const next: StoredConductorReport[] | null = change(kept, conductors);
    if (next === null) return false;
    await writeStateFileAtomic(reportsFile, JSON.stringify({ reports: next }, null, 2));
    memory = next;
    return true;
  };
  const result: Promise<boolean> = queue.then(run, run);
  queue = result.catch(() => undefined);
  return result;
}

const isReportOf = (stored: StoredConductorReport, entry: ConductorToken): boolean =>
  stored.report.name === entry.name && stored.conductorCreatedAt === entry.createdAt;

// False when the conductor's entry is gone by the time of the write.
export function saveConductorReport(entry: ConductorToken, report: ConductorReport, nowMs: number): Promise<boolean> {
  const stored: StoredConductorReport = { conductorCreatedAt: entry.createdAt, receivedAt: new Date(nowMs).toISOString(), report };
  return rewrite((kept, conductors) =>
    conductors.some((candidate) => isReportOf(stored, candidate)) ? [...kept.filter((one) => one.report.name !== entry.name), stored] : null
  );
}

export async function pruneConductorReports(): Promise<void> {
  await rewrite((kept) => kept);
}

// ---- What the browser sees ------------------------------------------------------------------

// A request MI sees on the screen, as opposed to one it only guesses.
const asksOnScreen = (entry: AgentStateEntry): boolean =>
  (entry.state === "waiting" && entry.wait !== "possible") || entry.childState === "blocked_by_dialog";

export function withConductorReports(
  state: DashboardState,
  reports: StoredConductorReport[],
  states: Record<string, AgentStateEntry>,
  nowMs: number
): BrowserAgentStates {
  const entries: Record<string, AgentStateEntry> = { ...states };
  const conductors: ReportedConductor[] = [];
  for (const entry of state.conductors ?? []) {
    const stored: StoredConductorReport | undefined = reports.find((one) => isReportOf(one, entry));
    if (stored === undefined) continue;
    const { orchestrator, children } = stored.report;
    const receivedMs: number = Date.parse(stored.receivedAt);
    const age: number = nowMs - receivedMs;
    const parentId: string = actingOrchestrator(state, entry).id;
    const own: InstanceRecord[] = state.instances.filter((instance) => instance.parentId === parentId);
    conductors.push({ name: entry.name, orchestrator, children: own.map((instance) => instance.id), reportAgeMs: age });
    if (!(age >= 0 && age <= REPORT_FRESH_MS)) continue;
    for (const instance of own) {
      const live: AgentStateEntry | undefined = entries[instance.id];
      const said = Object.hasOwn(children, instance.id) ? children[instance.id] : undefined;
      // A child created after the report only reuses the id of the one reported.
      if (live === undefined || said === undefined || Date.parse(instance.createdAt) > receivedMs) continue;
      if (said.state === "working" && asksOnScreen(live)) continue;
      let shown: AgentStateEntry = { ...live, reported: { ...said, orchestrator: orchestrator.name } };
      // Stalled is MI's guess, and the report knows better unless it also calls for the person.
      if (live.childState === "stalled" && !PERSON_STATES.includes(said.state)) {
        const { stalled: _stalled, needSince: _needSince, ...rest } = shown;
        shown = { ...rest, childState: "idle" };
      }
      entries[instance.id] = shown;
    }
  }
  return conductors.length === 0 ? entries : { ...entries, conductors };
}
