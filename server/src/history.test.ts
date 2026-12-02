import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_ACTIVITY_ENTRIES,
  createHistoryStore,
  localCutoff,
  nextLocalMidnight,
  parseLocalDay,
  type HistoryStore,
  type NewHistoryRecord,
} from "./history";

// Every test runs against its own temp directory: the real data/history.json is never touched.
let temporaryDirectory: string;
let historyFilePath: string;
let currentTimeMs: number;
let store: HistoryStore;

const LOCAL_NOON_TODAY: number = new Date(2026, 5, 15, 12, 0, 0, 0).getTime();

function makeRecord(overrides: Partial<NewHistoryRecord> = {}): NewHistoryRecord {
  return {
    id: "aaaa1111",
    label: "child",
    tag: { label: "TASK-1", link: "https://example.com/TASK-1" },
    repo: "/work/repo",
    branch: "feature/x",
    parentId: "pppp0000",
    parentCreatedAt: "2026-06-01T00:00:00.000Z",
    parentName: "boss",
    result: null,
    costUsd: 1.25,
    startedAt: new Date(2026, 5, 15, 10, 0, 0).toISOString(),
    endedAt: new Date(2026, 5, 15, 11, 0, 0).toISOString(),
    retentionDays: 30,
    ...overrides,
  };
}

beforeEach(async () => {
  temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "mi-history-"));
  historyFilePath = path.join(temporaryDirectory, "history.json");
  currentTimeMs = LOCAL_NOON_TODAY;
  store = createHistoryStore(historyFilePath, () => currentTimeMs);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(temporaryDirectory, { recursive: true, force: true });
});

describe("recording a closed session", () => {
  it("stores exactly the identity fields, a record id of its own, and nothing from the terminal", async () => {
    await store.recordClosed(makeRecord());

    const [stored] = await store.list({});
    expect(Object.keys(stored).sort()).toEqual(
      [
        "branch", "costUsd", "endedAt", "id", "label", "lastEvents", "parentCreatedAt", "parentId", "parentName",
        "recordId", "repo", "result", "retentionDays", "startedAt", "tag",
      ].sort()
    );
    expect(stored.recordId).toMatch(/^[0-9a-f-]{36}$/);
    expect(stored.recordId).not.toBe(stored.id);
    expect(stored.parentName).toBe("boss");
    expect(stored.tag).toEqual({ label: "TASK-1", link: "https://example.com/TASK-1" });
  });

  it("keeps one record when the same close is recorded again, and two when the id was reused later", async () => {
    await store.recordClosed(makeRecord());
    await store.recordClosed(makeRecord());
    expect(await store.list({})).toHaveLength(1);

    await store.recordClosed(makeRecord({ startedAt: new Date(2026, 5, 15, 11, 30, 0).toISOString() }));
    expect(await store.list({})).toHaveLength(2);
  });

  it("keeps every record when many closes land at once, and each id once", async () => {
    const closes: Promise<boolean>[] = [];
    for (let index = 0; index < 20; index += 1) {
      closes.push(store.recordClosed(makeRecord({ id: `id${index}`, label: `child-${index}` })));
    }
    closes.push(store.recordClosed(makeRecord({ id: "id3", label: "child-3" })));
    await Promise.all(closes);

    const stored = await store.list({});
    expect(stored).toHaveLength(20);
    expect(new Set(stored.map((record) => record.id)).size).toBe(20);
  });

  it("appends a closed activity entry and puts the session's last events in the record", async () => {
    await store.logActivity({ type: "created", sessionId: "aaaa1111", label: "child", retentionDays: 30, at: new Date(2026, 5, 15, 10, 1, 0).toISOString() });
    await store.logActivity({ type: "cleanup-kept", sessionId: "aaaa1111", label: "child", retentionDays: 30, at: new Date(2026, 5, 15, 10, 59, 0).toISOString() });
    await store.logActivity({ type: "created", sessionId: "other", label: "other", retentionDays: 30 });

    await store.recordClosed(makeRecord());

    const [stored] = await store.list({});
    expect(stored.lastEvents.map((event) => event.type)).toEqual(["created", "cleanup-kept", "closed"]);
    expect((await store.listActivity()).filter((entry) => entry.type === "closed")).toHaveLength(1);
  });

  it("ignores activity of an older session that used the same id before this one started", async () => {
    await store.logActivity({ type: "created", sessionId: "aaaa1111", label: "old", retentionDays: 30, at: new Date(2026, 5, 15, 8, 0, 0).toISOString() });
    await store.recordClosed(makeRecord());

    const [stored] = await store.list({});
    expect(stored.lastEvents.map((event) => event.type)).toEqual(["closed"]);
  });

  it("keeps only the last five events of the session", async () => {
    for (let minute = 0; minute < 8; minute += 1) {
      await store.logActivity({ type: "restarted", sessionId: "aaaa1111", label: "child", retentionDays: 30, at: new Date(2026, 5, 15, 10, minute + 1, 0).toISOString() });
    }
    await store.recordClosed(makeRecord());

    const [stored] = await store.list({});
    expect(stored.lastEvents).toHaveLength(5);
    expect(stored.lastEvents[4].type).toBe("closed");
  });
});

describe("the activity log", () => {
  it("accepts every lifecycle type with its time and session, and stays bounded to the newest entries", async () => {
    for (const type of ["created", "closed", "detached", "restarted", "cleanup-kept", "stalled"] as const) {
      await store.logActivity({ type, sessionId: "aaaa1111", label: "child", retentionDays: 30 });
    }
    const entries = await store.listActivity();
    expect(entries.map((entry) => entry.type)).toEqual(["stalled", "cleanup-kept", "restarted", "detached", "closed", "created"]);
    expect(entries[0].at).toBe(new Date(LOCAL_NOON_TODAY).toISOString());

    // A small cap keeps the test fast; the shipped cap is MAX_ACTIVITY_ENTRIES.
    expect(MAX_ACTIVITY_ENTRIES).toBe(1000);
    const smallStore = createHistoryStore(path.join(temporaryDirectory, "small.json"), () => currentTimeMs, 10);
    const queued: Promise<void>[] = [];
    for (let index = 0; index < 35; index += 1) {
      queued.push(smallStore.logActivity({ type: "restarted", sessionId: `s${index}`, label: "x", retentionDays: 30 }));
    }
    await Promise.all(queued);
    const bounded = await smallStore.listActivity();
    expect(bounded).toHaveLength(10);
    expect(bounded[0].sessionId).toBe("s34");
  });

  it("keeps the closed entries of recordClosed inside the same bound", async () => {
    const smallStore = createHistoryStore(path.join(temporaryDirectory, "small.json"), () => currentTimeMs, 10);
    for (let index = 0; index < 15; index += 1) {
      await smallStore.recordClosed(makeRecord({ id: `id${index}` }));
    }
    expect(await smallStore.listActivity()).toHaveLength(10);
  });
});

describe("retention", () => {
  it("counts local calendar days: the cutoff is local midnight of today minus the days", () => {
    expect(localCutoff(LOCAL_NOON_TODAY, 30)).toBe(new Date(2026, 4, 16, 0, 0, 0, 0).getTime());
    // Across the spring clock change a day is 23 hours long; the cutoff still lands on local midnight.
    const afterClockChange: number = new Date(2026, 3, 2, 9, 0, 0, 0).getTime();
    expect(new Date(localCutoff(afterClockChange, 5)).getHours()).toBe(0);
    expect(localCutoff(afterClockChange, 5)).toBe(new Date(2026, 2, 28, 0, 0, 0, 0).getTime());
  });

  it("purges a record just before the cutoff and keeps one exactly at it", async () => {
    const cutoffMs: number = localCutoff(LOCAL_NOON_TODAY, 30);
    await store.recordClosed(makeRecord({ id: "atcutoff", endedAt: new Date(cutoffMs).toISOString() }));
    await store.recordClosed(makeRecord({ id: "justbefore", endedAt: new Date(cutoffMs - 1).toISOString() }));

    const purged = await store.purge();

    expect(purged.records).toBe(1);
    expect((await store.list({})).map((record) => record.id)).toEqual(["atcutoff"]);
  });

  it("uses each record's own retention days", async () => {
    const tenDaysAgo: string = new Date(2026, 5, 5, 9, 0, 0).toISOString();
    await store.recordClosed(makeRecord({ id: "short", retentionDays: 7, endedAt: tenDaysAgo }));
    await store.recordClosed(makeRecord({ id: "long", retentionDays: 30, endedAt: tenDaysAgo }));

    await store.purge();

    expect((await store.list({})).map((record) => record.id)).toEqual(["long"]);
  });

  it("purges old activity by its own retention and trims expired events from a record that stays", async () => {
    await store.logActivity({ type: "created", sessionId: "aaaa1111", label: "child", retentionDays: 3, at: new Date(2026, 5, 9, 10, 0, 0).toISOString() });
    await store.logActivity({ type: "created", sessionId: "keep", label: "keep", retentionDays: 30, at: new Date(2026, 5, 9, 10, 0, 0).toISOString() });
    await store.recordClosed(makeRecord({ startedAt: new Date(2026, 5, 9, 9, 0, 0).toISOString() }));

    const purged = await store.purge();

    expect(purged.activity).toBe(1);
    expect((await store.listActivity()).map((entry) => entry.sessionId).sort()).toEqual(["aaaa1111", "keep"]);
    const [stored] = await store.list({});
    expect(stored.lastEvents.map((event) => event.type)).toEqual(["closed"]);
  });

  it("hides expired entries from reads even before a purge runs", async () => {
    await store.recordClosed(makeRecord({ id: "old", endedAt: new Date(2026, 3, 1, 9, 0, 0).toISOString() }));
    await store.recordClosed(makeRecord({ id: "fresh" }));

    expect((await store.list({})).map((record) => record.id)).toEqual(["fresh"]);
  });

  it("finds the next local midnight and parses only real local days", () => {
    expect(nextLocalMidnight(LOCAL_NOON_TODAY)).toBe(new Date(2026, 5, 16, 0, 0, 0, 0).getTime());
    expect(parseLocalDay("2026-06-15")).toBe(new Date(2026, 5, 15, 0, 0, 0, 0).getTime());
    expect(parseLocalDay("2026-02-31")).toBeNull();
    expect(parseLocalDay("2026-6-1")).toBeNull();
    expect(parseLocalDay("not a date")).toBeNull();
  });
});

describe("listing and deleting", () => {
  beforeEach(async () => {
    await store.recordClosed(makeRecord({ id: "one", repo: "/work/a", result: { status: "completed", text: "done" }, endedAt: new Date(2026, 5, 14, 9, 0, 0).toISOString() }));
    await store.recordClosed(makeRecord({ id: "two", repo: "/work/b", result: { status: "failed", text: "boom" }, endedAt: new Date(2026, 5, 15, 9, 0, 0).toISOString() }));
    await store.recordClosed(makeRecord({ id: "three", repo: "/work/a", result: null, parentId: null, parentCreatedAt: null, parentName: null, endedAt: new Date(2026, 5, 15, 23, 59, 0).toISOString() }));
  });

  it("returns newest first and filters by local date range, repo and result", async () => {
    expect((await store.list({})).map((record) => record.id)).toEqual(["three", "two", "one"]);
    expect((await store.list({ from: "2026-06-15" })).map((record) => record.id)).toEqual(["three", "two"]);
    expect((await store.list({ to: "2026-06-14" })).map((record) => record.id)).toEqual(["one"]);
    expect((await store.list({ from: "2026-06-15", to: "2026-06-15" })).map((record) => record.id)).toEqual(["three", "two"]);
    expect((await store.list({ repo: "/work/a" })).map((record) => record.id)).toEqual(["three", "one"]);
    expect((await store.list({ result: "failed" })).map((record) => record.id)).toEqual(["two"]);
    expect((await store.list({ result: "closed" })).map((record) => record.id)).toEqual(["three"]);
  });

  it("scopes by parent id and the parent's creation time", async () => {
    expect((await store.list({ parentId: "pppp0000", parentCreatedAt: "2026-06-01T00:00:00.000Z" })).map((record) => record.id)).toEqual(["two", "one"]);
    expect(await store.list({ parentId: "pppp0000", parentCreatedAt: "2026-07-01T00:00:00.000Z" })).toEqual([]);
  });

  it("removes exactly the record chosen by its record id, even when two share a session id", async () => {
    await store.recordClosed(makeRecord({ id: "one", startedAt: new Date(2026, 5, 15, 12, 30, 0).toISOString() }));
    const sameSession = (await store.list({})).filter((record) => record.id === "one");
    expect(sameSession).toHaveLength(2);

    expect(await store.remove(sameSession[0].recordId)).toBe(true);
    expect(await store.remove(sameSession[0].recordId)).toBe(false);

    expect((await store.list({})).filter((record) => record.id === "one")).toHaveLength(1);
  });

  it("removes everything and reports how many", async () => {
    expect(await store.removeAll()).toBe(3);
    expect(await store.list({})).toEqual([]);
  });
});

describe("the file on disk", () => {
  it("starts empty when there is no file and persists across store instances", async () => {
    expect(await store.list({})).toEqual([]);
    await store.recordClosed(makeRecord());
    const reopened = createHistoryStore(historyFilePath, () => currentTimeMs);
    expect(await reopened.list({})).toHaveLength(1);
  });

  it("moves a corrupt file aside, says so in the log, and starts empty", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await fs.writeFile(historyFilePath, "{not json", "utf8");

    expect(await store.list({})).toEqual([]);

    const names: string[] = await fs.readdir(temporaryDirectory);
    expect(names.some((name) => name.startsWith("history.json.corrupt-"))).toBe(true);
    expect(errorLog).toHaveBeenCalled();
  });

  it("drops malformed elements on load and logs how many", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const good = { ...makeRecord(), recordId: "11111111-1111-1111-1111-111111111111", lastEvents: [] };
    await fs.writeFile(
      historyFilePath,
      JSON.stringify({
        records: [good, null, { id: 5 }, { ...good, recordId: "22222222-2222-2222-2222-222222222222", endedAt: "not a date" }, { ...good, recordId: "33333333-3333-3333-3333-333333333333", retentionDays: 9999 }],
        activity: [null, { type: "created" }, { at: "2026-06-15T10:00:00.000Z", type: "created", sessionId: "s", label: "l", retentionDays: 30 }],
      }),
      "utf8"
    );

    expect(await store.list({})).toHaveLength(1);
    expect(await store.listActivity()).toHaveLength(1);
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining("dropped"));
  });

  it("fails the one write that cannot be saved and still saves the next one", async () => {
    const blockerPath: string = path.join(temporaryDirectory, "blocker");
    await fs.writeFile(blockerPath, "a file where a folder should be", "utf8");
    const blockedStore = createHistoryStore(path.join(blockerPath, "history.json"), () => currentTimeMs);
    await expect(blockedStore.recordClosed(makeRecord())).rejects.toBeInstanceOf(Error);

    const healthyStore = createHistoryStore(historyFilePath, () => currentTimeMs);
    await expect(healthyStore.recordClosed(makeRecord())).resolves.toBe(true);

    // The same instance recovers once the obstacle is gone.
    await fs.rm(blockerPath);
    await expect(blockedStore.recordClosed(makeRecord({ id: "later" }))).resolves.toBe(true);
  });
});
