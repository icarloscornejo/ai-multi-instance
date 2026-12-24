// What the agent's pane shows when no hook can say it: a dialog before the first report (folder
// trust, onboarding), or an input box that is ready for a paste.
import { claudeScreen, inputRows } from "./restartCommand";

const MAX_TITLE = 200;
// Kept apart from claudeScreen: these dialogs have no numbered option to answer.
const UNNUMBERED_DIALOG = /enter to confirm|choose the text style/i;
const RULE = /^[\s─━╭╮╰╯│]*$/;
const DIALOG_LINES = 15;
// A placeholder or a suggested next prompt, its first cell in reverse video when the cursor sits on
// it: dim, or grey (256 colours, truecolor or ansi, by theme). None of it was typed. Never pure black
// or white, which a theme could type in.
const GHOST_TEXT =
  /(?:\x1b\[7m.)?(?:\x1b\[0m)?\x1b\[(?:(?:0;)?2m(?:\x1b\[[\d;]+m)?|(?:90|38;5;2(?:3[2-9]|4\d|5[0-5])|38;2;(?!(?:0|255);)(\d+);\1;\1)m)[^\x1b]*/g;
// The border of a draft taller than the box ("↓ 38 more") or of a prompt picked from the history.
const PARTIAL_BOX = /^─+ (?:[↑↓] \d+ more|History \d+\/\d+) ─/;
const MARKER = /\[(?:Image|Pasted text) #\d/;
const ANSI = /\x1b\[[0-9;]*m/g;

// The first line of the dialog on screen, or null when there is none.
export function dialogTitle(paneText: string): string | null {
  const kind = claudeScreen(paneText);
  // Only the bottom of the screen: a conversation can quote the same words further up.
  const bottom: string = paneText.split("\n").filter((line) => line.trim() !== "").slice(-DIALOG_LINES).join("\n");
  if (kind === "input" || (kind === "unknown" && !UNNUMBERED_DIALOG.test(bottom))) return null;
  const lines: string[] = paneText.split("\n").map((line) => line.trimEnd());
  // A dialog drawn under the conversation starts after the last rule; one that fills the screen has none.
  let start = 0;
  lines.forEach((line, index) => {
    if (line.includes("────") && lines.slice(index + 1).some((later) => !RULE.test(later))) start = index + 1;
  });
  const title: string | undefined = lines.slice(start).find((line) => !RULE.test(line));
  return title === undefined ? null : title.trim().slice(0, MAX_TITLE);
}

// What the input box holds: "" when nothing was typed, null when the screen cannot say for certain.
// Takes a capture with its escape sequences, the only way to tell ghost text from a draft.
export function inputText(rawPaneText: string): string | null {
  // Structure is read with the grey text still there, since rules are grey too. Both have the same rows.
  const plain: string = rawPaneText.replace(ANSI, "");
  const box = claudeScreen(plain) === "input" ? inputRows(plain) : null;
  if (box === null) return null;
  const rows: string[] = plain.split("\n");
  // Column 0: a draft can hold a pasted box, whose prompt is indented. And to the end of the screen: a
  // border marked as partial is not seen as a rule, so the box found would be an older one above it.
  if (!/^[❯>]/.test(rows[box.from]) || rows.slice(box.from).some((row) => PARTIAL_BOX.test(row))) return null;
  const typed: string = rawPaneText
    // A marker stands for something the person pasted, whatever colour it is drawn in.
    .replace(GHOST_TEXT, (ghost) => (MARKER.test(ghost) ? ghost : ghost.replace(/[^\n]/g, "")))
    .replace(ANSI, "")
    .split("\n")
    .slice(box.from, box.to)
    .map((row) => row.trimEnd())
    .join("\n");
  return /^[❯>]\s*$/.test(typed) ? "" : typed;
}

export function isInputReady(rawPaneText: string): boolean {
  return inputText(rawPaneText) === "";
}
