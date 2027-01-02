import http from "node:http";
import os from "node:os";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The real routes.ts and auth.ts behind a stubbed registry and a fake tmux, as authRoutes.test.ts does.
const world = vi.hoisted(() => ({
  state: { config: {} as Record<string, unknown>, instances: [] as unknown[], conductors: [] },
  typed: [] as string[],
}));

vi.mock("./store", () => ({
  loadState: vi.fn(async () => world.state),
  saveState: vi.fn(),
  updateState: vi.fn(async (update: (draft: typeof world.state) => Promise<{ result: unknown; nextState?: typeof world.state }>) => {
    const outcome = await update(world.state);
    return outcome.result;
  }),
  writeStateFileAtomic: vi.fn(),
}));
vi.mock("./paths", () => ({ pathExists: vi.fn() }));
vi.mock("./terminal", () => ({ initializeInstanceSession: vi.fn() }));
vi.mock("./tmux", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./tmux")>()),
  getOriginalPanePid: vi.fn(),
  getPaneCurrentPath: vi.fn(),
  getSessionPresence: vi.fn(),
  killSession: vi.fn(),
}));
vi.mock("./tunnel", () => ({ getTunnelStatus: vi.fn(), readTunnelLog: vi.fn(), startTunnel: vi.fn(), stopTunnel: vi.fn() }));
vi.mock("./namedTunnel", () => ({
  getTunnelMode: () => "quick",
  getNamedTunnelStatus: vi.fn(),
  startNamedTunnel: vi.fn(),
  stopNamedTunnel: vi.fn(),
}));
vi.mock("./updater", () => ({ applyUpdate: vi.fn(), checkForUpdate: vi.fn(), getUpdateStatus: vi.fn(), resetToRemote: vi.fn() }));
vi.mock("./reviewRequests", () => ({ reviewRequestFor: vi.fn() }));
vi.mock("./scriptApi", async (importOriginal) => {
  const original = await importOriginal<typeof import("./scriptApi")>();
  return {
    ...original,
    scriptStates: async (instances: { id: string }[]) => Object.fromEntries(instances.map(({ id }) => [id, "idle"])),
    scriptSender: original.createScriptSender({
      agentState: async () => ({ state: "idle", updatedAt: "2026-12-20T00:00:00.000Z" }),
      hasSession: async () => true,
      paneOf: async () => "%1",
      typeText: async (_pane: string, text: string) => void world.typed.push(`text:${text}`),
      pressKey: async (_pane: string, key: string) => void world.typed.push(key),
    }),
  };
});

const PASSWORD = "correct-password";
const basic = (password: string): string => `Basic ${Buffer.from(`script:${password}`).toString("base64")}`;

let server: http.Server;
let port: number;

function call(
  path: string,
  options: { method?: "GET" | "POST"; authorization?: string; cookie?: string; body?: unknown; contentType?: string; raw?: string; clientIp?: string } = {}
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = { host: "ai.local", "content-type": options.contentType ?? "application/json" };
  // Cloudflare's header: present, the call is public and this is its address.
  if (options.clientIp !== undefined) headers["cf-connecting-ip"] = options.clientIp;
  if (options.cookie !== undefined) headers.cookie = options.cookie;
  if (options.authorization !== undefined) headers.authorization = options.authorization;
  return new Promise((resolve, reject) => {
    const request = http.request({ port, path, method: options.method ?? "POST", headers }, (response) => {
      let raw = "";
      response.on("data", (chunk: Buffer) => (raw += chunk.toString()));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body: raw === "" ? {} : (JSON.parse(raw) as Record<string, unknown>) }));
    });
    request.on("error", reject);
    request.end(options.method === "GET" ? undefined : (options.raw ?? JSON.stringify(options.body ?? {})));
  });
}

beforeEach(async () => {
  world.typed = [];
  world.state = {
    config: {},
    instances: [
      { id: "aaaa1111", label: "Future", tmuxSession: "ccdash-a", provider: "claude" },
      { id: "bbbb2222", label: "Corp", tmuxSession: "ccdash-b", provider: "claude", configDir: "/home/x/.claude-in" },
    ],
    conductors: [],
  };
  vi.stubEnv("DASHBOARD_PASSWORD", PASSWORD);
  vi.resetModules();
  const { apiRouter } = await import("./routes");
  const app = express();
  app.use(express.json());
  app.use("/", apiRouter);
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  port = (server.address() as AddressInfo).port;
});

afterEach(() => {
  server.close();
  vi.unstubAllEnvs();
});

describe("script API", () => {
  it("lists the sessions with id, name and state, without the work instance", async () => {
    const answer = await call("/script/instances", { method: "GET", authorization: basic(PASSWORD) });
    expect(answer).toEqual({ status: 200, body: { instances: [{ id: "aaaa1111", name: "Future", mac: os.hostname(), state: "idle" }] } });
  });

  it("filters the list by a search text, best match first", async () => {
    (world.state.instances as unknown[]).push({ id: "cccc3333", label: "Futuro Estudio", tmuxSession: "ccdash-c", provider: "claude" });
    const answer = await call("/script/instances?q=futuro", { method: "GET", authorization: basic(PASSWORD) });
    expect((answer.body.instances as { id: string }[]).map((item) => item.id)).toEqual(["cccc3333", "aaaa1111"]);
    const none = await call("/script/instances?q=zzzzzz", { method: "GET", authorization: basic(PASSWORD) });
    expect(none.body).toEqual({ instances: [] });
  });

  it("passes the raw option on to the sender", async () => {
    const answer = await call("/script/send", { authorization: basic(PASSWORD), body: { target: "Future", text: "hola", raw: true } });
    expect(answer.body).toMatchObject({ ok: true, raw: true });
  });

  it("types text and Enter into a session chosen by name", async () => {
    const answer = await call("/script/send", { authorization: basic(PASSWORD), body: { target: "Future", text: "hola", enter: true } });
    expect(answer.body).toEqual({ ok: true, action: "send", typed: { chars: 4, enter: true } });
    expect(world.typed).toEqual(["text:hola", "Enter"]);
  });

  it("presses Enter alone and Escape by id", async () => {
    await call("/script/enter", { authorization: basic(PASSWORD), body: { target: "aaaa1111" } });
    await call("/script/escape", { authorization: basic(PASSWORD), body: { target: "aaaa1111" } });
    expect(world.typed).toEqual(["Enter", "Escape"]);
  });

  it("refuses an unknown name with an empty list and the work instance as if it did not exist", async () => {
    const none = await call("/script/send", { authorization: basic(PASSWORD), body: { target: "Nope", text: "x" } });
    const work = await call("/script/send", { authorization: basic(PASSWORD), body: { target: "Corp", text: "x" } });
    expect(none).toEqual({ status: 404, body: { ok: false, error: "no-match", message: expect.any(String), matches: [] } });
    expect(work.status).toBe(404);
    expect(world.typed).toEqual([]);
  });

  it("refuses a name that matches several sessions and lists them", async () => {
    (world.state.instances as unknown[]).push({ id: "cccc3333", label: "future", tmuxSession: "ccdash-c", provider: "claude" });
    const answer = await call("/script/send", { authorization: basic(PASSWORD), body: { target: "Future", text: "x" } });
    expect(answer.status).toBe(409);
    expect(answer.body.matches).toEqual([
      { id: "aaaa1111", name: "Future", mac: os.hostname(), state: "idle" },
      { id: "cccc3333", name: "future", mac: os.hostname(), state: "idle" },
    ]);
    expect(world.typed).toEqual([]);
  });

  it("refuses a wrong login, and slows down repeated ones", async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await call("/script/instances", { method: "GET", authorization: basic("wrong") })).status).toBe(401);
    }
    expect((await call("/script/instances", { method: "GET", authorization: basic("wrong") })).status).toBe(429);
    // Locked even for the right password: a guess learns nothing.
    expect((await call("/script/instances", { method: "GET", authorization: basic(PASSWORD) })).status).toBe(429);
  });

  // 100 wrong passwords, five from each public address: the global limit of the login.
  async function guessFromManyAddresses(paths: string[]): Promise<void> {
    for (let address = 0; address < 20; address += 1) {
      const path = paths[address % paths.length];
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await call(path, {
          method: path === "/auth/login" ? "POST" : "GET",
          clientIp: `203.0.113.${address}`,
          authorization: path === "/auth/login" ? undefined : basic("wrong"),
          body: { password: "wrong" },
        });
      }
    }
  }
  const list = (clientIp?: string, password: string = PASSWORD, cookie?: string): Promise<{ status: number }> =>
    call("/script/instances", { method: "GET", clientIp, authorization: basic(password), cookie });

  it("stops guessing from many addresses at the login's global limit", async () => {
    await guessFromManyAddresses(["/script/instances", "/auth/login"]);
    expect((await list("198.51.100.1")).status).toBe(429);
  });

  it("counts the script failures for the login too", async () => {
    await guessFromManyAddresses(["/script/instances"]);
    const login = await call("/auth/login", { clientIp: "198.51.100.1", body: { password: PASSWORD } });
    expect(login.status).toBe(429);
  });

  it("lets a device that logged in before, and a local script, past the global limit only", async () => {
    const { TRUSTED_DEVICE_COOKIE_NAME, issueTrustedDeviceToken } = await import("./auth");
    const cookie = `${TRUSTED_DEVICE_COOKIE_NAME}=${(await issueTrustedDeviceToken()).value}`;
    await guessFromManyAddresses(["/script/instances"]);
    expect((await list()).status).toBe(200);
    expect((await list("198.51.100.1", PASSWORD, cookie)).status).toBe(200);
    for (let attempt = 0; attempt < 5; attempt += 1) await list("198.51.100.1", "wrong", cookie);
    expect((await list("198.51.100.1", PASSWORD, cookie)).status).toBe(429);
  });

  it("refuses a call with no login", async () => {
    expect((await call("/script/instances", { method: "GET" })).status).toBe(401);
  });

  it("accepts the cookie that POST /auth/login returns", async () => {
    const { AUTH_COOKIE_NAME, issueToken } = await import("./auth");
    const { value } = await issueToken();
    const answer = await call("/script/instances", { method: "GET", cookie: `${AUTH_COOKIE_NAME}=${value}` });
    expect(answer.status).toBe(200);
  });

  it("is off when the config says so", async () => {
    world.state.config = { scriptApi: { enabled: false } };
    const answer = await call("/script/instances", { method: "GET", authorization: basic(PASSWORD) });
    expect(answer.status).toBe(404);
  });

  it("accepts only JSON", async () => {
    const answer = await call("/script/send", {
      authorization: basic(PASSWORD),
      contentType: "application/x-www-form-urlencoded",
      raw: "target=Future&text=hola",
    });
    expect(answer.status).toBe(415);
    expect(world.typed).toEqual([]);
  });
});
