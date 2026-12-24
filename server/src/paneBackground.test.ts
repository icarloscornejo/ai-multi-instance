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

  it("reads the footer under the input box, not the agent panel after it", () => {
    const rule: string = "─".repeat(40);
    const pane = (footer: string, row: string): string => [rule, "❯ ", rule, footer, "", row].join("\n");
    expect(hasBackgroundFooter(pane("  ⏵⏵ auto mode on · ↓ to manage", "  ◯ helper  Reading"))).toBe(true);
    expect(hasBackgroundFooter(pane("  ? for shortcuts", "  ◯ helper  count 2 background tasks"))).toBe(false);
  });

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
