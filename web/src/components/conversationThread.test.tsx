import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MAX_TEXT, parseConversationEvent } from "../../../server/src/conversationContract";
import type { ConversationEvent, ConversationStatus } from "../types";
import { Thread, keyTurns, toTurns } from "./ConversationThread";
import { Detail } from "./ConversationTool";
import { eachRow } from "../../../test-support/eachRow";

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

const render = (events: ConversationEvent[], agent = "Claude", status: ConversationStatus = "idle"): string =>
  renderToStaticMarkup(<Thread events={events} agent={agent} status={status} />);
const count = (html: string, part: string): number => html.split(part).length - 1;
const rows = (html: string): string[] => html.match(/<details.*?<\/details>/gs) ?? [];

// What a tool row mounts once opened, in its full view. A closed row draws none of it.
function detail(events: ConversationEvent[]): string {
  type Rows = ReturnType<typeof toTurns>[number]["rows"];
  const tools = (all: Rows): ReactElement[] =>
    all.flatMap((row) =>
      "rows" in row ? tools(row.rows) : "actions" in row ? row.actions.map(({ key, call, result }) => <Detail call={call} result={result} full key={key} />) : [],
    );
  return renderToStaticMarkup(<>{tools(toTurns(events).flatMap((turn) => turn.rows))}</>);
}
// The text of the <pre> blocks, as the browser shows it.
const blocksOf = (html: string): string[] =>
  [...html.matchAll(/<pre[^>]*>(.*?)<\/pre>/gs)].map(([, body]) =>
    body.replace(/<[^>]+>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&#x27;", "'").replaceAll("&amp;", "&"),
  );

describe("a question in the history", () => {
  it("is read-only: <row> (every row)", () => eachRow(["question", "approval"], (kind) => {
    const html = render([event({ kind, requestId: "r1", prompt: "Which one?", summary: "Which one?", options: [{ id: "1", label: "Red" }] })]);
    expect(html).toContain("Which one?");
    expect(html).not.toMatch(/<(button|input|select|textarea)/);
  }));
});

describe("what was answered, in the history", () => {
  const asked = call("q1", "AskUserQuestion", { summary: "Which color?" });
  const answer = (extra: object = {}): ConversationEvent =>
    event({ kind: "tool_result", callId: "q1", status: "success", output: "User has answered", ...extra });
  const hook = (requestId: string): ConversationEvent => event({ kind: "approval", requestId, summary: "Allowed" });
  const answers = [{ question: "Which color?", answer: "<b>Red</b>" }];

  it("shows the question and its answer once, as text with nothing to press", () => {
    const html = render([asked, hook("q1"), answer({ answers })]);
    expect(count(html, "Which color?")).toBe(1);
    expect(count(html, "&lt;b&gt;Red&lt;/b&gt;")).toBe(1);
    expect(rows(html)).toEqual([]);
    expect(html).not.toContain("Allowed");
    expect(html).not.toMatch(/<(button|input|select|textarea)/);
  });

  it("never reads a permission label as the answer", () => {
    for (const events of [[asked, hook("q1")], [asked, hook("q1"), answer()]]) {
      expect(render(events)).not.toContain("Allowed");
    }
  });

  it("says a cut answer is cut", () => {
    expect(render([asked, answer({ answers, truncated: true })])).toContain("Cut by the source.");
  });

  it("shows a permission's answer once, with its command", () => {
    const html = render([call("t1", "Bash", { summary: "npm test" }), hook("t1"), result("t1", "success", "ok")]);
    expect(count(html, "Allowed")).toBe(1);
    expect(rows(html)).toHaveLength(1);
    expect(rows(html)[0]).toContain("npm test");
    expect(count(html, "<article")).toBe(1);
  });

  it("shows an answer whose call is not loaded on its own", () => {
    expect(render([hook("gone")])).toContain("Allowed");
  });
});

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
  it("puts the person's message in a bubble at every width, named for screen readers only", () => {
    const html: string = render([say("user", "hello"), say("assistant", "hi")]);
    const [own, agent] = html.match(/<article[^>]*>/g)!;
    expect(own).toContain("ml-auto");
    expect(own).toContain("max-w-[84%]");
    expect(own).not.toMatch(/max-md:|border-l/);
    expect(agent).not.toContain("max-w");
    expect(html).toContain('<p class="sr-only">You</p>');
  });

  it("tells user, agent, tool and error apart for $agent (every row)", () => eachRow(PROVIDERS, ({ agent, events }) => {
    const html: string = render(events, agent);
    expect(count(html, '<article aria-label="You"')).toBe(1);
    expect(count(html, `<article aria-label="${agent}"`)).toBe(1);
    expect(count(html, `>${agent}<`)).toBe(1);
    expect(html).toContain("<strong>health</strong>");
    const [done, failed] = rows(html);
    expect(done).toContain("server/src/index.ts");
    expect(done).toContain("Done");
    expect(detail(events)).toContain("1 file changed");
    expect(failed).toContain("Failed");
    expect(html).toContain(">Error<");
    expect(html).toContain("The request was rejected.");
  }));

  it("says a tool without a result is running, and draws an orphan result as its own row", () => {
    const running: string = render([call("a", "Read")], "Claude", "running");
    expect(rows(running)).toHaveLength(1);
    expect(running).toContain("Running");
    expect(running).not.toMatch(/Done|Failed|Unknown|No result/);
    const orphan: string = render([result("gone", "success", "kept output")]);
    expect(rows(orphan)).toHaveLength(1);
    expect(detail([result("gone", "success", "kept output")])).toContain("kept output");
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
      keyTurns(
        toTurns(events).filter((turn) => !turn.user),
        known,
      );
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

  it("says once, above the turns, that the CLI version is not verified", () => {
    const marker = event({ kind: "unsupported", category: "unverified-version" });
    const html: string = render([say("user", "Hi"), marker, say("assistant", "Hello")]);
    expect(count(html, "This CLI version is not verified")).toBe(1);
    expect(html.indexOf("This CLI version is not verified")).toBeLessThan(html.indexOf("<article"));
    expect(html).not.toContain("Unsupported content");
    expect(count(html, '<article aria-label="Claude"')).toBe(1);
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
  // The closed summary line and then the opened detail.
  const open = (events: ConversationEvent[]): string => rows(render(events))[0] + detail(events);
  const changed = (change: object, extra: object = {}): string =>
    open([call("a", "apply_patch", { tool: "edit" }), outcome({ changes: [{ path: "src/a.ts", change: "modify", ...change }], ...extra })]);
  const DIFF = "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,3 @@\n keep\n-- old flag\n+new flag\n+more";
  const numbered = (size: number, prefix = "line"): string => Array.from({ length: size }, (_, index) => `${prefix} ${index + 1}.`).join("\n");

  it("labels a <row> call (every row)", () => eachRow([
    ["read", "Read"],
    ["search", "Search"],
    ["edit", "Edit"],
    ["command", "Command"],
    ["unknown", "mcp_thing"],
  ], (tool, label) => {
    expect(open([call("a", "mcp_thing", { tool })])).toContain(`>${label}<`);
  }));

  it("shows the exit code only when the source gives one", () => {
    expect(open([call("a", "Bash"), outcome({ status: "error", exitCode: 2 })])).toContain(">exit 2<");
    expect(open([call("a", "Bash"), outcome({ exitCode: 0 })])).toContain(">exit 0<");
    const none: string = open([call("a", "Bash"), outcome({ status: "unknown" })]);
    expect(none).not.toMatch(/exit|Done/);
    expect(none).toContain("Unknown");
  });

  const UNKNOWN_LIMIT = "The source was cut. Its limit is not recorded.";
  const SERVER_CUT = "cut this text at 65,536 characters";
  const ran = (fields: object): ConversationEvent[] => [call("a", "Bash", { tool: "command", summary: "npm test" }), outcome(fields)];

  it("mounts nothing of the detail in a closed row", () => {
    const html: string = render(ran({ output: "kept output" }));
    expect(html).toContain("npm test");
    expect(html).not.toMatch(/<pre|<button|kept output/);
  });

  it("holds the whole output with its line breaks, with no cut and no notice", () => {
    const output: string = numbered(500);
    const html: string = detail(ran({ output }));
    expect(blocksOf(html)).toEqual(["npm test", output]);
    expect(html).not.toMatch(/Truncated|was cut|cut this/);
    expect(html).toContain('aria-label="Copy output"');
  });

  it("names the server's limit only for the field that reached it", () => {
    expect(detail(ran({ output: "x".repeat(MAX_TEXT), truncated: true }))).toContain(SERVER_CUT);
    const exact: string = detail(ran({ output: "x".repeat(MAX_TEXT) }));
    expect(exact).not.toContain(SERVER_CUT);
    const short: string = detail(ran({ output: "short", truncated: true }));
    expect(short).toContain(UNKNOWN_LIMIT);
    expect(short).not.toContain(SERVER_CUT);
  });

  it("states the diff limit on a modified file left without a diff, not on a created one", () => {
    const cut = { truncated: true };
    const modified: string = changed({}, cut);
    expect(modified).toContain("No diff available.");
    expect(modified).toContain("over 512 KiB");
    expect(changed({ change: "add" }, cut)).not.toContain("512 KiB");
    expect(changed({})).not.toContain("512 KiB");
  });

  it("repeats what the agent wrote about its own cut", () => {
    const claude = "<persisted-output>\nOutput too large (31.6KB). Full output saved to: /tmp/x\n\nPreview (first 2KB):\nrow\n</persisted-output>";
    expect(detail(ran({ output: claude }))).toContain("The agent kept only the first 2KB of 31.6KB.");
    const codex = "start …120 tokens truncated… middle …45 chars truncated… end";
    expect(detail(ran({ output: codex }))).toContain("This output has a truncation marker: 120 tokens and 45 chars.");
  });

  it("shows a failed command's error first, then the command, the code and the whole record", () => {
    const output = "running\nTypeError: nope\n    at run (a.js:1)";
    const html: string = detail(ran({ status: "error", exitCode: 1, output }));
    const at = (part: string): number => html.indexOf(part);
    expect(html).toContain("Failed: TypeError: nope");
    expect(at("Failed: ")).toBeLessThan(at(">Command<"));
    expect(at(">Command<")).toBeLessThan(at("Exit code 1"));
    expect(at("Exit code 1")).toBeLessThan(at(">Output<"));
    expect(blocksOf(html)).toEqual(["npm test", output]);
  });

  it("picks the line that says what failed: <name> (every row)", () => eachRow([
    { name: "Node", output: 'file:1\n  throw new TypeError("connection failed");\n  ^\n\nTypeError: connection failed\n\nNode.js v22', line: "TypeError: connection failed" },
    { name: "Codex script", output: "Script failed\nWall time 0.1 seconds\nOutput:\nTypeError: x", line: "TypeError: x" },
    { name: "header alone", output: "Script failed\nWall time 0.1 seconds\nOutput:\n", line: "Script failed" },
    { name: "silent Codex command", output: "Chunk ID: a1\nWall time: 0.1 seconds\nProcess exited with code 1\nOriginal token count: 0\nOutput:\n", line: "Chunk ID: a1" },
    { name: "no keyword",output: "Exit code 2\nstep one\nstep two\n", line: "step two" },
  ], ({ output, line }) => {
    expect(detail(ran({ status: "error", output }))).toContain(`Failed: ${line.replaceAll('"', "&quot;")}<`);
  }));

  it("invents no exit code and no error line", () => {
    const html: string = detail(ran({ status: "error" }));
    expect(html).toContain(">Failed<");
    expect(html).not.toMatch(/Exit code|Failed:/);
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

  it("colours runs of changed lines, not the file header, and keeps the diff exact", () => {
    const diff = `${DIFF}\n\n+after a blank line`;
    const row: string = changed({ diff });
    expect(blocksOf(row)).toEqual([diff]);
    expect(row).toMatch(/">--- a\/src\/a\.ts\n\+\+\+ b\/src\/a\.ts\n@@/);
    expect(row).toMatch(/bg-diff-removed-dim">-- old flag\n</);
    expect(row).toMatch(/bg-diff-added-dim">\+new flag\n\+more\n</);
    expect(count(row, "bg-diff-added-dim")).toBe(2);
  });

  it("gives each file one header with its kind and counts", () => {
    const changes = [
      { path: "a.ts", change: "add", diff: "+one\n+two" },
      { path: "b.ts", change: "delete", diff: "-gone" },
    ];
    const html: string = detail([call("a", "apply_patch", { tool: "edit" }), outcome({ changes })]);
    for (const [path, word, added, removed] of [["a.ts", "Added", 2, 0], ["b.ts", "Deleted", 0, 1]] as const) {
      expect(html).toMatch(new RegExp(`>${path}</span> ${word} <span[^>]*>\\+${added}</span> <span[^>]*>−${removed}<`));
      expect(count(html, `>${path}</span>`)).toBe(1);
    }
  });

  it("gives no counts when the source cut the event", () => {
    const row: string = changed({ diff: DIFF }, { truncated: true });
    expect(row).not.toContain("+2");
    expect(row).toContain(UNKNOWN_LIMIT);
  });

  it("summarizes a change that has no diff without inventing lines", () => {
    const row: string = changed({ change: "delete" });
    expect(row).toContain("src/a.ts");
    expect(row).toContain("Deleted");
    expect(row).toContain("No diff available");
    expect(row).not.toMatch(/\+\d|−\d|Copy diff/);
  });

  it("shows a notice instead of binary content (every row)", () => eachRow([{ binary: true, diff: "raw bytes here" }, { diff: "Binary files a/x.png and b/x.png differ" }, { diff: "raw\u0000bytes here" }], (change) => {
      const row: string = changed(change);
      expect(row).toContain("Binary file, not shown");
      expect(row).not.toMatch(/bytes here|differ|Copy diff/);
    }));

});

const plan = (itemId: string, states: string[], extra: object = {}): ConversationEvent =>
  event({ kind: "plan", itemId, items: states.map((state, index) => ({ id: `s${index}`, text: `${itemId} step ${index}`, state })), ...extra });
const agent = (agentId: string, label: string, status = "running"): ConversationEvent => event({ kind: "subagent", agentId, label, status });

// Blocks hold rows that are details too, so the closing tag is found by depth.
function detailsFrom(html: string, start: number): string {
  let depth = 0;
  for (const tag of html.slice(start).matchAll(/<details|<\/details>/g)) {
    depth += tag[0] === "<details" ? 1 : -1;
    if (depth === 0) return html.slice(start, start + tag.index + "</details>".length);
  }
  throw new Error("unclosed details");
}
const tagged = (html: string, attribute: string): string[] =>
  [...html.matchAll(new RegExp(`<details[^>]*${attribute}`, "g"))].map((match) => detailsFrom(html, match.index));
const plans = (html: string): string[] => tagged(html, "data-plan=");
const blocks = (html: string): string[] => tagged(html, "data-agent=");
const isOpen = (details: string): boolean => /^<details[^>]* open=""/.test(details);

const TWO_AGENTS: ConversationEvent[] = [
  say("user", "Check the routes and the tests."),
  call("root", "Agent", { summary: "Explore two areas" }),
  agent("a1", "Routes"),
  agent("a2", "Tests"),
  say("user", "Task for routes", { agentId: "a1" }),
  call("same", "Read", { agentId: "a1", summary: "routes.ts" }),
  call("same", "Grep", { agentId: "a2", summary: "health" }),
  event({ kind: "tool_result", callId: "same", status: "success", output: "tests output", agentId: "a2" }),
  event({ kind: "tool_result", callId: "same", status: "error", output: "routes output", agentId: "a1" }),
  say("assistant", "Routes answer", { agentId: "a1", itemId: "m" }),
  say("assistant", "Tests answer", { agentId: "a2", itemId: "m" }),
  agent("a1", "Routes", "completed"),
];

describe("plans", () => {
  it("shows the emitted steps and states, and counts the done ones", () => {
    const [shown] = plans(render([say("user", "Go"), plan("p", ["completed", "in_progress", "pending", "unknown"])]));
    for (const word of ["Done", "In progress", "Pending", "Unknown", "p step 3", "1/4 steps"]) expect(shown).toContain(word);
    expect(shown).not.toContain("%");
  });

  it("says completed only when every step is done, and draws nothing with no steps", () => {
    const [full] = plans(render([plan("p", ["completed", "completed"])]));
    expect(full).toContain("Plan completed");
    const [part] = plans(render([plan("p", ["completed", "unknown"])]));
    expect(part).toContain("Plan incomplete");
    expect(part).not.toContain("Plan completed");
    expect(render([plan("p", [])])).not.toContain("data-plan");
  });

  it("replaces a plan where it is, never a second copy", () => {
    const html: string = render([plan("p", ["pending"]), say("assistant", "Working."), plan("p", ["completed"])]);
    expect(plans(html)).toHaveLength(1);
    expect(plans(html)[0]).toContain("Done");
    expect(html.indexOf("data-plan")).toBeLessThan(html.indexOf("Working."));
  });

  it("opens only the latest plan since the last user message, per scope", () => {
    // The agent's plan sits in its block, which is where the agent first appeared: before "new".
    const events = [say("user", "One"), plan("old", ["pending"]), plan("sub", ["pending"], { agentId: "a1" }), plan("new", ["pending"])];
    const [old, sub, latest] = plans(render(events, "Claude", "running"));
    expect([isOpen(old), isOpen(sub), isOpen(latest)]).toEqual([false, true, true]);
    expect(old).toContain("Plan incomplete");
    expect(latest).not.toContain("Plan incomplete");
    const after = plans(render([...events, say("user", "Two")], "Claude", "running"));
    expect(after.map(isOpen)).toEqual([false, false, false]);
    for (const shown of after) expect(shown).toContain("Plan incomplete");
  });
});

// A folded group's own button: its title and what it says about the outcomes.
const groupButtons = (html: string): string[] => html.match(/<button[^>]*aria-expanded.*?<\/button>/gs) ?? [];
const reads = (...statuses: string[]): ConversationEvent[] =>
  statuses.flatMap((status, index) => [call(`g${index}`, "Read", { tool: "read", summary: `${index}.ts` }), result(`g${index}`, status)]);

describe("groups and turns", () => {
  it("says on a folded group how many failed or are unknown, and never Done then", () => {
    const [failed] = groupButtons(render(reads("success", "error")));
    expect(failed).toContain("Read 2 files");
    expect(failed).toContain("1 failed");
    const [unknown] = groupButtons(render(reads("success", "unknown")));
    expect(unknown).toContain("1 unknown");
    expect(unknown).not.toContain("Done");
  });

  it("shows the running action as one closed row, before and after its result", () => {
    const events = [call("a", "Bash", { tool: "command", summary: "ls" }), result("a", "success"), call("b", "Bash", { tool: "command", summary: "npm test -- --all" })];
    const [before, running] = rows(render(events, "Claude", "running"));
    expect(isOpen(before)).toBe(false);
    expect(isOpen(running)).toBe(false);
    for (const part of ["<svg", "Command", "npm test -- --all", "Running"]) expect(running).toContain(part);
    expect(running).not.toContain("<pre");
    const [, done] = rows(render([...events, result("b", "success", "ok")], "Claude", "running"));
    expect(isOpen(done)).toBe(false);
  });

  it("keeps the running row outside the closed group, its icon on the line", () => {
    const events = [...reads("success", "success"), call("c", "Read", { tool: "read", summary: "c.ts" })];
    const html: string = render(events, "Claude", "running");
    expect(groupButtons(html)[0]).toContain('aria-expanded="false"');
    const running: string = rows(html).at(-1)!;
    expect(running).toContain("c.ts");
    expect(running).toContain("data-rail");
    const before: string = html.slice(0, html.lastIndexOf("<details"));
    expect(before.slice(before.lastIndexOf("<div"))).not.toContain("hidden");
  });

  it("shows a pending question whole, and closes it once it has its result (<row>)", () =>
    eachRow(["AskUserQuestion", "request_user_input"], (name) => {
      const asked = call("q", name, { summary: "Which color?\nRed or blue?" });
      const [open] = rows(render([asked], "Claude", "waiting"));
      expect(isOpen(open)).toBe(true);
      expect(open).toContain("Red or blue?</pre>");
      const [answered] = rows(render([asked, result("q", "success", "ok")], "Claude", "running"));
      expect(isOpen(answered)).toBe(false);
    }));

  it("folds the groups and the plan when the turn ends or is interrupted, keeping what was said", () => {
    const events = [say("user", "Go"), say("assistant", "On it."), plan("p", ["in_progress"]), ...reads("success", "success"), say("assistant", "Answer.")];
    const stopped = event({ kind: "status", value: "interrupted" });
    for (const html of [render(events), render([...events, stopped], "Claude", "running")]) {
      expect(isOpen(plans(html)[0])).toBe(false);
      expect(groupButtons(html)[0]).toContain('aria-expanded="false"');
      expect(html).toContain("On it.");
      expect(html).toContain("Answer.");
    }
  });

  it("keeps an interrupted turn folded while the next one runs", () => {
    const events = [say("user", "One"), call("a", "Read"), event({ kind: "status", value: "interrupted" }), say("user", "Two"), call("b", "Read")];
    const [old, next] = rows(render(events, "Claude", "running"));
    expect(isOpen(old)).toBe(false);
    expect(old).not.toContain("Running");
    expect(isOpen(next)).toBe(false);
    expect(next).toContain("Running");
  });

  it("names the person and each agent once (every row)", () =>
    eachRow(["Claude", "Codex", "Cursor"], (name) => {
      const html: string = render([say("user", "Hi"), say("assistant", "Hello")], name);
      expect(count(html, ">You<")).toBe(1);
      expect(count(html, `>${name}<`)).toBe(1);
    }));
});

describe("subagents", () => {
  it("keeps one closed block per agent, outside the root thread, with nothing to stop", () => {
    const html: string = render([...TWO_AGENTS, agent("a2", "Tests")]);
    const found: string[] = blocks(html);
    expect(found).toHaveLength(2);
    expect(found.map(isOpen)).toEqual([false, false]);
    const root: string = found.reduce((rest, block) => rest.replace(block, ""), html);
    expect(root).not.toMatch(/Task for routes|routes output|tests output|answer|routes\.ts/);
    expect(count(html, '<article aria-label="You"')).toBe(1);
    expect(count(html, '<article aria-label="Claude"')).toBe(1);
    // Its own Agent call: a result leaked from a block would add a row.
    expect(count(root, "<details")).toBe(1);
    // Nothing to press but the thread's own copy buttons.
    expect((html.match(/<button[^>]*>[^<]*/g) ?? []).filter((button) => !/Copy|View full/.test(button))).toEqual([]);
    expect(found[0]).toContain("Done");
    expect(found[1]).toContain("Running");
  });

  it("pairs calls and keeps the order inside each of two parallel agents", () => {
    const [routes, tests] = blocks(render(TWO_AGENTS));
    expect(routes).toMatch(/Task for routes.*routes\.ts.*Failed.*Routes answer/s);
    expect(routes).not.toMatch(/health|Tests answer/);
    expect(tests).toMatch(/health.*Done.*Tests answer/s);
    expect(tests).not.toContain("Routes answer");
    for (const [agentId, own, other] of [["a1", "routes output", "tests output"], ["a2", "tests output", "routes output"]]) {
      const opened: string = detail(TWO_AGENTS.filter((entry) => entry.agentId === agentId));
      expect(opened).toContain(own);
      expect(opened).not.toContain(other);
    }
  });

  it("keeps the plan of the turn active while agents report", () => {
    const html: string = render([say("user", "Go"), plan("p", ["in_progress"]), ...TWO_AGENTS.slice(1)], "Claude", "running");
    expect(isOpen(plans(html)[0])).toBe(true);
    expect(count(html, '<article aria-label="You"')).toBe(1);
  });

  // A row in a closed block still reports a height, so it would be taken for the first one on screen.
  it("gives the scroll no anchor inside a closed block", () => {
    for (const block of blocks(render(TWO_AGENTS))) expect(block).not.toContain("data-item");
  });

  it("shows a declared agent with no activity as such", () => {
    expect(blocks(render([agent("a1", "Routes", "unknown")]))[0]).toContain("No activity recorded");
  });
});

describe("turn keys", () => {
  it("stay unique when an older page moves a block to an earlier turn", () => {
    const known = new Map<string, string>();
    const turn = (...keys: string[]) => ({ rows: keys.map((key) => ({ key })) });
    expect(keyTurns([turn("agent:a1", "ev:2")], known)).toEqual(["agent:a1"]);
    const moved = keyTurns([turn("ev:0", "agent:a1"), turn("ev:u"), turn("ev:2")], known);
    expect(new Set(moved).size).toBe(3);
    // The turn that was on screen keeps its key.
    expect(moved[2]).toBe("agent:a1");
  });
});

describe("a command's output", () => {
  it("shows its first line in the closed row", () => {
    const html = render([call("c1", "Command output", { tool: "command" }), result("c1", "success", "Context used 4%\nmore")]);
    expect(rows(html)[0]).toContain("Context used 4%");
    expect(rows(html)[0]).not.toContain("more");
  });
});
