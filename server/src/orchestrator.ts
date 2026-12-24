import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import {
  CONDUCTOR_PARENT_PREFIX,
  DEFAULT_ORCHESTRATOR_CONFIG,
  isConductorParentId,
  isValidOrchestrator,
  isValidTag,
  loadState,
} from "./store";
import { isLocalRequest, isLocalRequestHost } from "./requestHost";
import { assertPasteable } from "./tmux";
import type { BranchAction, ConductorToken, CreateInstancePayload, DashboardState, InstanceRecord, InstanceTag, OrchestratorConfig } from "./types";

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

function hashMatches(presented: Buffer, stored: string | undefined): boolean {
  return stored !== undefined && SHA256_HEX.test(stored) && timingSafeEqual(presented, Buffer.from(stored, "hex"));
}

export function findOrchestratorByToken(instances: InstanceRecord[], token: string): InstanceRecord | undefined {
  const presented: Buffer = Buffer.from(hashToken(token), "hex");
  return instances.find((instance) => instance.orchestrator !== undefined && hashMatches(presented, instance.tokenHash));
}

export function findConductorByToken(conductors: ConductorToken[], token: string): ConductorToken | undefined {
  const presented: Buffer = Buffer.from(hashToken(token), "hex");
  return conductors.find((entry) => hashMatches(presented, entry.hash));
}

export function isConductorParent(parent: InstanceRecord): boolean {
  return isConductorParentId(parent.id);
}

// What the child routes read as "the orchestrator" for a conductor with no instance behind it.
// Never saved: its session name is only a lock key, and no pane or file exists for it.
function conductorParent(entry: ConductorToken): InstanceRecord {
  const id: string = `${CONDUCTOR_PARENT_PREFIX}${entry.name}`;
  return {
    id,
    label: entry.name,
    locationPath: "",
    tmuxSession: id,
    provider: "custom",
    command: "",
    model: null,
    effort: null,
    fontSize: 0,
    createdAt: entry.createdAt,
    orchestrator: { config: { ...DEFAULT_ORCHESTRATOR_CONFIG } },
  };
}

// Who the conductor's children belong to. A copied entry acts as its orchestrator while that
// instance lives, so its children stay visible. The creation time too: an id can be reused.
export function actingOrchestrator(state: DashboardState, entry: ConductorToken): InstanceRecord {
  return (
    state.instances.find(
      (instance) => instance.id === entry.instanceId && instance.createdAt === entry.createdAt && instance.orchestrator !== undefined
    ) ?? conductorParent(entry)
  );
}

// The registry's instances plus one stand-in per conductor, for every lookup of a parent by id.
export function withConductorParents(state: DashboardState): InstanceRecord[] {
  return [...state.instances, ...(state.conductors ?? []).map(conductorParent)];
}

// The parent a child's parentId names: a live orchestrator, or a stand-in for a conductor that
// still has its entry. Undefined for anything else, a revoked conductor included.
export function findParent(state: DashboardState, parentId: string | undefined): InstanceRecord | undefined {
  if (parentId === undefined) return undefined;
  return withConductorParents(state).find((candidate) => candidate.id === parentId && candidate.orchestrator !== undefined);
}

// A copy for responses: the hashes stay in the registry but are never served.
export function publicInstance(instance: InstanceRecord): Omit<InstanceRecord, "tokenHash"> {
  const { tokenHash: _tokenHash, ...rest } = instance;
  return rest;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Reads only the known keys, fills the defaults and lets the store's own validator (the MI-14
// bounds) decide; null means the payload is not acceptable.
export function parseOrchestratorConfig(raw: unknown): OrchestratorConfig | null {
  if (!isPlainObject(raw)) return null;
  const rawConfig: unknown = raw.config === undefined ? {} : raw.config;
  if (!isPlainObject(rawConfig)) return null;
  const config: Record<string, unknown> = { ...DEFAULT_ORCHESTRATOR_CONFIG };
  for (const key of ["idleThresholdMinutes", "historyRetentionDays", "maxChildren"]) {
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

function bearerToken(request: Request): string {
  const header: string = request.headers.authorization ?? "";
  return header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
}

function refuseNonLocal(request: Request, response: Response): boolean {
  if (isLocalRequest(request)) return false;
  response.status(403).json({ error: "This action is only available on the local network." });
  return true;
}

// SECURITY: the only routes a conductor token opens. Paths are relative to /api. Anchored and
// case sensitive, so a spelling Express would accept but this list does not is refused.
const CONDUCTOR_ROUTES: ReadonlyArray<{ method?: string; path: RegExp }> = [
  { path: /^\/orchestrator\/children(\/.*)?$/ },
  { method: "POST", path: /^\/orchestrator\/locations\/?$/ },
  { method: "PUT", path: /^\/orchestrator\/report\/?$/ },
  { method: "GET", path: /^\/instances\/agent-states\/?$/ },
  { method: "GET", path: /^\/instances\/[^/]+\/(session-data|terminal-tail|live-status)\/?$/ },
];

// Runs before every other route. A request carrying a conductor token is served as its
// orchestrator on the listed routes and refused everywhere else, password or not; any other
// request passes through untouched. response.locals.orchestrator set here skips the password.
export async function conductorGate(request: Request, response: Response, next: NextFunction): Promise<void> {
  const token: string = bearerToken(request);
  if (token === "") {
    next();
    return;
  }
  try {
    const state: DashboardState = await loadState();
    const entry: ConductorToken | undefined = findConductorByToken(state.conductors ?? [], token);
    if (entry === undefined) {
      next();
      return;
    }
    const orchestrator: InstanceRecord = actingOrchestrator(state, entry);
    if (refuseNonLocal(request, response)) return;
    if (!CONDUCTOR_ROUTES.some((route) => (route.method === undefined || route.method === request.method) && route.path.test(request.path))) {
      response.status(401).json({ error: "The conductor token does not open this route." });
      return;
    }
    response.locals.orchestrator = orchestrator;
    response.locals.conductor = entry;
    next();
  } catch {
    // Not logged, same reason as below.
    console.error("[server] could not read the instance registry to check a conductor token");
    response.status(500).json({ error: "Could not check the token." });
  }
}

// Guards the /orchestrator routes. Sets response.locals.orchestrator, which routes.ts reads to
// skip the password check for exactly these paths; the token authenticates nothing else.
export async function requireOrchestratorToken(request: Request, response: Response, next: NextFunction): Promise<void> {
  // Already authenticated by conductorGate, which checked the route and the origin.
  if (response.locals.orchestrator !== undefined) {
    next();
    return;
  }
  // MI_URL is loopback, so a request that came through the public tunnel is never legitimate.
  if (refuseNonLocal(request, response)) return;
  const token: string = bearerToken(request);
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

// ---- Child creation -------------------------------------------------------------------------

export interface ChildCreateRequest {
  payload: CreateInstancePayload;
  tag?: InstanceTag;
  message?: string;
}

// Why a text cannot be typed into a child's agent, or null. For the first message and every later one.
export function messageTextError(text: unknown): string | null {
  if (typeof text !== "string") return "The message must be text.";
  if (text.trim() === "") return "The message cannot be empty.";
  try {
    assertPasteable(text);
  } catch (error) {
    return (error as Error).message;
  }
  return text.includes("\0") ? "The message cannot contain a NUL character." : null;
}

export const takesMessages = (provider: unknown): boolean => provider === "claude" || provider === "codex" || provider === "gemini";

// Only these keys come from the caller. Identity (parentId, tag owner), shellOnly and
// orchestrator are decided by the server, and a child never resumes an older conversation.
// command is the executable the agent starts with (the orchestrator token holder already runs
// code on this machine, so it adds no new reach).
export function buildChildCreatePayload(body: unknown): ChildCreateRequest | { error: string } {
  if (!isPlainObject(body)) return { error: "Send a JSON object." };
  const payload: Record<string, unknown> = { resumeSession: false };
  for (const key of ["locationPath", "label", "provider", "model", "effort"]) {
    if (body[key] !== undefined) payload[key] = body[key];
  }
  if (body.command !== undefined) {
    if (typeof body.command !== "string" || body.command.trim() === "") return { error: "The command must be text." };
    if (/[\0\r\n]/.test(body.command)) return { error: "The command cannot contain a NUL character or a line break." };
    payload.command = body.command.trim();
  }
  if (body.branchAction !== undefined && body.branchAction !== null) payload.branchAction = body.branchAction as BranchAction;
  const built: ChildCreateRequest = { payload: payload as unknown as CreateInstancePayload };
  if (body.tag !== undefined) {
    if (!isValidTag(body.tag)) return { error: "Provide a valid tag." };
    built.tag = body.tag as InstanceTag;
  }
  if (body.message !== undefined) {
    if (typeof body.message !== "string") return { error: "The message must be text." };
    if (body.message.trim() !== "") {
      // The agents whose idle state MI can tell, which the delivery waits for.
      if (!takesMessages(body.provider ?? "claude")) return { error: "An initial message needs the claude or codex agent." };
      const textError: string | null = messageTextError(body.message);
      if (textError !== null) return { error: textError };
      built.message = body.message;
    }
  }
  return built;
}

// In-flight creations per orchestrator, keyed by the new child's id. The cap check and the
// reservation run in one synchronous step, so parallel creates cannot all see a free slot.
const reservedChildren = new Map<string, Set<string>>();

// Returns a once-only release function, or null when the orchestrator is at maxChildren.
export function reserveChildSlot(parent: InstanceRecord, instances: InstanceRecord[], childId: string): (() => void) | null {
  const persisted: Set<string> = new Set(instances.filter((instance) => instance.parentId === parent.id).map((instance) => instance.id));
  const reserved: Set<string> = reservedChildren.get(parent.id) ?? new Set();
  // An id already persisted counts once: the store can publish it before the reservation is released.
  const inFlight: number = [...reserved].filter((id) => !persisted.has(id)).length;
  const maxChildren: number | undefined = parent.orchestrator?.config.maxChildren;
  if (maxChildren !== undefined && persisted.size + inFlight >= maxChildren) return null;
  reserved.add(childId);
  reservedChildren.set(parent.id, reserved);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    reserved.delete(childId);
    if (reserved.size === 0 && reservedChildren.get(parent.id) === reserved) reservedChildren.delete(parent.id);
  };
}

// ---- Closing --------------------------------------------------------------------------------

export interface CloseResult {
  status: "completed" | "failed" | "cancelled";
  text: string;
  link?: string;
}

const CLOSE_STATUSES: readonly string[] = ["completed", "failed", "cancelled"];
const MAX_RESULT_TEXT = 500;
const MAX_RESULT_LINK = 2048;

// The handoff's result.schema.json: status enum, text 1..500, optional http(s) link <= 2048, no other keys.
export function parseCloseResult(raw: unknown): CloseResult | null {
  if (!isPlainObject(raw) || Object.keys(raw).some((key) => key !== "status" && key !== "text" && key !== "link")) return null;
  const { status, text, link } = raw;
  if (typeof status !== "string" || !CLOSE_STATUSES.includes(status)) return null;
  if (typeof text !== "string" || text.length < 1 || text.length > MAX_RESULT_TEXT) return null;
  if (link === undefined) return { status: status as CloseResult["status"], text };
  if (typeof link !== "string" || link.length > MAX_RESULT_LINK || !/^https?:\/\//.test(link)) return null;
  return { status: status as CloseResult["status"], text, link };
}

export interface CloseAnswer {
  status: number;
  body: unknown;
}

// One close per "<parentId>:<parentCreatedAt>:<childId>": concurrent callers share the first answer,
// later ones get it with alreadyClosed. Successful answers stay for the life of the process (bounded by
// the children ever created); a failed or non 200 flight is forgotten so a retry can run.
const closeAnswers = new Map<string, Promise<CloseAnswer>>();

export function singleFlightClose(key: string, run: () => Promise<CloseAnswer>): Promise<CloseAnswer> {
  const existing: Promise<CloseAnswer> | undefined = closeAnswers.get(key);
  if (existing !== undefined) return existing;
  // Set before anything can await, so two requests never both start a close.
  const flight: Promise<CloseAnswer> = run();
  closeAnswers.set(key, flight);
  const forget = (): void => {
    if (closeAnswers.get(key) === flight) closeAnswers.delete(key);
  };
  flight.then((answer) => {
    if (answer.status !== 200) forget();
    else if (closeAnswers.get(key) === flight) closeAnswers.set(key, Promise.resolve({ status: 200, body: { ...(answer.body as object), alreadyClosed: true } }));
  }, forget);
  return flight;
}

// For tests: the reservations and kept answers live in module state.
export function resetChildTracking(): void {
  reservedChildren.clear();
  closeAnswers.clear();
}

// A fresh child id must not reuse one that is being created or whose close answer is still kept.
export function isChildIdTaken(childId: string): boolean {
  return [...reservedChildren.values()].some((reserved) => reserved.has(childId)) || [...closeAnswers.keys()].some((key) => key.endsWith(`:${childId}`));
}
