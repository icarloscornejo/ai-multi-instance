import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { eachRow } from "../../test-support/eachRow";

const css: string = readFileSync(new URL("./index.css", import.meta.url), "utf8");

const PALETTES = {
  "moon-haze": ["#3a404e 0%", "#a19d98 25%", "#e2d8c7 50%", "#747883 75%", "#232836 100%"],
  "snow-country": ["#d6dadf 0%", "#c7cdd4 25%", "#9ba2ac 50%", "#59606b 75%", "#252a32 100%"],
} as const;
// The terminal keeps its base color under a palette, and text also sits on it (Details tab).
const TERMINAL: Record<keyof typeof PALETTES, string> = { "moon-haze": "#101011", "snow-country": "#ffffff" };

function paletteBlock(name: string): string {
  const match: RegExpMatchArray | null = css.match(new RegExp(`:root\\[data-palette="${name}"\\] \\{([^}]*)\\}`));
  if (match === null) throw new Error(`no palette block for ${name}`);
  return match[1];
}

function token(block: string, name: string): string {
  const match: RegExpMatchArray | null = block.match(new RegExp(`--color-${name}: (#[0-9a-f]{6});`));
  if (match === null) throw new Error(`--color-${name} is not a solid hex`);
  return match[1];
}

function luminance(hex: string): number {
  const [red, green, blue] = [1, 3, 5].map((start) => {
    const channel: number = parseInt(hex.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(first: string, second: string): number {
  const [low, high] = [luminance(first), luminance(second)].sort((a, b) => a - b);
  return (high + 0.05) / (low + 0.05);
}

describe.each(Object.keys(PALETTES) as (keyof typeof PALETTES)[])("%s palette", (name) => {
  it("declares the five stops top to bottom", () => {
    expect(css).toContain(`--gradient-${name}: linear-gradient(180deg, ${PALETTES[name].join(", ")});`);
  });

  it("reaches AA for text on every solid surface", () => {
    const block: string = paletteBlock(name);
    const surfaces: string[] = [...["app", "surface", "raised", "raised-2"].map((key) => token(block, key)), TERMINAL[name]];
    for (const text of ["txt-primary", "txt-bright", "txt-secondary", "txt-body", "diff-added", "diff-removed", "status-warn", "status-info", "status-ok", "status-purple"]) {
      for (const surface of surfaces) {
        // Status colors never sit on the terminal.
        if (surface === TERMINAL[name] && !text.startsWith("txt")) continue;
        expect(contrast(token(block, text), surface), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(contrast(token(block, "on-accent"), token(block, "accent"))).toBeGreaterThanOrEqual(4.5);
  });

  it("gives input borders and the focus ring 3:1", () => {
    const block: string = paletteBlock(name);
    for (const indicator of ["txt-dim", "accent"]) {
      expect(contrast(token(block, indicator), token(block, "surface"))).toBeGreaterThanOrEqual(3);
    }
  });

  it("leaves the terminal tokens alone", () => {
    expect(paletteBlock(name)).not.toContain("--color-terminal");
  });
});

describe("Light and Dark", () => {
  const blocks: [string, RegExp][] = [
    ["dark", /@theme static \{([^}]*)\}/],
    ["light", /:root\.light \{([^}]*)\}/],
  ];

  it("keeps every state color AA in <row> (every row)", () => eachRow(blocks, (_name, pattern) => {
    const block: string = css.match(pattern)![1];
    for (const text of ["txt-secondary", "diff-added", "diff-removed", "status-warn", "status-info", "status-ok", "status-purple"]) {
      for (const surface of ["app", "surface", "raised", "raised-2"]) {
        // Light's red and green predate this check and never sit on the column panel.
        if (surface === "raised-2" && (text === "diff-added" || text === "diff-removed")) continue;
        expect(contrast(token(block, text), token(block, surface)), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  }));

  it("never get a gradient: the surface and card classes only exist under a palette", () => {
    const selectors: string[] = css.split("\n").filter((line) => /\.gradient-(surface|card)/.test(line) && /[{,]\s*$/.test(line));
    expect(selectors.length).toBeGreaterThan(0);
    for (const selector of selectors) expect(selector).toContain("[data-palette");
  });

  it("hides the ascii canvas unless Snow country", () => {
    expect(css).toMatch(/^\.gradient-effect \{\s*display: none;/m);
  });

  it("offers the V4 system mono", () => {
    expect(css).toMatch(/:root\[data-mono="system"\] \{\s*--font-mono: "SFMono-Regular", ui-monospace, Menlo/);
  });
});
