import { promises as fs } from "node:fs";
import path from "node:path";
import lockfile from "proper-lockfile";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DreamError, runDream, type DreamOptions } from "./dream";
import {
  addSession,
  callCount,
  dashboardState,
  DAY,
  envelope,
  git,
  localIso,
  makeWorld,
  setReplies,
  transcript,
  userText,
  writeState,
  type World,
} from "./fixtures/dream/kit";

const NEXT_DAY = "2026-12-02";
let world: World;

beforeEach(async () => {
  world = await makeWorld();
  await writeState(world, dashboardState([world.repo]));
});
afterEach(async () => {
  await world.cleanup();
});

function options(overrides: Partial<DreamOptions> = {}): DreamOptions {
  return {
    date: DAY,
    repo: world.repo,
    dataDir: world.dataDir,
    projectsDir: world.projectsDir,
    claudeBin: world.claudeBin,
    managedSettingsDir: world.managedDir,
    ...overrides,
  };
}

const ANALYZER = envelope({ snags: [{ category: "test-gap", what: "A test was missing", quote: "no test for this" }] });
const organizer = (date: string): string => envelope({ proposals: [{ snag: "S1", file: "REVIEW.md", add: `- test-gap rule of ${date}` }] });
const ORGANIZER = organizer(DAY);

// Replaces earlier sessions with `count` sessions of this repository on the given date.
async function sessionsOn(date: string, count = 2): Promise<void> {
  await fs.rm(world.projectsDir, { recursive: true, force: true });
  for (let index = 0; index < count; index += 1) {
    await addSession(world, world.repo, `${date}-${index}`, transcript([userText(`no test for this ${index}`, 10, { timestamp: localIso(10, date) })]));
  }
}

async function night(date: string, count = 2): Promise<void> {
  await sessionsOn(date, count);
  await setReplies(world, [...Array(count).fill(ANALYZER), organizer(date)]);
  await runDream(options({ date }));
}

function show(file: string, ref: string): string {
  return git(world.repo, "show", `${ref}:dream/${file}`);
}

// Real git repos per test: fast alone, past the 5 s default when parallel Autos load the CPU
describe("branch creation", { timeout: 20_000 }, () => {
  it("commits one commit on main's tip with a fixed identity while another branch is checked out, touching nothing else", async () => {
    git(world.repo, "checkout", "-q", "-b", "feature");
    await fs.writeFile(path.join(world.repo, "wip.txt"), "uncommitted\n");
    const mainTip: string = git(world.repo, "rev-parse", "main");
    const before = { head: git(world.repo, "rev-parse", "HEAD"), status: git(world.repo, "status", "--porcelain"), worktrees: git(world.repo, "worktree", "list") };
    await sessionsOn(DAY);
    await setReplies(world, [ANALYZER, ANALYZER, ORGANIZER]);
    const outcome = await runDream(options());
    expect(outcome.status).toBe("branch");
    expect(git(world.repo, "rev-parse", `dream/${DAY}^`)).toBe(mainTip);
    expect(git(world.repo, "rev-list", "--count", `main..dream/${DAY}`)).toBe("1");
    expect(git(world.repo, "log", "-1", "--format=%an|%ae|%cn|%s", `dream/${DAY}`)).toBe(`dream|dream@localhost|dream|dream: ${DAY}`);
    expect(git(world.repo, "ls-tree", "-r", "--name-only", `dream/${DAY}`).split("\n").sort()).toEqual(
      ["README.md", "dream/learnings.md", "dream/proposals.md", `dream/report-${DAY}.md`].sort()
    );
    expect(git(world.repo, "rev-parse", "main")).toBe(mainTip);
    expect({ head: git(world.repo, "rev-parse", "HEAD"), status: git(world.repo, "status", "--porcelain"), worktrees: git(world.repo, "worktree", "list") }).toEqual(before);
    expect(show("proposals.md", `dream/${DAY}`)).toContain(`- test-gap rule of ${DAY}`);
  });

  it("ignores hooks, filters, inherited GIT_* identity and a pre-existing index", async () => {
    const marker: string = path.join(world.root, "hook-ran");
    for (const hook of ["pre-commit", "post-checkout", "reference-transaction", "post-commit"]) {
      const file: string = path.join(world.repo, ".git", "hooks", hook);
      await fs.writeFile(file, `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 });
    }
    await fs.writeFile(path.join(world.repo, ".gitattributes"), "dream/* filter=spoil\n");
    git(world.repo, "config", "filter.spoil.clean", "sed s/test-gap/SPOILED/g");
    git(world.repo, "add", ".gitattributes");
    git(world.repo, "commit", "-q", "-m", "attrs");
    await fs.rm(marker, { force: true });
    process.env.GIT_AUTHOR_NAME = "Intruder";
    process.env.GIT_COMMITTER_EMAIL = "intruder@example.com";
    try {
      await sessionsOn(DAY);
      await setReplies(world, [ANALYZER, ANALYZER, ORGANIZER]);
      await runDream(options());
    } finally {
      delete process.env.GIT_AUTHOR_NAME;
      delete process.env.GIT_COMMITTER_EMAIL;
    }
    await expect(fs.stat(marker)).rejects.toThrow();
    expect(show("learnings.md", `dream/${DAY}`)).not.toContain("SPOILED");
    expect(git(world.repo, "log", "-1", "--format=%an|%ce", `dream/${DAY}`)).toBe("dream|dream@localhost");
  });

  it("rejects a symbolic dream ref and a missing or unresolvable main", async () => {
    git(world.repo, "symbolic-ref", `refs/heads/dream/${DAY}`, "refs/heads/main");
    await sessionsOn(DAY);
    await setReplies(world, [ANALYZER, ANALYZER, ORGANIZER]);
    await expect(runDream(options())).rejects.toBeInstanceOf(DreamError);
    expect(await callCount(world)).toBe(0);
    git(world.repo, "symbolic-ref", "--delete", `refs/heads/dream/${DAY}`);
    git(world.repo, "branch", "-m", "main", "trunk");
    await expect(runDream(options())).rejects.toMatchObject({ exitCode: 1 });
    expect(await callCount(world)).toBe(0);
  });

  it("leaves no branch when a failure comes after the model calls", async () => {
    await sessionsOn(DAY, 1);
    await setReplies(world, [ANALYZER, envelope("garbage")]);
    await expect(runDream(options())).rejects.toBeInstanceOf(DreamError);
    expect(git(world.repo, "branch", "--list", "dream/*")).toBe("");
    expect(git(world.repo, "worktree", "list").split("\n")).toHaveLength(1);
  });
});

// Two dream runs per test, same reason as above.
describe("nights", { timeout: 20_000 }, () => {
  it("exits with the existing branch and zero calls on a rerun, and repairs a missing local copy", async () => {
    await night(DAY);
    await fs.rm(path.join(world.dataDir, "dreams", `${DAY}.md`));
    const outcome = await runDream(options());
    expect(outcome.status).toBe("exists");
    expect(await callCount(world)).toBe(3);
    expect(await fs.readFile(path.join(world.dataDir, "dreams", `${DAY}.md`), "utf8")).toBe(show(`report-${DAY}.md`, `dream/${DAY}`) + "\n");
  });

  it("builds every night on main, so two unmerged nights share a parent and do not carry each other", async () => {
    await night(DAY);
    await night(NEXT_DAY);
    expect(git(world.repo, "rev-parse", `dream/${NEXT_DAY}^`)).toBe(git(world.repo, "rev-parse", "main"));
    expect(show("learnings.md", `dream/${NEXT_DAY}`)).toContain(`- ${NEXT_DAY} | test-gap`);
    expect(show("learnings.md", `dream/${NEXT_DAY}`)).not.toContain(`- ${DAY} |`);
    expect(show("report-" + NEXT_DAY + ".md", `dream/${NEXT_DAY}`)).toContain("- dream branches present: 1");
  });

  for (const method of ["merge commit", "squash"]) {
    it(`accumulates after night 1 is merged by ${method}, keeps old learnings and proposals, and refuses the merged date`, async () => {
      await night(DAY);
      if (method === "squash") {
        git(world.repo, "merge", "-q", "--squash", `dream/${DAY}`);
        git(world.repo, "commit", "-q", "-m", "squash dream");
      } else {
        git(world.repo, "merge", "-q", "--no-ff", "-m", "merge dream", `dream/${DAY}`);
      }
      git(world.repo, "branch", "-D", `dream/${DAY}`);
      await night(NEXT_DAY);
      const learnings: string = show("learnings.md", `dream/${NEXT_DAY}`);
      expect(learnings).toContain(`- ${DAY} | test-gap`);
      expect(learnings).toContain(`- ${NEXT_DAY} | test-gap`);
      expect(show("proposals.md", `dream/${NEXT_DAY}`).match(/- test-gap rule of /g)).toHaveLength(2);
      const calls: number = await callCount(world);
      const rerun = await runDream(options());
      expect(rerun.status).toBe("published");
      expect(await callCount(world)).toBe(calls);
    });
  }

  it("does not open a branch to repeat a proposal already merged", async () => {
    await night(DAY);
    git(world.repo, "merge", "-q", "--no-ff", "-m", "merge dream", `dream/${DAY}`);
    await sessionsOn(NEXT_DAY, 1);
    await setReplies(world, [ANALYZER, ORGANIZER]);
    expect((await runDream(options({ date: NEXT_DAY }))).status).toBe("no-proposals");
    expect(git(world.repo, "branch", "--list", `dream/${NEXT_DAY}`)).toBe("");
  });

  it("aborts on an invalid report at a published-marker name", async () => {
    await fs.mkdir(path.join(world.repo, "dream"), { recursive: true });
    await fs.writeFile(path.join(world.repo, "dream", "report-2026-12-05.md"), "not a dream report\n");
    git(world.repo, "add", "-A");
    git(world.repo, "commit", "-q", "-m", "bad marker");
    await sessionsOn(DAY, 1);
    await setReplies(world, [ANALYZER, ORGANIZER]);
    await expect(runDream(options())).rejects.toBeInstanceOf(DreamError);
    expect(await callCount(world)).toBe(0);
  });
});

describe("lock", () => {
  it("exits 1 while another run holds the repo lock and releases it after a no-branch exit", async () => {
    await sessionsOn(DAY, 1);
    const commonDirectory: string = path.resolve(world.repo, git(world.repo, "rev-parse", "--git-common-dir"));
    const release = await lockfile.lock(commonDirectory, { lockfilePath: path.join(commonDirectory, "dream.lock"), stale: 600000 });
    await setReplies(world, [envelope({ snags: [] })]);
    await expect(runDream(options({ repo: path.join(world.repo, ".") }))).rejects.toMatchObject({ exitCode: 1, message: expect.stringContaining("holds the lock") });
    expect(await callCount(world)).toBe(0);
    await release();
    const outcome = await runDream(options());
    expect(outcome.status).toBe("no-findings");
    const again = await lockfile.lock(commonDirectory, { lockfilePath: path.join(commonDirectory, "dream.lock"), stale: 600000 });
    await again();
  });
});
