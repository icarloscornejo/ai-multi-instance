import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { beginAnswer, markTyped, questionKey } from "../externalData";
import type { AgentState, SessionData, SessionSnapshot } from "../types";
import { ExternalData } from "./ExternalData";

const QUESTION = { text: "Keep it?", options: [{ label: "Yes", text: "yes" }] };

function render(snapshot: SessionSnapshot | null, extra: Partial<SessionData> = {}, state: AgentState = "waiting", id = "i-1"): string {
  return renderToStaticMarkup(
    <ExternalData instanceId={id} data={{ snapshot, stale: false, updatedAt: null, ...extra }} unreachable={false} state={state} live={undefined} />,
  );
}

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

  it("wraps long text and escapes markup", () => {
    const html: string = render({ question: { text: `<b>${"x".repeat(300)}` } });
    expect(html).toContain("[overflow-wrap:anywhere]");
    expect(html).toContain("&lt;b&gt;");
  });
});
