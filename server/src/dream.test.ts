import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildClaudeArgs,
  buildDigest,
  CATEGORIES,
  collectLocations,
  countServerLogErrors,
  DreamError,
  isAllowedLine,
  localDayWindow,
  runDream,
  type DreamOptions,
} from "./dream";
import {
  addSession,
  bashToolUse,
  callCount,
  dashboardState,
  DAY,
  envelope,
  git,
  localIso,
  makeWorld,
  setReplies,
  stubFile,
  toolResult,
  transcript,
  userText,
  writeState,
  type World,
} from "./fixtures/dream/kit";

let world: World;

beforeEach(async () => {
  world = await makeWorld();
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

const ANALYZER_TEST_GAP = envelope({ findings: [{ category: "test-gap", revert: false }] });
const ORGANIZER_OK = envelope({ entries: [{ category: "test-gap", status: "ok" }], proposals: [] });

async function oneSession(contents: string = transcript([userText("please add tests")]), location = "/work/alpha"): Promise<void> {
  await writeState(world, dashboardState([location]));
  await addSession(world, location, "s1", contents);
}

async function committed(file: string, branch = `dream/${DAY}`): Promise<string> {
  return git(world.repo, "show", `${branch}:dream/${file}`);
}

describe("pure helpers", () => {
  it("accepts only template lines and rejects paths, repo names and free text", () => {
    expect(isAllowedLine("learnings", "- test-gap | seen 3 sessions, 1 reverts | as of 2026-12-01")).toBe(true);
    expect(isAllowedLine("learnings", "- test-gap | seen 3 sessions, 1 reverts | as of 2026-12-01 | CONFLICT")).toBe(true);
    expect(isAllowedLine("learnings", "- /Users/someone/secret-repo | seen 3 sessions, 1 reverts | as of 2026-12-01")).toBe(false);
    expect(isAllowedLine("learnings", "- claude-multi-instance | seen 3 sessions, 1 reverts | as of 2026-12-01")).toBe(false);
    expect(isAllowedLine("learnings", "- test-gap | seen 3 sessions, 1 reverts | as of 2026-12-01 see src/app.ts")).toBe(false);
    expect(isAllowedLine("proposals", "- Add a test that covers test-gap issues (seen in 2 sessions, 0 reverts)")).toBe(true);
    expect(isAllowedLine("proposals", "- Add a test that covers ../secret issues (seen in 2 sessions, 0 reverts)")).toBe(false);
    expect(isAllowedLine("report", "- transcripts read: 3")).toBe(true);
    expect(isAllowedLine("report", "- cost usd: 0.0123")).toBe(true);
    expect(isAllowedLine("report", "- note: see /tmp/x")).toBe(false);
    expect(CATEGORIES).toContain("test-gap");
  });

  it("builds the local day window from local midnights", () => {
    const window = localDayWindow("2026-12-01");
    expect(window.startMs).toBe(new Date(2026, 11, 1).getTime());
    expect(window.endMs).toBe(new Date(2026, 11, 2).getTime());
  });

  it("collects deduplicated absolute locations from instances, config and sessionsByKey", () => {
    const state = dashboardState(["/a/one", "/a/two/"], ["/a/one", "/a/one", "", "/unset", "relative"], {
      "claude::/a/worktree-x::agent": "id1",
      "codex::/a/other::agent": "id2",
    });
    expect(collectLocations(state).sort()).toEqual(["/a/one", "/a/two", "/a/worktree-x"]);
    expect(collectLocations({ nonsense: true })).toEqual([]);
  });

  it("counts only bracketed UTC ERROR lines inside the local day", () => {
    const inside = `[${localIso(9)}] ERROR boom`;
    const text = [
      inside,
      `[${localIso(9)}] LOG fine`,
      `[${localIso(9)}] WARN careful`,
      `[${localIso(9, "2026-11-30")}] ERROR yesterday`,
      "    at stack continuation",
      "--- trimmed 2026-12-01T00:00:00.000Z, earlier lines dropped ---",
      `${localIso(9)} ERROR unbracketed`,
    ].join("\n");
    expect(countServerLogErrors(text, localDayWindow(DAY))).toBe(1);
  });

  it("digests typed lines and error labels but never tool_result bodies, sidechains or other days", () => {
    const text = transcript([
      userText("typed by the user REVERT"),
      userText("subagent prompt", 10, { isSidechain: true }),
      bashToolUse("t1", "git revert HEAD"),
      toolResult("t1", "SECRET-RESULT-BODY", true),
      userText("old day line", 10, { timestamp: localIso(10, "2026-11-30") }),
    ]);
    const { digest, hasRevert } = buildDigest(text, localDayWindow(DAY));
    expect(digest).toContain("typed by the user REVERT");
    expect(digest).not.toContain("subagent prompt");
    expect(digest).not.toContain("SECRET-RESULT-BODY");
    expect(digest).not.toContain("old day line");
    expect(digest).toMatch(/ERR Bash/);
    expect(hasRevert).toBe(true);
    expect(buildDigest(transcript([userText("REVERT typed only")]), localDayWindow(DAY)).hasRevert).toBe(false);
    expect(buildDigest("x".repeat(50000) + "\nnot json\n", localDayWindow(DAY)).digest.length).toBeLessThanOrEqual(20000);
  });

  it("passes an empty --tools argument, safe mode and the cheap model", () => {
    const args = buildClaudeArgs("haiku", "low");
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    expect(args).toEqual(expect.arrayContaining(["-p", "--safe-mode", "--no-session-persistence", "--model", "haiku", "--effort", "low"]));
    expect(args.join(" ")).not.toMatch(/allowedTools|Bash|WebFetch/);
  });
});

describe("selection and reading", () => {
  it("reads only transcripts of dashboard locations that have events on the day", async () => {
    await writeState(world, dashboardState(["/work/alpha", "/work/beta"], ["/work/alpha"]));
    await addSession(world, "/work/alpha", "today", transcript([userText("today work")]));
    await addSession(world, "/work/alpha", "yesterday", transcript([userText("old", 10, { timestamp: localIso(10, "2026-11-30") })]));
    await addSession(world, "/work/beta", "configured-only", transcript([userText("beta work")]));
    await addSession(world, "/work/stranger", "foreign", transcript([userText("not ours")]));
    await setReplies(world, [ANALYZER_TEST_GAP, ANALYZER_TEST_GAP, ORGANIZER_OK]);
    const outcome = await runDream(options({ dryRun: true }));
    expect(outcome.status).toBe("dry-run");
    expect(outcome.units).toBe(2);
    expect(await callCount(world)).toBe(0);
    await expect(fs.stat(path.join(world.dataDir, "dreams"))).rejects.toThrow();
  });

  it("selects a worktree known only from sessionsByKey and skips symlinked transcripts", async () => {
    await writeState(world, dashboardState([], [], { "claude::/work/worktree-1::agent": "id" }));
    await addSession(world, "/work/worktree-1", "w1", transcript([userText("in a closed worktree")]));
    const outside: string = path.join(world.root, "outside.jsonl");
    await fs.writeFile(outside, transcript([userText("linked")]));
    await fs.symlink(outside, path.join(world.projectsDir, "-work-worktree-1", "linked.jsonl"));
    const outcome = await runDream(options({ dryRun: true }));
    expect(outcome.units).toBe(1);
  });

  it("works when the projects dir is reached through a symlink", async () => {
    await oneSession();
    const linked: string = path.join(world.root, "projects-link");
    await fs.symlink(world.projectsDir, linked);
    const outcome = await runDream(options({ dryRun: true, projectsDir: linked }));
    expect(outcome.units).toBe(1);
  });

  it("cuts units over the call budget and refuses a budget under 2", async () => {
    await writeState(world, dashboardState(["/work/alpha"]));
    for (const name of ["a", "b", "c"]) {
      await addSession(world, "/work/alpha", name, transcript([userText(`work ${name}`)]));
    }
    const outcome = await runDream(options({ dryRun: true, maxCalls: 3 }));
    expect(outcome.units).toBe(2);
    expect(outcome.skippedOverBudget).toBe(1);
    await expect(runDream(options({ maxCalls: 1 }))).rejects.toMatchObject({ exitCode: 2 });
    await expect(runDream(options({ date: "../x" }))).rejects.toMatchObject({ exitCode: 2 });
    await expect(runDream(options({ date: "2026-02-30" }))).rejects.toMatchObject({ exitCode: 2 });
  });
});

describe("model calls", () => {
  it("sends the digest on stdin to the analyzer, then one organizer call, from an empty cwd with a minimal env", async () => {
    await oneSession(transcript([userText("add the missing tests please")]));
    await setReplies(world, [ANALYZER_TEST_GAP, ORGANIZER_OK]);
    const outcome = await runDream(options({ analyzerModel: "haiku", organizerModel: "sonnet", effort: "low" }));
    expect(outcome.calls).toBe(2);
    expect(await stubFile(world, "stdin-1.txt")).toContain("add the missing tests please");
    const argvAnalyzer: string[] = (await stubFile(world, "argv-1.txt")).split("\n");
    expect(argvAnalyzer[argvAnalyzer.indexOf("--tools") + 1]).toBe("");
    expect(argvAnalyzer).toContain("haiku");
    expect((await stubFile(world, "argv-2.txt")).split("\n")).toContain("sonnet");
    const cwd: string = (await stubFile(world, "cwd-1.txt")).trim();
    expect(cwd).not.toContain(world.repo);
    const environment: string = await stubFile(world, "env-1.txt");
    expect(environment).not.toMatch(/ANTHROPIC_API_KEY|GITHUB_TOKEN|JIRA_/);
    // Without USER the macOS keychain login is not found and every call answers "Not logged in".
    expect(environment).toMatch(/^USER=/m);
  });

  it("refuses before sending anything when the CLI lacks a flag or managed policy exists", async () => {
    await oneSession();
    await fs.writeFile(path.join(world.stubDir, "help.txt"), "  --model\n");
    await expect(runDream(options())).rejects.toBeInstanceOf(DreamError);
    expect(await callCount(world)).toBe(0);
    await fs.writeFile(path.join(world.stubDir, "help.txt"), "--tools --safe-mode --effort --no-session-persistence --permission-mode");
    await fs.mkdir(world.managedDir, { recursive: true });
    await fs.writeFile(path.join(world.managedDir, "managed-settings.json"), "{}");
    await expect(runDream(options())).rejects.toBeInstanceOf(DreamError);
    expect(await callCount(world)).toBe(0);
  });

  it("is fatal on is_error even with exit 0, and on a nonzero exit, and leaves no branch", async () => {
    await oneSession();
    await setReplies(world, [envelope("quota exceeded", null, true)]);
    await expect(runDream(options())).rejects.toMatchObject({ exitCode: 1 });
    await setReplies(world, [ANALYZER_TEST_GAP], { 1: 3 });
    await expect(runDream(options())).rejects.toMatchObject({ exitCode: 1 });
    expect(git(world.repo, "branch", "--list", "dream/*")).toBe("");
  });

  it("drops an invalid analyzer reply, accepts fenced JSON, and sums cost including the dropped reply", async () => {
    await writeState(world, dashboardState(["/work/alpha"]));
    await addSession(world, "/work/alpha", "a", transcript([userText("one")]));
    await addSession(world, "/work/alpha", "b", transcript([userText("two")]));
    const fenced = envelope("```json\n" + JSON.stringify({ findings: [{ category: "test-gap", revert: false }] }) + "\n```", 0.02);
    await setReplies(world, [envelope("this is not json", 0.03), fenced, ORGANIZER_OK]);
    const outcome = await runDream(options());
    expect(outcome.droppedReplies).toBe(1);
    expect(outcome.costUsd).toBeCloseTo(0.06, 6);
    expect(await committed("learnings.md")).toContain("- test-gap | seen 1 sessions, 0 reverts | as of 2026-12-01");
  });

  it("treats a negative or absurd cost as an invalid reply and an invalid organizer reply as fatal", async () => {
    await oneSession();
    await setReplies(world, [envelope({ findings: [{ category: "test-gap", revert: false }] }, -1)]);
    const outcome = await runDream(options());
    expect(outcome.status).toBe("no-findings");
    await setReplies(world, [ANALYZER_TEST_GAP, envelope("not json at all")]);
    await expect(runDream(options())).rejects.toMatchObject({ exitCode: 1 });
    await setReplies(world, [ANALYZER_TEST_GAP, envelope({ entries: [], proposals: [] }, 1e21)]);
    await expect(runDream(options())).rejects.toMatchObject({ exitCode: 1 });
    expect(git(world.repo, "branch", "--list", "dream/*")).toBe("");
  });

  it("makes no organizer call and no branch when no analyzer finding is valid", async () => {
    await oneSession();
    await setReplies(world, [envelope({ findings: [{ category: "made-up", revert: false }] })]);
    const outcome = await runDream(options());
    expect(outcome.status).toBe("no-findings");
    expect(await callCount(world)).toBe(1);
    expect(git(world.repo, "branch", "--list", "dream/*")).toBe("");
    expect(await fs.readFile(path.join(world.dataDir, "dreams", `${DAY}.md`), "utf8")).toContain("# Dream 2026-12-01");
  });
});

describe("proposals", () => {
  it("proposes from 2 sessions or one real revert, not from a single plain session or a model-claimed revert", async () => {
    await writeState(world, dashboardState(["/work/alpha"]));
    await addSession(world, "/work/alpha", "a", transcript([userText("one"), bashToolUse("t1", "git revert HEAD"), toolResult("t1", "ok", false)]));
    await addSession(world, "/work/alpha", "b", transcript([userText("two")]));
    const analyzerRevert = envelope({ findings: [{ category: "scope-creep", revert: true }, { category: "docs", revert: false }] });
    const analyzerPlain = envelope({ findings: [{ category: "docs", revert: true }] });
    const organizer = envelope({
      entries: [{ category: "scope-creep", status: "ok" }, { category: "docs", status: "ok" }],
      proposals: [{ kind: "rule", category: "scope-creep" }, { kind: "test", category: "docs" }, { kind: "review-line", category: "docs" }],
    });
    await setReplies(world, [analyzerRevert, analyzerPlain, organizer]);
    await runDream(options());
    const proposals: string = await committed("proposals.md");
    expect(proposals).toContain("- Add a mechanical check for scope-creep issues (seen in 1 sessions, 1 reverts)");
    expect(proposals).toContain("- Add a test that covers docs issues (seen in 2 sessions, 0 reverts)");
    expect(proposals).toContain("- REVIEW.md: Check docs before approving a change (seen in 2 sessions, 0 reverts)");
    const learnings: string = await committed("learnings.md");
    expect(learnings).toContain("- docs | seen 2 sessions, 0 reverts | as of 2026-12-01");
  });

  it("does not propose from one plain session even when the organizer asks", async () => {
    await oneSession();
    await setReplies(world, [ANALYZER_TEST_GAP, envelope({ entries: [{ category: "test-gap", status: "ok" }], proposals: [{ kind: "test", category: "test-gap" }] })]);
    await runDream(options());
    expect(await committed("proposals.md")).not.toMatch(/test-gap/);
  });
});

describe("privacy", () => {
  it("never lets canary text from any input or reply reach git, and quarantines the rejected pieces", async () => {
    const canary = "CANARY-9f3a7c";
    const canaryPath = `/Users/${canary}/secret-repo`;
    await writeState(world, dashboardState([`/work/${canary}`]));
    await addSession(world, `/work/${canary}`, "s", transcript([userText(`please touch ${canaryPath}`)]));
    await fs.writeFile(path.join(world.dataDir, "server.log"), `[${localIso(9)}] ERROR ${canary} exploded\n`);
    const analyzer = envelope({ findings: [{ category: "test-gap", revert: false, note: canary }, { category: canaryPath, revert: false }, { category: "test-gap\ninjected", revert: false }] });
    const organizer = envelope({
      entries: [{ category: "test-gap", status: "ok", note: canary }, { category: canaryPath, status: "ok" }, { category: "invented", status: "ok" }],
      proposals: [{ kind: "test", category: canaryPath }, { kind: "novel", category: "test-gap" }],
      note: canary,
    });
    await setReplies(world, [analyzer, organizer]);
    await runDream(options());
    const everything: string = [
      git(world.repo, "log", "-1", "--format=%an %ae %cn %ce %B", `dream/${DAY}`),
      git(world.repo, "ls-tree", "-r", "--name-only", `dream/${DAY}`),
      git(world.repo, "branch", "--list"),
      await committed("learnings.md"),
      await committed("proposals.md"),
      await committed(`report-${DAY}.md`),
    ].join("\n");
    expect(everything).not.toContain(canary);
    expect(everything).not.toContain("/Users/");
    expect(everything).not.toContain("invented");
    const quarantine: string = await fs.readFile(path.join(world.dataDir, "dreams", "quarantine.txt"), "utf8");
    expect(quarantine).toContain(canary);
    for (const file of ["learnings.md", "proposals.md", `report-${DAY}.md`]) {
      for (const line of (await committed(file)).split("\n")) {
        const kind = file.startsWith("report") ? "report" : file.startsWith("learn") ? "learnings" : "proposals";
        if (line.startsWith("- ")) {
          expect(isAllowedLine(kind, line)).toBe(true);
        }
      }
    }
  });
});

describe("local files", () => {
  it("refuses to write through a symlinked quarantine and leaves the target untouched", async () => {
    await oneSession();
    await fs.mkdir(path.join(world.dataDir, "dreams"), { recursive: true });
    const victim: string = path.join(world.root, "victim.txt");
    await fs.writeFile(victim, "keep me");
    await fs.symlink(victim, path.join(world.dataDir, "dreams", "quarantine.txt"));
    await setReplies(world, [envelope({ findings: [{ category: "bogus", revert: false }] })]);
    await expect(runDream(options())).rejects.toBeInstanceOf(DreamError);
    expect(await fs.readFile(victim, "utf8")).toBe("keep me");
  });

  it("creates the dreams dir 0700 and files 0600 and counts server log errors in the report", async () => {
    await oneSession();
    await fs.writeFile(path.join(world.dataDir, "server-dev.log"), `[${localIso(9)}] ERROR one\n[${localIso(10)}] ERROR two\n`);
    await setReplies(world, [ANALYZER_TEST_GAP, ORGANIZER_OK]);
    await runDream(options());
    const dreams: string = path.join(world.dataDir, "dreams");
    expect((await fs.stat(dreams)).mode & 0o777).toBe(0o700);
    expect((await fs.stat(path.join(dreams, `${DAY}.md`))).mode & 0o777).toBe(0o600);
    const report: string = await fs.readFile(path.join(dreams, `${DAY}.md`), "utf8");
    expect(report).toContain("- server log errors: 2");
    expect(report).toContain("- cost usd: 0.0200");
    expect(report).toContain("- dream branches present: 0");
  });
});
