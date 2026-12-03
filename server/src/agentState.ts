import { promises as fs } from "node:fs";
import path from "node:path";
import { readCodexState, type CodexSnapshot } from "./codexState";
import { snapshotDirectory } from "./liveStatus";
import { findPaneAgent, type PaneAgent } from "./paneAgent";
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
}

export interface AgentStateEntry {
  state: AgentState;
  updatedAt: string;
  // Present when the session needs the person: since when it waits, or when an idle child
  // crossed its parent's threshold. An idle entry with it is stalled; the state stays idle.
  needSince?: string;
  // Only ever true; left out otherwise.
  stalled?: true;
}

export interface AgentStateDeps {
  readState: (instanceId: string) => Promise<string | null>;
  findAgent: (instance: InstanceRecord) => Promise<PaneAgent>;
  // Left out by callers that type into the pane, which must only ever see Claude's state.
  readCodexSnapshot?: (instanceId: string) => Promise<CodexSnapshot | null>;
}

const AGENT_STATES: readonly string[] = ["waiting", "working", "idle"];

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
  const { state, paneJobPid, updatedAt, sessionId, since } = parsed as Record<string, unknown>;
  if (typeof state !== "string" || !AGENT_STATES.includes(state)) return null;
  if (typeof paneJobPid !== "number" || !Number.isFinite(paneJobPid)) return null;
  if (typeof updatedAt !== "string" || Number.isNaN(Date.parse(updatedAt))) return null;
  return {
    state: state as AgentState,
    paneJobPid,
    sessionId: typeof sessionId === "string" ? sessionId : null,
    updatedAt,
    since: typeof since === "string" && !Number.isNaN(Date.parse(since)) ? since : updatedAt,
  };
}

// Only children go stalled, on their orchestrator's threshold.
function needSinceFor(
  instance: InstanceRecord,
  instances: InstanceRecord[],
  state: AgentState,
  since: string,
  nowMs: number
): string | undefined {
  if (state === "waiting") return since;
  if (state !== "idle") return undefined;
  const config = instances.find((candidate) => candidate.id === instance.parentId)?.orchestrator?.config;
  if (config === undefined) return undefined;
  const crossedMs: number = Date.parse(since) + config.idleThresholdMinutes * 60_000;
  return nowMs > crossedMs ? new Date(crossedMs).toISOString() : undefined;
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
      const needSince: string | undefined = needSinceFor(instance, instances, parsed.state, parsed.since ?? parsed.updatedAt, nowMs);
      resolved[instance.id] = {
        state: parsed.state,
        updatedAt: parsed.updatedAt,
        ...(needSince !== undefined && { needSince }),
        ...(needSince !== undefined && parsed.state === "idle" && { stalled: true as const }),
      };
    })
  );
  return resolved;
}
