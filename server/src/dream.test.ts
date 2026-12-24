import { constants } from "node:buffer";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import lockfile from "proper-lockfile";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildClaudeArgs,
  buildDigest,
  collectLocations,
  countServerLogErrors,
  DreamError,
  failureLine,
  localDayWindow,
  redact,
  runDream,
  type DreamOptions,
} from "./dream";
import { readLines } from "./transcriptReader";
import {
  addSession,
  bashToolUse,
  callCount,
  dashboardState,
  DAY,
  envelope,
  git,
  intakeCount,
  localIso,
  makeWorld,
  setDrvrExit,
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
  vi.restoreAllMocks();
  await world.cleanup();
});

function options(overrides: Partial<DreamOptions> = {}): DreamOptions {
  return {
    date: DAY,
    repo: world.repo,
    dataDir: world.dataDir,
    projectsDir: world.projectsDir,
    claudeBin: world.claudeBin,
    drvrBin: world.drvrBin,
    managedSettingsDir: world.managedDir,
    ...overrides,
  };
}

// A session with a known snag, and the model answers recorded for it.
const SNAG_PROMPT = "you pushed without running the build and it broke again";
const SNAG = { category: "process", what: "A change was pushed without running the build and broke it", quote: "pushed without running the build" };
const RULE = "- Run `npm run build` before pushing any change.";
const ANALYZER = envelope({ snags: [SNAG] });
const ORGANIZER = envelope({ proposals: [{ snag: "S1", file: "REVIEW.md", add: RULE }] });
const NO_PROPOSALS = envelope({ proposals: [] });
const NOTHING_APPLICABLE = "No applicable finding tonight: nothing sent to intake.";

async function oneSession(contents: string = transcript([userText(SNAG_PROMPT)]), location: string = world.repo): Promise<void> {
  await writeState(world, dashboardState([location]));
  await addSession(world, location, "s1", contents);
}

async function localReport(): Promise<string> {
  return fs.readFile(path.join(world.dataDir, "dreams", `${DAY}.md`), "utf8");
}

// The findings of the last intake call, as drvr read them.
async function sent(): Promise<Array<Record<string, any>>> {
  const text: string = await stubFile(world, `intake-${await intakeCount(world)}.jsonl`);
  return text.trim().split("\n").map((line) => JSON.parse(line));
}

describe("pure helpers", () => {
  it("redacts tokens, passwords, emails and home folders", () => {
    const secrets: string[] = [
      "ghp_abcdefghijklmnopqrstuvwxyz0123",
      "sk-ant-api03-abcdefghijklmnop",
      "password=hunter2hunter2",
      "Authorization: Bearer abcdefghijklmnop",
      "https://user:pass123@example.com/x",
      "someone@example.com",
      "0123456789abcdef0123456789abcdef",
    ];
    for (const secret of secrets) {
      expect(redact(secret), secret).toContain("[redacted]");
    }
    expect(redact("see /Users/someone/work/app.ts")).toBe("see ~/work/app.ts");
    expect(redact(SNAG_PROMPT)).toBe(SNAG_PROMPT);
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

  it("digests typed lines and short redacted errors, never successful output, sidechains or other days", async () => {
    const text = transcript([
      userText("typed by the user"),
      userText("subagent prompt", 10, { isSidechain: true }),
      bashToolUse("t1", "git revert HEAD"),
      toolResult("t1", "conflict in app.ts token=abcdef123456", true),
      bashToolUse("t2", "ls"),
      toolResult("t2", "SUCCESS-BODY", false),
      userText("old day line", 10, { timestamp: localIso(10, "2026-11-30") }),
    ]);
    const { digest } = await buildDigest(Readable.from(text.split("\n")), localDayWindow(DAY));
    expect(digest).toContain("typed by the user");
    expect(digest).toContain("REVERT");
    expect(digest).toMatch(/ERR Bash: git revert HEAD => conflict in app\.ts \[redacted\]/);
    expect(digest).not.toContain("abcdef123456");
    expect(digest).not.toContain("subagent prompt");
    expect(digest).not.toContain("SUCCESS-BODY");
    expect(digest).not.toContain("old day line");
    expect((await buildDigest(Readable.from(["x".repeat(50000), "not json"]), localDayWindow(DAY))).digest.length).toBeLessThanOrEqual(20000);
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

  it("spends the call budget on this repository's sessions first", async () => {
    const worktree: string = `${world.repo}-MI-1-topic`;
    await writeState(world, dashboardState(["/a/other", worktree]));
    await addSession(world, "/a/other", "other", transcript([userText("elsewhere")]));
    await addSession(world, worktree, "mine", transcript([userText(SNAG_PROMPT)]));
    await setReplies(world, [ANALYZER, ORGANIZER]);
    const outcome = await runDream(options({ maxCalls: 2 }));
    expect(outcome.status).toBe("sent");
    expect(await stubFile(world, "stdin-1.txt")).toContain(SNAG_PROMPT);
  });
});

describe("model calls", () => {
  it("sends the digest on stdin to the analyzer, then the snags to the organizer, from an empty cwd with a minimal env", async () => {
    await oneSession();
    await setReplies(world, [ANALYZER, ORGANIZER]);
    const outcome = await runDream(options({ analyzerModel: "haiku", organizerModel: "sonnet", effort: "low" }));
    expect(outcome.calls).toBe(2);
    expect(await stubFile(world, "stdin-1.txt")).toContain(SNAG_PROMPT);
    const organizerInput: string = await stubFile(world, "stdin-2.txt");
    expect(organizerInput).toContain(SNAG.what);
    expect(organizerInput).toContain("README.md");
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

  it("is fatal on is_error even with exit 0, and on a nonzero exit, and sends nothing", async () => {
    await oneSession();
    await setReplies(world, [envelope("quota exceeded", null, true)]);
    await expect(runDream(options())).rejects.toMatchObject({ exitCode: 1 });
    await setReplies(world, [ANALYZER], { 1: 3 });
    await expect(runDream(options())).rejects.toMatchObject({ exitCode: 1 });
    expect(await intakeCount(world)).toBe(0);
  });

  it("drops an invalid analyzer reply, accepts fenced JSON, and sums cost including the dropped reply", async () => {
    await writeState(world, dashboardState([world.repo]));
    await addSession(world, world.repo, "a", transcript([userText("one")]));
    await addSession(world, world.repo, "b", transcript([userText(SNAG_PROMPT)]));
    const fenced = envelope("```json\n" + JSON.stringify({ snags: [SNAG] }) + "\n```", 0.02);
    await setReplies(world, [envelope("this is not json", 0.03), fenced, ORGANIZER]);
    const outcome = await runDream(options());
    expect(outcome.droppedReplies).toBe(1);
    expect(outcome.costUsd).toBeCloseTo(0.06, 6);
    expect((await sent())[0].evidence).toContain("Session b ");
  });

  it("treats a negative or absurd cost as an invalid reply and an invalid organizer reply as fatal", async () => {
    await oneSession();
    await setReplies(world, [envelope({ snags: [SNAG] }, -1)]);
    expect((await runDream(options())).status).toBe("no-findings");
    await setReplies(world, [ANALYZER, envelope("not json at all")]);
    await expect(runDream(options())).rejects.toMatchObject({ exitCode: 1 });
    await setReplies(world, [ANALYZER, envelope({ proposals: [] }, 1e21)]);
    await expect(runDream(options())).rejects.toMatchObject({ exitCode: 1 });
    expect(await intakeCount(world)).toBe(0);
  });
});

describe("findings", () => {
  it("turns a known snag into one finding in drvr's intake format, and creates no branch", async () => {
    await oneSession();
    await setReplies(world, [ANALYZER, ORGANIZER]);
    expect((await runDream(options())).status).toBe("sent");
    expect((await stubFile(world, "intake-argv-1.txt")).split("\n")[0]).toBe("intake");
    expect(await sent()).toEqual([
      {
        project: "MI",
        repo: "claude-multi-instance",
        kind: "tooling",
        fingerprint: expect.stringMatching(/^mi-dream-[0-9a-f]{16}$/),
        source: `MI dream ${DAY}`,
        title: `process: ${SNAG.what}`,
        context: `A coding session hit this snag: ${SNAG.what}`,
        evidence: `Session s1 said "${SNAG.quote}". Full proposed text in data/dreams/${DAY}.md`,
        acceptance_criteria: [`REVIEW.md is added with this content: ${RULE}`],
      },
    ]);
    expect(git(world.repo, "branch", "--list", "dream/*")).toBe("");
    expect(await localReport()).toContain(`\`\`\`\`\n${RULE}\n\`\`\`\``);
  });

  it("gives the same change the same fingerprint on another night, whatever was quoted", async () => {
    await oneSession();
    await setReplies(world, [ANALYZER, ORGANIZER]);
    await runDream(options());
    const first: string = (await sent())[0].fingerprint;
    await fs.rm(path.join(world.dataDir, "dreams"), { recursive: true });
    await setReplies(world, [envelope({ snags: [{ ...SNAG, what: "Pushed unbuilt", quote: "it broke again" }] }), ORGANIZER]);
    await runDream(options());
    expect((await sent())[0].fingerprint).toBe(first);
  });

  it("keeps the file when intake fails, sends it on the rerun without the model, and then stops", async () => {
    await oneSession();
    await setReplies(world, [ANALYZER, ORGANIZER]);
    await setDrvrExit(world, 2);
    await expect(runDream(options())).rejects.toMatchObject({ exitCode: 1, message: expect.stringContaining("intake") });
    const findings = await sent();
    await setDrvrExit(world, 0);
    expect((await runDream(options())).status).toBe("sent");
    expect(await sent()).toEqual(findings);
    expect((await runDream(options())).status).toBe("exists");
    expect(await callCount(world)).toBe(2);
    expect(await intakeCount(world)).toBe(2);
  });

  it("resends a failed night on the next night's run, which nobody would rerun by date", async () => {
    await oneSession();
    await setReplies(world, [ANALYZER, ORGANIZER]);
    await setDrvrExit(world, 2);
    await expect(runDream(options())).rejects.toBeInstanceOf(DreamError);
    await setDrvrExit(world, 0);
    expect((await runDream(options({ date: "2026-12-02" }))).status).toBe("no-units");
    expect(await intakeCount(world)).toBe(2);
    await expect(fs.stat(path.join(world.dataDir, "dreams", `${DAY}.sent`))).resolves.toBeDefined();
  });

  it("sends nothing and says so when nothing applicable comes out", async () => {
    await oneSession();
    await setReplies(world, [ANALYZER, NO_PROPOSALS]);
    expect((await runDream(options())).status).toBe("no-proposals");
    expect(await intakeCount(world)).toBe(0);
    const report: string = await localReport();
    expect(report).toContain(NOTHING_APPLICABLE);
    expect(report).toContain(`session s1 | ${SNAG.what}`);
  });

  it("says so too when the session has no snag, without an organizer call", async () => {
    await oneSession(transcript([userText("thanks, all good")]));
    await setReplies(world, [envelope({ snags: [] })]);
    expect((await runDream(options())).status).toBe("no-findings");
    expect(await callCount(world)).toBe(1);
    expect(await intakeCount(world)).toBe(0);
    expect(await localReport()).toContain(NOTHING_APPLICABLE);
  });

  it("drops snags whose quote is not in the session or whose category is unknown", async () => {
    await oneSession();
    await setReplies(world, [envelope({ snags: [{ ...SNAG, quote: "an invented sentence" }, { ...SNAG, category: "made-up" }, { category: "process" }] })]);
    expect((await runDream(options())).status).toBe("no-findings");
    expect(await callCount(world)).toBe(1);
  });

  it("rejects every proposal that cannot be applied as is", async () => {
    await oneSession();
    await fs.writeFile(path.join(world.repo, "app.test.ts"), "// existing\n");
    git(world.repo, "add", "-A");
    git(world.repo, "commit", "-q", "-m", "existing test");
    const test = 'it("works", () => {});';
    const rejected = [
      { snag: "S9", file: "REVIEW.md", add: RULE },
      { snag: "S1", file: "../outside.md", add: RULE },
      { snag: "S1", file: "/etc/notes.md", add: RULE },
      { snag: "S1", file: ".claude/rules.md", add: RULE },
      { snag: "S1", file: "dream/learnings.md", add: RULE },
      { snag: "S1", file: "missing-folder/notes.md", add: RULE },
      { snag: "S1", file: "server.ts", add: RULE },
      { snag: "S1", file: "app.test.ts", add: test },
      { snag: "S1", file: "new.test.ts", add: "just prose, no test" },
      { snag: "S1", file: "README.md", add: "hello" },
      { snag: "S1", file: "REVIEW.md", add: "" },
      { snag: "S1", file: "REVIEW.md", add: "x".repeat(2001) },
      { snag: "S1", file: "REVIEW.md", add: "use token=abcdef123456 here" },
    ];
    for (const proposal of rejected) {
      await setReplies(world, [ANALYZER, envelope({ proposals: [proposal] })]);
      expect((await runDream(options())).status, JSON.stringify(proposal).slice(0, 80)).toBe("no-proposals");
    }
    expect(await intakeCount(world)).toBe(0);
  }, 30_000); // 13 dream runs in a row: about 2s alone, over the 5s default on a loaded machine

  it("accepts a new test file and text appended to an existing document", async () => {
    await oneSession();
    const test = 'it("builds", () => {\n  expect(true).toBe(true);\n});';
    await setReplies(world, [ANALYZER, envelope({ proposals: [{ snag: "S1", file: "new.test.ts", add: test }, { snag: "S1", file: "README.md", add: RULE }] })]);
    await runDream(options());
    const report: string = await localReport();
    expect(report).toContain("### new.test.ts: new file");
    expect(report).toContain("### README.md: append at the end");
    expect(report).toContain(test);
    expect((await sent()).map((finding) => finding.acceptance_criteria[0])).toEqual([
      'new.test.ts is added with this content: it("builds", () => { expect(true).toBe(true); });',
      `README.md gets this appended: ${RULE}`,
    ]);
  });
});

describe("two proposals for one new file", () => {
  it("appends the second document text instead of creating the file twice, and keeps one test file", async () => {
    await oneSession();
    const test = 'it("one", () => {});';
    const proposals = [
      { snag: "S1", file: "REVIEW.md", add: RULE },
      { snag: "S1", file: "REVIEW.md", add: "- Read the diff before pushing." },
      { snag: "S1", file: "new.test.ts", add: test },
      { snag: "S1", file: "new.test.ts", add: 'it("two", () => {});' },
    ];
    await setReplies(world, [ANALYZER, envelope({ proposals })]);
    await runDream(options());
    const written: string = await localReport();
    expect(written.match(/### REVIEW\.md: new file/g)).toHaveLength(1);
    expect(written.match(/### REVIEW\.md: append at the end/g)).toHaveLength(1);
    expect(written.match(/### new\.test\.ts/g)).toHaveLength(1);
  });
});

describe("privacy", () => {
  it("keeps other projects' sessions out of the findings, quoting them only in the local report", async () => {
    const canary = "CANARY-9f3a7c";
    const other = `/work/${canary}`;
    await writeState(world, dashboardState([other, world.repo]));
    await addSession(world, other, "private", transcript([userText(`the ${canary} budget is wrong again`)]));
    await addSession(world, world.repo, "mine", transcript([userText(SNAG_PROMPT)]));
    const private_ = envelope({ snags: [{ category: "other", what: `The ${canary} budget was wrong`, quote: `${canary} budget is wrong` }] });
    // This repository's sessions are analyzed first.
    await setReplies(world, [ANALYZER, private_, ORGANIZER]);
    await runDream(options());
    expect(await stubFile(world, "stdin-3.txt")).not.toContain(canary);
    expect(JSON.stringify(await sent())).not.toContain(canary);
    expect(await localReport()).toContain(`${canary} budget is wrong`);
  });

  it("never copies a secret into a finding even when the model quotes around it", async () => {
    await oneSession(transcript([userText("push failed, I had set password=hunter2hunter2 in the script")]));
    const leaking = { category: "security", what: "The password hunter2 was password=hunter2hunter2", quote: "push failed" };
    const clean = { category: "security", what: "A password was hardcoded in a script", quote: "I had set [redacted] in the script" };
    await setReplies(world, [envelope({ snags: [leaking, clean] }), envelope({ proposals: [{ snag: "S1", file: "REVIEW.md", add: "- Never hardcode a password in a script." }] })]);
    await runDream(options());
    expect(await stubFile(world, "stdin-1.txt")).not.toContain("hunter2");
    const everything: string = [JSON.stringify(await sent()), await localReport()].join("\n");
    expect(everything).not.toContain("hunter2");
    expect(everything).toContain("A password was hardcoded in a script");
  });
});

describe("local files", () => {
  it("refuses to write through a symlinked quarantine and leaves the target untouched", async () => {
    await oneSession();
    await fs.mkdir(path.join(world.dataDir, "dreams"), { recursive: true });
    const victim: string = path.join(world.root, "victim.txt");
    await fs.writeFile(victim, "keep me");
    await fs.symlink(victim, path.join(world.dataDir, "dreams", "quarantine.txt"));
    await setReplies(world, [envelope({ snags: [{ category: "bogus" }] })]);
    await expect(runDream(options())).rejects.toBeInstanceOf(DreamError);
    expect(await fs.readFile(victim, "utf8")).toBe("keep me");
  });

  it("creates the dreams dir 0700 and files 0600 and counts server log errors in the report", async () => {
    await oneSession();
    await fs.writeFile(path.join(world.dataDir, "server-dev.log"), `[${localIso(9)}] ERROR one\n[${localIso(10)}] ERROR two\n`);
    await setReplies(world, [ANALYZER, ORGANIZER]);
    await runDream(options());
    const dreams: string = path.join(world.dataDir, "dreams");
    expect((await fs.stat(dreams)).mode & 0o777).toBe(0o700);
    expect((await fs.stat(path.join(dreams, `${DAY}.md`))).mode & 0o777).toBe(0o600);
    const report: string = await localReport();
    expect(report).toContain("- server log errors: 2");
    expect(report).toContain("- cost usd: 0.0200");
    expect(report).toContain("- findings: 1");
    expect((await fs.stat(path.join(dreams, `${DAY}.jsonl`))).mode & 0o777).toBe(0o600);
  });
});

describe("repository", () => {
  it("fails without a main branch before any model call", async () => {
    await oneSession();
    git(world.repo, "branch", "-m", "main", "trunk");
    await expect(runDream(options())).rejects.toMatchObject({ exitCode: 1 });
    expect(await callCount(world)).toBe(0);
  });

  it("exits 1 while another run holds the repo lock and releases it afterwards", { timeout: 20_000 }, async () => {
    await oneSession();
    const commonDirectory: string = path.resolve(world.repo, git(world.repo, "rev-parse", "--git-common-dir"));
    const lock = () => lockfile.lock(commonDirectory, { lockfilePath: path.join(commonDirectory, "dream.lock"), stale: 600000 });
    const release = await lock();
    await setReplies(world, [envelope({ snags: [] })]);
    await expect(runDream(options({ repo: path.join(world.repo, ".") }))).rejects.toMatchObject({ exitCode: 1, message: expect.stringContaining("holds the lock") });
    expect(await callCount(world)).toBe(0);
    await release();
    expect((await runDream(options())).status).toBe("no-findings");
    await (await lock())();
  });
});

// The CLI as launchd runs it. Both calls below stop before touching anything.
function cli(argument: string[]): Promise<{ code: number | string | null | undefined; stderr: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, ["--import", "tsx", path.join(import.meta.dirname, "dream.ts"), ...argument], { cwd: import.meta.dirname }, (error, _stdout, stderr) =>
      resolve({ code: error?.code, stderr: stderr.trim() }),
    );
  });
}

// fs.readFile as Node answers it for a transcript too long for one string.
function refuseWholeTranscripts(): void {
  const original = fs.readFile;
  vi.spyOn(fs, "readFile").mockImplementation((async (file: string, ...rest: []) => {
    if (String(file).endsWith(".jsonl")) {
      throw new RangeError("Invalid string length");
    }
    return original(file, ...rest);
  }) as typeof fs.readFile);
}

// The digest the analyzer got: what follows the last blank line of its prompt.
async function analyzerDigest(events: Parameters<typeof transcript>[0]): Promise<string> {
  await oneSession(transcript(events));
  await setReplies(world, [envelope({ snags: [] })]);
  await runDream(options());
  return (await stubFile(world, "stdin-1.txt")).split("\n\n").at(-1) as string;
}

describe("transcripts of any size", () => {
  it("never reads a transcript as one string", async () => {
    await oneSession();
    refuseWholeTranscripts();
    expect((await runDream(options({ dryRun: true }))).units).toBe(1);
  });

  it("digests a transcript longer than the longest string Node can hold", async () => {
    const size: number = 16 * 1024 * 1024;
    const filler: Buffer = Buffer.alloc(size, "x");
    filler[size - 1] = 10;
    function* chunks(): Generator<Buffer> {
      for (let index = 0; index <= Math.ceil(constants.MAX_STRING_LENGTH / size); index += 1) {
        yield filler;
      }
      yield Buffer.from(transcript([userText("after the big part")]));
    }
    const found = await buildDigest(readLines(Readable.from(chunks(), { objectMode: false })), localDayWindow(DAY));
    expect(found.digest).toBe("U: after the big part");
  });

  it("reads lines cut between chunks, also inside a character, and gives the digest of the whole text", async () => {
    const text: string = transcript([userText("año \u{1F600} uno\u2028dos"), userText("señal")]);
    const bytes: Buffer = Buffer.from(text);
    const expected: string[] = text.replace(/\n$/, "").split("\n");
    const window = localDayWindow(DAY);
    const whole = await buildDigest(Readable.from(text.split("\n")), window);
    for (const size of [1, 2, 3, 7]) {
      const chunks = (): Readable => Readable.from(Array.from({ length: Math.ceil(bytes.length / size) }, (_, index) => bytes.subarray(index * size, (index + 1) * size)), { objectMode: false });
      const lines: string[] = [];
      for await (const line of readLines(chunks())) {
        lines.push(line);
      }
      expect(lines, `chunks of ${size}`).toEqual(expected);
      expect(await buildDigest(readLines(chunks()), window), `chunks of ${size}`).toEqual(whole);
    }
  });

  it("skips the transcripts it cannot read, says how many, and reviews the others", async () => {
    await writeState(world, dashboardState(["/work/alpha"]));
    for (const name of ["gone-before", "gone-after", "locked", "good"]) {
      await addSession(world, "/work/alpha", name, transcript([userText(`work ${name}`)]));
    }
    await fs.chmod(path.join(world.projectsDir, "-work-alpha", "locked.jsonl"), 0o000);
    const lstat = fs.lstat;
    vi.spyOn(fs, "lstat").mockImplementation((async (file: string) => {
      if (file.endsWith("gone-before.jsonl")) {
        await fs.rm(file);
      }
      const info = await lstat(file);
      if (file.endsWith("gone-after.jsonl")) {
        await fs.rm(file);
      }
      return info;
    }) as typeof fs.lstat);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await runDream(options({ dryRun: true }))).units).toBe(1);
    expect(errors).toHaveBeenCalledWith("dream: skipped 3 unreadable transcripts or folders");
  });

  it("sends the analyzer exactly this digest", async () => {
    const digest: string = await analyzerDigest([
      bashToolUse("t1", "git revert HEAD"),
      toolResult("t1", "conflicto en año.ts token=abcdef123456", true),
      bashToolUse("t2", "cat big"),
      toolResult("t2", "\u{1F600}".repeat(40_000), false),
      userText("uno\u2028dos \u{1F600}"),
    ]);
    expect(digest).toBe("REVERT\nERR Bash: git revert HEAD => conflicto en año.ts [redacted]\nU: uno dos \u{1F600}");
  });

  it("cuts the digest at 20000 characters", async () => {
    const prompts: string[] = Array.from({ length: 120 }, (_, index) => `prompt ${index} ${"word ".repeat(40)}end`);
    const digest: string = await analyzerDigest(prompts.map((prompt) => userText(prompt)));
    expect(digest).toBe(prompts.map((prompt) => `U: ${prompt}`).join("\n").slice(0, 20_000));
  });
});

describe("what the log says of a failure", () => {
  it("prints the name and the redacted message of an unexpected failure", async () => {
    const { code, stderr } = await cli(["--someone@example.com"]);
    expect(code).toBe(1);
    expect(stderr).toContain("dream: unexpected failure: TypeError: Unknown option '[redacted]'");
    expect(stderr).not.toContain("someone@example.com");
  });

  it("refuses a wrong --date with its own message and exit 2", async () => {
    expect(await cli(["--date", "nope"])).toEqual({ code: 2, stderr: "dream: invalid --date or --max-calls" });
  });

  it("keeps session text and secrets out of a failure line", () => {
    let parseError: unknown;
    try {
      JSON.parse("my private session text");
    } catch (error) {
      parseError = error;
    }
    expect(failureLine(parseError)).toContain("SyntaxError");
    expect(failureLine(parseError)).not.toContain("my private");
    expect(failureLine(new Error("a\ntoken=abcdef123456"))).toBe("dream: unexpected failure: Error: a [redacted]");
    expect(failureLine(new DreamError("claude call failed"))).toBe("dream: claude call failed");
  });

  it("redacts an unexpected failure while resending an older night", async () => {
    await fs.mkdir(path.join(world.dataDir, "dreams"), { recursive: true });
    await fs.writeFile(path.join(world.dataDir, "dreams", "2026-11-30.jsonl"), "{}\n");
    vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("broken at token=abcdef123456"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await runDream(options())).status).toBe("no-units");
    expect(errors).toHaveBeenCalledWith("dream: unexpected failure: Error: broken at [redacted]");
  });
});
