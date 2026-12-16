// Test support for the dream suites: a temp world (repo, data dir, projects dir) and a stub
// `claude` executable that replays recorded replies, so no real model call can ever happen.
import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

export const DAY = "2026-12-01";

export interface World {
  root: string;
  repo: string;
  dataDir: string;
  projectsDir: string;
  stubDir: string;
  claudeBin: string;
  drvrBin: string;
  managedDir: string;
  cleanup: () => Promise<void>;
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } }).trim();
}

export function localIso(hour: number, date: string = DAY): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(year, month - 1, day, hour, 0, 0).toISOString();
}

// Recorded transcript shape: one JSON event per line.
export function transcript(events: Array<Record<string, unknown>>): string {
  return events.map((event) => JSON.stringify(event)).join("\n") + "\n";
}

export function userText(text: string, hour = 10, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { type: "user", timestamp: localIso(hour), message: { role: "user", content: text }, ...extra };
}

export function bashToolUse(id: string, command: string, hour = 10): Record<string, unknown> {
  return {
    type: "assistant",
    timestamp: localIso(hour),
    message: { role: "assistant", content: [{ type: "tool_use", id, name: "Bash", input: { command } }] },
  };
}

export function toolResult(id: string, content: string, isError: boolean, hour = 10): Record<string, unknown> {
  return {
    type: "user",
    timestamp: localIso(hour),
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, is_error: isError, content }] },
  };
}

export function envelope(reply: unknown, cost: number | null = 0.01, isError = false): string {
  const body: Record<string, unknown> = { type: "result", is_error: isError, result: typeof reply === "string" ? reply : JSON.stringify(reply) };
  if (cost !== null) {
    body.total_cost_usd = cost;
  }
  return JSON.stringify(body);
}

export async function makeWorld(): Promise<World> {
  const root: string = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "dream-")));
  const repo: string = path.join(root, "repo");
  const dataDir: string = path.join(root, "data");
  const projectsDir: string = path.join(root, "projects");
  const stubDir: string = path.join(root, "stub");
  const managedDir: string = path.join(root, "managed-absent");
  await fs.mkdir(repo, { recursive: true });
  await fs.mkdir(projectsDir, { recursive: true });
  await fs.mkdir(path.join(stubDir, "replies"), { recursive: true });
  git(root, "init", "-q", "-b", "main", repo);
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "user.email", "test@example.com");
  await fs.writeFile(path.join(repo, "README.md"), "hello\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  const claudeBin: string = path.join(stubDir, "claude");
  // Records argv (one entry per line, so an empty argument is visible), stdin, and replays reply-N.
  const script: string = `#!/bin/bash
D="${stubDir}"
if [ "$1" = "--help" ]; then cat "$D/help.txt"; exit 0; fi
N=$(( $(cat "$D/count" 2>/dev/null || echo 0) + 1 ))
echo $N > "$D/count"
{ printf '%s\\n' "$@"; } > "$D/argv-$N.txt"
pwd > "$D/cwd-$N.txt"
env > "$D/env-$N.txt"
cat > "$D/stdin-$N.txt"
if [ -f "$D/exit-$N" ]; then cat "$D/replies/$N.json"; exit $(cat "$D/exit-$N"); fi
cat "$D/replies/$N.json"
`;
  await fs.writeFile(claudeBin, script, { mode: 0o755 });
  await fs.writeFile(path.join(stubDir, "help.txt"), "  --tools\n  --safe-mode\n  --effort\n  --no-session-persistence\n  --permission-mode\n  --output-format\n  --model\n");
  // Stands in for drvr: keeps argv and the findings file of each intake, exits with drvr-exit.
  const drvrBin: string = path.join(stubDir, "drvr");
  await fs.writeFile(
    drvrBin,
    `#!/bin/bash
D="${stubDir}"
N=$(( $(cat "$D/intake-count" 2>/dev/null || echo 0) + 1 ))
echo $N > "$D/intake-count"
printf '%s\\n' "$@" > "$D/intake-argv-$N.txt"
cp "$2" "$D/intake-$N.jsonl"
exit $(cat "$D/drvr-exit" 2>/dev/null || echo 0)
`,
    { mode: 0o755 },
  );
  return {
    root,
    repo,
    dataDir,
    projectsDir,
    stubDir,
    drvrBin,
    claudeBin,
    managedDir,
    cleanup: () => fs.rm(root, { recursive: true, force: true }),
  };
}

export async function setReplies(world: World, replies: string[], exitCodes: Record<number, number> = {}): Promise<void> {
  await fs.rm(path.join(world.stubDir, "count"), { force: true });
  for (const [index, reply] of replies.entries()) {
    await fs.writeFile(path.join(world.stubDir, "replies", `${index + 1}.json`), reply);
  }
  for (const [call, code] of Object.entries(exitCodes)) {
    await fs.writeFile(path.join(world.stubDir, `exit-${call}`), String(code));
  }
}

async function counter(world: World, name: string): Promise<number> {
  try {
    return Number((await fs.readFile(path.join(world.stubDir, name), "utf8")).trim());
  } catch {
    return 0;
  }
}

export const callCount = (world: World): Promise<number> => counter(world, "count");
export const intakeCount = (world: World): Promise<number> => counter(world, "intake-count");

export async function setDrvrExit(world: World, code: number): Promise<void> {
  await fs.writeFile(path.join(world.stubDir, "drvr-exit"), String(code));
}

export async function stubFile(world: World, name: string): Promise<string> {
  return fs.readFile(path.join(world.stubDir, name), "utf8");
}

// Registers an instance location and writes a transcript for it into the projects dir.
export async function addSession(world: World, location: string, sessionId: string, contents: string): Promise<string> {
  const folder: string = path.join(world.projectsDir, location.replace(/[^A-Za-z0-9]/g, "-"));
  await fs.mkdir(folder, { recursive: true });
  const file: string = path.join(folder, `${sessionId}.jsonl`);
  await fs.writeFile(file, contents);
  // Far-future mtime so sessions "of" a later test date still pass the selection by mtime.
  await fs.utimes(file, new Date(2030, 0, 1), new Date(2030, 0, 1));
  return file;
}

export async function writeState(world: World, state: Record<string, unknown>): Promise<void> {
  await fs.mkdir(world.dataDir, { recursive: true });
  await fs.writeFile(path.join(world.dataDir, "instances.json"), JSON.stringify(state));
}

export function dashboardState(locations: string[], instances: string[] = locations, sessionsByKey: Record<string, string> = {}): Record<string, unknown> {
  return {
    schemaVersion: 2,
    config: { locations, enabledProviders: ["claude"] },
    instances: instances.map((locationPath, index) => ({ id: `i${index}`, label: "agent", locationPath, provider: "claude" })),
    sessionsByKey,
  };
}
