// What a Codex pane shows, for the states its rollout cannot prove. Versions and shapes recorded in
// fixtures/screens; anything unrecognised is unknown, and nothing is pasted into it.
import { inputText } from "./dialogScreen";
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

export function agentScreen(rawPaneText: string): AgentScreen {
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
