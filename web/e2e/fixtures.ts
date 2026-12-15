import type { Page, Route } from "@playwright/test";
import type {
  AgentStatesResponse,
  DashboardConfig,
  Instance,
  LiveStatus,
  LocationBranches,
  LocationInfo,
  UpdateStatus,
} from "../src/types";

export const FIXED_ISO = "2026-03-02T12:00:00.000Z";
const FIXED_EPOCH_SECONDS: number = Date.parse(FIXED_ISO) / 1000;

export const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
  { width: 1024, height: 768 },
  { width: 768, height: 1024 },
  { width: 767, height: 844 },
  { width: 400, height: 844 },
  { width: 390, height: 844 },
  { width: 375, height: 812 },
] as const;
export const THEMES = ["light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

// The app's own breakpoint (web/src/hooks/useIsMobile.ts).
export const isMobileWidth = (width: number): boolean => width <= 767;

const LOCATION_PATH = "/Users/dev/projects/shop";

function makeInstance(id: string, label: string, provider: Instance["provider"], extra: Partial<Instance> = {}): Instance {
  return {
    id,
    label,
    locationPath: LOCATION_PATH,
    tmuxSession: `e2e-${label}`,
    provider,
    command: provider,
    model: null,
    effort: null,
    fontSize: 13,
    createdAt: FIXED_ISO,
    ...extra,
  };
}

// instances[0] becomes the app's active instance on load, so the mobile terminal test taps a
// different one ("web-app") to prove the tap, not the load, opened its socket.
export const INSTANCES: Instance[] = [
  makeInstance("e2e-1", "api-gateway", "claude"),
  makeInstance("e2e-2", "web-app", "claude"),
  makeInstance("e2e-3", "data-pipeline", "codex"),
  makeInstance("e2e-4", "docs-site", "claude"),
  makeInstance("e2e-5", "scratch", "custom", { shellOnly: true }),
];
export const MOBILE_TERMINAL_TARGET = "web-app";

const AGENT_STATES: AgentStatesResponse = {
  "e2e-1": { state: "waiting", updatedAt: FIXED_ISO },
  "e2e-2": { state: "working", updatedAt: FIXED_ISO },
  "e2e-3": { state: "working", updatedAt: FIXED_ISO },
  "e2e-4": { state: "idle", updatedAt: FIXED_ISO },
};

const CONFIG: DashboardConfig = {
  locations: [LOCATION_PATH],
  enabledProviders: ["claude", "codex", "cursor", "custom"],
  configured: true,
};

export const UPDATE_STATUS: UpdateStatus = {
  startedAtCommit: "aaaaaaa",
  currentCommit: "aaaaaaa",
  remoteCommit: "aaaaaaa",
  currentSubject: "Current commit",
  remoteSubject: "Current commit",
  changelog: [],
  updateAvailable: false,
  pendingRestart: false,
  restartKind: "none",
  blockedReason: null,
  lastCheckAt: FIXED_ISO,
  lastError: null,
  currentVersion: "2.0.1",
  remoteVersion: "2.0.1",
  requiredUpdate: false,
  diverged: false,
  localOnlyCommits: [],
  resetLosesWork: false,
  publishedCommit: "aaaaaaa",
  frontendPublishPending: false,
  frontendPublishError: null,
};

// A required update that cannot apply because local history diverged: shows the required-update
// banner (desktop and mobile) and, in the update screen, the "Reset to origin/main" action.
// Installed per test with page.route, never merged into UPDATE_STATUS (that would change every
// other screen).
export const BLOCKED_REQUIRED_UPDATE_STATUS: UpdateStatus = {
  ...UPDATE_STATUS,
  remoteCommit: "bbbbbbb",
  remoteSubject: "Newer upstream commit",
  updateAvailable: true,
  requiredUpdate: true,
  diverged: true,
  resetLosesWork: true,
  blockedReason: "Local history diverged from origin/main",
  localOnlyCommits: [
    { hash: "c".repeat(40), shortHash: "ccccccc", date: FIXED_ISO, subject: "Local experiment" },
    { hash: "d".repeat(40), shortHash: "ddddddd", date: FIXED_ISO, subject: "Another local change" },
  ],
};

export const STALE_BRANCHES = {
  isGitRepo: true,
  currentBranch: "main",
  candidates: [{ branch: "feature/checkout" }, { branch: "fix/old-login", worktreePath: "/Users/dev/worktrees/old-login" }],
};

function liveStatusFor(instanceId: string): LiveStatus {
  const common = {
    available: true,
    live: true,
    cwd: LOCATION_PATH,
    branch: "feature/checkout",
    gitAdded: 42,
    gitRemoved: 7,
    contextPct: 38,
    contextUsed: 76000,
    contextSize: 200000,
    inputTokens: 120000,
    outputTokens: 18000,
    sessionCostUsd: 1.32,
    fiveHourPct: 24,
    fiveHourResetsAt: FIXED_EPOCH_SECONDS + 3 * 3600,
    sevenDayPct: 51,
    sevenDayResetsAt: FIXED_EPOCH_SECONDS + 3 * 86400,
    updatedAt: FIXED_ISO,
  } satisfies LiveStatus;
  if (instanceId === "e2e-3") {
    return { ...common, provider: "codex", model: "gpt-5-codex", effort: "high" };
  }
  if (instanceId === "e2e-5") {
    return { available: false, reason: "no-agent" };
  }
  return { ...common, provider: "claude", model: "claude-opus-4-5", effort: "high" };
}

// "setup" is first run: not configured and no instances yet. "empty" is configured with no instances.
export type Scenario = "app" | "login" | "setup" | "empty";

export interface RecordedRequest {
  method: string;
  path: string;
  body: unknown;
}

export interface MockOptions {
  // Makes /api/update/check announce a new remote commit, so the rail's update popover opens.
  updateAvailable?: boolean;
  // Every PATCH, PUT and DELETE the app sends lands here.
  requests?: RecordedRequest[];
}

// Paths the login scenario answers with 401 on purpose; their "Failed to load resource"
// console lines are the only console errors a test may ignore.
export const LOGIN_401_PATHS: readonly string[] = ["/api/config", "/api/instances", "/api/update/check"];

function json(route: Route, body: unknown, status = 200): Promise<void> {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

// Answers every /api call in the browser, so no server (and no tmux) is needed. Any call that is
// not listed is recorded and answered 404; the test fails on a non-empty list.
export async function mockApi(page: Page, scenario: Scenario, options: MockOptions = {}): Promise<string[]> {
  const unmocked: string[] = [];
  // Mutations change this list because the app re-reads GET /api/instances every 5 s and would
  // otherwise undo a rename, a reorder or a delete under the test.
  let instances: Instance[] = scenario === "empty" || scenario === "setup" ? [] : INSTANCES.map((instance) => ({ ...instance }));
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const request = route.request();
      const { pathname } = new URL(request.url());
      const key = `${request.method()} ${pathname}`;
      if (scenario === "login") {
        if (LOGIN_401_PATHS.includes(pathname)) {
          return json(route, { error: "Unauthorized" }, 401);
        }
      } else if (key === "GET /api/config") {
        return json(route, scenario === "setup" ? { locations: [], enabledProviders: CONFIG.enabledProviders, configured: false } : CONFIG);
      } else if (key === "GET /api/instances") {
        return json(route, instances);
      } else if (key === "POST /api/instances") {
        const body = request.postDataJSON() as { label?: string };
        const created: Instance = { ...INSTANCES[0], id: `created-${instances.length + 1}`, label: body.label ?? "created" };
        instances = [...instances, created];
        // The server answers a launch as lines of JSON that end with `done`.
        return route.fulfill({ status: 200, contentType: "application/x-ndjson", body: `${JSON.stringify({ type: "done", instance: created })}\n` });
      } else if (key === "POST /api/update/check") {
        return json(
          route,
          options.updateAvailable === true
            ? { ...UPDATE_STATUS, remoteCommit: "bbbbbbb", updateAvailable: true }
            : UPDATE_STATUS,
        );
      } else if (key === "PUT /api/instances/order") {
        const { order } = request.postDataJSON() as { order: string[] };
        options.requests?.push({ method: "PUT", path: pathname, body: { order } });
        instances = order.map((id) => instances.find((instance) => instance.id === id) as Instance);
        return json(route, instances);
      } else if (key === "GET /api/instances/agent-states") {
        return json(route, AGENT_STATES);
      } else if (key === "GET /api/activity") {
        return json(route, []);
      } else if (key === "GET /api/instances/pr-events") {
        return json(route, {});
      } else if (key === "GET /api/locations") {
        return json(route, [{ path: LOCATION_PATH, folderName: "shop" }] satisfies LocationInfo[]);
      } else if (key === "GET /api/locations/branches") {
        return json(route, {
          isGitRepo: true,
          branches: ["main", "feature/checkout"],
          currentBranch: "main",
        } satisfies LocationBranches);
      } else if (key === "GET /api/locations/stale-branches") {
        return json(route, STALE_BRANCHES);
      } else if (key === "GET /api/instances/resumable") {
        return json(route, { hasSession: false });
      } else if (key === "GET /api/locations/exists") {
        return json(route, { exists: true });
      }
      const mutationMatch = /^\/api\/instances\/([^/]+)$/.exec(pathname);
      if (mutationMatch !== null && (request.method() === "PATCH" || request.method() === "DELETE")) {
        const [, instanceId] = mutationMatch;
        const body: unknown = request.method() === "PATCH" ? request.postDataJSON() : null;
        options.requests?.push({ method: request.method(), path: pathname, body });
        if (request.method() === "DELETE") {
          instances = instances.filter((instance) => instance.id !== instanceId);
          return route.fulfill({ status: 204 });
        }
        instances = instances.map((instance) => (instance.id === instanceId ? { ...instance, ...(body as object) } : instance));
        return json(route, instances.find((instance) => instance.id === instanceId));
      }
      if (request.method() === "GET" && /^\/api\/instances\/[^/]+\/session-data$/.test(pathname)) {
        return json(route, { snapshot: null, stale: false, updatedAt: null });
      }
      const instanceMatch = /^\/api\/instances\/([^/]+)\/(live-status|git)$/.exec(pathname);
      if (scenario === "app" && request.method() === "GET" && instanceMatch !== null) {
        const [, instanceId, endpoint] = instanceMatch;
        return json(route, endpoint === "git" ? { cwd: LOCATION_PATH, branch: "feature/checkout" } : liveStatusFor(instanceId));
      }
      unmocked.push(key);
      return json(route, {}, 404);
    },
  );
  return unmocked;
}

export interface SocketStub {
  // Instance ids whose terminal socket received its first ping and got text plus the pong.
  readonly readyIds: Set<string>;
  // How many sockets each instance has opened: a rise means its terminal reconnected or remounted.
  readonly opens: Map<string, number>;
}

// Stands in for /ws/terminal/:id. The pathname check (not a URL glob) keeps the query string out
// of the match and leaves Vite's own HMR socket alone.
export async function stubTerminalSocket(page: Page): Promise<SocketStub> {
  const readyIds = new Set<string>();
  const opens = new Map<string, number>();
  await page.routeWebSocket(
    (url) => url.pathname.startsWith("/ws/"),
    (socket) => {
      const instanceId: string = new URL(socket.url()).pathname.split("/").pop() ?? "";
      opens.set(instanceId, (opens.get(instanceId) ?? 0) + 1);
      let greeted = false;
      socket.onMessage((message) => {
        if (typeof message !== "string" || !message.includes('"ping"')) {
          return;
        }
        if (!greeted) {
          greeted = true;
          socket.send("\x1b[32m$\x1b[0m npm test\r\n");
          socket.send("  12 passing (340ms)\r\n");
        }
        // An empty binary frame is the server's pong.
        socket.send(Buffer.alloc(0));
        readyIds.add(instanceId);
      });
    },
  );
  return { readyIds, opens };
}

// ---- Response table for the state specs (states.e2e.ts) ----
// Registered on top of mockApi, so every key it does not own falls back to the base mocks.

export interface TableReply {
  status?: number;
  body?: unknown;
  // Fails the request at the network level (fetch rejects with a TypeError).
  abort?: boolean;
}

export interface ApiTable {
  // Answers every later request for the key until cleared.
  set: (key: string, reply: TableReply) => void;
  // Answers only the next request for the key, ahead of `set`.
  queue: (key: string, reply: TableReply) => void;
  // Stops answering the key, so it falls back to the base mock.
  clear: (key: string) => void;
  // Parks the next request for the key until release() is called.
  hold: (key: string) => { release: (reply: TableReply) => void };
  calls: (key: string) => number;
}

export async function installApiTable(page: Page): Promise<ApiTable> {
  const sticky = new Map<string, TableReply>();
  const queued = new Map<string, TableReply[]>();
  const holds = new Map<string, Promise<TableReply>>();
  const callCounts = new Map<string, number>();

  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const request = route.request();
      const key = `${request.method()} ${new URL(request.url()).pathname}`;
      const owned: boolean = sticky.has(key) || (queued.get(key)?.length ?? 0) > 0 || holds.has(key);
      if (!owned) {
        return route.fallback();
      }
      callCounts.set(key, (callCounts.get(key) ?? 0) + 1);
      let reply: TableReply | undefined;
      const held = holds.get(key);
      if (held !== undefined) {
        holds.delete(key);
        reply = await held;
      } else {
        reply = queued.get(key)?.shift() ?? sticky.get(key);
      }
      if (reply === undefined) {
        return route.fallback();
      }
      if (reply.abort === true) {
        return route.abort("failed");
      }
      return json(route, reply.body ?? {}, reply.status ?? 200);
    },
  );

  return {
    set: (key, reply) => void sticky.set(key, reply),
    queue: (key, reply) => void queued.set(key, [...(queued.get(key) ?? []), reply]),
    clear: (key) => {
      sticky.delete(key);
      queued.delete(key);
    },
    hold: (key) => {
      let release: (reply: TableReply) => void = () => undefined;
      holds.set(key, new Promise<TableReply>((resolve) => (release = resolve)));
      return { release: (reply) => release(reply) };
    },
    calls: (key) => callCounts.get(key) ?? 0,
  };
}

export const REMOTE_COMMIT = "bbbbbbb1234567890abcdef1234567890abcdef0";

export function makeUpdateStatus(overrides: Partial<UpdateStatus> = {}): UpdateStatus {
  return { ...UPDATE_STATUS, ...overrides };
}

const CHANGELOG = [
  { hash: "c91aa20aaaa", shortHash: "c91aa20", date: "2026-03-01", subject: "Add provider status improvements" },
  { hash: "fa418a3bbbb", shortHash: "fa418a3", date: "2026-02-28", subject: "Improve mobile terminal chrome" },
  { hash: "311cdb7cccc", shortHash: "311cdb7", date: "2026-02-27", subject: "Fix update polling state" },
];

export const UPDATE_STATES = {
  current: makeUpdateStatus(),
  available: makeUpdateStatus({ updateAvailable: true, remoteCommit: REMOTE_COMMIT, remoteSubject: "Add provider status improvements", changelog: CHANGELOG }),
  restart: makeUpdateStatus({ pendingRestart: true, restartKind: "auto", remoteCommit: REMOTE_COMMIT }),
  blocked: makeUpdateStatus({ updateAvailable: true, remoteCommit: REMOTE_COMMIT, changelog: CHANGELOG, blockedReason: "Local changes prevent updating." }),
  diverged: makeUpdateStatus({
    diverged: true,
    remoteCommit: REMOTE_COMMIT,
    blockedReason: "Local commits have diverged from origin/main.",
    resetLosesWork: true,
    localOnlyCommits: [
      { hash: "d1d1d1d1111", shortHash: "d1d1d1d", date: "2026-03-01", subject: "Local experiment" },
      { hash: "e2e2e2e2222", shortHash: "e2e2e2e", date: "2026-02-28", subject: "Draft of a new panel" },
    ],
  }),
} as const;

// What the banner needs to show up on first load, before the modal's own check runs.
export const REQUIRED_BLOCKED = makeUpdateStatus({
  updateAvailable: true,
  requiredUpdate: true,
  remoteCommit: REMOTE_COMMIT,
  changelog: CHANGELOG,
  blockedReason: "Local changes prevent updating.",
});
export const REQUIRED_OPEN = makeUpdateStatus({ updateAvailable: true, requiredUpdate: true, remoteCommit: REMOTE_COMMIT, changelog: CHANGELOG });
