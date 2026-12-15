import { describe, expect, it } from "vitest";
import { hasBackgroundFooter } from "./paneBackground";
import { eachRow } from "../../test-support/eachRow";

describe("hasBackgroundFooter", () => {
  it("detects the footer <row> (every row)", () => eachRow([
    "  ⏵⏵ auto mode on · 1 shell · ← for agents",
    "  ⏵⏵ accept edits on · 3 shells · esc to interrupt",
    "  1 background task · ↓ to manage",
    "  2 background tasks",
    "  ? for shortcuts · 1 monitor",
  ], (footer) => {
    expect(hasBackgroundFooter(`⏺ Done.\n\n> \n${footer}\n\n`)).toBe(true);
  }));

  it("is false for an idle footer", () => {
    expect(hasBackgroundFooter("> \n  ? for shortcuts")).toBe(false);
  });

  it("ignores conversation text above the footer area", () => {
    const talk: string = "I started 2 background tasks · 1 shell";
    expect(hasBackgroundFooter([talk, "a", "b", "c", "> ", "  ? for shortcuts"].join("\n"))).toBe(false);
    // The last message line sits right over the input box.
    expect(hasBackgroundFooter([talk, "────", "> ", "────", "  ? for shortcuts"].join("\n"))).toBe(false);
  });
});
