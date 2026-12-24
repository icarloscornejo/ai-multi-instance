// Codex has no state hook the dashboard can install without the person's trust, so its state is
// derived from the rollout the session watcher claimed. Whatever the rollout cannot prove is null:
// no state is better than a guessed one.
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import type { ParsedAgentStateFile } from "./agentState";
import { snapshotDirectory } from "./liveStatus";
import { readLines } from "./transcriptReader";

export interface CodexSnapshot {
  sessionId: string;
  sessionFile: string;
  paneJobPid: number;
}

interface RolloutMeta {
  id?: string;
  cwd?: string;
  source?: unknown;
}

interface RolloutFacts {
  meta: RolloutMeta;
  turn: { open: boolean; startedAt: string; changedAt: string } | null;
  approvalsOff: boolean;
  // Unanswered tool calls of the current turn, by call_id.
  pending: Map<string, { name: string; at: string }>;
  updatedAt: string;
  // Why the last turn failed, until the next one starts.
  error: string | null;
  limits: RateLimits | null;
}

interface RateWindow {
  used_percent?: number;
  resets_at?: number;
}
interface RateLimits {
  primary?: RateWindow | null;
  secondary?: RateWindow | null;
}

// Only an exhausted window says when the limit ends: a wrong early time is worse than none.
function resetTime(limits: RateLimits | null): number | undefined {
  const times: number[] = [limits?.primary, limits?.secondary].flatMap((window) =>
    (window?.used_percent ?? 0) >= 100 && typeof window?.resets_at === "number" ? [window.resets_at] : []
  );
  return times.length === 0 ? undefined : Math.max(...times);
}

// A call Codex rejects gets its output at once; only an older unanswered question is on screen.
const QUESTION_SETTLE_MS = 2_000;
// Same margin the session watcher gives a rollout when it picks one for a new process.
const CANDIDATE_MARGIN_MS = 2_000;
const MAX_CACHE_ENTRIES = 50;
const LISTING_TTL_MS = 1_000;

async function parseRollout(lines: AsyncIterable<string>): Promise<RolloutFacts> {
  const facts: RolloutFacts = { meta: {}, turn: null, approvalsOff: false, pending: new Map(), updatedAt: "", error: null, limits: null };
  for await (const line of lines) {
    let event: { timestamp?: unknown; type?: string; payload?: Record<string, unknown> };
    try {
      event = JSON.parse(line);
    } catch {
      continue; // blank, or the line Codex is still writing
    }
    const { timestamp, type, payload } = event ?? {};
    if (typeof timestamp !== "string" || Number.isNaN(Date.parse(timestamp)) || !payload) continue;
    facts.updatedAt = timestamp;
    if (type === "session_meta") facts.meta = payload as RolloutMeta;
    if (type === "turn_context") facts.approvalsOff = payload.approval_policy === "never";
    if (type === "event_msg" && payload.type === "task_started") {
      facts.turn = { open: true, startedAt: timestamp, changedAt: timestamp };
      facts.approvalsOff = false;
      facts.pending.clear();
      facts.error = null;
    }
    if (type === "event_msg" && payload.type === "token_count" && payload.rate_limits) {
      facts.limits = payload.rate_limits as RateLimits;
    }
    if (type === "event_msg" && payload.type === "task_complete" && payload.error) {
      const { codex_error_info: info } = payload.error as { codex_error_info?: unknown };
      facts.error = typeof info === "string" ? info : "error";
    }
    if (type === "event_msg" && (payload.type === "task_complete" || payload.type === "turn_aborted")) {
      facts.turn = { open: false, startedAt: facts.turn?.startedAt ?? timestamp, changedAt: timestamp };
      facts.pending.clear();
    }
    if (type !== "response_item" || typeof payload.call_id !== "string") continue;
    if (payload.type === "function_call" || payload.type === "custom_tool_call") {
      facts.pending.set(payload.call_id, { name: String(payload.name), at: timestamp });
    }
    if (payload.type === "function_call_output" || payload.type === "custom_tool_call_output") {
      facts.pending.delete(payload.call_id);
    }
  }
  return facts;
}

const factsCache: Map<string, RolloutFacts> = new Map();

async function readFacts(file: string): Promise<RolloutFacts> {
  const stats = await fs.stat(file);
  const key: string = `${file}:${stats.mtimeMs}:${stats.size}`;
  const cached: RolloutFacts | undefined = factsCache.get(key);
  if (cached !== undefined) return cached;
  const facts: RolloutFacts = await parseRollout(readLines(createReadStream(file)));
  if (factsCache.size >= MAX_CACHE_ENTRIES) factsCache.clear();
  factsCache.set(key, facts);
  return facts;
}

// One walk of the sessions tree serves every Codex instance of a poll.
const listings: Map<string, { at: number; files: Promise<{ file: string; mtimeMs: number }[]> }> = new Map();

function listRollouts(sessionsRoot: string): Promise<{ file: string; mtimeMs: number }[]> {
  const cached = listings.get(sessionsRoot);
  if (cached !== undefined && Date.now() - cached.at < LISTING_TTL_MS) return cached.files;
  const files = fs.readdir(sessionsRoot, { recursive: true }).then((names) =>
    Promise.all(
      names
        .filter((name) => name.endsWith(".jsonl"))
        .map(async (name) => {
          const file: string = path.join(sessionsRoot, name);
          return { file, mtimeMs: (await fs.stat(file)).mtimeMs };
        })
    )
  );
  listings.set(sessionsRoot, { at: Date.now(), files });
  return files;
}

export async function readMeta(file: string): Promise<RolloutMeta> {
  const handle = await fs.open(file, "r");
  try {
    const buffer = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return (JSON.parse(buffer.toString("utf8", 0, bytesRead).split("\n", 1)[0]) as { payload?: RolloutMeta }).payload ?? {};
  } finally {
    await handle.close();
  }
}

// The watcher claims one rollout by folder and time and then exits. Any other interactive rollout of
// the same folder written since this process started (a second Codex, /new, a resume inside the TUI)
// means the claim no longer proves which thread the pane runs.
async function hasOtherCandidate(sessionFile: string, cwd: string | undefined, startedAtMs: number): Promise<boolean> {
  // <root>/YYYY/MM/DD/<file>
  const files = await listRollouts(path.resolve(sessionFile, "../../../.."));
  for (const { file, mtimeMs } of files) {
    if (file === path.resolve(sessionFile) || mtimeMs < startedAtMs - CANDIDATE_MARGIN_MS) continue;
    // A first line that cannot be read could be anyone's, so it counts.
    const meta: RolloutMeta | null = await readMeta(file).catch(() => null);
    if (meta === null || (meta.source === "cli" && meta.cwd === cwd)) return true;
  }
  return false;
}

// Does this rollout still prove which thread the process that started at startedAtMs runs? Throws
// when the rollout cannot be read, so the caller can tell that apart from a "no".
export async function codexClaimHolds(sessionFile: string, sessionId: string, startedAtMs: number): Promise<boolean> {
  const meta: RolloutMeta = await readMeta(sessionFile);
  if (meta.source !== "cli" || meta.id !== sessionId) return false;
  return !(await hasOtherCandidate(sessionFile, meta.cwd, startedAtMs));
}

export async function readCodexSnapshot(
  instanceId: string,
  directory: string = snapshotDirectory()
): Promise<CodexSnapshot | null> {
  try {
    const { provider, sessionId, sessionFile, paneJobPid } = JSON.parse(
      await fs.readFile(path.join(directory, `${instanceId}.json`), "utf8")
    ) as Record<string, unknown>;
    if (provider !== "codex" || typeof sessionId !== "string") return null;
    if (typeof sessionFile !== "string" || !Number.isInteger(paneJobPid)) return null;
    return { sessionId, sessionFile, paneJobPid: paneJobPid as number };
  } catch {
    // No snapshot is the normal case, and a half-written one is read again on the next poll.
    return null;
  }
}

// When the last turn of this rollout started, null before the first one. Read from the claimed
// rollout alone, so a second Codex in the folder does not hide it.
export async function codexTurnStartedAt(snapshot: CodexSnapshot): Promise<number | null> {
  try {
    const { turn } = await readFacts(snapshot.sessionFile);
    return turn === null ? null : Date.parse(turn.startedAt);
  } catch {
    return null;
  }
}

// startedAtMs is when the Codex process now in the pane started. limitResetsAt comes along for a
// limit only the screen shows.
export async function readCodexState(
  snapshot: CodexSnapshot,
  startedAtMs: number,
  nowMs: number
): Promise<(ParsedAgentStateFile & { limitResetsAt?: number }) | null> {
  try {
    const { meta, turn, approvalsOff, pending, updatedAt, error, limits } = await readFacts(snapshot.sessionFile);
    if (meta.source !== "cli" || meta.id !== snapshot.sessionId || turn === null) return null;
    if (await hasOtherCandidate(snapshot.sessionFile, meta.cwd, startedAtMs)) return null;
    const base = { paneJobPid: snapshot.paneJobPid, sessionId: snapshot.sessionId, updatedAt };
    if (!turn.open) {
      // A resumed session is idle since this process opened it, not since the old turn ended.
      const since: string = new Date(Math.max(Date.parse(turn.changedAt), startedAtMs)).toISOString();
      const resetsAt: number | undefined = resetTime(limits);
      const failure = error === null ? undefined : error === "usage_limit_exceeded"
        ? { type: "rate_limit", ...(resetsAt !== undefined && { resetsAt: resetsAt as unknown as string }) }
        : { type: error };
      return {
        ...base,
        state: "idle",
        since,
        turnStartedAt: turn.startedAt,
        ...(failure !== undefined && { failure }),
        ...(resetsAt !== undefined && { limitResetsAt: resetsAt }),
      };
    }
    // A turn left open by an earlier process says nothing about this one.
    if (Date.parse(updatedAt) < startedAtMs) return null;
    const question = [...pending.values()].find((call) => call.name === "request_user_input");
    if (question !== undefined) {
      return nowMs - Date.parse(question.at) < QUESTION_SETTLE_MS ? null : { ...base, state: "waiting", since: question.at };
    }
    // An approval prompt is not recorded: a pending call may be running or waiting for the person.
    if (pending.size > 0 && !approvalsOff) return null;
    return { ...base, state: "working", since: turn.startedAt };
  } catch (error) {
    console.error(`[server] could not derive the Codex state of ${snapshot.sessionId}: ${(error as Error).message}`);
    return null;
  }
}
