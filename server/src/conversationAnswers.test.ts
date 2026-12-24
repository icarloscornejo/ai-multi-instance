import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createConversationAnswers, type ConversationAnswersDeps } from "./conversationAnswers";
import { parseConversationMessage, type PendingRequest } from "./conversationContract";
import { conversationFlags } from "./conversationFlags";
import type { IdentityResolution } from "./conversationIdentity";
import type { InstanceRecord } from "./types";

const INSTANCE = { id: "deadbeef", provider: "claude", tmuxSession: "ccdash-deadbeef", locationPath: "/work/instance" } as InstanceRecord;
const NOW = 1_800_000_000_000;
const NOW_SECONDS = NOW / 1000;

let directory: string;
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), "ai-mi-answers-"));
});
afterEach(async () => {
  await fs.rm(directory, { recursive: true, force: true });
});

const resolved = (changes: Record<string, unknown> = {}): IdentityResolution => ({
  status: "resolved",
  identity: {
    conversationKey: "key-1",
    instanceId: "deadbeef",
    paneId: "%7",
    paneJobPid: 100,
    generation: "g",
    provider: "claude",
    profile: "/p",
    sessionId: "session-1",
    transcript: "/p/projects/x/session-1.jsonl",
    link: "reported",
    ...changes,
  },
});

const dialog = (subject: string): string =>
  [`> earlier: rm -rf build`, "─".repeat(60), " Bash command", ` ${subject}`, " Do you want to proceed?", " ❯ 1. Yes", "   2. No", " esc to cancel"].join("\n");

let screen = "";

function answers(changes: Partial<ConversationAnswersDeps> = {}) {
  return createConversationAnswers({
    flags: async () => conversationFlags({ providers: { claude: { answer: true } } }),
    resolve: async () => resolved(),
    claudeVersion: async () => "2.1.347",
    readScreen: async () => screen,
    directory: () => directory,
    isAlive: (pid) => pid === 200,
    now: () => NOW,
    ...changes,
  });
}

let serial = 0;
async function publish(changes: Record<string, unknown> = {}): Promise<string> {
  serial += 1;
  const requestId = serial.toString(16).padStart(32, "0");
  const request = {
    requestId,
    instanceId: "deadbeef",
    sessionId: "session-1",
    paneJobPid: 100,
    hookPid: 200,
    createdAt: NOW_SECONDS - 10,
    expiresAt: NOW_SECONDS + 100,
    toolName: "Bash",
    toolInput: { command: "npm test" },
    suggestions: null,
    ...changes,
  };
  await fs.writeFile(path.join(directory, `deadbeef.${requestId}.request.json`), JSON.stringify(request));
  screen = dialog((request.toolInput as { command?: string }).command ?? "");
  return requestId;
}

const decision = async (requestId: string): Promise<unknown> =>
  JSON.parse(await fs.readFile(path.join(directory, `deadbeef.${requestId}.decision.json`), "utf8"));

const body = (requestId: string, choice: unknown, changes: Record<string, unknown> = {}) => ({
  requestId,
  conversationKey: "key-1",
  choice,
  ...changes,
});

const ALLOW = { type: "allow" };

async function outcome(subject: ReturnType<typeof answers>, requestBody: unknown): Promise<[string, string | undefined]> {
  const receipt = await subject.answer(INSTANCE, requestBody);
  expect(parseConversationMessage(JSON.stringify(receipt)).ok).toBe(true);
  return [receipt.state, receipt.error?.code];
}

describe("the live request", () => {
  it("is offered with its whole command, and answered once with exactly the choice", async () => {
    const requestId = await publish();
    const subject = answers();
    expect(await subject.list(INSTANCE)).toEqual([
      {
        requestId,
        conversationKey: "key-1",
        toolName: "Bash",
        kind: "permission",
        detail: "npm test",
        allowable: true,
        always: [],
        cwd: "/work/instance",
        expiresAt: new Date((NOW_SECONDS + 100) * 1000).toISOString(),
      },
    ]);
    expect(await outcome(subject, body(requestId, { type: "deny" }))).toEqual(["dispatched", undefined]);
    expect(await outcome(subject, body(requestId, ALLOW))).toEqual(["failed", "no-request"]);
    expect(await decision(requestId)).toEqual({ behavior: "deny", message: "Denied from MI." });
    expect(await subject.list(INSTANCE)).toEqual([]);
  });

  it("lets only one of two simultaneous answers through", async () => {
    const requestId = await publish();
    const subject = answers();
    const both = await Promise.all([outcome(subject, body(requestId, ALLOW)), outcome(subject, body(requestId, { type: "deny" }))]);
    expect(both.map(([state]) => state).sort()).toEqual(["dispatched", "failed"]);
    const winner = both[0][0] === "dispatched" ? "allow" : "deny";
    expect(await decision(requestId)).toMatchObject({ behavior: winner });
  });

  it("is only the one the dialog shows, so a stale one cannot stand for another", async () => {
    const stale = await publish({ toolInput: { command: "rm -rf build" }, createdAt: NOW_SECONDS - 60 });
    const current = await publish({ toolInput: { command: "git push origin main" } });
    const subject = answers();
    expect((await subject.list(INSTANCE)).map((request) => request.requestId)).toEqual([current]);
    expect(await outcome(subject, body(stale, ALLOW))).toEqual(["failed", "no-request"]);
    screen = dialog("something else entirely");
    expect(await subject.list(INSTANCE)).toEqual([]);
    screen = "no dialog: git push origin main";
    expect(await subject.list(INSTANCE)).toEqual([]);
  });

  it.each<[string, string, string]>([
    ["a truncated longer command", "git push", dialog("git push --force origin ma…").replace("git push --force", "git pu… --force")],
    ["only the options", "curl", dialog("wget https://example.com").replace("2. No", "2. Yes, and don't ask again for: curl *")],
  ])("is not offered when the dialog shows %s", async (_name, command, shown) => {
    await publish({ toolInput: { command } });
    screen = shown;
    expect(await answers().list(INSTANCE)).toEqual([]);
  });

  it("is never an older one while a newer one waits", async () => {
    const older = await publish({ toolInput: { command: "git push" }, createdAt: NOW_SECONDS - 60 });
    await publish({ toolInput: { command: "git push --force origin main" } });
    screen = dialog("git push --force origin ma…");
    expect(await answers().list(INSTANCE)).toEqual([]);
    expect(await outcome(answers(), body(older, ALLOW))).toEqual(["failed", "no-request"]);
  });

  it("is not a newer one that an older one's dialog also contains", async () => {
    await publish({ toolInput: { command: "ls -la /etc" }, createdAt: NOW_SECONDS - 60 });
    await publish({ toolInput: { command: "ls" } });
    screen = dialog("ls -la /etc");
    expect(await answers().list(INSTANCE)).toEqual([]);
  });

  it("is none when two share their second, or when the newest was already answered", async () => {
    await publish({ toolInput: { command: "make one" }, createdAt: NOW_SECONDS - 60 });
    const newest = await publish({ toolInput: { command: "make two" } });
    await outcome(answers(), body(newest, ALLOW));
    expect(await answers().list(INSTANCE)).toEqual([]);
    await publish({ toolInput: { command: "make three" }, createdAt: NOW_SECONDS });
    await publish({ toolInput: { command: "make four" }, createdAt: NOW_SECONDS });
    screen = dialog("make three make four");
    expect(await answers().list(INSTANCE)).toEqual([]);
  });

  it.each<[string, Record<string, unknown>]>([
    ["of another session", { sessionId: "other" }],
    ["of another process", { paneJobPid: 999 }],
    ["whose hook is gone", { hookPid: 201 }],
    ["past its time", { expiresAt: NOW_SECONDS - 1 }],
    ["about to expire", { expiresAt: NOW_SECONDS + 3 }],
  ])("is never one %s", async (_name, changes) => {
    const requestId = await publish(changes);
    expect(await answers().list(INSTANCE)).toEqual([]);
    expect(await outcome(answers(), body(requestId, ALLOW))).toEqual(["failed", "no-request"]);
  });

  it("removes what dead hooks left behind", async () => {
    await publish({ hookPid: 201 });
    await publish({ expiresAt: NOW_SECONDS - 1 });
    // Turned off too: their payloads can hold secrets.
    await answers({ flags: async () => conversationFlags(undefined) }).list(INSTANCE);
    expect(await fs.readdir(directory)).toEqual([]);
  });

  it.each<[string, Partial<ConversationAnswersDeps>]>([
    ["answering is off", { flags: async () => conversationFlags(undefined) }],
    ["the CLI is too old", { claudeVersion: async () => "2.1.0" }],
    ["the agent is not Claude", { resolve: async () => resolved({ provider: "codex" }) }],
  ])("is nothing when %s", async (_name, changes) => {
    const requestId = await publish();
    expect(await answers(changes).list(INSTANCE)).toEqual([]);
    expect((await outcome(answers(changes), body(requestId, ALLOW)))[0]).toBe("failed");
    expect(await fs.readdir(directory)).toHaveLength(1);
  });

  it.each<[string, unknown, Record<string, unknown>, string]>([
    ["an invented choice", { type: "approve-all" }, {}, "invalid-payload"],
    ["no choice", undefined, {}, "invalid-payload"],
    ["answers to a permission", { type: "answers", answers: [{ selected: ["Yes"] }] }, {}, "invalid-payload"],
    ["an option Claude never offered", { type: "always", index: 0, confirmed: true }, {}, "invalid-payload"],
    ["another conversation", ALLOW, { conversationKey: "key-2" }, "identity-changed"],
    ["an invented request id", ALLOW, { requestId: "f".repeat(32) }, "no-request"],
  ])("refuses %s and writes nothing", async (_name, choice, changes, code) => {
    const requestId = await publish();
    expect(await outcome(answers(), body(requestId, choice, changes))).toEqual(["failed", code]);
    expect(await fs.readdir(directory)).toHaveLength(1);
  });

  it("shows every field that changes what would run", async () => {
    await publish({ toolInput: { command: "ls", description: "list" } });
    expect((await answers().list(INSTANCE))[0].detail).toBe("ls");
    await fs.rm(directory, { recursive: true });
    await fs.mkdir(directory);
    await publish({ toolInput: { command: "ls", dangerouslyDisableSandbox: true } });
    expect((await answers().list(INSTANCE))[0].detail).toContain('"dangerouslyDisableSandbox": true');
  });

  it("says so, and leaves nothing, when the hook quits while the answer is on its way", async () => {
    const requestId = await publish();
    const subject = answers({
      readScreen: async () => {
        await fs.rm(path.join(directory, `deadbeef.${requestId}.request.json`));
        return screen;
      },
    });
    expect(await outcome(subject, body(requestId, ALLOW))).toEqual(["failed", "no-request"]);
    expect(await fs.readdir(directory)).toEqual([]);
  });

  it.each<[string, unknown, string]>([
    ["the folder Claude runs it in", "/work/repo/web", "/work/repo/web"],
    ["the instance's folder when the hook sent none", null, "/work/instance"],
  ])("says where it applies: %s", async (_name, cwd, shown) => {
    await publish({ cwd });
    expect((await answers().list(INSTANCE))[0].cwd).toBe(shown);
  });

  it.each<[string, object[]]>([
    ["no options", []],
    ["an option with no label", [{ description: "?" }]],
  ])("is nothing for a question with %s", async (_name, options) => {
    const question = "Which one?";
    await publish({ toolName: "AskUserQuestion", toolInput: { questions: [{ question, options }] } });
    screen = dialog(question);
    expect(await answers().list(INSTANCE)).toEqual([]);
  });

  it("does not allow what is too long to be read in full", async () => {
    const command = `echo ${"x".repeat(30_000)}`;
    const requestId = await publish({ toolInput: { command } });
    const [request] = await answers().list(INSTANCE);
    expect(request.allowable).toBe(false);
    expect(await outcome(answers(), body(requestId, ALLOW))).toEqual(["failed", "invalid-payload"]);
  });
});

describe("persistent options", () => {
  const rules = { type: "addRules", behavior: "allow", destination: "session", rules: [{ toolName: "Bash", ruleContent: "npm test:*" }] };
  const directories = { type: "addDirectories", destination: "session", directories: ["/tmp/a"] };
  const suggestions = [
    { ...rules, destination: "localSettings" },
    { type: "setMode", mode: "acceptEdits", destination: "session" },
    { ...rules, behavior: "deny" },
    // A rule with no content covers the whole tool.
    { ...rules, rules: [{ toolName: "Bash" }] },
    rules,
    directories,
  ];

  it("are only Claude's own session ones, each with what it does", async () => {
    await publish({ suggestions });
    const [request]: PendingRequest[] = await answers().list(INSTANCE);
    expect(request.always).toEqual([
      { index: 0, effect: "Always allow for this session: Bash(npm test:*)" },
      { index: 1, effect: "Allow access to these folders for this session: /tmp/a" },
    ]);
  });

  it("are not taken along by a one time allow", async () => {
    const requestId = await publish({ suggestions });
    expect(await outcome(answers(), body(requestId, ALLOW))).toEqual(["dispatched", undefined]);
    expect(await decision(requestId)).toEqual({ behavior: "allow" });
  });

  it("need the confirmation and are sent back to Claude as it gave them", async () => {
    const requestId = await publish({ suggestions });
    expect(await outcome(answers(), body(requestId, { type: "always", index: 0 }))).toEqual(["failed", "invalid-payload"]);
    expect(await outcome(answers(), body(requestId, { type: "always", index: 2, confirmed: true }))).toEqual(["failed", "invalid-payload"]);
    expect(await outcome(answers(), body(requestId, { type: "always", index: 0, confirmed: true }))).toEqual(["dispatched", undefined]);
    expect(await decision(requestId)).toEqual({ behavior: "allow", updatedPermissions: [rules] });
  });
});

describe("questions", () => {
  const toolInput = {
    questions: [
      { question: "Which color?", header: "Color", multiSelect: false, options: [{ label: "Red" }, { label: "Blue" }] },
      { question: "Which toppings?", header: "Toppings", multiSelect: true, options: [{ label: "Ham" }, { label: "Basil" }] },
    ],
  };
  async function ask(): Promise<string> {
    const requestId = await publish({ toolName: "AskUserQuestion", toolInput });
    screen = dialog("Which color?");
    return requestId;
  }
  const given = (...list: unknown[]) => ({ type: "answers", answers: list });

  it("come with their options", async () => {
    await ask();
    const [request] = await answers().list(INSTANCE);
    expect(request.kind).toBe("question");
    expect(request.questions).toEqual(toolInput.questions.map((question) => ({ ...question })));
  });

  it("are answered through the hook with single, multiple and free text", async () => {
    const requestId = await ask();
    const choice = given({ selected: [], other: "Teal" }, { selected: ["Ham", "Basil"], other: "extra cheese" });
    expect(await outcome(answers(), body(requestId, choice))).toEqual(["dispatched", undefined]);
    expect(await decision(requestId)).toEqual({
      behavior: "allow",
      updatedInput: { ...toolInput, answers: { "Which color?": "Teal", "Which toppings?": "Ham, Basil, extra cheese" } },
    });
  });

  it.each<[string, unknown]>([
    ["a plain allow", ALLOW],
    ["a question left out", given({ selected: ["Red"] })],
    ["two options for a single one", given({ selected: ["Red", "Blue"] }, { selected: ["Ham"] })],
    ["an option and text for a single one", given({ selected: ["Red"], other: "Teal" }, { selected: ["Ham"] })],
    ["an unknown option", given({ selected: ["Green"] }, { selected: ["Ham"] })],
    ["the same option twice", given({ selected: ["Red"] }, { selected: ["Ham", "Ham"] })],
    ["nothing chosen", given({ selected: ["Red"] }, { selected: [], other: "  " })],
  ])("refuse %s", async (_name, choice) => {
    const requestId = await ask();
    expect(await outcome(answers(), body(requestId, choice))).toEqual(["failed", "invalid-payload"]);
    expect(await fs.readdir(directory)).toHaveLength(1);
  });
});
