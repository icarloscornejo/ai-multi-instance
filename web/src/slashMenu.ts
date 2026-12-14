import type { SlashCommand } from "../../server/src/slashCommands";

// Only while the draft is one command being typed, so a path or a sentence never opens the list.
export function slashMatches(draft: string, commands: readonly SlashCommand[]): SlashCommand[] {
  return /^\/[\w-]*$/.test(draft) ? commands.filter((command) => command.name.startsWith(draft)) : [];
}
