import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { DEFAULT_ORCHESTRATOR_CONFIG, isValidOrchestrator, loadState } from "./store";
import { isLocalRequest, isLocalRequestHost } from "./requestHost";
import type { InstanceRecord, OrchestratorConfig } from "./types";

const TOKEN_BYTES = 32;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const DEFAULT_PORT = 3001;

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

// Only the hash is ever stored; the token itself goes to the orchestrator's session and nowhere else.
export function createOrchestratorToken(): { token: string; tokenHash: string } {
  const token: string = randomBytes(TOKEN_BYTES).toString("hex");
  return { token, tokenHash: hashToken(token) };
}

export function findOrchestratorByToken(instances: InstanceRecord[], token: string): InstanceRecord | undefined {
  const presented: Buffer = Buffer.from(hashToken(token), "hex");
  return instances.find((instance) => {
    if (instance.orchestrator === undefined || instance.tokenHash === undefined || !SHA256_HEX.test(instance.tokenHash)) {
      return false;
    }
    return timingSafeEqual(presented, Buffer.from(instance.tokenHash, "hex"));
  });
}

// A copy for responses: the hash stays in the registry but is never served.
export function publicInstance(instance: InstanceRecord): Omit<InstanceRecord, "tokenHash"> {
  const { tokenHash: _tokenHash, ...rest } = instance;
  return rest;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Reads only the known keys, fills the defaults and lets the store's own validator (the MI-14
// bounds) decide; null means the payload is not acceptable.
export function parseOrchestratorConfig(raw: unknown): OrchestratorConfig | null {
  if (!isPlainObject(raw)) return null;
  const rawConfig: unknown = raw.config === undefined ? {} : raw.config;
  if (!isPlainObject(rawConfig)) return null;
  const config: Record<string, unknown> = { ...DEFAULT_ORCHESTRATOR_CONFIG };
  for (const key of ["idleThresholdMinutes", "historyRetentionDays", "maxChildren", "jiraProjects"]) {
    if (rawConfig[key] !== undefined) config[key] = rawConfig[key];
  }
  return isValidOrchestrator({ config }) ? (config as unknown as OrchestratorConfig) : null;
}

// Where the orchestrator's agent reaches MI. Null when MI listens on an address the token
// routes would refuse (they only answer local requests), so the orchestrator would get a URL
// that cannot work.
export function orchestratorBaseUrl(): string | null {
  const host: string = process.env.HOST ?? "";
  const port: number = Number(process.env.PORT ?? DEFAULT_PORT);
  if (host === "" || host === "0.0.0.0" || host === "::") return `http://127.0.0.1:${port}/api`;
  if (!isLocalRequestHost(host)) return null;
  return `http://${host.includes(":") ? `[${host}]` : host}:${port}/api`;
}

// Guards the child routes. Sets response.locals.orchestrator, which routes.ts reads to skip the
// password check for exactly these paths; the token authenticates nothing else.
export async function requireOrchestratorToken(request: Request, response: Response, next: NextFunction): Promise<void> {
  // MI_URL is loopback, so a request that came through the public tunnel is never legitimate.
  if (!isLocalRequest(request)) {
    response.status(403).json({ error: "This action is only available on the local network." });
    return;
  }
  const header: string = request.headers.authorization ?? "";
  const token: string = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  if (token === "") {
    response.status(401).json({ error: "Missing orchestrator token." });
    return;
  }
  try {
    const orchestrator: InstanceRecord | undefined = findOrchestratorByToken((await loadState()).instances, token);
    if (orchestrator === undefined) {
      response.status(401).json({ error: "Invalid orchestrator token." });
      return;
    }
    response.locals.orchestrator = orchestrator;
    next();
  } catch {
    // Express 4 turns a rejection here into an unhandled one, which exits the server. The cause
    // is not logged: it can echo the request.
    console.error("[server] could not read the instance registry to check an orchestrator token");
    response.status(500).json({ error: "Could not check the orchestrator token." });
  }
}
