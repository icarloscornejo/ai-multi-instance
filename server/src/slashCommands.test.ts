import { describe, expect, it } from "vitest";
import { isComposerCommand, SLASH_COMMANDS } from "./slashCommands";

const names = (runs: "composer" | "terminal"): string[] =>
  (SLASH_COMMANDS.claude ?? []).filter((command) => command.runs === runs).map((command) => command.name);

describe("slash commands", () => {
  it("runs from the composer only the verified ones, and sends the side-effect ones to Terminal", () => {
    expect(names("composer")).toEqual(["/code-review", "/security-review"]);
    expect(names("terminal")).toEqual(expect.arrayContaining(["/clear", "/resume", "/config", "/permissions"]));
    expect(SLASH_COMMANDS.codex).toBeUndefined();
  });

  it("accepts a composer command with one line of arguments at most, for its own provider", () => {
    expect(isComposerCommand("claude", "/code-review")).toBe(true);
    expect(isComposerCommand("claude", "/code-review now")).toBe(true);
    for (const text of ["/clear", "/clear now", "/code-review ", "/code-review  now", " /code-review", "/code-review\nrm", "/code-review now\nrm", "/nope"]) {
      expect(isComposerCommand("claude", text)).toBe(false);
    }
    expect(isComposerCommand("codex", "/code-review")).toBe(false);
  });
});
