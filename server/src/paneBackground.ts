import { inputRows } from "./restartCommand";
import { capturePane, getOriginalPaneId } from "./tmux";
import type { InstanceRecord } from "./types";

// What the agent's footer shows while it is idle with work still running. Add new wordings here.
export const BACKGROUND_FOOTERS: readonly RegExp[] = [
  /·\s*\d+ (?:shells?|monitors?)\b/,
  /\b\d+ background (?:tasks?|shells?)\b/,
  // A background subagent leaves only this; "↓ to resume subagent" means none is running.
  /↓ to manage\b/,
];

// Only the footer, so conversation text quoting it does not count. Under an input box it ends at the
// first blank line: an agent panel can follow, whose rows hold free text. With no box, the footer
// and the border above it.
const FOOTER_LINES = 3;

export function hasBackgroundFooter(paneText: string): boolean {
  const lines: string[] = paneText.split("\n");
  const box = inputRows(paneText);
  let footer: string[];
  if (box === null) footer = lines.filter((line) => line.trim() !== "").slice(-FOOTER_LINES);
  else {
    const under: string[] = lines.slice(box.to + 1);
    const blank: number = under.findIndex((line) => line.trim() === "");
    footer = blank < 0 ? under : under.slice(0, blank);
  }
  return footer.some((line) => BACKGROUND_FOOTERS.some((pattern) => pattern.test(line)));
}

// The agent's own pane, so a split next to it is never read. The text goes no further than this.
export async function readPaneBackground(instance: InstanceRecord): Promise<boolean> {
  return hasBackgroundFooter(await capturePane(await getOriginalPaneId(instance.tmuxSession), 0));
}
