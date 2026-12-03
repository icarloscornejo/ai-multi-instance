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
  assertPasteable: (text: string) => {
    if (text.includes("\u001b")) throw new Error("Refusing to paste text with an escape character");
  },
  getOriginalPaneId: vi.fn(),
  getOriginalPanePid: vi.fn(),
  getPaneCurrentPath: vi.fn(),
  getSessionPresence: vi.fn(),
  killSession: vi.fn(),
  pasteToSession: vi.fn(),
}));
vi.mock("./agentState", () => ({ probePaneAgent: vi.fn(), readAgentStateFile: vi.fn(), resolveAgentStates: vi.fn() }));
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
// Statusline snapshots are read from a temp folder, never from the real Application Support one.
const snapshotFolder = vi.hoisted(() => ({ current: "" }));
vi.mock("./liveStatus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./liveStatus")>()),
  snapshotDirectory: () => snapshotFolder.current,
}));
vi.mock("./restartDeps", () => ({ realRestartDeps: vi.fn(() => ({})) }));
vi.mock("./sessionRestart", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./sessionRestart")>()),
  handleRestartRequest: vi.fn(),
}));

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import * as storeModule from "./store";
import { pathExists } from "./paths";
import { initializeInstanceSession } from "./terminal";
import { getOriginalPaneId, getPaneCurrentPath, getSessionPresence, killSession, pasteToSession } from "./tmux";
import { resolveAgentStates } from "./agentState";
import { currentBranch } from "./git";
import { handleRestartRequest } from "./sessionRestart";
import { hashToken, resetChildTracking } from "./orchestrator";
import { _useHistoryStoreForTests, createHistoryStore, type HistoryRecord, type HistoryStore } from "./history";
import { apiRouter } from "./routes";

const COOKIE = { cookie: "ccdash_auth=valid" };
const BOSS_HEADERS = { authorization: "Bearer secret" };
const initMock = vi.mocked(initializeInstanceSession);
const stateHolder = (storeModule as unknown as { __state: { current: DashboardState | null } }).__state;

let server: ReturnType<express.Express["listen"]>;
let baseUrl: string;
let temporaryDirectory: string;
let historyStore: HistoryStore;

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

function makeBoss(token: string, id: string, label: string, createdAt = "2026-01-01T00:00:00.000Z"): InstanceRecord {
  return makeInstance({
    id,
    label,
    createdAt,
    tmuxSession: `ccdash-${id}`,
    orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 30 } },
    tokenHash: hashToken(token),
  });
}

function makeKid(id: string, parentId: string, overrides: Partial<InstanceRecord> = {}): InstanceRecord {
  return makeInstance({ id, label: `kid-${id}`, tmuxSession: `ccdash-${id}`, locationPath: `/work/${id}`, parentId, ...overrides });
}

function savedState(): DashboardState {
  return stateHolder.current as DashboardState;
}

const deleteInstance = (id: string): Promise<Response> => fetch(`${baseUrl}/instances/${id}`, { method: "DELETE", headers: COOKIE });
const tokenClose = (id: string, body?: unknown, headers: Record<string, string> = BOSS_HEADERS): Promise<Response> =>
  fetch(`${baseUrl}/orchestrator/children/${id}/close`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const getJson = async (url: string, headers: Record<string, string>): Promise<{ status: number; body: any }> => {
  const response = await fetch(`${baseUrl}${url}`, { headers });
  return { status: response.status, body: await response.json().catch(() => null) };
};

async function writeSnapshot(instanceId: string, snapshot: Record<string, unknown>): Promise<void> {
  await fs.writeFile(path.join(snapshotFolder.current, `${instanceId}.json`), JSON.stringify(snapshot), "utf8");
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

beforeEach(async () => {
  temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "mi-history-routes-"));
  snapshotFolder.current = path.join(temporaryDirectory, "snapshots");
  await fs.mkdir(snapshotFolder.current);
  historyStore = createHistoryStore(path.join(temporaryDirectory, "history.json"));
  _useHistoryStoreForTests(historyStore);
  resetChildTracking();
  stateHolder.current = baseState();
  initMock.mockReset();
  vi.mocked(killSession).mockReset().mockResolvedValue(undefined);
  vi.mocked(getSessionPresence).mockReset().mockResolvedValue("absent");
  vi.mocked(getPaneCurrentPath).mockReset().mockResolvedValue("/work/repo");
  vi.mocked(currentBranch).mockReset().mockResolvedValue("main");
  vi.mocked(pathExists).mockReset().mockResolvedValue(true);
  vi.mocked(getOriginalPaneId).mockReset().mockResolvedValue("%1");
  vi.mocked(pasteToSession).mockReset().mockResolvedValue({ submitted: true });
  vi.mocked(resolveAgentStates).mockReset().mockResolvedValue({});
  vi.mocked(handleRestartRequest).mockReset().mockResolvedValue({ status: 200, body: {} } as never);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(temporaryDirectory, { recursive: true, force: true });
});

describe("recording every close path", () => {
  it("records a plain instance closed by the person with no result, its repo, branch and start", async () => {
    stateHolder.current = baseState([makeInstance({ tag: { label: "MI-1", link: "https://example.com/1" } })]);

    expect((await deleteInstance("aaaa1111")).status).toBe(204);

    const [record] = await historyStore.list({});
    expect(record).toMatchObject({ id: "aaaa1111", label: "repo", repo: "/work/repo", branch: "main", result: null, parentId: null, parentName: null, startedAt: "2026-01-01T00:00:00.000Z" });
    expect(record.tag).toEqual({ label: "MI-1", link: "https://example.com/1" });
    expect(Date.parse(record.endedAt)).toBeGreaterThan(Date.parse(record.startedAt));
    expect((await historyStore.listActivity()).map((entry) => entry.type)).toEqual(["closed"]);
  });

  it("records a child cancelled by the person as cancelled by the user and shows it only to its orchestrator", async () => {
    stateHolder.current = baseState([makeBoss("secret", "orch0001", "boss"), makeBoss("other", "orch0002", "other boss"), makeKid("kid00001", "orch0001")]);

    expect((await deleteInstance("kid00001")).status).toBe(204);

    const [record] = await historyStore.list({});
    expect(record).toMatchObject({ id: "kid00001", result: { status: "cancelled", text: "Cancelled by user" }, parentId: "orch0001", parentName: "boss", parentCreatedAt: "2026-01-01T00:00:00.000Z" });
    const own = await getJson("/orchestrator/children/history", BOSS_HEADERS);
    expect(own.status).toBe(200);
    expect(own.body.map((entry: HistoryRecord) => entry.id)).toEqual(["kid00001"]);
    const foreign = await getJson("/orchestrator/children/history", { authorization: "Bearer other" });
    expect(foreign.body).toEqual([]);
    expect((await getJson("/orchestrator/children/history", COOKIE)).status).toBe(401);
  });

  it("records the result an orchestrator closes with, and none when it sends no body", async () => {
    stateHolder.current = baseState([makeBoss("secret", "orch0001", "boss"), makeKid("kid00001", "orch0001"), makeKid("kid00002", "orch0001")]);
    const result = { status: "completed", text: "merged", link: "https://example.com/pr/1" };

    expect((await tokenClose("kid00001", { result })).status).toBe(200);
    expect((await tokenClose("kid00002")).status).toBe(200);

    const byId = Object.fromEntries((await historyStore.list({})).map((record) => [record.id, record]));
    expect(byId.kid00001.result).toEqual(result);
    expect(byId.kid00002.result).toBeNull();
  });

  it("keeps one record and one closed entry when the same child is closed twice at once", async () => {
    stateHolder.current = baseState([makeBoss("secret", "orch0001", "boss"), makeKid("kid00001", "orch0001")]);

    await Promise.all([tokenClose("kid00001"), tokenClose("kid00001"), deleteInstance("kid00001")]);

    expect(await historyStore.list({})).toHaveLength(1);
    expect((await historyStore.listActivity()).filter((entry) => entry.type === "closed")).toHaveLength(1);
  });

  it("records nothing and keeps the instance when the kill cannot be confirmed", async () => {
    stateHolder.current = baseState([makeInstance()]);
    vi.mocked(killSession).mockRejectedValue(new Error("tmux wedged"));
    vi.mocked(getSessionPresence).mockResolvedValue("present");

    expect((await deleteInstance("aaaa1111")).status).toBe(409);

    expect(await historyStore.list({})).toEqual([]);
    expect(savedState().instances).toHaveLength(1);
  });

  it("still closes with 204 when the history cannot be written", async () => {
    stateHolder.current = baseState([makeInstance()]);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(historyStore, "recordClosed").mockRejectedValue(new Error("disk full"));

    expect((await deleteInstance("aaaa1111")).status).toBe(204);
    expect(savedState().instances).toEqual([]);
  });

  it("logs cleanup-kept in the record's last events when the worktree is kept", async () => {
    stateHolder.current = baseState([makeInstance({ worktree: { sourcePath: "/work/repo", branch: "feat/w", created: false } })]);

    expect((await deleteInstance("aaaa1111")).status).toBe(200);

    const [record] = await historyStore.list({});
    expect(record.repo).toBe("/work/repo");
    expect(record.branch).toBe("feat/w");
    expect(record.lastEvents.map((event) => event.type)).toEqual(["cleanup-kept", "closed"]);
  });

  it("stores the final cost only for a Claude session that reported a positive one", async () => {
    stateHolder.current = baseState([makeInstance({ id: "claude01", tmuxSession: "ccdash-claude01" }), makeInstance({ id: "zero0001", tmuxSession: "ccdash-zero0001", label: "z" }), makeInstance({ id: "codex001", tmuxSession: "ccdash-codex001", label: "c", provider: "codex" }), makeInstance({ id: "nosnap01", tmuxSession: "ccdash-nosnap01", label: "n" })]);
    await writeSnapshot("claude01", { provider: "claude", sessionCostUsd: 2.5 });
    await writeSnapshot("zero0001", { provider: "claude", sessionCostUsd: 0 });
    await writeSnapshot("codex001", { provider: "codex", sessionCostUsd: 9 });

    for (const id of ["claude01", "zero0001", "codex001", "nosnap01"]) await deleteInstance(id);

    const byId = Object.fromEntries((await historyStore.list({})).map((record) => [record.id, record.costUsd]));
    expect(byId).toEqual({ claude01: 2.5, zero0001: null, codex001: null, nosnap01: null });
  });
});

describe("final tokens", () => {
  it("stores Claude's input plus output and Codex's rollout total, null when unknown", async () => {
    stateHolder.current = baseState([makeInstance({ id: "claude01", tmuxSession: "ccdash-claude01" }), makeInstance({ id: "codex001", tmuxSession: "ccdash-codex001", label: "c", provider: "codex" }), makeInstance({ id: "nosnap01", tmuxSession: "ccdash-nosnap01", label: "n" })]);
    await writeSnapshot("claude01", { provider: "claude", inputTokens: 1000, outputTokens: 500 });
    const rollout: string = path.join(snapshotFolder.current, "rollout.jsonl");
    await fs.writeFile(rollout, JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { total_tokens: 41000 } } } }), "utf8");
    await writeSnapshot("codex001", { provider: "codex", sessionFile: rollout });

    for (const id of ["claude01", "codex001", "nosnap01"]) await deleteInstance(id);

    const byId = Object.fromEntries((await historyStore.list({})).map((record) => [record.id, record.tokens]));
    expect(byId).toEqual({ claude01: 1500, codex001: 41000, nosnap01: null });
  });
});

describe("an orchestrator that is deleted", () => {
  it("keeps its children's history with its name and logs each detached child", async () => {
    stateHolder.current = baseState([makeBoss("secret", "orch0001", "boss"), makeKid("kid00001", "orch0001"), makeKid("kid00002", "orch0001")]);
    await deleteInstance("kid00001");

    expect((await deleteInstance("orch0001")).status).toBe(204);

    const records = await historyStore.list({});
    expect(records.map((record) => record.id).sort()).toEqual(["kid00001", "orch0001"]);
    expect(records.find((record) => record.id === "kid00001")?.parentName).toBe("boss");
    const detached = (await historyStore.listActivity()).filter((entry) => entry.type === "detached");
    expect(detached.map((entry) => entry.sessionId)).toEqual(["kid00002"]);
    expect(detached[0].label).toBe("kid-kid00002");
  });

  it("gives a person-closed child either its parent and cancelled, or neither, when the parent is deleted at the same time", async () => {
    stateHolder.current = baseState([makeBoss("secret", "orch0001", "boss"), makeKid("kid00001", "orch0001")]);

    await Promise.all([deleteInstance("kid00001"), deleteInstance("orch0001")]);

    const records = await historyStore.list({});
    const child = records.filter((record) => record.id === "kid00001");
    expect(child).toHaveLength(1);
    const withParent = child[0].parentName === "boss" && child[0].result?.status === "cancelled";
    const withoutParent = child[0].parentId === null && child[0].parentName === null && child[0].result === null;
    expect(withParent || withoutParent).toBe(true);
    expect((await historyStore.listActivity()).filter((entry) => entry.type === "closed" && entry.sessionId === "kid00001")).toHaveLength(1);
  });

  it("does not show an old parent's history to a new orchestrator that reuses its id", async () => {
    await historyStore.recordClosed({
      id: "kid00009", label: "old", tag: null, repo: "/work/old", branch: null, parentId: "orch0001", parentCreatedAt: "2025-01-01T00:00:00.000Z",
      parentName: "old boss", result: null, costUsd: null, startedAt: "2025-01-01T01:00:00.000Z", endedAt: new Date().toISOString(), retentionDays: 30,
    });
    stateHolder.current = baseState([makeBoss("secret", "orch0001", "new boss", "2026-02-02T00:00:00.000Z")]);

    expect((await getJson("/orchestrator/children/history", BOSS_HEADERS)).body).toEqual([]);
  });
});

describe("history after choosing what happens to the children", () => {
  const remove = (query: string): Promise<Response> => fetch(`${baseUrl}/instances/orch0001${query}`, { method: "DELETE", headers: COOKIE });

  beforeEach(() => {
    stateHolder.current = baseState([makeBoss("secret", "orch0001", "boss"), makeKid("kid00001", "orch0001"), makeKid("kid00002", "orch0001")]);
  });

  it("records closed children under the orchestrator's name, as cancelled by the user", async () => {
    expect((await remove("?children=close")).status).toBe(204);
    const records = await historyStore.list({});
    expect(records.find((record) => record.id === "orch0001")?.label).toBe("boss");
    for (const id of ["kid00001", "kid00002"]) {
      expect(records.find((record) => record.id === id)).toMatchObject({ parentName: "boss", result: { status: "cancelled", text: "Cancelled by user" } });
    }
  });

  it("keeps the orchestrator's name on detach, in its own record and in children closed before", async () => {
    await deleteInstance("kid00001");
    expect((await remove("?children=detach")).status).toBe(204);
    const records = await historyStore.list({});
    expect(records.find((record) => record.id === "orch0001")?.label).toBe("boss");
    expect(records.find((record) => record.id === "kid00001")?.parentName).toBe("boss");
  });
});

describe("lifecycle activity", () => {
  it("logs created for a new instance, detached for an explicit detach and restarted after a good restart", async () => {
    initMock.mockImplementation(async (_instance, onSessionCreated) => {
      await onSessionCreated?.();
    });
    const created = await fetch(`${baseUrl}/instances`, { method: "POST", headers: { "Content-Type": "application/json", ...COOKIE }, body: JSON.stringify({ locationPath: "/work/repo", label: "fresh" }) });
    await created.text();
    stateHolder.current = baseState([...savedState().instances, makeBoss("secret", "orch0001", "boss"), makeKid("kid00001", "orch0001")]);

    await fetch(`${baseUrl}/orchestrator/children/kid00001/detach`, { method: "POST", headers: BOSS_HEADERS });
    await fetch(`${baseUrl}/instances/kid00001/restart`, { method: "POST", headers: COOKIE });

    const types = (await historyStore.listActivity()).map((entry) => entry.type).sort();
    expect(types).toEqual(["created", "detached", "restarted"]);
  });

  it("does not log restarted when the restart fails, and a failing log never changes the answer", async () => {
    stateHolder.current = baseState([makeInstance()]);
    vi.mocked(handleRestartRequest).mockResolvedValue({ status: 409, body: { code: "restart-in-progress" } } as never);
    expect((await fetch(`${baseUrl}/instances/aaaa1111/restart`, { method: "POST", headers: COOKIE })).status).toBe(409);
    expect(await historyStore.listActivity()).toEqual([]);

    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(historyStore, "logActivity").mockRejectedValue(new Error("disk full"));
    vi.mocked(handleRestartRequest).mockResolvedValue({ status: 200, body: {} } as never);
    expect((await fetch(`${baseUrl}/instances/aaaa1111/restart`, { method: "POST", headers: COOKIE })).status).toBe(200);
  });
});

describe("the history API", () => {
  const seed = async (): Promise<void> => {
    const base = { tag: null, branch: null, parentId: null, parentCreatedAt: null, parentName: null, costUsd: null, retentionDays: 30 } as const;
    const now = Date.now();
    await historyStore.recordClosed({ ...base, id: "one00001", label: "one", repo: "/work/a", result: { status: "completed", text: "ok" }, startedAt: new Date(now - 7200_000).toISOString(), endedAt: new Date(now - 3600_000).toISOString() });
    await historyStore.recordClosed({ ...base, id: "two00002", label: "two", repo: "/work/b", result: { status: "failed", text: "no" }, startedAt: new Date(now - 7200_000).toISOString(), endedAt: new Date(now - 1800_000).toISOString() });
  };

  it("needs the password, lists newest first and filters by repo and result", async () => {
    await seed();
    expect((await getJson("/history", {})).status).toBe(401);
    expect((await getJson("/history", COOKIE)).body.map((record: HistoryRecord) => record.id)).toEqual(["two00002", "one00001"]);
    expect((await getJson("/history?repo=/work/a", COOKIE)).body.map((record: HistoryRecord) => record.id)).toEqual(["one00001"]);
    expect((await getJson("/history?result=failed", COOKIE)).body.map((record: HistoryRecord) => record.id)).toEqual(["two00002"]);
    expect((await getJson("/history?from=2999-01-01", COOKIE)).body).toEqual([]);
    expect((await getJson("/activity", COOKIE)).status).toBe(200);
  });

  it("says which local day it is on this machine", async () => {
    const localDay = (): string => {
      const now = new Date();
      return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
    };
    const before: string = localDay();
    const response = await fetch(`${baseUrl}/history`, { headers: COOKIE });
    expect([before, localDay()]).toContain(response.headers.get("x-server-today"));
  });

  it("answers 400 for a bad date, a rolled over date, an inverted range, a repeated parameter or an unknown result", async () => {
    for (const query of ["from=nope", "from=2026-02-31", "from=2026-06-02&to=2026-06-01", "repo=/a&repo=/b", "result=exploded"]) {
      expect((await getJson(`/history?${query}`, COOKIE)).status, query).toBe(400);
    }
    stateHolder.current = baseState([makeBoss("secret", "orch0001", "boss")]);
    for (const query of ["from=2026-02-31", "result=exploded"]) {
      expect((await getJson(`/orchestrator/children/history?${query}`, BOSS_HEADERS)).status, `token ${query}`).toBe(400);
    }
  });

  it("reads from=today as the server's own local day, on both routes", async () => {
    const now = new Date();
    const midnight: number = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const base = { tag: null, branch: null, repo: "/work/a", result: null, costUsd: null, retentionDays: 30 } as const;
    const family = { parentId: "orch0001", parentCreatedAt: "2026-01-01T00:00:00.000Z", parentName: "boss" };
    stateHolder.current = baseState([makeBoss("secret", "orch0001", "boss")]);
    family.parentCreatedAt = savedState().instances[0].createdAt;
    for (const [id, endedMs] of [["yesterday", midnight - 1], ["today", midnight]] as const) {
      const at: string = new Date(endedMs).toISOString();
      await historyStore.recordClosed({ ...base, ...family, id, label: id, startedAt: at, endedAt: at });
    }

    for (const [path, headers] of [["/history", COOKIE], ["/orchestrator/children/history", BOSS_HEADERS]] as const) {
      const listed = await getJson(`${path}?from=today`, headers);
      expect(listed.body.map((record: HistoryRecord) => record.id), path).toEqual(["today"]);
      expect((await getJson(`${path}?from=today&to=2020-01-01`, headers)).status, path).toBe(400);
    }
  });

  it("reads yesterday as the server's previous local day, on both routes", async () => {
    const now = new Date();
    const midnight: number = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const twoDaysAgo: number = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime() - 1;
    const base = { tag: null, branch: null, repo: "/work/a", result: null, costUsd: null, retentionDays: 30 } as const;
    stateHolder.current = baseState([makeBoss("secret", "orch0001", "boss")]);
    const family = { parentId: "orch0001", parentCreatedAt: savedState().instances[0].createdAt, parentName: "boss" };
    for (const [id, endedMs] of [["older", twoDaysAgo], ["yesterday", midnight - 1], ["today", midnight]] as const) {
      const at: string = new Date(endedMs).toISOString();
      await historyStore.recordClosed({ ...base, ...family, id, label: id, startedAt: at, endedAt: at });
    }

    for (const [path, headers] of [["/history", COOKIE], ["/orchestrator/children/history", BOSS_HEADERS]] as const) {
      const since = await getJson(`${path}?from=yesterday`, headers);
      expect(since.body.map((record: HistoryRecord) => record.id), path).toEqual(["today", "yesterday"]);
      const until = await getJson(`${path}?to=yesterday`, headers);
      expect(until.body.map((record: HistoryRecord) => record.id), path).toEqual(["yesterday", "older"]);
    }
  });

  it("deletes one record by its record id only with confirmation, 404 when missing, and never touches live instances", async () => {
    await seed();
    stateHolder.current = baseState([makeInstance()]);
    const [newest] = await historyStore.list({});
    const remove = (suffix: string): Promise<Response> => fetch(`${baseUrl}/history/${suffix}`, { method: "DELETE", headers: COOKIE });

    expect((await remove(newest.recordId)).status).toBe(400);
    expect((await remove(`${newest.recordId}?confirm=yes`)).status).toBe(204);
    expect((await remove(`${newest.recordId}?confirm=yes`)).status).toBe(404);

    expect(await historyStore.list({})).toHaveLength(1);
    expect(savedState().instances).toHaveLength(1);
    expect(killSession).not.toHaveBeenCalled();
  });

  it("deletes everything only with confirm=all", async () => {
    await seed();
    stateHolder.current = baseState([makeInstance()]);

    expect((await fetch(`${baseUrl}/history`, { method: "DELETE", headers: COOKIE })).status).toBe(400);
    expect((await fetch(`${baseUrl}/history?confirm=yes`, { method: "DELETE", headers: COOKIE })).status).toBe(400);
    expect(await historyStore.list({})).toHaveLength(2);
    expect((await fetch(`${baseUrl}/history?confirm=all`, { method: "DELETE", headers: COOKIE })).status).toBe(204);

    expect(await historyStore.list({})).toEqual([]);
    expect(savedState().instances).toHaveLength(1);
    expect(killSession).not.toHaveBeenCalled();
  });
});

describe("closing a child again", () => {
  const result = { status: "completed", text: "merged", link: "https://example.com/pr/1" };

  // What an MI restart loses: the answers kept in memory and the store object. The file stays.
  const restartMi = (): HistoryStore => {
    resetChildTracking();
    const restarted: HistoryStore = createHistoryStore(path.join(temporaryDirectory, "history.json"));
    _useHistoryStoreForTests(restarted);
    return restarted;
  };
  const closeAgain = async (id: string, body?: unknown, token = "secret"): Promise<{ status: number; body: any }> => {
    const response = await tokenClose(id, body, { authorization: `Bearer ${token}` });
    return { status: response.status, body: await response.json() };
  };

  beforeEach(() => {
    stateHolder.current = baseState([makeBoss("secret", "orch0001", "boss"), makeBoss("other", "orch0002", "other boss"), makeKid("kid00001", "orch0001")]);
  });

  it("answers alreadyClosed with the first result after a restart, without a second kill or record", async () => {
    expect((await closeAgain("kid00001", { result })).status).toBe(200);
    restartMi();

    const again = await closeAgain("kid00001", { result: { status: "failed", text: "later" } });

    expect(again).toEqual({ status: 200, body: { id: "kid00001", closed: true, alreadyClosed: true, result } });
    expect(killSession).toHaveBeenCalledTimes(1);
    expect(await historyStore.list({})).toHaveLength(1);
  });

  it("leaves result out when none was recorded", async () => {
    await closeAgain("kid00001");
    restartMi();
    expect(await closeAgain("kid00001")).toEqual({ status: 200, body: { id: "kid00001", closed: true, alreadyClosed: true } });
  });

  it("counts a child the person closed, with the cancelled result", async () => {
    await deleteInstance("kid00001");
    restartMi();
    expect((await closeAgain("kid00001")).body).toMatchObject({ alreadyClosed: true, result: { status: "cancelled", text: "Cancelled by user" } });
  });

  it("answers 404 for a child that never belonged to the caller", async () => {
    await closeAgain("kid00001", { result });
    restartMi();
    expect((await closeAgain("kid00001", undefined, "other")).status).toBe(404);
    expect((await closeAgain("missing1")).status).toBe(404);
  });

  it("answers 404 for a child detached and then closed", async () => {
    await fetch(`${baseUrl}/instances/kid00001/detach`, { method: "POST", headers: COOKIE });
    await deleteInstance("kid00001");
    restartMi();
    expect((await closeAgain("kid00001")).status).toBe(404);
  });

  it("does not hand a kept or recorded answer to a new orchestrator that reuses the parent id", async () => {
    await closeAgain("kid00001", { result });
    stateHolder.current = baseState([makeBoss("secret", "orch0001", "new boss", "2026-02-02T00:00:00.000Z")]);
    expect((await closeAgain("kid00001")).status).toBe(404);
  });

  it("answers 404 when the id belongs to another live instance, also one that appears during the lookup", async () => {
    await closeAgain("kid00001", { result });
    const restarted: HistoryStore = restartMi();
    const list = restarted.list;
    vi.spyOn(restarted, "list").mockImplementation(async (filter) => {
      savedState().instances.push(makeKid("kid00001", "orch0002"));
      return list(filter);
    });

    expect((await closeAgain("kid00001")).status).toBe(404);
    expect((await closeAgain("kid00001")).status).toBe(404);
    expect(killSession).toHaveBeenCalledTimes(1);
  });

  it("does not keep a history answer once its record is deleted", async () => {
    await closeAgain("kid00001", { result });
    restartMi();
    expect((await closeAgain("kid00001")).status).toBe(200);
    await historyStore.removeAll();
    expect((await closeAgain("kid00001")).status).toBe(404);
  });
});
