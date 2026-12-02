import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InstanceRecord } from "./types";

vi.mock("./store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./store")>();
  return { ...actual, loadState: vi.fn() };
});

import { loadState } from "./store";
import {
  createOrchestratorToken,
  findOrchestratorByToken,
  hashToken,
  orchestratorBaseUrl,
  parseOrchestratorConfig,
  publicInstance,
  requireOrchestratorToken,
} from "./orchestrator";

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

function makeOrchestrator(token: string, id: string = "orch0001"): InstanceRecord {
  return makeInstance({
    id,
    tmuxSession: `ccdash-${id}`,
    orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 30 } },
    tokenHash: hashToken(token),
  });
}

describe("token creation and lookup", () => {
  it("creates 32 random bytes as 64 hex chars and keeps only a sha256 hash", () => {
    const { token, tokenHash } = createOrchestratorToken();
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenHash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(tokenHash).not.toContain(token);
    expect(createOrchestratorToken().token).not.toBe(token);
  });

  it("finds the orchestrator that owns the token and nobody else", () => {
    const first = makeOrchestrator("token-one", "orch0001");
    const second = makeOrchestrator("token-two", "orch0002");
    const instances = [makeInstance(), first, second];
    expect(findOrchestratorByToken(instances, "token-one")?.id).toBe("orch0001");
    expect(findOrchestratorByToken(instances, "token-two")?.id).toBe("orch0002");
    expect(findOrchestratorByToken(instances, "token-three")).toBeUndefined();
    expect(findOrchestratorByToken(instances, "")).toBeUndefined();
  });

  it("never matches an instance that is not an orchestrator, even with a hash", () => {
    const plain = makeInstance({ tokenHash: hashToken("secret") });
    expect(findOrchestratorByToken([plain], "secret")).toBeUndefined();
  });

  it("skips a stored hash that is not a sha256 hex digest", () => {
    const broken = makeInstance({
      orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 30 } },
      tokenHash: "short",
    });
    expect(findOrchestratorByToken([broken], "short")).toBeUndefined();
  });
});

describe("publicInstance", () => {
  it("drops tokenHash and keeps everything else", () => {
    const orchestrator = makeOrchestrator("secret");
    const exposed = publicInstance(orchestrator);
    expect("tokenHash" in exposed).toBe(false);
    expect(exposed.orchestrator).toEqual(orchestrator.orchestrator);
    expect(exposed.id).toBe(orchestrator.id);
    expect(orchestrator.tokenHash).toBeDefined();
  });
});

describe("parseOrchestratorConfig", () => {
  it("fills the defaults when only some keys come", () => {
    expect(parseOrchestratorConfig({})).toEqual({ idleThresholdMinutes: 10, historyRetentionDays: 30 });
    expect(parseOrchestratorConfig({ config: { maxChildren: 5, jiraProjects: ["MI"] } })).toEqual({
      idleThresholdMinutes: 10,
      historyRetentionDays: 30,
      maxChildren: 5,
      jiraProjects: ["MI"],
    });
  });

  it("accepts the bounds and rejects what is outside them", () => {
    const withConfig = (config: Record<string, unknown>) => parseOrchestratorConfig({ config });
    expect(withConfig({ maxChildren: 1 })).not.toBeNull();
    expect(withConfig({ maxChildren: 100 })).not.toBeNull();
    expect(withConfig({ maxChildren: 0 })).toBeNull();
    expect(withConfig({ maxChildren: 101 })).toBeNull();
    expect(withConfig({ idleThresholdMinutes: 1440 })).not.toBeNull();
    expect(withConfig({ idleThresholdMinutes: 0 })).toBeNull();
    expect(withConfig({ idleThresholdMinutes: 1441 })).toBeNull();
    expect(withConfig({ historyRetentionDays: 365 })).not.toBeNull();
    expect(withConfig({ historyRetentionDays: 366 })).toBeNull();
    expect(withConfig({ historyRetentionDays: 0 })).toBeNull();
  });

  it("rejects values that are not plain objects", () => {
    expect(parseOrchestratorConfig(null)).toBeNull();
    expect(parseOrchestratorConfig([])).toBeNull();
    expect(parseOrchestratorConfig("yes")).toBeNull();
    expect(parseOrchestratorConfig({ config: null })).toBeNull();
    expect(parseOrchestratorConfig({ config: [] })).toBeNull();
  });

  it("ignores keys it does not know", () => {
    const parsed = parseOrchestratorConfig({ config: { maxChildren: 2, tokenHash: "x", extra: true } });
    expect(parsed).toEqual({ idleThresholdMinutes: 10, historyRetentionDays: 30, maxChildren: 2 });
  });
});

describe("orchestratorBaseUrl", () => {
  const savedHost = process.env.HOST;
  const savedPort = process.env.PORT;
  afterEach(() => {
    if (savedHost === undefined) delete process.env.HOST;
    else process.env.HOST = savedHost;
    if (savedPort === undefined) delete process.env.PORT;
    else process.env.PORT = savedPort;
  });

  it("uses loopback and the default port when nothing is configured or the bind is a wildcard", () => {
    delete process.env.HOST;
    delete process.env.PORT;
    expect(orchestratorBaseUrl()).toBe("http://127.0.0.1:3001/api");
    process.env.HOST = "0.0.0.0";
    process.env.PORT = "4100";
    expect(orchestratorBaseUrl()).toBe("http://127.0.0.1:4100/api");
    process.env.HOST = "::";
    expect(orchestratorBaseUrl()).toBe("http://127.0.0.1:4100/api");
    process.env.HOST = "";
    expect(orchestratorBaseUrl()).toBe("http://127.0.0.1:4100/api");
  });

  it("uses a local HOST, bracketing IPv6", () => {
    process.env.PORT = "3001";
    process.env.HOST = "192.168.1.20";
    expect(orchestratorBaseUrl()).toBe("http://192.168.1.20:3001/api");
    process.env.HOST = "::1";
    expect(orchestratorBaseUrl()).toBe("http://[::1]:3001/api");
  });

  it("is null when MI binds to an address the token routes would refuse", () => {
    process.env.HOST = "203.0.113.5";
    expect(orchestratorBaseUrl()).toBeNull();
  });
});

describe("requireOrchestratorToken", () => {
  function run(headers: Record<string, string>) {
    const response = {
      locals: {} as Record<string, unknown>,
      statusCode: 0,
      body: undefined as unknown,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(payload: unknown) {
        this.body = payload;
        return this;
      },
    };
    const next = vi.fn();
    const done = requireOrchestratorToken({ headers: { host: "127.0.0.1:3001", ...headers } } as never, response as never, next);
    return { response, next, done };
  }

  beforeEach(() => {
    vi.mocked(loadState).mockReset().mockResolvedValue({
      instances: [makeOrchestrator("good-token")],
    } as never);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it("lets a valid bearer token through and exposes its orchestrator", async () => {
    const { response, next, done } = run({ authorization: "Bearer good-token" });
    await done;
    expect(next).toHaveBeenCalledOnce();
    expect((response.locals.orchestrator as InstanceRecord).id).toBe("orch0001");
  });

  it("answers 401 without a header, with another scheme or with a wrong token", async () => {
    const badHeaders: Record<string, string>[] = [{}, { authorization: "Basic good-token" }, { authorization: "Bearer nope" }, { authorization: "Bearer " }];
    for (const headers of badHeaders) {
      const { response, next, done } = run(headers);
      await done;
      expect(response.statusCode).toBe(401);
      expect(next).not.toHaveBeenCalled();
      expect(response.locals.orchestrator).toBeUndefined();
    }
  });

  it("answers 403 for a request that did not arrive over a local path", async () => {
    const { response, next, done } = run({ authorization: "Bearer good-token", "cf-connecting-ip": "198.51.100.7" });
    await done;
    expect(response.statusCode).toBe(403);
    expect(next).not.toHaveBeenCalled();
  });

  it("answers a fixed 500 instead of rejecting when the registry cannot be read", async () => {
    vi.mocked(loadState).mockRejectedValue(new Error("registry exploded with good-token inside"));
    const { response, next, done } = run({ authorization: "Bearer good-token" });
    await expect(done).resolves.toBeUndefined();
    expect(response.statusCode).toBe(500);
    expect(JSON.stringify(response.body)).not.toContain("good-token");
    expect(next).not.toHaveBeenCalled();
  });
});
