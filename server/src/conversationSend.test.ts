import { describe, expect, it, vi } from "vitest";
import type { AgentStateEntry } from "./agentState";
import { parseConversationMessage } from "./conversationContract";
import { conversationFlags } from "./conversationFlags";
import type { IdentityResolution } from "./conversationIdentity";
import { createConversationSender, type ConversationSenderDeps, type SendReceipt } from "./conversationSend";
import { withSessionLock } from "./sessionLock";
import type { InstanceRecord } from "./types";

const INSTANCE = { id: "inst", provider: "claude", tmuxSession: "ccdash-send" } as InstanceRecord;
const NOW = Date.parse("2026-12-14T10:00:00.000Z");

const resolved = (changes: Record<string, unknown> = {}): IdentityResolution => ({
  status: "resolved",
  identity: {
    conversationKey: "key-1",
    instanceId: "inst",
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

const stateFile = (changes: Record<string, unknown> = {}): string =>
  JSON.stringify({
    provider: "claude",
    paneJobPid: 100,
    sessionId: "session-1",
    state: "idle",
    updatedAt: "2026-12-14T09:59:00.000Z",
    ...changes,
  });

// Everything allows the send; each test breaks one thing.
function setup(changes: Partial<ConversationSenderDeps> = {}) {
  const paste = vi.fn<ConversationSenderDeps["paste"]>(async (_session, _text, _target, beforeEnter) => ({
    submitted: await beforeEnter!(),
  }));
  const deps: ConversationSenderDeps = {
    flags: async () => conversationFlags({ providers: { claude: { write: true } } }),
    resolve: async () => resolved(),
    agentState: async () => ({ state: "idle", updatedAt: "2026-12-14T09:59:00.000Z" }) as AgentStateEntry,
    readStateFile: async () => stateFile(),
    isReady: () => true,
    isRestarting: () => false,
    claudeVersion: async () => "2.1.346",
    paneInMode: async () => false,
    lastPasteAt: () => undefined,
    paste,
    now: () => NOW,
    capture: async () => "",
    pressKey: async () => {},
    sleep: async () => {},
    ...changes,
  };
  return { sender: createConversationSender(deps), paste: (changes.paste as typeof paste | undefined) ?? paste };
}

let serial = 0;
const request = (changes: Record<string, unknown> = {}) => ({
  actionId: `action-${String((serial += 1)).padStart(6, "0")}`,
  conversationKey: "key-1",
  text: "hello",
  ...changes,
});

const outcome = (receipt: SendReceipt) => [receipt.state, receipt.error?.code];

describe("sending a prompt", () => {
  it("pastes the text as typed into the conversation's own pane, and the receipt fits the contract", async () => {
    const { sender, paste } = setup();
    const text = 'Línea 1 🎉 世界\n\t"double" \'single\' `code` $(rm -rf /); echo\n```sh\nls\n```';
    const receipt = await sender.send(INSTANCE, request({ text }));
    expect(outcome(receipt)).toEqual(["dispatched", undefined]);
    expect(parseConversationMessage(JSON.stringify(receipt)).ok).toBe(true);
    expect(paste.mock.calls.map(([session, sent, target]) => [session, sent, target])).toEqual([["ccdash-send", text, "%7"]]);
  });

  it.each([
    ["a shell command of Claude's", "!rm -rf /", "unsupported-text"],
    ["a slash command after blank lines", "\n /clear", "unsupported-text"],
    ["an escape sequence", "a\u001b[201~b", "unsafe-text"],
    ["a control character", "a\u0003b", "unsafe-text"],
    ["a trailing semicolon", "ls;", "unsafe-text"],
    ["a trailing backslash, which would make Enter a new line", "cd C:\\tools\\ ", "unsafe-text"],
    ["a word that quits Claude", " quit\n", "unsupported-text"],
    ["over the size limit", "é".repeat(2001), "text-too-long"],
    ["blank text", "  \n ", "invalid-payload"],
  ])("types nothing for %s", async (_name, text, code) => {
    const { sender, paste } = setup();
    expect(outcome(await sender.send(INSTANCE, request({ text })))).toEqual(["failed", code]);
    expect(paste).not.toHaveBeenCalled();
  });

  it.each([undefined, null, "text", { actionId: "short", conversationKey: "key-1", text: "a" }, { text: "a" }])(
    "types nothing for the body %j",
    async (body) => {
      const { sender, paste } = setup();
      const receipt = await sender.send(INSTANCE, body);
      expect(outcome(receipt)).toEqual(["failed", "invalid-payload"]);
      expect(parseConversationMessage(JSON.stringify(receipt)).ok).toBe(true);
      expect(paste).not.toHaveBeenCalled();
    }
  );

  it.each<[string, Partial<ConversationSenderDeps>, string]>([
    ["sending is off (the default)", { flags: async () => conversationFlags(undefined) }, "send-disabled"],
    ["reading is off", { flags: async () => conversationFlags({ providers: { claude: { read: false, write: true } } }) }, "send-disabled"],
    ["a restart is in progress", { isRestarting: () => true }, "not-ready"],
    ["the agent is booting", { isReady: () => false }, "not-ready"],
    ["a shell is in the pane", { resolve: async () => ({ status: "no-agent" }) }, "not-ready"],
    ["the pane cannot be checked", { resolve: async () => ({ status: "unknown" }) }, "not-ready"],
    ["the conversation changed", { resolve: async () => resolved({ conversationKey: "key-2" }) }, "identity-changed"],
    ["the pane runs Codex", { resolve: async () => resolved({ provider: "codex" }) }, "send-unsupported"],
    ["Claude is too old", { claudeVersion: async () => "2.1.345" }, "send-unsupported"],
    ["the Claude version is unreadable", { claudeVersion: async () => null }, "send-unsupported"],
    ["there is no state", { agentState: async () => undefined }, "not-ready"],
    ["a turn is running", { agentState: async () => ({ state: "working" }) as AgentStateEntry }, "busy"],
    ["a request is waiting", { agentState: async () => ({ state: "waiting" }) as AgentStateEntry }, "needs-terminal"],
    ["the file says waiting", { readStateFile: async () => stateFile({ state: "waiting" }) }, "not-ready"],
    ["the file is another session's", { readStateFile: async () => stateFile({ sessionId: "other" }) }, "not-ready"],
    ["the file is another process's", { readStateFile: async () => stateFile({ paneJobPid: 5 }) }, "not-ready"],
    ["something was pasted after the idle", { lastPasteAt: () => NOW - 1000 }, "not-ready"],
    ["the pane is in copy mode", { paneInMode: async () => true }, "needs-terminal"],
    ["a check throws", { paneInMode: async () => Promise.reject(new Error("tmux")) }, "internal"],
  ])("types nothing when %s", async (_name, changes, code) => {
    const { sender, paste } = setup(changes);
    expect(outcome(await sender.send(INSTANCE, request()))).toEqual(["failed", code]);
    expect(paste).not.toHaveBeenCalled();
  });

  it("types nothing for an instance that does not exist", async () => {
    const { sender, paste } = setup();
    expect(outcome(await sender.send(undefined, request()))).toEqual(["failed", "instance-not-found"]);
    expect(paste).not.toHaveBeenCalled();
  });

  it("sends again after a paste once the agent went idle after it", async () => {
    const { sender } = setup({ lastPasteAt: () => Date.parse("2026-12-14T09:58:00.000Z") });
    expect((await sender.send(INSTANCE, request())).state).toBe("dispatched");
  });

  // Each one turns true only once the text is in the pane.
  it.each<[string, (after: () => boolean) => Partial<ConversationSenderDeps>]>([
    ["a restart starts", (after) => ({ isRestarting: after })],
    ["a request appears", (after) => ({ agentState: async () => ({ state: after() ? "waiting" : "idle" }) as AgentStateEntry })],
    ["the conversation changes", (after) => ({ resolve: async () => resolved(after() ? { conversationKey: "key-2" } : {}) })],
    ["the pane enters copy mode", (after) => ({ paneInMode: async () => after() })],
  ])("presses no Enter when %s after the paste, and says it does not know", async (_name, changes) => {
    let landed = false;
    const paste = vi.fn<ConversationSenderDeps["paste"]>(async (_session, _text, _target, beforeEnter) => {
      landed = true;
      return { submitted: await beforeEnter!() };
    });
    const { sender } = setup({ ...changes(() => landed), paste });
    expect(outcome(await sender.send(INSTANCE, request()))).toEqual(["uncertain", "pasted-not-submitted"]);
  });

  it("does not know what happened when the paste fails", async () => {
    const paste = vi.fn<ConversationSenderDeps["paste"]>(async () => Promise.reject(new Error("tmux")));
    const { sender } = setup({ paste });
    expect(outcome(await sender.send(INSTANCE, request()))).toEqual(["uncertain", "paste-failed"]);
  });

  it("types an action id once, and does not call the repeat a failure", async () => {
    const { sender, paste } = setup();
    const body = request();
    const receipts = await Promise.all([sender.send(INSTANCE, body), sender.send(INSTANCE, body)]);
    expect(receipts.map(outcome)).toEqual([["dispatched", undefined], ["uncertain", "duplicate-action"]]);
    expect(paste).toHaveBeenCalledTimes(1);
  });

  it("waits for the session lock and checks the restart after it", async () => {
    let restarting = false;
    const { sender, paste } = setup({ isRestarting: () => restarting });
    let release!: () => void;
    const held = withSessionLock(INSTANCE.tmuxSession, () => new Promise<void>((resolve) => (release = resolve)));
    const sent = sender.send(INSTANCE, request());
    restarting = true;
    await new Promise((resolve) => setImmediate(resolve));
    release();
    await held;
    expect(outcome(await sent)).toEqual(["failed", "not-ready"]);
    expect(paste).not.toHaveBeenCalled();
  });
});
