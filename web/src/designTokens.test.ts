import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { eachRow } from "../../test-support/eachRow";

// Read as plain text: vitest blanks `.css?raw` imports.
const css: string = readFileSync(new URL("./index.css", import.meta.url), "utf8");

const ALIAS_TARGETS: Record<string, string> = {
  bg: "app",
  panel: "surface",
  panel2: "raised",
  panel3: "raised-2",
  text: "txt-primary",
  text2: "txt-secondary",
  text3: "txt-dim",
  line: "border",
  line2: "border-strong",
  ink: "accent",
  "ink-on": "on-accent",
  green: "diff-added",
  amber: "status-warn",
  red: "diff-removed",
};

describe("V4 design tokens in index.css", () => {
  it("opens both theme blocks as static so Tailwind keeps unused tokens", () => {
    expect(css.match(/@theme static \{/g)?.length).toBe(2);
    expect(css).not.toMatch(/@theme \{/);
  });

  it("maps --color-<row> onto --color-<row> (every row)", () => eachRow(Object.entries(ALIAS_TARGETS), (alias, target) => {
    expect(css).toContain(`--color-${alias}: var(--color-${target});`);
  }));

  it("keeps soft, terminal and both shadows under their V4 names", () => {
    for (const name of ["soft", "terminal", "terminal-text", "terminal-muted"]) {
      expect(css).toContain(`--color-${name}:`);
    }
    expect(css).toContain("--shadow-1:");
    expect(css).toContain("--shadow-2:");
  });

  it("draws a 2px ink focus ring with a 3px offset after .note-field", () => {
    const focusRule: string = ":focus-visible {\n  outline: 2px solid var(--color-ink);\n  outline-offset: 3px;\n}";
    expect(css).toContain(focusRule);
    expect(css.lastIndexOf(focusRule)).toBeGreaterThan(css.indexOf(".note-field {"));
  });

  it("draws the ring inward inside the clipped rail", () => {
    expect(css).toMatch(/\.rail-scroll :focus-visible \{\s*outline-offset: -2px;/);
  });

  it("colours the working ring with theme tokens only", () => {
    const block: string = /\n\.ui-working \{[^}]*\}/.exec(css)?.[0] ?? "";
    for (const name of ["working", "track", "sheet"]) {
      expect(block).toMatch(new RegExp(`--ui-${name}: var\\(--color-[a-z0-9-]+\\);`));
    }
  });

  it("disables non essential motion but keeps the spinners rotating", () => {
    const block: string = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(block).toContain("*:not(.spinner, .animate-spin)");
    expect(block).toContain("transition-duration: 0.01ms !important");
    expect(block).toContain("animation-duration: 0.01ms !important");
    expect(block).toMatch(/\.skel::after \{\s*animation: none;/);
  });
});
