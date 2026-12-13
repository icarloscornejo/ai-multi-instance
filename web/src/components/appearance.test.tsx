import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppearanceSection } from "./AppearanceSection";
import { asciiGlyph } from "./GradientEffect";

describe("ascii ramp", () => {
  it("is dense on the light end and empty on the dark end", () => {
    expect(asciiGlyph(1)).toBe("@");
    expect(asciiGlyph(0)).toBe(" ");
    expect(asciiGlyph(1.4)).toBe("@");
    expect(asciiGlyph(-0.4)).toBe(" ");
  });
});

describe("Appearance section", () => {
  beforeEach(() => vi.stubGlobal("localStorage", { getItem: (): null => null, setItem: (): void => {} }));
  afterEach(() => vi.unstubAllGlobals());

  it("lists the four themes and the two mono fonts, JetBrains Mono by default", () => {
    const markup: string = renderToStaticMarkup(<AppearanceSection themePreference="moon-haze" onThemeChange={() => {}} panelClassName="" />);
    for (const text of ["Appearance", "Theme", "Light", "Dark", "Moon haze", "Snow country", "Mono font", "JetBrains Mono", "System mono"]) {
      expect(markup).toContain(text);
    }
    for (const text of ["Default session view", "Terminal", "Conversation"]) expect(markup).toContain(text);
    expect(markup.match(/checked=""/g)?.length).toBe(3);
  });

  it("checks no theme while the stored preference follows the system", () => {
    const markup: string = renderToStaticMarkup(<AppearanceSection themePreference="system" onThemeChange={() => {}} panelClassName="" />);
    expect(markup.match(/checked=""/g)?.length).toBe(2);
  });
});
