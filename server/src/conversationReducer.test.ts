import { describe, expect, it } from "vitest";
import { parseConversationEvent, type ConversationEvent } from "./conversationContract";
import { addEvent, toItems, type ConversationItem } from "./conversationReducer";
import { eachRow } from "../../test-support/eachRow";

// Through the contract's validator, as a provider's parser would hand them over.
function event(eventId: string, fields: Record<string, unknown>): ConversationEvent {
  const parsed = parseConversationEvent({
    conversationKey: "k",
    eventId,
    timestamp: "2026-03-02T12:00:00.000Z",
    source: "transcript",
    ...fields,
  });
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.value;
}

const say = (eventId: string, text: string, phase: "partial" | "final", extra: object = {}): ConversationEvent =>
  event(eventId, { kind: "message", role: "assistant", text, phase, itemId: "i", ...extra });
const call = (eventId: string, callId: string, extra: object = {}): ConversationEvent =>
  event(eventId, { kind: "tool_call", callId, name: "Bash", ...extra });
const result = (eventId: string, callId: string, extra: object = {}): ConversationEvent =>
  event(eventId, { kind: "tool_result", callId, status: "success", ...extra });

const view = (events: ConversationEvent[], into: ConversationEvent[] = []): ConversationEvent[] => events.reduce(addEvent, into);
const ids = (events: ConversationEvent[]): string[] => events.map((held) => held.eventId);
// "c1+r1" for a pair, the event id otherwise.
const paired = (events: ConversationEvent[]): string[] =>
  toItems(events).map((item: ConversationItem) =>
    "event" in item ? item.event.eventId : [item.call?.eventId, item.result?.eventId].filter(Boolean).join("+")
  );

describe("messages", () => {
  it("gives the same view when the same events are applied again", () => {
    const events: ConversationEvent[] = [say("p1", "a", "partial"), say("f1", "ab", "final"), call("c1", "x"), result("r1", "x")];
    const once: ConversationEvent[] = view(events);
    expect(ids(once)).toEqual(["f1", "c1", "r1"]);
    expect(view(events, once)).toEqual(once);
    expect(view(events)).toEqual(once);
  });

  it("keeps the final when it arrives before its partial", () => {
    expect(ids(view([say("f1", "ab", "final"), say("p1", "a", "partial")]))).toEqual(["f1"]);
  });

  it("never goes back to a superseded <row> (every row)", () => eachRow(["partial", "final"] as const, (phase) => {
    const versions: ConversationEvent[] = [say("e1", "a", phase), say("e2", "ab", phase), say("e3", "abc", phase)];
    const latest: ConversationEvent[] = view(versions);
    expect(ids(latest)).toEqual(["e3"]);
    expect(view([versions[0]], latest)).toEqual(latest);
    expect(view([versions[1]], latest)).toEqual(latest);
  }));

  it("keeps the same item of two turns apart", () => {
    expect(ids(view([say("a", "one", "final", { turnId: "t1" }), say("b", "two", "final", { turnId: "t2" })]))).toEqual(["a", "b"]);
  });

  it("gives a turnless message to the latest turn that has the item", () => {
    const events: ConversationEvent[] = [say("a", "one", "final", { turnId: "t1" }), say("b", "tw", "partial", { turnId: "t2" })];
    expect(ids(view([...events, say("c", "two", "final")]))).toEqual(["a", "c"]);
  });

  it("keeps the turn of a message replaced by a turnless one", () => {
    const events: ConversationEvent[] = [say("a", "one", "final", { turnId: "t1" }), say("b", "one!", "final")];
    const held: ConversationEvent[] = view([...events, say("c", "two", "final", { turnId: "t2" })]);
    expect(held.map((message) => [message.eventId, message.turnId])).toEqual([["b", "t1"], ["c", "t2"]]);
  });

  it("does not bring in a turned away partial when it is applied again", () => {
    const late: ConversationEvent = say("p", "o", "partial");
    const held: ConversationEvent[] = view([say("f", "one", "final", { turnId: "t1" }), late, say("q", "tw", "partial", { turnId: "t2" })]);
    expect(ids(view([late], held))).toEqual(["f", "q"]);
  });

  it("remembers what both sides replaced when an older page is put in front", () => {
    const [first, second, third] = [say("e0", "a", "partial"), say("e1", "ab", "partial"), say("e2", "abc", "partial")];
    const merged: ConversationEvent[] = view(view([second, third]), view([first]));
    expect(ids(merged)).toEqual(["e2"]);
    expect(view([second], merged)).toEqual(merged);
  });

  it("keeps two conversations apart", () => {
    const other: ConversationEvent = say("p1", "other", "final", { conversationKey: "z" });
    expect(view([say("p1", "a", "partial"), other])).toHaveLength(2);
  });
});

describe("tool pairing", () => {
  it("pairs by call id, not by position", () => {
    expect(paired([call("c1", "a"), call("c2", "b"), result("r2", "b"), result("r1", "a")])).toEqual(["c1+r1", "c2+r2"]);
  });

  it("moves a result that came first onto its call", () => {
    expect(paired([result("r1", "a"), say("m", "hi", "final"), call("c1", "a")])).toEqual(["m", "c1+r1"]);
  });

  it("leaves a result of an unknown call, or of another conversation, unpaired", () => {
    expect(paired([call("c1", "a"), result("r1", "b"), result("r2", "a", { conversationKey: "z" })])).toEqual(["c1", "r1", "r2"]);
  });

  it("gives a repeated call id to the latest call before the result", () => {
    expect(paired([call("c1", "a"), result("r1", "a"), call("c2", "a")])).toEqual(["c1+r1", "c2"]);
    expect(paired([call("c1", "a"), call("c2", "a"), result("r1", "a")])).toEqual(["c1", "c2+r1"]);
  });

  it("hides no second result of one call", () => {
    expect(paired([call("c1", "a"), result("r1", "a"), result("r2", "a")])).toEqual(["c1+r1", "r2"]);
    expect(paired([result("r1", "a"), result("r2", "a"), call("c1", "a")])).toEqual(["r2", "c1+r1"]);
    expect(paired([result("r1", "a"), result("r2", "a"), call("c1", "a"), call("c2", "a")])).toEqual(["r2", "c1+r1", "c2"]);
  });
});

describe("unknown and out of order", () => {
  it("keeps every event and states nothing a record did not", () => {
    const events: ConversationEvent[] = view([
      result("r1", "a", { status: "whatever" }),
      event("u1", { kind: "permission_granted", value: "running" }),
      event("u2", { kind: "approval_v2", requestId: "q", summary: "run it?" }),
      call("c1", "a"),
      say("f1", "done", "final"),
    ]);
    expect(events.map((held) => held.kind)).toEqual(["tool_result", "unsupported", "unsupported", "tool_call", "message"]);
    expect(paired(events)).toEqual(["u1", "u2", "c1+r1", "f1"]);
  });
});
