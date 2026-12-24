// The history endpoint over real HTTP: who may call it, and that reading starts and writes nothing.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const stored = vi.hoisted(() => ({ profile: "", transcript: "" }));

vi.mock("./store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./store")>()),
  loadState: vi.fn(async () => ({ instances: [{ id: "inst", provider: "claude", tmuxSession: "ccdash-inst" }] })),
  updateState: vi.fn(),
  saveState: vi.fn(),
}));
vi.mock("./terminal", () => ({ initializeInstanceSession: vi.fn() }));
vi.mock("./tmux", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./tmux")>()),
  killSession: vi.fn(),
  pasteToSession: vi.fn(),
}));
vi.mock("./auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./auth")>()),
  isAuthEnabled: () => true,
  requireAuth: (request: express.Request, response: express.Response, next: express.NextFunction) => {
    if (request.headers.cookie === "ccdash_auth=valid") next();
    else response.status(401).json({ error: "Not authenticated" });
  },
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
      profile: stored.profile,
      sessionId: "session-1",
      transcript: stored.transcript,
      link: "reported",
    },
  })),
}));
vi.mock("./agentState", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./agentState")>()),
  resolveAgentStates: vi.fn(async () => ({})),
}));

import { HISTORY_PARSERS } from "./conversationHistory";
import { parseConversationMessage } from "./conversationContract";
import { conversationReceipts } from "./conversationReceipts";
import { apiRouter } from "./routes";
import { loadState, updateState } from "./store";
import { initializeInstanceSession } from "./terminal";
import { killSession, pasteToSession } from "./tmux";
import { listenOnFreePort } from "../../test-support/listen";

const COOKIE = { cookie: "ccdash_auth=valid" };
let root: string;
let server: ReturnType<express.Express["listen"]>;
let baseUrl: string;

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), "mi-conversation-route-"));
  stored.profile = path.join(root, "profile");
  mkdirSync(path.join(stored.profile, "projects"), { recursive: true });
  stored.transcript = path.join(stored.profile, "projects", "session-1.jsonl");
  writeFileSync(stored.transcript, Array.from({ length: 250 }, (_, index) => `{"n":${index}}\n`).join(""));
  HISTORY_PARSERS.claude = (record, { conversationKey, eventId }) => [
    { conversationKey, eventId, timestamp: "2026-12-12T10:00:00Z", source: "transcript", kind: "message", role: "user", text: `m${String(record.n)}`, phase: "final" },
  ];
  const app = express();
  app.use(express.json());
  app.use("/", apiRouter);
  ({ server, baseUrl } = await listenOnFreePort(app));
});

afterAll(() => {
  delete HISTORY_PARSERS.claude;
  server.close();
  rmSync(root, { recursive: true, force: true });
});

const get = async (url: string, headers: Record<string, string> = COOKIE): Promise<{ status: number; text: string }> => {
  const response = await fetch(`${baseUrl}${url}`, { headers });
  return { status: response.status, text: await response.text() };
};

describe("GET /instances/:id/conversation", () => {
  it("serves the snapshot and its older page without starting or writing anything", async () => {
    const first = await get("/instances/inst/conversation");
    const snapshot = parseConversationMessage(first.text);
    if (!snapshot.ok || snapshot.message.type !== "snapshot") throw new Error(first.text);
    expect(snapshot.message.events).toHaveLength(200);
    const older = await get(`/instances/inst/conversation?before=${encodeURIComponent(snapshot.message.before as string)}`);
    const page = parseConversationMessage(older.text);
    if (!page.ok || page.message.type !== "page") throw new Error(older.text);
    expect(page.message.events).toHaveLength(50);
    for (const touched of [updateState, initializeInstanceSession, killSession, pasteToSession]) {
      expect(touched).not.toHaveBeenCalled();
    }
  });

  it("refuses a repeated before as a bad cursor and an unknown instance by code", async () => {
    expect((await get("/instances/inst/conversation?before=a&before=b")).status).toBe(400);
    const missing = await get("/instances/nope/conversation");
    expect(missing.status).toBe(404);
    expect(JSON.parse(missing.text).error.code).toBe("instance-not-found");
  });

  it("says nothing of a registry that cannot be read", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(loadState).mockRejectedValueOnce(new Error(`ENOENT ${root}/instances.json`));
    const reply = await get("/instances/inst/conversation");
    expect(reply.status).toBe(500);
    expect(reply.text).not.toContain(root);
    spy.mockRestore();
  });

  it("needs a session, not a conductor token, and counts the refusals", async () => {
    expect((await get("/instances/inst/conversation", {})).status).toBe(401);
    const counters = await get("/conversation/counters");
    expect(JSON.parse(counters.text).auth).toEqual({ unauthorized: 1 });
    expect((await get("/instances/inst/conversation", { authorization: "Bearer secret" })).status).toBe(401);
  });

  it("keeps the counters to the local network", async () => {
    const remote = await get("/conversation/counters", { ...COOKIE, "cf-connecting-ip": "203.0.113.9" });
    expect(remote.status).toBe(403);
  });
});

describe("GET /instances/:id/conversation/receipts/:actionId", () => {
  const url = (instanceId: string, actionId: string): string => `/instances/${instanceId}/conversation/receipts/${actionId}`;
  const start = (actionId: string, instanceId = "inst"): void => {
    conversationReceipts.start({ actionId, instanceId, conversationKey: "c".repeat(32), text: "hello" });
  };

  it("answers the current state of the receipt, never cached", async () => {
    start("receipt-0001");
    const pending = await fetch(`${baseUrl}${url("inst", "receipt-0001")}`, { headers: COOKIE });
    expect(pending.headers.get("cache-control")).toBe("no-store");
    expect(parseConversationMessage(await pending.text())).toMatchObject({ message: { actionId: "receipt-0001", state: "pending" } });
    conversationReceipts.finish("receipt-0001", "dispatched");
    expect(JSON.parse((await get(url("inst", "receipt-0001"))).text).state).toBe("dispatched");
  });

  it("answers 404 for an id it does not know and for another instance's", async () => {
    start("receipt-0002", "other");
    for (const [instanceId, actionId] of [["inst", "receipt-none"], ["inst", "receipt-0002"], ["nope", "receipt-0001"]]) {
      const reply = await get(url(instanceId, actionId));
      expect(reply.status).toBe(404);
      expect(JSON.parse(reply.text)).toEqual({ error: "MI does not know that message." });
    }
  });

  it("is closed without a session and to a token", async () => {
    expect((await get(url("inst", "receipt-0001"), {})).status).toBe(401);
    expect((await get(url("inst", "receipt-0001"), { ...COOKIE, authorization: "Bearer secret" })).status).toBe(403);
  });

  it("says nothing of a registry that cannot be read", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(loadState).mockRejectedValueOnce(new Error(`ENOENT ${root}/instances.json`));
    const reply = await get(url("inst", "receipt-0001"));
    expect(reply.status).toBe(500);
    expect(reply.text).not.toContain(root);
    spy.mockRestore();
  });
});
