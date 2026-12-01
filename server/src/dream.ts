import { execFileSync, spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { claudeProjectDirName } from "./agentFallback";

export class DreamError extends Error {
  constructor(message: string, readonly exitCode: number = 1) {
    super(message);
  }
}

// Closed vocabulary: the only words a model can contribute to anything the script writes.
export const CATEGORIES = ["test-gap", "error-handling", "security", "performance", "scope-creep", "ambiguity", "edge-case", "data-contract", "docs", "tooling", "process", "other"] as const;
const LABELS = ["transcripts read", "transcripts skipped over budget", "instances", "server log errors", "analyzer replies ok", "analyzer replies dropped", "findings kept", "quarantined", "calls", "calls without cost", "cost usd"];
const DATE_RE = "\\d{4}-\\d{2}-\\d{2}";
const LINE_RE = { report: new RegExp(`^(# Dream ${DATE_RE}|- (${LABELS.join("|")}): \\d+(\\.\\d+)?|)$`) };
const MAX_COST = 1e9;
const DIGEST_LIMIT = 20000;
const CALL_TIMEOUT_MS = 600000;
const REQUIRED_FLAGS = ["--tools", "--safe-mode", "--effort", "--no-session-persistence", "--permission-mode"];

export function isAllowedLine(kind: keyof typeof LINE_RE, line: string): boolean {
  return LINE_RE[kind].test(line);
}

export interface DreamOptions {
  date: string;
  repo: string;
  dataDir: string;
  projectsDir: string;
  claudeBin?: string;
  managedSettingsDir?: string;
  analyzerModel?: string;
  effort?: string;
  maxCalls?: number;
  dryRun?: boolean;
}

export interface DreamOutcome {
  status: "dry-run" | "exists" | "no-units" | "no-findings" | "reported";
  calls: number;
  costUsd: number;
  units: number;
  skippedOverBudget: number;
  droppedReplies: number;
  // Per category: sessions that showed it, and sessions where work was really undone.
  tally: Map<string, { sessions: number; reverts: number }>;
}

interface DayWindow {
  startMs: number;
  endMs: number;
}

export function localDayWindow(date: string): DayWindow {
  const [year, month, day] = date.split("-").map(Number);
  return { startMs: new Date(year, month - 1, day).getTime(), endMs: new Date(year, month - 1, day + 1).getTime() };
}

function isRealDate(date: string): boolean {
  const [year, month, day] = date.split("-").map(Number);
  const parsed = new Date(year, month - 1, day);
  return new RegExp(`^${DATE_RE}$`).test(date) && parsed.getFullYear() === year && parsed.getMonth() === month - 1 && parsed.getDate() === day;
}

export function collectLocations(state: unknown): string[] {
  const record = (state ?? {}) as { config?: { locations?: unknown }; instances?: unknown; sessionsByKey?: unknown };
  const found = new Set<string>();
  const add = (value: unknown): void => {
    const trimmed: string = typeof value === "string" ? value.replace(/\/+$/, "") : "";
    if (trimmed.startsWith("/") && trimmed !== "/unset") {
      found.add(trimmed);
    }
  };
  const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  asArray(record.config?.locations).forEach(add);
  asArray(record.instances).forEach((instance) => add((instance as { locationPath?: unknown } | null)?.locationPath));
  // Worktree instances closed before the run only survive as keys "<provider>::<path>::<label>".
  for (const key of Object.keys((record.sessionsByKey as object) ?? {})) {
    const end: number = key.lastIndexOf("::");
    if (key.startsWith("claude::") && end > 8) {
      add(key.slice(8, end));
    }
  }
  return [...found];
}

// Candidates by mtime only; whether a file has events on the day is decided by its digest.
async function selectTranscripts(locations: string[], projectsDir: string, window: DayWindow): Promise<string[]> {
  const realProjects: string = await fs.realpath(projectsDir).catch(() => "");
  const files: string[] = [];
  for (const name of [...new Set(locations.map(claudeProjectDirName))].sort()) {
    const folder: string = path.join(realProjects, name);
    const info = realProjects ? await fs.lstat(folder).catch(() => null) : null;
    if (!info?.isDirectory()) {
      continue;
    }
    for (const entry of (await fs.readdir(folder)).sort()) {
      const stat = entry.endsWith(".jsonl") ? await fs.lstat(path.join(folder, entry)) : null;
      if (stat?.isFile() && stat.mtimeMs >= window.startMs) {
        files.push(path.join(folder, entry));
      }
    }
  }
  return files;
}

export function buildDigest(text: string, window: DayWindow): { digest: string; hasRevert: boolean; eventCount: number } {
  const lines: string[] = [];
  const toolNames = new Map<string, string>();
  let hasRevert = false;
  let eventCount = 0;
  for (const raw of text.split("\n")) {
    let event: any;
    try {
      event = JSON.parse(raw);
    } catch {
      continue;
    }
    const at: number = Date.parse(event?.timestamp);
    if (event?.isSidechain || !(at >= window.startMs && at < window.endMs)) {
      continue;
    }
    eventCount += 1;
    const content: unknown = event.message?.content;
    const blocks: any[] = Array.isArray(content) ? content : typeof content === "string" ? [{ type: "text", text: content }] : [];
    for (const block of blocks) {
      if (event.type === "assistant" && block.type === "tool_use") {
        toolNames.set(block.id, block.name);
        if (block.name === "Bash" && /\bgit\s+(revert|reset\s+--hard|checkout\s+--|restore|stash\s+drop)\b/.test(String(block.input?.command))) {
          hasRevert = true;
          lines.push("REVERT");
        }
      } else if (event.type === "user" && block.type === "text") {
        lines.push(`U: ${String(block.text).slice(0, 240)}`);
      } else if (event.type === "user" && block.type === "tool_result" && block.is_error === true) {
        lines.push(`ERR ${toolNames.get(block.tool_use_id) ?? "unknown"}`);
      }
    }
  }
  return { digest: lines.join("\n").slice(0, DIGEST_LIMIT), hasRevert, eventCount };
}

export function countServerLogErrors(text: string, window: DayWindow): number {
  return text.split("\n").filter((line) => {
    const match = /^\[(\d{4}-\d{2}-\d{2}T[^\]]+Z)\] ERROR /.exec(line);
    const at: number = match ? Date.parse(match[1]) : NaN;
    return at >= window.startMs && at < window.endMs;
  }).length;
}

export function buildClaudeArgs(model: string, effort: string): string[] {
  return ["-p", "--model", model, "--effort", effort, "--tools", "", "--safe-mode", "--no-session-persistence", "--output-format", "json", "--permission-mode", "dontAsk"];
}

function runProcess(bin: string, args: string[], input: string, cwd: string): Promise<{ code: number | null; stdout: string }> {
  // USER and LOGNAME stay: without them claude cannot find its login in the macOS keychain.
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, USER: process.env.USER, LOGNAME: process.env.LOGNAME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd, env, timeout: CALL_TIMEOUT_MS, stdio: ["pipe", "pipe", "ignore"] });
    let stdout = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stdin.on("error", () => undefined);
    child.on("error", () => reject(new DreamError("claude could not be started")));
    child.on("close", (code) => resolve({ code, stdout }));
    child.stdin.end(input);
  });
}

function parseJson(text: string): any {
  try {
    return JSON.parse(text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/, "$1"));
  } catch {
    return null;
  }
}

function renderReport(date: string, figures: Record<string, number>): string {
  const lines: string[] = [`# Dream ${date}`, "", ...LABELS.map((label) => `- ${label}: ${label === "cost usd" ? (figures[label] ?? 0).toFixed(4) : Math.trunc(figures[label] ?? 0)}`)];
  const text: string = lines.join("\n") + "\n";
  if (!lines.every((line) => isAllowedLine("report", line))) {
    throw new DreamError("generated report failed the privacy gate");
  }
  return text;
}

function gitSucceeds(repo: string, args: string[]): boolean {
  try {
    execFileSync("git", ["-C", repo, ...args], { stdio: "ignore", env: { PATH: process.env.PATH, HOME: process.env.HOME } });
    return true;
  } catch {
    return false;
  }
}

// Local-only files: refuse links and tracked or unignored targets inside the repo before touching them.
async function privateWrite(options: DreamOptions, name: string, content: string, append: boolean): Promise<void> {
  await fs.mkdir(options.dataDir, { recursive: true });
  const directory: string = path.join(await fs.realpath(options.dataDir), "dreams");
  const info = await fs.lstat(directory).catch(() => null);
  if (info && (!info.isDirectory() || info.isSymbolicLink())) {
    throw new DreamError("dreams dir is not a plain directory");
  }
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  await fs.chmod(directory, 0o700);
  const target: string = path.join(directory, name);
  const existing = await fs.lstat(target).catch(() => null);
  if (existing && (!existing.isFile() || existing.isSymbolicLink() || existing.nlink !== 1)) {
    throw new DreamError("local target is not a plain file");
  }
  const top: string = await fs.realpath(execFileSync("git", ["-C", options.repo, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim());
  if (directory.startsWith(top + path.sep) && (!gitSucceeds(options.repo, ["check-ignore", "-q", target]) || gitSucceeds(options.repo, ["ls-files", "--error-unmatch", target]))) {
    throw new DreamError("local target is inside the repo and not ignored");
  }
  if (append) {
    await fs.appendFile(target, content, { mode: 0o600 });
  } else {
    const temporary: string = `${target}.tmp-${process.pid}`;
    await fs.writeFile(temporary, content, { flag: "wx", mode: 0o600 });
    await fs.rename(temporary, target);
  }
  await fs.chmod(target, 0o600);
}

export async function runDream(options: DreamOptions): Promise<DreamOutcome> {
  const { date } = options;
  const maxCalls: number = options.maxCalls ?? 12;
  if (!isRealDate(date) || !Number.isInteger(maxCalls) || maxCalls < 2) {
    throw new DreamError("invalid --date or --max-calls", 2);
  }
  const window: DayWindow = localDayWindow(date);
  const outcome: DreamOutcome = { status: "no-units", calls: 0, costUsd: 0, units: 0, skippedOverBudget: 0, droppedReplies: 0, tally: new Map() };
  if (await fs.lstat(path.join(options.dataDir, "dreams", `${date}.md`)).then(() => true, () => false)) {
    return { ...outcome, status: "exists" };
  }
  const state: unknown = await fs.readFile(path.join(options.dataDir, "instances.json"), "utf8").then((text) => parseJson(text), () => null);
  const locations: string[] = collectLocations(state);
  const units: Array<{ digest: string; hasRevert: boolean }> = [];
  for (const file of await selectTranscripts(locations, options.projectsDir, window)) {
    const found = buildDigest(await fs.readFile(file, "utf8"), window);
    if (found.eventCount > 0) {
      units.push(found);
    }
  }
  outcome.skippedOverBudget = Math.max(0, units.length - (maxCalls - 1));
  units.length -= outcome.skippedOverBudget;
  outcome.units = units.length;
  if (options.dryRun) {
    return { ...outcome, status: "dry-run" };
  }
  let logErrors = 0;
  for (const name of ["server.log", "server-dev.log"]) {
    logErrors += countServerLogErrors(await fs.readFile(path.join(options.dataDir, name), "utf8").catch(() => ""), window);
  }
  const figures: Record<string, number> = { "transcripts read": units.length, "transcripts skipped over budget": outcome.skippedOverBudget, instances: locations.length, "server log errors": logErrors };
  const finish = async (status: DreamOutcome["status"]): Promise<DreamOutcome> => {
    Object.assign(figures, { calls: outcome.calls, "cost usd": outcome.costUsd, "analyzer replies dropped": outcome.droppedReplies });
    await privateWrite(options, `${date}.md`, renderReport(date, figures), false);
    return { ...outcome, status };
  };
  if (units.length === 0) {
    return finish("no-units");
  }

  const managed: string = options.managedSettingsDir ?? "/Library/Application Support/ClaudeCode";
  const present: boolean[] = await Promise.all(["managed-settings.json", "managed-settings.d"].map((name) => fs.stat(path.join(managed, name)).then(() => true, () => false)));
  if (present.some(Boolean)) {
    throw new DreamError("managed Claude policy is present, refusing to send transcripts");
  }
  const claudeBin: string = options.claudeBin ?? "claude";
  const workDirectory: string = await fs.mkdtemp(path.join(os.tmpdir(), "dream-cwd-"));
  try {
    const help = await runProcess(claudeBin, ["--help"], "", workDirectory);
    if (!REQUIRED_FLAGS.every((flag) => help.stdout.includes(flag))) {
      throw new DreamError("claude CLI lacks a required flag");
    }
    let quarantined = 0;
    const quarantine = async (reason: string, raw: unknown): Promise<void> => {
      quarantined += 1;
      await privateWrite(options, "quarantine.txt", `${date}\t${reason}\t${JSON.stringify(raw).slice(0, 2000)}\n`, true);
    };
    let withoutCost = 0;
    let repliesOk = 0;
    for (const unit of units) {
      outcome.calls += 1;
      const prompt = `Classify the problems seen in this coding session digest. Reply with JSON only: {"findings":[{"category":"<one of ${CATEGORIES.join(", ")}>","revert":<true if work was undone>}]}\n\n${unit.digest}`;
      const { code, stdout } = await runProcess(claudeBin, buildClaudeArgs(options.analyzerModel ?? "haiku", options.effort ?? "low"), prompt, workDirectory);
      const reply = parseJson(stdout);
      if (code !== 0 || !reply || reply.is_error === true) {
        await quarantine("fatal call", stdout);
        throw new DreamError("claude call failed");
      }
      const cost: unknown = reply.total_cost_usd;
      const costValid: boolean = typeof cost === "number" && cost >= 0 && cost <= MAX_COST && outcome.costUsd + cost <= MAX_COST;
      if (cost === undefined) {
        withoutCost += 1;
      } else if (costValid) {
        outcome.costUsd += cost as number;
      }
      const parsed = (cost === undefined || costValid) && typeof reply.result === "string" ? parseJson(reply.result) : null;
      if (!Array.isArray(parsed?.findings)) {
        outcome.droppedReplies += 1;
        await quarantine("analyzer reply", reply.result);
        continue;
      }
      repliesOk += 1;
      const seen = new Map<string, boolean>();
      for (const finding of parsed.findings.slice(0, 20)) {
        if ((CATEGORIES as readonly string[]).includes(finding?.category) && typeof finding.revert === "boolean") {
          seen.set(finding.category, (seen.get(finding.category) ?? false) || (finding.revert && unit.hasRevert));
        } else {
          await quarantine("analyzer finding", finding);
        }
      }
      for (const [category, revert] of seen) {
        const counts = outcome.tally.get(category) ?? { sessions: 0, reverts: 0 };
        outcome.tally.set(category, { sessions: counts.sessions + 1, reverts: counts.reverts + (revert ? 1 : 0) });
      }
    }
    Object.assign(figures, { "analyzer replies ok": repliesOk, "findings kept": [...outcome.tally.values()].reduce((sum, counts) => sum + counts.sessions, 0), "calls without cost": withoutCost, quarantined });
    return await finish(outcome.tally.size === 0 ? "no-findings" : "reported");
  } finally {
    await fs.rm(workDirectory, { recursive: true, force: true });
  }
}

// CLI: scripts/dream.sh passes its arguments straight through.
async function main(): Promise<void> {
  const root: string = path.resolve(import.meta.dirname, "../..");
  const { values } = parseArgs({
    options: { date: { type: "string" }, repo: { type: "string" }, "data-dir": { type: "string" }, "projects-dir": { type: "string" }, "claude-bin": { type: "string" }, "analyzer-model": { type: "string" }, effort: { type: "string" }, "max-calls": { type: "string" }, "dry-run": { type: "boolean" } },
  });
  const yesterday = new Date(Date.now() - 24 * 3600 * 1000);
  const pad = (value: number): string => String(value).padStart(2, "0");
  if (values["analyzer-model"] !== undefined && !/^[A-Za-z0-9._-]{1,60}$/.test(values["analyzer-model"])) {
    throw new DreamError("invalid model id", 2);
  }
  if (values.effort !== undefined && !["low", "medium", "high", "xhigh", "max"].includes(values.effort)) {
    throw new DreamError("invalid effort", 2);
  }
  const outcome = await runDream({
    date: values.date ?? `${yesterday.getFullYear()}-${pad(yesterday.getMonth() + 1)}-${pad(yesterday.getDate())}`,
    repo: values.repo ?? root,
    dataDir: values["data-dir"] ?? path.join(root, "data"),
    projectsDir: values["projects-dir"] ?? path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), ".claude"), "projects"),
    claudeBin: values["claude-bin"],
    analyzerModel: values["analyzer-model"],
    effort: values.effort,
    maxCalls: values["max-calls"] === undefined ? undefined : Number(values["max-calls"]),
    dryRun: values["dry-run"],
  });
  console.log(`dream ${outcome.status}: ${outcome.units} transcripts, ${outcome.calls} calls, cost ${outcome.costUsd.toFixed(4)} usd`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof DreamError ? `dream: ${error.message}` : "dream: unexpected failure");
    process.exit(error instanceof DreamError ? error.exitCode : 1);
  });
}
