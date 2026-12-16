// What the agent's pane shows when no hook can say it: a dialog before the first report (folder
// trust, onboarding), or an input box that is ready for a paste.
import { claudeScreen, isPromptEmpty } from "./restartCommand";

const MAX_TITLE = 200;
// Kept apart from claudeScreen: these dialogs have no numbered option to answer.
const UNNUMBERED_DIALOG = /enter to confirm|choose the text style/i;
const RULE = /^[\s─━╭╮╰╯│]*$/;
const DIALOG_LINES = 15;
// A placeholder or a suggested next prompt: dim text, its first cell in reverse video when the
// cursor sits on it. None of it was typed.
const GHOST_TEXT = /(\x1b\[7m.\x1b\[0m)?\x1b\[2m[^\x1b]*/g;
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

// Takes a capture with its escape sequences, the only way to tell ghost text from a draft.
export function isInputReady(rawPaneText: string): boolean {
  const typed: string = rawPaneText.replace(GHOST_TEXT, "").replace(ANSI, "");
  return claudeScreen(typed) === "input" && isPromptEmpty(typed);
}
