import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { _resetAgentCliCacheForTests, checkModelAndEffort, findExecutable, findExecutableRecently } from "./agentCli";

const shims: string = fileURLToPath(new URL("../scripts/shims", import.meta.url));
const MODELS = JSON.stringify({ models: [
  { slug: "gpt-a", supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }] },
  { slug: "gpt-b", supported_reasoning_levels: [{ effort: "low" }] },
] });

let folder: string;
const saved = { PATH: process.env.PATH, SHELL: process.env.SHELL };

async function script(name: string, body: string): Promise<string> {
  const file = path.join(folder, name);
  await fs.writeFile(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return file;
}

beforeEach(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), "mi-agent-cli-"));
  _resetAgentCliCacheForTests();
});

afterEach(async () => {
  Object.assign(process.env, saved);
  await fs.rm(folder, { recursive: true, force: true });
});

describe("checkModelAndEffort for Gemini", () => {
  it("knows the models agy lists, and warns when it lists none", async () => {
    await script("agy", "echo 'Fetching available models...'\nprintf 'gemini-a-low\\tA (Low)\\ngemini-a-high\\tA (High)\\n'");
    process.env.PATH = `${folder}:/bin:/usr/bin`;
    expect(await checkModelAndEffort("gemini", "gemini-a-low", "high")).toEqual({});
    expect((await checkModelAndEffort("gemini", "gemini-b", null)).error).toContain("gemini-a-low, gemini-a-high");
    expect((await checkModelAndEffort("gemini", null, "max")).error).toContain("low, high");

    _resetAgentCliCacheForTests();
    await script("agy", "exit 1");
    expect((await checkModelAndEffort("gemini", "gemini-b", null)).warning).toBeDefined();
  });
});

describe("findExecutable", () => {
  it("finds it on the server's PATH without asking a shell", async () => {
    await script("codex", "exit 0");
    process.env.PATH = folder;
    process.env.SHELL = "/nonexistent";
    expect(await findExecutable("codex", [])).toBe("found");
  });

  it("asks the login shell before saying missing, and never counts MI's shim", async () => {
    const elsewhere = path.join(folder, "nvm");
    await fs.mkdir(elsewhere);
    await fs.writeFile(path.join(elsewhere, "codex"), "#!/bin/sh\n", { mode: 0o755 });
    process.env.PATH = shims;
    // The fake shell answers from the PATH it inherits plus its own profile.
    process.env.SHELL = await script("shell", `PATH="$PATH:${elsewhere}"; command -v codex`);
    expect(await findExecutable("codex", [])).toBe("found");
  });

  it("keeps a recent missing answer, so a page load opens no shell again", async () => {
    process.env.PATH = shims;
    process.env.SHELL = await script("shell", "exit 1");
    expect(await findExecutableRecently("agy-nowhere")).toBe("missing");
    process.env.SHELL = "/nonexistent";
    expect(await findExecutableRecently("agy-nowhere")).toBe("missing");
  });

  it("is missing when the shell looked and found nothing", async () => {
    process.env.PATH = shims;
    process.env.SHELL = await script("shell", "exit 1");
    expect(await findExecutable("codex", [])).toBe("missing");
  });

  it("is unknown for an alias, or a shell that cannot start", async () => {
    process.env.PATH = folder;
    process.env.SHELL = await script("shell", "echo 'alias codex=thing'");
    expect(await findExecutable("codex", [])).toBe("unknown");
    process.env.SHELL = "/nonexistent";
    expect(await findExecutable("codex", [])).toBe("unknown");
  });
});

describe("checkModelAndEffort", () => {
  beforeEach(async () => {
    await script("codex", `[ "$1 $2" = "debug models" ] && echo '${MODELS}'`);
    process.env.PATH = folder;
  });

  it("accepts a listed model and one of its effort levels", async () => {
    expect(await checkModelAndEffort("codex", "gpt-a", "high")).toEqual({});
  });

  it("refuses an unknown model or effort, naming the valid ones", async () => {
    expect((await checkModelAndEffort("codex", "opus", null)).error).toContain("gpt-a, gpt-b");
    expect((await checkModelAndEffort("codex", "gpt-b", "high")).error).toContain("low");
    expect((await checkModelAndEffort("claude", null, "ultra")).error).toContain("xhigh");
    expect((await checkModelAndEffort("claude", "gpt-a", null)).error).toBeDefined();
    expect(await checkModelAndEffort("claude", "opus", "max")).toEqual({});
  });

  it("warns, and lets the child start, when the list cannot be read", async () => {
    await script("codex", "exit 1");
    const result = await checkModelAndEffort("codex", "gpt-a", null);
    expect(result.error).toBeUndefined();
    expect(result.warning).toContain("could not be checked");
  });
});
