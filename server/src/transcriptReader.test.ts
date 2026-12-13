import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseConversationEvent } from "./conversationContract";
import {
  createTranscriptReader,
  markerEvent,
  type TranscriptRead,
  type TranscriptReader,
  type TranscriptRecord,
} from "./transcriptReader";

type Ok = Extract<TranscriptRead, { status: "ok" }>;

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "mi-transcript-"));
  file = path.join(dir, "session.jsonl");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

// Ten bytes with the newline, so tail sizes can be counted in lines.
const line = (n: number): string => `{"n":${String(n).padEnd(3)}}\n`;
const lines = (from: number, to: number): string => Array.from({ length: to - from + 1 }, (_, index) => line(from + index)).join("");

async function ok(reader: TranscriptReader): Promise<Ok> {
  const result: TranscriptRead = await reader.read();
  if (result.status !== "ok") throw new Error(result.reason);
  return result;
}

// Reads until nothing is pending.
async function drain(reader: TranscriptReader): Promise<TranscriptRecord[]> {
  const records: TranscriptRecord[] = [];
  for (let reads = 0; reads < 1000; reads += 1) {
    const result: Ok = await ok(reader);
    records.push(...result.records);
    if (!result.more) return records;
  }
  throw new Error("never caught up");
}

const values = (records: TranscriptRecord[]): unknown[] =>
  records.map((record) => (record.type === "record" ? record.value : record.type));

describe("delivery", () => {
  it("gives every record once however the bytes arrive", async () => {
    const reader = createTranscriptReader(file, [dir]);
    const bytes: Buffer = Buffer.from('{"text":"añ 😀"}\r\n\r\nnot json\n[1]\n{"text":"end"}\n{"text":"open');
    writeFileSync(file, "");
    const records: TranscriptRecord[] = [];
    for (const byte of bytes) {
      appendFileSync(file, Buffer.from([byte]));
      records.push(...(await ok(reader)).records);
    }
    expect(values(records)).toEqual([{ text: "añ 😀" }, "corrupt", "corrupt", { text: "end" }]);
    appendFileSync(file, '"}\n');
    expect(values((await ok(reader)).records)).toEqual([{ text: "open" }]);
    expect(records[0]).toMatchObject({ offset: 0 });
  });

  it("reads every committed transcript fixture whole", async () => {
    const root: string = path.resolve(import.meta.dirname, "fixtures/conversation");
    for (const provider of ["claude", "codex"]) {
      for (const name of readdirSync(path.join(root, provider)).filter((entry) => entry.endsWith(".jsonl"))) {
        const fixture: string = path.join(root, provider, name);
        const expected: unknown[] = readFileSync(fixture, "utf8")
          .split("\n")
          .filter((text) => text !== "")
          .map((text) => JSON.parse(text) as unknown);
        expect(values(await drain(createTranscriptReader(fixture, [root])))).toEqual(expected);
      }
    }
  });

  it("reads only what was appended, plus the window it verifies", async () => {
    writeFileSync(file, lines(1, 100));
    const reader = createTranscriptReader(file, [dir]);
    await drain(reader);
    appendFileSync(file, line(101));
    const next: Ok = await ok(reader);
    expect(values(next.records)).toEqual([{ n: 101 }]);
    expect(next.bytesRead).toBe(64 + 10);
    expect((await ok(reader)).bytesRead).toBe(64);
  });
});

describe("resync", () => {
  async function started(): Promise<TranscriptReader> {
    writeFileSync(file, lines(1, 20));
    const reader = createTranscriptReader(file, [dir]);
    await drain(reader);
    return reader;
  }

  it.each([
    ["truncated", () => writeFileSync(file, line(50))],
    ["rewritten", () => writeFileSync(file, lines(51, 70))],
    ["rewritten", () => writeFileSync(file, lines(51, 90))],
    [
      "rotated",
      () => {
        writeFileSync(`${file}.new`, lines(1, 30));
        renameSync(`${file}.new`, file);
      },
    ],
  ])("says %s and gives only the new content", async (reason, change) => {
    const reader = await started();
    change();
    const next: Ok = await ok(reader);
    expect(next.resync).toBe(reason);
    expect(values(next.records)).toEqual(
      readFileSync(file, "utf8").trim().split("\n").map((text) => JSON.parse(text) as unknown)
    );
    expect((await ok(reader)).resync).toBeUndefined();
  });

  it("drops the half line of the old file", async () => {
    writeFileSync(file, `${line(1)}{"old":`);
    const reader = createTranscriptReader(file, [dir]);
    await drain(reader);
    writeFileSync(file, line(2));
    expect(values((await ok(reader)).records)).toEqual([{ n: 2 }]);
  });

  it("keeps its place while the file is missing", async () => {
    const reader = await started();
    renameSync(file, `${file}.old`);
    expect(await reader.read()).toEqual({ status: "unavailable", reason: "missing" });
    renameSync(`${file}.old`, file);
    const back: Ok = await ok(reader);
    expect(back.resync).toBeUndefined();
    expect(back.records).toEqual([]);
  });
});

describe("limits", () => {
  it.each([
    ["on a line boundary", 30],
    ["inside a line", 34],
  ])("starts a large file at its tail, cut %s", async (_case, tailBytes) => {
    writeFileSync(file, lines(1, 50));
    const first: Ok = await ok(createTranscriptReader(file, [dir], { tailBytes }));
    expect(values(first.records)).toEqual([{ n: 48 }, { n: 49 }, { n: 50 }]);
    expect(first.skippedOlder).toBe(true);
  });

  it("says nothing was skipped on a small file", async () => {
    writeFileSync(file, lines(1, 3));
    expect((await ok(createTranscriptReader(file, [dir]))).skippedOlder).toBe(false);
  });

  it("takes the whole default tail in one read", async () => {
    const big: string = `${JSON.stringify({ text: "x".repeat(1000) })}\n`;
    writeFileSync(file, big.repeat(3000));
    const first: Ok = await ok(createTranscriptReader(file, [dir], {}, () => 0));
    expect(first.more).toBe(false);
    expect(first.records).toHaveLength(Math.floor((2 * 1024 * 1024) / big.length));
  });

  it("stops at the byte budget and says more is pending", async () => {
    writeFileSync(file, lines(1, 100));
    const reader = createTranscriptReader(file, [dir], { chunkBytes: 32, maxReadBytes: 100 });
    const first: Ok = await ok(reader);
    expect(first.more).toBe(true);
    expect(first.bytesRead).toBe(100);
    expect([...first.records, ...(await drain(reader))]).toHaveLength(100);
  });

  it("stops at the time budget after at least one chunk", async () => {
    writeFileSync(file, lines(1, 100));
    let clock = 0;
    const reader = createTranscriptReader(file, [dir], { chunkBytes: 32 }, () => (clock += 1000));
    const first: Ok = await ok(reader);
    expect(first.records).toHaveLength(3);
    expect(first.more).toBe(true);
    expect([...first.records, ...(await drain(reader))]).toHaveLength(100);
  });

  it("does not give a record twice to concurrent reads", async () => {
    writeFileSync(file, lines(1, 100));
    const reader = createTranscriptReader(file, [dir]);
    const [first, second] = await Promise.all([ok(reader), ok(reader)]);
    expect(first.records.length + second.records.length).toBe(100);
  });

  it("never reports the fragment the tail starts inside, however long", async () => {
    writeFileSync(file, `${JSON.stringify({ text: "x".repeat(500) })}\n${line(1)}`);
    const reader = createTranscriptReader(file, [dir], { tailBytes: 300, maxLineBytes: 64, chunkBytes: 32, maxReadBytes: 64 });
    expect(values(await drain(reader))).toEqual([{ n: 1 }]);
  });
});

describe("huge lines", () => {
  const huge: string = `${JSON.stringify({ text: "x".repeat(200) })}\n`;

  it.each([
    ["in one chunk", {}],
    ["across reads", { chunkBytes: 16, maxReadBytes: 16 }],
  ])("replaces a line over the limit with one marker, %s", async (_case, limits) => {
    writeFileSync(file, `${line(1)}${huge}${line(2)}`);
    const records = await drain(createTranscriptReader(file, [dir], { maxLineBytes: 64, ...limits }));
    expect(values(records)).toEqual([{ n: 1 }, "oversized", { n: 2 }]);
    expect(records[1].offset).toBe(10);
  });

  it("marks it before its newline arrives, and only once", async () => {
    writeFileSync(file, huge.trimEnd());
    const reader = createTranscriptReader(file, [dir], { maxLineBytes: 64 });
    expect(values((await ok(reader)).records)).toEqual(["oversized"]);
    appendFileSync(file, `more\n${line(2)}`);
    expect(values((await ok(reader)).records)).toEqual([{ n: 2 }]);
  });

  it.each([
    ["oversized", "oversized-entry"],
    ["corrupt", "corrupt-entry"],
  ] as const)("turns a %s record into an event the contract accepts", (type, category) => {
    const event = markerEvent({ type, offset: 10 }, "k", "f1", "2026-03-02T12:00:00.000Z");
    const parsed = parseConversationEvent(event);
    expect(parsed).toEqual({ ok: true, value: event });
    expect(event).toMatchObject({ kind: "unsupported", category, eventId: "f1:10" });
    expect(event.truncated).toBe(type === "oversized" ? true : undefined);
  });
});

describe("what it opens", () => {
  const read = (target: string, roots: string[] = [dir]): Promise<TranscriptRead> => createTranscriptReader(target, roots).read();
  const refused = (reason: string) => ({ status: "unavailable", reason });

  it("refuses anything but a regular file under a root", async () => {
    const root: string = path.join(dir, "root");
    const outside: string = path.join(dir, "outside");
    mkdirSync(root);
    mkdirSync(outside);
    writeFileSync(path.join(root, "a.jsonl"), line(1));
    writeFileSync(path.join(outside, "b.jsonl"), line(2));
    symlinkSync(path.join(root, "a.jsonl"), path.join(root, "link.jsonl"));
    symlinkSync(outside, path.join(root, "linked-dir"));
    execFileSync("mkfifo", [path.join(root, "pipe.jsonl")]);

    expect(await read(path.join(root, "link.jsonl"), [root])).toEqual(refused("symlink"));
    expect(await read(path.join(root, "linked-dir", "b.jsonl"), [root])).toEqual(refused("outside-roots"));
    expect(await read(path.join(outside, "b.jsonl"), [root])).toEqual(refused("outside-roots"));
    expect(await read(`${root}/../outside/b.jsonl`, [root])).toEqual(refused("outside-roots"));
    expect(await read("root/a.jsonl", [root])).toEqual(refused("outside-roots"));
    expect(await read(root, [root])).toEqual(refused("not-regular-file"));
    expect(await read(path.join(root, "pipe.jsonl"), [root])).toEqual(refused("not-regular-file"));
    expect(await read(path.join(root, "gone.jsonl"), [root])).toEqual(refused("missing"));
    expect(await read(path.join(root, "a.jsonl"), [])).toEqual(refused("outside-roots"));
  });

  it("follows a linked folder that stays under a linked root", async () => {
    const real: string = path.join(dir, "real");
    mkdirSync(path.join(real, "projects"), { recursive: true });
    writeFileSync(path.join(real, "projects", "a.jsonl"), line(1));
    symlinkSync(real, path.join(dir, "root"));
    expect(await read(path.join(dir, "root", "projects", "a.jsonl"), [path.join(dir, "root")])).toMatchObject({ status: "ok" });
  });
});
