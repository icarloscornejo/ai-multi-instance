import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// TerminalView.tsx touches the browser at import time, and xterm cannot load in node.
vi.hoisted(() => vi.stubGlobal("document", { addEventListener: () => {} }));
vi.mock("@xterm/xterm", () => ({ Terminal: class {} }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class {} }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: class {} }));

const { TerminalZoomButtons } = await import("./TerminalView");

describe("TerminalZoomButtons", () => {
  it("renders the V4 pair, with the minus sign glyph", () => {
    const markup: string = renderToStaticMarkup(<TerminalZoomButtons />);
    expect(markup).toContain(">A−</button>");
    expect(markup).toContain(">A+</button>");
    expect(markup).toContain('aria-label="Decrease terminal font size"');
    expect(markup).toContain("border-border-strong");
  });

  it("lets the caller replace the button look", () => {
    const markup: string = renderToStaticMarkup(<TerminalZoomButtons className="bar-key" />);
    expect(markup.match(/class="bar-key"/g)).toHaveLength(2);
  });
});
