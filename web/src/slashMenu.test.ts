import { describe, expect, it } from "vitest";
import { slashMatches } from "./slashMenu";
import type { SlashCommand } from "../../server/src/slashCommands";

const commands: SlashCommand[] = ["/clear", "/code-review", "/config"].map((name) => ({ name, description: name, runs: "terminal" }));
const names = (draft: string): string[] => slashMatches(draft, commands).map((command) => command.name);

describe("slashMatches", () => {
  it("lists the commands that start with what was typed", () => {
    expect(names("/")).toEqual(["/clear", "/code-review", "/config"]);
    expect(names("/co")).toEqual(["/code-review", "/config"]);
  });

  it("lists nothing once the draft is not just a command being typed", () => {
    for (const draft of ["", "hello", " /co", "/co ", "/clear\n", "/Users/me/x.png", "see /co"]) expect(names(draft)).toEqual([]);
  });
});
