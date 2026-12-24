import { describe, expect, it } from "vitest";
import { completeCommand, normalizeCommand, slashMatches } from "./slashMenu";
import type { SlashCommand } from "../../server/src/slashCommands";

const commands: SlashCommand[] = ["/clear", "/code-review", "/config"].map((name) => ({ name, description: name, runs: "terminal" }));
const names = (draft: string, caret?: number): string[] => slashMatches(draft, commands, caret).map((command) => command.name);

describe("slashMatches", () => {
  it("lists the commands that start with what was typed", () => {
    expect(names("/")).toEqual(["/clear", "/code-review", "/config"]);
    expect(names("/co")).toEqual(["/code-review", "/config"]);
    expect(names("/co fix it", 3)).toEqual(["/code-review", "/config"]);
  });

  it("lists nothing outside the command being typed", () => {
    for (const draft of ["", "hello", " /co", "/co ", "/clear\n", "/Users/me/x.png", "see /co"]) expect(names(draft)).toEqual([]);
  });
});

describe("commands", () => {
  it("completes keeping what followed, one space after the name and the caret after it", () => {
    expect(completeCommand("/co fix the rate", "/code-review")).toEqual({ text: "/code-review fix the rate", caret: 13 });
    expect(completeCommand("/co", "/code-review")).toEqual({ text: "/code-review ", caret: 13 });
  });

  it("sends a command as the transcript will show it, and other text as typed", () => {
    expect(normalizeCommand("/code-review ")).toBe("/code-review");
    expect(normalizeCommand(" /team:ship   fix ")).toBe("/team:ship fix");
    for (const text of ["  hello ", "/code-review a\nb", "/a/b "]) expect(normalizeCommand(text)).toBe(text);
  });

  it("completes a plugin's command", () => {
    expect(slashMatches("/team:s", [{ name: "/team:ship", description: "", runs: "composer" }])).toHaveLength(1);
  });
});
