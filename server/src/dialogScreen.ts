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

// The text of these rows as typed, ghost text taken out. A marker stands for something the person
// pasted, whatever colour it is drawn in.
function typedRows(rawPaneText: string, from: number, to: number): string {
  return rawPaneText
    .replace(GHOST_TEXT, (ghost) => (MARKER.test(ghost) ? ghost : ghost.replace(/[^\n]/g, "")))
    .replace(ANSI, "")
    .split("\n")
    .slice(from, to)
    .map((row) => row.trimEnd())
    .join("\n");
}

// Codex draws its input between the last two rules, with only its footer below.
const CODEX_RULE = /^─{10,}\s*$/;
const CODEX_FOOTER_ROWS = 6;

function codexInput(rawPaneText: string): string | null {
  const rows: string[] = rawPaneText.replace(ANSI, "").split("\n");
  const rules: number[] = rows.flatMap((row, index) => (CODEX_RULE.test(row) ? [index] : []));
  const [top, bottom] = rules.slice(-2);
  if (bottom === undefined || rows.slice(bottom + 1).filter((row) => row.trim() !== "").length > CODEX_FOOTER_ROWS) return null;
  if (!rows[top + 1]?.startsWith("›")) return null;
  const typed: string = typedRows(rawPaneText, top + 1, bottom);
  return /^›\s*$/.test(typed) ? "" : typed;
}

// The agents other than Claude whose screen MI reads.
export type ScreenProvider = "codex" | "gemini";

// agy draws ">" between the last two rules. A dialog under them says how to navigate it.
const GEMINI_PLACEHOLDER = /\x1b\[38;5;241m[^\x1b]*/g;

function geminiInput(rawPaneText: string): string | null {
  const rows: string[] = rawPaneText.replace(ANSI, "").split("\n");
  const rules: number[] = rows.flatMap((row, index) => (CODEX_RULE.test(row) ? [index] : []));
  const [top, bottom] = rules.slice(-2);
  if (bottom === undefined || rows.slice(bottom + 1).some((row) => /Navigate/.test(row))) return null;
  if (!rows[top + 1]?.startsWith(">")) return null;
  const typed: string = typedRows(rawPaneText.replace(GEMINI_PLACEHOLDER, ""), top + 1, bottom);
  return /^>\s*$/.test(typed) ? "" : typed;
}

// What the input box holds: "" when nothing was typed, null when the screen cannot say for certain.
// Takes a capture with its escape sequences, the only way to tell ghost text from a draft.
// No provider means Claude.
export function inputText(rawPaneText: string, provider?: ScreenProvider): string | null {
  if (provider === "codex") return codexInput(rawPaneText);
  if (provider === "gemini") return geminiInput(rawPaneText);
  // Structure is read with the grey text still there, since rules are grey too. Both have the same rows.
  const plain: string = rawPaneText.replace(ANSI, "");
  const box = claudeScreen(plain) === "input" ? inputRows(plain) : null;
  if (box === null) return null;
  const rows: string[] = plain.split("\n");
  // Column 0: a draft can hold a pasted box, whose prompt is indented. And to the end of the screen: a
  // border marked as partial is not seen as a rule, so the box found would be an older one above it.
  if (!/^[❯>]/.test(rows[box.from]) || rows.slice(box.from).some((row) => PARTIAL_BOX.test(row))) return null;
  const typed: string = typedRows(rawPaneText, box.from, box.to);
  return /^[❯>]\s*$/.test(typed) ? "" : typed;
}

export function isInputReady(rawPaneText: string, provider?: ScreenProvider): boolean {
  return inputText(rawPaneText, provider) === "";
}
