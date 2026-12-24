import { describe, expect, it, vi } from "vitest";
import type { AgentStateEntry } from "./agentState";
import { parseConversationMessage } from "./conversationContract";
import { conversationFlags } from "./conversationFlags";
import type { IdentityResolution } from "./conversationIdentity";
import { createReceiptStore, type SendReceipt } from "./conversationReceipts";
import { createConversationSender, type ConversationSenderDeps } from "./conversationSend";
import type { InstanceRecord } from "./types";
import { eachRowAsync } from "../../test-support/eachRow";

const INSTANCE = { id: "inst", provider: "claude", tmuxSession: "ccdash-stop" } as InstanceRecord;
const TURN = "2026-12-14T09:59:00Z";
const RULE = "─".repeat(42);

// Claude Code's screen: the output, the input box and the footer, as seen on 2.1.347.
const screen = (above: string[], mode = "  ⏸ manual mode on · ↓ to manage"): string =>
  [...above, RULE, "❯ ", RULE, "  Haiku 5.5 | 42k/1m", mode].join("\n");
const BUSY = screen(["❯ Write a story", "⏺ The Keeper's Ledger"], "  ⏸ manual mode on · 1 shell · esc to interrupt");
const STOPPED = screen(["❯ Write a story", "⏺ The Keeper's Led", "∷ Interrupted · What should Claude do", "  instead?"]);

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
  JSON.stringify({ paneJobPid: 100, sessionId: "session-1", state: "working", updatedAt: TURN, turnStartedAt: TURN, ...changes });

// A pane that runs a turn until Escape reaches it, then shows `after`.
function setup(changes: Partial<ConversationSenderDeps> = {}, { before = BUSY, after = STOPPED } = {}) {
  let pressed = false;
  const pressKey = vi.fn<ConversationSenderDeps["pressKey"]>(async () => void (pressed = true));
  const paste = vi.fn<ConversationSenderDeps["paste"]>();
  const deps: ConversationSenderDeps = {
    flags: async () => conversationFlags({ providers: { claude: { write: true } } }),
    resolve: async () => resolved(),
    agentState: async () => ({ state: "working", updatedAt: TURN }) as AgentStateEntry,
    readStateFile: async () => stateFile(),
    isReady: () => true,
    isRestarting: () => false,
    claudeVersion: async () => "2.1.346",
    paneInMode: async () => false,
    lastPasteAt: () => undefined,
    lastClientInput: async () => null,
    receipts: createReceiptStore(),
    paste,
    now: () => Date.parse(TURN),
    capture: async () => (pressed ? after : before),
    pressKey,
    sleep: async () => {},
    resolveImage: async () => undefined,
    readInput: async () => "",
    clearInput: async () => true,
    commands: async () => [],
    commandEnded: async () => false,
    resumable: async () => true,
    readScreen: async () => "",
    ...changes,
  };
  return { sender: createConversationSender(deps), pressKey, paste };
}

let serial = 0;
const request = (changes: Record<string, unknown> = {}) => ({
  actionId: `stop-${String((serial += 1)).padStart(6, "0")}`,
  conversationKey: "key-1",
  turnStartedAt: TURN,
  ...changes,
});

const outcome = (receipt: SendReceipt) => [receipt.state, receipt.error?.code];

describe("stopping the running turn", () => {
  it("presses Escape once in the conversation's own pane and confirms it from the screen", async () => {
    const { sender, pressKey, paste } = setup();
    const receipt = await sender.stop(INSTANCE, request());
    expect(outcome(receipt)).toEqual(["confirmed", undefined]);
    expect(parseConversationMessage(JSON.stringify(receipt)).ok).toBe(true);
    expect(pressKey.mock.calls).toEqual([["%7", "Escape"]]);
    expect(paste).not.toHaveBeenCalled();
  });

  it("reads a running turn from <row> (every row)", async () => await eachRowAsync([
    ["the spinner line above the box", screen(["✻ Beaming… (5s · esc to interrupt)"])],
    ["a footer cut by a narrow pane", screen(["⏺ Working"], "  ⏸ manual mode on · 1 shell · esc to i…")],
    ["an older interrupt above the new prompt", screen(["∷ Interrupted · What should Claude do instead?", "❯ again", "✻ Beaming… (1s · esc to interrupt)"])],
  ], async (_name, before) => {
    const { sender, pressKey } = setup({}, { before });
    expect(outcome(await sender.stop(INSTANCE, request()))).toEqual(["confirmed", undefined]);
    expect(pressKey).toHaveBeenCalledTimes(1);
  }));

  it("confirms a stop made while a tool was running", async () => {
    const after = screen(["  ⎿  $ python3 -c 'import time; time.sleep(45)'", "  ⎿  Interrupted · What should Claude do instead?"]);
    const { sender } = setup({}, { after });
    expect(outcome(await sender.stop(INSTANCE, request()))).toEqual(["confirmed", undefined]);
  });

  it("types nothing with <row> (every row)", async () => await eachRowAsync([
    ["a body without a turn", {}, { turnStartedAt: undefined }, "invalid-payload"],
    ["a restart under way", { isRestarting: () => true }, {}, "stop-not-running"],
    ["an unresolved session", { resolve: async () => ({ status: "no-agent" }) as IdentityResolution }, {}, "stop-not-running"],
    ["another conversation", {}, { conversationKey: "key-old" }, "stop-turn-changed"],
    ["another turn", {}, { turnStartedAt: "2026-12-14T09:00:00Z" }, "stop-turn-changed"],
    ["Codex", { resolve: async () => resolved({ provider: "codex" }) }, {}, "stop-unavailable"],
    ["writing off", { flags: async () => conversationFlags({}) }, {}, "stop-unavailable"],
    ["an old CLI", { claudeVersion: async () => "2.1.345" }, {}, "stop-unavailable"],
    ["an idle agent", { agentState: async () => ({ state: "idle", updatedAt: TURN }) }, {}, "stop-not-running"],
    ["a waiting agent", { agentState: async () => ({ state: "waiting", updatedAt: TURN }) }, {}, "needs-terminal"],
    ["a report of another process", { readStateFile: async () => stateFile({ paneJobPid: 999 }) }, {}, "stop-turn-changed"],
    ["a report of another session", { readStateFile: async () => stateFile({ sessionId: "session-2" }) }, {}, "stop-turn-changed"],
    ["copy mode", { paneInMode: async () => true }, {}, "needs-terminal"],
    ["no interrupt hint", { capture: async () => screen(["⏺ Done"]) }, {}, "stop-not-running"],
    ["the words only typed in the input box", { capture: async () => screen(["⏺ Done"]).replace("❯ ", "❯ why does esc to interrupt show?") }, {}, "stop-not-running"],
    ["the words only in the answer above the box", { capture: async () => screen(["⏺ Press esc to interrupt a turn."]) }, {}, "stop-not-running"],
    ["a hook that already reports idle", { readStateFile: async () => stateFile({ state: "idle" }) }, {}, "stop-not-running"],
    ["a screen that is not the input box", { capture: async () => "$ esc to interrupt" }, {}, "stop-not-running"],
    ["a turn already interrupted in the terminal", { capture: async () => screen(["∷ Interrupted · What should Claude do instead?"], "  esc to interrupt") }, {}, "stop-not-running"],
    ["a check that throws", { capture: async () => Promise.reject(new Error("tmux")) }, {}, "internal"],
  ], async (_name, changes, body, code) => {
    const { sender, pressKey } = setup(changes);
    expect(outcome(await sender.stop(INSTANCE, request(body)))).toEqual(["failed", code]);
    expect(pressKey).not.toHaveBeenCalled();
  }));

  it("presses once for two clicks at the same time and for a later one", async () => {
    const { sender, pressKey } = setup({}, { after: BUSY });
    const receipts = await Promise.all([sender.stop(INSTANCE, request()), sender.stop(INSTANCE, request())]);
    receipts.push(await sender.stop(INSTANCE, request()));
    expect(receipts.map(outcome)).toEqual([
      ["uncertain", "stop-unconfirmed"],
      ["uncertain", "stop-already-requested"],
      ["uncertain", "stop-already-requested"],
    ]);
    expect(pressKey).toHaveBeenCalledTimes(1);
  });

  it("is unconfirmed when <row> (every row)", async () => await eachRowAsync([
    ["the hint goes away without the CLI saying it was interrupted", screen(["⏺ Done"])],
    ["the answer only quotes the interrupt line further up", screen(["⏺ It printed Interrupted · What should Claude do", "one", "two"])],
    ["the turn goes on", BUSY],
  ], async (_name, after) => {
    const { sender } = setup({}, { after });
    expect(outcome(await sender.stop(INSTANCE, request()))).toEqual(["uncertain", "stop-unconfirmed"]);
  }));

  const message = () => ({ actionId: `send-${String((serial += 1)).padStart(6, "0")}`, conversationKey: "key-1", text: "go on" });
  const submit: ConversationSenderDeps["paste"] = async (_session, _text, _pane, beforeEnter) => {
    const submitted = await beforeEnter!();
    return { submitted };
  };

  it("takes the next message after a stop it confirmed, though the hook still says working", async () => {
    const { sender, paste } = setup({ paste: submit });
    await sender.stop(INSTANCE, request());
    expect(outcome(await sender.send(INSTANCE, message()))).toEqual(["dispatched", undefined]);
    expect(paste).not.toHaveBeenCalled();
  });

  it("stays busy after <row> (every row)", async () => await eachRowAsync([
    ["no stop", {}, false, { after: STOPPED, before: STOPPED }],
    ["an unconfirmed stop", {}, true, { before: BUSY, after: BUSY }],
    ["another turn", { readStateFile: vi.fn(async () => stateFile()) }, true, {}],
  ], async (name, changes, stops, screens) => {
    let turn = TURN;
    let later: string | undefined;
    const readStateFile = async (): Promise<string> => stateFile({ turnStartedAt: turn });
    let pressed = false;
    const capture = async (): Promise<string> => later ?? (pressed ? (screens.after ?? STOPPED) : (screens.before ?? BUSY));
    const pressKey = async (): Promise<void> => void (pressed = true);
    const { sender } = setup({ ...changes, readStateFile, capture, pressKey });
    if (stops) await sender.stop(INSTANCE, request());
    // The screen reads as interrupted by the time of the send: only the confirmed stop is missing.
    if (name === "an unconfirmed stop") later = STOPPED;
    if (name === "another turn") turn = "2026-12-14T10:30:00Z";
    expect(outcome(await sender.send(INSTANCE, message()))).toEqual(["failed", "busy"]);
  }));

  it("holds a message after an Escape pressed in Terminal, typing nothing", async () => {
    const { sender, paste } = setup({ capture: async () => STOPPED });
    expect(outcome(await sender.send(INSTANCE, { ...message(), queue: true }))).toEqual(["queued", undefined]);
    expect(paste).not.toHaveBeenCalled();
  });

  it("stays busy once the screen no longer says interrupted", async () => {
    let shown = BUSY;
    let pressed = false;
    const { sender } = setup({
      capture: async () => shown,
      pressKey: async () => void ((pressed = true), (shown = STOPPED)),
    });
    await sender.stop(INSTANCE, request());
    expect(pressed).toBe(true);
    shown = BUSY;
    expect(outcome(await sender.send(INSTANCE, message()))).toEqual(["failed", "busy"]);
  });

  it("refuses a send right after a paste made since the stop", async () => {
    let pasted: number | undefined;
    const { sender, paste } = setup({ lastPasteAt: () => pasted, now: () => Date.parse(TURN) + 10_000 });
    await sender.stop(INSTANCE, request());
    pasted = Date.parse(TURN) + 10_000;
    expect(outcome(await sender.send(INSTANCE, message()))).toEqual(["failed", "not-ready"]);
    expect(paste).not.toHaveBeenCalled();
  });

  it("presses no Enter when the turn changes during the paste", async () => {
    let turn = TURN;
    const { sender } = setup({
      readStateFile: async () => stateFile({ turnStartedAt: turn }),
      paste: async (...parameters) => {
        turn = "2026-12-14T10:30:00Z";
        return submit(...parameters);
      },
    });
    await sender.stop(INSTANCE, request());
    expect(outcome(await sender.send(INSTANCE, message()))).toEqual(["uncertain", "pasted-not-submitted"]);
  });

  it("is uncertain when the key could not be sent, and does not try again", async () => {
    const pressKey = vi.fn<ConversationSenderDeps["pressKey"]>(async () => Promise.reject(new Error("tmux")));
    const { sender } = setup({ pressKey });
    expect(outcome(await sender.stop(INSTANCE, request()))).toEqual(["uncertain", "stop-unconfirmed"]);
    expect(outcome(await sender.stop(INSTANCE, request()))).toEqual(["uncertain", "stop-already-requested"]);
    expect(pressKey).toHaveBeenCalledTimes(1);
  });
});
