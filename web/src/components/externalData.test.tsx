import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AgentEntriesContext } from "../agentState";
import { beginAnswer, markTyped, questionKey } from "../externalData";
import type { AgentState, AgentStatesResponse, Instance, SessionData, SessionSnapshot } from "../types";
import { SessionContext } from "./ExternalData";
import { Markdown } from "./Markdown";
import { SessionPanel } from "./SessionPanel";

const session = vi.hoisted(() => ({ data: undefined as unknown }));
vi.mock("../hooks/useSessionData", () => ({ useSessionData: () => ({ data: session.data, unreachable: false }) }));

const markdown = (source: string): string => renderToStaticMarkup(<Markdown source={source} />);
const QUESTION = { text: "Keep it?", options: [{ label: "Yes", text: "yes" }] };

function render(snapshot: SessionSnapshot | null, extra: Partial<SessionData> = {}, state: AgentState = "waiting", id = "i-1"): string {
  return renderToStaticMarkup(
    <SessionContext
      instanceId={id}
      data={{ snapshot, stale: false, updatedAt: null, ...extra }}
      unreachable={false}
      state={state}
      need={{ status: "waiting", minutes: null }}
    />,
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
          onOpenFull={none} onSendKey={none} onRestart={none} onCancelSession={none} onDetach={async () => undefined} onUpdate={none}
        />
      </AgentEntriesContext.Provider>,
    );
    expect(html).toContain("Your turn");
    expect(html).toContain("Terminal awaiting input. Read the latest output below.");
  });

  it("has no tab and shows no value of the external data", () => {
    session.data = {
      snapshot: {
        cost: 9.99,
        budget: 77,
        stages: { names: ["Inspect"], current: 0 },
        events: [{ time: 1, text: "gate passed" }],
        tabs: [{ name: "Producer tab", type: "markdown", content: "body" }],
      },
      stale: true,
      updatedAt: "2026-12-24T09:30:00Z",
    };
    const child = { id: "c-2", label: "kid", locationPath: "/work/repo", provider: "claude", model: null, createdAt: "2026-12-24T09:00:00Z" } as Instance;
    const none = (): void => undefined;
    const html: string = renderToStaticMarkup(
      <SessionPanel
        child={child} entry={undefined} restartPending={false} isMobile={false} conversation={false} initialView="terminal"
        onConversationDisabled={none} onStep={none} onClose={none} onChooseView={none} onTerminalShown={none} onFocusTerminal={none}
        onOpenFull={none} onSendKey={none} onRestart={none} onCancelSession={none} onDetach={async () => undefined}
        onUpdate={none}
      />,
    );
    session.data = undefined;
    expect([...html.matchAll(/role="tab"[^>]*>([^<]+)</g)].map((match) => match[1])).toEqual(["Terminal", "Details"]);
    for (const gone of ["Producer tab", "9.99", "77", "gate passed", "External", "Inspect"]) expect(html).not.toContain(gone);
  });
});

describe("SessionContext", () => {
  const bands = (snapshot: SessionSnapshot | null, need: "waiting" | "stalled" | null): string =>
    renderToStaticMarkup(
      <SessionContext instanceId="c-1" data={{ snapshot, stale: false, updatedAt: null }} unreachable={false} state="waiting" need={need && { status: need, minutes: 18 }} />,
    );

  it("asks with a primary first option", () => {
    const html: string = bands({ question: QUESTION }, "waiting");
    expect(html).toContain("18m waiting");
    expect(html).toMatch(/<button[^>]*bg-accent[^>]*>Yes<\/button>/);
  });

  it("explains a session that waits or stalled without an external question", () => {
    expect(bands(null, "waiting")).toContain("Terminal awaiting input. Read the latest output below.");
    expect(bands(null, "stalled")).toContain("exceeded its idle timeout");
    expect(bands({ question: QUESTION }, null)).not.toContain("Keep it?");
  });
});

describe("the answer rules of a question", () => {
  const optionDisabled = (html: string): boolean => /<button[^>]*disabled=""[^>]*>Yes<\/button>/.test(html);

  it("enables the options only while waiting with fresh data", () => {
    expect(optionDisabled(render({ question: QUESTION }))).toBe(false);
    expect(optionDisabled(render({ question: QUESTION }, {}, "working"))).toBe(true);
    expect(optionDisabled(render({ question: QUESTION }, { stale: true, updatedAt: new Date().toISOString() }))).toBe(true);
    const stale: string = render({ question: QUESTION }, { stale: true, updatedAt: new Date().toISOString() });
    expect(stale).toContain("Updated 0 min ago");
    expect(stale).toContain('title="The question is stale"');
  });

  it("draws no button for a question without options", () => {
    expect(render({ question: { text: "Only text" } })).not.toContain("<button");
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
});
