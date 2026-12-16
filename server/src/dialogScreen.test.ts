import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dialogTitle, isInputReady } from "./dialogScreen";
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
  ], (_name, screen, ready) => {
    expect(isInputReady(screen)).toBe(ready);
  }));
});
