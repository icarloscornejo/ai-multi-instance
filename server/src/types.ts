export type AgentProvider = "claude" | "codex" | "cursor" | "gemini" | "custom";

import type { ConversationFlags } from "./conversationFlags";

export interface DashboardConfig {
  locations: string[];
  enabledProviders: AgentProvider[];
  // The agents this file has already been offered, so a new one is turned on only once.
  knownProviders?: AgentProvider[];
  // GitLab host to the NAME of the environment variable holding its token. Never a token value.
  gitlabTokenEnv?: Record<string, string>;
  // Absent means the defaults of conversationFlags.
  conversation?: ConversationFlags;
  // The script API (MI-110): absent means on.
  scriptApi?: { enabled: boolean };
}

export interface InstanceRecord {
  id: string;
  label: string;
  locationPath: string;
  tmuxSession: string;
  provider: AgentProvider;
  command: string;
  model: string | null;
  effort: string | null;
  sessionId?: string | null;
  // Claude profile (CLAUDE_CONFIG_DIR) the dashboard launched this instance with, learned from
  // its first dashboard-launched snapshot. Only sessions of this profile may become the resume
  // target (see persistableSession in liveStatus.ts).
  configDir?: string;
  fontSize: number;
  createdAt: string;
  shellOnly?: boolean;
  // Set when locationPath is a sibling git worktree made because the source folder already had a
  // live session. `created` is false for a worktree that already existed: it is never auto-removed.
  worktree?: { sourcePath: string; branch: string; created: boolean };
  // Opt-in delivery of GitHub PR updates into the agent session. Absent means off.
  prEvents?: PrEventsSetting;
  // Present only from creation: an instance is never marked or unmarked as an orchestrator later.
  orchestrator?: { config: OrchestratorConfig };
  // Hash of the orchestrator's API token, never the token itself.
  tokenHash?: string;
  // The orchestrator this instance is a child of. Only valid when that instance is an orchestrator.
  parentId?: string;
  // Free-form marker such as a ticket key; link is http or https only.
  tag?: InstanceTag;
}

export interface OrchestratorConfig {
  maxChildren?: number;
  idleThresholdMinutes: number;
  historyRetentionDays: number;
}

export interface InstanceTag {
  label: string;
  link?: string;
}

export interface PrEventsSetting {
  enabled: boolean;
  paused: boolean;
  botLogins?: string[];
}

// A token for a process outside MI (drvr). Lives on its own, so no instance has to outlive it.
export interface ConductorToken {
  name: string;
  hash: string;
  createdAt: string;
  // Set by the upgrade copy: while that orchestrator still exists the token acts as it, so the
  // children it already owns stay visible.
  instanceId?: string;
}

// What a conductor can say about one of its children.
export type ReportedState =
  | "your_turn" | "orchestrator_silent" | "unattended" | "attention" | "orchestrator_turn" | "checking" | "fixing"
  | "waiting_answer" | "paused" | "closing" | "merge_train" | "testing" | "delivered" | "working";

// A child's reported state as the browser receives it.
export interface ReportedChild {
  state: ReportedState;
  text?: string;
  // The reported name of the orchestrator, for the states that name it.
  orchestrator: string;
}

export interface DashboardState {
  schemaVersion: 3;
  config: DashboardConfig;
  instances: InstanceRecord[];
  // Absent only before the upgrade copy ran; an empty list means it ran.
  conductors?: ConductorToken[];
  // Last known provider session id per "<provider>::<locationPath>::<label>".
  sessionsByKey: Record<string, string>;
}

export type BranchAction =
  | { type: "checkout"; branch: string }
  | { type: "create"; branch: string; baseBranch: string };

export interface CreateInstancePayload {
  locationPath: string;
  label?: string;
  provider?: AgentProvider;
  command?: string;
  model?: string;
  effort?: string;
  branchAction?: BranchAction;
  shellOnly?: boolean;
  resumeSession?: boolean;
  // Present only at creation: marks the new instance as an orchestrator. Unset keys take the defaults.
  orchestrator?: { config?: Partial<OrchestratorConfig> };
}

export interface LocationInfo {
  path: string;
  folderName: string;
}

export interface LocationBranches {
  isGitRepo: boolean;
  branches: string[];
  currentBranch: string | null;
}

export interface StaleBranchesResponse {
  isGitRepo: boolean;
  currentBranch: string | null;
  candidates: { branch: string; worktreePath?: string }[];
}

export interface UpdateInstancePayload {
  label?: string;
  command?: string;
  model?: string | null;
  effort?: string | null;
  prEvents?: Partial<PrEventsSetting>;
  // Replaces the whole config of an existing orchestrator; it can never add or remove the mark.
  orchestrator?: { config: OrchestratorConfig };
}
