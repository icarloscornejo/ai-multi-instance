import { capturePane, getOriginalPaneId } from "./tmux";
import type { InstanceRecord } from "./types";

// What the agent's footer shows while it is idle with work still running. Add new wordings here.
export const BACKGROUND_FOOTERS: readonly RegExp[] = [
  /·\s*\d+ (?:shells?|monitors?)\b/,
  /\b\d+ background (?:tasks?|shells?)\b/,
];

// Only the footer and the border above it, so conversation text quoting a footer does not count:
// the input box takes the lines right over these.
const FOOTER_LINES = 3;

export function hasBackgroundFooter(paneText: string): boolean {
  const footer: string[] = paneText.split("\n").filter((line) => line.trim() !== "").slice(-FOOTER_LINES);
  return footer.some((line) => BACKGROUND_FOOTERS.some((pattern) => pattern.test(line)));
}

// The agent's own pane, so a split next to it is never read. The text goes no further than this.
export async function readPaneBackground(instance: InstanceRecord): Promise<boolean> {
  return hasBackgroundFooter(await capturePane(await getOriginalPaneId(instance.tmuxSession), 0));
}
