import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConnectionLostScreen } from "./ConnectionLostScreen";
import { EmptyState } from "./EmptyState";
import { ServerErrorScreen } from "./ServerErrorScreen";
import { eachRow } from "../../../test-support/eachRow";

describe("retry screens", () => {
  it("<row> shows the V4 glyph, copy and Retry now (every row)", () => eachRow([
    ["connection lost", <ConnectionLostScreen />, "↻", "The connection to the local server was lost. Your sessions are unaffected."],
    ["server error", <ServerErrorScreen />, "!", "The local server could not load your instances."],
  ], (_name, screen, glyph, copy) => {
    const markup: string = renderToStaticMarkup(screen);
    expect(markup).toContain(`>${glyph}</div>`);
    expect(markup).toContain(`${copy} Retrying automatically…`);
    expect(markup).toContain(">Retry now</button>");
    expect(markup).not.toContain("text-diff-removed");
  }));
});

describe("EmptyState", () => {
  it("keeps the workspace with empty sections and a zeroed inspector", () => {
    const markup: string = renderToStaticMarkup(<EmptyState onNewInstance={() => {}} />);
    expect(markup).toContain("Your sessions");
    expect(markup).toContain("No standalone instances.");
    expect(markup).toContain("No sessions need attention.");
    expect(markup).toContain("＋ New instance");
    expect(markup).toContain('aria-label="Inspector"');
    expect(markup).not.toContain("No active instances");
  });
});
