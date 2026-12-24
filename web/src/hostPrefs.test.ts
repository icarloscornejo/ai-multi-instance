import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getHostDefaultView,
  getHostFontSize,
  getHostInspectorVisible,
  preferredView,
  removeBoardChoice,
  setHostDefaultView,
  setHostFontSize,
  setHostInspectorVisible,
  setHostInstanceView,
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

describe("terminal font size scopes", () => {
  it("keeps the main and panel sizes apart", () => {
    expect(getHostFontSize(13)).toBe(13);
    expect(getHostFontSize(13, "panel")).toBe(13);
    vi.stubGlobal("window", { dispatchEvent: vi.fn() });
    vi.stubGlobal("CustomEvent", class { constructor(public type: string, public init: unknown) {} });
    setHostFontSize(16, "panel");
    expect(getHostFontSize(13, "panel")).toBe(16);
    expect(getHostFontSize(13)).toBe(13);
    setHostFontSize(11);
    expect(getHostFontSize(13)).toBe(11);
    expect(getHostFontSize(13, "panel")).toBe(16);
  });
});

describe("saved Board choice", () => {
  it("is removed whatever it holds, and touches nothing else", () => {
    vi.stubGlobal("localStorage", { removeItem: (key: string): void => void storage.delete(key) });
    for (const saved of ['["boss"]', "{not json", undefined]) {
      storage.set("other", "1");
      if (saved !== undefined) storage.set("ccdash.boardOrchestrators", saved);
      expect(() => removeBoardChoice()).not.toThrow();
      expect([...storage.keys()]).toEqual(["other"]);
    }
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

describe("session view preference", () => {
  it("shows the terminal until the person chooses otherwise", () => {
    expect(getHostDefaultView()).toBe("terminal");
    expect(preferredView("a", "claude")).toBe("terminal");
    setHostDefaultView("conversation");
    expect(getHostDefaultView()).toBe("conversation");
    expect(preferredView("a", "claude")).toBe("conversation");
  });

  it("lets a session's own choice win over the default, also after the default changes", () => {
    setHostInstanceView("a", "conversation");
    setHostInstanceView("b", "terminal");
    expect(preferredView("a", "claude")).toBe("conversation");
    setHostDefaultView("conversation");
    expect(preferredView("b", "claude")).toBe("terminal");
    expect(preferredView("c", "claude")).toBe("conversation");
    setHostDefaultView("terminal");
    expect(preferredView("a", "claude")).toBe("conversation");
  });

  it("shows a shell session's terminal without erasing either preference", () => {
    setHostDefaultView("conversation");
    setHostInstanceView("a", "conversation");
    expect(preferredView("a", "custom")).toBe("terminal");
    expect(preferredView("a", "claude")).toBe("conversation");
    expect(getHostDefaultView()).toBe("conversation");
  });

  it.each(["{", "[1]", "null", '{"a":"details"}'])("reads stored junk %s as no choice", (stored: string) => {
    storage.set("ccdash.instanceViews", stored);
    expect(preferredView("a", "claude")).toBe("terminal");
    setHostInstanceView("a", "conversation");
    expect(preferredView("a", "claude")).toBe("conversation");
  });
});
