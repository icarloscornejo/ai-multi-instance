import { beforeEach, describe, expect, it } from "vitest";
import type { ConversationEvent } from "./conversationContract";
import { createReceiptStore, receipt, RECEIPT_WINDOW_MS, type ReceiptStore } from "./conversationReceipts";

const START = Date.parse("2026-12-14T10:00:00.000Z");
let clock: number;
let store: ReceiptStore;

beforeEach(() => {
  clock = START;
  store = createReceiptStore(() => clock);
});

const request = (actionId: string, text = "hello", conversationKey = "key-1") => ({ actionId, instanceId: "inst", conversationKey, text });

function dispatched(actionId: string, text = "hello"): void {
  store.start(request(actionId, text));
  store.finish(actionId, "dispatched");
}

const said = (changes: Partial<Record<"eventId" | "text" | "timestamp" | "conversationKey" | "role", string>> = {}): ConversationEvent =>
  ({
    conversationKey: "key-1",
    eventId: "u1:0",
    timestamp: "2026-12-14T10:00:01.000Z",
    source: "transcript",
    kind: "message",
    role: "user",
    phase: "final",
    text: "hello",
    ...changes,
  }) as ConversationEvent;

const states = (): [string, string | undefined, string | undefined][] =>
  store.list("inst").map((receipt) => [receipt.actionId, receipt.state, receipt.error?.code ?? receipt.eventId]);

describe("a held message", () => {
  it("never expires, and its window and transcript match count from the typing", () => {
    store.start(request("action-1"), "queued");
    clock += RECEIPT_WINDOW_MS * 2;
    store.observe([said()]);
    expect(states()).toEqual([["action-1", "queued", undefined]]);
    expect(store.advance("action-1", receipt("action-1", "pending"))).toBe(true);
    store.finish("action-1", "dispatched");
    store.observe([said()]);
    expect(states()).toEqual([["action-1", "dispatched", undefined]]);
    store.observe([said({ eventId: "u2:0", timestamp: new Date(clock + 1000).toISOString() })]);
    expect(states()).toEqual([["action-1", "confirmed", "u2:0"]]);
  });

  it("leaves the queue once only", () => {
    store.start(request("action-1"), "queued");
    expect(store.advance("action-1", receipt("action-1", "withdrawn"))).toBe(true);
    expect(store.advance("action-1", receipt("action-1", "pending"))).toBe(false);
    expect(store.advance("action-9", receipt("action-9", "pending"))).toBe(false);
    expect(states()).toEqual([["action-1", "withdrawn", undefined]]);
  });
});

describe("confirming a dispatched attempt", () => {
  it("confirms it once the conversation records exactly the text, after the attempt", () => {
    dispatched("action-1", "  hello\n");
    store.observe([
      said({ role: "assistant" }),
      said({ text: "hello there" }),
      said({ conversationKey: "key-2" }),
      said({ timestamp: "2026-12-14T09:59:59.000Z" }),
    ]);
    expect(states()).toEqual([["action-1", "dispatched", undefined]]);
    store.observe([said()]);
    expect(states()).toEqual([["action-1", "confirmed", "u1:0"]]);
  });

  it("lets one record confirm one attempt only, even when it is read again", () => {
    dispatched("action-1");
    store.observe([said()]);
    clock += 500;
    dispatched("action-2");
    store.observe([said()]);
    expect(states()).toEqual([["action-1", "confirmed", "u1:0"], ["action-2", "dispatched", undefined]]);
  });

  it("cannot tell two unconfirmed attempts with the same text apart", () => {
    dispatched("action-1");
    dispatched("action-2");
    store.observe([said()]);
    store.observe([said({ eventId: "u2:0" })]);
    expect(states()).toEqual([["action-1", "uncertain", "unconfirmed"], ["action-2", "uncertain", "unconfirmed"]]);
  });

  it("keeps what the transcript said when the paste returns later", () => {
    store.start(request("action-1"));
    store.observe([said()]);
    expect(store.finish("action-1", "dispatched").state).toBe("confirmed");
  });
});

describe("losing the link", () => {
  it("is uncertain for good once the pane runs another conversation", () => {
    dispatched("action-1");
    store.moved("inst", "key-1");
    expect(states()).toEqual([["action-1", "dispatched", undefined]]);
    store.moved("inst", "key-2");
    store.observe([said()]);
    expect(states()).toEqual([["action-1", "uncertain", "unconfirmed"]]);
  });

  it("is uncertain when the window ends, and forgotten a window after that", () => {
    dispatched("action-1");
    clock += RECEIPT_WINDOW_MS;
    expect(states()).toEqual([["action-1", "uncertain", "unconfirmed"]]);
    clock += RECEIPT_WINDOW_MS;
    expect(states()).toEqual([]);
    expect(store.find(request("action-1"))).toBeUndefined();
  });

  it("counts that from the end of the window, however late anyone looks", () => {
    dispatched("action-1");
    clock += 2 * RECEIPT_WINDOW_MS;
    expect(states()).toEqual([]);
  });
});

it("refuses a new attempt when full instead of forgetting an id inside its window", () => {
  for (let index = 0; index < 1000; index += 1) expect(store.start(request(`action-${index}`, `text ${index}`))).toBe(true);
  expect(store.start(request("one-more"))).toBe(false);
  expect(store.find(request("action-0", "text 0"))?.state).toBe("pending");
});

describe("a message with images", () => {
  const withImage = (actionId: string): void => {
    store.start({ ...request(actionId, "look"), images: ["a.png"] });
    store.finish(actionId, "dispatched");
  };

  it("is confirmed by the record that carries that many images", () => {
    withImage("action-1");
    store.observe([said({ text: "look" }), said({ eventId: "u2:0", text: "[Image #1] [Image #2] look\n[Image]\n[Image]" })]);
    expect(states()).toEqual([["action-1", "dispatched", undefined]]);
    store.observe([said({ eventId: "u3:0", text: "[Image #3] look\n[Image]" })]);
    expect(states()).toEqual([["action-1", "confirmed", "u3:0"]]);
  });

  it("is not the same action as one with other images", () => {
    withImage("action-1");
    expect(store.find({ ...request("action-1", "look"), images: ["b.png"] })?.error?.code).toBe("action-conflict");
  });

  const imageOnly = (actionId: string, image: string): void => {
    store.start({ ...request(actionId, ""), images: [image] });
    store.finish(actionId, "dispatched");
  };
  const record = (eventId: string, seconds: number): ConversationEvent =>
    said({ eventId, text: "[Image #1]\n[Image]", timestamp: new Date(START + seconds * 1000).toISOString() });

  it("confirms an image-only message with its own record, not with one that has text", () => {
    imageOnly("action-1", "a.png");
    store.observe([said({ text: "[Image #1] look\n[Image]" })]);
    expect(states()).toEqual([["action-1", "dispatched", undefined]]);
    store.observe([record("u2:0", 1)]);
    expect(states()).toEqual([["action-1", "confirmed", "u2:0"]]);
  });

  it("confirms two image-only messages in a row each with its own record, also read again", () => {
    imageOnly("action-1", "a.png");
    clock = START + 2000;
    imageOnly("action-2", "b.png");
    const records: ConversationEvent[] = [record("u1:0", 1), record("u2:0", 3)];
    const confirmed = [["action-1", "confirmed", "u1:0"], ["action-2", "confirmed", "u2:0"]];
    store.observe(records);
    expect(states()).toEqual(confirmed);
    store.observe(records);
    expect(states()).toEqual(confirmed);
  });

  it("confirms neither of two open image-only messages from one record", () => {
    imageOnly("action-1", "a.png");
    imageOnly("action-2", "b.png");
    store.observe([record("u1:0", 1)]);
    expect(states()).toEqual([["action-1", "uncertain", "unconfirmed"], ["action-2", "uncertain", "unconfirmed"]]);
  });
});

describe("a /clear", () => {
  it.each([
    ["the same process", "g1", "key-2", "confirmed"],
    ["a restarted one", "g2", "key-2", "uncertain"],
    ["a lost agent", null, null, "uncertain"],
  ])("is settled by the move in %s", (_name, generation, key, state) => {
    const store = createReceiptStore(() => 0);
    store.start({ actionId: "action-1", instanceId: "inst", conversationKey: "key-1", text: "/clear" });
    store.clears("action-1", "g1");
    store.finish("action-1", "dispatched");
    store.moved("inst", key, generation ?? undefined);
    expect(store.list("inst")[0].state).toBe(state);
  });
});

describe("a resume", () => {
  it("is settled by its watch only, never by its own line in the transcript", () => {
    store.start(request("action-1"));
    store.watched("action-1");
    store.observe([said()]);
    expect(states()).toEqual([["action-1", "pending", undefined]]);
    expect(store.finish("action-1", "failed", "resume-refused").state).toBe("failed");
  });
});
