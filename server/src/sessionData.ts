// External session data (docs/mi-2.0/contracts): a producer writes one JSON file per session, MI
// validates it and keeps the last valid one. The file belongs to a session only by its path.
// Payload content is never logged.
import { randomUUID } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { snapshotDirectory } from "./liveStatus";

export const MAX_SESSION_DATA_BYTES = 256 * 1024;
// MI's stored copy is the producer's text plus a small envelope.
const MAX_STORED_BYTES = MAX_SESSION_DATA_BYTES + 200;

export interface SessionData {
  snapshot: Record<string, unknown> | null;
  stale: boolean;
  updatedAt: string | null;
}

const producerFolder = (): string => path.join(snapshotDirectory(), "session-data");
const storedFolder = (): string => path.join(snapshotDirectory(), "session-data-last");

function fileIn(folder: string, instanceId: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(instanceId)) throw new Error("Invalid instance id");
  return path.join(folder, `${instanceId}.json`);
}

export const sessionDataPath = (instanceId: string): string => fileIn(producerFolder(), instanceId);

export async function ensureSessionDataFolders(): Promise<void> {
  for (const folder of [producerFolder(), storedFolder()]) await fs.mkdir(folder, { recursive: true, mode: 0o700 });
}

// ---- Validation, by hand from workflow.schema.json plus the semantic rules of the contract ----

type Check = (value: unknown) => boolean;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

// Closed object: the required keys are present and every key present has a check that passes.
function shape(required: Record<string, Check>, optional: Record<string, Check> = {}): Check {
  const checks = new Map<string, Check>(Object.entries({ ...required, ...optional }));
  return (value) =>
    isRecord(value) &&
    Object.keys(required).every((key) => Object.hasOwn(value, key)) &&
    Object.entries(value).every(([key, entry]) => checks.get(key)?.(entry) === true);
}

const text =
  (max: number, min = 1): Check =>
  (value) => {
    if (typeof value !== "string") return false;
    const length: number = [...value].length;
    return length >= min && length <= max;
  };
const list =
  (item: Check, max: number, min = 0): Check =>
  (value) =>
    Array.isArray(value) && value.length >= min && value.length <= max && value.every(item);
const amount: Check = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;
const oneOf =
  (...allowed: unknown[]): Check =>
  (value) =>
    allowed.includes(value);
const primitive: Check = (value) =>
  value === null || typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value));

const link: Check = (value) => {
  if (!text(2048)(value) || !/^https?:\/\//.test(value as string)) return false;
  try {
    return ["http:", "https:"].includes(new URL(value as string).protocol);
  } catch {
    return false;
  }
};

const stageShape: Check = shape({
  names: (value) => list(text(80), 30, 1)(value) && new Set(value as string[]).size === (value as string[]).length,
  current: (value) => Number.isInteger(value) && (value as number) >= 0,
});
const stages: Check = (value) => {
  if (!stageShape(value)) return false;
  const { names, current } = value as { names: string[]; current: number };
  return current < names.length;
};

const question: Check = shape({ text: text(4096) }, { options: list(shape({ label: text(80), text: text(4096) }), 12) });

const event: Check = shape(
  { time: (value) => Number.isInteger(value) && (value as number) >= 0, text: text(4096) },
  { severity: oneOf("neutral", "success", "warning", "error"), link }
);

const tableShape: Check = shape({
  name: text(80),
  type: oneOf("table"),
  columns: list(text(80), 20, 1),
  rows: list(list(primitive, 20), 200),
});
const TAB_TYPES: Record<string, Check> = {
  markdown: shape({ name: text(80), type: oneOf("markdown"), content: text(65536) }),
  table: (value) => {
    if (!tableShape(value)) return false;
    const { columns, rows } = value as { columns: unknown[]; rows: unknown[][] };
    return rows.every((row) => row.length === columns.length);
  },
  "key-value": shape({
    name: text(80),
    type: oneOf("key-value"),
    values: (value) => isRecord(value) && Object.keys(value).length <= 100 && Object.values(value).every(primitive),
  }),
};
const tab: Check = (value) =>
  isRecord(value) && typeof value.type === "string" && Object.hasOwn(TAB_TYPES, value.type) && TAB_TYPES[value.type](value);

// Names are unique and never collide with the built-in tabs.
const tabs: Check = (value) => {
  if (!list(tab, 12)(value)) return false;
  const names: string[] = (value as { name: string }[]).map((entry) => entry.name.trim().toLowerCase());
  return new Set([...names, "terminal", "details"]).size === names.length + 2;
};

const isSnapshot: Check = shape(
  {},
  { version: oneOf(1), stages, question, cost: amount, budget: amount, events: list(event, 100), tabs }
);

// ---- Safe reading ----

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? "unknown";

// The text and time of a regular file directly inside a real folder, or null. Never follows a
// symlink, never blocks on a pipe and never reads more than the cap.
async function readBounded(filePath: string, instanceId: string, cap: number): Promise<{ raw: string; mtime: Date } | null> {
  try {
    if (!(await fs.lstat(path.dirname(filePath))).isDirectory()) return null;
    const handle = await fs.open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stats = await handle.stat();
      if (!stats.isFile() || stats.nlink !== 1 || stats.size > cap) return null;
      const buffer: Buffer = Buffer.alloc(cap + 1);
      let total = 0;
      while (total <= cap) {
        const { bytesRead } = await handle.read(buffer, total, buffer.length - total, null);
        if (bytesRead === 0) break;
        total += bytesRead;
      }
      if (total > cap) return null;
      return { raw: new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, total)), mtime: stats.mtime };
    } finally {
      await handle.close();
    }
  } catch (error) {
    // Missing, a symlink or bad UTF-8 are ordinary rejections; anything else is worth a line.
    if (!["ENOENT", "ENOTDIR", "ELOOP", "ERR_ENCODING_INVALID_ENCODED_DATA"].includes(codeOf(error))) {
      console.error(`[server] could not read the session data of ${instanceId}: ${codeOf(error)}`);
    }
    return null;
  }
}

// The byte cap bounds the parse; any throw, however deep the document, only means "unparseable".
function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

async function store(instanceId: string, envelope: string): Promise<void> {
  const target: string = fileIn(storedFolder(), instanceId);
  if ((await readBounded(target, instanceId, MAX_STORED_BYTES))?.raw === envelope) return;
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await fs.mkdir(storedFolder(), { recursive: true, mode: 0o700 });
    if (!(await fs.lstat(storedFolder())).isDirectory()) throw Object.assign(new Error("not a folder"), { code: "ENOTDIR" });
    await fs.writeFile(temporary, envelope, { encoding: "utf8", mode: 0o600, flag: "wx" });
    await fs.rename(temporary, target);
  } catch (error) {
    console.error(`[server] could not keep the session data of ${instanceId}: ${codeOf(error)}`);
    await fs.rm(temporary, { force: true }).catch(() => undefined);
  }
}

async function readNow(instanceId: string): Promise<SessionData> {
  const file = await readBounded(sessionDataPath(instanceId), instanceId, MAX_SESSION_DATA_BYTES);
  const snapshot: unknown = file === null ? undefined : parseJson(file.raw);
  if (file !== null && isSnapshot(snapshot)) {
    const updatedAt: string = file.mtime.toISOString();
    // The producer's own text, not a re-serialization, which could grow past the cap.
    await store(instanceId, `{"updatedAt":"${updatedAt}","snapshot":${file.raw}}`);
    return { snapshot: snapshot as Record<string, unknown>, stale: false, updatedAt };
  }

  const kept = await readBounded(fileIn(storedFolder(), instanceId), instanceId, MAX_STORED_BYTES);
  const envelope: unknown = kept === null ? undefined : parseJson(kept.raw);
  const isEnvelope: Check = shape({
    updatedAt: (value) => typeof value === "string" && !Number.isNaN(Date.parse(value)),
    snapshot: isSnapshot,
  });
  if (!isEnvelope(envelope)) return { snapshot: null, stale: false, updatedAt: null };
  const { updatedAt, snapshot: lastGood } = envelope as { updatedAt: string; snapshot: Record<string, unknown> };
  return { snapshot: lastGood, stale: true, updatedAt };
}

const pending = new Map<string, Promise<unknown>>();

// One operation at a time per session, so a slow read can neither store an older snapshot over a
// newer one nor recreate a copy that a close has just removed.
function inTurn<T>(instanceId: string, operation: () => Promise<T>): Promise<T> {
  const result: Promise<T> = (pending.get(instanceId) ?? Promise.resolve()).then(operation);
  const settled: Promise<unknown> = result
    .catch(() => undefined)
    .then(() => {
      if (pending.get(instanceId) === settled) pending.delete(instanceId);
    });
  pending.set(instanceId, settled);
  return result;
}

// ponytail: read on request, not watched, so "last valid" means last valid seen by a read; watch
// the folder if the screen ever needs more.
export const readSessionData = (instanceId: string): Promise<SessionData> => inTurn(instanceId, () => readNow(instanceId));

export const removeSessionData = (instanceId: string): Promise<void> =>
  inTurn(instanceId, async () => {
    // The stored copy first: whatever sits at the producer's path must not keep it on disk.
    for (const folder of [storedFolder(), producerFolder()]) await fs.rm(fileIn(folder, instanceId), { force: true });
  });
