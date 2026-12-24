// Which slash commands MI runs, and why it refuses the others. Shared with the web. Claude Code 2.1.357.
import type { AgentProvider } from "./types";

export interface SlashCommand {
  name: string;
  description: string;
  // "composer": runs from the box, opens no dialog. "panel": MI shows its choices and state itself.
  // "terminal": only typed in Terminal.
  runs: "composer" | "panel" | "terminal";
}

export const MODEL_CHOICES: readonly string[] = ["opus", "fable", "sonnet", "haiku"];

// What the four panels show. A `line` is exactly what choosing the row types.
export interface CommandPanel {
  conversationKey: string;
  present?: string;
  options?: { label: string; line: string; current?: boolean }[];
  facts?: { group: string; label: string; value: string; file: string }[];
}

// The only two lines of these commands MI types: neither opens the command's own picker.
export function panelChoice(text: string): { kind: "model"; alias: string } | { kind: "resume"; sessionId: string } | undefined {
  const model: string | undefined = /^\/config model=([a-z]+)$/.exec(text)?.[1];
  if (model !== undefined) return MODEL_CHOICES.includes(model) ? { kind: "model", alias: model } : undefined;
  const sessionId: string | undefined = /^\/resume ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(text)?.[1];
  return sessionId === undefined ? undefined : { kind: "resume", sessionId };
}

const panel = (name: string, description: string): SlashCommand => ({ name, description, runs: "panel" });
const terminal =(name: string, description: string): SlashCommand => ({ name, description, runs: "terminal" });
const composer = (name: string, description: string): SlashCommand => ({ name, description, runs: "composer" });

// The CLI's built-ins, plus the two bundled reviews. The session's own list is in claudeCommands.ts.
export const SLASH_COMMANDS: Partial<Record<AgentProvider, SlashCommand[]>> = {
  claude: [
    composer("/clear", "Start a new conversation"),
    composer("/code-review", "Review the current diff for bugs"),
    composer("/compact", "Summarize the conversation to free context"),
    composer("/context", "Show what fills the context"),
    composer("/security-review", "Security review of the pending changes"),
    terminal("/add-dir", "Add a working folder"),
    terminal("/agents", "Manage subagents"),
    panel("/config", "Show settings"),
    terminal("/cost", "Show usage and cost"),
    terminal("/doctor", "Check the installation"),
    terminal("/export", "Export the conversation"),
    terminal("/help", "Show help"),
    terminal("/hooks", "Manage hooks"),
    terminal("/ide", "Connect an editor"),
    terminal("/init", "Write a CLAUDE.md"),
    terminal("/login", "Sign in"),
    terminal("/logout", "Sign out"),
    terminal("/mcp", "Manage MCP servers"),
    terminal("/memory", "Edit memory files"),
    panel("/model", "Change the model"),
    panel("/permissions", "Show tool permissions"),
    terminal("/plugin", "Manage plugins"),
    panel("/resume", "Open another conversation"),
    terminal("/rewind", "Go back to an earlier point"),
    terminal("/status", "Show the session's status"),
    terminal("/theme", "Change the theme"),
    terminal("/usage", "Show usage"),
  ],
};

export const COMMAND_REFUSALS = {
  "shell-line": "Lines that start with ! run in the shell. Type them in the Terminal view.",
  "closes-agent": "This closes the agent. Do it in the Terminal view.",
  "terminal-command": "This command opens a dialog, or MI cannot confirm it in this session. Run it in the Terminal view.",
  "opens-list": "Send this command alone to choose here.",
} as const;

export type CommandRefusal = keyof typeof COMMAND_REFUSALS;

// The name of the row that carries what a local command printed.
export const COMMAND_OUTPUT: string = "Command output";

const SHELL: RegExp = /^\s*!/;
// Claude leaves on these bare words.
const CLOSING: RegExp = /^\s*(exit|quit|:q!?|:wq!?)\s*$/;
const CLOSERS: readonly string[] = ["/exit", "/quit"];

// The name alone, or the name, one space and arguments on the same line.
export function parseCommand(text: string): { name: string; args: string } | undefined {
  const found: RegExpExecArray | null = /^(\/[\w][\w.:-]*)(?: (\S.*))?$/.exec(text);
  return found === null ? undefined : { name: found[1], args: found[2] ?? "" };
}

// Why this text may not be typed, undefined for a message and for a command in `commands` that runs.
// Anything unknown is Terminal only: the CLI would complete a prefix into another command on Enter.
export function commandRefusal(text: string, commands: readonly SlashCommand[]): CommandRefusal | undefined {
  if (SHELL.test(text)) return "shell-line";
  if (CLOSING.test(text)) return "closes-agent";
  if (!text.startsWith("/")) return undefined;
  const name: string | undefined = parseCommand(text)?.name;
  if (name !== undefined && CLOSERS.includes(name)) return "closes-agent";
  const runs: SlashCommand["runs"] | undefined = commands.find((command) => command.name === name)?.runs;
  if (runs === "composer" || (runs === "panel" && panelChoice(text) !== undefined)) return undefined;
  return runs === "panel" ? "opens-list" : "terminal-command";
}
