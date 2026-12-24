import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CommandPanel } from "../../../server/src/slashCommands";
import { checkModel, choiceRefusal, CommandPanelView } from "./ConversationCommand";

const models = (current: string): CommandPanel => ({
  conversationKey: "k",
  options: ["opus", "sonnet"].map((alias) => ({ label: alias, line: `/config model=${alias}`, ...(alias === current && { current: true }) })),
});

describe("choosing a model", () => {
  const sleep = async (): Promise<void> => {};

  it("says it changed only once the session reports it", async () => {
    let looks = 0;
    const later = async () => models((looks += 1) < 3 ? "sonnet" : "opus");
    expect(await checkModel("/config model=opus", later, sleep)).toEqual({ done: true, text: "Now using opus." });
    expect(looks).toBe(3);
  });

  it("says it could not confirm when the model stays", async () => {
    const same = async () => models("sonnet");
    expect((await checkModel("/config model=opus", same, sleep)).done).toBe(false);
  });
});

const view = (panel: CommandPanel | undefined, name: string): string =>
  renderToStaticMarkup(
    <CommandPanelView name={name} panel={panel} off={false} onChoose={() => {}} onOpenTerminal={() => {}} onClose={() => {}} />,
  );

describe("a choice that changed nothing", () => {
  const receipt = (state: string, code?: string): object => ({
    schemaVersion: 1,
    type: "receipt",
    actionId: "action-000001",
    state,
    ...(code && { error: { code, message: "Why.", retryable: false } }),
  });

  it("says a resume that was typed and undone was not resumed, not that nothing was sent", () => {
    for (const code of ["resume-asked", "resume-refused"]) {
      expect(choiceRefusal(receipt("failed", code))).toMatchObject({ refused: true, title: "Not resumed" });
    }
    expect(choiceRefusal(receipt("failed", "busy"))).toMatchObject({ title: "Not sent" });
    expect(choiceRefusal(undefined)).toMatchObject({ refused: false, title: "It may have been sent" });
    expect(choiceRefusal(receipt("dispatched"))).toBeUndefined();
  });
});

describe("the panel", () => {
  it("marks the present model and does not offer it again", () => {
    expect(view(models("sonnet"), "/model")).toMatch(/aria-current="true"[^>]*disabled=""|disabled=""[^>]*aria-current="true"/);
  });

  it("shows state that is changed in Terminal, with one way there", () => {
    const html: string = view(
      { conversationKey: "k", present: "default", facts: [{ group: "Allow", label: "Bash(git status)", value: "", file: "settings.json" }] },
      "/permissions",
    );
    expect(html).toContain("Bash(git status)");
    expect(html).toContain("in Terminal");
    expect(html.match(/Open Terminal/g)).toHaveLength(1);
  });
});
