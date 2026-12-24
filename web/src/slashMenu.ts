import type { SlashCommand } from "../../server/src/slashCommands";

// The command token a draft starts with, when what follows is nothing or a space.
const TOKEN: RegExp = /^\/[\w.:-]*(?=\s|$)/;

// Only while the caret is in that first token, so a path or a sentence never opens the list.
export function slashMatches(draft: string, commands: readonly SlashCommand[], caret: number = draft.length): SlashCommand[] {
  const token: string | undefined = TOKEN.exec(draft)?.[0];
  return token !== undefined && caret <= token.length ? commands.filter((command) => command.name.startsWith(token)) : [];
}

// What followed the token stays, one space after the name, and the caret goes after that space.
export function completeCommand(draft: string, name: string): { text: string; caret: number } {
  return { text: `${name} ${draft.replace(TOKEN, "").replace(/^ +/, "")}`, caret: name.length + 1 };
}

// What is sent for a command: the transcript rebuilds it as name, one space, arguments.
export function normalizeCommand(draft: string): string {
  const [, name, args] = /^\s*(\/[\w][\w.:-]*)(?:[ \t]+(.*?))?\s*$/.exec(draft) ?? [];
  if (name === undefined) return draft;
  return args ? `${name} ${args}` : name;
}
