import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./apiError";
import { createOutbox, type Outbox, type OutboxIo } from "./conversationOutbox";
import type { ConversationEvent } from "./types";

const SINCE = "2026-03-02T12:00:00.000Z";
const LATER = "2026-03-02T12:00:05.000Z";

const say = (eventId: string, text: string, timestamp: string = LATER, extra: object = {}): ConversationEvent => ({
  conversationKey: "k",
  eventId,
  timestamp,
  source: "transcript",
  kind: "message",
  role: "user",
  text,
  phase: "final",
  ...extra,
});

interface Call {
  body: Record<string, unknown>;
  signal: AbortSignal;
  answer(value: unknown): Promise<void>;
  reject(error: unknown): Promise<void>;
}

const flush = (ms = 0): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);

function fakeIo() {
  const uploads: Call[] = [];
  const sends: Call[] = [];
  const withdraws: Call[] = [];
  const asks: Call[] = [];
  const call = (list: Call[], body: Record<string, unknown>, signal: AbortSignal): Promise<never> =>
    new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error("aborted")));
      list.push({
        body,
        signal,
        answer: async (value) => {
          resolve(value as never);
          await flush();
        },
        reject: async (error) => {
          reject(error);
          await flush();
        },
      });
    });
  const io: OutboxIo = {
    upload: (file, signal) => call(uploads, { name: file.name }, signal),
    send: (_instanceId, body, signal) => call(sends, body, signal),
    withdraw: (_instanceId, body, signal) => call(withdraws, body, signal),
    receipt: (_instanceId, actionId, signal) => call(asks, { actionId }, signal),
  };
  return { io, uploads, sends, withdraws, asks };
}

const receipt = (state: string, code?: string, over: object = {}): object => ({
  schemaVersion: 1,
  type: "receipt",
  actionId: "action-000001",
  state,
  ...(code !== undefined && { error: { code, message: `Error ${code}`, retryable: false } }),
  ...over,
});

const png = (name: string): File => new File(["x"], name, { type: "image/png" });
const texts = (outbox: Outbox, key = "k"): string[] => outbox.get(key).sent.map((each) => each.text);
const phases = (outbox: Outbox, key = "k"): string[] => outbox.get(key).sent.map((each) => each.phase);

function setup(live = true) {
  const fake = fakeIo();
  const outbox: Outbox = createOutbox(fake.io);
  const link = (key = "k", events: ConversationEvent[] = []): void => outbox.connection("i", { conversationKey: key, events });
  const cut = (): void => outbox.connection("i", undefined);
  let count = 0;
  const send = (text: string, files: File[] = [], key = "k") =>
    outbox.send("i", key, { actionId: `a${(count += 1)}`, text, files });
  if (live) link("k", [say("e0", "earlier", SINCE, { role: "assistant" })]);
  return { ...fake, outbox, link, cut, send };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("after a /resume", () => {
  it("leaves drafts and images with their conversation: only a /clear carries them", () => {
    const { outbox } = setup();
    const file: File = png("a.png");
    outbox.setDraft("k", "half written");
    outbox.setFiles("k", [file]);
    outbox.arrived("i", "k", "g");
    outbox.arrived("i", "k2", "g");
    expect(outbox.get("k")).toMatchObject({ draft: "half written", files: [file] });
    expect(outbox.get("k2")).toMatchObject({ draft: "", files: [] });
  });

  it("fails a hand-typed choice that could not be typed, instead of posting it again later", async () => {
    const { outbox, send, sends } = setup();
    void send("/config model=opus");
    await sends[0].answer(receipt("failed", "not-ready"));
    expect(phases(outbox)).toEqual(["failed"]);
  });

  it("does not take the line in the transcript for the answer: Claude writes a refused one too", () => {
    const line = "/resume 0198aaaa-bbbb-4ccc-8ddd-eeeeffff0001";
    const { outbox, send } = setup();
    void send(line);
    outbox.reconcile("k", [say("e1", line)]);
    expect(texts(outbox)).toEqual([line]);
  });
});

describe("outbox order", () => {
  it("empties the draft at once and posts one message at a time, in order, to the queue", async () => {
    const { outbox, send, sends } = setup();
    outbox.setDraft("k", "one");
    void send("one");
    void send("two");
    expect(outbox.get("k").draft).toBe("");
    expect(phases(outbox)).toEqual(["sending", "waiting"]);
    expect(sends.map((each) => each.body)).toEqual([{ actionId: "a1", conversationKey: "k", text: "one", queue: true }]);
    await sends[0].answer(receipt("queued"));
    expect(sends.map((each) => each.body.text)).toEqual(["one", "two"]);
    await sends[1].answer(receipt("queued"));
    expect(phases(outbox)).toEqual(["queued", "queued"]);
  });

  it("keeps two conversations apart and does not make one wait for the other", () => {
    const { outbox, send, sends } = setup();
    outbox.setDraft("other", "theirs");
    void send("one");
    outbox.connection("j", { conversationKey: "other", events: [] });
    void outbox.send("j", "other", { actionId: "b1", text: "mine", files: [] });
    expect(sends).toHaveLength(2);
    expect(outbox.get("k").draft).toBe("");
  });

  it("uploads the images first and sends their names", async () => {
    const { send, uploads, sends } = setup();
    void send("look", [png("a.png")]);
    expect(sends).toHaveLength(0);
    await uploads[0].answer("name-a.png");
    expect(sends[0].body).toMatchObject({ text: "look", images: ["name-a.png"] });
  });

  it("follows receipts and never goes back, and a queued one updates its reason", async () => {
    const { outbox, send, sends } = setup();
    void send("go");
    await sends[0].answer(receipt("queued", "busy"));
    expect(outbox.get("k").sent[0].detail).toBe("Error busy");
    outbox.receipt(receipt("queued", undefined, { actionId: "a1" }) as never);
    expect(outbox.get("k").sent[0].detail).toBeUndefined();
    outbox.receipt({ actionId: "a1", state: "dispatched" } as never);
    outbox.receipt({ actionId: "a1", state: "queued" } as never);
    expect(phases(outbox)).toEqual(["sent"]);
    outbox.receipt({ actionId: "a1", state: "uncertain" } as never);
    outbox.receipt({ actionId: "a1", state: "dispatched" } as never);
    expect(phases(outbox)).toEqual(["uncertain"]);
    outbox.receipt({ actionId: "a1", state: "confirmed", eventId: "e1" } as never);
    expect(outbox.get("k").sent).toEqual([]);
  });

  it("tells its subscribers, with a new snapshot only on a change", () => {
    const { outbox } = setup();
    let calls = 0;
    outbox.subscribe(() => (calls += 1));
    outbox.setDraft("k", "a");
    const held = outbox.get("k");
    outbox.reconcile("k", []);
    expect(calls).toBe(1);
    expect(outbox.get("k")).toBe(held);
  });
});

describe("outbox recover", () => {
  it("gives the last waiting one back, images first, in front of the draft", async () => {
    const { outbox, send } = setup(false);
    const image = png("a.png");
    void send("one");
    void send("two", [image]);
    outbox.setDraft("k", "typed");
    expect(await outbox.recover("k")).toBeUndefined();
    expect(outbox.get("k")).toMatchObject({ draft: "two\ntyped", files: [image] });
    expect(texts(outbox)).toEqual(["one"]);
  });

  it("withdraws a queued one once, whether the stream or the answer says it first", async () => {
    const { outbox, send, sends, withdraws } = setup();
    void send("one");
    await sends[0].answer(receipt("queued"));
    const recovered = outbox.recover("k");
    void outbox.recover("k");
    expect(withdraws.map((each) => each.body)).toEqual([{ actionId: "a1", conversationKey: "k" }]);
    outbox.receipt({ actionId: "a1", state: "withdrawn" } as never);
    await withdraws[0].answer(receipt("withdrawn"));
    expect(await recovered).toBeUndefined();
    expect(outbox.get("k")).toMatchObject({ draft: "one", sent: [] });
  });

  it.each(["dispatched", "confirmed"])("leaves one that was typed where it was: %s", async (state) => {
    const { outbox, send, sends, withdraws } = setup();
    void send("one");
    await sends[0].answer(receipt("queued"));
    outbox.setDraft("k", "typed");
    const recovered = outbox.recover("k");
    await withdraws[0].answer(receipt(state, undefined, { eventId: "e1" }));
    expect(await recovered).toContain("already typed");
    expect(outbox.get("k").draft).toBe("typed");
    expect(phases(outbox)).toEqual(["sent"]);
  });

  it("shows a failure that won the race on the row, not in the draft", async () => {
    const { outbox, send, sends, withdraws } = setup();
    void send("one");
    await sends[0].answer(receipt("queued"));
    const recovered = outbox.recover("k");
    await withdraws[0].answer(receipt("failed", "turn-stopped"));
    expect(await recovered).toBeUndefined();
    expect(outbox.get("k").draft).toBe("");
    expect(phases(outbox)).toEqual(["failed"]);
  });

  it.each([
    ["withdrawn", "one", []],
    ["queued", "", ["queued"]],
  ])("asks what happened to a withdraw with no answer: %s", async (state, draft, left) => {
    const { outbox, send, sends, withdraws, asks } = setup();
    void send("one");
    await sends[0].answer(receipt("queued"));
    void outbox.recover("k");
    await withdraws[0].reject(new Error("lost"));
    expect(asks[0].body).toEqual({ actionId: "a1" });
    await asks[0].answer(receipt(state));
    expect(outbox.get("k").draft).toBe(draft);
    expect(phases(outbox)).toEqual(left);
  });

  it("changes nothing past five images, and says why", async () => {
    const { outbox, send, withdraws, sends, uploads } = setup();
    void send("one", [png("a.png")]);
    await uploads[0].answer("n");
    await sends[0].answer(receipt("queued"));
    outbox.setFiles("k", Array.from({ length: 5 }, () => png("b.png")));
    const box = outbox.get("k");
    expect(await outbox.recover("k")).toContain("5 images");
    expect(outbox.takeBack("k", "a1", "k")).toContain("5 images");
    expect(withdraws).toHaveLength(0);
    expect(outbox.get("k")).toBe(box);
  });
});

describe("outbox offline", () => {
  it("sends nothing until the same conversation returns, then in order", async () => {
    const { outbox, send, sends, link } = setup(false);
    void send("one");
    void send("two");
    expect(sends).toHaveLength(0);
    expect(outbox.pendingInstances()).toEqual(["i"]);
    link();
    await sends[0].answer(receipt("dispatched"));
    await sends[1].answer(receipt("dispatched"));
    expect(sends.map((each) => each.body.text)).toEqual(["one", "two"]);
    expect(outbox.pendingInstances()).toEqual([]);
  });

  it("goes back to waiting when an upload is cut or a proxy answers, and fails on a refusal", async () => {
    const { outbox, send, uploads, sends, cut, link } = setup();
    void send("one", [png("a.png")]);
    void send("two");
    cut();
    await flush(10_000);
    expect(phases(outbox)).toEqual(["waiting", "waiting"]);
    link();
    await flush(10_000);
    await uploads[1].reject(new ApiError("bad gateway", 502));
    expect(phases(outbox)).toEqual(["waiting", "waiting"]);
    await flush(10_000);
    await uploads[2].reject(new ApiError("not an image", 415));
    expect(phases(outbox)).toEqual(["failed", "failed"]);
    expect(sends).toHaveLength(0);
  });

  it("never posts into another conversation, and offers the message there", async () => {
    const { outbox, send, sends, link } = setup(false);
    void send("one");
    link("new");
    await flush(10_000);
    expect(sends).toHaveLength(0);
    expect(outbox.pendingInstances()).toEqual([]);
    expect(outbox.stranded("i", "new").map((each) => each.message.text)).toEqual(["one"]);
    expect(outbox.takeBack("k", "a1", "new")).toBeUndefined();
    expect(outbox.get("new").draft).toBe("one");
    expect(outbox.stranded("i", "new")).toEqual([]);
  });

  it.each([
    ["failed", "identity-changed", "failed"],
    ["not found", undefined, "uncertain"],
  ])("resolves a queued one of the previous conversation: %s", async (outcome, code, phase) => {
    const { outbox, send, sends, asks, link, cut } = setup();
    void send("one");
    await sends[0].answer(receipt("queued"));
    cut();
    link("new");
    await flush();
    await (outcome === "failed" ? asks[0].answer(receipt("failed", code)) : asks[0].reject(new ApiError("unknown", 404)));
    expect(outbox.stranded("i", "new").map((each) => each.message.phase)).toEqual([phase]);
    expect(sends).toHaveLength(1);
  });

  it("does not put a message withdrawn after the conversation changed in a draft nobody sees", async () => {
    const { outbox, send, sends, withdraws, asks, link, cut } = setup();
    void send("one");
    await sends[0].answer(receipt("queued"));
    void outbox.recover("k");
    cut();
    await flush();
    expect(withdraws[0].signal.aborted).toBe(true);
    link("new");
    await flush();
    await asks[0].answer(receipt("withdrawn"));
    expect(outbox.get("k").draft).toBe("");
    expect(outbox.stranded("i", "new").map((each) => each.message.phase)).toEqual(["failed"]);
  });
});

describe("outbox lost answer", () => {
  it("asks for the receipt before anything else goes out, again after an error", async () => {
    const { outbox, send, sends, asks } = setup();
    void send("one");
    void send("two");
    await sends[0].reject(new Error("lost"));
    expect(phases(outbox)).toEqual(["uncertain", "waiting"]);
    await asks[0].reject(new ApiError("down", 503));
    expect(sends).toHaveLength(1);
    await flush(1000);
    await asks[1].answer(receipt("pending"));
    await flush(1000);
    await asks[2].answer(receipt("dispatched"));
    expect(phases(outbox)).toEqual(["sent", "sending"]);
  });

  it("never posts again what MI does not know, and a late receipt corrects it", async () => {
    const { outbox, send, sends, asks } = setup();
    void send("one");
    await sends[0].reject(new Error("lost"));
    await asks[0].reject(new ApiError("unknown", 404));
    await flush(60_000);
    expect(sends).toHaveLength(1);
    expect(phases(outbox)).toEqual(["uncertain"]);
    outbox.receipt({ actionId: "a1", state: "queued" } as never);
    expect(phases(outbox)).toEqual(["queued"]);
  });

  it("aborts a request in flight when the link drops and asks once it is back", async () => {
    const { outbox, send, sends, asks, cut, link } = setup();
    void send("one");
    cut();
    await flush();
    expect(sends[0].signal.aborted).toBe(true);
    expect(phases(outbox)).toEqual(["uncertain"]);
    link();
    await flush();
    expect(asks.map((each) => each.body)).toEqual([{ actionId: "a1" }]);
  });

  it.each(["terminal-active", "not-ready"])("tries again with the same id after %s", async (code) => {
    const { outbox, send, sends } = setup();
    void send("one");
    await sends[0].answer(receipt("failed", code));
    expect(phases(outbox)).toEqual(["waiting"]);
    await flush(1000);
    expect(sends[1].body.actionId).toBe("a1");
  });
});

describe("outbox failures", () => {
  it("fails those waiting behind, and retries once with a new id", async () => {
    const { outbox, send, sends } = setup();
    void send("one");
    void send("two");
    await sends[0].answer(receipt("failed", "internal"));
    expect(phases(outbox)).toEqual(["failed", "failed"]);
    outbox.retry("k", "a1");
    outbox.retry("k", "a1");
    expect(sends).toHaveLength(2);
    expect(sends[1].body.text).toBe("one");
    expect(sends[1].body.actionId).not.toBe("a1");
  });

  it("edits or deletes one and leaves the others as they were", async () => {
    const { outbox, send, sends } = setup();
    void send("one");
    void send("two");
    void send("three");
    await sends[0].answer(receipt("failed", "internal"));
    const [, second, third] = outbox.get("k").sent;
    outbox.takeBack("k", "a1", "k");
    expect(outbox.get("k")).toMatchObject({ draft: "one", sent: [second, third] });
    outbox.remove("k", "a2");
    expect(outbox.get("k").sent).toEqual([third]);
  });

  it("uploads again on a retry after the server lost the image", async () => {
    const { outbox, send, uploads, sends } = setup();
    void send("one", [png("a.png")]);
    await uploads[0].answer("n");
    await sends[0].answer(receipt("failed", "image-missing"));
    outbox.retry("k", "a1");
    expect(uploads).toHaveLength(2);
  });

  it("gives a message stopped by a Terminal draft back, with the conflict", async () => {
    const { outbox, send, sends } = setup();
    const outcome = send("one");
    await sends[0].answer(receipt("failed", "terminal-draft", { draft: { revision: "r1" } }));
    expect(outbox.get("k")).toMatchObject({ draft: "one", conflict: "r1", sent: [] });
    expect(await outcome).toMatchObject({ phase: "failed" });
  });

  it("never joins it with what was typed since: it stays a failed row of its own", async () => {
    const { outbox, send, sends } = setup();
    void send("one");
    outbox.setDraft("k", "and more");
    await sends[0].answer(receipt("failed", "terminal-draft", { draft: { revision: "r1" } }));
    expect(outbox.get("k")).toMatchObject({ draft: "and more", sent: [{ text: "one", phase: "failed" }] });
    expect(outbox.get("k").conflict).toBeUndefined();
  });
});

describe("outbox stop", () => {
  it("fails what had not reached MI, also an upload that ends after the answer", async () => {
    const { outbox, send, uploads, sends } = setup();
    void send("one", [png("a.png")]);
    const over = outbox.stopping("k");
    void send("two");
    over(false);
    await uploads[0].answer("n");
    expect(phases(outbox)).toEqual(["failed", "sending"]);
    expect(sends.map((each) => each.body.text)).toEqual(["two"]);
  });

  it("waits for the answer and sends all the same when nothing was stopped", async () => {
    const { outbox, send, uploads, sends } = setup();
    void send("one", [png("a.png")]);
    const over = outbox.stopping("k");
    await uploads[0].answer("n");
    expect(sends).toHaveLength(0);
    over(true);
    await flush();
    expect(sends.map((each) => each.body.text)).toEqual(["one"]);
  });

  it("keeps the mark of an earlier stop when a later one is refused", async () => {
    const { outbox, send, uploads, sends } = setup();
    void send("one", [png("a.png")]);
    const first = outbox.stopping("k");
    const second = outbox.stopping("k");
    first(false);
    second(true);
    await uploads[0].answer("n");
    expect(sends).toHaveLength(0);
    expect(phases(outbox)).toEqual(["failed"]);
  });

  it("fails a marked message refused for a moment, and ends its pause with the link", async () => {
    const { outbox, send, sends, cut, link } = setup();
    void send("one");
    outbox.stopping("k")(false);
    await sends[0].answer(receipt("failed", "terminal-active"));
    await flush(10_000);
    expect(phases(outbox)).toEqual(["failed"]);
    outbox.stopping("k");
    cut();
    void send("two");
    link();
    await flush(10_000);
    expect(sends.at(-1)!.body.text).toBe("two");
  });

  it("ends the pause with the link also when nothing was held at the press", async () => {
    const { outbox, send, sends, cut, link } = setup();
    outbox.stopping("k");
    cut();
    void send("one");
    link();
    await flush();
    expect(sends.map((each) => each.body.text)).toEqual(["one"]);
  });

  it("fails those behind also when the stream says the failure before the answer", async () => {
    const { outbox, send, sends } = setup();
    void send("one");
    void send("two");
    outbox.receipt({ actionId: "a1", state: "failed", error: { code: "needs-terminal", message: "no" } } as never);
    await sends[0].answer(receipt("failed", "needs-terminal"));
    await flush();
    expect(phases(outbox)).toEqual(["failed", "failed"]);
    expect(sends).toHaveLength(1);
  });
});

describe("outbox reconcile", () => {
  const sent = async (...words: string[]) => {
    const fake = setup();
    for (const [index, word] of words.entries()) {
      void fake.send(word);
      await fake.sends[index].answer(receipt("dispatched"));
    }
    return fake;
  };

  it("is not absorbed by an older, a subagent's or another message, comparing instants", async () => {
    const { outbox } = await sent("go");
    outbox.reconcile("k", [
      say("e1", "go", SINCE),
      say("e2", "go", LATER, { agentId: "sub" }),
      say("e3", "go", LATER, { role: "assistant" }),
      say("e4", "something else"),
      say("e5", "go", "2026-03-02T13:00:00+02:00"),
    ]);
    expect(texts(outbox)).toEqual(["go"]);
    outbox.reconcile("k", [say("e6", "go\n")]);
    expect(outbox.get("k").sent).toEqual([]);
  });

  it("needs one event for each of two equal ones, the unconfirmed one last", async () => {
    const { outbox } = await sent("go", "go");
    outbox.receipt({ actionId: "a1", state: "uncertain" } as never);
    outbox.reconcile("k", [say("e1", "go")]);
    outbox.reconcile("k", [say("e1", "go")]);
    expect(outbox.get("k").sent.map((each) => each.actionId)).toEqual(["a1"]);
  });

  it("does not give an event a receipt already used to another message", async () => {
    const { outbox } = await sent("go", "go");
    outbox.receipt({ actionId: "a1", state: "confirmed", eventId: "e1" } as never);
    outbox.reconcile("k", [say("e1", "go")]);
    expect(texts(outbox)).toEqual(["go"]);
  });

  it("keeps the row of a confirmed answer until its event is there, matched by id", async () => {
    const { outbox, send, sends } = setup();
    void send("look");
    await sends[0].answer(receipt("confirmed", undefined, { eventId: "e2" }));
    outbox.reconcile("k", [say("e1", "look")]);
    expect(phases(outbox)).toEqual(["sent"]);
    outbox.reconcile("k", [say("e1", "look"), say("e2", "[Image #1] other")]);
    expect(outbox.get("k").sent).toEqual([]);
  });

  it.each([
    ["confirmed", []],
    ["queued", ["queued"]],
  ])("hides a queued one behind an equal event until its receipt says %s", async (state, left) => {
    const { outbox, send, sends, asks } = setup();
    void send("go");
    await sends[0].answer(receipt("queued"));
    outbox.reconcile("k", [say("e1", "go")]);
    await flush();
    expect(outbox.get("k").sent[0].eventId).toBe("e1");
    await asks[0].answer(receipt(state, undefined, { eventId: "e1" }));
    outbox.reconcile("k", [say("e1", "go")]);
    expect(phases(outbox)).toEqual(left);
  });

  it("drops a message with images once the transcript has it, markers and all", async () => {
    const { outbox, send, uploads, sends } = setup();
    void send("look", [png("a.png")]);
    await uploads[0].answer("name-a.png");
    await sends[0].answer(receipt("dispatched"));
    outbox.reconcile("k", [say("e1", "look")]);
    expect(texts(outbox)).toEqual(["look"]);
    outbox.reconcile("k", [say("e2", "[Image #4] look\n[Image]")]);
    expect(outbox.get("k").sent).toEqual([]);
  });

  it.each([
    ["dispatched", []],
    ["queued", ["queued"]],
  ])("keeps one on its way behind an equal event until the answer says %s", async (state, left) => {
    const { outbox, send, sends } = setup();
    void send("go");
    outbox.reconcile("k", [say("e1", "go")]);
    expect(outbox.get("k").sent[0].eventId).toBe("e1");
    await sends[0].answer(receipt(state));
    expect(phases(outbox)).toEqual(left);
  });

  it("never matches a waiting or a failed one, nor an equal message typed while offline", async () => {
    const { outbox, send, sends, link, cut } = setup(false);
    void send("go");
    outbox.reconcile("k", [say("e1", "go")]);
    expect(texts(outbox)).toEqual(["go"]);
    link("k", [say("e1", "go")]);
    await sends[0].answer(receipt("dispatched"));
    outbox.reconcile("k", [say("e1", "go")]);
    expect(texts(outbox)).toEqual(["go"]);
    cut();
  });
});

describe("after /clear", () => {
  const file = new File(["x"], "a.png");
  function cleared(): Outbox {
    const outbox = createOutbox(fakeIo().io);
    outbox.clearing("inst", "k1", "g");
    outbox.setDraft("k1", "typed meanwhile");
    outbox.setFiles("k1", [file]);
    return outbox;
  }

  it("moves the draft and images to the next conversation of the same process, once", () => {
    const outbox = cleared();
    outbox.setDraft("k2", "newer");
    outbox.arrived("inst", "k1", "g");
    outbox.arrived("inst", "k2", "g");
    outbox.arrived("inst", "k3", "g");
    expect(outbox.get("k2")).toMatchObject({ draft: "typed meanwhile\nnewer", files: [file], sent: [] });
    expect(outbox.get("k1")).toMatchObject({ draft: "", files: [] });
    expect(outbox.get("k3").draft).toBe("");
  });

  it("carries nothing to a restarted process, or when nothing was typed by /clear", () => {
    const restarted = cleared();
    restarted.arrived("inst", "k2", "other");
    expect(restarted.get("k2").draft).toBe("");
    const refused = cleared();
    refused.stayed("inst");
    refused.arrived("inst", "k2", "g");
    expect(refused.get("k2").draft).toBe("");
  });

  it("lets the answer arrive after the move, and gives a refused send to the new box without a conflict", async () => {
    const { outbox, send, sends, link } = setup();
    void send("late");
    outbox.clearing("i", "k", "g");
    link("k2");
    outbox.arrived("i", "k2", "g");
    expect(sends[0].signal.aborted).toBe(false);
    await sends[0].answer(receipt("failed", "terminal-draft", { draft: { revision: "r" } }));
    expect(outbox.get("k2")).toMatchObject({ draft: "late", conflict: undefined });
    expect(outbox.get("k").sent).toEqual([]);
  });
});
