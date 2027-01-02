import type { IncomingMessage } from "node:http";
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
  tunnel: "quick",
  auth: true,
  quickUrl: null as string | null,
  rotated: undefined as (() => void) | undefined,
}));

vi.mock("./namedTunnel", () => ({ getTunnelMode: () => world.tunnel }));
vi.mock("./tunnel", () => ({ getTunnelStatus: () => ({ url: world.quickUrl }) }));
vi.mock("./auth", () => ({
  AUTH_COOKIE_NAME: "ccdash_auth",
  isAuthEnabled: () => world.auth,
  revokeLiveSockets: (clients: Iterable<{ terminate(): void }>) => [...clients].forEach((client) => client.terminate()),
  setSecretRotatedListener: (listener: () => void) => void (world.rotated = listener),
  readCookie: (header: string | undefined) => header?.split("=")[1],
  verifyToken: async (token: string | undefined) => token === "valid",
}));

import { revokeOnSecretRotation, upgradeRefusal } from "./wsGate";

const request = (cookie?: string, host: string = "public.example.com"): IncomingMessage =>
  ({ headers: { host, cookie } }) as IncomingMessage;

beforeEach(() => {
  world.tunnel = "quick";
  world.auth = true;
  world.quickUrl = "https://quiet-pond.trycloudflare.com";
});

// A browser's upgrade: the page's origin, the Host that reaches us and what Caddy adds.
const fromPage = (origin: string, host: string, forwardedHost?: string): IncomingMessage =>
  ({
    headers: { origin, host, "x-forwarded-host": forwardedHost, cookie: "ccdash_auth=valid" },
  }) as unknown as IncomingMessage;

describe("the page that opens a websocket", () => {
  it.each([
    ["direct", "http://localhost:3001", "localhost:3001"],
    ["direct by address", "http://127.0.0.1:3196", "127.0.0.1:3196"],
    ["the dev server", "http://localhost:5173", "localhost:5173"],
    ["Caddy", "http://ai.local", "ai.local", "ai.local"],
    ["the home network, Host rewritten by Caddy", "http://192.168.1.20", "ai.local", "192.168.1.20"],
    ["the quick tunnel, its name in no header", "https://quiet-pond.trycloudflare.com", "ai.local", "ai.local"],
    ["the named tunnel", "https://mi.example.com", "mi.example.com"],
  ])("accepts MI's own page: %s", async (_path, origin, host, forwardedHost?: string) => {
    expect(await upgradeRefusal(fromPage(origin, host, forwardedHost))).toBeNull();
  });

  it.each([
    ["another port", "http://localhost:8080", "localhost:3001"],
    ["another host", "http://evil.example", "localhost:3001"],
    ["another port of the home network address", "http://192.168.1.20:8080", "ai.local", "192.168.1.20"],
    ["the Host Caddy writes, not the one the browser used", "http://ai.local", "ai.local", "192.168.1.20"],
    ["another site on the named tunnel", "https://evil.example", "mi.example.com"],
    ["someone else's quick tunnel", "https://other.trycloudflare.com", "ai.local", "ai.local"],
    ["https on a local host, which is another port", "https://localhost", "localhost"],
    ["an opaque origin", "null", "localhost:3001"],
  ])("refuses %s", async (_case, origin, host, forwardedHost?: string) => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await upgradeRefusal(fromPage(origin, host, forwardedHost))).toBe("403 Forbidden");
  });

  it("refuses a quick tunnel name once that tunnel is gone", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    world.quickUrl = null;
    expect(await upgradeRefusal(fromPage("https://quiet-pond.trycloudflare.com", "ai.local", "ai.local"))).toBe("403 Forbidden");
  });

  it("refuses another page when no password is set", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    world.auth = false;
    expect(await upgradeRefusal(fromPage("http://localhost:8080", "localhost:3001"))).toBe("403 Forbidden");
  });

  it("leaves one short log line with the origin and no cookie", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await upgradeRefusal(fromPage(`http://evil.example/${"a".repeat(5000)}`, "localhost:3001"));
    expect(warn).toHaveBeenCalledOnce();
    const line = String(warn.mock.calls[0].join(" "));
    expect(line).toContain("http://evil.example");
    expect(line).not.toContain("ccdash_auth");
    expect(line).not.toContain("valid");
    expect(line.length).toBeLessThan(300);
  });
});

describe("logout", () => {
  it("cuts every socket of every websocket server when the secret rotates", () => {
    const terminal = { clients: [{ terminate: vi.fn() }] };
    const conversation = { clients: [{ terminate: vi.fn() }, { terminate: vi.fn() }] };
    revokeOnSecretRotation(terminal, conversation);
    world.rotated?.();
    for (const client of [...terminal.clients, ...conversation.clients]) expect(client.terminate).toHaveBeenCalledOnce();
  });
});

describe("the check before any websocket upgrade", () => {
  it("needs the session cookie", async () => {
    expect(await upgradeRefusal(request())).toBe("401 Unauthorized");
    expect(await upgradeRefusal(request("ccdash_auth=stolen"))).toBe("401 Unauthorized");
    expect(await upgradeRefusal(request("ccdash_auth=valid"))).toBeNull();
  });

  it("fails closed on a named tunnel without a password", async () => {
    world.tunnel = "named";
    world.auth = false;
    expect(await upgradeRefusal(request())).toBe("503 Service Unavailable");
    expect(await upgradeRefusal(request(undefined, "localhost:3001"))).toBeNull();
  });
});
