import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clampConversationWidth,
  getHostConversationWidth,
  getHostDefaultView,
  getHostInspectorVisible,
  getHostTextSize,
  preferredView,
  removeBoardChoice,
  setHostConversationWidth,
  setHostDefaultView,
  setHostInspectorVisible,
  setHostInstanceView,
  setHostTextSize,
  stepTextSize,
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

const stubWindow = (): ReturnType<typeof vi.fn> => {
  const dispatchEvent = vi.fn();
  vi.stubGlobal("window", { dispatchEvent });
  return dispatchEvent;
};

describe("text size", () => {
  beforeEach(() => void stubWindow());

  it("steps by 10 from 70 to 120 and reads junk as 100", () => {
    expect([stepTextSize(70, -1), stepTextSize(120, 1), stepTextSize(100, -1), stepTextSize(100, 1)]).toEqual([70, 120, 90, 110]);
    for (const [stored, read] of [["", 100], ["x", 100], ["0", 100], ["-5", 100], ["85", 90], ["300", 120]] as const) {
      storage.set("ccdash.terminalSize", stored);
      expect(getHostTextSize("main", 13)).toBe(read);
    }
  });

  it.each([
    [13, 10, 80], [13, 11, 80], [13, 12, 90], [13, 13, 100], [13, 14, 110], [13, 14.9, 110], [13, 15, 120], [13, 18, 120],
    [12, 10, 80], [12, 11, 90], [12, 12, 100], [12, 13, 110], [12, 14, 120], [12, 16, 120],
  ])("turns an old zoom on base %s px of %s px into %s%%", (basePx: number, px: number, size: number) => {
    storage.set("ccdash.fontSize", String(px));
    expect(getHostTextSize("main", basePx)).toBe(size);
  });

  it("prefers the new size over the old zoom and leaves the old key alone", () => {
    storage.set("ccdash.fontSize", "16");
    setHostTextSize(80, "main");
    expect(getHostTextSize("main", 13)).toBe(80);
    expect(storage.get("ccdash.fontSize")).toBe("16");
  });

  it("keeps the three sizes apart", () => {
    setHostTextSize(120, "panel");
    setHostTextSize(70, "conversation");
    expect([getHostTextSize("main", 13), getHostTextSize("panel", 13), getHostTextSize("conversation", 13)]).toEqual([100, 120, 70]);
  });

  it("applies a change the browser cannot save, until a later save works", () => {
    const dispatchEvent = stubWindow();
    const refused = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    setHostTextSize(110, "conversation");
    setHostConversationWidth(900);
    expect([getHostTextSize("conversation", 13), getHostConversationWidth()]).toEqual([110, 900]);
    expect(dispatchEvent).toHaveBeenCalledTimes(2);
    refused.mockRestore();
    setHostTextSize(90, "conversation");
    setHostConversationWidth(800);
    expect([storage.get("ccdash.conversationSize"), storage.get("ccdash.conversationWidth")]).toEqual(["90", "800"]);
  });
});

describe("conversation width", () => {
  it("is 820 px until one is saved, and keeps a width larger than any window", () => {
    expect(getHostConversationWidth()).toBe(820);
    for (const junk of ["x", "359", "-1", "Infinity"]) {
      storage.set("ccdash.conversationWidth", junk);
      expect(getHostConversationWidth()).toBe(820);
    }
    storage.set("ccdash.conversationWidth", "3000");
    expect(getHostConversationWidth()).toBe(3000);
  });

  it("is limited to 360 px and the free space, which wins when it is smaller", () => {
    expect([clampConversationWidth(359, 1200), clampConversationWidth(360, 1200), clampConversationWidth(1900, 1200)]).toEqual([360, 360, 1200]);
    expect(clampConversationWidth(820, 300)).toBe(300);
    expect(clampConversationWidth(733.4, 1200)).toBe(733);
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
