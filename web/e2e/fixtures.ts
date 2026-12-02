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

const UPDATE_STATUS: UpdateStatus = {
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
