// What the agent's pane shows when no hook can say it: a dialog before the first report (folder
// trust, onboarding), or an input box that is ready for a paste.
import { claudeScreen, isPromptEmpty } from "./restartCommand";

const MAX_TITLE = 200;
// Kept apart from claudeScreen: these dialogs have no numbered option to answer.
const UNNUMBERED_DIALOG = /enter to confirm|choose the text style/i;
const RULE = /^[\s─━╭╮╰╯│]*$/;
// What a new session shows in its empty prompt.
const PLACEHOLDER = /^\s*[❯>]\s*Try "[^"]*"\s*$/m;

// The first line of the dialog on screen, or null when there is none.
export function dialogTitle(paneText: string): string | null {
  const kind = claudeScreen(paneText);
  if (kind === "input" || (kind === "unknown" && !UNNUMBERED_DIALOG.test(paneText))) return null;
  const lines: string[] = paneText.split("\n").map((line) => line.trimEnd());
  // A dialog drawn under the conversation starts after the last rule; one that fills the screen has none.
  let start = 0;
  lines.forEach((line, index) => {
    if (line.includes("────") && lines.slice(index + 1).some((later) => !RULE.test(later))) start = index + 1;
  });
  const title: string | undefined = lines.slice(start).find((line) => !RULE.test(line));
  return title === undefined ? null : title.trim().slice(0, MAX_TITLE);
}

export function isInputReady(paneText: string): boolean {
  return claudeScreen(paneText) === "input" && (isPromptEmpty(paneText) || PLACEHOLDER.test(paneText));
}
