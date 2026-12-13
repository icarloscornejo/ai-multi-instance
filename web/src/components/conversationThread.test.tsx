import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { parseConversationEvent } from "../../../server/src/conversationContract";
import type { ConversationEvent } from "../types";
import { Thread } from "./ConversationThread";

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

  it("gives a result to the latest call with its id", () => {
    const [first, second] = rows(render([call("same", "Read"), call("same", "Edit"), result("same", "success")]));
    expect(first).not.toContain("Done");
    expect(second).toContain("Done");
  });

  it("keeps a huge tool summary readable in the open row", () => {
    const summary = `${"x".repeat(65_000)} end of summary`;
    const [row] = rows(render([call("a", "Bash", { summary })]));
    expect(row).toMatch(/<pre[^>]*>[^<]*end of summary<\/pre>/);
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
