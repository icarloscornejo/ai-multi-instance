import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CONNECTION_LOG_LIMIT,
  clearConnectionLog,
  isConnectionLogEnabled,
  logConnection,
  readConnectionLog,
  setConnectionLogEnabled,
} from "./connectionLog";

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  });
});

describe("connectionLog", () => {
  it("is off by default and records nothing while off", () => {
    expect(isConnectionLogEnabled()).toBe(false);
    logConnection("abc", "page hidden");
    expect(readConnectionLog()).toEqual([]);
  });

  it("records time, instance and event once turned on", () => {
    setConnectionLogEnabled(true);
    logConnection("abc", "close 1006");
    const [entry] = readConnectionLog();
    expect(entry).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z abc close 1006$/);
  });

  it("keeps only the newest entries", () => {
    setConnectionLogEnabled(true);
    for (let index = 0; index < CONNECTION_LOG_LIMIT + 5; index++) logConnection("abc", `event ${index}`);
    const entries = readConnectionLog();
    expect(entries).toHaveLength(CONNECTION_LOG_LIMIT);
    expect(entries.at(-1)).toContain(`event ${CONNECTION_LOG_LIMIT + 4}`);
  });

  it("clears the entries", () => {
    setConnectionLogEnabled(true);
    logConnection("abc", "x");
    clearConnectionLog();
    expect(readConnectionLog()).toEqual([]);
  });
});
