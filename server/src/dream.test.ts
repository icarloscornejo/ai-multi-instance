import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildClaudeArgs,
  buildDigest,
  collectLocations,
  countServerLogErrors,
  DreamError,
  isReportLine,
  localDayWindow,
  redact,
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

// A session with a known snag, and the model answers recorded for it.
const SNAG_PROMPT = "you pushed without running the build and it broke again";
const SNAG = { category: "process", what: "A change was pushed without running the build and broke it", quote: "pushed without running the build" };
const RULE = "- Run `npm run build` before pushing any change.";
const ANALYZER = envelope({ snags: [SNAG] });
const ORGANIZER = envelope({ proposals: [{ snag: "S1", file: "REVIEW.md", add: RULE }] });
const NO_PROPOSALS = envelope({ proposals: [] });
const NOTHING_APPLICABLE = "No applicable proposal tonight: no branch created.";

async function oneSession(contents: string = transcript([userText(SNAG_PROMPT)]), location: string = world.repo): Promise<void> {
  await writeState(world, dashboardState([location]));
  await addSession(world, location, "s1", contents);
}

async function committed(file: string): Promise<string> {
  return git(world.repo, "show", `dream/${DAY}:dream/${file}`);
}

function branches(): string {
  return git(world.repo, "branch", "--list", "dream/*");
}

async function localReport(): Promise<string> {
  return fs.readFile(path.join(world.dataDir, "dreams", `${DAY}.md`), "utf8");
}

describe("pure helpers", () => {
  it("accepts only template lines in the committed report", () => {
    expect(isReportLine("- transcripts read: 3")).toBe(true);
    expect(isReportLine("- cost usd: 0.0123")).toBe(true);
    expect(isReportLine("- note: see /tmp/x")).toBe(false);
  });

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

  it("digests typed lines and short redacted errors, never successful output, sidechains or other days", () => {
    const text = transcript([
      userText("typed by the user"),
      userText("subagent prompt", 10, { isSidechain: true }),
      bashToolUse("t1", "git revert HEAD"),
      toolResult("t1", "conflict in app.ts token=abcdef123456", true),
      bashToolUse("t2", "ls"),
      toolResult("t2", "SUCCESS-BODY", false),
      userText("old day line", 10, { timestamp: localIso(10, "2026-11-30") }),
    ]);
    const { digest } = buildDigest(text, localDayWindow(DAY));
    expect(digest).toContain("typed by the user");
    expect(digest).toContain("REVERT");
    expect(digest).toMatch(/ERR Bash: git revert HEAD => conflict in app\.ts \[redacted\]/);
    expect(digest).not.toContain("abcdef123456");
    expect(digest).not.toContain("subagent prompt");
    expect(digest).not.toContain("SUCCESS-BODY");
    expect(digest).not.toContain("old day line");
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
    expect(outcome.status).toBe("branch");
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

  it("is fatal on is_error even with exit 0, and on a nonzero exit, and leaves no branch", async () => {
    await oneSession();
    await setReplies(world, [envelope("quota exceeded", null, true)]);
    await expect(runDream(options())).rejects.toMatchObject({ exitCode: 1 });
    await setReplies(world, [ANALYZER], { 1: 3 });
    await expect(runDream(options())).rejects.toMatchObject({ exitCode: 1 });
    expect(branches()).toBe("");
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
    expect(await committed("learnings.md")).toContain("| session b |");
  });

  it("treats a negative or absurd cost as an invalid reply and an invalid organizer reply as fatal", async () => {
    await oneSession();
    await setReplies(world, [envelope({ snags: [SNAG] }, -1)]);
    expect((await runDream(options())).status).toBe("no-findings");
    await setReplies(world, [ANALYZER, envelope("not json at all")]);
    await expect(runDream(options())).rejects.toMatchObject({ exitCode: 1 });
    await setReplies(world, [ANALYZER, envelope({ proposals: [] }, 1e21)]);
    await expect(runDream(options())).rejects.toMatchObject({ exitCode: 1 });
    expect(branches()).toBe("");
  });
});

describe("learnings and proposals", () => {
  it("turns a known snag into a learning with its quote and an exact proposal", async () => {
    await oneSession();
    await setReplies(world, [ANALYZER, ORGANIZER]);
    const outcome = await runDream(options());
    expect(outcome.status).toBe("branch");
    expect(await committed("learnings.md")).toContain(`- ${DAY} | process | session s1 | ${SNAG.what} | "${SNAG.quote}"`);
    const proposals: string = await committed("proposals.md");
    expect(proposals).toContain("### REVIEW.md: new file");
    expect(proposals).toContain(`Session s1 (process): ${SNAG.what}`);
    expect(proposals).toContain(`\`\`\`\`\n${RULE}\n\`\`\`\``);
  });

  it("creates no branch and says so when nothing applicable comes out", async () => {
    await oneSession();
    await setReplies(world, [ANALYZER, NO_PROPOSALS]);
    expect((await runDream(options())).status).toBe("no-proposals");
    expect(branches()).toBe("");
    const report: string = await localReport();
    expect(report).toContain(NOTHING_APPLICABLE);
    expect(report).toContain(`session s1 | ${SNAG.what}`);
  });

  it("says so too when the session has no snag, without an organizer call", async () => {
    await oneSession(transcript([userText("thanks, all good")]));
    await setReplies(world, [envelope({ snags: [] })]);
    expect((await runDream(options())).status).toBe("no-findings");
    expect(await callCount(world)).toBe(1);
    expect(branches()).toBe("");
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
    expect(branches()).toBe("");
  }, 30_000); // 13 dream runs in a row: about 2s alone, over the 5s default on a loaded machine

  it("accepts a new test file and text appended to an existing document", async () => {
    await oneSession();
    const test = 'it("builds", () => {\n  expect(true).toBe(true);\n});';
    await setReplies(world, [ANALYZER, envelope({ proposals: [{ snag: "S1", file: "new.test.ts", add: test }, { snag: "S1", file: "README.md", add: RULE }] })]);
    await runDream(options());
    const proposals: string = await committed("proposals.md");
    expect(proposals).toContain("### new.test.ts: new file");
    expect(proposals).toContain("### README.md: append at the end");
    expect(proposals).toContain(test);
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
    const written: string = await committed("proposals.md");
    expect(written.match(/### REVIEW\.md: new file/g)).toHaveLength(1);
    expect(written.match(/### REVIEW\.md: append at the end/g)).toHaveLength(1);
    expect(written.match(/### new\.test\.ts/g)).toHaveLength(1);
  });
});

describe("privacy", () => {
  it("keeps other projects' sessions out of git, quoting them only in the local report", async () => {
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
    const everything: string = [await committed("learnings.md"), await committed("proposals.md"), await committed(`report-${DAY}.md`)].join("\n");
    expect(everything).not.toContain(canary);
    expect(await localReport()).toContain(`${canary} budget is wrong`);
  });

  it("never copies a secret into git even when the model quotes around it", async () => {
    await oneSession(transcript([userText("push failed, I had set password=hunter2hunter2 in the script")]));
    const leaking = { category: "security", what: "The password hunter2 was password=hunter2hunter2", quote: "push failed" };
    const clean = { category: "security", what: "A password was hardcoded in a script", quote: "I had set [redacted] in the script" };
    await setReplies(world, [envelope({ snags: [leaking, clean] }), envelope({ proposals: [{ snag: "S1", file: "REVIEW.md", add: "- Never hardcode a password in a script." }] })]);
    await runDream(options());
    expect(await stubFile(world, "stdin-1.txt")).not.toContain("hunter2");
    const everything: string = [await committed("learnings.md"), await committed("proposals.md"), await localReport()].join("\n");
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
    expect(report).toContain("- dream branches present: 0");
  });
});
