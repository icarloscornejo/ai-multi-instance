import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

// Only the types Claude Code turns into an image attachment when it sees the file's path
// (its own check is /\.(png|jpe?g|gif|webp)$/), so the extension decides whether a pasted
// path becomes [Image #N] or stays plain text.
export const PASTED_IMAGE_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

export const PASTED_IMAGE_DIRECTORY: string = path.resolve(import.meta.dirname, "../../data/pasted-images");

// The only names savePastedImage gives out: a UUID and a known extension.
export const PASTED_IMAGE_NAME: RegExp = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|gif|webp)$/;

// The type the bytes themselves say they are; the declared one is only what the client claims.
export function sniffImageType(bytes: Buffer): string | undefined {
  const ascii = (start: number, end: number): string => bytes.toString("latin1", start, end);
  if (ascii(0, 8) === "\x89PNG\r\n\x1a\n") return "image/png";
  if (ascii(0, 3) === "\xff\xd8\xff") return "image/jpeg";
  if (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a") return "image/gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return undefined;
}

// The saved image of that name, or nothing: a name is never a path, and a link is not followed.
export async function resolvePastedImage(name: string, directory: string = PASTED_IMAGE_DIRECTORY): Promise<string | undefined> {
  if (!PASTED_IMAGE_NAME.test(name)) return undefined;
  const filePath: string = path.join(directory, name);
  try {
    return (await fs.lstat(filePath)).isFile() ? filePath : undefined;
  } catch (error) {
    if (isMissingFileError(error)) return undefined;
    throw error;
  }
}

// Claude Code has already read the image by the time a later paste could clear it, so old
// files are dead weight.
const PASTED_IMAGE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function isMissingFileError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

// Best-effort: it runs inside a request that must succeed even if the cleanup cannot. Two
// pastes at once can both pick the same expired file, so a file that vanished between the
// readdir and the unlink is expected, not a failure.
// ponytail: by age only, no cap on total size. Switch to a size limit if this folder ever grows.
async function removeExpiredImages(directory: string): Promise<void> {
  const cutoffMs: number = Date.now() - PASTED_IMAGE_MAX_AGE_MS;
  try {
    for (const fileName of await fs.readdir(directory)) {
      const filePath: string = path.join(directory, fileName);
      try {
        const fileStats = await fs.stat(filePath);
        if (fileStats.mtimeMs < cutoffMs) {
          await fs.unlink(filePath);
        }
      } catch (error) {
        if (!isMissingFileError(error)) {
          throw error;
        }
      }
    }
  } catch (error) {
    console.warn("[pasted-images] could not clean up old images:", error instanceof Error ? error.message : error);
  }
}

// The file name is always a fresh UUID: nothing the client sends reaches the path, so there is
// nothing to traverse. Returns the absolute path of the saved file.
export async function savePastedImage(imageBytes: Buffer, contentType: string, directory: string): Promise<string> {
  const extension: string | undefined = PASTED_IMAGE_EXTENSIONS[contentType];
  if (extension === undefined) {
    throw new Error(`Unsupported pasted image type: ${contentType}`);
  }
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  // A folder from before is tightened too.
  await fs.chmod(directory, 0o700);
  await removeExpiredImages(directory);
  const filePath: string = path.join(directory, `${randomUUID()}.${extension}`);
  await fs.writeFile(filePath, imageBytes, { mode: 0o600 });
  return filePath;
}
