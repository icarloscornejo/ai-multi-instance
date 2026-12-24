import type {
  AgentProvider,
  CreateInstancePayload,
  DashboardConfig,
  Instance,
  LanAddress,
  AgentStatesResponse,
  PrEventsResponse,
  RestartResult,
  LiveStatus,
  LocationBranches,
  LocationInfo,
  StaleBranchesResponse,
  TunnelStatus,
  UpdateInstancePayload,
  UpdateStatus,
  HistoryRecord,
  SessionData,
  PendingRequest,
  RequestChoice,
} from "./types";
import type { CommandPanel, SlashCommand } from "../../server/src/slashCommands";
import { ApiError } from "./apiError";
import { dayQuery, type DateFilter } from "./history";
import { consumeLaunchStream, type LaunchEvent } from "./launchSteps";

export { ApiError } from "./apiError";
export type { LaunchEvent } from "./launchSteps";

// App.tsx registers this once at startup so any request (not just the initial load) can
// flip the app into the password-gate screen the moment the auth cookie is missing/expired
let onUnauthorized: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorized = handler;
}

async function requestJson<T>(url: string, options: RequestInit = {}, onResponse?: (response: Response) => void): Promise<T> {
  const response: Response = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  onResponse?.(response);
  if (response.status === 401 && !url.endsWith("/auth/login")) {
    onUnauthorized?.();
  }
  if (response.status === 204) {
    return undefined as T;
  }
  const body = (await response.json().catch(() => ({}))) as { error?: string; relaunchSent?: boolean };
  if (!response.ok) {
    throw new ApiError(body.error ?? `Error ${response.status}`, response.status, body.relaunchSent === true);
  }
  return body as T;
}

export const api = {
  login: (password: string): Promise<{ ok: boolean }> =>
    requestJson("/api/auth/login", { method: "POST", body: JSON.stringify({ password }) }),

  setPassword: (password: string): Promise<{ ok: boolean }> =>
    requestJson("/api/auth/set-password", { method: "POST", body: JSON.stringify({ password }) }),

  revokeAllSessions: (): Promise<{ ok: boolean }> => requestJson("/api/auth/revoke-all", { method: "POST" }),

  getConfig: (): Promise<DashboardConfig> => requestJson("/api/config"),

  // Unchecked on purpose: the conversation store validates it against the contract.
  getConversationPage: (instanceId: string, before: string, signal: AbortSignal): Promise<unknown> =>
    requestJson(`/api/instances/${instanceId}/conversation?before=${encodeURIComponent(before)}`, { signal }),

  // The receipt, unchecked like the page: the outbox reads it. `queue`: MI may hold it.
  sendConversationMessage: (
    instanceId: string,
    message: { actionId: string; conversationKey: string; text: string; images?: string[]; replaceDraft?: string; queue?: boolean },
    signal?: AbortSignal,
  ): Promise<unknown> =>
    requestJson(`/api/instances/${instanceId}/conversation/send`, { method: "POST", body: JSON.stringify(message), signal }),
  withdrawConversationMessage: (
    instanceId: string,
    message: { actionId: string; conversationKey: string },
    signal?: AbortSignal,
  ): Promise<unknown> =>
    requestJson(`/api/instances/${instanceId}/conversation/withdraw`, { method: "POST", body: JSON.stringify(message), signal }),
  // 404 for an id MI does not know.
  getConversationReceipt: (instanceId: string, actionId: string, signal?: AbortSignal): Promise<unknown> =>
    requestJson(`/api/instances/${instanceId}/conversation/receipts/${actionId}`, { signal }),
  stopConversationTurn: (instanceId: string, turn: { actionId: string; conversationKey: string; turnStartedAt: string }): Promise<unknown> =>
    requestJson(`/api/instances/${instanceId}/conversation/stop`, { method: "POST", body: JSON.stringify(turn) }),

  getConversationCommands: (instanceId: string): Promise<SlashCommand[]> =>
    requestJson(`/api/instances/${instanceId}/conversation/commands`),

  // `name` without its slash.
  getCommandPanel: (instanceId: string, name: string): Promise<CommandPanel> =>
    requestJson(`/api/instances/${instanceId}/conversation/commands/${name}`),

  getConversationRequests: (instanceId: string): Promise<PendingRequest[]> =>
    requestJson(`/api/instances/${instanceId}/conversation/requests`),

  // The receipt, unchecked like the send one.
  answerConversationRequest: (
    instanceId: string,
    answer: { requestId: string; conversationKey: string; choice: RequestChoice },
  ): Promise<unknown> =>
    requestJson(`/api/instances/${instanceId}/conversation/answer`, { method: "POST", body: JSON.stringify(answer) }),

  getUpdateStatus: (): Promise<UpdateStatus> => requestJson("/api/update-status"),

  checkForUpdate: (): Promise<UpdateStatus> => requestJson("/api/update/check", { method: "POST" }),

  applyUpdate: (): Promise<UpdateStatus> => requestJson("/api/update/apply", { method: "POST" }),

  resetToRemote: (): Promise<UpdateStatus> => requestJson("/api/update/reset", { method: "POST" }),

  saveConfig: (payload: {
    locations: string[];
    enabledProviders: AgentProvider[];
    gitlabTokenEnv?: Record<string, string>;
  }): Promise<DashboardConfig> =>
    requestJson("/api/config", { method: "PUT", body: JSON.stringify(payload) }),

  listInstances: (signal?: AbortSignal): Promise<Instance[]> => requestJson("/api/instances", { signal }),

  // Raw bytes with the image's own content type (not JSON): requestJson's default header is
  // replaced because options.headers wins over it
  uploadPastedImage: (image: Blob, signal?: AbortSignal): Promise<{ path: string }> =>
    requestJson("/api/pasted-images", { method: "POST", headers: { "Content-Type": image.type }, body: image, signal }),

  getInstanceGit: (instanceId: string): Promise<{ cwd: string; branch?: string }> =>
    requestJson(`/api/instances/${instanceId}/git`),

  // `fresh` skips the server's pane probe cache, for the check right before typing an answer.
  getAgentStates: (signal?: AbortSignal, fresh = false): Promise<AgentStatesResponse> =>
    requestJson(`/api/instances/agent-states${fresh ? "?fresh=1" : ""}`, { signal }),

  getTerminalTail: (instanceId: string, signal?: AbortSignal): Promise<{ lines: string[] }> =>
    requestJson(`/api/instances/${instanceId}/terminal-tail`, { signal }),

  getPrEvents: (signal?: AbortSignal): Promise<PrEventsResponse> =>
    requestJson("/api/instances/pr-events", { signal }),

  getInstanceLiveStatus: (instanceId: string, signal?: AbortSignal): Promise<LiveStatus> =>
    requestJson(`/api/instances/${instanceId}/live-status`, { signal }),

  getHistoryToday: (signal?: AbortSignal): Promise<HistoryRecord[]> => requestJson("/api/history?from=today", { signal }),

  // For notifications: a close right before midnight is still there on the next poll.
  getHistorySinceYesterday: (signal?: AbortSignal): Promise<HistoryRecord[]> =>
    requestJson("/api/history?from=yesterday", { signal }),

  getSessionData: (instanceId: string, signal?: AbortSignal): Promise<SessionData> =>
    requestJson(`/api/instances/${instanceId}/session-data`, { signal }),

  // Always reads the whole history first: its header says which day it is on the server's Mac.
  listHistory: async (date: DateFilter, signal?: AbortSignal): Promise<HistoryRecord[]> => {
    let serverToday: string | null = null;
    // requestJson turns a body that was cut off into {}, which would blank the app if rendered as a list.
    const read = async (query: string): Promise<HistoryRecord[]> => {
      const body = await requestJson<unknown>(`/api/history${query}`, { signal }, (response) => {
        serverToday = response.headers.get("X-Server-Today");
      });
      signal?.throwIfAborted();
      if (!Array.isArray(body)) throw new Error("The history could not be read. Try again.");
      return body as HistoryRecord[];
    };
    const all: HistoryRecord[] = await read("");
    if (date === "all") return all;
    if (serverToday === null) throw new Error("The server did not say what day it is. Update it and try again.");
    return read(dayQuery(date, serverToday));
  },

  deleteHistoryRecord: (recordId: string): Promise<void> =>
    requestJson(`/api/history/${encodeURIComponent(recordId)}?confirm=yes`, { method: "DELETE" }),

  clearHistory: (): Promise<void> => requestJson("/api/history?confirm=all", { method: "DELETE" }),

  listLocations: ():Promise<LocationInfo[]> => requestJson("/api/locations"),

  getLocationBranches: (locationPath: string): Promise<LocationBranches> =>
    requestJson(`/api/locations/branches?path=${encodeURIComponent(locationPath)}`),

  getLocationExists: (locationPath: string): Promise<{ exists: boolean }> =>
    requestJson(`/api/locations/exists?path=${encodeURIComponent(locationPath)}`),

  getStaleBranches: (locationPath: string): Promise<StaleBranchesResponse> =>
    requestJson(`/api/locations/stale-branches?path=${encodeURIComponent(locationPath)}`),

  deleteStaleBranches: (
    locationPath: string,
    branches: string[]
  ): Promise<{ deleted: string[]; failed: { branch: string; error: string }[] }> =>
    requestJson("/api/locations/stale-branches/delete", {
      method: "POST",
      body: JSON.stringify({ path: locationPath, branches }),
    }),

  getResumableSession: (provider: AgentProvider, locationPath: string, label: string): Promise<{ hasSession: boolean }> =>
    requestJson(
      `/api/instances/resumable?provider=${encodeURIComponent(provider)}&path=${encodeURIComponent(locationPath)}&label=${encodeURIComponent(label)}`
    ),

  // POST /api/instances streams NDJSON progress (server/src/routes.ts). Phase-1 validation
  // still fails as a normal JSON error with its status code (handled below, before the body
  // is read); phase-2 execution failures arrive as an `error` event inside the 201 body and
  // consumeLaunchStream turns them back into a thrown ApiError.
  createInstance: async (
    payload: CreateInstancePayload,
    onProgress?: (event: LaunchEvent) => void
  ): Promise<Instance> => {
    const response: Response = await fetch("/api/instances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (response.status === 401) {
      onUnauthorized?.();
    }
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      throw new ApiError(body.error ?? `Error ${response.status}`, response.status);
    }
    if (response.body === null) {
      // No streaming body available (a proxy or test shim that buffers). Fall back to the
      // plain JSON contract: the server still ends the stream with a `done`/`error` line,
      // and the last non-empty line is what matters.
      const text: string = await response.text();
      const lastLine: string = text.trim().split("\n").filter((line) => line.trim() !== "").pop() ?? "";
      const event = JSON.parse(lastLine) as { type?: string; instance?: Instance; error?: string; message?: string };
      if (event.type === "done" && event.instance !== undefined) {
        return event.instance;
      }
      throw new ApiError(event.message ?? event.error ?? "Instance creation failed.", 500);
    }
    return consumeLaunchStream(response.body, onProgress);
  },

  updateInstance: (instanceId: string, payload: UpdateInstancePayload): Promise<Instance> =>
    requestJson(`/api/instances/${instanceId}`, { method: "PATCH", body: JSON.stringify(payload) }),

  reorderInstances: (order: string[]): Promise<Instance[]> =>
    requestJson("/api/instances/order", { method: "PUT", body: JSON.stringify({ order }) }),

  // 204 means a plain delete; 200 carries a warning (a worktree that was kept).
  deleteInstance: async (instanceId: string, children?: "close" | "detach"): Promise<{ warning?: string }> =>
    (await requestJson<{ warning?: string } | undefined>(
      `/api/instances/${instanceId}${children === undefined ? "" : `?children=${children}`}`,
      { method: "DELETE" }
    )) ?? {},

  detachInstance: (instanceId: string): Promise<{ id: string }> =>
    requestJson(`/api/instances/${instanceId}/detach`, { method: "POST" }),

  restartInstance: (instanceId: string): Promise<RestartResult> =>
    requestJson(`/api/instances/${instanceId}/restart`, { method: "POST" }),

  getTunnel: (): Promise<TunnelStatus> => requestJson("/api/tunnel"),

  startTunnel: (): Promise<TunnelStatus> => requestJson("/api/tunnel/start", { method: "POST" }),

  stopTunnel: (): Promise<TunnelStatus> => requestJson("/api/tunnel/stop", { method: "POST" }),

  getTunnelLogs: async (): Promise<string> => {
    const response: Response = await fetch("/api/tunnel/logs");
    if (response.status === 401) {
      onUnauthorized?.();
    }
    if (!response.ok) {
      throw new ApiError(`Error ${response.status}`, response.status);
    }
    return response.text();
  },

  getLanAddress: (): Promise<LanAddress> => requestJson("/api/lan-address"),
};
