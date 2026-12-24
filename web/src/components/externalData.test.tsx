import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentEntriesContext } from "../agentState";
import { beginAnswer, markTyped, questionKey } from "../externalData";
import type { AgentState, AgentStatesResponse, Instance, SessionData, SessionSnapshot } from "../types";
import { ExternalData, SessionContext } from "./ExternalData";
import { Markdown } from "./Markdown";
import { SessionPanel } from "./SessionPanel";

const markdown = (source: string): string => renderToStaticMarkup(<Markdown source={source} />);
const QUESTION = { text: "Keep it?", options: [{ label: "Yes", text: "yes" }] };

function render(snapshot: SessionSnapshot | null, extra: Partial<SessionData> = {}, state: AgentState = "waiting", id = "i-1"): string {
  return renderToStaticMarkup(
    <ExternalData instanceId={id} data={{ snapshot, stale: false, updatedAt: null, ...extra }} unreachable={false} state={state} live={undefined} />,
  );
}

describe("Markdown subset", () => {
  it("renders headings, lists, emphasis and code", () => {
    const html: string = markdown("## Title\n- **bold** and *italic* and `code`\n1. one\n```\n<b>raw</b>\n```\nsnake_case_name");
    for (const part of ["Title</h", "<ul", "<strong>bold</strong>", "<em>italic</em>", "<ol", "<pre", "&lt;b&gt;raw&lt;/b&gt;", "snake_case_name"]) {
      expect(html).toContain(part);
    }
  });

  it("escapes raw HTML and never builds images or unsafe links", () => {
    const html: string = markdown("<script>alert(1)</script> ![pic](https://example.com/p.png) [bad](javascript:alert(1))");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toMatch(/<script|<img|<a[ >]/);
  });

  it("opens http links safely", () => {
    const html: string = markdown("see [docs](https://example.com/docs)");
    expect(html).toContain('href="https://example.com/docs"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('target="_blank"');
  });

  it("stays fast on a marker followed by many spaces and a line separator", () => {
    const started: number = Date.now();
    for (const marker of ["-", "#"]) markdown(`${marker} ${" ".repeat(65000)}x y`);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("stays fast on a long line of brackets", () => {
    const started: number = Date.now();
    markdown("[".repeat(65536));
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe("SessionPanel with a reported state", () => {
  it("shows the reported chip and still asks what MI sees on the screen", () => {
    const entry: AgentStatesResponse[string] = { state: "waiting", updatedAt: "2026-12-24T10:00:00Z", reported: { state: "your_turn", orchestrator: "Atlas" } };
    const child = { id: "c-1", label: "kid", locationPath: "/work/repo", provider: "claude", model: null, createdAt: "2026-12-24T09:00:00Z" } as Instance;
    const none = (): void => undefined;
    const html: string = renderToStaticMarkup(
      <AgentEntriesContext.Provider value={{ "c-1": entry }}>
        <SessionPanel
          child={child} entry={entry} restartPending={false} isMobile={false} conversation={false} initialView="terminal"
          onConversationDisabled={none} onStep={none} onClose={none} onChooseView={none} onTerminalShown={none} onFocusTerminal={none}
          onOpenFull={none} onSendKey={none} onRestart={none} onCancelSession={none} onDetach={async () => undefined}
        />
      </AgentEntriesContext.Provider>,
    );
    expect(html).toContain("Your turn");
    expect(html).toContain("Terminal awaiting input. Read the latest output below.");
  });
});

describe("SessionContext", () => {
  const bands = (snapshot: SessionSnapshot | null, need: "waiting" | "stalled" | null): string =>
    renderToStaticMarkup(
      <SessionContext instanceId="c-1" data={{ snapshot, stale: false, updatedAt: null }} unreachable={false} state="waiting" need={need && { status: need, minutes: 18 }} />,
    );

  it("asks with a primary first option and no types lines", () => {
    const html: string = bands({ question: QUESTION }, "waiting");
    expect(html).toContain("18m waiting");
    expect(html).toMatch(/<button[^>]*bg-accent[^>]*>Yes<\/button>/);
    expect(html).not.toContain("types:");
  });

  it("explains a session that waits or stalled without an external question", () => {
    expect(bands(null, "waiting")).toContain("Terminal awaiting input. Read the latest output below.");
    expect(bands(null, "stalled")).toContain("exceeded its idle timeout");
    expect(bands({ question: QUESTION }, null)).not.toContain("Keep it?");
  });
});

describe("ExternalData", () => {
  const optionDisabled = (html: string): boolean => /<button[^>]*disabled=""[^>]*>Yes<\/button>/.test(html);

  it("enables the options only while waiting with fresh data", () => {
    expect(optionDisabled(render({ question: QUESTION }))).toBe(false);
    expect(optionDisabled(render({ question: QUESTION }, {}, "working"))).toBe(true);
    expect(optionDisabled(render({ question: QUESTION }, { stale: true, updatedAt: new Date().toISOString() }))).toBe(true);
    expect(render({ question: QUESTION }, { stale: true, updatedAt: new Date().toISOString() })).toContain("Updated 0 min ago");
  });

  it("shows what an option types when it differs from its label", () => {
    expect(render({ question: QUESTION })).toContain("Yes types: <code");
    expect(render({ question: { text: "Q", options: [{ label: "yes", text: "yes" }] } })).not.toContain("types:");
  });

  it("keeps a typed answer disabled with the Enter hint", () => {
    markTyped("typed-1", beginAnswer("typed-1", questionKey(QUESTION) as string) as number);
    const html: string = render({ question: QUESTION }, {}, "waiting", "typed-1");
    expect(optionDisabled(html)).toBe(true);
    expect(html).toContain("Press Enter");
  });

  it("renders only what was supplied", () => {
    expect(render(null)).toBe("");
    expect(render({})).toBe("");
    expect(render({ question: { text: "Only text" } })).not.toContain("<button");
    expect(render({ stages: { names: ["Inspect", "Verify"], current: 1 } })).toContain('aria-current="step"');
    expect(render({ budget: 0 })).toContain("$0.00");
  });

  it("renders table and key-value cells of any primitive, wrapping long text", () => {
    expect(render({ stages: { names: ["Inspect"], current: 0 } })).not.toContain('role="tablist"');
    const table: string = render({ tabs: [{ name: "T", type: "table", columns: ["a", "b", "c"], rows: [[null, false, 7]] }] });
    for (const cell of ["false", "7", "overflow-x-auto"]) expect(table).toContain(cell);
    const values: string = render({ tabs: [{ name: "K", type: "key-value", values: { long: "x".repeat(300), ready: true } }] });
    expect(values).toContain("true");
    expect(values).toContain("[overflow-wrap:anywhere]");
  });

  it("wraps long text and links only http event links", () => {
    const html: string = render({ events: [{ time: 1, text: "x".repeat(300), link: "javascript:alert(1)" }] });
    expect(html).toContain("[overflow-wrap:anywhere]");
    expect(html).not.toContain("<a ");
  });
});
