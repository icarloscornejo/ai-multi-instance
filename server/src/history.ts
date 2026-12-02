import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { writeStateFileAtomic } from "./store";
import type { InstanceTag } from "./types";

// Same data folder as instances.json (store.ts), but its own file: the history is read-only
// bookkeeping and must never be able to corrupt the live registry.
export const historyFilePath: string = path.join(path.resolve(import.meta.dirname, "../../data"), "history.json");

export const MAX_ACTIVITY_ENTRIES = 1000;
const MAX_LAST_EVENTS = 5;
const RETENTION_DAYS_RANGE = { min: 1, max: 365 };
// Same value as DEFAULT_ORCHESTRATOR_CONFIG.historyRetentionDays; kept here so history never needs the store at import time.
export const DEFAULT_RETENTION_DAYS = 30;

export type ActivityType = "created" | "closed" | "detached" | "restarted" | "cleanup-kept" | "stalled";
const ACTIVITY_TYPES: readonly string[] = ["created", "closed", "detached", "restarted", "cleanup-kept", "stalled"];
const RESULT_STATUSES: readonly string[] = ["completed", "failed", "cancelled"];

export interface ActivityEntry {
  at: string;
  type: ActivityType;
  // The MI instance id, not the provider's conversation id.
  sessionId: string;
  label: string;
  retentionDays: number;
}

export type NewActivity = Omit<ActivityEntry, "at"> & { at?: string };

export interface HistoryResult {
  status: "completed" | "failed" | "cancelled";
  text: string;
  link?: string;
}

// No terminal, transcript or prompt text is ever part of a record.
export interface HistoryRecord {
  recordId: string;
  id: string;
  label: string;
  tag: InstanceTag | null;
  repo: string;
  branch: string | null;
  parentId: string | null;
  parentCreatedAt: string | null;
  parentName: string | null;
  result: HistoryResult | null;
  costUsd: number | null;
  // Absent on records written before tokens were kept.
  tokens?: number | null;
  lastEvents: ActivityEntry[];
  startedAt: string;
  endedAt: string;
  retentionDays: number;
}

export type NewHistoryRecord = Omit<HistoryRecord, "recordId" | "lastEvents">;

export type HistoryResultFilter = "completed" | "failed" | "cancelled" | "closed";
export const RESULT_FILTERS: readonly string[] = ["completed", "failed", "cancelled", "closed"];

export interface HistoryFilter {
  // Local calendar days, YYYY-MM-DD, both inclusive.
  from?: string;
  to?: string;
  repo?: string;
  result?: HistoryResultFilter;
  parentId?: string;
  parentCreatedAt?: string;
}

export interface HistoryStore {
  recordClosed(record: NewHistoryRecord): Promise<boolean>;
  logActivity(entry: NewActivity): Promise<void>;
  list(filter: HistoryFilter): Promise<HistoryRecord[]>;
  listActivity(): Promise<ActivityEntry[]>;
  remove(recordId: string): Promise<boolean>;
  removeAll(): Promise<number>;
  purge(): Promise<{ records: number; activity: number }>;
}

interface HistoryFile {
  records: HistoryRecord[];
  activity: ActivityEntry[];
}

// ---- Local-day math: the day belongs to the Mac running the server, the same for every device ----

// Local midnight of today minus `days` calendar days. Built from the calendar fields, never from
// 24 hour steps, so a 23 or 25 hour day around a clock change cannot shift it.
export function localCutoff(nowMs: number, days: number): number {
  const now = new Date(nowMs);
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days).getTime();
}

export function nextLocalMidnight(nowMs: number): number {
  return localCutoff(nowMs, -1);
}

// Strict YYYY-MM-DD to local midnight; null for anything else, also a day that does not exist.
export function parseLocalDay(value: string): number | null {
  const match: RegExpMatchArray | null = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date.getTime() : null;
}

function isExpired(isoTime: string, retentionDays: number, nowMs: number): boolean {
  return Date.parse(isoTime) < localCutoff(nowMs, retentionDays);
}

// ---- Validation of what is read back from disk ----

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIsoTime(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

function isRetentionDays(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= RETENTION_DAYS_RANGE.min && (value as number) <= RETENTION_DAYS_RANGE.max;
}

function isStringOrNull(value: unknown): boolean {
  return value === null || typeof value === "string";
}

function isActivityEntry(value: unknown): value is ActivityEntry {
  return (
    isPlainObject(value) &&
    isIsoTime(value.at) &&
    typeof value.type === "string" &&
    ACTIVITY_TYPES.includes(value.type) &&
    typeof value.sessionId === "string" &&
    typeof value.label === "string" &&
    isRetentionDays(value.retentionDays)
  );
}

function isHistoryRecord(value: unknown): value is HistoryRecord {
  if (!isPlainObject(value)) return false;
  const result: unknown = value.result;
  const resultOk: boolean =
    result === null ||
    (isPlainObject(result) && typeof result.status === "string" && RESULT_STATUSES.includes(result.status) && typeof result.text === "string");
  const tagOk: boolean = value.tag === null || (isPlainObject(value.tag) && typeof value.tag.label === "string");
  return (
    typeof value.recordId === "string" &&
    typeof value.id === "string" &&
    typeof value.label === "string" &&
    typeof value.repo === "string" &&
    isStringOrNull(value.branch) &&
    isStringOrNull(value.parentId) &&
    isStringOrNull(value.parentCreatedAt) &&
    isStringOrNull(value.parentName) &&
    resultOk &&
    tagOk &&
    (value.costUsd === null || (typeof value.costUsd === "number" && Number.isFinite(value.costUsd))) &&
    (value.tokens === undefined || value.tokens === null || (typeof value.tokens === "number" && Number.isFinite(value.tokens))) &&
    Array.isArray(value.lastEvents) &&
    isIsoTime(value.startedAt) &&
    isIsoTime(value.endedAt) &&
    isRetentionDays(value.retentionDays)
  );
}

// ---- The store ----

export function createHistoryStore(
  filePath: string,
  now: () => number = Date.now,
  maxActivity: number = MAX_ACTIVITY_ENTRIES
): HistoryStore {
  // One queue for every read, write, delete and purge: the atomic writer names its temp file by
  // the millisecond, and a read-modify-write must never interleave with another one. A failed
  // step is swallowed on the tail so it cannot block the ones behind it.
  let queueTail: Promise<unknown> = Promise.resolve();
  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run: Promise<T> = queueTail.then(task);
    queueTail = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  async function moveCorruptFileAside(reason: string): Promise<void> {
    const asidePath: string = `${filePath}.corrupt-${now()}`;
    console.error(`[server] history file ${filePath} is unusable (${reason}); moving it to ${asidePath} and starting empty`);
    try {
      await fs.rename(filePath, asidePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  async function load(): Promise<HistoryFile> {
    let raw: string;
    try {
      raw = await fs.readFile(filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { records: [], activity: [] };
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      await moveCorruptFileAside("not valid JSON");
      return { records: [], activity: [] };
    }
    if (!isPlainObject(parsed) || !Array.isArray(parsed.records) || !Array.isArray(parsed.activity)) {
      await moveCorruptFileAside("unexpected shape");
      return { records: [], activity: [] };
    }
    const records: HistoryRecord[] = parsed.records.filter(isHistoryRecord).map((record) => ({ ...record, lastEvents: record.lastEvents.filter(isActivityEntry) }));
    const activity: ActivityEntry[] = parsed.activity.filter(isActivityEntry);
    const dropped: number = parsed.records.length - records.length + (parsed.activity.length - activity.length);
    if (dropped > 0) console.error(`[server] history file ${filePath}: dropped ${dropped} malformed entries`);
    return { records, activity };
  }

  async function save(file: HistoryFile): Promise<void> {
    file.activity.splice(0, Math.max(0, file.activity.length - maxActivity));
    await writeStateFileAtomic(filePath, JSON.stringify(file));
  }

  function matches(record: HistoryRecord, filter: HistoryFilter, nowMs: number): boolean {
    if (isExpired(record.endedAt, record.retentionDays, nowMs)) return false;
    const endedMs: number = Date.parse(record.endedAt);
    if (filter.from !== undefined && endedMs < (parseLocalDay(filter.from) ?? -Infinity)) return false;
    if (filter.to !== undefined) {
      const dayStart: number | null = parseLocalDay(filter.to);
      if (dayStart !== null && endedMs >= nextLocalMidnight(dayStart)) return false;
    }
    if (filter.repo !== undefined && record.repo !== filter.repo) return false;
    if (filter.result !== undefined && (filter.result === "closed" ? record.result !== null : record.result?.status !== filter.result)) return false;
    if (filter.parentId !== undefined && record.parentId !== filter.parentId) return false;
    return filter.parentCreatedAt === undefined || record.parentCreatedAt === filter.parentCreatedAt;
  }

  return {
    recordClosed: (newRecord) =>
      enqueue(async () => {
        const file: HistoryFile = await load();
        // The id is only unique among live instances, so a repeat of the same close is told apart from a reuse by the start time.
        if (file.records.some((record) => record.id === newRecord.id && record.startedAt === newRecord.startedAt)) return false;
        file.activity.push({ at: newRecord.endedAt, type: "closed", sessionId: newRecord.id, label: newRecord.label, retentionDays: newRecord.retentionDays });
        const startedMs: number = Date.parse(newRecord.startedAt);
        const lastEvents: ActivityEntry[] = file.activity
          .filter((entry) => entry.sessionId === newRecord.id && Date.parse(entry.at) >= startedMs)
          .slice(-MAX_LAST_EVENTS);
        file.records.push({ recordId: randomUUID(), ...newRecord, lastEvents });
        await save(file);
        return true;
      }),

    // Enqueues before it returns, so callers that do not await still keep their order.
    logActivity: (entry) =>
      enqueue(async () => {
        const file: HistoryFile = await load();
        file.activity.push({ ...entry, at: entry.at ?? new Date(now()).toISOString() });
        await save(file);
      }),

    list: (filter) =>
      enqueue(async () => {
        const nowMs: number = now();
        const matching: HistoryRecord[] = (await load()).records.filter((record) => matches(record, filter, nowMs));
        // Newest first; the stable sort keeps a later insert ahead of an earlier one with the same time.
        return matching
          .map((record) => ({ ...record, lastEvents: record.lastEvents.filter((event) => !isExpired(event.at, event.retentionDays, nowMs)) }))
          .reverse()
          .sort((first, second) => Date.parse(second.endedAt) - Date.parse(first.endedAt));
      }),

    listActivity: () =>
      enqueue(async () => {
        const nowMs: number = now();
        return (await load()).activity.filter((entry) => !isExpired(entry.at, entry.retentionDays, nowMs)).reverse();
      }),

    remove: (recordId) =>
      enqueue(async () => {
        const file: HistoryFile = await load();
        const remaining: HistoryRecord[] = file.records.filter((record) => record.recordId !== recordId);
        if (remaining.length === file.records.length) return false;
        await save({ ...file, records: remaining });
        return true;
      }),

    removeAll: () =>
      enqueue(async () => {
        const file: HistoryFile = await load();
        await save({ ...file, records: [] });
        return file.records.length;
      }),

    purge: () =>
      enqueue(async () => {
        const nowMs: number = now();
        const file: HistoryFile = await load();
        const records: HistoryRecord[] = file.records
          .filter((record) => !isExpired(record.endedAt, record.retentionDays, nowMs))
          .map((record) => ({ ...record, lastEvents: record.lastEvents.filter((event) => !isExpired(event.at, event.retentionDays, nowMs)) }));
        const activity: ActivityEntry[] = file.activity.filter((entry) => !isExpired(entry.at, entry.retentionDays, nowMs));
        const removed = { records: file.records.length - records.length, activity: file.activity.length - activity.length };
        // Also catches expired events trimmed out of a record that stays.
        if (JSON.stringify({ records, activity }) !== JSON.stringify(file)) await save({ records, activity });
        return removed;
      }),
  };
}

// What routes.ts and index.ts talk to. Tests swap the store behind it instead of the binding.
let activeStore: HistoryStore = createHistoryStore(historyFilePath);

export const historyStore: HistoryStore = {
  recordClosed: (record) => activeStore.recordClosed(record),
  logActivity: (entry) => activeStore.logActivity(entry),
  list: (filter) => activeStore.list(filter),
  listActivity: () => activeStore.listActivity(),
  remove: (recordId) => activeStore.remove(recordId),
  removeAll: () => activeStore.removeAll(),
  purge: () => activeStore.purge(),
};

export function _useHistoryStoreForTests(store: HistoryStore): void {
  activeStore = store;
}
