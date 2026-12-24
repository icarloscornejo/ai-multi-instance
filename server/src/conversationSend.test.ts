import { describe, expect, it, vi } from "vitest";
import type { AgentStateEntry } from "./agentState";
import { parseConversationMessage } from "./conversationContract";
import { conversationFlags } from "./conversationFlags";
import type { IdentityResolution } from "./conversationIdentity";
import { createReceiptStore, type SendReceipt } from "./conversationReceipts";
import { createConversationSender, type ConversationSenderDeps } from "./conversationSend";
import { withSessionLock } from "./sessionLock";
import { SLASH_COMMANDS } from "./slashCommands";
import type { InstanceRecord } from "./types";
import { eachRowAsync } from "../../test-support/eachRow";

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
    lastClientInput: async () => null,
    receipts: createReceiptStore(() => NOW),
    paste,
    now: () => NOW,
    capture: async () => "",
    pressKey: async () => {},
    sleep: async () => {},
    resolveImage: async () => undefined,
    readInput: async () => "",
    clearInput: async () => true,
    commands: async () => [...(SLASH_COMMANDS.claude ?? []), { name: "/team:ship", description: "", runs: "composer" }],
    commandEnded: async () => false,
    resumable: async () => true,
    readScreen: async () => "",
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

  it("types nothing for <row> (every row)", async () => await eachRowAsync([
    ["a shell command of Claude's", "!rm -rf /", "shell-line"],
    ["a slash command after blank lines", "\n /clear", "unsupported-text"],
    ["a control character in a command's arguments", "/code-review a\u0003b", "unsafe-text"],
    ["an escape sequence", "a\u001b[201~b", "unsafe-text"],
    ["a control character", "a\u0003b", "unsafe-text"],
    ["a trailing semicolon", "ls;", "unsafe-text"],
    ["a trailing backslash, which would make Enter a new line", "cd C:\\tools\\ ", "unsafe-text"],
    ["a word that quits Claude", " quit\n", "closes-agent"],
    ["over the size limit", "é".repeat(2001), "text-too-long"],
    ["blank text", "  \n ", "invalid-payload"],
  ], async (_name, text, code) => {
    const { sender, paste } = setup();
    expect(outcome(await sender.send(INSTANCE, request({ text })))).toEqual(["failed", code]);
    expect(paste).not.toHaveBeenCalled();
  }));

  it("types nothing for the body <row> (every row)", async () => await eachRowAsync([undefined, null, "text", { actionId: "short", conversationKey: "key-1", text: "a" }, { text: "a" }], async (body) => {
      const { sender, paste } = setup();
      const receipt = await sender.send(INSTANCE, body);
      expect(outcome(receipt)).toEqual(["failed", "invalid-payload"]);
      expect(parseConversationMessage(JSON.stringify(receipt)).ok).toBe(true);
      expect(paste).not.toHaveBeenCalled();
    }));

  it("types nothing when <row> (every row)", async () => await eachRowAsync([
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
  ], async (_name, changes, code) => {
    const { sender, paste } = setup(changes);
    expect(outcome(await sender.send(INSTANCE, request()))).toEqual(["failed", code]);
    expect(paste).not.toHaveBeenCalled();
  }));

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
  it("presses no Enter when <row> after the paste, and says it does not know (every row)", async () => await eachRowAsync(([
    ["a restart starts", (after) => ({ isRestarting: after })],
    ["a request appears", (after) => ({ agentState: async () => ({ state: after() ? "waiting" : "idle" }) as AgentStateEntry })],
    ["the conversation changes", (after) => ({ resolve: async () => resolved(after() ? { conversationKey: "key-2" } : {}) })],
    ["the pane enters copy mode", (after) => ({ paneInMode: async () => after() })],
    ["someone types in a terminal client", (after) => ({ lastClientInput: async () => (after() ? NOW / 1000 : NOW / 1000 - 60) })],
  ] as [string, (after: () => boolean) => Partial<ConversationSenderDeps>][]), async (_name: string, changes: (after: () => boolean) => Partial<ConversationSenderDeps>) => {
    let landed = false;
    const paste = vi.fn<ConversationSenderDeps["paste"]>(async (_session, _text, _target, beforeEnter) => {
      landed = true;
      return { submitted: await beforeEnter!() };
    });
    const { sender } = setup({ ...changes(() => landed), paste });
    expect(outcome(await sender.send(INSTANCE, request()))).toEqual(["uncertain", "pasted-not-submitted"]);
  }));

  it("does not know what happened when the paste fails", async () => {
    const paste = vi.fn<ConversationSenderDeps["paste"]>(async () => Promise.reject(new Error("tmux")));
    const { sender } = setup({ paste });
    expect(outcome(await sender.send(INSTANCE, request()))).toEqual(["uncertain", "paste-failed"]);
  });

  it("types an action id once, and answers the repeat with the same receipt", async () => {
    const { sender, paste } = setup();
    const body = request();
    const [first, twin] = await Promise.all([sender.send(INSTANCE, body), sender.send(INSTANCE, body)]);
    expect(first.state).toBe("dispatched");
    expect(twin).toEqual(first);
    expect(await sender.send(INSTANCE, body)).toEqual(first);
    expect(paste).toHaveBeenCalledTimes(1);
  });

  it("refuses a used action id with <row> (every row)", async () => await eachRowAsync([
    ["another text", { text: "bye" }, INSTANCE],
    ["another conversation", { conversationKey: "key-2" }, INSTANCE],
    ["another instance", {}, { ...INSTANCE, id: "other", tmuxSession: "ccdash-other" }],
  ], async (_name, changes, instance) => {
    const { sender, paste } = setup();
    const body = request();
    await sender.send(INSTANCE, body);
    expect(outcome(await sender.send(instance, { ...body, ...changes }))).toEqual(["failed", "action-conflict"]);
    expect(paste).toHaveBeenCalledTimes(1);
  }));

  it("knows no old receipt after a restart: the same body is a new send, with every check", async () => {
    const body = request();
    await setup().sender.send(INSTANCE, body);
    const busy = setup({ isReady: () => false });
    expect(outcome(await busy.sender.send(INSTANCE, body))).toEqual(["failed", "not-ready"]);
    const restarted = setup();
    expect((await restarted.sender.send(INSTANCE, body)).state).toBe("dispatched");
    expect(restarted.paste).toHaveBeenCalledTimes(1);
  });

  it("leaves the id of a refused send usable", async () => {
    let ready = false;
    const { sender } = setup({ isReady: () => ready });
    const body = request();
    expect((await sender.send(INSTANCE, body)).state).toBe("failed");
    ready = true;
    expect((await sender.send(INSTANCE, body)).state).toBe("dispatched");
  });

  it("types one of two concurrent messages, so they are never joined", async () => {
    let pasted: number | undefined;
    const paste = vi.fn<ConversationSenderDeps["paste"]>(async () => {
      pasted = NOW;
      return { submitted: true };
    });
    const { sender } = setup({ paste, lastPasteAt: () => pasted });
    const receipts = await Promise.all([sender.send(INSTANCE, request({ text: "a" })), sender.send(INSTANCE, request({ text: "b" }))]);
    expect(receipts.map(outcome)).toEqual([["dispatched", undefined], ["failed", "not-ready"]]);
    expect(paste).toHaveBeenCalledTimes(1);
  });

  it("types nothing while someone is typing in a terminal client", async () => {
    const { sender, paste } = setup({ lastClientInput: async () => NOW / 1000 - 1 });
    expect(outcome(await sender.send(INSTANCE, request()))).toEqual(["failed", "terminal-active"]);
    expect(paste).not.toHaveBeenCalled();
  });

  it("sends once the last keystroke is old enough", async () => {
    const { sender } = setup({ lastClientInput: async () => NOW / 1000 - 2 });
    expect((await sender.send(INSTANCE, request())).state).toBe("dispatched");
  });

  it("refuses a new send when the receipt memory is full", async () => {
    const receipts = createReceiptStore(() => NOW);
    for (let index = 0; index < 1000; index += 1) {
      receipts.start({ actionId: `held-${index}`, instanceId: "inst", conversationKey: "key-1", text: "x" });
    }
    const { sender, paste } = setup({ receipts });
    expect(outcome(await sender.send(INSTANCE, request()))).toEqual(["failed", "too-many-actions"]);
    expect(paste).not.toHaveBeenCalled();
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

describe("sending images and commands", () => {
  const NAME = "0198aaaa-bbbb-4ccc-8ddd-eeeeffff0001.png";
  const extras: Partial<ConversationSenderDeps> = {
    claudeVersion: async () => "2.1.347",
    resolveImage: async (name) => (name === NAME ? `/private/images/${name}` : undefined),
  };
  const pasted = (paste: ReturnType<typeof setup>["paste"]) => paste.mock.calls.map((call) => [call[1], call[4]]);

  it("hands the server's own paths to the paste, with the text", async () => {
    const { sender, paste } = setup(extras);
    expect((await sender.send(INSTANCE, request({ text: "look", images: [NAME] }))).state).toBe("dispatched");
    expect(pasted(paste)).toEqual([["look", [`/private/images/${NAME}`]]]);
  });

  it("types nothing for <row> (every row)", async () => await eachRowAsync([
    ["a path", ["../secret.png"], "invalid-payload"],
    ["an absolute path", [`/etc/${NAME}`], "invalid-payload"],
    ["a list that is not one", NAME, "invalid-payload"],
    ["too many", Array(6).fill(NAME), "invalid-payload"],
    ["a file that is gone", [NAME.replace("0001", "0002")], "image-missing"],
  ], async (_name, images, code) => {
    const { sender, paste } = setup(extras);
    expect(outcome(await sender.send(INSTANCE, request({ images })))).toEqual(["failed", code]);
    expect(paste).not.toHaveBeenCalled();
  }));

  it("types a verified command, alone", async () => {
    const { sender, paste } = setup(extras);
    expect((await sender.send(INSTANCE, request({ text: "/security-review" }))).state).toBe("dispatched");
    expect(outcome(await sender.send(INSTANCE, request({ text: "/security-review", images: [NAME] })))).toEqual(["failed", "invalid-payload"]);
    expect(pasted(paste)).toEqual([["/security-review", []]]);
  });

  it("says nothing was typed when the paste never started", async () => {
    const paste = vi.fn<ConversationSenderDeps["paste"]>(async () => ({ submitted: false, untouched: true }));
    const { sender } = setup({ ...extras, paste });
    expect(outcome(await sender.send(INSTANCE, request({ images: [NAME] })))).toEqual(["failed", "needs-terminal"]);
  });

  it("needs the verified Claude version for <row> (every row)", async () => await eachRowAsync([{ text: "look", images: [NAME] }, { text: "", images: [NAME] }, { text: "/code-review" }], async (body) => {
    const { sender, paste } = setup({ ...extras, claudeVersion: async () => "2.1.346" });
    expect(outcome(await sender.send(INSTANCE, request(body)))).toEqual(["failed", "send-unsupported"]);
    expect(paste).not.toHaveBeenCalled();
  }));

  it("types images with no text, <row> of them (every row)", async () => await eachRowAsync([1, 5], async (count) => {
    const { sender, paste } = setup(extras);
    expect((await sender.send(INSTANCE, request({ text: "", images: Array(count).fill(NAME) }))).state).toBe("dispatched");
    expect(pasted(paste)).toEqual([["", Array(count).fill(`/private/images/${NAME}`)]]);
  }));

  it("still refuses blank text with an empty image list", async () => {
    const { sender, paste } = setup(extras);
    expect(outcome(await sender.send(INSTANCE, request({ text: "", images: [] })))).toEqual(["failed", "invalid-payload"]);
    expect(paste).not.toHaveBeenCalled();
  });

  it("sends no images while sending is off", async () => {
    const { sender, paste } = setup({ ...extras, flags: async () => conversationFlags(undefined) });
    expect(outcome(await sender.send(INSTANCE, request({ text: "", images: [NAME] })))).toEqual(["failed", "send-disabled"]);
    expect(paste).not.toHaveBeenCalled();
  });

  it("types a repeated image-only action once, and refuses its id for other images", async () => {
    const { sender, paste } = setup(extras);
    const body = request({ text: "", images: [NAME] });
    const first: SendReceipt = await sender.send(INSTANCE, body);
    expect(await sender.send(INSTANCE, body)).toEqual(first);
    expect(outcome(await sender.send(INSTANCE, { ...body, images: [NAME, NAME] }))).toEqual(["failed", "action-conflict"]);
    expect(paste).toHaveBeenCalledTimes(1);
  });
});

describe("a draft in the terminal", () => {
  const DRAFT = "❯ secret half sentence";
  const revisionOf = async (draft: string = DRAFT, changes: Record<string, unknown> = {}): Promise<string> => {
    const { sender } = setup({ readInput: async () => draft, resolve: async () => resolved(changes) });
    return (await sender.send(INSTANCE, request(changes))).draft!.revision;
  };

  it("is left alone: its revision is answered, its text is in no answer and no log", async () => {
    const logged = vi.spyOn(console, "error");
    let input = DRAFT;
    const clearInput = vi.fn(async () => true);
    const { sender, paste } = setup({ readInput: async () => input, clearInput });
    const body = request();
    const receipt = await sender.send(INSTANCE, body);
    expect(outcome(receipt)).toEqual(["failed", "terminal-draft"]);
    expect(receipt.draft?.revision).toBeTruthy();
    expect(parseConversationMessage(JSON.stringify(receipt))).toEqual({ ok: true, message: receipt });
    expect(JSON.stringify([receipt, logged.mock.calls])).not.toContain("secret");
    expect(paste).not.toHaveBeenCalled();
    expect(clearInput).not.toHaveBeenCalled();
    input = "";
    expect((await sender.send(INSTANCE, body)).state).toBe("dispatched");
    logged.mockRestore();
  });

  it("is cleared once when the revision matches, and only the message is typed", async () => {
    const calls: string[] = [];
    const paste = vi.fn<ConversationSenderDeps["paste"]>(async (_session, text) => {
      calls.push(`paste ${text}`);
      return { submitted: true };
    });
    const clearInput = async (pane: string): Promise<boolean> => {
      calls.push(`clear ${pane}`);
      return true;
    };
    const { sender } = setup({ readInput: async () => DRAFT, clearInput, paste });
    const first = await sender.send(INSTANCE, request());
    expect((await sender.send(INSTANCE, request({ replaceDraft: first.draft!.revision }))).state).toBe("dispatched");
    expect(calls).toEqual(["clear %7", "paste hello"]);
  });

  it("answers the new revision when <row> (every row)", async () => await eachRowAsync([
    ["the draft changed", `${DRAFT} and more`, {}],
    ["the same words sit in another conversation", DRAFT, { conversationKey: "key-2" }],
  ], async (_name, draft, changes) => {
    const before = await revisionOf();
    const clearInput = vi.fn(async () => true);
    const { sender, paste } = setup({ readInput: async () => draft, resolve: async () => resolved(changes), clearInput });
    const receipt = await sender.send(INSTANCE, request({ ...changes, replaceDraft: before }));
    expect(outcome(receipt)).toEqual(["failed", "terminal-draft"]);
    expect(receipt.draft!.revision).not.toBe(before);
    expect(clearInput).not.toHaveBeenCalled();
    expect(paste).not.toHaveBeenCalled();
  }));

  it("needs the terminal when <row> (every row)", async () => await eachRowAsync([
    ["the input cannot be read", { readInput: async () => null }],
    ["reading the input fails", { readInput: async () => Promise.reject(new Error("tmux")) }],
    ["the input does not clear", { clearInput: async () => false }],
    ["clearing fails", { clearInput: async () => Promise.reject(new Error("tmux")) }],
  ], async (_name, changes) => {
    const replaceDraft = await revisionOf();
    const { sender, paste } = setup({ readInput: async () => DRAFT, ...changes });
    expect(outcome(await sender.send(INSTANCE, request({ replaceDraft })))).toEqual(["failed", "needs-terminal"]);
    expect(paste).not.toHaveBeenCalled();
  }));
});

describe("commands", () => {
  const CLAUDE = { claudeVersion: async () => "2.1.357" };

  it("types <row> after the checks of a message (every row)", async () => await eachRowAsync(["/context", "/compact keep the plan", "/clear", "/team:ship now"], async (text) => {
    const { sender, paste } = setup(CLAUDE);
    expect(outcome(await sender.send(INSTANCE, request({ text })))).toEqual(["dispatched", undefined]);
    expect(paste.mock.calls[0][1]).toBe(text);
  }));

  it("types nothing and holds nothing for <row> (every row)", async () => await eachRowAsync([
    ["/config", "opens-list"],
    ["/cont", "terminal-command"],
    ["!ls", "shell-line"],
    ["/exit", "closes-agent"],
  ], async (text, code) => {
    const { sender, paste } = setup({ ...CLAUDE, agentState: async () => ({ state: "working" }) as AgentStateEntry });
    expect(outcome(await sender.send(INSTANCE, request({ text, queue: true })))).toEqual(["failed", code]);
    expect(paste).not.toHaveBeenCalled();
  }));

  it("closes the old conversation after /clear, until its session is seen alive again", async () => {
    let clock = NOW;
    let since = "2026-12-14T09:59:00.000Z";
    const { sender, paste } = setup({ ...CLAUDE, now: () => clock, readStateFile: async () => stateFile({ since }) });
    await sender.send(INSTANCE, request({ text: "/clear" }));
    clock += 40_000;
    expect(outcome(await sender.send(INSTANCE, request()))).toEqual(["failed", "identity-changed"]);
    expect(paste).toHaveBeenCalledTimes(1);
    since = new Date(clock).toISOString();
    expect((await sender.send(INSTANCE, request())).state).toBe("dispatched");
  });

  it("closes the conversation also when /clear was pasted but not submitted", async () => {
    const paste = vi.fn<ConversationSenderDeps["paste"]>(async () => ({ submitted: false }));
    const { sender } = setup({ ...CLAUDE, paste });
    expect((await sender.send(INSTANCE, request({ text: "/clear" }))).state).toBe("uncertain");
    expect(outcome(await sender.send(INSTANCE, request()))).toEqual(["failed", "identity-changed"]);
  });

  it("keeps waiting for an open /compact when something else is pasted", async () => {
    let clock = NOW;
    let pasted: number | undefined;
    const { sender } = setup({ ...CLAUDE, now: () => clock, lastPasteAt: () => pasted });
    await sender.send(INSTANCE, request({ text: "/compact" }));
    clock += 60_000;
    pasted = clock - 40_000;
    expect(outcome(await sender.send(INSTANCE, request()))).toEqual(["failed", "not-ready"]);
  });

  it("types the first message of the new conversation as soon as /clear wrote its output", async () => {
    let pasted: number | undefined;
    let key = "key-1";
    let written = false;
    const { sender } = setup({
      ...CLAUDE,
      resolve: async () => resolved({ conversationKey: key }),
      lastPasteAt: () => pasted,
      commandEnded: async () => written,
    });
    await sender.send(INSTANCE, request({ text: "/clear" }));
    pasted = NOW;
    key = "key-2";
    const next = () => sender.send(INSTANCE, request({ conversationKey: "key-2" }));
    expect(outcome(await next())).toEqual(["failed", "not-ready"]);
    written = true;
    expect((await next()).state).toBe("dispatched");
  });

  it("starts no local command after a stop that only the screen proves", async () => {
    const screen = ["∷ Interrupted · What should Claude do instead?", "─".repeat(42), "❯ ", "─".repeat(42), "  ⏸ manual mode on"].join("\n");
    let stopped = false;
    const { sender, paste } = setup({
      ...CLAUDE,
      agentState: async () => ({ state: "working" }) as AgentStateEntry,
      readStateFile: async () => stateFile({ state: "working", turnStartedAt: "2026-12-14T09:58:00.000Z" }),
      capture: async () => (stopped ? screen : `${"─".repeat(42)}\n❯ \n${"─".repeat(42)}\n  esc to interrupt`),
      pressKey: async () => void (stopped = true),
    });
    await sender.stop(INSTANCE, { actionId: "stop-000001", conversationKey: "key-1", turnStartedAt: "2026-12-14T09:58:00.000Z" });
    expect(outcome(await sender.send(INSTANCE, request({ text: "/context" })))).toEqual(["failed", "not-ready"]);
    expect(paste).not.toHaveBeenCalled();
  });
});

describe("choices of a panel", () => {
  const TARGET = "22222222-2222-4222-8222-222222222222";
  const QUESTION = [
    "▔".repeat(60),
    "  Resume this conversation?",
    "  ❯ 1. Resume",
    "    2. Start a new conversation",
    "",
    "  Enter to confirm · Esc to cancel",
  ].join("\n");
  const OTHER_MENU = QUESTION.replace("Start a new conversation", "Something else");
  const line = `/resume ${TARGET}`;

  // What the pane shows after Enter: moved to the chosen session, a menu, or the box again.
  function world(changes: Partial<ConversationSenderDeps> = {}) {
    const state = { moved: false, screen: "", keys: [] as string[], typed: null as number | null, pasted: undefined as number | undefined };
    const receipts = createReceiptStore(() => NOW);
    const paste = vi.fn<ConversationSenderDeps["paste"]>(async () => {
      state.pasted = NOW;
      after.run();
      return { submitted: true };
    });
    const after = { run: () => {} };
    const context = setup({
      claudeVersion: async () => "2.1.357",
      resolve: async () => resolved(state.moved ? { conversationKey: "key-2", sessionId: TARGET } : {}),
      readStateFile: async () => stateFile(state.moved ? { sessionId: TARGET } : {}),
      readScreen: async () => state.screen,
      pressKey: async (_pane, key) => {
        state.keys.push(key);
        state.screen = "";
      },
      lastClientInput: async () => state.typed,
      lastPasteAt: () => state.pasted,
      paste,
      receipts,
      ...changes,
    });
    return { ...context, state, receipts, after };
  }

  it("is confirmed only once the pane runs the chosen session, and the opened one takes a message at once", async () => {
    const context = world();
    context.after.run = () => void (context.state.moved = true);
    expect(outcome(await context.sender.send(INSTANCE, request({ text: line })))).toEqual(["confirmed", undefined]);
    expect(outcome(await context.sender.send(INSTANCE, request()))).toEqual(["failed", "identity-changed"]);
    context.after.run = () => {};
    expect((await context.sender.send(INSTANCE, request({ conversationKey: "key-2" }))).state).toBe("dispatched");
  });

  it("presses one Escape on the recognized question, then the box is free at once", async () => {
    const context = world();
    context.after.run = () => void (context.state.screen = QUESTION);
    expect(outcome(await context.sender.send(INSTANCE, request({ text: line })))).toEqual(["failed", "resume-asked"]);
    expect(context.state.keys).toEqual(["Escape"]);
    context.after.run = () => {};
    expect((await context.sender.send(INSTANCE, request())).state).toBe("dispatched");
  });

  it.each([
    ["another menu is there", OTHER_MENU, null],
    ["a terminal client typed since the paste", QUESTION, NOW / 1000],
  ])("presses no key when %s, and says it does not know", async (_name, screen, typed) => {
    const context = world();
    context.after.run = () => void Object.assign(context.state, { screen, typed });
    expect(outcome(await context.sender.send(INSTANCE, request({ text: line })))).toEqual(["uncertain", "resume-unconfirmed"]);
    expect(context.state.keys).toEqual([]);
  });

  it("says Claude refused when the box is back with an output, even if the transcript shows the line", async () => {
    let receipts: ReturnType<typeof createReceiptStore>;
    const context = world({
      commandEnded: async () => true,
      sleep: async () =>
        receipts.observe([
          { conversationKey: "key-1", eventId: "u1:0", timestamp: new Date(NOW + 1000).toISOString(), source: "transcript", kind: "message", role: "user", phase: "final", text: line } as never,
        ]),
    });
    receipts = context.receipts;
    expect(outcome(await context.sender.send(INSTANCE, request({ text: line })))).toEqual(["failed", "resume-refused"]);
    expect(context.state.keys).toEqual([]);
  });

  it("ends as not confirmed when a look fails, never as a failed paste", async () => {
    const context = world({ readScreen: async () => Promise.reject(new Error("tmux")) });
    expect(outcome(await context.sender.send(INSTANCE, request({ text: line })))).toEqual(["uncertain", "resume-unconfirmed"]);
  });

  it("types nothing for a conversation that cannot be resumed, and never queues a choice", async () => {
    const refused = world({ resumable: async () => false });
    expect(outcome(await refused.sender.send(INSTANCE, request({ text: line })))).toEqual(["failed", "resume-unavailable"]);
    expect(refused.paste).not.toHaveBeenCalled();
    for (const text of [line, "/config model=opus"]) {
      const { sender, paste } = world({ agentState: async () => ({ state: "working" }) as AgentStateEntry });
      expect(outcome(await sender.send(INSTANCE, request({ text, queue: true })))).toEqual(["failed", "busy"]);
      expect(paste).not.toHaveBeenCalled();
    }
  });

  it("types a model choice as it is", async () => {
    const { sender, paste } = world();
    expect((await sender.send(INSTANCE, request({ text: "/config model=opus" }))).state).toBe("dispatched");
    expect(paste.mock.calls[0][1]).toBe("/config model=opus");
  });
});
