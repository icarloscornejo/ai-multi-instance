import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clampConversationWidth,
  conversationScale,
  terminalPx,
  type TextSizeScope,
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

  const STEPS = [70, 80, 90, 100, 110, 120];
  const read = (scope: TextSizeScope, phone: boolean): number => getHostTextSize(scope, phone);

  it("steps by 10 from 70 to 120", () => {
    expect([stepTextSize(70, -1), stepTextSize(120, 1), stepTextSize(100, -1), stepTextSize(100, 1)]).toEqual([70, 120, 90, 110]);
  });

  it("draws each terminal step at its px", () => {
    expect(STEPS.map((size) => terminalPx(size, false))).toEqual([10, 11, 13, 14, 15, 16]);
    expect(STEPS.map((size) => terminalPx(size, true))).toEqual([7.2, 8.4, 9.6, 10.8, 12, 13.2]);
  });

  it("moves a phone's conversation one step and leaves desktop's", () => {
    expect(STEPS.map((size) => conversationScale(size, false))).toEqual([0.7, 0.8, 0.9, 1, 1.1, 1.2]);
    expect(STEPS.map((size) => conversationScale(size, true))).toEqual([0.6, 0.7, 0.8, 0.9, 1, 1.1]);
  });

  it.each([
    ["ccdash.terminalSize", "main", false, [70, 70, 80, 90, 100, 120]],
    ["ccdash.panelTerminalSize", "panel", false, [70, 70, 80, 90, 100, 120]],
    ["ccdash.terminalSize", "main", true, [80, 90, 100, 110, 120, 120]],
    ["ccdash.conversationSize", "conversation", false, [70, 80, 90, 100, 110, 120]],
    ["ccdash.conversationSize", "conversation", true, [80, 90, 100, 110, 120, 120]],
  ] as const)("turns every saved step of %s (%s, phone %s) into the nearest one, once", (key, scope, phone, expected) => {
    const sizes = STEPS.map((old) => {
      storage.set(key, String(old));
      const first: number = read(scope, phone);
      expect(read(scope, phone)).toBe(first);
      expect([...storage]).toEqual([[key, String(old)]]);
      return first;
    });
    expect(sizes).toEqual([...expected]);
  });

  it.each([
    [9, 70, 90], [10, 70, 90], [11, 70, 100], [12, 80, 110], [13, 90, 120], [14, 100, 120], [14.9, 100, 120], [15, 120, 120], [18, 120, 120],
  ])("turns an old zoom of %s px into %s%% on desktop and %s%% on a phone", (px: number, desktop: number, phone: number) => {
    storage.set("ccdash.fontSize", String(px));
    expect([read("main", false), read("main", true)]).toEqual([desktop, phone]);
    storage.set("ccdash.panelFontSize", String(px));
    expect(read("panel", false)).toBe(desktop);
  });

  it("reads junk as 100 in a new key, and as what MI-137 drew in an old one", () => {
    for (const [stored, size] of [["", 100], ["x", 100], ["0", 100], ["-5", 100], ["85", 90], ["300", 120]] as const) {
      storage.set("ccdash.terminalTextSize", stored);
      expect(read("main", false)).toBe(size);
    }
    storage.delete("ccdash.terminalTextSize");
    for (const key of ["ccdash.fontSize", "ccdash.terminalSize"]) {
      storage.set(key, "x");
      expect([read("main", false), read("main", true)]).toEqual([90, 110]);
    }
  });

  it("prefers the new size, then the percent, then the px, and leaves the old keys alone", () => {
    storage.set("ccdash.fontSize", "16");
    expect(read("main", false)).toBe(120);
    storage.set("ccdash.terminalSize", "70");
    expect(read("main", false)).toBe(70);
    setHostTextSize(80, "main");
    expect([read("main", false), read("main", true)]).toEqual([80, 80]);
    expect([storage.get("ccdash.fontSize"), storage.get("ccdash.terminalSize")]).toEqual(["16", "70"]);
  });

  it("is 100 in every scope with nothing saved", () => {
    for (const phone of [false, true]) {
      expect([read("main", phone), read("panel", phone), read("conversation", phone)]).toEqual([100, 100, 100]);
    }
  });

  it("keeps the three sizes apart", () => {
    setHostTextSize(120, "panel");
    setHostTextSize(70, "conversation");
    expect([read("main", false), read("panel", false), read("conversation", false)]).toEqual([100, 120, 70]);
  });

  it("applies a change the browser cannot save, until a later save works", () => {
    const dispatchEvent = stubWindow();
    const refused = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    setHostTextSize(110, "conversation");
    setHostConversationWidth(900);
    expect([getHostTextSize("conversation", false), getHostConversationWidth()]).toEqual([110, 900]);
    expect(dispatchEvent).toHaveBeenCalledTimes(2);
    refused.mockRestore();
    setHostTextSize(90, "conversation");
    setHostConversationWidth(800);
    expect([getHostTextSize("conversation", false), storage.get("ccdash.conversationWidth")]).toEqual([90, "800"]);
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
