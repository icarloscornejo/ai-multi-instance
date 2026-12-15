import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PendingRequest } from "../types";
import { ClosedRequest, ConversationRequest } from "./ConversationRequest";
import { eachRow } from "../../../test-support/eachRow";

const base = {
  requestId: "a",
  conversationKey: "k",
  detail: "",
  allowable: false,
  always: [],
  cwd: "/work/repo",
  expiresAt: "2026-03-02T12:00:00.000Z",
};
const PERMISSION: PendingRequest = {
  ...base,
  toolName: "Bash",
  kind: "permission",
  detail: "npm test",
  allowable: true,
  always: [{ index: 0, effect: "Always allow for this session: Bash(npm test:*)" }],
};
const question = (questions: PendingRequest["questions"]): PendingRequest => ({
  ...base,
  toolName: "AskUserQuestion",
  kind: "question",
  questions,
});

const nothing = (): void => {};
const card = (request: PendingRequest): string =>
  renderToStaticMarkup(
    <ConversationRequest instanceId="i" request={request} sent={false} disabled={false} onOpenTerminal={nothing} onSend={nothing} onResult={nothing} />,
  );
const buttons = (html: string): string[] => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((match) => match[1]);

describe("the permission card", () => {
  it("says what, where and for how long", () => {
    const html = card(PERMISSION);
    expect(html).toContain("Claude wants to use Bash");
    expect(html).toContain("npm test");
    expect(html).toContain("/work/repo");
    expect(html).toContain("Allow once covers only this request");
    expect(html).toContain("The terminal may offer more options");
  });

  it("orders the options as the terminal does, with no default approval", () => {
    const html = card(PERMISSION);
    expect(buttons(html)).toEqual(["Allow once", "Always allow…", "Deny", "Open Terminal"]);
    expect(html).not.toContain("bg-accent");
    expect(html).not.toContain("autofocus");
  });
});

describe("the question card", () => {
  it("shows the header and picks nothing", () => {
    const html = card(question([{ question: "Which color?", header: "Color", multiSelect: false, options: [{ label: "Red" }] }]));
    expect(html).toContain(">Color<");
    expect(html).toContain('type="radio"');
    expect(html).not.toContain("checked");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Send answers/);
  });

  it("offers only the terminal when no question can be read", () => {
    expect(buttons(card(question([])))).toEqual(["Open Terminal"]);
  });
});

describe("a closed card", () => {
  it("has no way to answer once <row> (every row)", () => eachRow(["resolved", "expired"] as const, (phase) => {
    const html = renderToStaticMarkup(<ClosedRequest request={PERMISSION} phase={phase} onOpenTerminal={nothing} onDismiss={nothing} />);
    expect(html).toContain(phase === "expired" ? "Expired" : "No longer open");
    expect(html).toContain("npm test");
    expect(buttons(html)).toEqual(["Open Terminal", "Dismiss"]);
    expect(html).not.toContain("<input");
  }));
});
