// Conversation types have one definition, in the server. Its runtime imports go through
// vite.config.ts's fs.allow.
export type * from "../../server/src/conversationContract";

export type AgentProvider = "claude" | "codex" | "cursor" | "gemini" | "custom";

export interface Instance {
  id: string;
  label: string;
  locationPath: string;
  tmuxSession: string;
  provider: AgentProvider;
  command: string;
  model: string | null;
  effort: string | null;
  sessionId?: string | null;
  fontSize: number;
  createdAt: string;
  shellOnly?: boolean;
  worktree?: { sourcePath: string; branch: string; created: boolean };
  prEvents?: PrEventsSetting;
  // Mirrors InstanceRecord in server/src/types.ts.
  orchestrator?: { config: OrchestratorConfig };
  parentId?: string;
  tag?: { label: string; link?: string };
}

export interface OrchestratorConfig {
  maxChildren?: number;
  idleThresholdMinutes: number;
  historyRetentionDays: number;
}

export interface PrEventsSetting {
  enabled: boolean;
  paused: boolean;
  botLogins?: string[];
}

export type PrEventsStatus = "ok" | "off" | "paused" | "no-token" | "no-pr" | "unsupported" | "error";

export type PrEventsProvider = "github" | "gitlab";

// provider and host are present only for GitLab instances, GitHub ones keep the four base keys.
export type PrEventsResponse = Record<
  string,
  { enabled: boolean; paused: boolean; pending: number; status: PrEventsStatus; provider?: "gitlab"; host?: string }
>;

export interface DashboardConfig {
  locations: string[];
  enabledProviders: AgentProvider[];
  // GitLab host to the NAME of the variable holding its token, never a token value.
  gitlabTokenEnv?: Record<string, string>;
  conversation?: import("../../server/src/conversationFlags").ConversationFlags;
  scriptApi?: { enabled: boolean };
  knownProviders?: AgentProvider[];
  // Whether the CLI of an agent is installed here; only "missing" shows it as not available.
  availability?: { gemini?: "found" | "missing" | "unknown" };
  configured: boolean;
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
  orchestrator?: { config: OrchestratorConfig };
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

export interface LocationInfo {
  path: string;
  folderName: string;
}

export type RestartKind = "none" | "auto" | "manual";

export interface ChangelogEntry {
  hash: string;
  shortHash: string;
  date: string;
  subject: string;
}

export interface UpdateStatus {
  startedAtCommit: string | null;
  currentCommit: string | null;
  remoteCommit: string | null;
  currentSubject: string | null;
  remoteSubject: string | null;
  changelog: ChangelogEntry[];
  updateAvailable: boolean;
  pendingRestart: boolean;
  restartKind: RestartKind;
  blockedReason: string | null;
  lastCheckAt: string | null;
  lastError: string | null;
  currentVersion: string | null;
  remoteVersion: string | null;
  requiredUpdate: boolean;
  diverged: boolean;
  localOnlyCommits: ChangelogEntry[];
  resetLosesWork: boolean;
  // Mirrors server/src/updater.ts's UpdateStatus: the commit the frontend actually being served
  // was built from, independent of currentCommit (that's just HEAD). See frontendPublishPending.
  publishedCommit: string | null;
  // True while the served frontend hasn't caught up to currentCommit yet - a build/publish is
  // either running or has failed (see frontendPublishError). Independent of pendingRestart/
  // restartKind, which are about git and the server process, not about the static build.
  frontendPublishPending: boolean;
  frontendPublishError: string | null;
}

export type TunnelState = "stopped" | "starting" | "running" | "error";

// Mirrors server/src/tunnel.ts's TunnelPhase; only meaningful while state === "starting".
export type TunnelPhase = "checking-caddy" | "launching" | "verifying";

export interface TunnelStatus {
  // Mirrors server/src/tunnel.ts's TunnelStatus.mode: "quick" is the zero-config trycloudflare.com
  // default, "named" is the opt-in Cloudflare Named Tunnel on a fixed hostname.
  mode: "quick" | "named";
  state: TunnelState;
  phase: TunnelPhase | null;
  url: string | null;
  error: string | null;
  // Informational only (e.g. edge verification was inconclusive from this machine); rendered
  // distinctly from `error`, which is a real failure.
  warning: string | null;
}

export interface LanAddress {
  url: string | null;
}

export interface UpdateInstancePayload {
  label?: string;
  command?: string;
  model?: string | null;
  effort?: string | null;
  prEvents?: Partial<PrEventsSetting>;
  orchestrator?: { config: OrchestratorConfig };
}

// Mirrors BranchUpstream in server/src/git.ts
export type BranchUpstream = { branch: string } & (
  | { state: "unpublished" }
  | { state: "gone" }
  | { state: "tracking"; ahead: number; behind: number; remoteName: string; pushRef: string }
);

// Mirrors ReviewRequest in server/src/reviewRequests.ts: the merge request (GitLab) or pull
// request (GitHub) of the branch, found by its tip commit. `stale` means the host could not be
// asked lately (no VPN) and this is the last answer it gave.
export type ReviewRequest =
  | { state: "found"; number: number; kind: "gitlab" | "github"; url: string | null; checkedAt: string; stale: boolean }
  | { state: "none"; checkedAt: string; stale: boolean }
  | { state: "unknown" };

export type AgentState = "waiting" | "working" | "idle";

export interface RestartResult {
  ok: true;
  // null when the session was started fresh.
  sessionId: string | null;
  startedFresh?: "no-conversation" | "resume-failed";
  hintSessionId?: string;
  replacedSessionId?: string;
  versionBefore: string | null;
  versionAfter: string | null;
  autoMode: "not-applicable" | "on" | "unconfirmed";
  currentMode?: string;
  commandSource: "process" | "instance" | "hint" | "launch";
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

// Every state a chip can show: the server's child state (server/src/agentState.ts), which covers
// orchestrator children in full and other Claude sessions in part, or the reported one.
export type ChildState =
  | AgentState | ReportedState | "background" | "stalled"
  | "limited" | "error" | "blocked_by_dialog" | "ended" | "unknown";

// pending: a request is proven open. possible: the agent said it waits, nothing confirms it still does.
export type WaitEvidence = "pending" | "possible";

// needSince: waiting since, or when a stalled child crossed its parent's threshold.
// The answer also has a `conductors` list under that key once a conductor reported; nothing here reads it yet.
export type AgentStatesResponse = Record<
  string,
  {
    state: AgentState;
    updatedAt: string;
    turnStartedAt?: string;
    needSince?: string;
    wait?: WaitEvidence;
    childState?: ChildState;
    deliveredAt?: string;
    standalone?: true;
    // While the child's conductor has a fresh report on it; it is what the chips show.
    reported?: ReportedChild;
  }
>;

// The fields of server/src/history.ts's HistoryRecord that the history view reads.
export interface HistoryRecord {
  recordId: string;
  id: string;
  label: string;
  tag: { label: string; link?: string } | null;
  repo: string;
  branch: string | null;
  parentId: string | null;
  parentName: string | null;
  parentCreatedAt: string | null;
  result: { status: "completed" | "failed" | "cancelled"; text: string; link?: string } | null;
  costUsd: number | null;
  // Absent on records written before tokens were kept.
  tokens?: number | null;
  lastEvents?: { at: string; type: string }[];
  startedAt: string;
  endedAt: string;
}

// The external data snapshot (docs/mi-2.0/contracts), already validated by the server.
export interface SessionQuestion {
  text: string;
  options?: { label: string; text: string }[];
}

export interface SessionEvent {
  time: number;
  text: string;
  severity?: "neutral" | "success" | "warning" | "error";
  link?: string;
}

type SessionValue = string | number | boolean | null;

export type SessionTab = { name: string } & (
  | { type: "markdown"; content: string }
  | { type: "table"; columns: string[]; rows: SessionValue[][] }
  | { type: "key-value"; values: Record<string, SessionValue> }
);

export interface SessionSnapshot {
  stages?: { names: string[]; current: number };
  question?: SessionQuestion;
  cost?: number;
  budget?: number;
  events?: SessionEvent[];
  tabs?: SessionTab[];
}

export interface SessionData {
  snapshot: SessionSnapshot | null;
  // The server always sends both; a missing `stale` is treated as stale before typing anything.
  stale?: boolean;
  updatedAt?: string | null;
  // Set by the client: when this poll started, in nextTick() order.
  readAt?: number;
}

export interface LiveStatus {
  available: boolean;
  // Set when available is false and the server knows why: no agent is running in the pane, or
  // one is but there is nothing to read from it yet.
  reason?: "no-agent" | "no-data";
  // False when the data was recovered from the agent's own files because it never reported to
  // the dashboard (no statusline): less data, no cost or limits of its own.
  live?: boolean;
  // Set by the client when the last poll failed and this is the previous answer.
  unreachable?: boolean;
  // When the 5h/7d windows were last reported, which can be another instance of the same account.
  rateLimitsUpdatedAt?: string;
  provider?: AgentProvider;
  model?: string;
  cwd?: string;
  sessionId?: string | null;
  effort?: string;
  branch?: string | null;
  // Whether the branch is pushed. Read by the server from the same folder as `branch`, but only
  // meaningful next to it when the names match (see upstreamFor).
  upstream?: BranchUpstream;
  // Absent when the branch cannot own one (the default branch) or there is no hosted remote.
  // Same branch-name condition as `upstream`.
  review?: ReviewRequest;
  gitAdded?: number;
  gitRemoved?: number;
  contextUsed?: number;
  contextSize?: number;
  contextPct?: number;
  inputTokens?: number;
  outputTokens?: number;
  sessionCostUsd?: number;
  fiveHourPct?: number | null;
  fiveHourResetsAt?: number | null;
  sevenDayPct?: number | null;
  sevenDayResetsAt?: number | null;
  extraUsd?: number | null;
  extraLimitUsd?: number | null;
  dayTotalUsd?: number | null;
  burnPerHour?: number | null;
  updatedAt?: string;
}
