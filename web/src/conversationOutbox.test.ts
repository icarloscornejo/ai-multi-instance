import { describe, expect, it } from "vitest";
import { createOutbox, type Outbox } from "./conversationOutbox";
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

function sending(...ids: string[]): Outbox {
  const outbox: Outbox = createOutbox();
  outbox.setDraft("k", "run the tests");
  for (const actionId of ids) outbox.add("k", { actionId, text: "run the tests", since: SINCE });
  return outbox;
}

const phases = (outbox: Outbox): string[] => outbox.get("k").sent.map((each) => each.phase);

describe("outbox", () => {
  it("shows the message at once and empties the draft", () => {
    const outbox = sending("a1");
    expect(outbox.get("k").draft).toBe("");
    expect(phases(outbox)).toEqual(["sending"]);
  });

  it("keeps each conversation's draft apart", () => {
    const outbox = createOutbox();
    outbox.setDraft("k", "mine");
    outbox.setDraft("other", "theirs");
    expect(outbox.get("k").draft).toBe("mine");
    expect(outbox.get("other").draft).toBe("theirs");
  });

  it("drops the message once the transcript has it", () => {
    const outbox = sending("a1");
    outbox.reconcile("k", [say("e1", "run the tests\n")]);
    expect(outbox.get("k").sent).toEqual([]);
  });

  it("is not absorbed by an older, a subagent's or another message", () => {
    const outbox = sending("a1");
    outbox.reconcile("k", [
      say("e1", "run the tests", SINCE),
      say("e2", "run the tests", LATER, { agentId: "sub" }),
      say("e3", "run the tests", LATER, { role: "assistant" }),
      say("e4", "something else"),
    ]);
    expect(outbox.get("k").sent).toHaveLength(1);
  });

  it("compares instants, not strings", () => {
    const outbox = sending("a1");
    // 11:00 UTC written with an offset: before the send, although the string sorts after it.
    outbox.reconcile("k", [say("e1", "run the tests", "2026-03-02T13:00:00+02:00")]);
    expect(outbox.get("k").sent).toHaveLength(1);
  });

  it("matches the first message of a conversation, which has nothing to be newer than", () => {
    const outbox = createOutbox();
    outbox.add("k", { actionId: "a1", text: "run the tests" });
    outbox.reconcile("k", [say("e1", "run the tests")]);
    expect(outbox.get("k").sent).toEqual([]);
  });

  it("needs one event for each of two identical sends", () => {
    const outbox = sending("a1", "a2");
    const first = say("e1", "run the tests");
    outbox.reconcile("k", [first]);
    outbox.reconcile("k", [first]);
    expect(outbox.get("k").sent.map((each) => each.actionId)).toEqual(["a2"]);
    outbox.reconcile("k", [first, say("e2", "run the tests")]);
    expect(outbox.get("k").sent).toEqual([]);
  });

  it("gives an event to the resend before an identical unconfirmed message", () => {
    const outbox = sending("a1");
    outbox.answered("k", "a1", "uncertain");
    outbox.add("k", { actionId: "a2", text: "run the tests", since: SINCE });
    outbox.reconcile("k", [say("e1", "run the tests")]);
    expect(outbox.get("k").sent.map((each) => each.actionId)).toEqual(["a1"]);
  });

  it("returns a refused text to the draft without overwriting what was typed since", () => {
    const empty = sending("a1");
    empty.refused("k", "a1", "run the tests");
    expect(empty.get("k")).toEqual({ draft: "run the tests", files: [], sent: [] });

    const typed = sending("a1");
    typed.setDraft("k", "and lint");
    typed.refused("k", "a1", "run the tests");
    expect(typed.get("k").draft).toBe("run the tests\nand lint");
  });

  it("keeps an uncertain message until the transcript shows it", () => {
    const outbox = sending("a1");
    outbox.answered("k", "a1", "uncertain");
    expect(phases(outbox)).toEqual(["uncertain"]);
    expect(outbox.get("k").draft).toBe("");
    // Also when the match arrives in an older page, put in front of newer events.
    outbox.reconcile("k", [say("e1", "run the tests"), say("e9", "newer", "2026-03-02T13:00:00.000Z")]);
    expect(outbox.get("k").sent).toEqual([]);
  });

  it("follows receipts and never goes back", () => {
    const outbox = sending("a1");
    outbox.receipt({ actionId: "a1", state: "dispatched" });
    expect(phases(outbox)).toEqual(["sent"]);
    outbox.receipt({ actionId: "a1", state: "uncertain" });
    outbox.receipt({ actionId: "a1", state: "dispatched" });
    outbox.answered("k", "a1", "sent");
    expect(phases(outbox)).toEqual(["uncertain"]);
    outbox.receipt({ actionId: "a1", state: "confirmed", eventId: "e1" });
    expect(outbox.get("k").sent).toEqual([]);
  });

  it("does not give an event a receipt already used to another message", () => {
    const outbox = sending("a1", "a2");
    outbox.receipt({ actionId: "a1", state: "confirmed", eventId: "e1" });
    outbox.reconcile("k", [say("e1", "run the tests")]);
    expect(outbox.get("k").sent).toHaveLength(1);
  });

  it("ignores the receipt of a send it does not know", () => {
    const outbox = sending("a1");
    outbox.receipt({ actionId: "elsewhere", state: "confirmed", eventId: "e1" });
    outbox.reconcile("k", [say("e1", "run the tests")]);
    expect(outbox.get("k").sent).toEqual([]);
  });

  it("tells its subscribers, with a new snapshot only on a change", () => {
    const outbox = createOutbox();
    let calls = 0;
    outbox.subscribe(() => (calls += 1));
    outbox.setDraft("k", "a");
    const held = outbox.get("k");
    outbox.reconcile("k", []);
    expect(calls).toBe(1);
    expect(outbox.get("k")).toBe(held);
  });
});

describe("outbox images", () => {
  const png = (name: string): File => new File(["x"], name, { type: "image/png" });

  it("keeps the attached files with the draft, and takes them back when the send is refused", () => {
    const outbox = createOutbox();
    const first = png("a.png");
    outbox.setFiles("k", [first]);
    outbox.setDraft("k", "look");
    outbox.add("k", { actionId: "a1", text: "look", since: SINCE, images: 1 });
    expect(outbox.get("k").files).toEqual([]);
    const later = png("b.png");
    outbox.setFiles("k", [later]);
    outbox.refused("k", "a1", "look", [first]);
    expect(outbox.get("k")).toMatchObject({ draft: "look", files: [first, later], sent: [] });
    // None is dropped, even past the limit of one message.
    outbox.add("k", { actionId: "a2", text: "look", since: SINCE, images: 2 });
    outbox.setFiles("k", Array.from({ length: 5 }, () => later));
    outbox.refused("k", "a2", "look", [first, later]);
    expect(outbox.get("k").files).toHaveLength(7);
  });

  it("keeps the Terminal draft conflict until the next send, and no empty line for an image alone", () => {
    const outbox = createOutbox();
    outbox.add("k", { actionId: "a1", text: "", since: SINCE, images: 1 });
    outbox.setDraft("k", "typed since");
    outbox.refused("k", "a1", "", [png("a.png")], "r1");
    expect(outbox.get("k")).toMatchObject({ draft: "typed since", conflict: "r1" });
    outbox.add("k", { actionId: "a2", text: "typed since", since: SINCE });
    expect(outbox.get("k").conflict).toBeUndefined();
  });

  it("drops a message with images once the transcript has it, markers and all", () => {
    const outbox = createOutbox();
    outbox.add("k", { actionId: "a1", text: "look", since: SINCE, images: 1 });
    outbox.reconcile("k", [say("e1", "look")]);
    expect(outbox.get("k").sent).toHaveLength(1);
    outbox.reconcile("k", [say("e2", "[Image #4] look\n[Image]")]);
    expect(outbox.get("k").sent).toEqual([]);
  });
});

describe("after /clear", () => {
  const file = new File(["x"], "a.png");
  function cleared(): Outbox {
    const outbox = createOutbox();
    outbox.add("k1", { actionId: "c", text: "/clear" });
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

  it("gives a send refused after the move to the new box, without a conflict", () => {
    const outbox = createOutbox();
    outbox.add("k1", { actionId: "a", text: "late" });
    outbox.clearing("inst", "k1", "g");
    outbox.arrived("inst", "k2", "g");
    outbox.refused("k1", "a", "late", [file], "revision");
    expect(outbox.get("k2")).toMatchObject({ draft: "late", files: [file], conflict: undefined });
    expect(outbox.get("k1")).toMatchObject({ draft: "", files: [], sent: [] });
  });
});
