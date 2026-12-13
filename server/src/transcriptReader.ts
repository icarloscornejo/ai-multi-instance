// Follows one JSONL transcript by byte offset and hands out its records without knowing what they
// mean (docs/mi-3.0/adr-002-transport-and-resources.md). It never reads the whole file, holds no
// descriptor between reads, and opens only a regular file under roots the server verified: the path
// never comes from a browser.
import { constants, promises as fs, type Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";
import type { ConversationEvent } from "./conversationContract";

export interface TranscriptLimits {
  // How far from the end a file is first read.
  tailBytes: number;
  chunkBytes: number;
  maxReadBytes: number;
  maxLineBytes: number;
  maxReadMs: number;
}

export const TRANSCRIPT_LIMITS: TranscriptLimits = {
  tailBytes: 2 * 1024 * 1024,
  chunkBytes: 256 * 1024,
  maxReadBytes: 2 * 1024 * 1024,
  maxLineBytes: 1024 * 1024,
  maxReadMs: 100,
};

// Bytes before the offset that are compared again: a file rewritten in place no longer matches them.
const WINDOW_BYTES = 64;
const NEWLINE = 0x0a;

// `offset` is where the line starts in the file.
export type TranscriptRecord =
  | { type: "record"; offset: number; value: Record<string, unknown> }
  | { type: "corrupt" | "oversized"; offset: number };

export type TranscriptUnavailable = "missing" | "symlink" | "not-regular-file" | "outside-roots" | "unreadable";

export type TranscriptRead =
  | {
      status: "ok";
      records: TranscriptRecord[];
      // Bytes are left: read again.
      more: boolean;
      // Content older than the first record was never read.
      skippedOlder: boolean;
      bytesRead: number;
      // The source is not the one read before: drop what came from it.
      resync?: "truncated" | "rotated" | "rewritten";
    }
  | { status: "unavailable"; reason: TranscriptUnavailable };

export interface TranscriptReader {
  read(): Promise<TranscriptRead>;
}

interface Position {
  dev: number;
  ino: number;
  offset: number;
  window: Buffer;
  // The unfinished line, never over maxLineBytes, and where it starts.
  carry: Buffer[];
  carried: number;
  lineStart: number;
  // Discarding up to the next newline: the fragment the tail started in, or a line already marked.
  discarding: boolean;
  skippedOlder: boolean;
}

class Refused {
  constructor(readonly reason: TranscriptUnavailable) {}
}

function isInside(root: string, file: string): boolean {
  const relative: string = path.relative(root, file);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function openVerified(file: string, roots: readonly string[]): Promise<{ handle: FileHandle; stats: Stats }> {
  if (!path.isAbsolute(file)) throw new Refused("outside-roots");
  const link: Stats = await fs.lstat(file);
  if (link.isSymbolicLink()) throw new Refused("symlink");
  if (!link.isFile()) throw new Refused("not-regular-file");
  const real: string = await fs.realpath(file);
  const realRoots: string[] = await Promise.all(roots.map((root) => fs.realpath(root).catch(() => "")));
  if (!realRoots.some((root) => root !== "" && isInside(root, real))) throw new Refused("outside-roots");
  // NONBLOCK: a pipe swapped in after the checks must not hang the open.
  const handle: FileHandle = await fs.open(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stats: Stats = await handle.stat();
    if (!stats.isFile()) throw new Refused("not-regular-file");
    return { handle, stats };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function readAt(handle: FileHandle, offset: number, length: number): Promise<Buffer> {
  const buffer: Buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, offset);
  return buffer.subarray(0, bytesRead);
}

function parseLine(bytes: Buffer, offset: number, records: TranscriptRecord[]): void {
  const text: string = bytes.toString("utf8").replace(/\r$/, "");
  if (text.trim() === "") return;
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      records.push({ type: "record", offset, value: value as Record<string, unknown> });
      return;
    }
  } catch {
    // Falls through to the marker.
  }
  records.push({ type: "corrupt", offset });
}

// Lines are split on the newline byte, so a character cut between chunks is only decoded once whole.
function takeChunk(position: Position, chunk: Buffer, maxLineBytes: number, records: TranscriptRecord[]): void {
  let from = 0;
  while (from < chunk.length) {
    const newline: number = chunk.indexOf(NEWLINE, from);
    const piece: Buffer = chunk.subarray(from, newline < 0 ? chunk.length : newline);
    if (!position.discarding) {
      if (position.carried + piece.length > maxLineBytes) {
        records.push({ type: "oversized", offset: position.lineStart });
        position.discarding = true;
        position.carry = [];
        position.carried = 0;
      } else if (newline < 0) {
        // Copied, so the whole chunk is not kept alive.
        position.carry.push(Buffer.from(piece));
        position.carried += piece.length;
      } else {
        parseLine(Buffer.concat([...position.carry, piece]), position.lineStart, records);
      }
    }
    if (newline < 0) return;
    from = newline + 1;
    position.lineStart = position.offset + from;
    position.discarding = false;
    position.carry = [];
    position.carried = 0;
  }
}

export function createTranscriptReader(
  file: string,
  roots: readonly string[],
  limits: Partial<TranscriptLimits> = {},
  now: () => number = Date.now
): TranscriptReader {
  const { tailBytes, chunkBytes, maxReadBytes, maxLineBytes, maxReadMs } = { ...TRANSCRIPT_LIMITS, ...limits };
  let held: Position | null = null;
  // Reads are chained: two at once would hand out the same bytes twice.
  let queue: Promise<unknown> = Promise.resolve();

  async function readFrom(handle: FileHandle, stats: Stats): Promise<TranscriptRead> {
    let bytesRead = 0;
    let resync: "truncated" | "rotated" | "rewritten" | undefined;
    if (held !== null) {
      if (stats.dev !== held.dev || stats.ino !== held.ino) resync = "rotated";
      else if (stats.size < held.offset) resync = "truncated";
      else if (held.window.length > 0) {
        const window: Buffer = await readAt(handle, held.offset - held.window.length, held.window.length);
        bytesRead += window.length;
        if (!window.equals(held.window)) resync = "rewritten";
      }
    }
    let budget: number = maxReadBytes;
    let position: Position;
    if (held === null || resync !== undefined) {
      // One byte before the tail, so a tail that starts on a line boundary keeps that line.
      const start: number = stats.size > tailBytes ? stats.size - tailBytes - 1 : 0;
      if (start > 0) budget += 1;
      position = {
        dev: stats.dev,
        ino: stats.ino,
        offset: start,
        window: Buffer.alloc(0),
        carry: [],
        carried: 0,
        lineStart: start,
        discarding: start > 0,
        skippedOlder: start > 0,
      };
    } else {
      // A copy: a failed read leaves the held place as it was, to be read again.
      position = { ...held, carry: [...held.carry] };
    }

    const records: TranscriptRecord[] = [];
    const startedAt: number = now();
    let consumed = 0;
    while (position.offset < stats.size && consumed < budget && (consumed === 0 || now() - startedAt < maxReadMs)) {
      const chunk: Buffer = await readAt(handle, position.offset, Math.min(chunkBytes, stats.size - position.offset, budget - consumed));
      if (chunk.length === 0) break;
      takeChunk(position, chunk, maxLineBytes, records);
      position.offset += chunk.length;
      position.window = Buffer.from(Buffer.concat([position.window, chunk.subarray(-WINDOW_BYTES)]).subarray(-WINDOW_BYTES));
      consumed += chunk.length;
    }
    held = position;
    return {
      status: "ok",
      records,
      more: position.offset < stats.size,
      skippedOlder: position.skippedOlder,
      bytesRead: bytesRead + consumed,
      ...(resync !== undefined && { resync }),
    };
  }

  async function readOnce(): Promise<TranscriptRead> {
    try {
      const { handle, stats } = await openVerified(file, roots);
      try {
        return await readFrom(handle, stats);
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (error instanceof Refused) return { status: "unavailable", reason: error.reason };
      const code: string | undefined = (error as NodeJS.ErrnoException).code;
      // Anything that is not a file system error is a bug and must surface.
      if (code === undefined) throw error;
      return { status: "unavailable", reason: code === "ENOENT" ? "missing" : "unreadable" };
    }
  }

  return {
    read() {
      const next: Promise<TranscriptRead> = queue.then(readOnce);
      queue = next.catch(() => undefined);
      return next;
    },
  };
}

// The visible marker for a line that cannot be shown, the same for every provider. `fileKey` is a
// short opaque id of the source file, never its path: it reaches the browser.
export function markerEvent(
  record: Exclude<TranscriptRecord, { type: "record" }>,
  conversationKey: string,
  fileKey: string,
  timestamp: string
): ConversationEvent {
  return {
    conversationKey,
    eventId: `${fileKey}:${record.offset}`,
    timestamp,
    source: "transcript",
    kind: "unsupported",
    category: `${record.type}-entry`,
    ...(record.type === "oversized" && { truncated: true }),
  };
}
