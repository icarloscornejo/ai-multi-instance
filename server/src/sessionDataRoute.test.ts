import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { DashboardState } from "./types";

// Same store stand-in as the other route suites; data files go to a temp folder.
const holder = vi.hoisted(() => ({ state: null as unknown, folder: "" }));
vi.mock("./store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./store")>()),
  loadState: vi.fn(async () => holder.state),
  updateState: vi.fn(async (mutator: (draft: unknown) => Promise<{ result: unknown; nextState?: unknown }>) => {
    const outcome = await mutator(structuredClone(holder.state));
    if (outcome.nextState !== undefined) holder.state = outcome.nextState;
    return outcome.result;
  }),
}));
vi.mock("./liveStatus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./liveStatus")>()),
  snapshotDirectory: () => holder.folder,
}));
vi.mock("./terminal", () => ({ initializeInstanceSession: vi.fn() }));
vi.mock("./tmux", () => ({
  getOriginalPanePid: vi.fn(async () => null),
  getPaneCurrentPath: vi.fn(async () => "/work/repo"),
  getSessionPresence: vi.fn(async () => "absent"),
  killSession: vi.fn(async () => undefined),
  signalChannel: vi.fn(async () => undefined),
}));
vi.mock("./agentState", () => ({ probePaneAgent: vi.fn(async () => ({ kind: "none" })), readAgentStateFile: vi.fn(), resolveAgentStates: vi.fn() }));
vi.mock("./git", async (importOriginal) => ({ ...(await importOriginal<typeof import("./git")>()), currentBranch: vi.fn(async () => "main") }));
vi.mock("./tunnel", () => ({ getTunnelStatus: vi.fn(), readTunnelLog: vi.fn(), startTunnel: vi.fn(), stopTunnel: vi.fn() }));
vi.mock("./updater", () => ({ applyUpdate: vi.fn(), checkForUpdate: vi.fn(), getUpdateStatus: vi.fn(), resetToRemote: vi.fn() }));
vi.mock("./prEventsPoller", () => ({ getPrEventsStatus: vi.fn(() => ({})) }));
vi.mock("./auth", () => ({
  AUTH_COOKIE_NAME: "ccdash_auth",
  isAuthEnabled: () => true,
  requireAuth: (request: express.Request, response: express.Response, next: express.NextFunction) => {
    if (request.headers.cookie === "ccdash_auth=valid") next();
    else response.status(401).json({ error: "Not authenticated" });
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

import { _useHistoryStoreForTests, createHistoryStore } from "./history";
import { ensureSessionDataFolders, sessionDataPath } from "./sessionData";
import { apiRouter } from "./routes";

const ID = "aaaa1111";
const COOKIE = { cookie: "ccdash_auth=valid" };
let server: ReturnType<express.Express["listen"]>;
let baseUrl: string;

const get = (id: string, headers: Record<string, string> = COOKIE): Promise<Response> =>
  fetch(`${baseUrl}/instances/${id}/session-data`, { headers });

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
  holder.folder = await fs.mkdtemp(path.join(os.tmpdir(), "mi-session-data-routes-"));
  _useHistoryStoreForTests(createHistoryStore(path.join(holder.folder, "history.json")));
  await ensureSessionDataFolders();
  holder.state = {
    schemaVersion: 3,
    config: { locations: ["/work/repo"], enabledProviders: ["claude"] },
    sessionsByKey: {},
    instances: [
      { id: ID, label: "repo", locationPath: "/work/repo", tmuxSession: `ccdash-${ID}`, provider: "claude", command: "claude", model: null, effort: null, fontSize: 13, createdAt: "2026-01-01T00:00:00.000Z" },
    ],
  } as unknown as DashboardState;
});

afterEach(async () => {
  await fs.rm(holder.folder, { recursive: true, force: true });
});

describe("GET /instances/:id/session-data", () => {
  it("is behind the same auth as the other session routes", async () => {
    expect((await get(ID, {})).status).toBe(401);
  });

  it("answers 404 for a session that does not exist", async () => {
    expect((await get("bbbb2222")).status).toBe(404);
  });

  it("answers with no data for a session that never wrote any", async () => {
    const response = await get(ID);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ snapshot: null, stale: false, updatedAt: null });
  });

  it("serves the snapshot and its freshness without touching the session record", async () => {
    const before: string = JSON.stringify(holder.state);
    await fs.writeFile(sessionDataPath(ID), JSON.stringify({ cost: 2 }));
    const body = (await (await get(ID)).json()) as { snapshot: unknown; stale: boolean; updatedAt: string };
    expect(body.snapshot).toEqual({ cost: 2 });
    expect(body.stale).toBe(false);
    expect(Number.isNaN(Date.parse(body.updatedAt))).toBe(false);
    expect(JSON.stringify(holder.state)).toBe(before);
  });

  it("drops both files when the session is closed", async () => {
    await fs.writeFile(sessionDataPath(ID), "{}");
    await get(ID);
    const response = await fetch(`${baseUrl}/instances/${ID}`, { method: "DELETE", headers: COOKIE });
    expect(response.status).toBe(204);
    await expect(fs.stat(sessionDataPath(ID))).rejects.toThrow();
    await expect(fs.stat(path.join(holder.folder, "session-data-last", `${ID}.json`))).rejects.toThrow();
  });
});
