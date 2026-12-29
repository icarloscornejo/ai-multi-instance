import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TextSizeButtons } from "./TextSizeButtons";

afterEach(() => vi.unstubAllGlobals());

const disabled = (markup: string): string[] =>
  [...markup.matchAll(/aria-label="(Decrease|Increase) conversation text size"[^>]*/g)]
    .filter(([tag]) => tag.includes('aria-disabled="true"'))
    .map(([, direction]) => direction);

const at = (size: number) => {
  vi.stubGlobal("localStorage", { getItem: (): string => String(size) });
  return renderToStaticMarkup(<TextSizeButtons scope="conversation" percent />);
};

describe("TextSizeButtons", () => {
  it("shows the percent only when asked, and names the reset after it", () => {
    const withPercent: string = renderToStaticMarkup(<TextSizeButtons scope="main" percent />);
    expect(withPercent).toContain('aria-label="100%, reset terminal text size"');
    expect(withPercent).toContain(">A−</button>");
    expect(renderToStaticMarkup(<TextSizeButtons scope="main" />)).not.toContain("reset terminal text size");
  });

  it("names the keys only for a terminal", () => {
    expect(renderToStaticMarkup(<TextSizeButtons scope="panel" />)).toContain('title="Increase text size (Cmd +)"');
    expect(renderToStaticMarkup(<TextSizeButtons scope="conversation" />)).toContain('title="Increase conversation text size"');
  });

  it("says which text it changes, on screen only when asked", () => {
    const named: string = renderToStaticMarkup(<TextSizeButtons scope="conversation" percent labelClassName="name" />);
    expect(named).toContain('<span class="name">Conversation text</span>');
    expect(named).toContain('title="Reset conversation text size"');
    expect(renderToStaticMarkup(<TextSizeButtons scope="main" labelClassName="name" />)).toContain('<span class="name">Terminal text</span>');
    expect(renderToStaticMarkup(<TextSizeButtons scope="main" />)).not.toContain("<span");
  });

  it("disables the button at its limit", () => {
    expect(disabled(at(70))).toEqual(["Decrease"]);
    expect(disabled(at(120))).toEqual(["Increase"]);
    expect(disabled(at(100))).toEqual([]);
  });
});
