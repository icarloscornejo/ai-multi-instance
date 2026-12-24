import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { agentScreen } from "./agentScreen";
import { inputText, isInputReady } from "./dialogScreen";
import { eachRow } from "../../test-support/eachRow";

// input, working and trust are recorded from codex-cli 0.178.0 with their escapes; approval and
// update-dialog are written by hand after the shape of its dialogs.
const screen = (name: string): string => readFileSync(path.join(import.meta.dirname, `fixtures/screens/${name}.txt`), "utf8");
const INPUT = screen("codex-input");
const PROMPT = "\x1b[1;2m› \x1b[0mfix the bug";
const NOTICE = "\x1b[38;2;243;139;168m■ You've hit your usage limit. Try again later.\x1b[39m";
const above = (...lines: string[]): string => INPUT.replace(/^.*─{10}/m, (rule) => `${lines.join("\n")}\n${rule}`);

describe("Codex screens", () => {
  it("reads <row> (every row)", () => eachRow([
    ["the empty input", INPUT, "input"],
    ["a turn running", screen("codex-working"), "working"],
    ["a turn with another header", above("• Waiting for background terminal (1m 05s • esc to interrupt)"), "working"],
    ["the trust dialog", screen("codex-trust-dialog"), "blocked_by_dialog"],
    ["the update dialog", screen("codex-update-dialog"), "blocked_by_dialog"],
    ["an approval", screen("codex-approval"), "waiting"],
    ["a limit notice", above(PROMPT, NOTICE), "limited"],
    ["an old notice above a later prompt", above(NOTICE, PROMPT, "• done"), "input"],
    ["an answer that quotes the notice", above(PROMPT, "• It said: You've hit your usage limit."), "input"],
    ["a draft", INPUT.replace("\x1b[2mAsk Codex to do anything\x1b[0m", "half a thought"), "unknown"],
    ["nothing recognised", "loading", "unknown"],
  ], (_name, raw, kind) => {
    expect(agentScreen(raw).kind).toBe(kind);
  }));

  it("names a dialog by its first line", () => {
    expect(agentScreen(screen("codex-trust-dialog")).title).toBe("Folder access");
  });

  it("tells the placeholder from a draft, only with the escapes", () => {
    expect(inputText(INPUT, "codex")).toBe("");
    expect(isInputReady(INPUT, "codex")).toBe(true);
    expect(isInputReady(INPUT.replace(/\x1b\[[\d;]*m/g, ""), "codex")).toBe(false);
    expect(inputText(screen("codex-trust-dialog"), "codex")).toBeNull();
  });
});
