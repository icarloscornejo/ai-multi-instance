import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readDeliveryFile } from "./childDelivery";

const MTIME = new Date("2026-11-02T10:00:00.000Z");
const BEFORE: number = MTIME.getTime() - 60_000;

let root: string;
let configDirectory: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "ai-mi-delivery-"));
  configDirectory = path.join(root, "config");
  await fs.mkdir(configDirectory);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

async function write(relative: string, content: string): Promise<void> {
  const file: string = path.join(root, relative);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
  await fs.utimes(file, MTIME, MTIME);
}

const read = (sinceMs: number = BEFORE) => readDeliveryFile(root, sinceMs, configDirectory);

describe("readDeliveryFile", () => {
  it("returns key, sha and the file time when the last line is the marker", async () => {
    await write(".doer/tickets/MI-67/to-orchestrator.md", "size 380\nDONE MI-67 abc1234\n\n");
    expect(await read()).toEqual({ key: "MI-67", sha: "abc1234", deliveredAt: MTIME.toISOString() });
  });

  it.each([
    ["a later line follows the marker", "DONE MI-67 abc1234\nQUESTION: A or B?\n"],
    ["the marker is only part of a line", "I will write DONE MI-67 abc1234\n"],
    ["the sha is malformed", "DONE MI-67 xyz\n"],
    ["the file is empty", ""],
  ])("is null when %s", async (_name, content) => {
    await write(".doer/tickets/MI-67/to-orchestrator.md", content);
    expect(await read()).toBeNull();
  });

  it("is null for a line written before the current turn", async () => {
    await write(".doer/tickets/MI-67/to-orchestrator.md", "DONE MI-67 abc1234\n");
    expect(await read(MTIME.getTime() + 1000)).toBeNull();
  });

  it("is null without any file", async () => {
    expect(await read()).toBeNull();
  });

  it("uses the configured path and marker", async () => {
    await fs.writeFile(
      path.join(configDirectory, "delivery.json"),
      JSON.stringify({ marker: "^SHIPPED [A-Z]+-[0-9]+ [0-9a-f]+$", files: "notes/*.txt" })
    );
    await write("notes/out.txt", "SHIPPED AB-1 deadbee\n");
    expect(await read()).toMatchObject({ key: "AB-1", sha: "deadbee" });
  });

  it.each([
    ["an invalid regex", { marker: "(", files: "../*" }],
    ["wrong types", { marker: 3, files: ["x"] }],
    ["an absolute path", { files: "/etc/*" }],
  ])("falls back to the defaults for %s", async (_name, config) => {
    await fs.writeFile(path.join(configDirectory, "delivery.json"), JSON.stringify(config));
    await write(".doer/tickets/MI-67/to-orchestrator.md", "DONE MI-67 abc1234\n");
    expect(await read()).toMatchObject({ key: "MI-67" });
  });
});
