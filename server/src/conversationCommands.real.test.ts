// /compact and /clear typed for real into a fake agent, on a tmux server of this file's own.
// The isolation is tmux.real.test.ts's: without clearing TMUX every command here, kill-server
// included, would reach the real dashboard server.
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { commandEnded } from "./claudeCommands";
import { conversationFlags } from "./conversationFlags";
import { createReceiptStore } from "./conversationReceipts";
import { createConversationSender, type ConversationSenderDeps } from "./conversationSend";
import { SLASH_COMMANDS } from "./slashCommands";
import { capturePane, clearInput, lastPasteAt, pasteToSession, readInput, sendKeyToPane } from "./tmux";
import type { InstanceRecord } from "./types";

const execFileAsync = promisify(execFile);
const SESSION = "ccdash-commands";

// Claude's input box. It logs what is submitted and, on /clear, starts a new session as Claude does:
// a new transcript with the command's empty output, and the hook's report with the new id.
const AGENT = `
const fs = require("node:fs");
const path = require("node:path");
const dir = process.argv[2];
const rule = "\\u2500".repeat(60);
let draft = "";
let pasting = false;
// A fake question before resuming: its option labels, or null for the input box.
let menu = null;
const QUESTIONS = { "a": ["Resume", "Start a new conversation"], "b": ["Carry on", "Start afresh"] };
const draw = () => {
  if (menu) {
    const options = menu.map((label, index) => "  " + (index === 0 ? "\\u276f" : " ") + " " + (index + 1) + ". " + label);
    const lines = ["\\u2594".repeat(60), "  Resume this conversation?", ...options, "", "  Enter to confirm \\u00b7 Esc to cancel"];
    return process.stdout.write("\\x1b[2J\\x1b[H" + lines.join("\\r\\n"));
  }
  process.stdout.write("\\x1b[2J\\x1b[H" + rule + "\\r\\n\\u276f " + draft + "\\r\\n" + rule);
};
const record = (content) =>
  JSON.stringify({ type: "user", uuid: String(Math.random()), timestamp: new Date().toISOString(), message: { content } }) + "\\n";
process.stdin.setRawMode(true);
process.stdin.on("data", (data) => {
  for (const key of data.toString().match(/\\x1b\\[20[01]~|[^]/g)) {
    if (menu) {
      fs.appendFileSync(path.join(dir, "keys"), JSON.stringify(key) + "\\n");
      if (key === "\\x1b") menu = null;
      continue;
    }
    if (key.length > 1) pasting = key.endsWith("0~");
    else if (key === "\\x15") draft = "";
    else if (key === "\\r" && !pasting) {
      fs.appendFileSync(path.join(dir, "sent"), draft + "\\n");
      if (draft === "/clear") {
        fs.writeFileSync(path.join(dir, "s2.jsonl"), record("<local-command-stdout></local-command-stdout>"));
        fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify({ session: "s2", since: new Date().toISOString() }));
      }
      const resumed = /^\\/resume (\\S+)$/.exec(draft)?.[1];
      // Ids that start with a or b ask first, with the known wording or another.
      if (resumed && QUESTIONS[resumed[0]]) menu = QUESTIONS[resumed[0]];
      else if (resumed) fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify({ session: resumed, since: new Date().toISOString() }));
      draft = "";
    } else if (key !== "\\x0b") draft += key;
  }
  draw();
});
process.stdout.write("\\x1b[?2004h");
draw();
`;

describe("commands in a real pane", () => {
  const previous = { TMUX_TMPDIR: process.env.TMUX_TMPDIR, TMUX: process.env.TMUX, TMUX_PANE: process.env.TMUX_PANE };
  let dir: string;
  let pane: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "ccdash-commands-"));
    process.env.TMUX_TMPDIR = dir;
    delete process.env.TMUX;
    delete process.env.TMUX_PANE;
    await writeFile(join(dir, "agent.js"), AGENT);
    await writeFile(join(dir, "sent"), "");
    await writeFile(join(dir, "s1.jsonl"), "");
    await writeFile(join(dir, "state.json"), JSON.stringify({ session: "s1", since: new Date(0).toISOString() }));
    await execFileAsync("tmux", ["new-session", "-d", "-s", SESSION, "-x", "80", "-y", "24", `${process.execPath} ${join(dir, "agent.js")} ${dir}`]);
    pane = (await execFileAsync("tmux", ["display-message", "-p", "-t", SESSION, "#{pane_id}"])).stdout.trim();
    await until(async () => (await readInput(pane)) === "");
  });

  afterAll(async () => {
    // Only the server whose socket is inside this file's own folder.
    if (existsSync(join(dir, `tmux-${process.getuid?.() ?? 501}`, "default"))) {
      await execFileAsync("tmux", ["kill-server"]).catch(() => undefined);
    }
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(dir, { recursive: true, force: true });
  });

  async function until(done: () => Promise<boolean> | boolean): Promise<void> {
    await vi.waitFor(async () => expect(await done()).toBe(true), { timeout: 8000, interval: 50 });
  }
  const sent = (): string[] => readFileSync(join(dir, "sent"), "utf8").split("\n").filter(Boolean);
  const state = (): { session: string; since: string } => JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
  const idleAt = new Date(0).toISOString();

  function sender(changes: Partial<ConversationSenderDeps> = {}) {
    const deps = {
      flags: async () => conversationFlags({ providers: { claude: { write: true } } }),
      resolve: async () => ({
        status: "resolved",
        identity: {
          conversationKey: `key-${state().session}`,
          generation: "g",
          paneId: pane,
          paneJobPid: 1,
          provider: "claude",
          sessionId: state().session,
          transcript: join(dir, `${state().session}.jsonl`),
        },
      }),
      agentState: async () => ({ state: "idle" }),
      readStateFile: async () =>
        JSON.stringify({ provider: "claude", paneJobPid: 1, sessionId: state().session, state: "idle", updatedAt: idleAt, since: state().since }),
      isReady: () => true,
      isRestarting: () => false,
      claudeVersion: async () => "2.1.357",
      paneInMode: async () => false,
      lastPasteAt,
      lastClientInput: async () => null,
      receipts: createReceiptStore(),
      paste: pasteToSession,
      resolveImage: async () => undefined,
      now: () => Date.now(),
      capture: async () => "",
      pressKey: async () => {},
      sleep: async () => {},
      readInput,
      clearInput,
      commands: async () => SLASH_COMMANDS.claude ?? [],
      commandEnded,
      resumable: async () => true,
      readScreen: (target: string) => capturePane(target, 0),
      ...changes,
    } as unknown as ConversationSenderDeps;
    return { sender: createConversationSender(deps), receipts: deps.receipts };
  }

  const instance = { id: "inst", provider: "claude", tmuxSession: SESSION } as InstanceRecord;
  const body = (actionId: string, text: string, session: string = "s1") => ({ actionId, conversationKey: `key-${session}`, text, queue: true });

  it("waits for /compact, then /clear ends what was held and the new conversation sends at once", async () => {
    const { sender: mine, receipts } = sender();
    expect((await mine.send(instance, body("action-compact", "/compact"))).state).toBe("dispatched");
    expect((await mine.send(instance, body("action-after", "after compact"))).state).toBe("queued");
    await until(() => sent().length === 1);
    await mine.drain();
    expect(sent()).toEqual(["/compact"]);
    await appendFile(
      join(dir, "s1.jsonl"),
      `${JSON.stringify({ type: "user", uuid: "out", timestamp: new Date().toISOString(), message: { content: "<local-command-stdout>Compacted</local-command-stdout>" } })}\n`
    );
    await mine.drain();
    await until(() => sent().length === 2);
    expect(sent()[1]).toBe("after compact");

    // Held behind the paste just made, then dropped by the /clear ahead of it.
    expect((await mine.send(instance, body("action-clear", "/clear"))).state).toBe("queued");
    expect((await mine.send(instance, body("action-old", "for the old one"))).state).toBe("queued");
    await expect.poll(async () => (await mine.drain(), sent().length), { timeout: 40_000, interval: 500 }).toBe(3);
    await until(() => state().session === "s2");
    expect(receipts.list("inst").find((each) => each.actionId === "action-old")?.error?.code).toBe("identity-changed");
    const started: number = Date.now();
    await until(async () => (await mine.send(instance, body(`action-new-${Date.now()}`, "hello new", "s2"))).state === "dispatched");
    expect(Date.now() - started).toBeLessThan(10_000);
    await until(() => sent().length === 4);
    expect(sent()).not.toContain("for the old one");
  }, 60_000);

  it("resumes by id, presses one Escape on the question it knows and nothing on another wording", async () => {
    await writeFile(join(dir, "keys"), "");
    const { sender: mine } = sender({
      // The paste of the test above has nothing to do with these.
      lastPasteAt: () => undefined,
      pressKey: sendKeyToPane,
      sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, Math.min(ms, 100))),
    });
    const resume = async (actionId: string, sessionId: string) => {
      const session: string = state().session;
      return mine.send(instance, { actionId, conversationKey: `key-${session}`, text: `/resume ${sessionId}` });
    };
    const moved = "11111111-1111-4111-8111-111111111111";
    expect((await resume("action-move", moved)).state).toBe("confirmed");
    expect(state().session).toBe(moved);
    const keys = (): string[] => readFileSync(join(dir, "keys"), "utf8").split("\n").filter(Boolean);

    expect((await resume("action-asked", "aaaaaaaa-1111-4111-8111-111111111111")).error?.code).toBe("resume-asked");
    expect(keys()).toEqual([JSON.stringify("\x1b")]);
    await until(async () => (await readInput(pane)) === "");

    expect((await resume("action-reworded", "bbbbbbbb-1111-4111-8111-111111111111")).error?.code).toBe("resume-unconfirmed");
    expect(keys()).toHaveLength(1);
    expect(state().session).toBe(moved);
  }, 60_000);
});
