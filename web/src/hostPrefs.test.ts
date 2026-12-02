import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getHostBoardOrchestrators,
  getHostInspectorVisible,
  setHostBoardOrchestrators,
  setHostInspectorVisible,
} from "./hostPrefs";

const STORAGE_KEY = "ccdash.inspectorVisible";

let storage: Map<string, string>;

beforeEach(() => {
  storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string): string | null => storage.get(key) ?? null,
    setItem: (key: string, value: string): void => {
      storage.set(key, value);
    },
  });
});

describe("board view preference", () => {
  it("starts empty, round trips and reads junk as empty", () => {
    expect(getHostBoardOrchestrators()).toEqual([]);
    setHostBoardOrchestrators(["boss"]);
    expect(getHostBoardOrchestrators()).toEqual(["boss"]);
    storage.set("ccdash.boardOrchestrators", "{not json");
    expect(getHostBoardOrchestrators()).toEqual([]);
  });
});

describe("inspector visibility preference", () => {
  it("is null until the person chooses", () => {
    expect(getHostInspectorVisible()).toBeNull();
  });

  it("reads 1 as shown and 0 as hidden", () => {
    storage.set(STORAGE_KEY, "1");
    expect(getHostInspectorVisible()).toBe(true);
    storage.set(STORAGE_KEY, "0");
    expect(getHostInspectorVisible()).toBe(false);
  });

  it("treats any other stored value as no choice", () => {
    storage.set(STORAGE_KEY, "yes");
    expect(getHostInspectorVisible()).toBeNull();
  });

  it("round trips what it writes", () => {
    setHostInspectorVisible(false);
    expect(storage.get(STORAGE_KEY)).toBe("0");
    expect(getHostInspectorVisible()).toBe(false);
    setHostInspectorVisible(true);
    expect(getHostInspectorVisible()).toBe(true);
  });
});
