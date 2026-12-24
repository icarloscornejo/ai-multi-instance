import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dialogTitle, inputText, isInputReady } from "./dialogScreen";
import { eachRow } from "../../test-support/eachRow";

const TRUST: string = readFileSync(path.join(import.meta.dirname, "fixtures/screens/trust-dialog.txt"), "utf8");
const RULE: string = "─".repeat(40);
const box = (input: string = "❯ ", above: string = "⏺ Done."): string => [above, RULE, input, RULE, "  ⏵⏵ auto mode on"].join("\n");
const permission: string = ["⏺ Bash(rm x)", RULE, " Bash command", "", " Do you want to proceed?", " ❯ 1. Yes", "   2. No", "", " Esc to cancel"].join("\n");
const theme: string = ["Welcome to Claude Code", "", " Choose the text style that looks best with your terminal", " ❯ Dark mode", "   Light mode"].join("\n");

describe("dialogTitle", () => {
  it("names a dialog by its first line: <row> (every row)", () => eachRow([
    ["the trust dialog", TRUST, "Accessing workspace:"],
    ["a permission dialog, not the conversation above it", permission, "Bash command"],
    ["the onboarding theme picker", theme, "Welcome to Claude Code"],
  ], (_name, screen, title) => {
    expect(dialogTitle(screen)).toBe(title);
  }));

  it("finds none on <row> (every row)", () => eachRow([
    ["the input box, whatever the conversation quotes", box("❯ ", "⏺ It said: Enter to confirm")],
    ["a booting shell", "$ claude"],
    ["an empty screen", ""],
  ], (_name, screen) => {
    expect(dialogTitle(screen)).toBeNull();
  }));

  it("caps the line it hands out", () => {
    expect(dialogTitle(`${"x".repeat(500)}\n enter to confirm`)).toHaveLength(200);
  });
});

describe("isInputReady", () => {
  it("is <row> (every row)", () => eachRow([
    ["ready on an empty prompt", box(), true],
    ["ready on the new session placeholder", box('❯ \x1b[7mT\x1b[0m\x1b[2mry "how do I log an error?"\x1b[0m'), true],
    ["ready on a suggested next prompt", box("\x1b[39m❯ \x1b[7mr\x1b[0m\x1b[2mun the tests\x1b[0m"), true],
    ["ready on a suggestion without the cursor", box("❯ \x1b[2mrun the tests\x1b[0m"), true],
    ["not ready with a draft and the cursor inside it", box("❯ run \x1b[7mt\x1b[0mhe tests"), false],
    ["not ready with a draft", box("❯ half a sentence"), false],
    ["not ready on the trust dialog", TRUST, false],
    ["not ready on a permission dialog", permission, false],
    ["ready on a placeholder with reset and dim in one sequence", box('❯ \x1b[7mT\x1b[0;2mry "fix it"\x1b[0m'), true],
  ], (_name, screen, ready) => {
    expect(isInputReady(screen)).toBe(ready);
  }));
});

// As Claude draws them: grey rules, the session name in the top one, the prompt at column 0.
const grey = (row: string): string => `\x1b[38;5;245m${row}`;
const TOP: string = grey(`${RULE} probe-name ─`);
const BOTTOM: string = grey(RULE);
const drawn = (rows: string[], above: string[] = ["⏺ Done."]): string =>
  [...above, TOP, `\x1b[39m${rows[0]}`, ...rows.slice(1), BOTTOM, "  ⏵⏵ auto mode on"].join("\n");
const marker = (words: string): string => grey(`─── \x1b[38;5;240m${words}${grey(` ───${RULE}`)}`);
const older: string[] = [RULE, "❯ an earlier prompt"];

describe("inputText", () => {
  it("is empty on <row> (every row)", () => eachRow([
    ["a bare prompt", drawn(["❯\u00a0"])],
    ["a suggestion with the cursor on it", drawn(["❯\u00a0\x1b[7mr\x1b[0m\x1b[38;5;240mun the tests\x1b[39m"])],
    ["a suggestion without the cursor, dark theme", drawn(["❯\u00a0\x1b[38;5;248mrun the tests\x1b[39m"])],
    ["a truecolor grey suggestion", drawn(["❯\u00a0\x1b[38;2;168;168;168mrun the tests\x1b[39m"])],
    ["an ansi grey suggestion", drawn(["❯\u00a0\x1b[90mrun the tests\x1b[39m"])],
    ["a dim and white suggestion", drawn(["❯\u00a0\x1b[2m\x1b[37mrun the tests\x1b[0m"])],
    ["a placeholder whose dim run holds the newline", [TOP, '\x1b[39m❯\u00a0\x1b[7mT\x1b[0;2mry "fix it"', `\x1b[0m${BOTTOM}`].join("\n")],
  ], (_name, screen) => {
    expect(inputText(screen)).toBe("");
  }));

  it("is the draft for <row> (every row)", () => eachRow([
    ["the cursor on its first character", drawn(["❯\u00a0\x1b[7mh\x1b[0malf a sentence"]), ["half a sentence"]],
    ["several lines, one wrapped", drawn(["❯ first line that is long enough", "  to wrap", "  second"]), ["first line", "to wrap", "second"]],
    ["a draft that starts with a new line", drawn(["❯", "  below"]), ["below"]],
    ["a command with its grey hint", drawn(["❯ \x1b[38;5;153m/model\x1b[39m \x1b[38;5;240m[model]\x1b[39m"]), ["/model"]],
    ["a paste marker in grey", drawn(["❯ \x1b[38;5;246m[Pasted text #1 +60 lines]\x1b[39m"]), ["[Pasted text #1"]],
    ["an image marker in grey", drawn(["❯ \x1b[38;5;246m[Image #1]\x1b[39m"]), ["[Image #1]"]],
    ["text typed in pure white", drawn(["❯ \x1b[38;2;255;255;255mwhite words\x1b[39m"]), ["white words"]],
    ["text typed in pure black", drawn(["❯ \x1b[38;2;0;0;0mblack words\x1b[39m"]), ["black words"]],
    ["a box whose conversation quotes a marker", drawn(["❯ hi"], [marker("↑ 3 more")]), ["hi"]],
  ], (_name, screen, words) => {
    for (const word of words) expect(inputText(screen)).toContain(word);
  }));

  it("cannot read <row> (every row)", () => eachRow([
    ["a permission dialog", permission],
    ["shell mode", drawn(["! ls"])],
    ["a draft holding a pasted box", drawn(["❯ look", `  ${RULE}`, "  ❯", `  ${RULE}`])],
    ["a box scrolled up", [...older, marker("↑ 21 more"), "  the end of a draft", BOTTOM].join("\n")],
    ["a box scrolled down", [...older, TOP, "❯ the start of a draft", marker("↓ 11 more")].join("\n")],
    ["a prompt from the history", [...older, marker("History 2/2"), "❯ an old prompt", BOTTOM].join("\n")],
  ], (_name, screen) => {
    expect(inputText(screen)).toBeNull();
  }));
});
