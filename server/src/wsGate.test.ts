import type { IncomingMessage } from "node:http";
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ tunnel: "quick", auth: true, rotated: undefined as (() => void) | undefined }));

vi.mock("./namedTunnel", () => ({ getTunnelMode: () => world.tunnel }));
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
