import { execFileSync } from "node:child_process";
import path from "node:path";
import lockfile from "proper-lockfile";

export class DreamError extends Error {
  constructor(message: string, readonly exitCode: number = 1) {
    super(message);
  }
}

// Read only. Explicit env and no hooks/fsmonitor: nothing inherited from the caller can redirect or hook these calls.
export function git(repo: string, args: string[]): string {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, GIT_NO_REPLACE_OBJECTS: "1" };
  const prefix: string[] = ["-C", repo, "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];
  try {
    return execFileSync("git", [...prefix, ...args], { encoding: "utf8", env, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 16 * 1024 * 1024 });
  } catch {
    throw new DreamError(`git ${args[0]} failed`);
  }
}

export function gitSucceeds(repo: string, args: string[]): boolean {
  try {
    git(repo, args);
    return true;
  } catch {
    return false;
  }
}

export function resolveBase(repo: string): string {
  for (const ref of ["refs/heads/main", "refs/remotes/origin/main"]) {
    if (gitSucceeds(repo, ["show-ref", "--verify", "--quiet", ref])) {
      return git(repo, ["rev-parse", "--verify", `${ref}^{commit}`]).trim();
    }
  }
  throw new DreamError("no main branch to read");
}

// One lock per repository (shared by every worktree and data dir); a second run fails fast.
export async function withRepoLock<T>(repo: string, work: () => Promise<T>): Promise<T> {
  const commonDirectory: string = git(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim();
  let release: () => Promise<void>;
  try {
    release = await lockfile.lock(commonDirectory, {
      lockfilePath: path.join(commonDirectory, "dream.lock"),
      stale: 10 * 60 * 1000,
      onCompromised: () => console.error("dream lock compromised"),
    });
  } catch {
    throw new DreamError("another dream run holds the lock");
  }
  try {
    return await work();
  } finally {
    await release().catch(() => undefined);
  }
}
