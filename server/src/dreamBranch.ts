import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import lockfile from "proper-lockfile";

export class DreamError extends Error {
  constructor(message: string, readonly exitCode: number = 1) {
    super(message);
  }
}

const IDENTITY = { GIT_AUTHOR_NAME: "dream", GIT_AUTHOR_EMAIL: "dream@localhost", GIT_COMMITTER_NAME: "dream", GIT_COMMITTER_EMAIL: "dream@localhost" };

// Explicit env and no hooks/fsmonitor: nothing inherited from the caller can redirect or hook these calls.
export function git(repo: string, args: string[], options: { input?: string; indexFile?: string } = {}): string {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, GIT_NO_REPLACE_OBJECTS: "1", ...IDENTITY };
  if (options.indexFile) {
    env.GIT_INDEX_FILE = options.indexFile;
  }
  const prefix: string[] = ["-C", repo, "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "commit.gpgsign=false"];
  try {
    return execFileSync("git", [...prefix, ...args], { encoding: "utf8", env, input: options.input, stdio: ["pipe", "pipe", "ignore"], maxBuffer: 16 * 1024 * 1024 });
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

export function branchState(repo: string, date: string): "absent" | "exists" {
  const ref = `refs/heads/dream/${date}`;
  if (gitSucceeds(repo, ["symbolic-ref", "-q", ref])) {
    throw new DreamError("dream ref is symbolic");
  }
  return gitSucceeds(repo, ["show-ref", "--verify", "--quiet", ref]) ? "exists" : "absent";
}

export function resolveBase(repo: string): string {
  for (const ref of ["refs/heads/main", "refs/remotes/origin/main"]) {
    if (gitSucceeds(repo, ["show-ref", "--verify", "--quiet", ref])) {
      return git(repo, ["rev-parse", "--verify", `${ref}^{commit}`]).trim();
    }
  }
  throw new DreamError("no main branch to build on");
}

// Absent entries read as empty; any other problem is fatal so a broken base never reads as an empty table.
export function readDreamTree(repo: string, ref: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const line of git(repo, ["ls-tree", ref, "dream/"]).split("\n").filter(Boolean)) {
    const match = /^(\d+) (\w+) ([0-9a-f]{40})\t(.+)$/.exec(line);
    if (!match || match[1] !== "100644" || match[2] !== "blob") {
      throw new DreamError("unexpected entry in dream/ tree");
    }
    files.set(path.basename(match[4]), git(repo, ["cat-file", "blob", match[3]]));
  }
  return files;
}

export function countDreamBranches(repo: string): number {
  return git(repo, ["for-each-ref", "--format=%(refname)", "refs/heads/dream/"]).split("\n").filter(Boolean).length;
}

// Plumbing only: no checkout, no worktree, the caller's index, HEAD and files are never touched.
export async function createDreamBranch(repo: string, date: string, baseSha: string, files: Record<string, string>): Promise<string> {
  const scratch: string = await fs.mkdtemp(path.join(os.tmpdir(), "dream-index-"));
  const indexFile: string = path.join(scratch, "index");
  try {
    git(repo, ["read-tree", baseSha], { indexFile });
    for (const [name, content] of Object.entries(files)) {
      const oid: string = git(repo, ["hash-object", "-w", "--no-filters", "--stdin"], { input: content }).trim();
      git(repo, ["update-index", "--add", "--cacheinfo", `100644,${oid},dream/${name}`], { indexFile });
    }
    const tree: string = git(repo, ["write-tree"], { indexFile }).trim();
    const commit: string = git(repo, ["commit-tree", tree, "-p", baseSha, "-m", `dream: ${date}`]).trim();
    git(repo, ["update-ref", "--no-deref", `refs/heads/dream/${date}`, commit, ""]);
    return commit;
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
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
