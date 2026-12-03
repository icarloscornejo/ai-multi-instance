import { promises as fs } from "node:fs";
import path from "node:path";
import { snapshotDirectory } from "./liveStatus";

// The hook script has the same default marker and reads the same delivery.json.
const DEFAULT_MARKER = "^DONE [A-Z][A-Z0-9]+-[0-9]+ [0-9a-f]{7,40}$";
const DEFAULT_FILES = ".doer/tickets/*/to-orchestrator.md";
const KEY_PATTERN = /^[A-Z][A-Z0-9]+-[0-9]+$/;
const SHA_PATTERN = /^[0-9a-f]{7,40}$/;
// The marker is the last line, so a long file is only read from its end.
const TAIL_BYTES = 4096;

export interface Delivery {
  key: string;
  sha: string;
  deliveredAt: string;
}

// Key and sha are the last two words of a marker line; nothing else of it is ever kept.
export function parseDelivery(key: unknown, sha: unknown, deliveredAt: unknown): Delivery | null {
  if (typeof key !== "string" || !KEY_PATTERN.test(key)) return null;
  if (typeof sha !== "string" || !SHA_PATTERN.test(sha)) return null;
  if (typeof deliveredAt !== "string" || Number.isNaN(Date.parse(deliveredAt))) return null;
  return { key, sha, deliveredAt };
}

// Optional {marker, files}. Anything unusable falls back to its default.
async function readConfig(directory: string): Promise<{ marker: RegExp; files: string[] }> {
  let marker: RegExp = new RegExp(DEFAULT_MARKER);
  let files: string = DEFAULT_FILES;
  try {
    const raw = JSON.parse(await fs.readFile(path.join(directory, "delivery.json"), "utf8")) as Record<string, unknown>;
    if (typeof raw.files === "string" && !path.isAbsolute(raw.files) && !raw.files.split("/").includes("..")) files = raw.files;
    if (typeof raw.marker === "string") marker = new RegExp(raw.marker);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error(`[server] ignoring delivery.json: ${(error as Error).name}`);
    }
  }
  return { marker, files: files.split("/") };
}

// "*" inside one path segment only, which covers a folder per ticket.
async function expand(root: string, segments: string[]): Promise<string[]> {
  const [segment, ...rest] = segments;
  if (segment === undefined) return [root];
  let names: string[] = [segment];
  if (segment.includes("*")) {
    const pattern = new RegExp(`^${segment.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
    names = (await fs.readdir(root).catch(() => [])).filter((name) => pattern.test(name));
  }
  return (await Promise.all(names.map((name) => expand(path.join(root, name), rest)))).flat();
}

async function lastLine(file: string, size: number): Promise<string> {
  const handle = await fs.open(file, "r");
  try {
    const length: number = Math.min(size, TAIL_BYTES);
    const { buffer } = await handle.read(Buffer.alloc(length), 0, length, size - length);
    return buffer.toString("utf8").trimEnd().split("\n").at(-1) ?? "";
  } finally {
    await handle.close();
  }
}

// A delivery is a marker as the last line of a file touched since sinceMs: an older one belongs
// to an earlier turn.
export async function readDeliveryFile(
  root: string,
  sinceMs: number,
  configDirectory: string = snapshotDirectory()
): Promise<Delivery | null> {
  const { marker, files } = await readConfig(configDirectory);
  for (const file of await expand(root, files)) {
    const stats = await fs.stat(file).catch(() => null);
    if (stats === null || !stats.isFile() || stats.mtimeMs < sinceMs) continue;
    const line: string = (await lastLine(file, stats.size)).trimEnd();
    if (!marker.test(line)) continue;
    const [key, sha] = line.split(/\s+/).slice(-2);
    const delivery: Delivery | null = parseDelivery(key, sha, stats.mtime.toISOString());
    if (delivery !== null) return delivery;
  }
  return null;
}
