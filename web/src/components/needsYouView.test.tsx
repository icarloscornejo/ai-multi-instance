import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Need } from "../needsYou";
import type { Instance, SessionData } from "../types";
import { NeedList, needReason, NeedsYou } from "./NeedsYou";

const noop = (): void => undefined;
const need = (kind: Need["kind"], parent?: Instance): Need => ({
  instance: { id: kind, label: `${kind}-one` } as Instance,
  parent,
  kind,
  state: kind,
  since: new Date().toISOString(),
});
const withQuestion: SessionData = { snapshot: { question: { text: "Keep the format?" } }, stale: false };

describe("needReason", () => {
  it("prefers the external question over the terminal tail", () => {
    expect(needReason("waiting", withQuestion, ["tail"])).toBe("Keep the format?");
  });

  it("joins the last two tail lines without a question", () => {
    expect(needReason("waiting", undefined, ["one", "two", "three"])).toBe("two · three");
  });

  it("says why a stalled session is listed", () => {
    expect(needReason("stalled", withQuestion, ["tail"])).toBe("Idle threshold exceeded · session still active");
  });
});

describe("NeedsYou", () => {
  it("shows the V4 headline, section header and empty state", () => {
    const markup: string = renderToStaticMarkup(<NeedsYou needs={[]} onOpen={noop} onClose={noop} />);
    expect(markup).toContain("Workspace / Inbox");
    expect(markup).toContain("Your turn and stalled");
    expect(markup).toContain("You’re all caught up. No sessions need attention.");
  });

  it("names the parent, or Standalone", () => {
    const parent = { id: "p", label: "kestra" } as Instance;
    const markup: string = renderToStaticMarkup(<NeedList needs={[need("waiting"), need("stalled", parent)]} onOpen={noop} />);
    expect(markup).toContain("Standalone");
    expect(markup).toContain("kestra");
  });

  it("shows a possible wait differently from a verified one", () => {
    const row = (kind: Need["kind"]): string => renderToStaticMarkup(<NeedList needs={[need(kind)]} onOpen={noop} />);
    expect(row("possible")).toContain("possibly waiting");
    expect(row("possible")).toContain("Inspect");
    expect(row("waiting")).not.toContain("possibly waiting");
    expect(row("waiting")).toContain("Respond");
  });
});
