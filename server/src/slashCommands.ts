// The slash commands the composer offers, per provider. Shared with the web. Claude Code 2.1.347.
import type { AgentProvider } from "./types";

export interface SlashCommand {
  name: string;
  description: string;
  // "composer": verified to run as an ordinary turn that the thread shows. Everything else changes
  // the session, opens a dialog or prints only on screen, so it is typed in Terminal.
  runs: "composer" | "terminal";
}

export const SLASH_COMMANDS: Partial<Record<AgentProvider, SlashCommand[]>> = {
  claude: [
    { name: "/code-review", description: "Review the current diff for bugs", runs: "composer" },
    { name: "/security-review", description: "Security review of the pending changes", runs: "composer" },
    { name: "/clear", description: "Start a new conversation", runs: "terminal" },
    { name: "/compact", description: "Summarize the conversation to free context", runs: "terminal" },
    { name: "/config", description: "Open settings", runs: "terminal" },
    { name: "/context", description: "Show what fills the context", runs: "terminal" },
    { name: "/cost", description: "Show usage and cost", runs: "terminal" },
    { name: "/model", description: "Change the model", runs: "terminal" },
    { name: "/permissions", description: "Change tool permissions", runs: "terminal" },
    { name: "/resume", description: "Open another conversation", runs: "terminal" },
  ],
};

// The name alone, or the name, one space and arguments on the same line.
export function isComposerCommand(provider: AgentProvider, text: string): boolean {
  const name: string | undefined = /^(\/[\w-]+)(?: \S.*)?$/.exec(text)?.[1];
  return SLASH_COMMANDS[provider]?.some((command) => command.runs === "composer" && command.name === name) ?? false;
}
