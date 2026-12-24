import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConversationState } from "../conversationStore";
import { ConversationComposer } from "./ConversationComposer";

const state = (attachments: "supported" | "unavailable"): ConversationState =>
  ({
    identity: { conversationKey: "k", provider: "claude" },
    capabilities: { attachments: { support: attachments }, slashCommands: { support: "unavailable" }, interrupt: { support: "unavailable" } },
    status: "idle",
    connection: "open",
    events: [],
  }) as unknown as ConversationState;

const render = (attachments: "supported" | "unavailable"): string =>
  renderToStaticMarkup(
    <ConversationComposer
      instanceId="i"
      state={state(attachments)}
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
});
