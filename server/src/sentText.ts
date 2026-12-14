// What the person sent, out of how the transcript records it. Shared by the server's receipts and
// the web's outbox. Claude Code writes a message with images as "[Image #1] [Image #2] text", and
// the transcript reader adds one "[Image]" line per image block.
const LEADING_MARKERS = /^(\s*\[Image #\d+\])+/;

// undefined: the record does not carry exactly that many images, so it is not this message.
export function sentText(eventText: string, imageCount: number): string | undefined {
  if (imageCount === 0) return eventText.trim();
  const lines: string[] = eventText.split("\n");
  const rest: string = lines.filter((line) => line !== "[Image]").join("\n").trim();
  const markers: number = LEADING_MARKERS.exec(rest)?.[0].match(/\[Image #/g)?.length ?? 0;
  const blocks: number = lines.filter((line) => line === "[Image]").length;
  if (markers !== imageCount || blocks !== imageCount) return undefined;
  return rest.replace(LEADING_MARKERS, "").trim();
}
