import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { parseConversationEvent } from "../../../server/src/conversationContract";
import type { ConversationEvent } from "../types";
import { Thread, toTurns, turnKey } from "./ConversationThread";

let serial = 0;
// Through the contract's validator, as they arrive from the server.
function event(fields: Record<string, unknown>): ConversationEvent {
  serial += 1;
  const parsed = parseConversationEvent({
    conversationKey: "k",
    eventId: `e${serial}`,
    timestamp: "2026-03-02T12:00:00.000Z",
    source: "transcript",
    ...fields,
  });
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.value;
}

const say = (role: "user" | "assistant", text: string, extra: object = {}): ConversationEvent =>
  event({ kind: "message", role, text, phase: "final", ...extra });
const call = (callId: string, name: string, extra: object = {}): ConversationEvent => event({ kind: "tool_call", callId, name, ...extra });
const result = (callId: string, status: string, output?: string): ConversationEvent => event({ kind: "tool_result", callId, status, output });

const render = (events: ConversationEvent[], agent = "Claude"): string => renderToStaticMarkup(<Thread events={events} agent={agent} />);
const count = (html: string, part: string): number => html.split(part).length - 1;
const rows = (html: string): string[] => html.match(/<details.*?<\/details>/gs) ?? [];

// What each provider's transcript looks like once normalized: only the values differ.
const PROVIDERS = [
  {
    agent: "Claude",
    events: [
      say("user", "Add a **health** check.", { turnId: "t1" }),
      say("assistant", "I will add the route.", { itemId: "msg_1", turnId: "t1" }),
      call("toolu_1", "Edit", { summary: "server/src/index.ts" }),
      result("toolu_1", "success", "1 file changed"),
      call("toolu_2", "Bash", { summary: "npm test" }),
      result("toolu_2", "error", "1 test failed"),
      event({ kind: "error", code: "api_error", message: "The request was rejected." }),
    ],
  },
  {
    agent: "Codex",
    events: [
      say("user", "Add a **health** check.", { source: "native" }),
      say("assistant", "I will add the route.", { source: "native" }),
      call("call_1", "apply_patch", { summary: "server/src/index.ts" }),
      result("call_1", "success", "1 file changed"),
      call("call_2", "shell", { summary: "npm test" }),
      result("call_2", "error", "1 test failed"),
      event({ kind: "error", code: "stream_error", message: "The request was rejected." }),
    ],
  },
];

describe("Thread", () => {
  it.each(PROVIDERS)("tells user, agent, tool and error apart for $agent", ({ agent, events }) => {
    const html: string = render(events, agent);
    expect(count(html, '<article aria-label="You"')).toBe(1);
    expect(count(html, `<article aria-label="${agent}"`)).toBe(1);
    expect(count(html, `>${agent}<`)).toBe(1);
    expect(html).toContain("<strong>health</strong>");
    const [done, failed] = rows(html);
    expect(done).toContain("server/src/index.ts");
    expect(done).toContain("Done");
    expect(done).toContain("1 file changed");
    expect(failed).toContain("Failed");
    expect(html).toContain(">Error<");
    expect(html).toContain("The request was rejected.");
  });

  it("shows no status word while a tool runs, and an orphan result as its own row", () => {
    const running: string = render([call("a", "Read")]);
    expect(rows(running)).toHaveLength(1);
    expect(running).not.toMatch(/Done|Failed|Unknown|No result/);
    const orphan: string = render([result("gone", "success", "kept output")]);
    expect(rows(orphan)).toHaveLength(1);
    expect(orphan).toContain("kept output");
  });

  it("draws a result that arrived before its call on the call's row", () => {
    const html: string = render([result("late", "success", "kept output"), call("late", "Read")]);
    expect(rows(html)).toHaveLength(1);
    expect(rows(html)[0]).toContain("Done");
  });

  it("keys a message by its item, and by its turn too once two rows share the item", () => {
    const rowKeys = (events: ConversationEvent[]): string[] => toTurns(events).flatMap((turn) => turn.rows.map((row) => row.key));
    const first: ConversationEvent = say("assistant", "one", { itemId: "x", turnId: "t1" });
    const second: ConversationEvent = say("assistant", "two", { itemId: "x", turnId: "t2" });
    expect(rowKeys([second])).toEqual(["m:x"]);
    expect(rowKeys([first, say("user", "go"), second]).filter((key) => key.startsWith("m:"))).toEqual(["m:t1:x", "m:t2:x"]);
  });

  it("keeps turn keys apart when an older page brings the same item id", () => {
    const known = new Map<string, string>();
    const keys = (events: ConversationEvent[]): string[] =>
      toTurns(events)
        .filter((turn) => !turn.user)
        .map((turn) => turnKey(turn, known));
    const loaded: ConversationEvent[] = [say("user", "new"), say("assistant", "two", { itemId: "x", turnId: "t2" }), call("a", "Read")];
    const [newer] = keys(loaded);
    const paged: string[] = keys([say("user", "old"), say("assistant", "one", { itemId: "x", turnId: "t1" }), ...loaded]);
    expect(new Set(paged).size).toBe(2);
    expect(paged[1]).toBe(newer);
  });

  it("gives a result to the latest call with its id", () => {
    const [first, second] = rows(render([call("same", "Read"), call("same", "Edit"), result("same", "success")]));
    expect(first).not.toContain("Done");
    expect(second).toContain("Done");
  });

  it("cuts a huge tool summary in the open row", () => {
    const summary = `${"x".repeat(65_000)} end of summary`;
    const [row] = rows(render([call("a", "Bash", { summary })]));
    expect(row).toContain("Truncated");
    expect(row).not.toContain("end of summary");
  });

  it("shows unknown events neutrally and keeps going", () => {
    const html: string = render([say("user", "Hi"), event({ kind: "hologram" }), say("assistant", "Still here.")]);
    expect(html).toContain("Unsupported content");
    expect(html).toContain("Still here.");
  });

  it("renders no turn, label or bubble for status and blank messages", () => {
    const html: string = render([event({ kind: "status", value: "running" }), say("assistant", "  \n"), say("user", "")]);
    expect(html).not.toContain("<article");
    expect(html).not.toContain("Claude");
  });

  it("puts no metrics inside messages", () => {
    const events: ConversationEvent[] = PROVIDERS[0].events.map((item) => ({ ...item, model: "claude-opus", tokens: 1234, costUsd: 1.23 }));
    expect(render(events)).not.toMatch(/claude-opus|1234|1\.23|token|\$/i);
  });
});

describe("tool rows", () => {
  const outcome = (fields: object): ConversationEvent => event({ kind: "tool_result", callId: "a", status: "success", ...fields });
  const open = (events: ConversationEvent[]): string => rows(render(events))[0];
  const changed = (change: object, extra: object = {}): string =>
    open([call("a", "apply_patch", { tool: "edit" }), outcome({ changes: [{ path: "src/a.ts", change: "modify", ...change }], ...extra })]);
  const DIFF = "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,3 @@\n keep\n-- old flag\n+new flag\n+more";
  const numbered = (size: number, prefix = "line"): string => Array.from({ length: size }, (_, index) => `${prefix} ${index + 1}.`).join("\n");

  it.each([
    ["read", "Read"],
    ["search", "Search"],
    ["edit", "Edit"],
    ["command", "Command"],
    ["unknown", "mcp_thing"],
  ])("labels a %s call", (tool, label) => {
    expect(open([call("a", "mcp_thing", { tool })])).toContain(`>${label}<`);
  });

  it("shows the exit code only when the source gives one", () => {
    expect(open([call("a", "Bash"), outcome({ status: "error", exitCode: 2 })])).toContain(">exit 2<");
    expect(open([call("a", "Bash"), outcome({ exitCode: 0 })])).toContain(">exit 0<");
    const none: string = open([call("a", "Bash"), outcome({ status: "unknown" })]);
    expect(none).not.toMatch(/exit|Done/);
    expect(none).toContain("Unknown");
  });

  it("cuts long text with a notice, and says when the source cut it", () => {
    const long: string = open([call("a", "Bash"), outcome({ output: numbered(100) })]);
    expect(long).toContain("line 40.");
    expect(long).not.toContain("line 41.");
    expect(long).toContain("Truncated");
    expect(long).not.toContain("Cut by the source");
    expect(open([call("a", "Bash"), outcome({ output: "short", truncated: true })])).toContain("Cut by the source");
  });

  it("does not call a text cut for the newline that ends it", () => {
    expect(open([call("a", "Bash"), outcome({ output: "a\n".repeat(40) })])).not.toContain("Truncated");
    expect(changed({ diff: "+a\n".repeat(400) })).not.toContain("Truncated");
  });

  it("keeps the changed path as the target of an empty summary", () => {
    expect(open([call("a", "Edit", { summary: "" }), outcome({ changes: [{ path: "src/a.ts", change: "modify" }] })])).toMatch(
      /<summary.*src\/a\.ts.*<\/summary>/,
    );
  });

  it("counts a removed line that looks like a header, and no lines of an empty diff", () => {
    expect(changed({ diff: "--- drop table comment\n+select 1;" })).toContain("−1");
    expect(changed({ diff: "" })).toContain("No diff available");
  });

  it("shows each changed file with the lines of its diff and counts them", () => {
    const row: string = changed({ diff: DIFF });
    expect(row).toContain("src/a.ts");
    expect(row).toContain("+new flag");
    expect(row).toContain("-- old flag");
    expect(row).toContain("+2");
    expect(row).toContain("−1");
  });

  it("does not colour the file header as a change, and draws no line after the last one", () => {
    const row: string = changed({ diff: `${DIFF}\n` });
    expect(row).toMatch(/class="block px-\[12px\] ">--- a\/src\/a\.ts</);
    expect(row).toMatch(/class="block px-\[12px\] bg-diff-removed-dim">-- old flag</);
    expect(count(row, 'class="block px-')).toBe(DIFF.split("\n").length);
  });

  it("gives no counts when the source cut the event", () => {
    const row: string = changed({ diff: DIFF }, { truncated: true });
    expect(row).not.toContain("+2");
    expect(row).toContain("Cut by the source");
  });

  it("summarizes a change that has no diff without inventing lines", () => {
    const row: string = changed({ change: "delete" });
    expect(row).toContain("src/a.ts");
    expect(row).toContain("Deleted");
    expect(row).toContain("No diff available");
    expect(row).not.toMatch(/\+\d|−\d|Copy diff/);
  });

  it.each([{ binary: true, diff: "raw bytes here" }, { diff: "Binary files a/x.png and b/x.png differ" }, { diff: "raw\u0000bytes here" }])(
    "shows a notice instead of binary content",
    (change) => {
      const row: string = changed(change);
      expect(row).toContain("Binary file, not shown");
      expect(row).not.toMatch(/bytes here|differ|Copy diff/);
    },
  );

  it("shares one diff budget between the files of a row", () => {
    const changes = ["a", "b"].map((name) => ({ path: `${name}.ts`, change: "add", diff: numbered(300, `+${name}`) }));
    const row: string = open([call("a", "Edit"), outcome({ changes })]);
    expect(row).toContain("+a 300.");
    expect(row).toContain("+b 100.");
    expect(row).not.toContain("+b 101.");
    expect(count(row, "+300")).toBe(2);
  });
});
