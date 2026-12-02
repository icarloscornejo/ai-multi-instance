import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { KEY_BAR_CATALOG, normalizeKeyBarPrefs, type KeyBarPref } from "../keyBar";

// MobileKeyBar imports TerminalView, which touches the browser at import time.
vi.hoisted(() => vi.stubGlobal("document", { addEventListener: () => {} }));
vi.mock("@xterm/xterm", () => ({ Terminal: class {} }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class {} }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: class {} }));

const { MobileKeyBar } = await import("./MobileKeyBar");

const noop = (): void => {};

// ^V is left out: it renders only after an effect confirms clipboard access.
const keyTitles = (prefs: KeyBarPref[]): string[] => {
  const markup: string = renderToStaticMarkup(<MobileKeyBar prefs={prefs} onSendKey={noop} onSwitch={noop} onActions={noop} />);
  const catalogTitles: Set<string> = new Set(KEY_BAR_CATALOG.map((entry) => entry.title));
  return [...markup.matchAll(/title="([^"]*)"/g)].map((match) => match[1]).filter((title) => catalogTitles.has(title));
};

describe("MobileKeyBar helper keys", () => {
  it("shows the default keys on a device with nothing saved", () => {
    expect(keyTitles(normalizeKeyBarPrefs(null))).toEqual([
      "Escape",
      "Tab",
      "Shift+Tab",
      "Interrupt (Ctrl+C)",
      "Up",
      "Down",
      "Enter",
    ]);
  });

  it("shows every helper key switched on, in the saved order", () => {
    const prefs: KeyBarPref[] = [...KEY_BAR_CATALOG].reverse().map((entry) => ({ id: entry.id, enabled: true }));
    expect(keyTitles(prefs)).toEqual([
      "Ctrl+W (Delete word)",
      "Ctrl+U (Clear line)",
      "Ctrl+E (End of line)",
      "Ctrl+A (Start of line)",
      "Ctrl+L (Clear)",
      "Ctrl+Z (Suspend)",
      "Ctrl+D (EOF)",
      "Right",
      "Left",
      "Enter",
      "Down",
      "Up",
      "Interrupt (Ctrl+C)",
      "Shift+Tab",
      "Tab",
      "Escape",
    ]);
  });
});
