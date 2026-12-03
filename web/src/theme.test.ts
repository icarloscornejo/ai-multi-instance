import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyThemePreference,
  getInitialTheme,
  getInitialThemePreference,
  getMonoFont,
  nextThemePreference,
  persistThemePreference,
  setMonoFont,
  type Theme,
} from "./theme";

type ChangeHandler = () => void;

interface Environment {
  attributes: Map<string, string>;
  themeColorMeta: { content: string };
  storage: Map<string, string>;
  setSystemLight: (isLight: boolean) => void;
  fireChange: () => void;
  addListener: ReturnType<typeof vi.fn>;
  removeListener: ReturnType<typeof vi.fn>;
  classToggle: ReturnType<typeof vi.fn>;
}

// The vitest environment is node: stub only what theme.ts touches.
function installEnvironment(systemIsLight: boolean): Environment {
  const storage = new Map<string, string>();
  const state = { systemIsLight };
  let handler: ChangeHandler | null = null;
  const addListener = vi.fn((_eventName: string, callback: ChangeHandler) => {
    handler = callback;
  });
  const removeListener = vi.fn((_eventName: string, callback: ChangeHandler) => {
    if (handler === callback) {
      handler = null;
    }
  });
  const classToggle = vi.fn();
  vi.stubGlobal("window", {
    matchMedia: () => ({
      get matches(): boolean {
        return state.systemIsLight;
      },
      addEventListener: addListener,
      removeEventListener: removeListener,
    }),
  });
  vi.stubGlobal("localStorage", {
    getItem: (key: string): string | null => storage.get(key) ?? null,
    setItem: (key: string, value: string): void => {
      storage.set(key, value);
    },
  });
  const attributes = new Map<string, string>();
  const themeColorMeta = { content: "" };
  vi.stubGlobal("document", {
    documentElement: {
      classList: { toggle: classToggle },
      setAttribute: (name: string, value: string): void => {
        attributes.set(name, value);
      },
      removeAttribute: (name: string): void => {
        attributes.delete(name);
      },
    },
    querySelector: () => themeColorMeta,
  });
  return {
    attributes,
    themeColorMeta,
    storage,
    setSystemLight: (isLight: boolean) => {
      state.systemIsLight = isLight;
    },
    fireChange: () => handler?.(),
    addListener,
    removeListener,
    classToggle,
  };
}

describe("gradient themes and mono font", () => {
  let environment: Environment;

  beforeEach(() => {
    environment = installEnvironment(false);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("restores a gradient theme and resolves it to its base mode", () => {
    environment.storage.set("ccdash.theme", "moon-haze");
    expect(getInitialThemePreference()).toBe("moon-haze");
    expect(getInitialTheme()).toBe("dark");
    environment.storage.set("ccdash.theme", "snow-country");
    expect(getInitialTheme()).toBe("light");
  });

  it("marks the palette on the root and clears it for a plain theme", () => {
    applyThemePreference("moon-haze");
    expect(environment.attributes.get("data-palette")).toBe("moon-haze");
    expect(environment.classToggle).toHaveBeenLastCalledWith("light", false);
    expect(environment.themeColorMeta.content).toBe("#232836");
    applyThemePreference("light");
    expect(environment.attributes.has("data-palette")).toBe(false);
    expect(environment.themeColorMeta.content).toBe("#f5f5f7");
  });

  it("cycles the four themes, and leaves system for the opposite mode first", () => {
    expect(nextThemePreference("light")).toBe("dark");
    expect(nextThemePreference("dark")).toBe("moon-haze");
    expect(nextThemePreference("moon-haze")).toBe("snow-country");
    expect(nextThemePreference("snow-country")).toBe("light");
    expect(nextThemePreference("system")).toBe("light");
  });

  it("keeps JetBrains Mono by default and persists the system mono", () => {
    expect(getMonoFont()).toBe("jetbrains");
    setMonoFont("system");
    expect(getMonoFont()).toBe("system");
    expect(environment.attributes.get("data-mono")).toBe("system");
    setMonoFont("jetbrains");
    expect(environment.attributes.has("data-mono")).toBe(false);
  });
});

describe("theme preference", () => {
  let environment: Environment;

  beforeEach(() => {
    environment = installEnvironment(false);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("defaults to light when nothing is stored", () => {
    expect(getInitialThemePreference()).toBe("light");
    expect(getInitialTheme()).toBe("light");
  });

  it("falls back to light for an invalid stored value", () => {
    environment.storage.set("ccdash.theme", "purple");
    expect(getInitialThemePreference()).toBe("light");
  });

  it("restores dark, light and system from storage", () => {
    for (const preference of ["dark", "light", "system"] as const) {
      environment.storage.set("ccdash.theme", preference);
      expect(getInitialThemePreference()).toBe(preference);
    }
  });

  it("persists the preference, system included", () => {
    persistThemePreference("system");
    expect(environment.storage.get("ccdash.theme")).toBe("system");
  });

  it("resolves system to the current OS scheme", () => {
    environment.storage.set("ccdash.theme", "system");
    expect(getInitialTheme()).toBe("dark");
    environment.setSystemLight(true);
    expect(getInitialTheme()).toBe("light");
  });

  it("applies an explicit preference without listening to the OS", () => {
    const onThemeChange = vi.fn();
    applyThemePreference("dark", onThemeChange);
    expect(onThemeChange).toHaveBeenCalledWith("dark");
    expect(environment.classToggle).toHaveBeenCalledWith("light", false);
    expect(environment.addListener).not.toHaveBeenCalled();
  });

  it("follows the OS scheme live in system mode and stops after cleanup", () => {
    const seenThemes: Theme[] = [];
    const cleanup = applyThemePreference("system", (theme: Theme) => seenThemes.push(theme));
    expect(seenThemes).toEqual(["dark"]);
    environment.setSystemLight(true);
    environment.fireChange();
    expect(seenThemes).toEqual(["dark", "light"]);
    expect(environment.classToggle).toHaveBeenLastCalledWith("light", true);
    cleanup();
    expect(environment.removeListener).toHaveBeenCalledTimes(1);
    environment.setSystemLight(false);
    environment.fireChange();
    expect(seenThemes).toEqual(["dark", "light"]);
  });
});
