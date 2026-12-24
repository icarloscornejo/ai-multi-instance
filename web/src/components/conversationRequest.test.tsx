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
const card = (request: PendingRequest, props: { disabled?: boolean; terminal?: boolean } = {}): string =>
  renderToStaticMarkup(
    <ConversationRequest
      instanceId="i"
      request={request}
      sent={false}
      disabled={false}
      terminal
      onOpenTerminal={nothing}
      onSend={nothing}
      onResult={nothing}
      {...props}
    />,
  );
const buttons = (html: string): string[] => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((match) => match[1]);

describe("the permission card", () => {
  it("says what, where and what each option covers before anything is pressed", () => {
    const html = card(PERMISSION);
    expect(html).toContain("Allow Claude to use Bash?");
    expect(html).toContain("npm test");
    expect(html).toContain("/work/repo");
    expect(html).toContain("Allow once covers only this request");
    expect(html).toContain("Always allow for this session: Bash(npm test:*)");
    expect(html).toContain("The terminal may offer more options");
  });

  it("orders the options as the terminal does, with no default approval and no way out", () => {
    const html = card(PERMISSION);
    expect(buttons(html)).toEqual(["Allow once", "Always allow…", "Deny"]);
    expect(html).not.toContain("bg-accent");
    expect(html).not.toContain("autofocus");
  });

  it("offers the terminal only when it cannot be answered here, and only if nothing else does", () => {
    const long: PendingRequest = { ...PERMISSION, allowable: false };
    expect(buttons(card(long)).filter((label) => label === "Open Terminal")).toHaveLength(1);
    expect(buttons(card(PERMISSION, { disabled: true })).filter((label) => label === "Open Terminal")).toHaveLength(1);
    expect(buttons(card(long, { terminal: false }))).not.toContain("Open Terminal");
  });
});

describe("the question card", () => {
  const one = { question: "Which color?", header: "Color", multiSelect: false, options: [{ label: "Red", description: "Warm" }] };

  it("shows the header and description, takes a written answer and picks nothing", () => {
    const html = card(question([one]));
    expect(html).toContain(">Color<");
    expect(html).toContain("Warm");
    expect(html).toContain('type="radio"');
    expect(html).toContain('type="text"');
    expect(html).not.toContain("checked");
    expect(buttons(html)).toEqual(["Send answer"]);
  });

  it("sends several questions with one button and takes several choices", () => {
    const html = card(question([one, { question: "Which sizes?", header: "", multiSelect: true, options: [{ label: "S" }] }]));
    expect(html).toContain('type="checkbox"');
    expect(buttons(html)).toEqual(["Send answers"]);
  });

  it("offers only the terminal when no question can be read", () => {
    expect(buttons(card(question([])))).toEqual(["Open Terminal"]);
  });

  // Static markup runs no effects, so this is the state before the card is armed.
  it("starts with every answer off", () => {
    for (const html of [card(PERMISSION), card(question([one]))]) {
      const all: string[] = html.match(/<button[^>]*>/g) ?? [];
      expect(all.every((button) => button.includes('disabled=""'))).toBe(true);
    }
  });
});

describe("a closed card", () => {
  it("has no way to answer once <row> (every row)", () => eachRow(["resolved", "expired"] as const, (phase) => {
    const html = renderToStaticMarkup(
      <ClosedRequest request={PERMISSION} phase={phase} terminal onOpenTerminal={nothing} onDismiss={nothing} />,
    );
    expect(html).toContain(phase === "expired" ? "Expired" : "No longer open");
    expect(html).toContain(phase === "expired" ? "can no longer be answered here" : "answered in another view");
    expect(html).toContain("npm test");
    expect(buttons(html)).toEqual(phase === "expired" ? ["Open Terminal", "Dismiss"] : ["Dismiss"]);
    expect(html).not.toContain("<input");
  }));
});
