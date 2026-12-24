import { isComposerCommand, type SlashCommand } from "../../server/src/slashCommands";
import type { AgentProvider } from "../../server/src/types";

// The command token a draft starts with, when what follows is nothing or a space.
const TOKEN: RegExp = /^\/[\w-]*(?=\s|$)/;

// Only while the caret is in that first token, so a path or a sentence never opens the list.
export function slashMatches(draft: string, commands: readonly SlashCommand[], caret: number = draft.length): SlashCommand[] {
  const token: string | undefined = TOKEN.exec(draft)?.[0];
  return token !== undefined && caret <= token.length ? commands.filter((command) => command.name.startsWith(token)) : [];
}

// What followed the token stays, one space after the name, and the caret goes after that space.
export function completeCommand(draft: string, name: string): { text: string; caret: number } {
  return { text: `${name} ${draft.replace(TOKEN, "").replace(/^ +/, "")}`, caret: name.length + 1 };
}

// What is sent for a composer command: the transcript rebuilds it as name, one space, arguments.
export function normalizeCommand(provider: AgentProvider, draft: string): string {
  const [, name, args] = /^\s*(\/[\w-]+)(?:[ \t]+(.*?))?\s*$/.exec(draft) ?? [];
  if (name === undefined || !isComposerCommand(provider, name)) return draft;
  return args ? `${name} ${args}` : name;
}
