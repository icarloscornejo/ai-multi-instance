// The server's queue of held messages: order, one turn at a time, withdrawal, stops and the limit.
// One mutable world with a fake clock; drains are driven by hand and nothing sleeps.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentState, AgentStateEntry } from "./agentState";
import { conversationFlags } from "./conversationFlags";
import type { IdentityResolution } from "./conversationIdentity";
import { createReceiptStore, type SendReceipt } from "./conversationReceipts";
import { createConversationSender, type ConversationSenderDeps } from "./conversationSend";
import { withSessionLock } from "./sessionLock";
import { SLASH_COMMANDS } from "./slashCommands";
import type { InstanceRecord } from "./types";
import { eachRowAsync } from "../../test-support/eachRow";

const INSTANCE = { id: "inst", provider: "claude", tmuxSession: "ccdash-queue" } as InstanceRecord;
const OTHER = { id: "other", provider: "claude", tmuxSession: "ccdash-queue-other" } as InstanceRecord;
const START = Date.parse("2026-12-14T10:00:00.000Z");
const RULE = "─".repeat(42);
const screen = (above: string[], mode: string): string =>
  [...above, RULE, "❯ ", RULE, "  Haiku 5.5 | 42k/1m", mode].join("\n");
const BUSY = screen(["❯ Write a story"], "  ⏸ manual mode on · esc to interrupt");
const STOPPED = screen(["∷ Interrupted · What should Claude do", "  instead?"], "  ⏸ manual mode on");

function setup(changes: Partial<ConversationSenderDeps> = {}, tickMs = 0) {
  const world = {
    now: START,
    state: "idle" as AgentState,
    stateAt: START - 60_000,
    key: "key-1",
    gone: false,
    unresolved: false,
    draft: "",
    write: true,
    restarting: false,
    stopped: false,
    submitted: true,
    pastedAt: undefined as number | undefined,
    typed: [] as string[],
    // The last local command wrote its output.
    written: false,
  };
  const resolve = async (instance: InstanceRecord): Promise<IdentityResolution> => {
    if (world.gone) return { status: "no-agent" } as IdentityResolution;
    if (world.unresolved) return { status: "unresolved", reason: "no-transcript" } as unknown as IdentityResolution;
    return {
      status: "resolved",
      identity: {
        conversationKey: instance.id === "inst" ? world.key : "key-other",
        instanceId: instance.id,
        paneId: instance.id === "inst" ? "%7" : "%8",
        paneJobPid: 100,
        generation: "g",
        provider: "claude",
        profile: "/p",
        sessionId: "session-1",
        transcript: "/p/projects/x/session-1.jsonl",
        link: "reported",
      },
    };
  };
  const paste = vi.fn<ConversationSenderDeps["paste"]>(async (_session, text, _target, beforeEnter) => {
    world.typed.push(text);
    if (_session === INSTANCE.tmuxSession) world.pastedAt = world.now;
    return { submitted: (await beforeEnter!()) && world.submitted };
  });
  const receipts = createReceiptStore(() => world.now);
  const deps: ConversationSenderDeps = {
    flags: async () => conversationFlags({ providers: { claude: { write: world.write } } }),
    resolve,
    agentState: async () => ({ state: world.state, updatedAt: new Date(world.stateAt).toISOString() }) as AgentStateEntry,
    readStateFile: async () =>
      JSON.stringify({
        provider: "claude",
        paneJobPid: 100,
        sessionId: "session-1",
        state: world.state,
        updatedAt: new Date(world.stateAt).toISOString(),
        turnStartedAt: new Date(START).toISOString(),
      }),
    isReady: () => true,
    isRestarting: () => world.restarting,
    // New enough for images.
    claudeVersion: async () => "2.1.347",
    paneInMode: async () => false,
    lastPasteAt: (session) => (session === INSTANCE.tmuxSession ? world.pastedAt : undefined),
    lastClientInput: async () => null,
    receipts,
    paste,
    now: () => world.now,
    capture: async () => (world.stopped ? STOPPED : BUSY),
    pressKey: async () => void (world.stopped = true),
    sleep: async () => {},
    resolveImage: async () => undefined,
    readInput: async () => world.draft,
    clearInput: async () => {
      world.draft = "";
      return true;
    },
    commands: async () => SLASH_COMMANDS.claude ?? [],
    commandEnded: async () => world.written,
    resumable: async () => true,
    readScreen: async () => "",
    ...changes,
  };
  const sender = createConversationSender(deps, tickMs);
  const work = (): void => {
    world.now += 1_000;
    world.state = "working";
    world.stateAt = world.now;
  };
  // A turn ends: the agent writes an idle newer than the last paste.
  const finishTurn = (): void => {
    world.now += 5_000;
    world.state = "idle";
    world.stateAt = world.now;
  };
  const turn = async (): Promise<void> => {
    finishTurn();
    await sender.drain();
  };
  const receiptOf = (actionId: string, instance = INSTANCE): SendReceipt | undefined =>
    receipts.list(instance.id).find((each) => each.actionId === actionId);
  return { world, sender, deps, receipts, paste, work, finishTurn, turn, receiptOf };
}

let serial = 0;
const message = (text: string, changes: Record<string, unknown> = {}) => ({
  actionId: `queue-${String((serial += 1)).padStart(6, "0")}`,
  conversationKey: "key-1",
  text,
  queue: true,
  ...changes,
});

const outcome = (receipt: SendReceipt | undefined) => [receipt?.state, receipt?.error?.code];
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((done) => (resolve = done));
  return { promise, resolve };
}

// Three held behind a working agent.
async function three(context: ReturnType<typeof setup>) {
  context.work();
  const requests = [message("one"), message("two"), message("three")];
  for (const each of requests) expect(outcome(await context.sender.send(INSTANCE, each))).toEqual(["queued", undefined]);
  return requests;
}

afterEach(() => void vi.useRealTimers());

describe("who can queue", () => {
  it("refuses as before when writing is off, and ends a queue when it is turned off", async () => {
    const context = setup();
    context.world.write = false;
    context.work();
    expect(outcome(await context.sender.send(INSTANCE, message("no")))).toEqual(["failed", "send-disabled"]);
    context.world.write = true;
    const [first, second] = await three(context);
    context.world.write = false;
    await context.turn();
    expect(outcome(context.receiptOf(first.actionId))).toEqual(["failed", "send-disabled"]);
    expect(outcome(context.receiptOf(second.actionId))).toEqual(["failed", "queue-stopped"]);
    expect(context.paste).not.toHaveBeenCalled();
  });
});

describe("a dialog command behind a held message", () => {
  it("is refused, not held: it could never be typed", async () => {
    const context = setup({ claudeVersion: async () => "2.1.357" });
    await three(context);
    expect(outcome(await context.sender.send(INSTANCE, message("/model")))).toEqual(["failed", "opens-list"]);
  });
});

describe("order and one turn at a time", () => {
  it("types held messages in order, one per finished turn", async () => {
    const context = setup();
    await three(context);
    await context.sender.drain();
    expect(context.world.typed).toEqual([]);
    await context.turn();
    expect(context.world.typed).toEqual(["one"]);
    context.work();
    await context.sender.drain();
    expect(context.world.typed).toEqual(["one"]);
    await context.turn();
    await context.turn();
    expect(context.world.typed).toEqual(["one", "two", "three"]);
  });

  it("does not trust the idle from before the paste", async () => {
    const context = setup();
    expect(outcome(await context.sender.send(INSTANCE, message("one")))).toEqual(["dispatched", undefined]);
    expect(outcome(await context.sender.send(INSTANCE, message("two")))).toEqual(["queued", undefined]);
    await context.sender.drain();
    await context.sender.drain();
    expect(context.world.typed).toEqual(["one"]);
    await context.turn();
    expect(context.world.typed).toEqual(["one", "two"]);
  });

  it("drains on its own interval with nobody watching, and leaves no timer", async () => {
    vi.useFakeTimers();
    const context = setup({}, 2_000);
    context.work();
    await context.sender.send(INSTANCE, message("one"));
    expect(vi.getTimerCount()).toBe(1);
    context.finishTurn();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(context.world.typed).toEqual(["one"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("never lets a plain send pass a held one", async () => {
    const context = setup();
    context.work();
    expect(outcome(await context.sender.send(INSTANCE, message("plain", { queue: undefined })))).toEqual(["failed", "busy"]);
    await context.sender.send(INSTANCE, message("held"));
    context.finishTurn();
    for (const changes of [{ queue: undefined }, { queue: undefined, replaceDraft: "r1" }]) {
      expect(outcome(await context.sender.send(INSTANCE, message("plain", changes)))).toEqual(["failed", "busy"]);
    }
    expect(context.paste).not.toHaveBeenCalled();
  });

  it("puts a send that arrives during a dispatch at the end", async () => {
    const context = setup();
    const gate = deferred<{ submitted: boolean }>();
    await three(context);
    context.paste.mockImplementationOnce(async (_session, text) => {
      context.world.typed.push(text);
      context.world.pastedAt = context.world.now;
      return gate.promise;
    });
    context.finishTurn();
    const draining = context.sender.drain();
    await flush();
    const late = context.sender.send(INSTANCE, message("four"));
    gate.resolve({ submitted: true });
    await draining;
    expect(outcome(await late)).toEqual(["queued", undefined]);
    await context.turn();
    await context.turn();
    await context.turn();
    expect(context.world.typed).toEqual(["one", "two", "three", "four"]);
  });
});

describe("withdrawing", () => {
  it("withdraws a held message and keeps the order of the others", async () => {
    const context = setup();
    const [, second] = await three(context);
    const body = { actionId: second.actionId, conversationKey: "key-1" };
    expect(outcome(await context.sender.withdraw(OTHER, body))).toEqual(["uncertain", "unconfirmed"]);
    expect(outcome(await context.sender.withdraw(INSTANCE, body))).toEqual(["withdrawn", undefined]);
    expect(outcome(await context.sender.withdraw(INSTANCE, body))).toEqual(["withdrawn", undefined]);
    expect(outcome(await context.sender.withdraw(INSTANCE, { ...body, actionId: "unknown-000" }))).toEqual(["uncertain", "unconfirmed"]);
    expect(outcome(await context.sender.withdraw(INSTANCE, {}))).toEqual(["failed", "invalid-payload"]);
    await context.turn();
    await context.turn();
    expect(context.world.typed).toEqual(["one", "three"]);
  });

  it("has one winner against the dispatch: the withdraw while MI looks", async () => {
    const gate = deferred<string>();
    let looking = false;
    const context = setup({ readInput: () => (looking ? gate.promise : Promise.resolve("")) });
    context.work();
    const held = message("one");
    await context.sender.send(INSTANCE, held);
    context.finishTurn();
    looking = true;
    const draining = context.sender.drain();
    await flush();
    expect(outcome(await context.sender.withdraw(INSTANCE, held))).toEqual(["withdrawn", undefined]);
    gate.resolve("");
    await draining;
    expect(context.paste).not.toHaveBeenCalled();
    expect(outcome(context.receiptOf(held.actionId))).toEqual(["withdrawn", undefined]);
  });

  it("has one winner against the dispatch: the typing once claimed", async () => {
    const context = setup();
    const gate = deferred<{ submitted: boolean }>();
    context.work();
    const held = message("one");
    await context.sender.send(INSTANCE, held);
    context.paste.mockImplementationOnce(async () => gate.promise);
    context.finishTurn();
    const draining = context.sender.drain();
    await flush();
    expect(outcome(await context.sender.withdraw(INSTANCE, held))).toEqual(["pending", undefined]);
    gate.resolve({ submitted: true });
    await draining;
    expect(outcome(context.receiptOf(held.actionId))).toEqual(["dispatched", undefined]);
    expect(context.paste).toHaveBeenCalledTimes(1);
  });
});

describe("a head that cannot be typed yet", () => {
  it("stays held with its reason, nobody passes, and it goes on by itself", async () => {
    await eachRowAsync(
      [
        ["draft", "terminal-draft"],
        ["request", "needs-terminal"],
        ["restart", "not-ready"],
        ["new session without transcript", "not-ready"],
      ] as const,
      async (blocker, code) => {
        const context = setup();
        const [first] = await three(context);
        context.finishTurn();
        if (blocker === "draft") context.world.draft = "half a thought";
        if (blocker === "request") context.world.state = "waiting";
        if (blocker === "restart") context.world.restarting = true;
        if (blocker === "new session without transcript") context.world.unresolved = true;
        await context.sender.drain();
        await context.sender.drain();
        const held = context.receiptOf(first.actionId);
        expect([blocker, ...outcome(held)]).toEqual([blocker, "queued", code]);
        expect(held?.draft !== undefined).toBe(blocker === "draft");
        expect(JSON.stringify(held)).not.toContain("half a thought");
        expect(context.world.typed).toEqual([]);
        Object.assign(context.world, { draft: "", restarting: false, unresolved: false });
        await context.turn();
        await context.turn();
        await context.turn();
        expect(context.world.typed).toEqual(["one", "two", "three"]);
      }
    );
  });

  it("is held, with the reason, when a request waits and nothing is held yet", async () => {
    const context = setup();
    context.world.state = "waiting";
    expect(outcome(await context.sender.send(INSTANCE, message("plain", { queue: false })))).toEqual(["failed", "needs-terminal"]);
    expect(outcome(await context.sender.send(INSTANCE, message("one")))).toEqual(["queued", "needs-terminal"]);
    await context.turn();
    expect(context.world.typed).toEqual(["one"]);
  });

  it("types the head over a draft once the same id agrees to replace it", async () => {
    const context = setup();
    context.work();
    const held = message("one");
    await context.sender.send(INSTANCE, held);
    context.world.draft = "old words";
    await context.turn();
    const revision = context.receiptOf(held.actionId)!.draft!.revision;
    const answer = await context.sender.send(INSTANCE, { ...held, queue: undefined, replaceDraft: revision });
    expect(answer.state).toBe("queued");
    await context.sender.drain();
    expect(context.world.typed).toEqual(["one"]);
  });
});

describe("a queue that ends", () => {
  it("types nothing behind a head that can never be typed or was not submitted", async () => {
    await eachRowAsync(["image", "submit"] as const, async (failure) => {
      const context = setup();
      context.work();
      const first = message("one", failure === "image" ? { images: ["0a1b2c3d-0000-4000-8000-000000000000.png"] } : {});
      const second = message("two");
      const answered = await context.sender.send(INSTANCE, first);
      await context.sender.send(INSTANCE, second);
      expect([failure, answered.state]).toEqual([failure, "queued"]);
      context.world.submitted = false;
      await context.turn();
      await context.turn();
      expect(context.receiptOf(first.actionId)?.state).toBe(failure === "image" ? "failed" : "uncertain");
      expect(outcome(context.receiptOf(second.actionId))).toEqual(["failed", "queue-stopped"]);
      expect(context.world.typed).toEqual(failure === "image" ? [] : ["one"]);
    });
  });

  it("ends with a verified Stop and survives a refused one", async () => {
    const context = setup();
    const [first, , third] = await three(context);
    const stop = { actionId: "stop-000001", conversationKey: "key-1", turnStartedAt: new Date(START).toISOString() };
    await context.sender.stop(INSTANCE, { ...stop, turnStartedAt: "2026-12-14T08:00:00.000Z" });
    expect(outcome(context.receiptOf(first.actionId))).toEqual(["queued", undefined]);
    await context.sender.stop(INSTANCE, stop);
    expect(outcome(context.receiptOf(first.actionId))).toEqual(["failed", "turn-stopped"]);
    expect(outcome(context.receiptOf(third.actionId))).toEqual(["failed", "turn-stopped"]);
    await context.turn();
    expect(context.paste).not.toHaveBeenCalled();
  });

  it("gives a changed conversation nothing", async () => {
    await eachRowAsync(["new key", "no agent"] as const, async (change) => {
      const context = setup();
      const [first, second] = await three(context);
      if (change === "new key") context.world.key = "key-2";
      else context.world.gone = true;
      await context.turn();
      expect([change, ...outcome(context.receiptOf(first.actionId))]).toEqual([change, "failed", "identity-changed"]);
      expect(outcome(context.receiptOf(second.actionId))).toEqual(["failed", "queue-stopped"]);
      expect(context.paste).not.toHaveBeenCalled();
      if (change === "new key") {
        expect(outcome(await context.sender.send(INSTANCE, message("new", { conversationKey: "key-2" })))).toEqual(["dispatched", undefined]);
      }
    });
  });

  it("is forgotten by a new MI, which types nothing of it", async () => {
    const before = setup();
    const [first] = await three(before);
    const after = setup();
    expect(outcome(await after.sender.withdraw(INSTANCE, first))).toEqual(["uncertain", "unconfirmed"]);
    await after.turn();
    expect(after.receipts.list(INSTANCE.id)).toEqual([]);
    expect(after.paste).not.toHaveBeenCalled();
  });
});

describe("sessions, limit and privacy", () => {
  it("types another session while one is busy with its lock", async () => {
    const context = setup();
    context.work();
    await context.sender.send(INSTANCE, message("mine"));
    await context.sender.send(OTHER, message("theirs", { conversationKey: "key-other" }));
    expect(outcome(await context.sender.send(OTHER, message("stray")))).toEqual(["failed", "identity-changed"]);
    context.finishTurn();
    const gate = deferred<void>();
    const lock = withSessionLock(INSTANCE.tmuxSession, () => gate.promise);
    const draining = context.sender.drain();
    await flush();
    await flush();
    expect(context.world.typed).toEqual(["theirs"]);
    gate.resolve();
    await Promise.all([lock, draining]);
    expect(context.world.typed).toEqual(["theirs", "mine"]);
  });

  it("holds 20 per conversation and says so", async () => {
    const context = setup();
    context.work();
    const held = [];
    for (let index = 0; index < 20; index += 1) {
      held.push(message(`message ${index}`));
      expect((await context.sender.send(INSTANCE, held[index])).state).toBe("queued");
    }
    expect(outcome(await context.sender.send(INSTANCE, message("one too many")))).toEqual(["failed", "queue-full"]);
    expect((await context.sender.send(OTHER, message("theirs", { conversationKey: "key-other" }))).state).toBe("queued");
    await context.sender.withdraw(INSTANCE, held[0]);
    expect((await context.sender.send(INSTANCE, message("room again"))).state).toBe("queued");
  });

  it("puts no text in a log or a receipt", async () => {
    const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "warn"), vi.spyOn(console, "error")];
    for (const log of logs) log.mockImplementation(() => {});
    let broken = false;
    const context = setup({
      paneInMode: async () => {
        if (broken) throw new Error("canary-secret");
        return false;
      },
    });
    context.work();
    const first = message("canary-secret one");
    const second = message("canary-secret two");
    await context.sender.send(INSTANCE, first);
    await context.sender.send(INSTANCE, second);
    broken = true;
    await context.turn();
    broken = false;
    await context.sender.withdraw(INSTANCE, second);
    context.paste.mockRejectedValueOnce(new Error("canary-secret"));
    await context.turn();
    expect(JSON.stringify(logs.map((log) => log.mock.calls))).not.toContain("canary");
    expect(JSON.stringify(context.receipts.list(INSTANCE.id))).not.toContain("canary");
    for (const log of logs) log.mockRestore();
  });
});

describe("commands in the queue", () => {
  async function held(...texts: string[]) {
    const context = setup();
    context.work();
    const requests = texts.map((text) => message(text));
    for (const each of requests) await context.sender.send(INSTANCE, each);
    return { context, requests };
  }

  it("holds a command in its order, and /compact keeps the next one until it wrote its output", async () => {
    const { context } = await held("/compact", "after");
    await context.turn();
    expect(context.world.typed).toEqual(["/compact"]);
    // Past the 30 s fallback, with a newer idle: still compacting.
    context.world.now += 60_000;
    await context.turn();
    expect(context.world.typed).toEqual(["/compact"]);
    context.world.written = true;
    await context.sender.drain();
    expect(context.world.typed).toEqual(["/compact", "after"]);
  });

  it("gives a silent /compact ten minutes", async () => {
    const { context } = await held("/compact", "after");
    await context.turn();
    context.world.now += 10 * 60_000;
    await context.turn();
    expect(context.world.typed).toEqual(["/compact", "after"]);
  });

  it("never types what was held for the conversation /clear ended", async () => {
    const { context, requests } = await held("/clear", "old");
    await context.turn();
    expect(context.world.typed).toEqual(["/clear"]);
    expect(outcome(context.receiptOf(requests[1].actionId))).toEqual(["failed", "identity-changed"]);
  });
});
