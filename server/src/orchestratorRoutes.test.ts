import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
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
// Never the CLIs installed on this machine.
vi.mock("./agentCli", () => ({ findExecutable: vi.fn(async () => "found"), findExecutableRecently: vi.fn(async () => "found"), checkModelAndEffort: vi.fn(async () => ({})) }));
vi.mock("./terminal", () => ({ initializeInstanceSession: vi.fn() }));
// Closing an instance removes its data files: never under the real home.
vi.mock("./sessionData", () => ({ readSessionData: vi.fn(), removeSessionData: vi.fn(async () => undefined) }));
// Flipped by the tests of a dashboard with no password.
const authMode = vi.hoisted(() => ({ passwordless: false }));
vi.mock("./tmux", () => ({
  capturePane: vi.fn(async () => ["─".repeat(40), "❯ ", "─".repeat(40)].join("\n")),
  assertPasteable: (text: string) => {
    if (text.includes("\u001b")) throw new Error("Refusing to paste text with an escape character");
  },
  getOriginalPaneId: vi.fn(),
  getOriginalPanePid: vi.fn(),
  getPaneCurrentPath: vi.fn(),
  getSessionPresence: vi.fn(),
  killSession: vi.fn(),
  lastPasteAt: vi.fn(),
  hasUnsubmittedPaste: vi.fn(),
  pasteToSession: vi.fn(),
  lastClientInput: vi.fn(async () => null),
  isPaneInMode: vi.fn(async () => false),
  submitPaste: vi.fn(),
}));
vi.mock("./agentState", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./agentState")>()),
  probePaneAgent: vi.fn(),
  readAgentStateFile: vi.fn(),
  resolveAgentStates: vi.fn(),
}));
vi.mock("./tunnel", () => ({ getTunnelStatus: vi.fn(), readTunnelLog: vi.fn(), startTunnel: vi.fn(), stopTunnel: vi.fn() }));
vi.mock("./updater", () => ({ applyUpdate: vi.fn(), checkForUpdate: vi.fn(), getUpdateStatus: vi.fn(), resetToRemote: vi.fn() }));
// A requireAuth that really refuses a request with no session cookie, so the tests can tell the
// token path apart from the password path. The cookie logic itself is covered in authRoutes.test.ts.
vi.mock("./auth", () => ({
  AUTH_COOKIE_NAME: "ccdash_auth",
  isAuthEnabled: () => true,
  requireAuth: (request: express.Request, response: express.Response, next: express.NextFunction) => {
    if (authMode.passwordless || request.headers.cookie === "ccdash_auth=valid") {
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
vi.mock("./restartDeps", () => ({ realRestartDeps: vi.fn() }));
vi.mock("./reviewRequests", () => ({ reviewRequestFor: vi.fn() }));
vi.mock("./prEventsPoller", () => ({ getPrEventsStatus: vi.fn(() => ({})) }));
vi.mock("./githubToken", () => ({ resolveGithubToken: vi.fn(), invalidateToken: vi.fn() }));
// The close and create paths log history; this suite must never write the real data/history.json.
vi.mock("./history", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./history")>()),
  historyStore: {
    recordClosed: vi.fn(async () => true),
    logActivity: vi.fn(async () => undefined),
    list: vi.fn(async () => []),
    listActivity: vi.fn(async () => []),
    remove: vi.fn(async () => false),
    removeAll: vi.fn(async () => 0),
    purge: vi.fn(async () => ({ records: 0, activity: 0 })),
  },
}));

import * as storeModule from "./store";
import { pathExists } from "./paths";
import { checkModelAndEffort, findExecutable } from "./agentCli";
import { initializeInstanceSession } from "./terminal";
import { getOriginalPaneId, getPaneCurrentPath, getSessionPresence, killSession, pasteToSession } from "./tmux";
import { readAgentStateFile, resolveAgentStates } from "./agentState";
import { _resetChildMessageDeliveryForTests, _useChildMessageFileForTests, deliverQueuedMessages } from "./childMessage";
import { _useConductorReportsFileForTests, readConductorReports } from "./conductorReports";
import { currentBranch } from "./git";
import { readSessionData } from "./sessionData";
import { historyStore } from "./history";
import { hashToken, resetChildTracking } from "./orchestrator";
import { realRestartDeps } from "./restartDeps";
import { apiRouter, readReportBody } from "./routes";
import { listenOnFreePort } from "../../test-support/listen";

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

// The message queue of every test lives in a scratch folder, never in the real data/.
let messageFolder: string;

beforeEach(async () => {
  messageFolder = await fs.mkdtemp(path.join(os.tmpdir(), "mi-route-messages-"));
  _useChildMessageFileForTests(path.join(messageFolder, "child-messages.json"));
  _useConductorReportsFileForTests(path.join(messageFolder, "conductor-reports.json"));
  _resetChildMessageDeliveryForTests();
  vi.mocked(readAgentStateFile)
    .mockReset()
    .mockImplementation(async () =>
      JSON.stringify({ state: "idle", paneJobPid: 1, updatedAt: "2026-01-01T00:00:00Z", promptedAt: Date.now() }));
});

afterEach(async () => {
  await fs.rm(messageFolder, { recursive: true, force: true });
});

beforeAll(async () => {
  const app = express();
  app.use("/orchestrator/report", readReportBody);
  app.use(express.json());
  app.use("/", apiRouter);
  ({ server, baseUrl } = await listenOnFreePort(app));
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
  vi.mocked(getOriginalPaneId).mockReset().mockResolvedValue("%1");
  vi.mocked(pasteToSession).mockReset().mockResolvedValue({ submitted: true });
  vi.mocked(resolveAgentStates).mockReset().mockResolvedValue({});
  vi.mocked(findExecutable).mockReset().mockResolvedValue("found");
  vi.mocked(checkModelAndEffort).mockReset().mockResolvedValue({});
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

describe("deleting the same instance twice at once", () => {
  it("answers 204 to both, as it did before the close flow was shared", async () => {
    stateHolder.current = baseState([makeInstance({ id: "plain001", label: "plain", tmuxSession: "ccdash-plain001" })]);
    // Held kill: the second request finds the instance before the first one removes it.
    let releaseKill: () => void = () => undefined;
    const killHeld = new Promise<void>((resolve) => (releaseKill = resolve));
    vi.mocked(killSession).mockImplementation(() => killHeld);
    const requests = [1, 2].map(() => fetch(`${baseUrl}/instances/plain001`, { method: "DELETE", headers: COOKIE }));
    await vi.waitFor(() => expect(killSession).toHaveBeenCalled());
    // The second request has no observable "arrived" signal: let the loopback deliver it.
    for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve));
    releaseKill();
    expect((await Promise.all(requests)).map((response) => response.status)).toEqual([204, 204]);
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

describe("adding a location", () => {
  const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });
  const originalHome: string | undefined = process.env.HOME;
  let root: string;
  let repoFolder: string;

  const addLocation = (body: unknown, headers: Record<string, string> = bearer("secret")): Promise<Response> =>
    fetch(`${baseUrl}/orchestrator/locations`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "mi-location-"));
    repoFolder = path.join(root, "repo");
    await fs.mkdir(path.join(repoFolder, ".git"), { recursive: true });
    await fs.mkdir(path.join(root, "worktree"));
    await fs.writeFile(path.join(root, "worktree", ".git"), "gitdir: /elsewhere\n");
    await fs.mkdir(path.join(root, "plain"));
    await fs.writeFile(path.join(root, "file"), "x");
  });

  afterAll(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  beforeEach(async () => {
    // The suite mocks ./paths; these tests need the real folders checked.
    const actualPaths = await vi.importActual<typeof import("./paths")>("./paths");
    vi.mocked(pathExists).mockImplementation(actualPaths.pathExists);
    stateHolder.current = baseState([makeOrchestrator("secret", "orch0001", "boss")]);
    stateHolder.current.config.gitlabTokenEnv = { "gitlab.example.com": "SOME_TOKEN" };
  });

  afterEach(() => {
    process.env.HOME = originalHome;
  });

  it("appends a repository at the end and leaves the rest of the config alone, whatever the body carries", async () => {
    const before = structuredClone(savedState().config);
    const response = await addLocation({ path: repoFolder, locations: [], enabledProviders: ["codex"], gitlabTokenEnv: {} });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ location: repoFolder, added: true });
    expect(savedState().config).toEqual({ ...before, locations: ["/work/repo", repoFolder] });
  });

  it("changes nothing for a location already configured, however it is spelled", async () => {
    process.env.HOME = root;
    expect(await (await addLocation({ path: "  ~/repo/ " })).json()).toEqual({ location: repoFolder, added: true });
    vi.mocked(storeModule.saveState).mockClear();
    const again = await addLocation({ path: repoFolder });
    expect(await again.json()).toEqual({ location: repoFolder, added: false });
    expect(savedState().config.locations).toEqual(["/work/repo", repoFolder]);
    expect(storeModule.saveState).not.toHaveBeenCalled();
  });

  it("accepts a linked worktree, where .git is a file", async () => {
    expect((await addLocation({ path: path.join(root, "worktree") })).status).toBe(200);
  });

  it("answers 400 and saves nothing for anything that is not the top of a repository", async () => {
    const before = structuredClone(savedState().config);
    for (const body of [
      {},
      { path: "" },
      { path: "   " },
      { path: 7 },
      { path: path.join(root, "missing") },
      { path: path.join(root, "file") },
      { path: path.join(root, "plain") },
    ]) {
      const response = await addLocation(body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect((await response.json()).error).toBeTruthy();
    }
    expect(savedState().config).toEqual(before);
  });

  it("does not call a folder it cannot read missing", async () => {
    vi.spyOn(fs, "stat").mockRejectedValueOnce(Object.assign(new Error("denied"), { code: "EPERM" }));
    const response = await addLocation({ path: repoFolder });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe(`Cannot read the folder (EPERM): ${repoFolder}`);
  });

  it("refuses a missing, wrong, deleted or password-only credential, and the public tunnel", async () => {
    const body = { path: repoFolder };
    expect((await addLocation(body, {})).status).toBe(401);
    expect((await addLocation(body, bearer("wrong"))).status).toBe(401);
    expect((await addLocation(body, COOKIE)).status).toBe(401);
    expect((await addLocation(body, { ...bearer("secret"), "cf-connecting-ip": "198.51.100.7" })).status).toBe(403);
    stateHolder.current = baseState();
    expect((await addLocation(body)).status).toBe(401);
    expect(savedState().config.locations).toEqual(["/work/repo"]);
  });

  it("saves nothing when the orchestrator is deleted while the request is in flight", async () => {
    // The folder check runs after the token check and before the write.
    vi.mocked(pathExists).mockImplementationOnce(async () => {
      savedState().instances = [];
      return true;
    });
    expect((await addLocation({ path: repoFolder })).status).toBe(401);
    expect(savedState().config.locations).toEqual(["/work/repo"]);
  });

  it("does not open the owner routes to the token", async () => {
    for (const [method, route] of [["GET", "/config"], ["PUT", "/config"], ["GET", "/locations"], ["GET", "/instances"]]) {
      const response = await fetch(`${baseUrl}${route}`, { method, headers: bearer("secret") });
      expect(response.status, `${method} ${route}`).toBe(401);
    }
  });
});

describe("child sessions", () => {
  const bearerHeaders = { "Content-Type": "application/json", authorization: "Bearer secret" };
  const childRequest = (body: Record<string, unknown>, headers: Record<string, string> = bearerHeaders): Promise<Response> =>
    fetch(`${baseUrl}/orchestrator/children`, { method: "POST", headers, body: JSON.stringify(body) });
  const post = (path: string, body?: unknown): Promise<Response> =>
    fetch(`${baseUrl}/orchestrator/children${path}`, {
      method: "POST",
      headers: bearerHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const boss = (maxChildren?: number): InstanceRecord => {
    const record = makeOrchestrator("secret", "orch0001", "boss");
    if (maxChildren !== undefined) record.orchestrator = { config: { ...record.orchestrator!.config, maxChildren } };
    return record;
  };
  const kid = (id: string, parentId: string | undefined, overrides: Partial<InstanceRecord> = {}): InstanceRecord =>
    makeInstance({ id, label: `kid-${id}`, tmuxSession: `ccdash-${id}`, ...(parentId === undefined ? {} : { parentId }), ...overrides });

  beforeEach(() => {
    resetChildTracking();
    stateHolder.current = baseState([boss()]);
  });

  describe("create", () => {
    it("registers the child under the token's orchestrator and ignores identity keys in the body", async () => {
      persistingInit();
      const response = await childRequest({
        locationPath: "/work/repo", label: "kid", tag: { label: "MI-9", link: "https://jira.example/MI-9" },
        parentId: "someone-else", shellOnly: true, orchestrator: {}, resumeSession: true,
      });
      expect(response.status).toBe(201);
      const events = await readNdjson(response);
      const done = events.at(-1) as { type: string; instance: Record<string, unknown> };
      expect(done.type).toBe("done");
      const stored = savedState().instances.find((instance) => instance.label === "kid") as InstanceRecord;
      expect(stored.parentId).toBe("orch0001");
      expect(stored.tag).toEqual({ label: "MI-9", link: "https://jira.example/MI-9" });
      expect(stored.shellOnly).toBeUndefined();
      expect(stored.orchestrator).toBeUndefined();
      expect(stored.tokenHash).toBeUndefined();
      expect(initMock.mock.calls[0][3]).toBeUndefined();
      expect(done.instance.parentId).toBe("orch0001");
    });

    it("answers 400 before any side effect for a bad tag or a message the agent cannot take", async () => {
      for (const body of [
        { locationPath: "/work/repo", tag: { label: "" } },
        { locationPath: "/work/repo", provider: "cursor", message: "hi" },
        { locationPath: "/work/repo", message: "bad\u001b" },
        { locationPath: "/work/repo", message: 5 },
      ]) {
        expect((await childRequest(body)).status).toBe(400);
      }
      expect(initMock).not.toHaveBeenCalled();
    });

    it("creates a Codex child with its effort and first message", async () => {
      persistingInit();
      const done = (await readNdjson(await childRequest({ locationPath: "/work/repo", provider: "codex", model: "gpt-a", effort: "low", message: "hi" }))).at(-1) as {
        instance: { id: string; provider: string; effort: string };
      };
      expect(done.instance).toMatchObject({ provider: "codex", effort: "low" });
      const listed = await fetch(`${baseUrl}/orchestrator/children/${done.instance.id}/messages`, { headers: bearerHeaders });
      expect(await listed.json()).toEqual([expect.objectContaining({ status: "queued" })]);
    });

    it("refuses a wrong model with 400 and a missing CLI with 409, before any side effect", async () => {
      vi.mocked(checkModelAndEffort).mockResolvedValueOnce({ error: "Unknown model 'x'." });
      expect((await childRequest({ locationPath: "/work/repo", provider: "codex", model: "x" })).status).toBe(400);
      vi.mocked(findExecutable).mockResolvedValueOnce("missing");
      const missing = await childRequest({ locationPath: "/work/repo", provider: "codex" });
      expect(missing.status).toBe(409);
      expect(((await missing.json()) as { error: string }).error).toContain("npm install -g @openai/codex");
      expect(initMock).not.toHaveBeenCalled();
    });

    it("warns, and still creates, when the model cannot be checked", async () => {
      persistingInit();
      vi.mocked(checkModelAndEffort).mockResolvedValueOnce({ warning: "The model could not be checked." });
      const events = await readNdjson(await childRequest({ locationPath: "/work/repo", provider: "codex", model: "x" }));
      expect(events).toContainEqual(expect.objectContaining({ type: "step-warning", message: "The model could not be checked." }));
      expect(events.at(-1)?.type).toBe("done");
    });

    it("checks nothing without --provider, and no executable for a custom command", async () => {
      persistingInit();
      await (await childRequest({ locationPath: "/work/repo", label: "plain", model: "whatever" })).text();
      await (await childRequest({ locationPath: "/work/repo", label: "own", provider: "codex", command: "/bin/wrap.sh" })).text();
      expect(findExecutable).not.toHaveBeenCalled();
    });

    it("lets exactly maxChildren of many parallel creates through, the rest get 409 with no side effect", async () => {
      stateHolder.current = baseState([boss(2)]);
      persistingInit();
      const responses = await Promise.all(
        [1, 2, 3, 4, 5].map((index) => childRequest({ locationPath: "/work/repo", label: `parallel-${index}` }))
      );
      const statuses = responses.map((response) => response.status).sort();
      expect(statuses).toEqual([201, 201, 409, 409, 409]);
      await Promise.all(responses.map((response) => response.text()));
      expect(initMock).toHaveBeenCalledTimes(2);
      expect(savedState().instances.filter((instance) => instance.parentId === "orch0001")).toHaveLength(2);
    });

    it("does not keep a slot for a create that was rejected during validation", async () => {
      stateHolder.current = baseState([boss(1)]);
      persistingInit();
      expect((await childRequest({ locationPath: "/elsewhere" })).status).toBe(400);
      const response = await childRequest({ locationPath: "/work/repo", label: "after" });
      expect(response.status).toBe(201);
      await response.text();
    });

    it("frees the slot when the session could not be created", async () => {
      stateHolder.current = baseState([boss(1)]);
      initMock.mockRejectedValueOnce(new Error("tmux is down"));
      const failed = await childRequest({ locationPath: "/work/repo", label: "broken" });
      expect((await readNdjson(failed)).at(-1)?.type).toBe("error");
      persistingInit();
      const retry = await childRequest({ locationPath: "/work/repo", label: "fine" });
      expect(retry.status).toBe(201);
      await retry.text();
    });

    it("pastes the initial message once, into the original pane, only after the agent is idle", async () => {
      persistingInit();
      vi.mocked(resolveAgentStates)
        .mockResolvedValueOnce({})
        .mockImplementation(async (instances) => ({ [instances[0].id]: { state: "idle", updatedAt: "2026-01-01T00:00:00.000Z" } }) as never);
      const response = await childRequest({ locationPath: "/work/repo", label: "talker", message: "start on MI-9" });
      const done = (await readNdjson(response)).at(-1) as { instance: { id: string; tmuxSession: string } };
      const listed = await fetch(`${baseUrl}/orchestrator/children/${done.instance.id}/messages`, { headers: bearerHeaders });
      expect(await listed.json()).toEqual([expect.objectContaining({ status: "queued" })]);
      await deliverQueuedMessages();
      await deliverQueuedMessages();
      expect(pasteToSession).toHaveBeenCalledTimes(1);
      expect(pasteToSession).toHaveBeenCalledWith(done.instance.tmuxSession, "start on MI-9", "%1", expect.any(Function));
      expect(vi.mocked(resolveAgentStates).mock.calls.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe("messages", () => {
    const send = (id: string, body: unknown, headers: Record<string, string> = bearerHeaders): Promise<Response> =>
      fetch(`${baseUrl}/orchestrator/children/${id}/messages`, { method: "POST", headers, body: JSON.stringify(body) });
    const list = (id: string, token = "secret"): Promise<Response> =>
      fetch(`${baseUrl}/orchestrator/children/${id}/messages`, { headers: { authorization: `Bearer ${token}` } });

    beforeEach(() => {
      stateHolder.current = baseState([
        boss(),
        makeOrchestrator("other-secret", "orch0002", "other boss"),
        kid("kid00001", "orch0001"),
        kid("kid00002", "orch0002"),
        kid("codex001", "orch0001", { provider: "codex" }),
        kid("shell001", "orch0001", { shellOnly: true }),
      ]);
    });

    it("queues a message, delivers it and lists it without the text, also after the child is closed", async () => {
      vi.mocked(resolveAgentStates).mockResolvedValue({ kid00001: { state: "idle", updatedAt: "2026-01-01T00:00:00Z" } });
      const response = await send("kid00001", { text: "next step" });
      expect(response.status).toBe(201);
      const queued = (await response.json()) as Record<string, unknown>;
      expect(Object.keys(queued).sort()).toEqual(["createdAt", "deliveredAt", "id", "status"]);
      expect(queued.status).toBe("queued");

      await deliverQueuedMessages();
      expect(pasteToSession).toHaveBeenCalledWith("ccdash-kid00001", "next step", "%1", expect.any(Function));
      expect((await post("/kid00001/close")).status).toBe(200);
      const listed = await list("kid00001");
      expect(listed.status).toBe(200);
      const body = await listed.text();
      expect(JSON.parse(body)).toEqual([expect.objectContaining({ id: queued.id, status: "delivered" })]);
      expect(body).not.toContain("next step");
    });

    it("answers 404 for a child that is not the caller's", async () => {
      expect((await send("kid00002", { text: "hi" })).status).toBe(404);
      expect((await send("nobody01", { text: "hi" })).status).toBe(404);
      expect((await list("kid00002")).status).toBe(404);
      expect((await send("kid00001", { text: "mine" })).status).toBe(201);
      expect((await list("kid00001", "other-secret")).status).toBe(404);
    });

    it("refuses bad text and agents that report no idle state, queueing nothing", async () => {
      for (const body of [{}, { text: 5 }, { text: "  " }, { text: "bad\u001b" }, { text: "a\0b" }, []]) {
        expect((await send("kid00001", body)).status, JSON.stringify(body).slice(0, 40)).toBe(400);
      }
      expect((await send("codex001", { text: "hi" })).status).toBe(201);
      expect((await send("shell001", { text: "hi" })).status).toBe(409);
      expect(await (await list("kid00001")).json()).toEqual([]);
    });

    it("opens to the conductor token too", async () => {
      const token = "conductor-secret";
      stateHolder.current = { ...savedState(), conductors: [{ name: "drvr", hash: hashToken(token), createdAt: "2026-01-01T00:00:00.000Z", instanceId: "orch0001" }] };
      const headers = { "Content-Type": "application/json", authorization: `Bearer ${token}` };
      expect((await send("kid00001", { text: "from outside" }, headers)).status).toBe(201);
      expect((await list("kid00001", token)).status).toBe(200);
      expect((await send("kid00002", { text: "not mine" }, headers)).status).toBe(404);
    });
  });

  describe("list", () => {
    it("returns only the caller's children, with branch, tag and state", async () => {
      stateHolder.current = baseState([
        boss(),
        makeOrchestrator("other-secret", "orch0002", "other boss"),
        kid("kid00001", "orch0001", { tag: { label: "MI-1" }, worktree: { sourcePath: "/work/repo", branch: "feat/x", created: true } }),
        kid("kid00002", "orch0002"),
        kid("plain001", undefined),
      ]);
      vi.mocked(getSessionPresence).mockResolvedValue("present");
      vi.mocked(resolveAgentStates).mockResolvedValue({ kid00001: { state: "working", updatedAt: "2026-01-01T00:00:00.000Z" } } as never);
      const response = await fetch(`${baseUrl}/orchestrator/children`, { headers: { authorization: "Bearer secret" } });
      expect(response.status).toBe(200);
      const children = (await response.json()) as Record<string, unknown>[];
      expect(children).toHaveLength(1);
      expect(children[0]).toMatchObject({ id: "kid00001", provider: "claude", branch: "feat/x", tag: { label: "MI-1" }, session: "present", state: "working" });
      expect(JSON.stringify(children)).not.toContain("tokenHash");
    });

    it("never judges an Escape off the screen for the children list a conductor polls", async () => {
      stateHolder.current = baseState([boss(), kid("kid00001", "orch0001")]);
      await fetch(`${baseUrl}/orchestrator/children`, { headers: { authorization: "Bearer secret" } });
      expect(vi.mocked(resolveAgentStates).mock.calls[0][1].seesStop).toBeUndefined();
    });

    it("reports the child state with the delivery time, resolved with the orchestrator in the list", async () => {
      stateHolder.current = baseState([boss(), kid("kid00001", "orch0001")]);
      const deliveredAt = "2026-01-01T00:00:00.000Z";
      vi.mocked(resolveAgentStates).mockResolvedValue({
        kid00001: { state: "idle", childState: "delivered", deliveredAt, updatedAt: deliveredAt },
      } as never);
      const children = (await (await fetch(`${baseUrl}/orchestrator/children`, { headers: { authorization: "Bearer secret" } })).json()) as Record<string, unknown>[];

      expect(children[0]).toMatchObject({ state: "delivered", deliveredAt });
      const [resolved] = vi.mocked(resolveAgentStates).mock.calls[0];
      expect(resolved.map((instance) => instance.id).sort()).toEqual(["kid00001", "orch0001"]);
    });

    it("reports state unknown when the agent publishes none, and still lists a child whose session is gone", async () => {
      stateHolder.current = baseState([boss(), kid("kid00001", "orch0001")]);
      vi.mocked(currentBranch).mockResolvedValue("main");
      const children = (await (await fetch(`${baseUrl}/orchestrator/children`, { headers: { authorization: "Bearer secret" } })).json()) as Record<string, unknown>[];
      expect(children[0]).toMatchObject({ state: "unknown", session: "absent", branch: "main", needSince: null, stalled: false });
    });

    it("carries needSince and stalled, resolving the children with their orchestrator", async () => {
      stateHolder.current = baseState([boss(), kid("kid00001", "orch0001")]);
      vi.mocked(resolveAgentStates).mockResolvedValue({
        kid00001: { state: "idle", updatedAt: "2026-01-01T00:00:00.000Z", needSince: "2026-01-01T00:10:00.000Z", stalled: true },
      });
      const children = (await (await fetch(`${baseUrl}/orchestrator/children`, { headers: { authorization: "Bearer secret" } })).json()) as Record<string, unknown>[];
      expect(children).toHaveLength(1);
      expect(children[0]).toMatchObject({ state: "idle", needSince: "2026-01-01T00:10:00.000Z", stalled: true });
      expect(vi.mocked(resolveAgentStates).mock.calls[0][0].map((instance) => instance.id)).toEqual(["orch0001", "kid00001"]);
    });
  });

  describe("close", () => {
    beforeEach(() => {
      stateHolder.current = baseState([boss(), makeOrchestrator("other-secret", "orch0002", "other boss"), kid("kid00001", "orch0001"), kid("kid00002", "orch0002")]);
    });

    it("kills the session, removes the child and returns the result it was given", async () => {
      const result = { status: "completed", text: "merged", link: "https://example.com/pr/1" };
      const response = await post("/kid00001/close", { result });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ id: "kid00001", closed: true, result });
      expect(killSession).toHaveBeenCalledWith("ccdash-kid00001");
      expect(savedState().instances.map((instance) => instance.id)).toEqual(["orch0001", "orch0002", "kid00002"]);
    });

    it("accepts a close with no body", async () => {
      const response = await post("/kid00001/close");
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ id: "kid00001", closed: true });
    });

    it("answers 400 for an invalid result and touches nothing", async () => {
      for (const body of [{ result: { status: "nope", text: "x" } }, { result: { status: "completed", text: "x", extra: 1 } }, []]) {
        expect((await post("/kid00001/close", body)).status).toBe(400);
      }
      expect(killSession).not.toHaveBeenCalled();
      expect(savedState().instances).toHaveLength(4);
    });

    it("answers 404 for another orchestrator's child, an unknown id or a plain instance, without a side effect", async () => {
      stateHolder.current = baseState([...savedState().instances, kid("plain001", undefined)]);
      for (const id of ["kid00002", "missing1", "plain001", "orch0002"]) {
        expect((await post(`/${id}/close`)).status, id).toBe(404);
      }
      expect(killSession).not.toHaveBeenCalled();
      expect(savedState().instances).toHaveLength(5);
    });

    it("answers a concurrent and a later close with the first result and kills once", async () => {
      const result = { status: "failed", text: "tests red" };
      const [first, second] = await Promise.all([post("/kid00001/close", { result }), post("/kid00001/close", { result })]);
      const third = await post("/kid00001/close", { result });
      const bodies = await Promise.all([first, second, third].map((response) => response.json()));
      expect([first.status, second.status, third.status]).toEqual([200, 200, 200]);
      // Which parallel request started the flight, or whether the other arrived after it, is timing.
      for (const body of bodies) expect(body).toMatchObject({ id: "kid00001", closed: true, result });
      expect(bodies[2].alreadyClosed).toBe(true);
      expect(killSession).toHaveBeenCalledTimes(1);
    });

    it("answers 409 and keeps the child when the kill cannot be confirmed, and lets a retry run", async () => {
      vi.mocked(killSession).mockRejectedValue(new Error("tmux timeout"));
      vi.mocked(getSessionPresence).mockResolvedValue("present");
      const failed = await post("/kid00001/close");
      expect(failed.status).toBe(409);
      expect(savedState().instances.some((instance) => instance.id === "kid00001")).toBe(true);
      vi.mocked(killSession).mockReset().mockResolvedValue(undefined);
      expect((await post("/kid00001/close")).status).toBe(200);
    });
  });

  describe("detach", () => {
    it("clears the parent link, keeps the instance and its session, and removes it from the list", async () => {
      stateHolder.current = baseState([boss(), kid("kid00001", "orch0001", { tag: { label: "MI-1" } })]);
      const response = await post("/kid00001/detach");
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ id: "kid00001", detached: true });
      expect(killSession).not.toHaveBeenCalled();
      const stored = savedState().instances.find((instance) => instance.id === "kid00001") as InstanceRecord;
      expect(stored.parentId).toBeUndefined();
      expect(stored.tag).toEqual({ label: "MI-1" });
      const children = await (await fetch(`${baseUrl}/orchestrator/children`, { headers: { authorization: "Bearer secret" } })).json();
      expect(children).toEqual([]);
    });

    it("answers 404 for a child that is not the caller's", async () => {
      stateHolder.current = baseState([boss(), makeOrchestrator("other-secret", "orch0002", "other boss"), kid("kid00002", "orch0002")]);
      expect((await post("/kid00002/detach")).status).toBe(404);
      expect(savedState().instances.find((instance) => instance.id === "kid00002")?.parentId).toBe("orch0002");
    });

    it("lets the person detach one child, with the password and never the orchestrator token", async () => {
      stateHolder.current = baseState([boss(), kid("kid00001", "orch0001"), kid("kid00002", "orch0001")]);
      const person = (id: string, headers: Record<string, string>): Promise<Response> =>
        fetch(`${baseUrl}/instances/${id}/detach`, { method: "POST", headers });
      expect((await person("kid00001", {})).status).toBe(401);
      expect((await person("kid00001", { authorization: "Bearer secret" })).status).toBe(401);
      expect((await person("orch0001", COOKIE)).status).toBe(404);
      expect((await person("kid00001", COOKIE)).status).toBe(200);
      const saved = savedState().instances;
      expect(saved.find((instance) => instance.id === "kid00001")?.parentId).toBeUndefined();
      expect(saved.find((instance) => instance.id === "kid00002")?.parentId).toBe("orch0001");
      expect(killSession).not.toHaveBeenCalled();
      expect((await person("kid00001", COOKIE)).status).toBe(404);
    });

    it("never kills a child that is detached while its close is waiting", async () => {
      stateHolder.current = baseState([boss(), kid("kid00001", "orch0001")]);
      const [detached, closed] = await Promise.all([post("/kid00001/detach"), post("/kid00001/close")]);
      if (detached.status === 200) {
        expect(closed.status).toBe(404);
        expect(killSession).not.toHaveBeenCalled();
      } else {
        expect(closed.status).toBe(200);
      }
    });
  });
});

describe("editing an orchestrator config", () => {
  const stored = { idleThresholdMinutes: 30, historyRetentionDays: 90, maxChildren: 4 };

  beforeEach(() => {
    stateHolder.current = baseState([
      { ...makeOrchestrator("secret", "orch0001", "boss"), orchestrator: { config: { ...stored } } },
      makeInstance({ id: "bbbb2222", tmuxSession: "ccdash-bbbb2222", label: "plain" }),
    ]);
  });

  const patch = (id: string, body: unknown): Promise<Response> =>
    fetch(`${baseUrl}/instances/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json", ...COOKIE }, body: JSON.stringify(body) });
  const configOf = (id: string) => savedState().instances.find((instance) => instance.id === id)?.orchestrator?.config;

  it("replaces the config, clearing the optional keys that are omitted", async () => {
    const response = await patch("orch0001", { orchestrator: { config: { idleThresholdMinutes: 5, historyRetentionDays: 7 } } });
    expect(response.status).toBe(200);
    expect(configOf("orch0001")).toEqual({ idleThresholdMinutes: 5, historyRetentionDays: 7 });
  });

  it("answers 400 for a partial or out of range config and stores nothing", async () => {
    for (const orchestrator of [null, {}, { config: { maxChildren: 5 } }, { config: { idleThresholdMinutes: 0, historyRetentionDays: 7 } }]) {
      expect((await patch("orch0001", { orchestrator })).status, JSON.stringify(orchestrator)).toBe(400);
    }
    expect(configOf("orch0001")).toEqual(stored);
  });

  it("never turns a plain instance into an orchestrator", async () => {
    const response = await patch("bbbb2222", { orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 30 } } });
    expect(response.status).toBe(400);
    expect(configOf("bbbb2222")).toBeUndefined();
  });
});

describe("deleting an orchestrator and choosing what happens to its children", () => {
  const remove = (query: string): Promise<Response> => fetch(`${baseUrl}/instances/orch0001${query}`, { method: "DELETE", headers: COOKIE });

  beforeEach(() => {
    stateHolder.current = baseState([
      makeOrchestrator("secret", "orch0001", "boss"),
      makeInstance({ id: "cccc3333", tmuxSession: "ccdash-cccc3333", label: "kid-a", parentId: "orch0001" }),
      makeInstance({ id: "dddd4444", tmuxSession: "ccdash-dddd4444", label: "kid-b", parentId: "orch0001" }),
    ]);
  });

  it("closes every child, then the orchestrator", async () => {
    expect((await remove("?children=close")).status).toBe(204);
    expect(savedState().instances).toEqual([]);
    expect(vi.mocked(killSession).mock.calls.map(([session]) => session)).toEqual(["ccdash-cccc3333", "ccdash-dddd4444", "ccdash-orch0001"]);
  });

  it("keeps the orchestrator and says what was closed when a child cannot be stopped", async () => {
    vi.mocked(killSession).mockImplementation(async (session) => {
      if (session === "ccdash-dddd4444") throw new Error("tmux wedged");
    });
    vi.mocked(getSessionPresence).mockResolvedValue("present");
    const response = await remove("?children=close");
    expect(response.status).toBe(409);
    expect((await response.json()).error).toMatch(/^Closed 1 of 2 children; could not confirm 'kid-b' stopped/);
    expect(savedState().instances.map((instance) => instance.id)).toEqual(["orch0001", "dddd4444"]);
  }, 10_000);

  it("detaches them when asked to", async () => {
    expect((await remove("?children=detach")).status).toBe(204);
    expect(savedState().instances.map((instance) => instance.id)).toEqual(["cccc3333", "dddd4444"]);
    expect(savedState().instances.every((instance) => instance.parentId === undefined)).toBe(true);
    expect(killSession).toHaveBeenCalledTimes(1);
  });

  it("answers 400 for an unknown choice and touches nothing", async () => {
    expect((await remove("?children=kill")).status).toBe(400);
    expect(killSession).not.toHaveBeenCalled();
    expect(savedState().instances).toHaveLength(3);
  });
});

describe("restarting a stopped orchestrator", () => {
  it("answers 200, keeps the token working and leaves the children alone", async () => {
    stateHolder.current = baseState([
      makeOrchestrator("secret", "orch0001", "boss"),
      makeInstance({ id: "bbbb2222", tmuxSession: "ccdash-bbbb2222", label: "kid", parentId: "orch0001" }),
    ]);
    const before = structuredClone(savedState().instances);
    let clock = 0;
    let launched = false;
    const typedInto: string[] = [];
    const logged = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.mocked(realRestartDeps).mockReturnValue({
      getOriginalPaneId: async () => "%1",
      getOriginalPanePid: async () => 100,
      getSessionPresence: async () => "present",
      getPaneCurrentPath: async () => "/work/repo",
      capturePane: async () => "$ ",
      sendText: async (target: string) => {
        typedInto.push(target);
      },
      sendEnter: async () => {
        launched = true;
      },
      sendKey: async () => undefined,
      setEnvironment: async (session: string) => {
        typedInto.push(session);
      },
      unsetEnvironment: async () => undefined,
      clientActivitySeconds: async () => null,
      probePane: async () =>
        launched
          ? { kind: "agent", provider: "claude", paneJobPid: 400, agentPid: 401, startedAtMs: 0, resumeId: null }
          : { kind: "none", shellOwnsForeground: true },
      isReady: () => true,
      readAgentArgs: async () => "claude",
      snapshotSessionId: async () => null,
      buildInstanceCommand: () => "claude",
      loaderInvocation: "source loader",
      withPaneTypingLock: async (_session: string, run: () => Promise<unknown>) => run(),
      sleep: async (milliseconds: number) => {
        clock += milliseconds;
      },
      now: () => clock,
    } as unknown as ReturnType<typeof realRestartDeps>);

    const response = await fetch(`${baseUrl}/instances/orch0001/restart`, { method: "POST", headers: COOKIE });

    expect(response.status).toBe(200);
    expect(new Set(typedInto)).toEqual(new Set(["%1", "ccdash-orch0001"]));
    expect(savedState().instances).toEqual(before);
    expect(killSession).not.toHaveBeenCalled();
    const children = await fetch(`${baseUrl}/orchestrator/children`, { headers: { authorization: "Bearer secret" } });
    expect(children.status).toBe(200);
    expect(JSON.stringify([await response.json(), logged.mock.calls])).not.toContain("secret");
  });
});

describe("conductor token", () => {
  const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });

  const call = (method: string, route: string, headers: Record<string, string>, body?: unknown): Promise<Response> =>
    fetch(`${baseUrl}${route}`, {
      method,
      headers: { ...headers, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  // The password session mints it, by name: no orchestrator instance is involved.
  const createToken = async (name = "drvr"): Promise<string> => {
    const response = await call("POST", "/conductor-tokens", COOKIE, { name });
    expect(response.status).toBe(201);
    return ((await response.json()) as { token: string }).token;
  };

  const ALLOWED: Array<[string, string]> = [
    ["GET", "/orchestrator/children"],
    ["GET", "/orchestrator/children/history"],
    ["GET", "/instances/agent-states"],
    ["GET", "/instances/kid00001/session-data"],
    ["GET", "/instances/kid00001/terminal-tail"],
    ["GET", "/instances/kid00001/live-status"],
  ];
  const REFUSED: Array<[string, string]> = [
    ["GET", "/instances"],
    ["GET", "/config"],
    ["GET", "/history"],
    ["POST", "/instances"],
    ["POST", "/instances/kid00001/detach"],
    ["DELETE", "/instances/kid00001"],
    ["POST", "/auth/login"],
    ["POST", "/auth/set-password"],
    ["POST", "/auth/revoke-all"],
    ["POST", "/conductor-tokens"],
    ["GET", "/conductor-tokens"],
    ["DELETE", "/conductor-tokens/drvr"],
    ["GET", "/ticket-queue?project=MI"],
    ["HEAD", "/instances/agent-states"],
    ["GET", "/Instances/agent-states"],
    ["GET", "/orchestrator/locations"],
  ];

  beforeEach(() => {
    authMode.passwordless = false;
    stateHolder.current = baseState([
      makeOrchestrator("secret", "orch0001", "boss"),
      makeOrchestrator("other-secret", "orch0002", "other boss"),
      makeInstance({ id: "kid00001", tmuxSession: "ccdash-kid00001", label: "kid", parentId: "orch0001" }),
      makeInstance({ id: "kid00002", tmuxSession: "ccdash-kid00002", label: "their kid", parentId: "orch0002" }),
      makeInstance({ id: "plain001", tmuxSession: "ccdash-plain001", label: "plain" }),
    ]);
    vi.mocked(readSessionData).mockResolvedValue({} as Awaited<ReturnType<typeof readSessionData>>);
  });

  afterEach(() => {
    authMode.passwordless = false;
  });

  it("opens live-status for the conductor's own children only", async () => {
    const token = await createToken();
    stateHolder.current = { ...savedState(), conductors: savedState().conductors?.map((entry) => ({ ...entry, instanceId: "orch0001", createdAt: "2026-01-01T00:00:00.000Z" })) };
    const own = await call("GET", "/instances/kid00001/live-status", bearer(token));
    expect(await own.json()).toMatchObject({ provider: "claude" });
    for (const id of ["kid00002", "plain001", "orch0002"]) {
      expect((await call("GET", `/instances/${id}/live-status`, bearer(token))).status, id).toBe(404);
    }
    for (const headers of [{}, bearer("wrong")]) {
      expect((await call("GET", "/instances/kid00001/live-status", headers)).status, JSON.stringify(headers)).toBe(401);
    }
  });

  describe("conductor report", () => {
    const orchestrator = { name: "Atlas", computer: "Laptop", sameComputer: true };
    const body = (children: Record<string, unknown> = {}, name = "drvr"): Record<string, unknown> => ({ name, orchestrator, children });
    const send = (headers: Record<string, string>, payload: unknown): Promise<Response> => call("PUT", "/orchestrator/report", headers, payload);

    const conductorWithChild = async (): Promise<string> => {
      const token = await createToken();
      stateHolder.current = {
        ...savedState(),
        instances: [...savedState().instances, makeInstance({ id: "cond0001", tmuxSession: "ccdash-cond0001", label: "cond kid", parentId: "conductor:drvr" })],
      };
      return token;
    };

    const browserStates = async (): Promise<Record<string, unknown>> => {
      vi.mocked(resolveAgentStates).mockResolvedValue({ cond0001: { state: "idle", updatedAt: "2026-01-01T00:00:00Z", childState: "idle" } });
      return (await call("GET", "/instances/agent-states", COOKIE)).json() as Promise<Record<string, unknown>>;
    };

    it("stores a report of the conductor's own children, shown to the browser only", async () => {
      const token = await conductorWithChild();
      expect(await browserStates()).not.toHaveProperty("conductors");

      const response = await send(bearer(token), body({ cond0001: { state: "testing" } }));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ receivedAt: expect.any(String) });

      expect(await browserStates()).toMatchObject({
        cond0001: { childState: "idle", reported: { state: "testing", orchestrator: "Atlas" } },
        conductors: [{ name: "drvr", orchestrator, children: ["cond0001"], reportAgeMs: expect.any(Number) }],
      });
      const own = (await (await call("GET", "/instances/agent-states", bearer(token))).json()) as Record<string, object>;
      expect(own).not.toHaveProperty("conductors");
      expect(own.cond0001).not.toHaveProperty("reported");
    });

    it("does not read the report file without conductors", async () => {
      const read = vi.spyOn(fs, "readFile");
      expect((await call("GET", "/instances/agent-states", COOKIE)).status).toBe(200);
      expect(read.mock.calls.filter(([file]) => String(file).endsWith("conductor-reports.json"))).toEqual([]);
    });

    it("stores it for an entry that still acts as its orchestrator", async () => {
      const token = await createToken();
      stateHolder.current = { ...savedState(), conductors: savedState().conductors?.map((entry) => ({ ...entry, instanceId: "orch0001", createdAt: "2026-01-01T00:00:00.000Z" })) };
      expect((await send(bearer(token), body({ kid00001: { state: "paused" } }))).status).toBe(200);
    });

    it("refuses anything else and changes nothing", async () => {
      const token = await conductorWithChild();
      expect((await send(bearer(token), body({ cond0001: { state: "testing" } }))).status).toBe(200);
      const before = await readConductorReports();
      const refused: Array<[string, Record<string, string>, unknown, number]> = [
        ["another name", bearer(token), body({}, "other"), 404],
        ["a child that is not its own", bearer(token), body({ cond0001: { state: "paused" }, kid00002: { state: "paused" } }), 404],
        ["a plain instance", bearer(token), body({ plain001: { state: "paused" } }), 404],
        ["an unknown state", bearer(token), body({ cond0001: { state: "sleeping" } }), 400],
        ["no token", {}, body(), 401],
        ["a password session", COOKIE, body(), 401],
        ["an orchestrator token", bearer("secret"), body(), 401],
        ["a request from outside", { ...bearer(token), "cf-connecting-ip": "198.51.100.7" }, body(), 403],
      ];
      for (const [what, headers, payload, status] of refused) {
        expect((await send(headers, payload)).status, what).toBe(status);
      }
      expect(await readConductorReports()).toEqual(before);
    });

    it("takes a body of 64 KB and refuses a bigger or broken one", async () => {
      const token = await createToken();
      const put = (raw: string): Promise<Response> =>
        fetch(`${baseUrl}/orchestrator/report`, { method: "PUT", headers: { ...bearer(token), "Content-Type": "application/json" }, body: raw });
      const json = JSON.stringify(body());
      expect((await put(json.padEnd(65536, " "))).status).toBe(200);
      const tooBig = await put(json.padEnd(65537, " "));
      expect(tooBig.status).toBe(413);
      expect(await tooBig.json()).toEqual({ error: "The report is over 64 KB." });
      const broken = await put("{nope");
      expect(broken.status).toBe(400);
      expect(await broken.json()).toEqual({ error: "The report is not valid JSON." });
    });

    it("goes away with the token", async () => {
      const token = await createToken();
      expect((await send(bearer(token), body())).status).toBe(200);
      expect((await call("DELETE", "/conductor-tokens/drvr", COOKIE)).status).toBe(200);
      expect(await readConductorReports()).toEqual([]);
    });
  });

  it("has no ticket queue, for the person either", async () => {
    expect((await call("GET", "/ticket-queue?project=MI", COOKIE)).status).toBe(404);
  });

  it("is printed once, stored as a hash only and never logged or served", async () => {
    const consoleSpies = (["log", "info", "warn", "error"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined)
    );
    const response = await call("POST", "/conductor-tokens", COOKIE, { name: "drvr" });
    const answer = (await response.json()) as { name: string; token: string };
    expect(Object.keys(answer).sort()).toEqual(["name", "token"]);
    expect(answer.token).toMatch(/^[0-9a-f]{64}$/);
    expect(savedState().conductors).toEqual([{ name: "drvr", hash: hashToken(answer.token), createdAt: expect.any(String) }]);
    expect(JSON.stringify(savedState())).not.toContain(answer.token);

    const served = [
      await call("GET", "/conductor-tokens", COOKIE),
      await call("GET", "/instances", COOKIE),
      await call("GET", "/orchestrator/children", bearer(answer.token)),
    ];
    for (const each of served) {
      expect(each.status).toBe(200);
      expect(await each.text()).not.toContain(hashToken(answer.token));
    }
    const everythingLogged = JSON.stringify(consoleSpies.flatMap((spy) => spy.mock.calls));
    expect(everythingLogged).not.toContain(answer.token);
    expect(everythingLogged).not.toContain(hashToken(answer.token));
  });

  it("is managed only with the password session, by a valid and unused name", async () => {
    const token = await createToken();
    for (const headers of [{}, bearer(token), bearer("secret")]) {
      expect((await call("POST", "/conductor-tokens", headers, { name: "other" })).status, JSON.stringify(headers)).toBe(401);
      expect((await call("GET", "/conductor-tokens", headers)).status).toBe(401);
      expect((await call("DELETE", "/conductor-tokens/drvr", headers)).status).toBe(401);
    }
    for (const body of [{}, { name: "" }, { name: "a/b" }, { name: "x".repeat(41) }, { name: 5 }]) {
      expect((await call("POST", "/conductor-tokens", COOKIE, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await call("POST", "/conductor-tokens", COOKIE, { name: "drvr" })).status).toBe(409);
    expect((await call("POST", "/conductor-tokens", { ...COOKIE, "cf-connecting-ip": "198.51.100.7" }, { name: "far" })).status).toBe(403);
    expect(savedState().conductors).toHaveLength(1);
  });

  it("lists names and dates with no hash and revokes by name", async () => {
    await createToken();
    const token = await createToken("other");
    const listed = (await (await call("GET", "/conductor-tokens", COOKIE)).json()) as Array<Record<string, string>>;
    expect(listed.map((entry) => Object.keys(entry).sort())).toEqual([["createdAt", "name"], ["createdAt", "name"]]);
    expect(listed.map((entry) => entry.name)).toEqual(["drvr", "other"]);

    const revoked = await call("DELETE", "/conductor-tokens/other", COOKIE);
    expect(await revoked.json()).toEqual({ revoked: true });
    expect((await call("DELETE", "/conductor-tokens/other", COOKIE)).status).toBe(404);
    expect((await call("GET", "/orchestrator/children", bearer(token))).status).toBe(401);
    expect(savedState().conductors?.map((entry) => entry.name)).toEqual(["drvr"]);
  });

  it("opens the listed routes, for its own children only", async () => {
    const token = await createToken();
    stateHolder.current = { ...savedState(), instances: [...savedState().instances, makeInstance({ id: "cond0001", tmuxSession: "ccdash-cond0001", label: "cond kid", parentId: "conductor:drvr" })] };
    for (const [method, route] of ALLOWED) {
      const own = route.replace("kid00001", "cond0001");
      expect((await call(method, own, bearer(token))).status, `${method} ${own}`).toBe(200);
    }
    const children = (await (await call("GET", "/orchestrator/children", bearer(token))).json()) as Array<{ id: string }>;
    expect(children.map((child) => child.id)).toEqual(["cond0001"]);
  });

  it("answers 404 for any instance that is not its child", async () => {
    const token = await createToken();
    for (const id of ["kid00001", "kid00002", "plain001", "orch0001", "missing1"]) {
      for (const route of ["session-data", "terminal-tail"]) {
        expect((await call("GET", `/instances/${id}/${route}`, bearer(token))).status, `${id} ${route}`).toBe(404);
      }
    }
    expect((await call("POST", "/orchestrator/children/kid00001/close", bearer(token))).status).toBe(404);
    expect((await call("POST", "/orchestrator/children/kid00001/detach", bearer(token))).status).toBe(404);
  });

  it("filters agent states to its children, resolving them with itself as the parent", async () => {
    const token = await createToken();
    stateHolder.current = { ...savedState(), instances: [...savedState().instances, makeInstance({ id: "cond0001", tmuxSession: "ccdash-cond0001", label: "cond kid", parentId: "conductor:drvr" })] };
    const entry = { state: "idle" as const, updatedAt: "2026-01-01T00:00:00.000Z" };
    vi.mocked(resolveAgentStates).mockImplementation(async (instances) =>
      Object.fromEntries(instances.map((instance) => [instance.id, entry]))
    );
    const response = await call("GET", "/instances/agent-states", bearer(token));
    expect(Object.keys((await response.json()) as object)).toEqual(["cond0001"]);
    const resolved = vi.mocked(resolveAgentStates).mock.calls[0][0];
    expect(resolved.map((instance) => instance.id)).toEqual(["conductor:drvr", "cond0001"]);
    expect(resolved[0].orchestrator?.config.idleThresholdMinutes).toBeGreaterThan(0);
  });

  it("answers 401 everywhere else, with or without a password", async () => {
    const token = await createToken();
    for (const passwordless of [false, true]) {
      authMode.passwordless = passwordless;
      for (const [method, route] of REFUSED) {
        const body = method === "POST" ? { name: "x" } : undefined;
        expect((await call(method, route, bearer(token), body)).status, `${method} ${route} ${passwordless}`).toBe(401);
      }
      // A valid session cookie does not widen the token.
      expect((await call("GET", "/instances", { ...bearer(token), ...COOKIE })).status).toBe(401);
    }
    expect(savedState().instances).toHaveLength(5);
  });

  it("leaves the orchestrator token and anonymous requests as they were on the session routes", async () => {
    await createToken();
    for (const [method, route] of ALLOWED.filter(([, route]) => !route.startsWith("/orchestrator/"))) {
      expect((await call(method, route, bearer("secret"))).status, `orchestrator ${route}`).toBe(401);
      expect((await call(method, route, {})).status, `no token ${route}`).toBe(401);
    }
    expect((await call("GET", "/orchestrator/children", {})).status).toBe(401);
    expect((await call("GET", "/instances/plain001/session-data", COOKIE)).status).toBe(200);
  });

  it("answers 403 through the public tunnel", async () => {
    const token = await createToken();
    for (const [method, route] of [...ALLOWED, ["GET", "/instances"]]) {
      const response = await call(method, route, { ...bearer(token), "cf-connecting-ip": "198.51.100.7" });
      expect(response.status, `${method} ${route}`).toBe(403);
    }
  });

  it("can add a location with no orchestrator behind it", async () => {
    const token = await createToken();
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), "mi-conductor-location-"));
    try {
      await fs.mkdir(path.join(folder, ".git"));
      const actualPaths = await vi.importActual<typeof import("./paths")>("./paths");
      vi.mocked(pathExists).mockImplementation(actualPaths.pathExists);
      const added = await call("POST", "/orchestrator/locations", bearer(token), { path: folder });
      expect(await added.json()).toEqual({ location: folder, added: true });
      expect(savedState().config.locations).toContain(folder);
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  });

  describe("after the orchestrator it was copied from is deleted", () => {
    // What the upgrade leaves: entries with the hashes of the orchestrators' tokens.
    beforeEach(() => {
      stateHolder.current = {
        ...savedState(),
        conductors: [{ name: "boss", hash: hashToken("secret"), createdAt: "2026-01-01T00:00:00.000Z", instanceId: "orch0001" }],
      };
    });

    it("serves the live orchestrator's own children while it exists", async () => {
      const children = (await (await call("GET", "/orchestrator/children", bearer("secret"))).json()) as Array<{ id: string }>;
      expect(children.map((child) => child.id)).toEqual(["kid00001"]);
    });

    it("keeps working through delete and close, creates children under the conductor name and shows them", async () => {
      persistingInit();
      expect((await call("DELETE", "/instances/orch0001", COOKIE)).status).toBe(204);
      expect(savedState().conductors?.map((entry) => entry.name)).toEqual(["boss"]);
      expect(savedState().instances.find((instance) => instance.id === "kid00001")?.parentId).toBeUndefined();

      const created = await call("POST", "/orchestrator/children", { ...bearer("secret"), "Content-Type": "application/json" }, { locationPath: "/work/repo", label: "fresh", tag: { label: "MI-9" } });
      expect(created.status).toBe(201);
      const stored = savedState().instances.find((instance) => instance.label === "fresh") as InstanceRecord;
      expect(stored.parentId).toBe("conductor:boss");

      const listed = (await (await call("GET", "/orchestrator/children", bearer("secret"))).json()) as Array<{ id: string }>;
      expect(listed.map((child) => child.id)).toEqual([stored.id]);
      const closed = await call("POST", `/orchestrator/children/${stored.id}/close`, bearer("secret"));
      expect(closed.status).toBe(200);
      expect(vi.mocked(historyStore.recordClosed).mock.calls.at(-1)?.[0]).toMatchObject({ parentId: "conductor:boss", parentName: "boss" });
    });

    it("delivers the first message of a child it made, instead of dropping it", async () => {
      persistingInit();
      await call("DELETE", "/instances/orch0001", COOKIE);
      vi.mocked(resolveAgentStates)
        .mockResolvedValueOnce({})
        .mockImplementation(async (instances) => ({ [instances[0].id]: { state: "idle", updatedAt: "2026-01-01T00:00:00.000Z" } }) as never);
      const created = await call("POST", "/orchestrator/children", { ...bearer("secret"), "Content-Type": "application/json" }, { locationPath: "/work/repo", label: "talker", message: "start" });
      const done = (await readNdjson(created)).at(-1) as { instance: { id: string; tmuxSession: string } };
      await deliverQueuedMessages();
      await deliverQueuedMessages();
      expect(pasteToSession).toHaveBeenCalledWith(done.instance.tmuxSession, "start", "%1", expect.any(Function));
    });

    it("stops a token still held by its live orchestrator when the entry is revoked", async () => {
      expect((await call("DELETE", "/conductor-tokens/boss", COOKIE)).status).toBe(200);
      expect(savedState().instances.find((instance) => instance.id === "orch0001")?.tokenHash).toBeUndefined();
      expect((await call("GET", "/orchestrator/children", bearer("secret"))).status).toBe(401);
    });

    it("stops only when its entry is revoked, and the children it made stay valid", async () => {
      persistingInit();
      await call("DELETE", "/instances/orch0001", COOKIE);
      await call("POST", "/orchestrator/children", { ...bearer("secret"), "Content-Type": "application/json" }, { locationPath: "/work/repo", label: "fresh" });
      expect((await call("DELETE", "/conductor-tokens/boss", COOKIE)).status).toBe(200);
      expect((await call("GET", "/orchestrator/children", bearer("secret"))).status).toBe(401);
      expect(storeModule.isValidDashboardState(savedState())).toBe(true);
      expect(savedState().instances.find((instance) => instance.label === "fresh")?.parentId).toBe("conductor:boss");
    });
  });
});

describe("closing an orchestrator instance", () => {
  it("stops its session and leaves its children running as they are", async () => {
    stateHolder.current = baseState([
      makeOrchestrator("secret", "orch0001", "boss"),
      makeInstance({ id: "kid00001", tmuxSession: "ccdash-kid00001", label: "kid", parentId: "orch0001" }),
    ]);
    expect((await fetch(`${baseUrl}/instances/orch0001`, { method: "DELETE", headers: COOKIE })).status).toBe(204);
    expect(vi.mocked(killSession).mock.calls.map(([session]) => session)).toEqual(["ccdash-orch0001"]);
    expect(savedState().instances.map((instance) => instance.id)).toEqual(["kid00001"]);
  });
});
