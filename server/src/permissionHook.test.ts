// The PermissionRequest hook that waits for MI. It runs from a copy of the scripts with its own
// sibling data/, so the real registry is never read.
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const scripts = fileURLToPath(new URL("../scripts", import.meta.url));
const INSTANCE_ID = "deadbeef";
let root: string;

const home = (): string => path.join(root, "home");
const permissions = (): string => path.join(home(), "Library", "Application Support", "ai-multi-instance", "permissions");
const files = (): Promise<string[]> => fs.readdir(permissions()).catch(() => []);

const ON = { enabled: true, providers: { claude: { answer: true } } };

async function setRegistry(conversation: unknown): Promise<void> {
  await fs.writeFile(path.join(root, "data", "instances.json"), JSON.stringify({ config: { conversation }, instances: [] }));
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "ai-mi-permission-"));
  await fs.cp(scripts, path.join(root, "server", "scripts"), { recursive: true });
  await fs.mkdir(path.join(root, "data"));
  await fs.mkdir(path.join(root, "bin"));
  // The pane is this test process, so the hook's job is one of its children.
  await fs.writeFile(
    path.join(root, "bin", "tmux"),
    `#!/bin/bash\ncase "$1" in display) echo ccdash-${INSTANCE_ID} ;; list-panes) echo "%1 ${process.pid}" ;; esac\n`,
    { mode: 0o755 }
  );
  await setRegistry(ON);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const PAYLOAD = {
  hook_event_name: "PermissionRequest",
  session_id: "sess-1",
  cwd: "/work/repo",
  tool_name: "Bash",
  tool_input: { command: "npm test" },
  permission_suggestions: [{ type: "addDirectories", directories: ["/tmp/x"], destination: "session" }],
};

function runHook(env: Record<string, string> = {}) {
  const child = spawn("bash", [path.join(root, "server", "scripts", "dashboard-permission.sh")], {
    env: {
      PATH: `${path.join(root, "bin")}:${process.env.PATH}`,
      HOME: home(),
      TMUX_PANE: "%1",
      AI_MULTI_PERMISSION_WAIT_SECONDS: "20",
      ...env,
    },
  });
  let stdout = "";
  child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
  child.stdin.end(JSON.stringify(PAYLOAD));
  const done = new Promise<{ stdout: string; status: number | null }>((resolve) =>
    child.on("close", (status) => resolve({ stdout, status }))
  );
  return { child, done };
}

const requestFile = (): Promise<string> =>
  vi.waitFor(
    async () => {
      const found = (await files()).find((name) => name.endsWith(".request.json"));
      expect(found).toBeDefined();
      return path.join(permissions(), found!);
    },
    { timeout: 10_000 }
  );

async function decide(decision: unknown): Promise<void> {
  const request = await requestFile();
  const temporary = `${request}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(decision));
  await fs.rename(temporary, request.replace(/request\.json$/, "decision.json"));
}

describe("permission hook", () => {
  it("publishes the request and prints exactly the decision MI writes for it", async () => {
    const { done } = runHook();
    const request = JSON.parse(await fs.readFile(await requestFile(), "utf8")) as Record<string, unknown>;
    expect(request).toMatchObject({
      instanceId: INSTANCE_ID,
      sessionId: "sess-1",
      toolName: "Bash",
      toolInput: { command: "npm test" },
      suggestions: PAYLOAD.permission_suggestions,
      cwd: "/work/repo",
    });
    expect(request.requestId).toMatch(/^[0-9a-f]{32}$/);
    expect((request.expiresAt as number) - (request.createdAt as number)).toBe(20);
    expect((await fs.stat(await requestFile())).mode & 0o777).toBe(0o600);
    await decide({ behavior: "deny", message: "Denied from MI." });
    const { stdout, status } = await done;
    expect(status).toBe(0);
    expect(JSON.parse(stdout)).toEqual({
      hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: "Denied from MI." } },
    });
    expect(await files()).toEqual([]);
  });

  it.each([{ behavior: "Allow" }, {}, "allow"])("prints nothing for the decision %j", async (decision) => {
    const { done } = runHook({ AI_MULTI_PERMISSION_WAIT_SECONDS: "2" });
    await decide(decision);
    expect(await done).toEqual({ stdout: "", status: 0 });
    expect(await files()).toEqual([]);
  });

  it("prints nothing and leaves nothing behind when nobody answers", async () => {
    expect(await runHook({ AI_MULTI_PERMISSION_WAIT_SECONDS: "1" }).done).toEqual({ stdout: "", status: 0 });
    expect(await files()).toEqual([]);
  });

  it("removes its files when it is stopped", async () => {
    const { child, done } = runHook();
    await requestFile();
    child.kill("SIGTERM");
    expect((await done).stdout).toBe("");
    expect(await files()).toEqual([]);
  });

  it.each([
    ["no flags stored", undefined],
    ["the view off", { ...ON, enabled: false }],
    ["a bad master flag", { ...ON, enabled: "yes" }],
    ["answer missing", { providers: { claude: {} } }],
    ["answer not a boolean", { providers: { claude: { answer: "true" } } }],
    ["reading off", { providers: { claude: { answer: true, read: false } } }],
    ["bad providers", { providers: [] }],
  ])("does nothing with %s", async (_name, conversation) => {
    await setRegistry(conversation);
    expect(await runHook().done).toEqual({ stdout: "", status: 0 });
    expect(await files()).toEqual([]);
  });

  it("does nothing outside a pane of its own", async () => {
    expect(await runHook({ TMUX_PANE: "", AI_MULTI_INSTANCE_ID: INSTANCE_ID }).done).toEqual({ stdout: "", status: 0 });
    expect(await files()).toEqual([]);
  });
});
