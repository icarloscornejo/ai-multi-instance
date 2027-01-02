// Who may open a websocket. Both the terminal and the conversation socket pass through here.
import type { IncomingMessage } from "node:http";
import { AUTH_COOKIE_NAME, isAuthEnabled, readCookie, revokeLiveSockets, setSecretRotatedListener, verifyToken } from "./auth";
import { getTunnelMode } from "./namedTunnel";
import { isLocalRequestHost } from "./requestHost";
import { getTunnelStatus } from "./tunnel";

// A cookie does not tell ports apart, so a page on another port could use an open session. Browsers
// always send Origin on a websocket and a page cannot change it; a program sends none and still
// needs the session.
function isOtherPage(request: IncomingMessage, origin: string): boolean {
  // The quick tunnel's public name reaches us in no header: cloudflared and Caddy both replace it.
  if (origin === getTunnelStatus().url) return false;
  // Caddy rewrites Host for a LAN address and keeps the one the browser used here, overwriting any sent.
  const servedHost: string = String(request.headers["x-forwarded-host"] ?? request.headers.host);
  if (origin === `http://${servedHost}`) return false;
  // MI is plain HTTP on every local path, so https on a local host is another port (443).
  return isLocalRequestHost(servedHost) || origin !== `https://${servedHost}`;
}

// Signing out (revoke-all, a password change) rotates the secret; sockets opened before it are cut.
// One listener is held, so every server goes in one call.
export function revokeOnSecretRotation(...servers: { clients: Iterable<{ terminate(): void }> }[]): void {
  setSecretRotatedListener(() => {
    for (const server of servers) revokeLiveSockets(server.clients);
  });
}

// The status line to refuse the upgrade with, or null to let it through.
export async function upgradeRefusal(request: IncomingMessage): Promise<string | null> {
  // Same fail-closed rule as the REST API (see routes.ts): in named-tunnel mode the connector
  // outlives this process, so a passwordless state must never be reachable through the public
  // URL. The terminal WebSocket is the most sensitive thing here, so this check comes first.
  if (getTunnelMode() === "named" && !isAuthEnabled() && !isLocalRequestHost(request.headers.host)) {
    return "503 Service Unavailable";
  }
  // Before the cookie check, so every refused page leaves its line.
  const { origin } = request.headers;
  if (origin !== undefined && isOtherPage(request, origin)) {
    // JSON and a cap: the header is whatever the caller sent.
    console.warn(`[server] refused a websocket from another page, origin ${JSON.stringify(origin.slice(0, 200))}`);
    return "403 Forbidden";
  }
  // The WS upgrade is the real attack surface (it reads/writes the terminal
  // directly), so it needs the same cookie check as the REST API even though
  // the static HTML/assets stay open.
  if (isAuthEnabled() && !(await verifyToken(readCookie(request.headers.cookie, AUTH_COOKIE_NAME)))) {
    return "401 Unauthorized";
  }
  return null;
}
