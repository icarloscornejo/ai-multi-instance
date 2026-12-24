import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InstanceRecord } from "./types";

vi.mock("./store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./store")>();
  return { ...actual, loadState: vi.fn() };
});

import { loadState } from "./store";
import {
  buildChildCreatePayload,
  createOrchestratorToken,
  findOrchestratorByToken,
  hashToken,
  isChildIdTaken,
  orchestratorBaseUrl,
  parseCloseResult,
  parseOrchestratorConfig,
  publicInstance,
  requireOrchestratorToken,
  reserveChildSlot,
  resetChildTracking,
  singleFlightClose,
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

beforeEach(resetChildTracking);

describe("reserveChildSlot", () => {
  const parentWith = (maxChildren?: number): InstanceRecord => ({
    ...makeOrchestrator("t"),
    orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 30, ...(maxChildren === undefined ? {} : { maxChildren }) } },
  });
  const childOf = (id: string): InstanceRecord => makeInstance({ id, tmuxSession: `ccdash-${id}`, parentId: "orch0001" });

  it("lets exactly one of several parallel reservations take the last slot", () => {
    const parent = parentWith(2);
    const persisted = [parent, childOf("kid00001")];
    const releases = ["new00001", "new00002", "new00003", "new00004"].map((id) => reserveChildSlot(parent, persisted, id));
    expect(releases.filter((release) => release !== null)).toHaveLength(1);
  });

  it("frees the slot on release, once, and counts an id that is already persisted only once", () => {
    const parent = parentWith(1);
    const release = reserveChildSlot(parent, [parent], "new00001") as () => void;
    expect(reserveChildSlot(parent, [parent], "new00002")).toBeNull();
    // The store published the child before the reservation was released: still one slot used.
    expect(reserveChildSlot(parent, [parent, childOf("new00001")], "new00003")).toBeNull();
    release();
    release();
    expect(reserveChildSlot(parent, [parent], "new00004")).not.toBeNull();
  });

  it("has no cap when maxChildren is not set", () => {
    const parent = parentWith();
    for (let index = 0; index < 120; index += 1) expect(reserveChildSlot(parent, [parent], `many${index}`)).not.toBeNull();
  });

  it("reports an id that is reserved as taken until it is released", () => {
    const parent = parentWith(5);
    const release = reserveChildSlot(parent, [parent], "taken001") as () => void;
    expect(isChildIdTaken("taken001")).toBe(true);
    release();
    expect(isChildIdTaken("taken001")).toBe(false);
  });
});

describe("parseCloseResult", () => {
  it("accepts the three statuses with or without a link", () => {
    for (const status of ["completed", "failed", "cancelled"]) {
      expect(parseCloseResult({ status, text: "done" })).toEqual({ status, text: "done" });
    }
    expect(parseCloseResult({ status: "completed", text: "x".repeat(500), link: "https://example.com/pr/1" })).not.toBeNull();
  });

  it("rejects a bad status, empty or 501 char text, a non http link and extra keys", () => {
    expect(parseCloseResult({ status: "done", text: "x" })).toBeNull();
    expect(parseCloseResult({ status: "completed", text: "" })).toBeNull();
    expect(parseCloseResult({ status: "completed", text: "x".repeat(501) })).toBeNull();
    expect(parseCloseResult({ status: "completed", text: "x", link: "ftp://example.com" })).toBeNull();
    expect(parseCloseResult({ status: "completed", text: "x", link: `https://e.com/${"a".repeat(2048)}` })).toBeNull();
    expect(parseCloseResult({ status: "completed", text: "x", extra: 1 })).toBeNull();
    expect(parseCloseResult(null)).toBeNull();
    expect(parseCloseResult([])).toBeNull();
  });
});

describe("buildChildCreatePayload", () => {
  it("keeps only the whitelisted keys", () => {
    const built = buildChildCreatePayload({
      locationPath: "/work/repo", label: "kid", provider: "claude", branchAction: null, parentId: "evil", shellOnly: true,
      orchestrator: {}, resumeSession: true, tag: { label: "MI-1" }, message: "hello",
    });
    expect(built).toEqual({ payload: { locationPath: "/work/repo", label: "kid", provider: "claude", resumeSession: false }, tag: { label: "MI-1" }, message: "hello" });
  });

  it("rejects non objects, a bad tag, a message on a non claude agent and an unpasteable message", () => {
    expect("error" in (buildChildCreatePayload([]) as object)).toBe(true);
    expect("error" in (buildChildCreatePayload({ locationPath: "/w", tag: { label: "" } }) as object)).toBe(true);
    expect("error" in (buildChildCreatePayload({ locationPath: "/w", provider: "cursor", message: "hi" }) as object)).toBe(true);
    expect(buildChildCreatePayload({ locationPath: "/w", provider: "codex", message: "hi" })).toMatchObject({ message: "hi" });
    expect("error" in (buildChildCreatePayload({ locationPath: "/w", message: 5 }) as object)).toBe(true);
    expect("error" in (buildChildCreatePayload({ locationPath: "/w", message: "bad\u001b" }) as object)).toBe(true);
  });

  it("passes a trimmed command, model and effort, and rejects a bad command", () => {
    expect(buildChildCreatePayload({ locationPath: "/w", command: "  /bin/wrap.sh ", model: "opus", effort: "high" })).toEqual({
      payload: { locationPath: "/w", command: "/bin/wrap.sh", model: "opus", effort: "high", resumeSession: false },
    });
    for (const command of [5, "", "   ", "a\nb", "a\rb", "a\0b"]) {
      expect("error" in (buildChildCreatePayload({ locationPath: "/w", command }) as object)).toBe(true);
    }
  });

  it("treats an empty message as absent", () => {
    expect(buildChildCreatePayload({ locationPath: "/w", message: "   " })).toEqual({ payload: { locationPath: "/w", resumeSession: false } });
  });
});

describe("singleFlightClose", () => {
  it("runs once for concurrent callers and tells later ones it was already closed", async () => {
    const run = vi.fn(async () => ({ status: 200, body: { closed: true } }));
    const [first, second] = await Promise.all([singleFlightClose("p:c1", run), singleFlightClose("p:c1", run)]);
    expect(first).toBe(second);
    expect(await singleFlightClose("p:c1", run)).toEqual({ status: 200, body: { closed: true, alreadyClosed: true } });
    expect(first.body).toEqual({ closed: true });
    expect(run).toHaveBeenCalledOnce();
  });

  it("forgets a failed or non 200 flight so a retry can run", async () => {
    const run = vi.fn(async () => ({ status: 404, body: {} }));
    await singleFlightClose("p:c2", run);
    await singleFlightClose("p:c2", run);
    const rejecting = vi.fn(async () => {
      throw new Error("boom");
    });
    await expect(singleFlightClose("p:c3", rejecting)).rejects.toThrow("boom");
    await expect(singleFlightClose("p:c3", rejecting)).rejects.toThrow("boom");
    expect(run).toHaveBeenCalledTimes(2);
    expect(rejecting).toHaveBeenCalledTimes(2);
  });
});
