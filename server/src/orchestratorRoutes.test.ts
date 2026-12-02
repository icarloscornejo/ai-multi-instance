import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { DashboardState, InstanceRecord } from "./types";

// Same shape as instancesRoute.test.ts: the store is replaced by a load/clone/save loop over one
// in-memory state, so what a route saves is what the next request reads. The pure helpers of the
// real store module stay real.
vi.mock("./store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./store")>();
  const state: { current: DashboardState | null } = { current: null };
  let updateQueueTail: Promise<unknown> = Promise.resolve();
  const loadState = vi.fn(async () => state.current as DashboardState);
  const saveState = vi.fn(async (next: DashboardState) => {
    state.current = structuredClone(next);
  });
  const updateState = vi.fn(
    async (mutator: (draft: DashboardState) => Promise<{ result: unknown; nextState?: DashboardState }>) => {
      const myTurn: Promise<unknown> = updateQueueTail.then(async () => {
        const draft = structuredClone(state.current as DashboardState);
        const outcome = await mutator(draft);
        if (outcome.nextState !== undefined) await saveState(outcome.nextState);
        return outcome.result;
      });
      updateQueueTail = myTurn.then(
        () => undefined,
        () => undefined
      );
      return myTurn;
    }
  );
  return { ...actual, loadState, saveState, updateState, __state: state };
});
vi.mock("./paths", () => ({ pathExists: vi.fn() }));
vi.mock("./terminal", () => ({ initializeInstanceSession: vi.fn() }));
vi.mock("./tmux", () => ({
  getOriginalPanePid: vi.fn(),
  getPaneCurrentPath: vi.fn(),
  getSessionPresence: vi.fn(),
  killSession: vi.fn(),
}));
vi.mock("./tunnel", () => ({ getTunnelStatus: vi.fn(), readTunnelLog: vi.fn(), startTunnel: vi.fn(), stopTunnel: vi.fn() }));
vi.mock("./updater", () => ({ applyUpdate: vi.fn(), checkForUpdate: vi.fn(), getUpdateStatus: vi.fn(), resetToRemote: vi.fn() }));
// A requireAuth that really refuses a request with no session cookie, so the tests can tell the
// token path apart from the password path. The cookie logic itself is covered in authRoutes.test.ts.
vi.mock("./auth", () => ({
  AUTH_COOKIE_NAME: "ccdash_auth",
  isAuthEnabled: () => true,
  requireAuth: (request: express.Request, response: express.Response, next: express.NextFunction) => {
    if (request.headers.cookie === "ccdash_auth=valid") {
      next();
      return;
    }
    response.status(401).json({ error: "Not authenticated" });
  },
  checkPassword: vi.fn(),
  issueToken: vi.fn(),
  readCookie: vi.fn(),
  setStoredPassword: vi.fn(),
  verifyToken: vi.fn(),
  isLoginLocked: vi.fn(),
  isPasswordFromEnv: vi.fn(),
  recordFailedLogin: vi.fn(),
  resetFailedLogins: vi.fn(),
  clearAllFailedLogins: vi.fn(),
  rotateSecret: vi.fn(),
}));
vi.mock("./git", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./git")>();
  return { ...actual, runGit: vi.fn(), branchUpstream: vi.fn(), currentBranch: vi.fn() };
});
vi.mock("./reviewRequests", () => ({ reviewRequestFor: vi.fn() }));
vi.mock("./prEventsPoller", () => ({ getPrEventsStatus: vi.fn(() => ({})) }));
vi.mock("./githubToken", () => ({ resolveGithubToken: vi.fn(), invalidateToken: vi.fn() }));

import * as storeModule from "./store";
import { pathExists } from "./paths";
import { initializeInstanceSession } from "./terminal";
import { getPaneCurrentPath, getSessionPresence, killSession } from "./tmux";
import { currentBranch } from "./git";
import { hashToken } from "./orchestrator";
import { apiRouter } from "./routes";

const COOKIE = { cookie: "ccdash_auth=valid" };
const initMock = vi.mocked(initializeInstanceSession);
const stateHolder = (storeModule as unknown as { __state: { current: DashboardState | null } }).__state;

let server: ReturnType<express.Express["listen"]>;
let baseUrl: string;

function baseState(instances: InstanceRecord[] = []): DashboardState {
  return {
    schemaVersion: 3,
    config: { locations: ["/work/repo"], enabledProviders: ["claude", "codex"] },
    instances,
    sessionsByKey: {},
  } as unknown as DashboardState;
}

function makeInstance(overrides: Partial<InstanceRecord> = {}): InstanceRecord {
  return {
    id: "aaaa1111",
    label: "repo",
    locationPath: "/work/repo",
    tmuxSession: "ccdash-aaaa1111",
    provider: "claude",
    command: "claude",
    model: null,
    effort: null,
    fontSize: 13,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  } as InstanceRecord;
}

function makeOrchestrator(token: string, id: string, label: string): InstanceRecord {
  return makeInstance({
    id,
    label,
    tmuxSession: `ccdash-${id}`,
    orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 30 } },
    tokenHash: hashToken(token),
  });
}

function savedState(): DashboardState {
  return stateHolder.current as DashboardState;
}

async function readNdjson(response: Response): Promise<Record<string, unknown>[]> {
  return (await response.text())
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function createRequest(body: Record<string, unknown>): Promise<Response> {
  return fetch(`${baseUrl}/instances`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...COOKIE },
    body: JSON.stringify(body),
  });
}

function persistingInit(): void {
  initMock.mockImplementation(async (_instance, onSessionCreated) => {
    await onSessionCreated?.();
  });
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/", apiRouter);
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
});

beforeEach(() => {
  stateHolder.current = baseState();
  initMock.mockReset();
  vi.mocked(killSession).mockReset().mockResolvedValue(undefined);
  vi.mocked(getSessionPresence).mockReset().mockResolvedValue("absent");
  vi.mocked(getPaneCurrentPath).mockReset().mockResolvedValue("/work/repo");
  vi.mocked(currentBranch).mockReset().mockResolvedValue(null);
  vi.mocked(pathExists).mockReset().mockResolvedValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.HOST;
});

describe("creating an orchestrator", () => {
  it("stores only the token hash, hands the token to the session environment and hides the hash", async () => {
    persistingInit();
    const consoleSpies = (["log", "info", "warn", "error"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined)
    );

    const response = await createRequest({
      locationPath: "/work/repo",
      label: "boss",
      orchestrator: { config: { maxChildren: 3 } },
    });
    expect(response.status).toBe(201);
    const events = await readNdjson(response);
    const done = events.at(-1) as { type: string; instance: Record<string, unknown> };
    expect(done.type).toBe("done");

    const extraEnvironment = initMock.mock.calls[0][3] as Record<string, string>;
    expect(Object.keys(extraEnvironment).sort()).toEqual(["MI_INSTANCE_ID", "MI_TOKEN", "MI_URL"]);
    expect(extraEnvironment.MI_TOKEN).toMatch(/^[0-9a-f]{64}$/);
    expect(extraEnvironment.MI_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api$/);
    expect(extraEnvironment.MI_INSTANCE_ID).toBe(done.instance.id);

    const stored = savedState().instances[0];
    expect(stored.tokenHash).toBe(createHash("sha256").update(extraEnvironment.MI_TOKEN).digest("hex"));
    expect(stored.orchestrator?.config).toEqual({ maxChildren: 3, idleThresholdMinutes: 10, historyRetentionDays: 30 });
    expect(JSON.stringify(savedState())).not.toContain(extraEnvironment.MI_TOKEN);

    expect("tokenHash" in done.instance).toBe(false);
    const everythingLogged = JSON.stringify(consoleSpies.flatMap((spy) => spy.mock.calls));
    expect(everythingLogged).not.toContain(extraEnvironment.MI_TOKEN);
  });

  it("does not pass any environment for a normal instance", async () => {
    persistingInit();
    const response = await createRequest({ locationPath: "/work/repo", label: "plain" });
    expect(response.status).toBe(201);
    await response.text();
    expect(initMock.mock.calls[0][3]).toBeUndefined();
    expect(savedState().instances[0].tokenHash).toBeUndefined();
  });

  it("answers 400 before any side effect for a shell only orchestrator or a config out of bounds", async () => {
    for (const body of [
      { locationPath: "/work/repo", shellOnly: true, orchestrator: {} },
      { locationPath: "/work/repo", orchestrator: { config: { maxChildren: 0 } } },
      { locationPath: "/work/repo", orchestrator: { config: { idleThresholdMinutes: 1441 } } },
      { locationPath: "/work/repo", orchestrator: null },
    ]) {
      const response = await createRequest(body);
      expect(response.status).toBe(400);
    }
    expect(initMock).not.toHaveBeenCalled();
    expect(savedState().instances).toHaveLength(0);
  });

  it("answers 409 when MI listens on an address the token routes would refuse", async () => {
    process.env.HOST = "203.0.113.5";
    const response = await createRequest({ locationPath: "/work/repo", orchestrator: {} });
    expect(response.status).toBe(409);
    expect(initMock).not.toHaveBeenCalled();
  });
});

describe("tokenHash never leaves the server", () => {
  beforeEach(() => {
    stateHolder.current = baseState([makeOrchestrator("secret", "orch0001", "boss"), makeInstance({ id: "bbbb2222", tmuxSession: "ccdash-bbbb2222", label: "other" })]);
  });

  it("is absent from GET /instances, PATCH and PUT /instances/order", async () => {
    const list = await fetch(`${baseUrl}/instances`, { headers: COOKIE });
    expect(JSON.stringify(await list.json())).not.toContain("tokenHash");

    const patch = await fetch(`${baseUrl}/instances/orch0001`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...COOKIE },
      body: JSON.stringify({ label: "renamed" }),
    });
    expect(patch.status).toBe(200);
    expect(JSON.stringify(await patch.json())).not.toContain("tokenHash");

    const reorder = await fetch(`${baseUrl}/instances/order`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...COOKIE },
      body: JSON.stringify({ order: ["bbbb2222", "orch0001"] }),
    });
    expect(reorder.status).toBe(200);
    expect(JSON.stringify(await reorder.json())).not.toContain("tokenHash");
    // The hash is still persisted: hiding it is a property of the responses only.
    expect(savedState().instances.find((instance) => instance.id === "orch0001")?.tokenHash).toBe(hashToken("secret"));
  });
});

describe("deleting an orchestrator", () => {
  it("detaches its children, keeps them as normal instances and kills the token", async () => {
    stateHolder.current = baseState([
      makeOrchestrator("secret", "orch0001", "boss"),
      makeInstance({ id: "cccc3333", tmuxSession: "ccdash-cccc3333", label: "kid-a", parentId: "orch0001", tag: { label: "MI-1" } }),
      makeInstance({ id: "dddd4444", tmuxSession: "ccdash-dddd4444", label: "kid-b", parentId: "orch0001" }),
      makeOrchestrator("other-secret", "orch0002", "other boss"),
    ]);

    const response = await fetch(`${baseUrl}/instances/orch0001`, { method: "DELETE", headers: COOKIE });
    expect(response.status).toBe(204);

    const remaining = savedState().instances;
    expect(remaining.map((instance) => instance.id)).toEqual(["cccc3333", "dddd4444", "orch0002"]);
    expect(remaining.every((instance) => instance.parentId === undefined)).toBe(true);
    expect(remaining.find((instance) => instance.id === "cccc3333")?.tag).toEqual({ label: "MI-1" });

    const oldToken = await fetch(`${baseUrl}/orchestrator/children`, { headers: { authorization: "Bearer secret" } });
    expect(oldToken.status).toBe(401);
    const otherToken = await fetch(`${baseUrl}/orchestrator/children`, { headers: { authorization: "Bearer other-secret" } });
    expect(otherToken.status).not.toBe(401);
  });
});

describe("token authentication scope", () => {
  beforeEach(() => {
    stateHolder.current = baseState([makeOrchestrator("secret", "orch0001", "boss")]);
  });

  const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });

  it("refuses a missing, wrong or password-only credential on the child routes", async () => {
    expect((await fetch(`${baseUrl}/orchestrator/children`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/orchestrator/children`, { headers: bearer("wrong") })).status).toBe(401);
    expect((await fetch(`${baseUrl}/orchestrator/children`, { headers: COOKIE })).status).toBe(401);
  });

  it("lets a valid token past the password gate on the child routes only", async () => {
    expect((await fetch(`${baseUrl}/orchestrator/children`, { headers: bearer("secret") })).status).not.toBe(401);
    for (const path of ["/instances", "/config", "/locations", "/update-status", "/auth/revoke-all"]) {
      const response = await fetch(`${baseUrl}${path}`, { headers: bearer("secret") });
      expect(response.status, path).toBe(401);
    }
  });

  it("answers 403 to a valid token that came through the public tunnel", async () => {
    const response = await fetch(`${baseUrl}/orchestrator/children`, {
      headers: { ...bearer("secret"), "cf-connecting-ip": "198.51.100.7" },
    });
    expect(response.status).toBe(403);
  });
});
