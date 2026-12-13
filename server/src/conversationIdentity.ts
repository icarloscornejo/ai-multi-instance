// Which conversation an instance's pane is running right now. Only what the foreground process
// itself reported, or the session it was launched to resume, links a transcript: never the newest
// file of a folder. Anything that cannot be proven links nothing.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs, type Stats } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  claudeProjectDirName,
  findCodexSessionFile,
  readAgentArgs,
  readAgentConfigDir,
  readAgentCwd,
  resolveProfileDir,
  type ConfigDirReading,
} from "./agentFallback";
import { parseAgentStateFile } from "./agentState";
import { codexClaimHolds } from "./codexState";
import { listSiblingSnapshots, ownedSessionIds, snapshotDirectory, type SiblingSnapshot, type Snapshot } from "./liveStatus";
import { findPaneAgent, type AgentFound, type DetectableProvider, type PaneAgent } from "./paneAgent";
import { isValidSessionId } from "./restartCommand";
import { getOriginalPaneId, getSessionPresence, type SessionPresence } from "./tmux";
import type { InstanceRecord } from "./types";

const execFileAsync = promisify(execFile);

export type UnresolvedReason = "no-report" | "no-transcript" | "ambiguous";

export interface LiveIdentity {
  // Opaque. Changes whenever the instance, pane, process, provider, profile or session does.
  conversationKey: string;
  instanceId: string;
  paneId: string;
  generation: string;
  provider: DetectableProvider;
  // Server side only, like transcript: neither path goes to a client.
  profile: string;
  sessionId: string;
  // Null for a provider whose transcript MI does not read.
  transcript: string | null;
  // How sure the link is: the process reported the session, or was only launched to resume it.
  link: "reported" | "launch-argument";
}

export type IdentityResolution =
  | { status: "no-agent" }
  | { status: "unknown" }
  | { status: "unresolved"; provider: DetectableProvider; reason: UnresolvedReason }
  | { status: "resolved"; identity: LiveIdentity };

export interface IdentityDeps {
  findAgent: (tmuxSession: string) => Promise<PaneAgent>;
  sessionPresence: (tmuxSession: string) => Promise<SessionPresence>;
  getPaneId: (tmuxSession: string) => Promise<string>;
  readAgentArgs: (agentPid: number) => Promise<string>;
  readProfile: (agentPid: number) => Promise<ConfigDirReading>;
  readCwd: (agentPid: number) => Promise<string | null>;
  readProcessStart: (agentPid: number) => Promise<string>;
  readStateFile: (instanceId: string) => Promise<string | null>;
  readSnapshot: (instanceId: string) => Promise<Snapshot | null>;
  readSiblings: () => Promise<SiblingSnapshot[]>;
  findCodexSessionFile: (sessionId: string) => Promise<string | undefined>;
}

// Null only when there is no such file: any other failure must not read as "no report".
const readReportFile = (name: string): Promise<string | null> =>
  fs.readFile(path.join(snapshotDirectory(), name), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });

export const defaultIdentityDeps: IdentityDeps = {
  findAgent: (tmuxSession) => findPaneAgent(tmuxSession, Date.now(), { bypassCache: true }),
  // Wrapped: nothing of tmux is read just by importing the routes.
  sessionPresence: (tmuxSession) => getSessionPresence(tmuxSession),
  getPaneId: (tmuxSession) => getOriginalPaneId(tmuxSession),
  readAgentArgs,
  readProfile: async (agentPid) => (await readAgentConfigDir(agentPid)).configDir,
  readCwd: readAgentCwd,
  // Exact and stable between reads, unlike a start worked out from etime.
  readProcessStart: async (agentPid) =>
    (
      await execFileAsync("ps", ["-o", "lstart=", "-p", String(agentPid)], {
        timeout: 5_000,
        env: { ...process.env, LC_ALL: "C" },
      })
    ).stdout.trim(),
  readStateFile: (instanceId) => readReportFile(`${instanceId}.state.json`),
  readSnapshot: async (instanceId) => {
    const text: string | null = await readReportFile(`${instanceId}.json`);
    return text === null ? null : (JSON.parse(text) as Snapshot);
  },
  readSiblings: () => listSiblingSnapshots(),
  findCodexSessionFile,
};

// The listing and the per-pid reads are separate calls; a pid reused between them shows here.
const START_TOLERANCE_MS = 3_000;
// Both clocks are cut to the second.
const REPORT_MARGIN_MS = 2_000;

const digest = (parts: (string | number)[]): string =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);

interface Report {
  sessionId: string;
  atMs: number;
  sessionFile?: string;
}

// What this very process wrote: its pane job's pid, and nothing older than the process.
async function ownReports(instanceId: string, agent: AgentFound, startMs: number, deps: IdentityDeps): Promise<Report[]> {
  const sources: Snapshot[] = [];
  if (agent.provider === "claude") {
    const raw: string | null = await deps.readStateFile(instanceId);
    const state = raw === null ? null : parseAgentStateFile(raw);
    if (state !== null) sources.push({ ...state, provider: "claude" });
  }
  const snapshot: Snapshot | null = await deps.readSnapshot(instanceId);
  if (snapshot !== null) sources.push(snapshot);

  const reports: Report[] = [];
  for (const source of sources) {
    const { provider, paneJobPid, sessionId, updatedAt, sessionFile } = source;
    const atMs: number = Date.parse(String(updatedAt));
    if (provider !== agent.provider || paneJobPid !== agent.paneJobPid) continue;
    if (typeof sessionId !== "string" || !isValidSessionId(sessionId) || !(atMs >= startMs - REPORT_MARGIN_MS)) continue;
    reports.push({ sessionId, atMs, ...(typeof sessionFile === "string" && { sessionFile }) });
  }
  return reports.sort((left, right) => right.atMs - left.atMs);
}

function isProcessAlive(pid: unknown): boolean {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

// An idle sibling stops writing but keeps its conversation, so a live pane job counts at any age.
async function heldElsewhere(sessionId: string, instanceId: string, deps: IdentityDeps): Promise<boolean> {
  const siblings: SiblingSnapshot[] = await deps.readSiblings();
  if (ownedSessionIds(siblings, instanceId, Date.now()).has(sessionId)) return true;
  return siblings.some(
    (sibling) =>
      sibling.instanceId !== instanceId &&
      sibling.snapshot.sessionId === sessionId &&
      isProcessAlive(sibling.snapshot.paneJobPid)
  );
}

// False only when it is certainly not there; any other failure throws.
async function isRegularFile(file: string): Promise<boolean> {
  const stats: Stats | null = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  return stats?.isFile() === true;
}

async function resolveAgent(
  instance: Pick<InstanceRecord, "id" | "tmuxSession">,
  agent: AgentFound,
  deps: IdentityDeps
): Promise<IdentityResolution> {
  const { provider } = agent;
  const paneId: string = await deps.getPaneId(instance.tmuxSession);
  const args: string = await deps.readAgentArgs(agent.agentPid);
  const profileReading: ConfigDirReading | null = provider === "claude" ? await deps.readProfile(agent.agentPid) : null;
  const cwd: string | null = provider === "claude" ? await deps.readCwd(agent.agentPid) : null;
  // Read last: a start that still matches proves the reads above saw the same process.
  const processStart: string = await deps.readProcessStart(agent.agentPid);
  const startMs: number = Date.parse(processStart);
  if (!(Math.abs(startMs - agent.startedAtMs) <= START_TOLERANCE_MS)) return { status: "unknown" };

  const unresolved = (reason: UnresolvedReason): IdentityResolution => ({ status: "unresolved", provider, reason });
  const [newest, second] = await ownReports(instance.id, agent, startMs, deps);
  let sessionId: string;
  let link: LiveIdentity["link"] = "reported";
  if (newest !== undefined) {
    if (second !== undefined && second.atMs === newest.atMs && second.sessionId !== newest.sessionId) return unresolved("ambiguous");
    sessionId = newest.sessionId;
  } else {
    // A fork gets a new id, so the one it was given is not the conversation it runs.
    if (agent.resumeId === null || !isValidSessionId(agent.resumeId) || /(^|\s)--fork-session(\s|=|$)/.test(args)) {
      return unresolved("no-report");
    }
    if (await heldElsewhere(agent.resumeId, instance.id, deps)) return unresolved("ambiguous");
    sessionId = agent.resumeId;
    link = "launch-argument";
  }

  let profile: string;
  let transcript: string | null = null;
  if (provider === "claude") {
    const profileDir: string | null = profileReading === null ? null : resolveProfileDir(profileReading);
    if (profileDir === null || cwd === null) return { status: "unknown" };
    profile = profileDir;
    transcript = path.join(profileDir, "projects", claudeProjectDirName(cwd), `${sessionId}.jsonl`);
    if (!(await isRegularFile(transcript))) return unresolved("no-transcript");
  } else if (provider === "codex") {
    const file: string | undefined = newest?.sessionFile ?? (await deps.findCodexSessionFile(sessionId));
    if (file === undefined || !(await isRegularFile(file))) return unresolved("no-transcript");
    if (!(await codexClaimHolds(file, sessionId, startMs))) return unresolved("ambiguous");
    // <CODEX_HOME>/sessions/YYYY/MM/DD/<file>
    profile = path.resolve(file, "../../../../..");
    transcript = file;
  } else {
    profile = path.join(os.homedir(), ".cursor");
  }

  const generation: string = digest([paneId, agent.agentPid, processStart]);
  const conversationKey: string = digest([instance.id, generation, provider, profile, sessionId]);
  return {
    status: "resolved",
    identity: { conversationKey, instanceId: instance.id, paneId, generation, provider, profile, sessionId, transcript, link },
  };
}

// A failed read is "unknown", which proves no change; only a positive answer says anything else.
export async function resolveConversationIdentity(
  instance: Pick<InstanceRecord, "id" | "tmuxSession">,
  deps: IdentityDeps = defaultIdentityDeps
): Promise<IdentityResolution> {
  try {
    const agent: PaneAgent = await deps.findAgent(instance.tmuxSession);
    if (agent.kind === "none") return { status: "no-agent" };
    if (agent.kind === "unknown") {
      // A session that is gone for certain has no agent; anything else may be a stalled tmux.
      return { status: (await deps.sessionPresence(instance.tmuxSession)) === "absent" ? "no-agent" : "unknown" };
    }
    return await resolveAgent(instance, agent, deps);
  } catch (error) {
    // The name only: a message can carry a command line or an environment.
    console.error(`[server] could not resolve the conversation of ${instance.id}: ${(error as Error).name}`);
    return { status: "unknown" };
  }
}
