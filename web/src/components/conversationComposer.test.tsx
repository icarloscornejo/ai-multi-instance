import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { conversationOutbox } from "../conversationOutbox";
import type { ConversationState } from "../conversationStore";
import { ConversationComposer } from "./ConversationComposer";

const state = (attachments: "supported" | "unavailable", commands: "supported" | "unavailable"): ConversationState =>
  ({
    identity: { conversationKey: "k", provider: "claude" },
    capabilities: {
      send: { support: "supported" },
      attachments: { support: attachments },
      slashCommands: { support: commands },
      interrupt: { support: "unavailable" },
    },
    status: "idle",
    connection: "live",
    events: [],
  }) as unknown as ConversationState;

const render = (attachments: "supported" | "unavailable", commands: "supported" | "unavailable" = "unavailable"): string =>
  renderToStaticMarkup(
    <ConversationComposer
      instanceId="i"
      state={state(attachments, commands)}
      onOpenTerminal={() => {}}
      hideTerminal={false}
      onResult={() => {}}
      onWithdraw={() => {}}
      onSent={() => {}}
    />,
  );

describe("ConversationComposer", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("offers to attach only when the session can", () => {
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    expect(render("supported")).toContain('aria-label="Attach"');
    expect(render("unavailable")).not.toContain('aria-label="Attach"');
  });

  it.each([
    ["/cost", "Run it in the Terminal view."],
    ["/config", undefined],
    ["!ls", "run in the shell"],
    ["/exit", "closes the agent"],
    ["/compact", undefined],
  ])("says before sending why %s cannot run", (draft, why) => {
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    conversationOutbox.setDraft("k", draft);
    const html: string = render("supported", "supported");
    const off: boolean = /<button[^>]*disabled=""[^>]*aria-label="Send"|<button[^>]*aria-label="Send"[^>]*disabled=""/.test(html);
    expect(off).toBe(why !== undefined);
    if (why !== undefined) expect(html).toContain(why);
    conversationOutbox.setDraft("k", "");
  });
});
