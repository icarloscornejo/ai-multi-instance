import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Everything lives in a temp folder, never in the real Application Support one.
const folder = vi.hoisted(() => ({ current: "" }));
vi.mock("./liveStatus", () => ({ snapshotDirectory: () => folder.current }));

import { ensureSessionDataFolders, readSessionData, removeSessionData, sessionDataPath } from "./sessionData";

const ID = "aaaa1111";
const contracts: string = path.resolve(import.meta.dirname, "../../docs/mi-2.0/contracts");
const NONE = { snapshot: null, stale: false, updatedAt: null };

let dataFile: string;
let lastGoodFile: string;

const write = (value: unknown): Promise<void> => fs.writeFile(dataFile, typeof value === "string" ? value : JSON.stringify(value), "utf8");
const setTime = (iso: string): Promise<void> => fs.utimes(dataFile, new Date(iso), new Date(iso));
const accepted = async (value: unknown): Promise<boolean> => {
  await removeSessionData(ID);
  await write(value);
  return (await readSessionData(ID)).snapshot !== null;
};

beforeEach(async () => {
  folder.current = await fs.mkdtemp(path.join(os.tmpdir(), "mi-session-data-"));
  await ensureSessionDataFolders();
  dataFile = sessionDataPath(ID);
  lastGoodFile = path.join(folder.current, "session-data-last", `${ID}.json`);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(folder.current, { recursive: true, force: true });
});

describe("where the data lives", () => {
  it("gives each session its own file inside the data folder", () => {
    expect(dataFile).toBe(path.join(folder.current, "session-data", `${ID}.json`));
  });

  it("refuses an id that would leave the folder", () => {
    for (const id of ["../x", "a/b", "", ".."]) expect(() => sessionDataPath(id)).toThrow();
  });
});

describe("accepted snapshots", () => {
  it.each(["example-minimal.json", "example-enriched.json"])("serves %s fresh with the file time", async (name) => {
    const raw: string = await fs.readFile(path.join(contracts, name), "utf8");
    await write(raw);
    await setTime("2026-01-02T03:04:05.000Z");
    expect(await readSessionData(ID)).toEqual({ snapshot: JSON.parse(raw), stale: false, updatedAt: "2026-01-02T03:04:05.000Z" });
  });

  it("allows open keys in a key-value tab", async () => {
    expect(await accepted({ tabs: [{ name: "A", type: "key-value", values: { anything: 1, other: null } }] })).toBe(true);
  });

  it("replaces the earlier snapshot completely", async () => {
    await write({ cost: 1, budget: 2 });
    await readSessionData(ID);
    await write({ cost: 3 });
    expect((await readSessionData(ID)).snapshot).toEqual({ cost: 3 });
    await fs.rm(dataFile);
    expect((await readSessionData(ID)).snapshot).toEqual({ cost: 3 });
  });
});

describe("rejected snapshots", () => {
  const table = (rows: unknown[]) => ({ tabs: [{ name: "T", type: "table", columns: ["a", "b"], rows }] });
  const note = (name: string) => ({ name, type: "markdown", content: "x" });

  it.each<[string, unknown]>([
    ["not JSON", "{"],
    ["a partial write", '{"cost": 1, "events": [{"time": 1, "te'],
    ["not an object", "[]"],
    ["an unknown key such as a session id", { sessionId: "other" }],
    ["a wrong version", { version: 2 }],
    ["a negative cost", { cost: -1 }],
    ["an infinite number", '{"cost": 1e400}'],
    ["a current stage that does not exist", { stages: { names: ["a"], current: 1 } }],
    ["a fractional current stage", { stages: { names: ["a", "b"], current: 0.5 } }],
    ["repeated stage names", { stages: { names: ["a", "a"], current: 0 } }],
    ["a stage object missing current", { stages: { names: ["a"] } }],
    ["an empty question", { question: { text: "" } }],
    ["an option without text", { question: { text: "q", options: [{ label: "a" }] } }],
    ["a short row", table([["1"]])],
    ["an object cell", table([["1", {}]])],
    ["a file link", { events: [{ time: 1, text: "t", link: "file:///etc/passwd" }] }],
    ["a script link", { events: [{ time: 1, text: "t", link: "javascript:alert(1)" }] }],
    ["an uppercase scheme", { events: [{ time: 1, text: "t", link: "HTTP://example.com" }] }],
    ["a link without slashes", { events: [{ time: 1, text: "t", link: "http:foo" }] }],
    ["an unparseable link", { events: [{ time: 1, text: "t", link: "http://[" }] }],
    ["an unknown severity", { events: [{ time: 1, text: "t", severity: "fatal" }] }],
    ["too many events", { events: Array.from({ length: 101 }, () => ({ time: 1, text: "t" })) }],
    ["an unknown tab type", { tabs: [{ name: "A", type: "html", content: "x" }] }],
    ["tab names differing only by case", { tabs: [note("Logs"), note(" logs")] }],
    ["a reserved tab name", { tabs: [note("terminal")] }],
    ["the other reserved tab name", { tabs: [note("Details")] }],
    ["a negative budget", { budget: -1 }],
    ["a negative event time", { events: [{ time: -1, text: "t" }] }],
    ["a long stage name", { stages: { names: ["a".repeat(81)], current: 0 } }],
    ["a long question", { question: { text: "a".repeat(4097) } }],
    ["a long link", { events: [{ time: 1, text: "t", link: `https://example.com/${"a".repeat(2048)}` }] }],
    ["long markdown", { tabs: [{ name: "A", type: "markdown", content: "a".repeat(65537) }] }],
    ["too many stages", { stages: { names: Array.from({ length: 31 }, (_unused, index) => `s${index}`), current: 0 } }],
    ["too many tabs", { tabs: Array.from({ length: 13 }, (_unused, index) => note(`n${index}`)) }],
    ["too many options", { question: { text: "q", options: Array(13).fill({ label: "a", text: "b" }) } }],
    ["too many rows", table(Array(201).fill(["1", "2"]))],
    ["too many keys", { tabs: [{ name: "A", type: "key-value", values: Object.fromEntries(Array.from({ length: 101 }, (_unused, index) => [`k${index}`, 1])) }] }],
  ])("rejects %s", async (_label, value) => {
    expect(await accepted(value)).toBe(false);
  });

  // The built-in Conversation tab is not reserved: refusing the name would drop whole old snapshots.
  it("accepts an external tab named Conversation", async () => {
    expect(await accepted({ tabs: [note("Conversation")] })).toBe(true);
  });

  it("rejects a file over 256 KiB and accepts one at the limit", async () => {
    const atLimit = `{}${" ".repeat(262_144 - 2)}`;
    expect(await accepted(atLimit)).toBe(true);
    expect(await accepted(`${atLimit} `)).toBe(false);
  });

  it("rejects invalid UTF-8", async () => {
    await fs.writeFile(dataFile, Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x7d]));
    expect(await readSessionData(ID)).toEqual(NONE);
  });

  it("does not follow a symlink", async () => {
    const outside: string = path.join(folder.current, "outside.json");
    await fs.writeFile(outside, "{}");
    await fs.symlink(outside, dataFile);
    expect(await readSessionData(ID)).toEqual(NONE);
  });

  it("does not read through a symlinked data folder", async () => {
    const elsewhere: string = path.join(folder.current, "elsewhere");
    await fs.mkdir(elsewhere);
    await fs.writeFile(path.join(elsewhere, `${ID}.json`), "{}");
    await fs.rmdir(path.dirname(dataFile));
    await fs.symlink(elsewhere, path.dirname(dataFile));
    expect(await readSessionData(ID)).toEqual(NONE);
  });

  it("rejects a hard link, a directory and a FIFO", async () => {
    const outside: string = path.join(folder.current, "outside.json");
    await fs.writeFile(outside, "{}");
    await fs.link(outside, dataFile);
    expect(await readSessionData(ID)).toEqual(NONE);
    await fs.rm(dataFile);
    await fs.mkdir(dataFile);
    expect(await readSessionData(ID)).toEqual(NONE);
    await fs.rmdir(dataFile);
    execFileSync("mkfifo", [dataFile]);
    expect(await readSessionData(ID)).toEqual(NONE);
  });
});

describe("freshness", () => {
  it("has no data when there never was a valid snapshot", async () => {
    expect(await readSessionData(ID)).toEqual(NONE);
    await write("{");
    expect(await readSessionData(ID)).toEqual(NONE);
  });

  it.each(["missing", "invalid"])("keeps the last valid one, stale with its time, when the file is %s", async (kind) => {
    await write({ cost: 1 });
    await setTime("2026-01-02T00:00:00.000Z");
    await readSessionData(ID);
    if (kind === "missing") await fs.rm(dataFile);
    else await write("{");
    expect(await readSessionData(ID)).toEqual({ snapshot: { cost: 1 }, stale: true, updatedAt: "2026-01-02T00:00:00.000Z" });
  });

  it("moves the last good time when the same content is written again", async () => {
    await write({ cost: 1 });
    await setTime("2026-01-02T00:00:00.000Z");
    await readSessionData(ID);
    await setTime("2026-01-03T00:00:00.000Z");
    await readSessionData(ID);
    await fs.rm(dataFile);
    expect((await readSessionData(ID)).updatedAt).toBe("2026-01-03T00:00:00.000Z");
  });

  // 1e20 is re-serialized far longer than it was written.
  it("keeps a copy of a large snapshot whose numbers grow when rewritten", async () => {
    const row = `[${Array(20).fill("1e20").join(",")}]`;
    const tab = (name: string) => `{"name":"${name}","type":"table","columns":${JSON.stringify(Array(20).fill("c"))},"rows":[${Array(200).fill(row).join(",")}]}`;
    await write(`{"tabs":[${Array.from({ length: 12 }, (_unused, index) => tab(`t${index}`)).join(",")}]}`);
    expect((await readSessionData(ID)).stale).toBe(false);
    await fs.rm(dataFile);
    expect((await readSessionData(ID)).snapshot).not.toBeNull();
  });

  it("ignores a stored copy that is not valid", async () => {
    await fs.writeFile(lastGoodFile, JSON.stringify({ updatedAt: "2026-01-02T00:00:00.000Z", snapshot: { sessionId: "x" } }));
    expect(await readSessionData(ID)).toEqual(NONE);
  });

  it("removes both files", async () => {
    await write({});
    await readSessionData(ID);
    await removeSessionData(ID);
    await expect(fs.stat(dataFile)).rejects.toThrow();
    await expect(fs.stat(lastGoodFile)).rejects.toThrow();
  });

  it("leaves no copy behind when a close overlaps a read", async () => {
    await write({ cost: 1 });
    await Promise.all([readSessionData(ID), removeSessionData(ID)]);
    await expect(fs.stat(lastGoodFile)).rejects.toThrow();
  });

  it("removes the stored copy even when the producer path cannot be removed", async () => {
    await write({ cost: 1 });
    await readSessionData(ID);
    await fs.rm(dataFile);
    await fs.mkdir(dataFile);
    await expect(removeSessionData(ID)).rejects.toThrow();
    await expect(fs.stat(lastGoodFile)).rejects.toThrow();
  });

  it("never logs what a payload holds", async () => {
    const spies = (["log", "warn", "error", "info", "debug"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => undefined));
    await write({ question: { text: "SECRET-PAYLOAD" } });
    await readSessionData(ID);
    await write('{"SECRET-PAYLOAD":');
    await readSessionData(ID);
    // A copy that cannot be written is the one path that does log.
    await fs.rm(path.dirname(lastGoodFile), { recursive: true });
    await fs.writeFile(path.dirname(lastGoodFile), "");
    await write({ question: { text: "SECRET-PAYLOAD" } });
    expect((await readSessionData(ID)).stale).toBe(false);
    expect(JSON.stringify(spies.flatMap((spy) => spy.mock.calls))).not.toContain("SECRET-PAYLOAD");
  });
});
