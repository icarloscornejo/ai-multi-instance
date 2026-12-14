import { promises as fs } from "node:fs";
import path from "node:path";
import { parseDelivery, type Delivery } from "./childDelivery";
import { readCodexState, type CodexSnapshot } from "./codexState";
import { snapshotDirectory } from "./liveStatus";
import { findPaneAgent, type PaneAgent } from "./paneAgent";
import { hasBackgroundFooter } from "./paneBackground";
import { claudeScreen, looksBusy } from "./restartCommand";
import type { InstanceRecord } from "./types";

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
}

// pending: something proves a request is open. possible: the agent said so, nothing confirms it still is.
export type WaitEvidence = "pending" | "possible";

export type ChildState = "waiting" | "working" | "delivered" | "background" | "stalled" | "idle";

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
}

export interface AgentStateDeps {
  readState: (instanceId: string) => Promise<string | null>;
  findAgent: (instance: InstanceRecord) => Promise<PaneAgent>;
  // Left out by callers that type into the pane, which must only ever see Claude's state.
  readCodexSnapshot?: (instanceId: string) => Promise<CodexSnapshot | null>;
  // Both only asked about idle children.
  readPaneBackground?: (instance: InstanceRecord) => Promise<boolean>;
  readDelivery?: (instance: InstanceRecord, sinceMs: number) => Promise<Delivery | null>;
  // The visible screen of the agent's pane, only asked about a waiting Claude. Without it the
  // hook's wait stands as it is.
  readScreen?: (instance: InstanceRecord) => Promise<string>;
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
  const { state, paneJobPid, updatedAt, sessionId, since, turnStartedAt, delivery, notification } = parsed as Record<string, unknown>;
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
  };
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

// The one rule behind a child's state: waiting, working, delivered, background, stalled, else
// idle. Only children have one; they go stalled on their orchestrator's threshold.
async function describe(
  instance: InstanceRecord,
  instances: InstanceRecord[],
  parsed: ParsedAgentStateFile,
  deps: AgentStateDeps,
  nowMs: number
): Promise<AgentStateEntry> {
  const entry: AgentStateEntry = { state: parsed.state, updatedAt: parsed.updatedAt };
  const since: string = parsed.since ?? parsed.updatedAt;
  const config = instances.find((candidate) => candidate.id === instance.parentId)?.orchestrator?.config;
  const asChild = (childState: ChildState): Partial<AgentStateEntry> => (config === undefined ? {} : { childState });
  if (parsed.state === "waiting") return { ...entry, ...asChild("waiting"), needSince: since };
  if (parsed.state === "working" && parsed.turnStartedAt !== undefined) entry.turnStartedAt = parsed.turnStartedAt;
  if (config === undefined || parsed.state === "working") return { ...entry, ...asChild("working") };

  const turnStartMs: number = Date.parse(parsed.turnStartedAt ?? instance.createdAt);
  // In a folder shared with another child, a file says nothing about who wrote it.
  const sharesFolder: boolean = instances.some(
    (other) => other.id !== instance.id && other.parentId !== undefined && other.locationPath === instance.locationPath
  );
  const readFile = sharesFolder ? undefined : deps.readDelivery;
  const delivery: Delivery | null =
    parsed.delivery ?? (await look(instance, readFile && (() => readFile(instance, turnStartMs)), null));
  if (delivery !== null) return { ...entry, childState: "delivered", deliveredAt: delivery.deliveredAt };
  const background: boolean = await look(
    instance,
    deps.readPaneBackground && (() => deps.readPaneBackground!(instance)),
    false
  );
  if (background) return { ...entry, childState: "background" };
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

// Reads the file first and probes the pane only when it is valid, since the probe costs a
// tmux and ps call per instance.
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
      if (claude === null && codex === null) return;
      const agent: PaneAgent = await deps.findAgent(instance);
      if (agent.kind !== "agent") return;
      let parsed: ParsedAgentStateFile | null = null;
      if (agent.provider === "claude") parsed = claude;
      else if (agent.provider === "codex" && codex !== null) parsed = await readCodexState(codex, agent.startedAtMs, nowMs);
      if (parsed === null || agent.paneJobPid !== parsed.paneJobPid) return;
      let wait: WaitEvidence | undefined;
      // Codex only reads waiting from an unanswered question record, which is evidence enough.
      if (parsed.state === "waiting" && agent.provider === "codex") wait = "pending";
      else if (parsed.state === "waiting" && deps.readScreen !== undefined) {
        const judged = await judgeClaudeWait(instance, parsed, deps.readScreen, nowMs);
        if (judged === "pending" || judged === "possible") wait = judged;
        else {
          // Answered: not an idle stretch that began with the question, so never stalled by it.
          const isChild: boolean = instances.some((other) => other.id === instance.parentId && other.orchestrator !== undefined);
          resolved[instance.id] = { state: judged, updatedAt: parsed.updatedAt, ...(isChild && { childState: judged }) };
          return;
        }
      }
      resolved[instance.id] = {
        ...(await describe(instance, instances, parsed, deps, nowMs)),
        ...(wait !== undefined && { wait }),
      };
    })
  );
  return resolved;
}
