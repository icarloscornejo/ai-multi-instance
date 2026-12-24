// What a Codex or agy pane shows, for the states its own reports cannot prove. Shapes recorded in
// fixtures/screens; anything unrecognised is unknown, and nothing is pasted into it.
import { inputText, type ScreenProvider } from "./dialogScreen";
import { capturePane, getOriginalPaneId } from "./tmux";
import type { InstanceRecord } from "./types";

export interface AgentScreen {
  kind: "limited" | "waiting" | "blocked_by_dialog" | "working" | "input" | "unknown";
  // Only on blocked_by_dialog.
  title?: string;
}

const ANSI = /\x1b\[[0-9;]*m/g;
// A sent prompt, and also the input box; a numbered option of a dialog is neither.
const PROMPT = /^› (?!\d+\.)/;
const OPTION = /^\s*› \d+\. /;
// Codex's own notice line, never the words inside an answer.
const LIMIT = /^■ .*(usage limit|rate limit)/i;
// The spinner line, or the footer under the input.
// The header's words change during a turn (a reasoning summary, a wait); its timer does not.
const WORKING = /^[•◦] .+\((?:\d+[hm] )*\d+s • esc to interrupt\)|^← .*esc to interrupt$/;
const ASKS = /would you like|allow |approve|permission|do you want/i;
const RULE = /^─{10,}$/;

// The visible screen with its escapes: the only way to tell Codex's placeholder from a draft.
export async function readRawScreen(instance: InstanceRecord): Promise<string> {
  return capturePane(await getOriginalPaneId(instance.tmuxSession), 0, true);
}

// The visible screen as plain text, what Claude's rules read. It stays in the server.
export async function readScreen(instance: InstanceRecord): Promise<string> {
  return capturePane(await getOriginalPaneId(instance.tmuxSession), 0);
}

// agy: its own notice line, its limit dialog, and the dialogs that ask something of the person.
const GEMINI_PROMPT = /^> (?!\d+\.|Yes\b)/;
const GEMINI_LIMIT = /^⚠ .*(quota|usage|rate) limit/i;
const GEMINI_ASKS = /requesting permission|run this command\?|question \d+\/\d+/i;
const GEMINI_WORKING = /^(esc to cancel\b|[\u2800-\u28ff] )/;

function geminiScreen(rawPaneText: string): AgentScreen {
  const lines: string[] = rawPaneText.replace(ANSI, "").split("\n").map((line) => line.trimEnd());
  const filled: string[] = lines.filter((line) => line !== "");
  const tail: string[] = filled.slice(-20);
  const typed: string | null = inputText(rawPaneText, "gemini");
  const rules: number[] = lines.flatMap((line, index) => (RULE.test(line) ? [index] : []));
  const above: string[] = lines.slice(0, typed === null ? lines.length : (rules.at(-2) as number));
  // With the input box up no dialog option is on screen, so "1. ..." or "Yes, ..." is a prompt that was sent.
  const prompt: RegExp = typed === null ? GEMINI_PROMPT : /^> /;
  const lastPrompt: number = above.reduce((last, line, index) => (prompt.test(line) ? index : last), -1);
  if (above.slice(lastPrompt + 1).some((line) => GEMINI_LIMIT.test(line))) return { kind: "limited" };
  if (typed === null && tail.some((line) => /↑\/↓ Navigate/.test(line))) {
    if (tail.some((line) => /quota limit reached/i.test(line))) return { kind: "limited" };
    if (tail.some((line) => GEMINI_ASKS.test(line))) return { kind: "waiting" };
    const title: string = tail.find((line) => line.includes("?")) ?? tail[0];
    return { kind: "blocked_by_dialog", title: title.trim().slice(0, 200) };
  }
  if (filled.slice(-12).some((line) => GEMINI_WORKING.test(line.trim()))) return { kind: "working" };
  return { kind: typed === "" ? "input" : "unknown" };
}

export function agentScreen(rawPaneText: string, provider: ScreenProvider = "codex"): AgentScreen {
  if (provider === "gemini") return geminiScreen(rawPaneText);
  const lines: string[] = rawPaneText.replace(ANSI, "").split("\n").map((line) => line.trimEnd());
  const filled: string[] = lines.filter((line) => line !== "");
  const typed: string | null = inputText(rawPaneText, "codex");
  // The input box sits between the last two rules; what it holds is not a sent prompt.
  const rules: number[] = lines.flatMap((line, index) => (RULE.test(line) ? [index] : []));
  const end: number = typed === null ? lines.length : (rules.at(-2) as number);
  const above: string[] = lines.slice(0, end);
  const lastPrompt: number = above.reduce((last, line, index) => (PROMPT.test(line) ? index : last), -1);
  if (above.slice(lastPrompt + 1).some((line) => LIMIT.test(line))) return { kind: "limited" };

  if (typed === null && filled.slice(-15).some((line) => OPTION.test(line))) {
    const question: string = filled.slice(-15).join(" ");
    if (ASKS.test(question) && !/trust this folder/i.test(question)) return { kind: "waiting" };
    const title: string = lines.slice((rules.at(-1) ?? -1) + 1).find((line) => line !== "") ?? filled[0];
    return { kind: "blocked_by_dialog", title: title.trim().slice(0, 200) };
  }
  if (filled.slice(-12).some((line) => WORKING.test(line.trim()))) return { kind: "working" };
  return { kind: typed === "" ? "input" : "unknown" };
}
