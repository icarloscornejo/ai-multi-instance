import { promises as fs } from "node:fs";
import path from "node:path";
import { agentScreen, type AgentScreen } from "./agentScreen";
import { parseDelivery, type Delivery } from "./childDelivery";
import { readCodexState, type CodexSnapshot } from "./codexState";
import { snapshotDirectory } from "./liveStatus";
import { dialogTitle } from "./dialogScreen";
import { findPaneAgent, type PaneAgent } from "./paneAgent";
import { hasBackgroundFooter } from "./paneBackground";
import { claudeScreen, looksBusy } from "./restartCommand";
import type { AgentProvider, InstanceRecord, ReportedChild } from "./types";

export type AgentState = "waiting" | "working" | "idle";

export interface ParsedAgentStateFile {
  state: AgentState;
  paneJobPid: number;
  // Optional so hand-built fixtures stay valid; the parser always sets it.
  sessionId?: string | null;
  updatedAt: string;
  // When this state began. Files written before the hook recorded it fall back to updatedAt.
  since?: string;
  turnStartedAt?: string;
  // The marker the agent ended its last turn with.
  delivery?: Delivery;
  // Only on a wait that came from a Notification.
  notification?: string;
  // The last turn died on an API error.
  failure?: { type: string; resetsAt?: string };
  // Ids of the subagents and background shells the hooks saw start and not end.
  background?: string[];
  // Epoch ms of the last prompt that was not the harness talking to itself.
  promptedAt?: number;
  // Epoch seconds, from agy's quota: when an exhausted limit comes back.
  limitResetsAt?: number;
}

// pending: something proves a request is open. possible: the agent said so, nothing confirms it still is.
export type WaitEvidence = "pending" | "possible";

export type ChildState =
  | "waiting" | "working" | "delivered" | "background" | "stalled" | "idle"
  | "limited" | "error" | "blocked_by_dialog" | "ended" | "unknown";

// "unknown": the look failed, which says nothing about whether an agent runs.
export type AgentPresence = "none" | "running" | "unknown";

export interface AgentStateEntry {
  state: AgentState;
  updatedAt: string;
  // Only on a working entry: which turn is running, so a stop can name the one the person saw.
  turnStartedAt?: string;
  // Present when the session needs the person: since when it waits, or when a stalled child
  // crossed its parent's threshold. The raw state of a stalled child stays idle.
  needSince?: string;
  // Only on a waiting entry whose evidence was looked at.
  wait?: WaitEvidence;
  // Only ever true; left out otherwise.
  stalled?: true;
  // Only for a child resolved together with its orchestrator.
  childState?: ChildState;
  deliveredAt?: string;
  agent?: AgentPresence;
  // Only on limited, when the hook got one.
  resetsAt?: string | number;
  // Only on blocked_by_dialog: the first line of the dialog.
  dialog?: string;
  endReason?: string;
  // Only for the browser, while the child's conductor has a fresh report on it.
  reported?: ReportedChild;
}

export interface AgentStateDeps {
  readState: (instanceId: string) => Promise<string | null>;
  findAgent: (instance: InstanceRecord) => Promise<PaneAgent>;
  // Left out by callers that type into the pane, which must only ever see Claude's state.
  readCodexSnapshot?: (instanceId: string) => Promise<CodexSnapshot | null>;
  // Both only asked about idle children.
  readPaneBackground?: (instance: InstanceRecord) => Promise<boolean>;
  readDelivery?: (instance: InstanceRecord, sinceMs: number) => Promise<Delivery | null>;
  // The visible screen of the agent's pane, asked about a waiting Claude and about children that
  // are not working. Without it the hook's wait stands as it is and no dialog is seen.
  readScreen?: (instance: InstanceRecord) => Promise<string>;
  // The same with its escapes, asked about Codex children. A dependency of its own, so nobody can
  // pass the plain capture by mistake.
  readRawScreen?: (instance: InstanceRecord) => Promise<string>;
}

const AGENT_STATES: readonly string[] = ["waiting", "working", "idle"];
const WAIT_NOTIFICATIONS: readonly string[] = ["permission_prompt", "elicitation_dialog", "agent_needs_input"];
// The hook can report a request before Claude has drawn its dialog.
const DIALOG_DRAW_MS = 2_000;

// The file is written by a hook script outside our control, so every read re-validates it
// against the closed values instead of trusting what the writer was supposed to produce.
export function parseAgentStateFile(raw: string): ParsedAgentStateFile | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const { state, paneJobPid, updatedAt, sessionId, since, turnStartedAt, delivery, notification, failure, background, promptedAt, limitResetsAt } =
    parsed as Record<string, unknown>;
  const { type: failureType, resetsAt } = (failure ?? {}) as Record<string, unknown>;
  const ids: string[] = Array.isArray(background) ? background.filter((id): id is string => typeof id === "string") : [];
  const { key, sha, deliveredAt } = (delivery ?? {}) as Record<string, unknown>;
  const delivered: Delivery | null = parseDelivery(key, sha, deliveredAt);
  if (typeof state !== "string" || !AGENT_STATES.includes(state)) return null;
  if (typeof paneJobPid !== "number" || !Number.isFinite(paneJobPid)) return null;
  if (typeof updatedAt !== "string" || Number.isNaN(Date.parse(updatedAt))) return null;
  return {
    state: state as AgentState,
    paneJobPid,
    sessionId: typeof sessionId === "string" ? sessionId : null,
    updatedAt,
    since: typeof since === "string" && !Number.isNaN(Date.parse(since)) ? since : updatedAt,
    ...(typeof turnStartedAt === "string" && !Number.isNaN(Date.parse(turnStartedAt)) && { turnStartedAt }),
    ...(delivered !== null && { delivery: delivered }),
    ...(typeof notification === "string" && WAIT_NOTIFICATIONS.includes(notification) && { notification }),
    ...(typeof failureType === "string" && {
      failure: {
        type: failureType,
        ...((typeof resetsAt === "string" || typeof resetsAt === "number") && { resetsAt: resetsAt as string }),
      },
    }),
    ...(ids.length > 0 && { background: ids }),
    ...(typeof promptedAt === "number" && { promptedAt }),
    ...(typeof limitResetsAt === "number" && { limitResetsAt }),
  };
}

// The file a session leaves on exit. Everything else that reads the file treats it as no file.
function parseEndedStateFile(raw: string): { reason: string } | null {
  try {
    const parsed = JSON.parse(raw) as { state?: unknown; endReason?: unknown } | null;
    if (parsed?.state !== "ended") return null;
    return { reason: typeof parsed.endReason === "string" ? parsed.endReason : "other" };
  } catch {
    return null;
  }
}

// A failed look says nothing: the child is then neither delivered nor in the background.
async function look<T>(instance: InstanceRecord, read: (() => Promise<T>) | undefined, otherwise: T): Promise<T> {
  try {
    return (await read?.()) ?? otherwise;
  } catch (error) {
    console.error(`[server] could not check on ${instance.id}: ${(error as Error).name}`);
    return otherwise;
  }
}

// A Claude wait can outlive its request: the approved tool is still running, or Escape fired no
// hook. The screen tells an open dialog from one that was answered, and working or idle is returned
// only when it proves the latter.
async function judgeClaudeWait(
  instance: InstanceRecord,
  parsed: ParsedAgentStateFile,
  readScreen: (instance: InstanceRecord) => Promise<string>,
  nowMs: number
): Promise<WaitEvidence | "working" | "idle"> {
  const pane: string = await look(instance, () => readScreen(instance), "");
  const screen = claudeScreen(pane);
  if (screen === "dialog") return "pending";
  // A background agent can wait while the main input box is on screen.
  if (parsed.notification === "agent_needs_input" || nowMs - Date.parse(parsed.updatedAt) <= DIALOG_DRAW_MS) return "possible";
  if (looksBusy(pane)) return "working";
  return screen === "input" && !hasBackgroundFooter(pane) ? "idle" : "possible";
}

async function lookForDialog(instance: InstanceRecord, deps: AgentStateDeps): Promise<string | null> {
  const readScreen = deps.readScreen;
  return readScreen === undefined ? null : dialogTitle(await look(instance, () => readScreen(instance), ""));
}

async function lookAtScreen(instance: InstanceRecord, deps: AgentStateDeps, provider: "codex" | "gemini"): Promise<AgentScreen> {
  const read = deps.readRawScreen;
  return agentScreen(await look(instance, read && (() => read(instance)), ""), provider);
}

// What the screen says that outranks a finished turn or a missing report: the person is needed, or
// the limit is reached. null for anything else.
function screenNeed(screen: AgentScreen, since: string, resetsAt?: number): Partial<AgentStateEntry> | null {
  if (screen.kind === "limited") return { childState: "limited", needSince: since, ...(resetsAt !== undefined && { resetsAt }) };
  if (screen.kind === "waiting") return { state: "waiting", childState: "waiting", needSince: since };
  if (screen.kind === "blocked_by_dialog") return { childState: "blocked_by_dialog", needSince: since, dialog: screen.title };
  return null;
}

// Idle stretches the footer regex already decided, so each is logged once.
const footerDecisions = new Set<string>();

// The hooks' count decides. The footer is asked only when they count nothing: an agent launched
// before they were registered, or work they do not report.
async function isBackground(instance: InstanceRecord, parsed: ParsedAgentStateFile, deps: AgentStateDeps): Promise<boolean> {
  if (parsed.background !== undefined) return true;
  const readFooter = deps.readPaneBackground;
  const found: boolean = await look(instance, readFooter && (() => readFooter(instance)), false);
  const stretch = `${instance.id}:${parsed.since}`;
  if (found && !footerDecisions.has(stretch)) {
    footerDecisions.add(stretch);
    console.log(`[server] child ${instance.id}: background decided by the footer, not by the hooks`);
  }
  return found;
}

// The one rule behind a child's state: waiting, working, limited or error, blocked_by_dialog,
// delivered, background, stalled, else idle. Only children have one; they go stalled on their
// orchestrator's threshold.
async function describe(
  instance: InstanceRecord,
  instances: InstanceRecord[],
  parsed: ParsedAgentStateFile & { limitResetsAt?: number },
  deps: AgentStateDeps,
  nowMs: number,
  provider: AgentProvider
): Promise<AgentStateEntry> {
  const entry: AgentStateEntry = { state: parsed.state, updatedAt: parsed.updatedAt };
  const since: string = parsed.since ?? parsed.updatedAt;
  const config = instances.find((candidate) => candidate.id === instance.parentId)?.orchestrator?.config;
  if (config !== undefined) entry.agent = "running";
  const asChild = (childState: ChildState): Partial<AgentStateEntry> => (config === undefined ? {} : { childState });
  if (parsed.state === "waiting") return { ...entry, ...asChild("waiting"), needSince: since };
  if (parsed.state === "working" && parsed.turnStartedAt !== undefined) entry.turnStartedAt = parsed.turnStartedAt;
  // agy says nothing about an open question: its file stays on working.
  if (config !== undefined && parsed.state === "working" && provider === "gemini") {
    const screen: AgentScreen = await lookAtScreen(instance, deps, provider);
    if (screen.kind === "waiting") return { ...entry, state: "waiting", childState: "waiting", needSince: since };
  }
  if (config === undefined || parsed.state === "working") return { ...entry, ...asChild("working") };

  // Before the screen: a usage limit opens a dialog of its own, and the limit is the news.
  if (parsed.failure !== undefined) {
    const { type, resetsAt } = parsed.failure;
    const childState: ChildState = type === "rate_limit" ? "limited" : "error";
    return { ...entry, childState, needSince: since, ...(resetsAt !== undefined && { resetsAt }) };
  }
  const dialog: string | null = provider === "claude" ? await lookForDialog(instance, deps) : null;
  if (dialog !== null) return { ...entry, childState: "blocked_by_dialog", needSince: since, dialog };
  if (provider === "codex" || provider === "gemini") {
    const need = screenNeed(await lookAtScreen(instance, deps, provider), since, parsed.limitResetsAt);
    if (need !== null) return { ...entry, ...need };
  }

  const turnStartMs: number = Date.parse(parsed.turnStartedAt ?? instance.createdAt);
  // In a folder shared with another child, a file says nothing about who wrote it.
  const sharesFolder: boolean = instances.some(
    (other) => other.id !== instance.id && other.parentId !== undefined && other.locationPath === instance.locationPath
  );
  const readFile = sharesFolder ? undefined : deps.readDelivery;
  const delivery: Delivery | null =
    parsed.delivery ?? (await look(instance, readFile && (() => readFile(instance, turnStartMs)), null));
  if (delivery !== null) return { ...entry, childState: "delivered", deliveredAt: delivery.deliveredAt };
  if (await isBackground(instance, parsed, deps)) return { ...entry, childState: "background" };
  // Counted from the start of the idle stretch, time spent in the background included.
  const crossedMs: number = Date.parse(since) + config.idleThresholdMinutes * 60_000;
  if (nowMs <= crossedMs) return { ...entry, childState: "idle" };
  return { ...entry, childState: "stalled", stalled: true, needSince: new Date(crossedMs).toISOString() };
}

// A missing file is the normal "no state yet"; anything else is a real fault worth a log line.
export function readAgentStateFile(instanceId: string): Promise<string | null> {
  return fs.readFile(path.join(snapshotDirectory(), `${instanceId}.state.json`), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") {
      console.error(`[server] could not read the agent state of ${instanceId}: ${error.message}`);
    }
    return null;
  });
}

// What the instance's pane is running right now. A custom command is whatever the user typed:
// "no known agent" says nothing about it, so unless a known agent is actually found there it is
// served from its snapshot like before instead of being reported as not running.
export async function probePaneAgent(instance: InstanceRecord, options: { bypassCache?: boolean } = {}): Promise<PaneAgent> {
  const found: PaneAgent = await (options.bypassCache === true
    ? findPaneAgent(instance.tmuxSession, Date.now(), options)
    : findPaneAgent(instance.tmuxSession));
  return instance.provider === "custom" && found.kind !== "agent" ? { kind: "unknown" } : found;
}

// A child no report describes: nothing was written yet, its session ended, or the file is an
// earlier agent's. The probe and the screen are all there is to say about it.
async function describeUnreported(
  instance: InstanceRecord,
  raw: string | null,
  agent: PaneAgent,
  deps: AgentStateDeps,
  nowMs: number,
  // A Codex snapshot proves the child ran, even with no state file to say it left.
  ranCodex: boolean
): Promise<AgentStateEntry> {
  const entry: AgentStateEntry = { state: "idle", updatedAt: new Date(nowMs).toISOString(), childState: "unknown" };
  if (agent.kind === "unknown") return { ...entry, agent: "unknown" };
  if (agent.kind === "none") {
    // agy has no ending hook: a state file of its own says it ran, and now it is gone.
    const ran: boolean = ranCodex || (instance.provider === "gemini" && raw !== null);
    const ended = (raw === null ? null : parseEndedStateFile(raw)) ?? (ran ? { reason: "other" } : null);
    return { ...entry, agent: "none", ...(ended !== null && { childState: "ended" as const, endReason: ended.reason }) };
  }
  if (agent.provider === "codex" || agent.provider === "gemini") {
    const screen: AgentScreen = await lookAtScreen(instance, deps, agent.provider);
    const running: AgentStateEntry = { ...entry, agent: "running" };
    if (screen.kind === "working") return { ...running, state: "working", childState: "working" };
    if (screen.kind === "input") return { ...running, childState: "idle" };
    return { ...running, ...screenNeed(screen, instance.createdAt) };
  }
  const dialog: string | null = agent.provider === "claude" ? await lookForDialog(instance, deps) : null;
  if (dialog === null) return { ...entry, agent: "running" };
  return { ...entry, agent: "running", childState: "blocked_by_dialog", needSince: instance.createdAt, dialog };
}

// Reads the file first and probes the pane only when it is valid or the instance is a child, since
// the probe costs a tmux and ps call per instance.
export async function resolveAgentStates(
  instances: InstanceRecord[],
  deps: AgentStateDeps,
  nowMs: number = Date.now()
): Promise<Record<string, AgentStateEntry>> {
  const resolved: Record<string, AgentStateEntry> = {};
  await Promise.all(
    instances.map(async (instance) => {
      const raw: string | null = await deps.readState(instance.id);
      const claude: ParsedAgentStateFile | null = raw === null ? null : parseAgentStateFile(raw);
      const codex: CodexSnapshot | null = (await deps.readCodexSnapshot?.(instance.id)) ?? null;
      const isChild: boolean = instances.some((other) => other.id === instance.parentId && other.orchestrator !== undefined);
      if (claude === null && codex === null && !isChild) return;
      const agent: PaneAgent = await deps.findAgent(instance);
      let parsed: ParsedAgentStateFile | null = null;
      // agy writes the same state file as Claude's hook.
      if (agent.kind === "agent" && (agent.provider === "claude" || agent.provider === "gemini")) parsed = claude;
      else if (agent.kind === "agent" && agent.provider === "codex" && codex !== null) {
        parsed = await readCodexState(codex, agent.startedAtMs, nowMs);
      }
      if (agent.kind !== "agent" || parsed === null || agent.paneJobPid !== parsed.paneJobPid) {
        if (isChild) resolved[instance.id] = await describeUnreported(instance, raw, agent, deps, nowMs, codex !== null);
        return;
      }
      let wait: WaitEvidence | undefined;
      // Codex only reads waiting from an unanswered question record, and agy reports its own
      // confirmations: evidence enough, never judged by Claude's screen rules.
      if (parsed.state === "waiting" && (agent.provider === "codex" || agent.provider === "gemini")) wait = "pending";
      else if (parsed.state === "waiting" && deps.readScreen !== undefined) {
        const judged = await judgeClaudeWait(instance, parsed, deps.readScreen, nowMs);
        if (judged === "pending" || judged === "possible") wait = judged;
        // Answered. What follows counts from the question, so a child left there still goes stalled.
        else parsed = { ...parsed, state: judged, since: parsed.updatedAt };
      }
      resolved[instance.id] = {
        ...(await describe(instance, instances, parsed, deps, nowMs, agent.provider)),
        ...(wait !== undefined && { wait }),
      };
    })
  );
  return resolved;
}
