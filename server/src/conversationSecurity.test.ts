// Over real HTTP: the flags, who may read a transcript, and that reading it leaves no copy.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
  profile: "",
  transcript: "",
  auth: false,
  tunnel: "quick",
  config: {} as Record<string, unknown>,
  saved: [] as string[],
}));
const state = () => ({ config: world.config, instances: [{ id: "inst", provider: "claude", tmuxSession: "ccdash-inst" }] });

vi.mock("./store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./store")>()),
  loadState: vi.fn(async () => state()),
  updateState: vi.fn(async (change: (draft: ReturnType<typeof state>) => Promise<{ result: unknown }>) => {
    const draft = state();
    const { result } = await change(draft);
    world.config = draft.config;
    world.saved.push(JSON.stringify(draft));
    return result;
  }),
  saveState: vi.fn(),
}));
vi.mock("./terminal", () => ({ initializeInstanceSession: vi.fn() }));
vi.mock("./namedTunnel", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./namedTunnel")>()),
  getTunnelMode: () => world.tunnel,
}));
vi.mock("./auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./auth")>()),
  isAuthEnabled: () => world.auth,
  // The real one asks its own module's isAuthEnabled, which a mock does not reach.
  requireAuth: (_request: express.Request, response: express.Response, next: express.NextFunction) =>
    world.auth ? void response.status(401).json({ error: "Unauthorized" }) : next(),
}));
vi.mock("./conversationIdentity", () => ({
  resolveConversationIdentity: vi.fn(async () => ({
    status: "resolved",
    identity: {
      conversationKey: "c".repeat(32),
      instanceId: "inst",
      paneId: "%1",
      generation: "g".repeat(32),
      paneJobPid: 100,
      provider: "claude",
      profile: world.profile,
      sessionId: "session-1",
      transcript: world.transcript,
      link: "reported",
    },
  })),
}));
vi.mock("./agentState", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./agentState")>()),
  resolveAgentStates: vi.fn(async () => ({})),
}));

import { conversationCounters } from "./conversationCounters";
import { apiRouter } from "./routes";
import { ensureSessionDataFolders, removeSessionData, sessionDataPath } from "./sessionData";
import { saveState } from "./store";
import { listenOnFreePort } from "../../test-support/listen";

const CANARY = "canary-transcript-text";
let root: string;
let server: ReturnType<express.Express["listen"]>;
let baseUrl: string;

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), "mi88-security-"));
  world.profile = path.join(root, "profile");
  mkdirSync(path.join(world.profile, "projects"), { recursive: true });
  world.transcript = path.join(world.profile, "projects", "session-1.jsonl");
  writeFileSync(world.transcript, `${JSON.stringify({ type: "user", uuid: "u1", timestamp: "2026-12-14T10:00:00.000Z", message: { content: CANARY } })}\n`);
  const app = express();
  app.use(express.json());
  app.use("/", apiRouter);
  ({ server, baseUrl } = await listenOnFreePort(app));
});

afterAll(() => {
  server.close();
  rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  world.auth = false;
  world.tunnel = "quick";
  world.config = { locations: [], enabledProviders: ["claude"] };
  world.saved = [];
});

const call = (url: string, init: RequestInit = {}) => fetch(`${baseUrl}${url}`, init);
const read = (headers: Record<string, string> = {}) => call("/instances/inst/conversation", { headers });
const put = (body: unknown, headers: Record<string, string> = {}) =>
  call("/config/conversation", { method: "PUT", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

describe("the conversation flags on the server", () => {
  it("serves by default, and refuses with the master or the provider off", async () => {
    expect(await (await read()).text()).toContain(CANARY);
    for (const patch of [{ enabled: false }, { enabled: true, providers: { claude: { read: false } } }]) {
      expect((await put(patch)).status).toBe(200);
      const refused = await read();
      expect(refused.status).toBe(409);
      expect((await refused.json()).error).toMatchObject({ code: "conversation-disabled", retryable: false });
    }
  });

  it("refuses an older page too once the provider is off", async () => {
    // The provider, not the master: that one returns before the older page is even looked at.
    await put({ providers: { claude: { read: false } } });
    const cursor = Buffer.from(JSON.stringify({ k: "c".repeat(32), e: "p", o: 1, s: 0, c: "x" })).toString("base64url");
    expect((await call(`/instances/inst/conversation?before=${cursor}`)).status).toBe(409);
  });

  it("answers the resolved flags, keeps a change and refuses a bad patch", async () => {
    expect((await (await call("/config")).json()).conversation.enabled).toBe(true);
    expect((await put({ enabled: "no" })).status).toBe(400);
    await put({ enabled: false });
    expect((await (await call("/config")).json()).conversation.enabled).toBe(false);
  });
});

describe("who may read a transcript", () => {
  it("opens no transcript and no flag to a token, even with no password", async () => {
    const token = { authorization: "Bearer anything" };
    expect((await read(token)).status).toBe(403);
    expect((await put({ enabled: false }, token)).status).toBe(403);
  });

  it("is never cached, refusals and the named tunnel's closed door included", async () => {
    expect((await read()).headers.get("cache-control")).toBe("no-store");
    world.auth = true;
    const unauthorized = await read();
    expect([unauthorized.status, unauthorized.headers.get("cache-control")]).toEqual([401, "no-store"]);
    world.auth = false;
    world.tunnel = "named";
    // fetch will not send a Host of its own.
    const closed = await new Promise<{ status?: number; cache?: string }>((resolve, reject) => {
      httpRequest(`${baseUrl}/instances/inst/conversation`, { headers: { host: "public.example.com" } }, (response) => {
        response.resume();
        resolve({ status: response.statusCode, cache: response.headers["cache-control"] });
      })
        .on("error", reject)
        .end();
    });
    expect(closed).toEqual({ status: 503, cache: "no-store" });
  });
});

describe("who may send", () => {
  const post = (headers: Record<string, string>, body: unknown = { actionId: "action-000001", conversationKey: "c".repeat(32), text: CANARY }) =>
    call("/instances/inst/conversation/send", { method: "POST", headers, body: JSON.stringify(body) });
  const json = { "content-type": "application/json" };

  it("answers a receipt that says sending is off, by default", async () => {
    const reply = await post(json);
    expect([reply.status, reply.headers.get("cache-control")]).toEqual([200, "no-store"]);
    expect(await reply.json()).toMatchObject({ type: "receipt", state: "failed", error: { code: "send-disabled" } });
  });

  it("takes nothing from a token, a missing session or a body a cross-site form can send", async () => {
    expect((await post({ ...json, authorization: "Bearer anything" })).status).toBe(403);
    world.auth = true;
    expect((await post(json)).status).toBe(401);
    world.auth = false;
    const form = await post({ "content-type": "text/plain" });
    expect(await form.json()).toMatchObject({ state: "failed", error: { code: "invalid-payload" } });
  });

  it("guards Stop the same way", async () => {
    const stop = (headers: Record<string, string>) =>
      call("/instances/inst/conversation/stop", {
        method: "POST",
        headers,
        body: JSON.stringify({ actionId: "action-000002", conversationKey: "c".repeat(32), turnStartedAt: "2026-12-14T09:59:00Z" }),
      });
    expect(await (await stop(json)).json()).toMatchObject({ type: "receipt", state: "failed" });
    expect((await stop({ ...json, authorization: "Bearer anything" })).status).toBe(403);
    world.auth = true;
    expect((await stop(json)).status).toBe(401);
    world.auth = false;
    expect(await (await stop({ "content-type": "text/plain" })).json()).toMatchObject({ error: { code: "invalid-payload" } });
  });

  it("guards the command list the same way", async () => {
    const list = (headers: Record<string, string>) => call("/instances/inst/conversation/commands", { headers });
    expect((await list({ authorization: "Bearer anything" })).status).toBe(403);
    world.auth = true;
    expect((await list({})).status).toBe(401);
  });

  it("guards a command panel the same way", async () => {
    const panel = (headers: Record<string, string>) => call("/instances/inst/conversation/commands/permissions", { headers });
    expect((await panel({ authorization: "Bearer anything" })).status).toBe(403);
    world.auth = true;
    expect((await panel({})).status).toBe(401);
  });

  it("guards withdraw the same way", async () => {
    const withdraw = (headers: Record<string, string>) =>
      call("/instances/inst/conversation/withdraw", {
        method: "POST",
        headers,
        body: JSON.stringify({ actionId: "action-000003", conversationKey: "c".repeat(32) }),
      });
    expect(await (await withdraw(json)).json()).toMatchObject({ type: "receipt", state: "uncertain" });
    expect((await withdraw({ ...json, authorization: "Bearer anything" })).status).toBe(403);
    world.auth = true;
    expect((await withdraw(json)).status).toBe(401);
    world.auth = false;
    expect(await (await withdraw({ "content-type": "text/plain" })).json()).toMatchObject({ error: { code: "invalid-payload" } });
  });
});

describe("who may answer a request", () => {
  const list = (headers: Record<string, string> = {}) => call("/instances/inst/conversation/requests", { headers });
  const post = (headers: Record<string, string>) =>
    call("/instances/inst/conversation/answer", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: "{}" });

  it("offers nothing by default, never cached", async () => {
    const reply = await list();
    expect([reply.status, reply.headers.get("cache-control"), await reply.json()]).toEqual([200, "no-store", []]);
  });

  it("takes nothing from a token or without the login", async () => {
    const token = { authorization: "Bearer anything" };
    expect([(await list(token)).status, (await post(token)).status]).toEqual([403, 403]);
    world.auth = true;
    expect([(await list()).status, (await post({})).status]).toEqual([401, 401]);
  });
});

describe("no copy of the transcript", () => {
  it("writes none of its text to the registry, the counters or the log", async () => {
    const lines: unknown[] = [];
    const spies = (["log", "warn", "error"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args) => void lines.push(args)),
    );
    await read();
    await put({ enabled: true });
    spies.forEach((spy) => spy.mockRestore());
    const written = [lines, world.saved, vi.mocked(saveState).mock.calls, conversationCounters.snapshot()];
    expect(JSON.stringify(written)).not.toContain(CANARY);
  });

  it("leaves the provider's file when MI removes what it keeps of a session", async () => {
    const before: string = readFileSync(world.transcript, "utf8");
    const id = `mi88-${process.pid}`;
    await ensureSessionDataFolders();
    // The worst case: what MI is about to remove is a link to the transcript.
    symlinkSync(world.transcript, sessionDataPath(id));
    await removeSessionData(id);
    expect(readFileSync(world.transcript, "utf8")).toBe(before);
  });
});
