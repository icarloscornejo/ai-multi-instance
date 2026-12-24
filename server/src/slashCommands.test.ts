import { describe, expect, it } from "vitest";
import { commandRefusal, panelChoice, parseCommand, SLASH_COMMANDS, type SlashCommand } from "./slashCommands";

const builtIns: SlashCommand[] = SLASH_COMMANDS.claude ?? [];
const list: SlashCommand[] = [...builtIns, { name: "/team:ship", description: "", runs: "composer" }];

describe("slash commands", () => {
  it("runs only three built-ins and the two bundled reviews", () => {
    const runs: string[] = builtIns.filter((command) => command.runs === "composer").map((command) => command.name);
    expect(runs.sort()).toEqual(["/clear", "/code-review", "/compact", "/context", "/security-review"]);
    expect(SLASH_COMMANDS.codex).toBeUndefined();
  });

  it("opens a panel for the four dialog commands, and takes only the two lines a choice sends", () => {
    const panels: string[] = builtIns.filter((command) => command.runs === "panel").map((command) => command.name);
    expect(panels.sort()).toEqual(["/config", "/model", "/permissions", "/resume"]);
    expect(panelChoice("/config model=fable")).toEqual({ kind: "model", alias: "fable" });
    expect(panelChoice("/resume 0198aaaa-bbbb-4ccc-8ddd-eeeeffff0001")).toEqual({
      kind: "resume",
      sessionId: "0198aaaa-bbbb-4ccc-8ddd-eeeeffff0001",
    });
    for (const text of ["/config model=fable ", "/config model=fable verbose=true", "/resume abc", "/config"]) {
      expect(panelChoice(text)).toBeUndefined();
    }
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
    ["/config", "opens-list"],
    ["/model", "opens-list"],
    ["/model opus", "opens-list"],
    ["/resume", "opens-list"],
    ["/resume my-session", "opens-list"],
    ["/permissions", "opens-list"],
    ["/config verbose=true", "opens-list"],
    ["/config model=opus-4", "opens-list"],
    ["/config model=opus", undefined],
    ["/resume 0198aaaa-bbbb-4ccc-8ddd-eeeeffff0001", undefined],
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
