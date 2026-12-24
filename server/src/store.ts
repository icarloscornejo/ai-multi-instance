import { promises as fs } from "node:fs";
import path from "node:path";
import { isAgentProvider } from "./providers";
import { conversationFlags } from "./conversationFlags";
import { isValidTokenEnvName, normalizeGitlabHostKey } from "./prEventsGitlab";
import type { AgentProvider, ConductorToken, DashboardState, InstanceRecord, OrchestratorConfig } from "./types";

const dataDirectory: string = path.resolve(import.meta.dirname, "../../data");
// Exported for tests only, so store.test.ts can seed/inspect the exact paths this module
// reads and writes without duplicating the path.resolve logic above (which would silently
// drift out of sync with it) or - far worse - risking a test touching the real
// server/data/instances.json this process itself would use outside tests. Tests must mock
// "node:fs" entirely rather than pointing these at a scratch directory.
export const stateFilePath: string = path.join(dataDirectory, "instances.json");
// Kept in sync with stateFilePath on every successful, VALIDATED save (see saveState) - never
// written from anything that hasn't already passed isValidDashboardState. This is what makes
// it trustworthy as a restore source when the primary file itself turns out to be corrupt:
// bit rot, a truncated write from outside this process, a manual edit gone wrong.
export const backupFilePath: string = `${stateFilePath}.backup`;
export const quarantineDirectory: string = path.join(dataDirectory, "quarantine");
// What TMUX_TMPDIR (see scripts/with-writable-tmpdir.mjs's resolveTmuxTmpdir) the previous
// server start used, so reconcileLegacyTmuxSockets (tmux.ts) can sweep it even if it isn't one
// of the hardcoded historical paths - e.g. an explicit TMUX_TMPDIR the user changed by hand.
export const tmuxTmpdirRecordPath: string = path.join(dataDirectory, "tmux-tmpdir.txt");
// Bounds how much of the user's registry history (custom commands, locations, provider
// session ids - see InstanceRecord) accumulates on disk across repeated corruption events.
// Rotation only ever deletes the OLDEST quarantined file once this cap is exceeded, never the
// most recent one or the one about to be written.
const MAX_QUARANTINED_FILES = 5;

const ALL_PROVIDERS: AgentProvider[] = ["claude", "codex", "cursor", "gemini", "custom"];
// What a file written before the list existed already knew about.
const FIRST_PROVIDERS: string[] = ["claude", "codex", "cursor", "custom"];

// An agent MI did not have when the file was written starts turned on, once.
function withNewProviders(enabled: AgentProvider[], known: unknown): AgentProvider[] {
  const seen: unknown[] = Array.isArray(known) ? known : FIRST_PROVIDERS;
  return [...new Set([...enabled, ...ALL_PROVIDERS.filter((provider) => !seen.includes(provider))])];
}

export const DEFAULT_ORCHESTRATOR_CONFIG: OrchestratorConfig = { idleThresholdMinutes: 10, historyRetentionDays: 30 };
// Bounds a stored config must respect (inclusive). Decided with the MI 2.0 epic.
const MAX_CHILDREN_RANGE = { min: 1, max: 100 };
const IDLE_THRESHOLD_MINUTES_RANGE = { min: 1, max: 1440 };
const HISTORY_RETENTION_DAYS_RANGE = { min: 1, max: 365 };
const MAX_TAG_LABEL_LENGTH = 200;
// Fields that only exist from schema v3 on; a pre-v3 file cannot legitimately carry them.
const ORCHESTRATION_KEYS = ["orchestrator", "tokenHash", "parentId", "tag"] as const;

function normalizeEnabledProviders(value: unknown): AgentProvider[] {
  if (!Array.isArray(value)) {
    return ALL_PROVIDERS;
  }
  const validProviders: AgentProvider[] = value.filter(isAgentProvider);
  return validProviders.length > 0 ? validProviders : ALL_PROVIDERS;
}

// Drops bad entries one by one: an invalid map must never get the whole registry quarantined.
function sanitizeGitlabTokenEnv(value: unknown): Record<string, string> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const validEntries: Array<[string, string]> = [];
  for (const [rawHost, envName] of Object.entries(value)) {
    const host: string | null = normalizeGitlabHostKey(rawHost);
    if (host !== null && typeof envName === "string" && isValidTokenEnvName(envName)) validEntries.push([host, envName]);
  }
  return Object.fromEntries(validEntries);
}

export const CONDUCTOR_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
// A conductor's children carry parentId "conductor:<name>"; no instance has that id.
export const CONDUCTOR_PARENT_PREFIX = "conductor:";

export function isConductorParentId(id: string): boolean {
  return id.startsWith(CONDUCTOR_PARENT_PREFIX) && CONDUCTOR_NAME_PATTERN.test(id.slice(CONDUCTOR_PARENT_PREFIX.length));
}

let cachedState: DashboardState | null = null;
let saveQueue: Promise<void> = Promise.resolve();

function emptyState(): DashboardState {
  return { schemaVersion: 3, config: { locations: [], enabledProviders: ALL_PROVIDERS, knownProviders: ALL_PROVIDERS }, instances: [], conductors: [], sessionsByKey: {} };
}

// The upgrade copy: every hash an instance holds becomes a conductor entry with the same hash, so
// the tokens already handed out keep working with no change on the holder's side. Names are made
// from the instance label and kept unique.
function conductorsFromInstances(instances: InstanceRecord[]): ConductorToken[] {
  const entries: ConductorToken[] = [];
  const uniqueName = (label: string): string => {
    const base: string = label.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 30) || "orchestrator";
    const taken = (name: string): boolean => entries.some((entry) => entry.name === name);
    if (!taken(base)) return base;
    for (let attempt = 1; ; attempt += 1) {
      const candidate: string = attempt === 1 ? `${base}-token` : `${base}-token-${attempt}`;
      if (!taken(candidate)) return candidate;
    }
  };
  for (const instance of instances) {
    if (instance.orchestrator === undefined) continue;
    const hash: string | undefined = instance.tokenHash;
    if (hash === undefined || hash === "" || entries.some((entry) => entry.hash === hash)) continue;
    entries.push({ name: uniqueName(instance.label), hash, createdAt: instance.createdAt, instanceId: instance.id });
  }
  return entries;
}

// Previous formats: worktrees per branch -> fixed slots -> plain folder locations
interface LegacyDashboardState {
  schemaVersion?: number;
  config: {
    repoPath?: string | null;
    worktreesDir?: string | null;
    slots?: string[];
    locations?: string[];
    enabledProviders?: string[];
    knownProviders?: unknown;
    gitlabTokenEnv?: unknown;
    scriptApi?: { enabled?: unknown };
    conversation?: unknown;
  };
  instances: Array<
    Record<string, unknown> & {
      worktreePath?: string;
      slotPath?: string;
      locationPath?: string;
      branch?: string;
      command?: string;
      conductorTokenHash?: string;
    }
  >;
  sessionsByKey?: Record<string, string>;
  conductors?: unknown;
}

// The old state referenced worktrees per branch, then fixed git slots; locations are
// plain folders so there is no way to migrate the config automatically.
// Only the instance list is preserved (renaming/dropping fields) to avoid losing live tmux sessions.
export function migrateLegacyState(rawState: LegacyDashboardState): DashboardState {
  const migratedLocations: string[] = Array.isArray(rawState.config.locations)
    ? rawState.config.locations
    : Array.isArray(rawState.config.slots)
      ? rawState.config.slots
      : [];
  const gitlabTokenEnv: Record<string, string> | undefined = sanitizeGitlabTokenEnv(rawState.config.gitlabTokenEnv);
  const rawVersion: unknown = rawState.schemaVersion;
  const isKnownVersion: boolean = rawVersion === undefined || rawVersion === 1 || rawVersion === 2 || rawVersion === 3;
  const instances = rawState.instances.map((instance) => {
    // conductorTokenHash is gone: responses no longer strip it, so it must not survive a load.
    const { worktreePath, slotPath, branch, command, conductorTokenHash, ...rest } = instance;
    // Every pre-v3 instance is a normal one, even if a rolled-back server re-stamped a v3
    // file as v2 and kept its orchestration fields.
    if (rawVersion !== 3) {
      for (const key of ORCHESTRATION_KEYS) delete rest[key];
    }
    return {
      ...rest,
      locationPath: instance.locationPath ?? slotPath ?? worktreePath ?? "",
      provider: instance.provider ?? "claude",
      command: command ?? "claude",
    } as unknown as DashboardState["instances"][number];
  });
  return {
    // Any other version (a newer server's file, a garbled value) is left as is so validation
    // rejects it and recovery kicks in, instead of silently rewriting it as v3.
    schemaVersion: (isKnownVersion ? 3 : rawVersion) as 3,
    config: {
      locations: migratedLocations,
      enabledProviders: withNewProviders(normalizeEnabledProviders(rawState.config.enabledProviders), rawState.config.knownProviders),
      knownProviders: ALL_PROVIDERS,
      ...(gitlabTokenEnv !== undefined ? { gitlabTokenEnv } : {}),
      ...(rawState.config.conversation !== undefined ? { conversation: conversationFlags(rawState.config.conversation) } : {}),
      ...(rawState.config.scriptApi?.enabled === false ? { scriptApi: { enabled: false } } : {}),
    },
    instances,
    // Present (even empty) means the copy already ran: a revoked entry must not come back.
    conductors: (rawState.conductors ?? conductorsFromInstances(instances)) as ConductorToken[],
    sessionsByKey: Object.fromEntries(
      Object.entries(rawState.sessionsByKey ?? {}).map(([key, value]) => [
        key.startsWith("claude::") || key.startsWith("codex::") || key.startsWith("cursor::") || key.startsWith("gemini::") || key.startsWith("custom::")
          ? key
          : `claude::${key}`,
        value,
      ])
    ),
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIntegerInRange(value: unknown, range: { min: number; max: number }): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= range.min && value <= range.max;
}

function isNonEmptyString(value: unknown): boolean {
  return typeof value === "string" && value !== "";
}

export function isValidOrchestrator(value: unknown): boolean {
  if (!isPlainObject(value) || !isPlainObject(value.config)) return false;
  const config: Record<string, unknown> = value.config;
  return (
    isIntegerInRange(config.idleThresholdMinutes, IDLE_THRESHOLD_MINUTES_RANGE) &&
    isIntegerInRange(config.historyRetentionDays, HISTORY_RETENTION_DAYS_RANGE) &&
    (config.maxChildren === undefined || isIntegerInRange(config.maxChildren, MAX_CHILDREN_RANGE))
  );
}

export function isValidTag(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  if (!isNonEmptyString(value.label) || (value.label as string).length > MAX_TAG_LABEL_LENGTH) return false;
  if (value.link === undefined) return true;
  if (typeof value.link !== "string") return false;
  try {
    const { protocol } = new URL(value.link);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

// Only an orchestrator can be a parent, and an orchestrator is never a child, which also rules
// out nesting. A parent missing from the list counts as not an orchestrator.
function hasValidParentLinks(instances: InstanceRecord[]): boolean {
  const orchestratorIds = new Set(instances.filter((instance) => instance.orchestrator !== undefined).map((instance) => instance.id));
  // A conductor's children stay valid after its token is revoked: the id names no instance.
  return instances.every(
    (instance) =>
      instance.parentId === undefined ||
      (instance.orchestrator === undefined && (orchestratorIds.has(instance.parentId) || isConductorParentId(instance.parentId)))
  );
}

function hasValidConductors(value: unknown): boolean {
  if (value === undefined) return true;
  if (!Array.isArray(value)) return false;
  const names = new Set<string>();
  const hashes = new Set<string>();
  for (const entry of value) {
    if (!isPlainObject(entry)) return false;
    if (typeof entry.name !== "string" || !CONDUCTOR_NAME_PATTERN.test(entry.name) || names.has(entry.name)) return false;
    if (!isNonEmptyString(entry.hash) || hashes.has(entry.hash as string) || typeof entry.createdAt !== "string") return false;
    if (entry.instanceId !== undefined && !isNonEmptyString(entry.instanceId)) return false;
    names.add(entry.name);
    hashes.add(entry.hash as string);
  }
  return true;
}

function isValidInstanceRecord(value: unknown): value is InstanceRecord {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === "string" &&
    record.id !== "" &&
    typeof record.label === "string" &&
    typeof record.locationPath === "string" &&
    typeof record.tmuxSession === "string" &&
    isAgentProvider(record.provider) &&
    typeof record.command === "string" &&
    (record.model === null || typeof record.model === "string") &&
    (record.effort === null || typeof record.effort === "string") &&
    typeof record.fontSize === "number" &&
    typeof record.createdAt === "string" &&
    (record.orchestrator === undefined || isValidOrchestrator(record.orchestrator)) &&
    (record.tokenHash === undefined || isNonEmptyString(record.tokenHash)) &&
    (record.parentId === undefined || isNonEmptyString(record.parentId)) &&
    (record.tag === undefined || isValidTag(record.tag))
  );
}

// A successful JSON.parse only proves the bytes were valid JSON, not that they describe a
// usable registry - a truncated write, a hand-edited file, or bytes from some other schema
// entirely can all parse cleanly while being structurally wrong. This is what stands between
// "parsed OK" and "safe to cache, back up, or restore from": nothing downstream (loadState,
// saveState's backup write) is allowed to trust a DashboardState that hasn't passed this,
// which is exactly the gap that used to let a well-formed-but-wrong JSON blob get blessed as
// the last-known-good backup.
export function isValidDashboardState(value: unknown): value is DashboardState {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const state = value as Record<string, unknown>;
  if (state.schemaVersion !== 3) {
    return false;
  }
  const config = state.config as Record<string, unknown> | undefined;
  if (
    typeof config !== "object" ||
    config === null ||
    !Array.isArray(config.locations) ||
    !config.locations.every((entry) => typeof entry === "string") ||
    !Array.isArray(config.enabledProviders) ||
    !config.enabledProviders.every(isAgentProvider)
  ) {
    return false;
  }
  if (!Array.isArray(state.instances) || !state.instances.every(isValidInstanceRecord) || !hasValidParentLinks(state.instances)) {
    return false;
  }
  if (!hasValidConductors(state.conductors)) return false;
  if (
    typeof state.sessionsByKey !== "object" ||
    state.sessionsByKey === null ||
    !Object.values(state.sessionsByKey).every((entry) => typeof entry === "string")
  ) {
    return false;
  }
  return true;
}

// Atomic tmp+rename, shared by every writer of either the primary file or the backup: a
// process dying mid-write must never leave a half-written file where a reader (or a future
// recovery attempt reading the backup itself) could see a truncated, unparseable result.
export async function writeStateFileAtomic(filePath: string, serializedState: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporaryFilePath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temporaryFilePath, serializedState, "utf8");
  await fs.rename(temporaryFilePath, filePath);
}

// Best-effort: a backup that fails to update must never fail the save operation the user is
// actually waiting on (the primary write already succeeded, which is saveState's real
// contract), but it also must not fail SILENTLY - the whole point of the backup is to be
// trustworthy later, and a backup quietly falling behind primary without anyone knowing would
// defeat that the moment it's actually needed.
async function updateBackup(state: DashboardState): Promise<void> {
  try {
    await writeStateFileAtomic(backupFilePath, JSON.stringify(state, null, 2));
  } catch (error) {
    console.error(`[server] failed to update the instance registry backup at ${backupFilePath}:`, (error as Error).message);
  }
}

// Renamed, never deleted: the corrupt bytes are the only evidence of what went wrong, and
// deleting them on the way to recovering would throw away exactly what a human would need to
// diagnose the corruption's cause later.
async function quarantineCorruptPrimary(rawContent: string): Promise<void> {
  await fs.mkdir(quarantineDirectory, { recursive: true });
  const quarantinePath = path.join(quarantineDirectory, `instances.${Date.now()}.${process.pid}.json`);
  await fs.writeFile(quarantinePath, rawContent, "utf8");
  console.error(`[server] instance registry was corrupt; quarantined the original at ${quarantinePath}`);
  await rotateQuarantine();
}

async function rotateQuarantine(): Promise<void> {
  try {
    const entries = await fs.readdir(quarantineDirectory);
    if (entries.length <= MAX_QUARANTINED_FILES) {
      return;
    }
    // Filenames embed Date.now() first, so a plain lexicographic sort is already
    // chronological; no need to stat every file just to find the oldest ones.
    const sortedOldestFirst = entries.sort();
    const staleEntries = sortedOldestFirst.slice(0, sortedOldestFirst.length - MAX_QUARANTINED_FILES);
    await Promise.all(staleEntries.map((entry) => fs.rm(path.join(quarantineDirectory, entry)).catch(() => undefined)));
  } catch {
    // Rotation is pure housekeeping; a failure here must never block or mask the recovery
    // this function is called from.
  }
}

async function readAndValidate(filePath: string): Promise<DashboardState | null> {
  const rawContent = await fs.readFile(filePath, "utf8");
  const parsed: unknown = migrateLegacyState(JSON.parse(rawContent) as LegacyDashboardState);
  return isValidDashboardState(parsed) ? parsed : null;
}

// The recovery sequence, run under loadState's single-flight guard (see below) so it can
// never itself be entered concurrently - closing the exact race the audit flagged: two
// callers both observing corruption, one quarantining the file while the other reads the
// resulting ENOENT and falls through to a fresh-install empty state, silently discarding
// every instance the user had. With this serialized, only one caller ever performs recovery;
// every other caller is just awaiting the same in-flight promise.
async function performLoad(): Promise<DashboardState> {
  let primaryRawContent: string | null = null;
  try {
    primaryRawContent = await fs.readFile(stateFilePath, "utf8");
    const parsed: unknown = migrateLegacyState(JSON.parse(primaryRawContent) as LegacyDashboardState);
    if (isValidDashboardState(parsed)) {
      // Opportunistic sync: covers both a backup that predates this feature and one that
      // fell behind after a failed updateBackup call elsewhere - either way, a successful
      // read of a valid primary is itself proof this snapshot is worth having as a backup.
      await updateBackup(parsed);
      return parsed;
    }
    // Parsed as JSON, migrated cleanly, but failed schema validation: treated identically to
    // a parse failure below - it is not safe to trust, back up, or serve.
    throw new Error("Instance registry failed schema validation");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      // No primary file at all. Distinguish a genuine fresh install (no backup either) from
      // one where the primary vanished but a validated backup still exists - restoring from
      // backup there is strictly better than pretending this is a fresh install and handing
      // back an empty registry.
      const backupState = await readAndValidate(backupFilePath).catch(() => null);
      if (backupState !== null) {
        console.error(`[server] instance registry missing at ${stateFilePath}; restored from backup`);
        await writeStateFileAtomic(stateFilePath, JSON.stringify(backupState, null, 2)).catch(() => undefined);
        return backupState;
      }
      return emptyState();
    }

    // Anything else - a JSON parse failure, a failed schema validation, a permission error -
    // is genuine corruption or an unreadable primary. Quarantine what's there (if we managed
    // to read it before failing) and fall back to the backup.
    if (primaryRawContent !== null) {
      await quarantineCorruptPrimary(primaryRawContent).catch((quarantineError: Error) => {
        console.error("[server] failed to quarantine the corrupt instance registry:", quarantineError.message);
      });
    }

    const backupState = await readAndValidate(backupFilePath).catch(() => null);
    if (backupState !== null) {
      console.error(`[server] instance registry at ${stateFilePath} was corrupt; restored from backup`);
      await writeStateFileAtomic(stateFilePath, JSON.stringify(backupState, null, 2)).catch(() => undefined);
      return backupState;
    }

    // Both copies are unusable. Never silently degrade to an empty registry here - that
    // would turn every real instance's uuid into a permanent 4004 for its own terminal (see
    // attachErrors.ts) while looking, to the user, like a clean fresh install. Throwing keeps
    // the server alive (callers - the WS attach path, REST routes - already treat a loadState
    // failure as a recoverable, retryable error, see closeCodeForAttachError) and the failure
    // visible, rather than pretending nothing is wrong.
    throw new Error(
      `Instance registry at ${stateFilePath} is corrupt and no valid backup was found at ${backupFilePath}: ${(error as Error).message}`
    );
  }
}

let loadPromise: Promise<DashboardState> | null = null;

export async function loadState(): Promise<DashboardState> {
  if (cachedState !== null) {
    return cachedState;
  }
  // Single-flight: every concurrent caller (WebSocket attaches, REST routes - see index.ts
  // and routes.ts) before the cache is warm joins the SAME in-flight recovery attempt instead
  // of each independently racing performLoad. Set synchronously, no `await` between the
  // cachedState check above and this assignment, so two calls arriving back-to-back can never
  // both start their own performLoad (same pattern as sessionInitInFlight in terminal.ts).
  if (loadPromise !== null) {
    return loadPromise;
  }
  loadPromise = performLoad()
    .then((state) => {
      cachedState = state;
      return state;
    })
    .finally(() => {
      loadPromise = null;
    });
  return loadPromise;
}

// Run inside the save queue so it compares against the latest committed state. Skipped
// comparison when nothing is cached: every production writer loads the state first (updateState).
function assertSavable(state: DashboardState): void {
  if (!isValidDashboardState(state)) {
    // Writing it would put the same unreadable registry in the primary AND the backup.
    throw new Error("Refusing to save an invalid instance registry");
  }
  if (cachedState === null) return;
  const wasOrchestrator: Map<string, boolean> = new Map(cachedState.instances.map((instance) => [instance.id, instance.orchestrator !== undefined]));
  for (const instance of state.instances) {
    if (wasOrchestrator.has(instance.id) && wasOrchestrator.get(instance.id) !== (instance.orchestrator !== undefined)) {
      throw new Error(`orchestrator cannot be added to or removed from an existing instance: ${instance.id}`);
    }
  }
}

export async function saveState(state: DashboardState): Promise<void> {
  // One private copy is validated, written and cached, so a caller that keeps editing the object
  // it passed cannot change what was committed. loadState still hands out the cache by reference:
  // callers must treat that as read-only for the mark check above to hold.
  const snapshot: DashboardState = structuredClone(state);
  const serializedState: string = JSON.stringify(snapshot, null, 2);
  saveQueue = saveQueue.catch(() => undefined).then(async () => {
    assertSavable(snapshot);
    // cachedState is published ONLY after the durable write succeeds - a failed save must
    // never leave memory claiming a state is committed when it exists in neither the primary
    // file nor the backup. The previous cachedState (and the previous on-disk primary/backup)
    // are left completely untouched if anything below throws.
    await writeStateFileAtomic(stateFilePath, serializedState);
    cachedState = snapshot;
    // Backup update happens after, and is best-effort (see updateBackup) - it must not
    // retroactively fail a save that already committed to the primary file.
    await updateBackup(snapshot);
  });
  await saveQueue;
}

// What a mutator passed to updateState returns: `nextState` present means "commit this",
// `nextState` absent (e.g. DELETE deciding an unconfirmed kill must not touch the registry)
// means "nothing to save, but here is what to tell the caller anyway" - `result` still carries
// that (a 409 payload, a rejection outcome), it just never reaches saveState. A mutator that
// mutates `draft` in place but returns no `nextState` is safe: `draft` is a structuredClone,
// thrown away by runOneUpdate below the moment the mutator returns, so an in-place edit with
// no `nextState` still commits nothing.
export interface UpdateOutcome<T> {
  result: T;
  nextState?: DashboardState;
}

// Serializes the whole "read latest committed state, decide a change, save it" sequence for
// every caller that mutates `instances` (creation, PATCH, reorder, DELETE - see routes.ts).
// Without this, `loadState()` handing back the SAME cached object (see loadState above) means
// two concurrent read-modify-save callers can each clone a stale snapshot and the second
// `saveState` silently overwrites the first caller's committed change - a lost update, not a
// crash, so nothing would ever surface it short of a very unlucky manual test.
//
// `updateState`'s own queue (separate from saveState's saveQueue) is what closes that: every
// call's mutator only starts once the previous call's mutator AND its save have both finished,
// so each one always sees the true latest state, never a stale snapshot another caller is
// about to overwrite. The mutator receives a structuredClone of the current state - never the
// cached object itself - so it is free to mutate its argument directly; nothing it does can
// leak into `cachedState` except through the `saveState` call this function makes on its
// behalf.
//
// Deliberately NOT reentrant: a mutator that itself calls updateState (directly or via
// something it awaits) would deadlock on its own queue tail - same rule as
// sessionLock.ts's withSessionLock, and for the same reason.
let updateQueueTail: Promise<unknown> = Promise.resolve();

export async function updateState<T>(mutator: (draft: DashboardState) => Promise<UpdateOutcome<T>>): Promise<T> {
  const myTurn: Promise<T> = updateQueueTail.then(
    () => runOneUpdate(mutator),
    () => runOneUpdate(mutator)
  );
  updateQueueTail = myTurn.then(
    () => undefined,
    () => undefined
  );
  return myTurn;
}

async function runOneUpdate<T>(mutator: (draft: DashboardState) => Promise<UpdateOutcome<T>>): Promise<T> {
  const currentState: DashboardState = await loadState();
  const draft: DashboardState = structuredClone(currentState);
  const outcome: UpdateOutcome<T> = await mutator(draft);
  if (outcome.nextState !== undefined) {
    await saveState(outcome.nextState);
  }
  return outcome.result;
}

// Test-only escape hatch: cachedState/loadPromise/saveQueue are process-lifetime module
// state, so a test suite that wants a clean slate between cases (a fresh "first load ever"
// each time) needs an explicit reset rather than re-importing the module. Mirrors
// attachErrors.ts's _resetAttachLogStateForTests.
export function _resetStoreStateForTests(): void {
  cachedState = null;
  loadPromise = null;
  saveQueue = Promise.resolve();
  updateQueueTail = Promise.resolve();
}
