import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { KEY_BAR_CATALOG, normalizeKeyBarPrefs, type KeyBarPref } from "../keyBar";
import { MobileKeyBar } from "./MobileKeyBar";

const noop = (): void => {};

// Every button in the bar. ^V is left out: it renders only after an effect confirms clipboard access.
const buttonTitles = (prefs: KeyBarPref[]): string[] => {
  const markup: string = renderToStaticMarkup(<MobileKeyBar prefs={prefs} onSendKey={noop} />);
  return [...markup.matchAll(/<button[^>]*title="([^"]*)"/g)].map((match) => match[1]);
};

describe("MobileKeyBar helper keys", () => {
  it("holds only the default keys on a device with nothing saved", () => {
    expect(buttonTitles(normalizeKeyBarPrefs(null))).toEqual([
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
    expect(buttonTitles(prefs)).toEqual([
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
