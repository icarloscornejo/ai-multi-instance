import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claudeCommands, commandEnded, listCommands, type CommandIdentity, type ListDeps } from "./claudeCommands";
import { conversationFlags } from "./conversationFlags";
import type { InstanceRecord } from "./types";

let root: string;
let profile: string;
let cwd: string;
let transcript: string;
let serial = 0;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "mi-commands-"));
  profile = join(root, "profile");
  cwd = join(root, "project");
  transcript = join(root, "session.jsonl");
  await mkdir(profile, { recursive: true });
  await mkdir(cwd, { recursive: true });
  await writeFile(transcript, "");
});
afterEach(async () => await rm(root, { recursive: true, force: true }));

async function put(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
}
const file = (description: string, extra: string = ""): string => `---\ndescription: ${description}\n${extra}---\nBody.\n`;

const listing = (names: string[], isInitial: boolean = true, timestamp: string = new Date(Date.now() + 1000).toISOString()): string =>
  JSON.stringify({ type: "attachment", uuid: `l${(serial += 1)}`, timestamp, attachment: { type: "skill_listing", names, isInitial } });

// The process started after every file written so far, unless a test says otherwise.
const identity = (changes: Partial<CommandIdentity> = {}): CommandIdentity => ({
  profile,
  cwd,
  transcript,
  generation: `g${(serial += 1)}`,
  startedAtMs: Date.now() + 500,
  ...changes,
});

async function runs(id: CommandIdentity = identity()): Promise<Record<string, string>> {
  return Object.fromEntries((await claudeCommands(id)).map((command) => [command.name, command.runs]));
}

async function plugin(enabled: boolean): Promise<void> {
  const install: string = join(root, "plugin");
  await put(join(install, "commands", "ship.md"), file("Ship it"));
  await put(join(install, "skills", "dir", "SKILL.md"), file("Check it", "name: check\n"));
  await put(join(profile, "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "team@market": [{ scope: "user", installPath: install }] } }));
  await put(join(profile, "settings.json"), JSON.stringify({ enabledPlugins: { "team@market": enabled } }));
}

describe("the session's commands", () => {
  it("lists the person's, the project's and an enabled plugin's, but never a hidden one", async () => {
    await put(join(profile, "commands", "mine.md"), file("Mine"));
    await put(join(cwd, ".claude", "commands", "sub", "nested.md"), file("Nested"));
    await put(join(profile, "skills", "folder", "SKILL.md"), file("Named", "name: named\n"));
    await put(join(profile, "skills", "quiet", "SKILL.md"), file("Quiet", "user-invocable: false\n"));
    await plugin(true);
    const found = await runs();
    for (const name of ["/mine", "/sub:nested", "/named", "/team:ship", "/team:check"]) expect(found[name]).toBe("composer");
    expect(found["/quiet"]).toBeUndefined();
    expect((await claudeCommands(identity())).find((command) => command.name === "/mine")?.description).toBe("Mine");
  });

  it("leaves out a plugin that is off, and survives broken files", async () => {
    await plugin(false);
    await put(join(cwd, ".claude", "settings.json"), "{ nope");
    expect((await runs())["/team:ship"]).toBeUndefined();
    expect((await runs())["/clear"]).toBe("composer");
  });

  it("types only a name it can prove the process has", async () => {
    await put(join(profile, "commands", "foo.md"), file("Foo"));
    await put(join(profile, "commands", "manual.md"), file("Manual", "disable-model-invocation: true\n"));
    await put(join(profile, "commands", "clear.md"), file("Shadows the built-in"));
    await put(join(profile, "skills", "quiet", "SKILL.md"), file("Quiet", "user-invocable: false\n"));
    await writeFile(transcript, `${listing(["anthropic-skills:docx", "simplify", "quiet"])}\n`);
    const found = await runs();
    expect(found).toMatchObject({
      "/anthropic-skills:docx": "terminal",
      "/simplify": "terminal",
      // The listing says what is loaded, and it lacks this one.
      "/foo": "terminal",
      "/manual": "composer",
      "/clear": "composer",
    });
    expect(found["/quiet"]).toBeUndefined();
    expect((await claudeCommands(identity())).filter((command) => command.name === "/clear")).toHaveLength(1);
  });

  it("without a listing does not type a file newer than the process", async () => {
    await put(join(profile, "commands", "late.md"), file("Late"));
    expect((await runs(identity({ startedAtMs: Date.now() - 60_000 })))["/late"]).toBe("terminal");
    expect((await runs(identity({ startedAtMs: undefined })))["/late"]).toBe("terminal");
  });

  it("counts a folder renamed after the process started as new", async () => {
    await put(join(profile, "commands", "old", "go.md"), file("Go"));
    const startedAtMs: number = Date.now() + 20;
    await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(startedAtMs));
    await rename(join(profile, "commands", "old"), join(profile, "commands", "moved"));
    expect((await runs(identity({ startedAtMs })))["/moved:go"]).toBe("terminal");
  });

  it("combines the newest initial listing with later deltas, of this process only", async () => {
    for (const name of ["a", "b", "c", "old"]) await put(join(profile, "commands", `${name}.md`), file(name));
    const startedAtMs: number = Date.now() + 500;
    const at = (offset: number): string => new Date(startedAtMs + offset).toISOString();
    const lines: string[] = [
      listing(["old"], true, at(-10_000)),
      listing(["a", "b"], true, at(1000)),
      listing(["a"], true, at(2000)),
      listing(["c"], false, at(3000)),
    ];
    await writeFile(transcript, `${lines.join("\n")}\n`);
    const id: CommandIdentity = identity({ startedAtMs });
    expect(await runs(id)).toMatchObject({ "/a": "composer", "/b": "terminal", "/c": "composer", "/old": "terminal" });
    // After /clear the file is new and empty: the same process keeps what it listed.
    await writeFile(transcript, "");
    expect((await runs(id))["/b"]).toBe("terminal");
  });
});

describe("who gets a list", () => {
  const deps = (changes: Partial<ListDeps> = {}): ListDeps => ({
    flags: async () => conversationFlags({ providers: { claude: { write: true } } }),
    resolve: async () => ({ status: "resolved", identity: { ...identity(), provider: "claude" } }) as never,
    version: async () => "2.1.357",
    ...changes,
  });
  const instance = { id: "i" } as InstanceRecord;

  it("answers Claude with sending on, and nobody else", async () => {
    expect((await listCommands(instance, deps())).length).toBeGreaterThan(0);
    expect(await listCommands(instance, deps({ flags: async () => conversationFlags(undefined) }))).toEqual([]);
    expect(await listCommands(instance, deps({ version: async () => "2.1.346" }))).toEqual([]);
    const codex = async () => ({ status: "resolved", identity: { ...identity(), provider: "codex" } }) as never;
    expect(await listCommands(instance, deps({ resolve: codex }))).toEqual([]);
  });
});

describe("when a local command ended", () => {
  it("is when its output, an empty one too, is written after the paste", async () => {
    const at = "2026-12-14T10:00:05.000Z";
    await writeFile(transcript, `${JSON.stringify({ type: "user", uuid: "u", timestamp: at, message: { content: "<local-command-stdout></local-command-stdout>" } })}\n`);
    expect(await commandEnded(transcript, Date.parse(at) - 1000)).toBe(true);
    expect(await commandEnded(transcript, Date.parse(at) + 1000)).toBe(false);
  });
});
