import { describe, expect, it } from "vitest";
import { commandRefusal, parseCommand, SLASH_COMMANDS, type SlashCommand } from "./slashCommands";

const builtIns: SlashCommand[] = SLASH_COMMANDS.claude ?? [];
const list: SlashCommand[] = [...builtIns, { name: "/team:ship", description: "", runs: "composer" }];

describe("slash commands", () => {
  it("runs only three built-ins and the two bundled reviews", () => {
    const runs: string[] = builtIns.filter((command) => command.runs === "composer").map((command) => command.name);
    expect(runs.sort()).toEqual(["/clear", "/code-review", "/compact", "/context", "/security-review"]);
    expect(SLASH_COMMANDS.codex).toBeUndefined();
  });

  it("reads the name and one line of arguments", () => {
    expect(parseCommand("/team:ship the thing")).toEqual({ name: "/team:ship", args: "the thing" });
    expect(parseCommand("/clear")).toEqual({ name: "/clear", args: "" });
    for (const text of ["/clear ", " /clear", "/compact  now", "/compact\nrm", "hello /clear", "/a/b"]) {
      expect(parseCommand(text)).toBeUndefined();
    }
  });

  it.each([
    ["!ls", "shell-line"],
    ["  !ls", "shell-line"],
    ["exit", "closes-agent"],
    [" quit\n", "closes-agent"],
    [":q!", "closes-agent"],
    [":wq!", "closes-agent"],
    ["/exit", "closes-agent"],
    ["/quit now", "closes-agent"],
    ["/config", "terminal-command"],
    ["/cost", "terminal-command"],
    ["/new", "terminal-command"],
    ["/clea", "terminal-command"],
    ["/nope", "terminal-command"],
    ["/compact focus on tests", undefined],
    ["/team:ship", undefined],
    ["a sentence about exit", undefined],
  ])("refuses %j with %s", (text, code) => {
    expect(commandRefusal(text, list)).toBe(code);
  });
});
