import { describe, expect, it } from "vitest";
import { parseConversationEvent } from "../../server/src/conversationContract";
import { eachRow } from "../../test-support/eachRow";
import { keepKeys, toTurns, type KnownKeys } from "./components/ConversationThread";
import { currentKeys, groupTitle, isGroup, outcomeOf, turnState, type ActionGroup, type TurnState } from "./conversationGroups";
import type { ConversationEvent } from "./types";

let serial = 0;
function event(fields: Record<string, unknown>): ConversationEvent {
  serial += 1;
  const parsed = parseConversationEvent({ conversationKey: "k", eventId: `g${serial}`, timestamp: "2026-03-02T12:00:00.000Z", source: "transcript", ...fields });
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.value;
}
const say = (role: "user" | "assistant", text: string, extra: object = {}): ConversationEvent => event({ kind: "message", role, text, phase: "final", ...extra });
const call = (callId: string, tool: string, summary?: string, extra: object = {}): ConversationEvent =>
  event({ kind: "tool_call", callId, name: tool, tool, summary, ...extra });
const result = (callId: string, status = "success", extra: object = {}): ConversationEvent => event({ kind: "tool_result", callId, status, ...extra });
const done = (callId: string, tool: string, summary?: string, extra: object = {}): ConversationEvent[] => [call(callId, tool, summary, extra), result(callId)];
const plan = (states: string[]): ConversationEvent =>
  event({ kind: "plan", itemId: "p", items: states.map((state, index) => ({ id: `s${index}`, text: `step ${index}`, state })) });

const fresh = (): KnownKeys => ({ actions: new Map(), groups: new Map(), turns: new Map() });

// The main thread's groups, keyed, of every turn.
function groups(events: ConversationEvent[], known: KnownKeys = fresh()): ActionGroup[] {
  const turns = toTurns(events);
  keepKeys(turns, known);
  return turns.flatMap((turn) => turn.rows.filter(isGroup));
}
const sizes = (found: ActionGroup[]): string[] => found.map(({ actions }) => `${actions[0].call?.tool} ${actions.length}`);
const keys = (group: ActionGroup): string[] => group.actions.map((action) => action.key);

describe("grouping", () => {
  it("groups the control example", () => {
    const found = groups([
      ...done("a", "read", "a.ts"),
      ...done("b", "read", "b.ts"),
      ...done("c", "search", "health"),
      say("assistant", "Now the other one."),
      ...done("d", "search", "route"),
      ...done("e", "edit", "a.ts"),
      ...done("f", "edit", "b.ts"),
      call("g", "command", "npm test"),
      result("g", "error"),
      ...done("h", "command", "npm test"),
    ]);
    expect(sizes(found)).toEqual(["read 2", "search 1", "search 1", "edit 2", "command 2"]);
    expect(found[4].actions.filter((action) => outcomeOf(action, "ended") === "error")).toHaveLength(1);
  });

  it("is ended by <row> (every row)", () =>
    eachRow(
      [
        ["narration", say("assistant", "Looking."), 2],
        ["a plan", plan(["pending"]), 2],
        ["a question", event({ kind: "question", requestId: "q", prompt: "Which?", options: [] }), 2],
        ["a permission", event({ kind: "approval", requestId: "r", summary: "Allow?", options: [] }), 2],
        ["another type", call("x", "search", "s"), 3],
        ["an unknown tool", call("y", "unknown", "s"), 3],
        ["another turn", call("z", "read", "c.ts", { turnId: "t2" }), 3],
      ] as const,
      (_name, between, expected) => {
        const turn = { turnId: "t1" };
        expect(groups([...done("a", "read", "a.ts", turn), between, ...done("b", "read", "b.ts", turn)])).toHaveLength(expected);
      },
    ));

  it("is ended by an answered permission, which stays with its own action", () => {
    const allowed = event({ kind: "approval", requestId: "b", summary: "Allowed", options: [] });
    const found = groups([...done("a", "command", "ls"), ...done("b", "command", "pwd"), allowed, ...done("c", "command", "env")]);
    expect(found.map(({ actions }) => actions[0].decision)).toEqual([undefined, "Allowed", undefined]);
  });

  it("joins an action that names no turn", () => {
    expect(sizes(groups([...done("a", "read", "a.ts", { turnId: "t1" }), ...done("b", "read", "b.ts")]))).toEqual(["read 2"]);
  });

  it("titles <row> (every row)", () => {
    const edit = (callId: string, path: string): ConversationEvent[] => [
      call(callId, "edit", "*** Begin Patch\n*** Update"),
      result(callId, "success", { changes: [{ path, change: "modify" }] }),
    ];
    const reads = (...summaries: (string | undefined)[]): ConversationEvent[] => summaries.flatMap((summary, index) => done(`r${index}`, "read", summary));
    return eachRow(
      [
        ["five files", reads("1", "2", "3", "4", "5"), "Read 5 files"],
        ["a repeated file", reads("1", "2", "3", "4", "1"), "5 reads"],
        ["a missing summary", reads("1", undefined), "2 reads"],
        ["a cut summary", [...reads("1"), ...done("cut", "read", "2", { truncated: true })], "2 reads"],
        ["edits by changed path", [...edit("a", "a.ts"), ...edit("b", "b.ts")], "Edited 2 files"],
        ["patches with no path", [...done("a", "edit", "one\ntwo"), ...done("b", "edit", "one\ntwo")], "2 edits"],
        ["searches", [...done("a", "search", "x"), ...done("b", "search", "y")], "2 searches"],
        ["commands", [...done("a", "command", "ls"), ...done("b", "command", "pwd")], "Ran 2 commands"],
      ],
      (_name, events, title) => expect(groupTitle(groups(events)[0].actions)).toBe(title),
    );
  });

  it("keeps simultaneous agents apart from each other and from the main thread", () => {
    const turns = toTurns([
      ...done("a", "read", "a.ts"),
      call("x", "read", "x.ts", { agentId: "one" }),
      call("y", "read", "y.ts", { agentId: "two" }),
      ...done("b", "read", "b.ts"),
      call("z", "read", "z.ts", { agentId: "one" }),
      call("w", "read", "w.ts", { agentId: "two" }),
    ]);
    const lists = [turns[0].rows.filter(isGroup), ...turns[0].rows.flatMap((row) => ("rows" in row ? [row.rows.filter(isGroup)] : []))];
    // The agents' blocks are rows of their own between the two main reads.
    expect(lists.map(sizes)).toEqual([["read 1", "read 1"], ["read 2"], ["read 2"]]);
  });

  it("holds as current what has no result and the last action, until the turn ends", () => {
    const events = [...done("a", "read", "a.ts"), call("b", "read", "b.ts"), call("c", "read", "c.ts")];
    const current = (list: ConversationEvent[], state: TurnState): string[] => {
      const rows = toTurns(list)[0].rows;
      const held = currentKeys(rows, state);
      return rows.filter(isGroup).flatMap(({ actions }) => actions.filter(({ key }) => held.has(key)).map(({ call: made }) => made!.callId));
    };
    expect(current(events, "running")).toEqual(["b", "c"]);
    expect(current([...events, result("b"), result("c")], "running")).toEqual(["c"]);
    expect(current([...events, result("b"), result("c"), call("d", "read", "d.ts")], "unknown")).toEqual(["d"]);
    expect(current(events, "ended")).toEqual([]);
  });

  it("does not read a missing result as success", () => {
    const [{ actions }] = groups([call("a", "command", "ls")]);
    expect((["running", "unknown", "ended"] as const).map((state) => outcomeOf(actions[0], state))).toEqual(["running", "open", "unknown"]);
    expect(["running", "waiting", "unknown", "idle", "interrupted"].map((status) => turnState(status as never))).toEqual([
      "running",
      "running",
      "unknown",
      "ended",
      "ended",
    ]);
  });
});

describe("stable keys", () => {
  it("keep an action and its group when its result arrives late", () => {
    const known = fresh();
    const events = [call("a", "read", "a.ts"), call("b", "read", "b.ts")];
    const [before] = groups(events, known);
    const [after, ...rest] = groups([...events, result("a")], known);
    expect(rest).toHaveLength(0);
    expect([after.key, keys(after)]).toEqual([before.key, keys(before)]);
  });

  it("keep them when an older page adds members in front or brings a result's call", () => {
    const known = fresh();
    const loaded = [result("a"), ...done("c", "read", "c.ts")];
    const [orphan, group] = groups(loaded, known);
    const older = [...done("b", "search", "x"), call("a", "read", "a.ts")];
    const paged = groups([...older, ...loaded], known);
    expect(keys(paged[1])).toEqual([...keys(orphan), ...keys(group)]);
    expect(paged[1].key).toBe(group.key);
  });

  it("keep the loaded group's key when a parallel batch was cut by the page", () => {
    const known = fresh();
    const a = call("a", "read", "a.ts");
    const loaded = [call("b", "read", "b.ts"), call("c", "read", "c.ts"), result("a"), result("b"), result("c")];
    const [group] = groups(loaded, known);
    const [joined, ...rest] = groups([a, ...loaded], known);
    expect(rest).toHaveLength(0);
    expect(joined.actions).toHaveLength(3);
    expect(joined.key).toBe(group.key);
  });
});

describe("plan and interruption", () => {
  it("draws no empty plan, and it splits nothing", () => {
    expect(toTurns([plan([])])).toEqual([]);
    expect(sizes(groups([...done("a", "read", "a.ts"), plan([]), ...done("b", "read", "b.ts")]))).toEqual(["read 2"]);
    expect(toTurns([plan(["pending"]), plan([])])).toEqual([]);
  });

  it("marks the turn a transcript says was interrupted, until it goes on", () => {
    const stop = (extra: object = {}): ConversationEvent => event({ kind: "status", value: "interrupted", ...extra });
    const last = (events: ConversationEvent[]): boolean | undefined => toTurns(events).at(-1)?.interrupted;
    expect(last([call("a", "read"), stop()])).toBe(true);
    expect(last([call("a", "read"), stop(), say("assistant", "Again.")])).toBe(false);
    expect(last([call("a", "read"), stop({ agentId: "one" })])).toBeFalsy();
  });
});
