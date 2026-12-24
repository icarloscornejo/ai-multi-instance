import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { commandPanel, resumable, type PanelDeps } from "./claudePanels";
import { conversationFlags } from "./conversationFlags";
import type { LiveIdentity } from "./conversationIdentity";
import type { InstanceRecord } from "./types";

const HERE = "11111111-1111-4111-8111-111111111111";
const OLD = "22222222-2222-4222-8222-222222222222";
const BUSY = "33333333-3333-4333-8333-333333333333";
const BLANK = "44444444-4444-4444-8444-444444444444";
const instance = { id: "inst" } as InstanceRecord;

let root: string;
let profile: string;
let cwd: string;
let folder: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "mi-panels-"));
  profile = join(root, "profile");
  cwd = join(root, "project");
  folder = join(profile, "projects", "x");
  await mkdir(folder, { recursive: true });
  await mkdir(cwd, { recursive: true });
});
afterEach(async () => await rm(root, { recursive: true, force: true }));

async function put(path: string, content: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, typeof content === "string" ? content : JSON.stringify(content));
}
async function conversation(sessionId: string, records: object[], secondsAgo: number): Promise<void> {
  const file: string = join(folder, `${sessionId}.jsonl`);
  await put(file, records.map((record) => JSON.stringify(record)).join("\n"));
  const at = new Date(Date.now() - secondsAgo * 1000);
  await utimes(file, at, at);
}

const identity = (): LiveIdentity =>
  ({
    conversationKey: "key-1",
    instanceId: "inst",
    paneId: "%7",
    paneJobPid: 100,
    generation: "g",
    provider: "claude",
    profile,
    cwd,
    sessionId: HERE,
    transcript: join(folder, `${HERE}.jsonl`),
  }) as LiveIdentity;

const deps = (changes: Partial<PanelDeps> = {}): PanelDeps => ({
  flags: async () => conversationFlags({ providers: { claude: { write: true } } }),
  resolve: async () => ({ status: "resolved", identity: identity() }),
  version: async () => "2.1.357",
  snapshot: async () => ({ model: "Sonnet 5.6", sessionId: HERE, paneJobPid: 100 }),
  siblings: async () => [],
  alive: () => true,
  capture: async () => "",
  gitRoots: async () => [],
  ...changes,
});

describe("who gets a panel", () => {
  it("is nobody that cannot be sent a command", async () => {
    await conversation(HERE, [{ type: "custom-title", customTitle: "Now" }], 0);
    expect(await commandPanel(instance, "/model", deps())).toBeDefined();
    for (const changes of [
      { flags: async () => conversationFlags(undefined) },
      { version: async () => "2.1.346" },
      { resolve: async () => ({ status: "resolved" as const, identity: { ...identity(), provider: "codex" as const } }) },
    ]) {
      expect(await commandPanel(instance, "/model", deps(changes))).toBeUndefined();
    }
    expect(await commandPanel(instance, "/cost", deps())).toBeUndefined();
  });
});

describe("model", () => {
  it("marks the model this process reported, with the line each choice sends", async () => {
    const panel = await commandPanel(instance, "/model", deps());
    expect(panel?.present).toBe("Sonnet 5.6");
    expect(panel?.options?.map((option) => [option.line, option.current === true])).toEqual([
      ["/config model=opus", false],
      ["/config model=fable", false],
      ["/config model=sonnet", true],
      ["/config model=haiku", false],
    ]);
  });

  it("marks nothing from another session or process", async () => {
    for (const snapshot of [
      { model: "Sonnet 5.6", sessionId: OLD, paneJobPid: 100 },
      { model: "Sonnet 5.6", sessionId: HERE, paneJobPid: 5 },
    ]) {
      const panel = await commandPanel(instance, "/model", deps({ snapshot: async () => snapshot }));
      expect(panel?.present).toBeUndefined();
      expect(panel?.options?.some((option) => option.current)).toBe(false);
    }
  });
});

describe("resume", () => {
  beforeEach(async () => {
    await conversation(HERE, [{ type: "custom-title", customTitle: "This one" }], 0);
    await conversation(OLD, [{ type: "last-prompt", lastPrompt: "Fix the header" }, { type: "ai-title", aiTitle: "Header fix" }], 100);
    await conversation(BUSY, [{ type: "ai-title", aiTitle: "Open elsewhere" }], 50);
    await conversation(BLANK, [{ type: "system" }], 10);
    await put(join(profile, "sessions", "900.json"), { sessionId: BUSY, pid: 900 });
  });

  it("lists titled conversations newest first, the present one marked, and none that is open elsewhere", async () => {
    const panel = await commandPanel(instance, "/resume", deps());
    expect(panel?.options?.map((option) => [option.label, option.line, option.current === true])).toEqual([
      ["This one", `/resume ${HERE}`, true],
      ["Header fix", `/resume ${OLD}`, false],
    ]);
  });

  it("answers the same when a line is sent", async () => {
    expect(await resumable(identity(), OLD, deps())).toBe(true);
    for (const sessionId of [HERE, BUSY, BLANK, "55555555-5555-4555-8555-555555555555"]) {
      expect(await resumable(identity(), sessionId, deps())).toBe(false);
    }
    expect(await resumable(identity(), BUSY, deps({ alive: () => false }))).toBe(true);
  });
});

describe("permissions and config", () => {
  beforeEach(async () => {
    await put(join(profile, "settings.json"), {
      theme: "dark",
      model: "opus",
      env: { SOMETHING: ["env", "value"].join("-") },
      apiKeyHelper: "/bin/helper-secret",
      permissions: {
        allow: ["Bash(git status)", "Bash(git push -u origin main)", "Bash(git push -u origin:*)"],
        deny: [
          "Bash(curl -H 'Authorization: Bearer abcdefghijklmnop123456')",
          "Bash(STRIPE_KEY=abc123def cmd)",
          "Bash(tool --token abc123def)",
          "Bash(curl -u name:secretpass url)",
          "Bash(curl --user name:secretpass url)",
          "Bash(curl -H 'X-Auth: abc123def' url)",
          'Bash(STRIPE_KEY="abc123def" other)',
          "Bash(tool --password 'abc123def')",
          "Bash(curl -H 'Authorization: Basic abc123def' url)",
        ],
      },
    });
    await put(join(cwd, ".claude", "settings.local.json"), { theme: "light", permissions: { ask: ["Edit"], defaultMode: "plan" } });
  });

  it("shows the mode on screen and each rule with its file, with no secret", async () => {
    const screen: string = ["─".repeat(42), "❯ ", "─".repeat(42), "  ⏵⏵ accept edits on"].join("\n");
    const panel = await commandPanel(instance, "/permissions", deps({ capture: async () => screen }));
    expect(panel?.present).toBe("accept-edits");
    const rules: string = JSON.stringify(panel?.facts);
    expect(rules).toContain("Bash(git status)");
    expect(rules).toContain("Bash(git push -u origin main)");
    expect(rules).toContain("Bash(git push -u origin:*)");
    expect(panel?.facts?.find((fact) => fact.label === "Edit")).toMatchObject({ group: "Ask", file: expect.stringContaining("settings.local.json") });
    for (const secret of ["abcdefghijklmnop123456", "abc123def", "secretpass"]) expect(rules).not.toContain(secret);
  });

  it("shows the listed settings, local over user, and nothing else", async () => {
    const panel = await commandPanel(instance, "/config", deps());
    const shown: [string, string][] = (panel?.facts ?? []).map((fact) => [fact.label, fact.value]);
    expect(shown).toContainEqual(["Theme", "light"]);
    expect(shown).toContainEqual(["Model", "opus"]);
    expect(shown).toContainEqual(["Default permission mode", "plan"]);
    expect(JSON.stringify(panel)).not.toMatch(/env-value|helper-secret|SOMETHING/);
  });
});
