// Same types the server accepts (server/src/pastedImages.ts) and Claude Code reads as images.
const PASTABLE_IMAGE_TYPES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export const PASTABLE_IMAGE_ACCEPT: string = [...PASTABLE_IMAGE_TYPES].join(",");
// The server's own limits (server/src/routes.ts and conversationSend.ts).
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_IMAGES = 5;

// Why the file cannot be attached. The server checks the bytes again.
export function imageProblem(file: File, attached: number): string | undefined {
  if (!PASTABLE_IMAGE_TYPES.has(file.type)) return "Only png, jpeg, gif and webp images can be attached.";
  if (file.size === 0) return "That image is empty.";
  if (file.size > MAX_IMAGE_BYTES) return "An image can be 20 MB at most.";
  return attached >= MAX_IMAGES ? `A message can have ${MAX_IMAGES} images at most.` : undefined;
}

// The files a paste into the send box attaches. A copy in Finder also carries the file names as
// text; any other text means it is a paste of text (see pickPastedImage).
export function pastedFiles(files: File[], plainText: string): File[] {
  const names: string[] = plainText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return names.every((name) => files.some((file) => file.name === name)) ? files : [];
}

// Decides whether a paste is an image to upload or ordinary text for xterm.
//
// Copying cells or text in Numbers, Excel, Keynote or Word puts the text AND a picture of the
// selection on the clipboard, and the browser exposes both. That has to paste as text, so an
// image only wins when there is no text at all. Screenshots and "Copy image" carry none.
export function pickPastedImage(files: File[], plainText: string): File | null {
  if (plainText.trim() !== "") {
    return null;
  }
  return files.find((file: File) => PASTABLE_IMAGE_TYPES.has(file.type)) ?? null;
}
