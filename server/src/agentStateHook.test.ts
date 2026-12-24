import { spawn, spawnSync } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const hookScript = fileURLToPath(new URL("../scripts/dashboard-agent-state.sh", import.meta.url));
const INSTANCE_ID = "deadbeef";

// The home lives one level inside the root so a path-traversal write ("../x") would land
// inside the root and be seen by the checks below.
let rootDirectory: string;
let homeDirectory: string;

beforeEach(async () => {
  rootDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "ai-mi-hook-"));
  homeDirectory = path.join(rootDirectory, "home");
  await fs.mkdir(homeDirectory);
});

afterEach(async () => {
  await fs.chmod(path.join(homeDirectory, "Library", "Application Support", "ai-multi-instance"), 0o700).catch(() => undefined);
  await fs.rm(rootDirectory, { recursive: true, force: true });
});

function cacheDirectory(): string {
  return path.join(homeDirectory, "Library", "Application Support", "ai-multi-instance");
}

function stateFile(instanceId: string = INSTANCE_ID): string {
  return path.join(cacheDirectory(), `${instanceId}.state.json`);
}

// Explicit full env on purpose: no TMUX_PANE, so the instance id comes from the launch variable.
function runHook(stdin: string, env: Record<string, string> = {}) {
  const result = spawnSync("bash", [hookScript], {
    input: stdin,
    encoding: "utf8",
    timeout: 10_000,
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: homeDirectory,
      AI_MULTI_INSTANCE_ID: INSTANCE_ID,
      ...env,
    },
  });
  return { stdout: result.stdout, status: result.status };
}

async function readState(): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await fs.readFile(stateFile(), "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function listFilesRecursively(directory: string): Promise<string[]> {
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const full = path.join(directory, entry.name);
      return entry.isDirectory() ? listFilesRecursively(full) : [full];
    })
  );
  return nested.flat();
}

const mappedEvents: [string, Record<string, unknown>, string][] = [
  ["PermissionRequest", { hook_event_name: "PermissionRequest", tool_name: "Bash" }, "waiting"],
  ["Notification permission_prompt", { hook_event_name: "Notification", notification_type: "permission_prompt" }, "waiting"],
  ["Notification elicitation_dialog", { hook_event_name: "Notification", notification_type: "elicitation_dialog" }, "waiting"],
  ["Notification agent_needs_input", { hook_event_name: "Notification", notification_type: "agent_needs_input" }, "waiting"],
  ["PreToolUse AskUserQuestion", { hook_event_name: "PreToolUse", tool_name: "AskUserQuestion" }, "waiting"],
  ["Notification idle_prompt", { hook_event_name: "Notification", notification_type: "idle_prompt" }, "idle"],
  ["UserPromptSubmit", { hook_event_name: "UserPromptSubmit", prompt: "hello" }, "working"],
  ["PostToolUse", { hook_event_name: "PostToolUse", tool_name: "Bash" }, "working"],
  ["PostToolUseFailure", { hook_event_name: "PostToolUseFailure", tool_name: "Bash" }, "working"],
  ["Stop", { hook_event_name: "Stop" }, "idle"],
  ["StopFailure", { hook_event_name: "StopFailure" }, "idle"],
  ["SessionStart startup", { hook_event_name: "SessionStart", source: "startup" }, "idle"],
  ["SessionStart resume", { hook_event_name: "SessionStart", source: "resume" }, "idle"],
  ["SessionStart clear", { hook_event_name: "SessionStart", source: "clear" }, "idle"],
];

describe("agent state hook script: event mapping", () => {
  it.each(mappedEvents)("%s writes the state file and prints nothing", async (_name, payload, expectedState) => {
    const { stdout, status } = runHook(JSON.stringify({ session_id: "sess-1", ...payload }));

    expect(status).toBe(0);
    expect(stdout).toBe("");
    const written = await readState();
    expect(written).not.toBeNull();
    expect(written).toMatchObject({ state: expectedState, sessionId: "sess-1", event: payload.hook_event_name });
    expect(written).toHaveProperty("paneJobPid");
    expect(Number.isNaN(Date.parse(String(written?.updatedAt)))).toBe(false);
  });

  it.each([
    ["an unknown notification type", { hook_event_name: "Notification", notification_type: "auth_success" }],
    ["a compact session start", { hook_event_name: "SessionStart", source: "compact" }],
    ["an unrelated event", { hook_event_name: "SubagentStop" }],
    ["a PreToolUse for another tool", { hook_event_name: "PreToolUse", tool_name: "Bash" }],
  ])("%s writes nothing", async (_name, payload) => {
    const { stdout, status } = runHook(JSON.stringify({ session_id: "sess-1", ...payload }));

    expect(status).toBe(0);
    expect(stdout).toBe("");
    expect(await readState()).toBeNull();
  });

  it("keeps the previous state when an ignored event arrives", async () => {
    runHook(JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "s" }));
    runHook(JSON.stringify({ hook_event_name: "SessionStart", source: "compact", session_id: "s" }));

    expect(await readState()).toMatchObject({ state: "working" });
  });

  it("overwrites the previous state with the latest event", async () => {
    runHook(JSON.stringify({ hook_event_name: "PermissionRequest", session_id: "s" }));
    runHook(JSON.stringify({ hook_event_name: "PostToolUse", session_id: "s" }));

    expect(await readState()).toMatchObject({ state: "working", event: "PostToolUse" });
  });

  it("session end with no earlier file still exits 0 and prints nothing", () => {
    const { stdout, status } = runHook(JSON.stringify({ hook_event_name: "SessionEnd" }));

    expect(status).toBe(0);
    expect(stdout).toBe("");
  });
});

describe("agent state hook script: since", () => {
  // Seeded with an old time: two runs within one second would otherwise pass vacuously.
  const OLD = "2020-01-01T00:00:00Z";
  const seed = async (overrides: Record<string, unknown>): Promise<void> => {
    await fs.mkdir(cacheDirectory(), { recursive: true });
    const previous = { state: "waiting", sessionId: "s", paneJobPid: null, event: "PermissionRequest", updatedAt: OLD, since: OLD };
    await fs.writeFile(stateFile(), JSON.stringify({ ...previous, ...overrides }));
  };

  it("keeps it while the state repeats", async () => {
    await seed({});
    runHook(JSON.stringify({ hook_event_name: "Notification", notification_type: "permission_prompt", session_id: "s" }));

    const written = await readState();
    expect(written?.since).toBe(OLD);
    expect(written?.updatedAt).not.toBe(OLD);
  });

  it.each([
    ["the state changed", { state: "working" }],
    ["the session changed", { sessionId: "other" }],
    ["the pane job changed", { paneJobPid: 123 }],
    ["the previous file has no since", { since: undefined }],
  ])("restarts it when %s", async (_name, previous) => {
    await seed(previous);
    runHook(JSON.stringify({ hook_event_name: "PermissionRequest", session_id: "s" }));

    const written = await readState();
    expect(written?.since).toBe(written?.updatedAt);
  });

  it("restarts it after flapping back to the same state", async () => {
    await seed({});
    runHook(JSON.stringify({ hook_event_name: "PostToolUse", session_id: "s" }));
    runHook(JSON.stringify({ hook_event_name: "PermissionRequest", session_id: "s" }));

    expect((await readState())?.since).not.toBe(OLD);
  });

  it("still writes the state over a corrupt previous file", async () => {
    await fs.mkdir(cacheDirectory(), { recursive: true });
    await fs.writeFile(stateFile(), "{not json");
    runHook(JSON.stringify({ hook_event_name: "Stop", session_id: "s" }));

    const written = await readState();
    expect(written?.state).toBe("idle");
    expect(written?.since).toBe(written?.updatedAt);
  });
});

describe("agent state hook script: never blocks or breaks the agent", () => {
  it.each([
    ["empty stdin", ""],
    ["invalid JSON", "{not json"],
    ["JSON that is not an object", "42"],
  ])("exits 0 with empty stdout on %s and writes nothing", async (_name, input) => {
    const { stdout, status } = runHook(input);

    expect(status).toBe(0);
    expect(stdout).toBe("");
    expect(await readState()).toBeNull();
  });

  it("exits 0 with empty stdout and writes nothing when there is no instance id", async () => {
    const { stdout, status } = runHook(JSON.stringify({ hook_event_name: "Stop" }), { AI_MULTI_INSTANCE_ID: "" });

    expect(status).toBe(0);
    expect(stdout).toBe("");
    expect(await readState()).toBeNull();
  });

  it("exits 0 with empty stdout when the cache directory cannot be created", async () => {
    // A plain file where the Library folder should be makes mkdir -p fail.
    await fs.writeFile(path.join(homeDirectory, "Library"), "not a directory");

    const { stdout, status } = runHook(JSON.stringify({ hook_event_name: "Stop", session_id: "s" }));

    expect(status).toBe(0);
    expect(stdout).toBe("");
  });

  it("exits 0 with empty stdout when the cache directory is read-only", async () => {
    await fs.mkdir(cacheDirectory(), { recursive: true });
    await fs.chmod(cacheDirectory(), 0o500);

    const { stdout, status } = runHook(JSON.stringify({ hook_event_name: "Stop", session_id: "s" }));

    expect(status).toBe(0);
    expect(stdout).toBe("");
  });

  it.each(["../x", "../../escape", "a/b", "DEADBEEF", "deadbee", "deadbeef0", "dead beef"])(
    "refuses the instance id %j and writes no state file anywhere",
    async (hostileId) => {
      const { stdout, status } = runHook(JSON.stringify({ hook_event_name: "Stop", session_id: "s" }), {
        AI_MULTI_INSTANCE_ID: hostileId,
      });

      expect(status).toBe(0);
      expect(stdout).toBe("");
      const stateFiles = (await listFilesRecursively(rootDirectory)).filter((file) => file.endsWith(".state.json"));
      expect(stateFiles).toEqual([]);
    }
  );

  it("keeps the state file valid JSON when the payload carries hostile quotes and newlines", async () => {
    const hostile = 'say "hi"\n\\"; echo pwned #\n\t$(touch /tmp/pwned) `x`';
    const { stdout, status } = runHook(
      JSON.stringify({ hook_event_name: "Notification", notification_type: "permission_prompt", session_id: hostile, message: hostile })
    );

    expect(status).toBe(0);
    expect(stdout).toBe("");
    const written = await readState();
    expect(written).toMatchObject({ state: "waiting" });
    expect(written).toMatchObject({ notification: "permission_prompt" });
    expect(Object.keys(written ?? {}).sort()).toEqual(["event", "notification", "paneJobPid", "sessionId", "since", "state", "updatedAt"]);
  });

  it("never stores prompt text in any file of the cache directory, log included", async () => {
    const secretPrompt = "UNIQUE-PRIVATE-PROMPT-7f3a9c";
    runHook(JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "s", prompt: secretPrompt }));
    // paths that fail and may log: broken JSON containing the text, and a refused id
    runHook(`{"prompt":"${secretPrompt}`);
    runHook(JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt: secretPrompt }), { AI_MULTI_INSTANCE_ID: "../x" });

    const files = await listFilesRecursively(cacheDirectory());
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(await fs.readFile(file, "utf8")).not.toContain(secretPrompt);
    }
  });

  it("leaves no temporary files behind after a write", async () => {
    runHook(JSON.stringify({ hook_event_name: "Stop", session_id: "s" }));

    const leftovers = (await fs.readdir(cacheDirectory())).filter((name) => name.startsWith("."));
    expect(leftovers).toEqual([]);
  });

  it("keeps the state directory private to the user, even when it already existed with wider permissions", async () => {
    await fs.mkdir(cacheDirectory(), { recursive: true });
    await fs.chmod(cacheDirectory(), 0o755);

    runHook(JSON.stringify({ hook_event_name: "Stop", session_id: "s" }));

    const directoryMode: number = (await fs.stat(cacheDirectory())).mode & 0o777;
    const fileMode: number = (await fs.stat(stateFile())).mode & 0o777;
    expect(directoryMode).toBe(0o700);
    expect(fileMode & 0o077).toBe(0);
  });
});

// Payload shapes taken from Claude Code 2.1.350.
describe("agent state hook script: background work, failures and endings", () => {
  const send = (payload: Record<string, unknown>): void => void runHook(JSON.stringify({ session_id: "s", ...payload }));
  const prompt = (text: string): void => send({ hook_event_name: "UserPromptSubmit", prompt: text });
  const stop = (extra: Record<string, unknown> = {}): void => send({ hook_event_name: "Stop", ...extra });
  const subagent = (event: "SubagentStart" | "SubagentStop", id: string): void => send({ hook_event_name: event, agent_id: id });
  const backgroundShell = (id: string): void =>
    send({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { run_in_background: true }, tool_response: { backgroundTaskId: id } });

  it("keeps the ids of live subagents and background shells until each one ends", async () => {
    prompt("go");
    subagent("SubagentStart", "a1");
    subagent("SubagentStart", "a2");
    backgroundShell("b1");
    expect((await readState())?.background).toEqual(["a1", "a2", "b1"]);

    subagent("SubagentStop", "a1");
    subagent("SubagentStop", "a1");
    prompt("<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>");
    expect((await readState())?.background).toEqual(["a2"]);
  });

  it("takes the running list of a main Stop as the truth", async () => {
    prompt("go");
    subagent("SubagentStart", "lost");
    stop({ background_tasks: [{ id: "b9", type: "shell", status: "running" }, { id: "old", type: "shell", status: "completed" }] });
    expect((await readState())?.background).toEqual(["b9"]);
    stop({ background_tasks: [] });
    expect((await readState())?.background).toBeUndefined();
  });

  it("never writes anything that is not an id into the list", async () => {
    prompt("go");
    subagent("SubagentStart", "a private sentence");
    backgroundShell("$(rm -rf)");
    expect((await readState())?.background).toBeUndefined();
  });

  it("loses no id when subagents start at once", async () => {
    prompt("go");
    const ids: string[] = ["a1", "a2", "a3", "a4", "a5", "a6"];
    await Promise.all(
      ids.map(
        (id) =>
          new Promise<void>((resolve) => {
            const hook = spawn("bash", [hookScript], {
              env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: homeDirectory, AI_MULTI_INSTANCE_ID: INSTANCE_ID },
            });
            hook.on("close", () => resolve());
            hook.stdin.end(JSON.stringify({ session_id: "s", hook_event_name: "SubagentStart", agent_id: id }));
          })
      )
    );
    expect(((await readState())?.background as string[]).sort()).toEqual(ids);
  });

  it("leaves an idle parent idle while its subagent uses tools", async () => {
    prompt("go");
    subagent("SubagentStart", "a1");
    stop();
    const before = await readState();
    send({ hook_event_name: "PostToolUse", tool_name: "Read", agent_id: "a1" });
    expect(await readState()).toEqual(before);
  });

  it("returns to what it was once a subagent's question is answered", async () => {
    stop();
    send({ hook_event_name: "PermissionRequest", tool_name: "Bash", agent_id: "a1" });
    send({ hook_event_name: "Notification", notification_type: "permission_prompt" });
    expect(await readState()).toMatchObject({ state: "waiting" });
    send({ hook_event_name: "PostToolUse", tool_name: "Bash", agent_id: "a1" });
    expect(await readState()).toMatchObject({ state: "idle" });
  });

  it("stamps a person's prompt in milliseconds, keeps it, and ignores harness notices", async () => {
    const before: number = Date.now();
    prompt("go");
    const stamped = (await readState())?.promptedAt as number;
    expect(stamped).toBeGreaterThanOrEqual(before);
    expect(stamped).toBeLessThanOrEqual(Date.now());
    stop();
    prompt('<agent-message from="a1">done</agent-message>');
    expect((await readState())?.promptedAt).toBe(stamped);
  });

  it.each([
    ["rate_limit", { resets_at: "2026-12-16T20:00:00Z" }, { type: "rate_limit", resetsAt: "2026-12-16T20:00:00Z" }],
    ["overloaded", { error_details: "resets 3pm" }, { type: "overloaded" }],
  ])("keeps the %s failure of a stopped turn until the next one", async (error, extra, failure) => {
    prompt("go");
    send({ hook_event_name: "StopFailure", error, ...extra });
    send({ hook_event_name: "Notification", notification_type: "idle_prompt" });
    expect(await readState()).toMatchObject({ state: "idle", failure });
    prompt("again");
    expect((await readState())?.failure).toBeUndefined();
  });

  it("records the end of a session with its reason", async () => {
    stop();
    send({ hook_event_name: "SessionEnd", reason: "prompt_input_exit" });
    expect(await readState()).toMatchObject({ state: "ended", endReason: "prompt_input_exit" });
  });
});

describe("agent state hook script: delivery marker", () => {
  const MARKER = "DONE MI-67 abc1234";
  const send = (payload: Record<string, unknown>) => runHook(JSON.stringify({ session_id: "s", ...payload }));
  const stop = (message: unknown) => send({ hook_event_name: "Stop", last_assistant_message: message });

  it.each([
    ["alone", MARKER],
    ["on its own line mid-message", `Finished.\n${MARKER}\nAnything else?`],
    ["with trailing spaces", `${MARKER}  \n`],
  ])("stores only key, sha and time for a marker %s", async (_name, message) => {
    stop(message);

    const written = await readState();
    expect(written?.delivery).toEqual({ key: "MI-67", sha: "abc1234", deliveredAt: written?.updatedAt });
    expect(await fs.readFile(stateFile(), "utf8")).not.toContain("Finished");
  });

  it.each([
    ["no marker", "All finished."],
    ["a marker inside a sentence", `I wrote ${MARKER} to the file`],
    ["a bad sha", "DONE MI-67 nothex!"],
    ["a non-string message", { text: MARKER }],
  ])("stores no delivery for %s", async (_name, message) => {
    const { status } = stop(message);

    expect(status).toBe(0);
    expect(await readState()).toMatchObject({ state: "idle" });
    expect(await readState()).not.toHaveProperty("delivery");
  });

  it("writes nothing for a malformed payload", async () => {
    const { status } = runHook(`{"hook_event_name":"Stop","last_assistant_message":"${MARKER}`);

    expect(status).toBe(0);
    expect(await readState()).toBeNull();
  });

  it("keeps the delivery through an idle prompt and clears it on a new turn", async () => {
    stop(MARKER);
    send({ hook_event_name: "Notification", notification_type: "idle_prompt" });
    expect(await readState()).toHaveProperty("delivery.sha", "abc1234");

    send({ hook_event_name: "UserPromptSubmit" });
    expect(await readState()).not.toHaveProperty("delivery");
    expect(await readState()).toHaveProperty("turnStartedAt");
  });

  it.each([
    ["a tool run from idle", { hook_event_name: "PostToolUse" }],
    ["a new session start", { hook_event_name: "SessionStart", source: "clear" }],
  ])("clears the delivery on %s", async (_name, event) => {
    stop(MARKER);
    send(event);

    expect(await readState()).not.toHaveProperty("delivery");
  });

  it("keeps the turn start across a permission answer", async () => {
    // A `date` that moves one second on every call, so a rewritten turnStartedAt would differ.
    const shim = path.join(rootDirectory, "bin");
    await fs.mkdir(shim);
    await fs.writeFile(
      path.join(shim, "date"),
      `#!/bin/sh\nc="${rootDirectory}/tick"\nn=$(($(cat "$c" 2>/dev/null || echo 0) + 1))\necho $n > "$c"\nprintf '2026-01-01T00:00:%02dZ\\n' $n\n`,
      { mode: 0o755 },
    );
    const sendTicking = (payload: Record<string, unknown>) =>
      runHook(JSON.stringify({ session_id: "s", ...payload }), { PATH: `${shim}:${process.env.PATH ?? "/usr/bin:/bin"}` });
    sendTicking({ hook_event_name: "UserPromptSubmit" });
    const started = (await readState())?.turnStartedAt;
    expect(started).toMatch(/^2026-01-01T00:00:\d\dZ$/);
    sendTicking({ hook_event_name: "PermissionRequest" });
    sendTicking({ hook_event_name: "PostToolUse" });

    expect((await readState())?.turnStartedAt).toBe(started);
  });

  it("uses a configured marker and survives a broken one", async () => {
    await fs.mkdir(cacheDirectory(), { recursive: true });
    const config = path.join(cacheDirectory(), "delivery.json");
    await fs.writeFile(config, JSON.stringify({ marker: "^SHIPPED [A-Z]+-[0-9]+ [0-9a-f]+$" }));
    stop("SHIPPED AB-1 deadbee");
    expect(await readState()).toHaveProperty("delivery.key", "AB-1");

    await fs.writeFile(config, JSON.stringify({ marker: "(" }));
    send({ hook_event_name: "UserPromptSubmit" });
    stop(MARKER);
    expect(await readState()).toHaveProperty("delivery.key", "MI-67");
  });
});

describe("agent state hook script: waits, notices and background ends", () => {
  const send = (payload: Record<string, unknown>) => runHook(JSON.stringify({ session_id: "s", ...payload }));
  const bash = (event: string, command: string, extra: Record<string, unknown> = {}) =>
    send({ hook_event_name: event, tool_name: "Bash", tool_input: { command }, ...extra });
  const seed = (fields: Record<string, unknown>) =>
    fs.writeFile(stateFile(), JSON.stringify({ sessionId: "s", paneJobPid: null, updatedAt: "2026-01-01T00:00:00Z", since: "2026-01-01T00:00:00Z", ...fields }));

  it.each([
    ["the main agent", {}],
    ["another subagent", { agent_id: "a2" }],
  ])("keeps a permission open when a command of %s ends, and clears it with its own", async (_name, extra) => {
    send({ hook_event_name: "UserPromptSubmit", prompt: "go" });
    bash("PermissionRequest", "make b");
    const asked = await readState();
    bash("PostToolUse", "make a", extra);
    expect(await readState()).toMatchObject({ state: "waiting", since: asked?.since, updatedAt: asked?.updatedAt });
    bash("PostToolUse", "make b");
    expect(await readState()).toMatchObject({ state: "working" });
    expect(await fs.readFile(stateFile(), "utf8")).not.toContain("make ");
  });

  it("clears a question whose input gained the answers", async () => {
    send({ hook_event_name: "PreToolUse", tool_name: "AskUserQuestion", tool_input: { questions: [1] } });
    send({ hook_event_name: "PostToolUse", tool_name: "AskUserQuestion", tool_input: { questions: [1], answers: { q: "yes" } } });
    expect(await readState()).toMatchObject({ state: "working" });
  });

  it("still counts a background command that starts while a permission is open", async () => {
    bash("PermissionRequest", "make b");
    bash("PostToolUse", "make a", { tool_response: { backgroundTaskId: "b9" } });
    expect(await readState()).toMatchObject({ state: "waiting", background: ["b9"] });
  });

  it.each(["<task-notification><task-id>b1</task-id></task-notification>", '<agent-message from="a1">done</agent-message>'])(
    "keeps a delivery through the turn of the notice %s, and drops it on a person's prompt",
    async (notice) => {
      send({ hook_event_name: "Stop", last_assistant_message: "DONE MI-67 abc1234" });
      send({ hook_event_name: "UserPromptSubmit", prompt: notice });
      bash("PostToolUse", "ls");
      send({ hook_event_name: "Stop" });
      expect(await readState()).toHaveProperty("delivery.sha", "abc1234");
      send({ hook_event_name: "UserPromptSubmit", prompt: "one more thing" });
      expect(await readState()).not.toHaveProperty("delivery");
    }
  );

  it.each([
    ["the last subagent ends", { background: ["a1"] }, true],
    ["one of two ends", { background: ["a1", "a2"] }, false],
    ["an unknown one ends", {}, false],
    ["the turn had failed", { background: ["a1"], failure: { type: "overloaded" } }, false],
  ])("restarts since on an idle session when %s: %j", async (_name, fields, restarts) => {
    await fs.mkdir(cacheDirectory(), { recursive: true });
    await seed({ state: "idle", ...fields });
    send({ hook_event_name: "SubagentStop", agent_id: "a1" });
    expect((await readState())?.since !== "2026-01-01T00:00:00Z").toBe(restarts);
  });
});
