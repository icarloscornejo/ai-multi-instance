import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Markdown, copyOrSelect } from "./Markdown";

const markdown = (source: string): string => renderToStaticMarkup(<Markdown source={source} />);
// The text of every code block, as the browser would show it.
const codeBlocks = (html: string): string[] =>
  [...html.matchAll(/<pre[^>]*>(.*?)<\/pre>/gs)].map(([, body]) => body.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&"));
const count = (html: string, tag: string): number => html.split(`<${tag}`).length - 1;

describe("copying", () => {
  afterEach(() => vi.unstubAllGlobals());

  // Both ways copyText has: the clipboard API, then the hidden textarea.
  function browser(clipboard: boolean): { written: string[]; selected: unknown[] } {
    const written: string[] = [];
    const selected: unknown[] = [];
    vi.stubGlobal("window", { isSecureContext: true });
    vi.stubGlobal("navigator", {
      clipboard: { writeText: async (value: string) => (clipboard ? void written.push(value) : Promise.reject(new Error("denied"))) },
    });
    vi.stubGlobal("document", {
      activeElement: null,
      body: { appendChild: () => {}, removeChild: () => {} },
      createElement: () => ({ style: {}, focus: () => {}, select: () => {} }),
      execCommand: () => false,
    });
    vi.stubGlobal("getSelection", () => ({ selectAllChildren: (node: unknown) => selected.push(node) }));
    return { written, selected };
  }

  it("writes the exact value, or selects the text when the browser refuses both ways", async () => {
    const element = {} as HTMLElement;
    const allowed = browser(true);
    expect(await copyOrSelect("a\n  b\n", element)).toBe("Copied");
    expect(allowed.written).toEqual(["a\n  b\n"]);
    expect(allowed.selected).toEqual([]);
    const refused = browser(false);
    expect(await copyOrSelect("a", element)).toBe("Selected, copy it by hand");
    expect(refused.selected).toEqual([element]);
    expect(await copyOrSelect("a")).toBe("Copy failed");
  });
});

describe("fenced code", () => {
  it("keeps the whitespace of the block and offers to copy it", () => {
    const html: string = markdown("```ts\n  const a = 1;\n\n\treturn a;\n```\nafter");
    expect(codeBlocks(html)).toEqual(["  const a = 1;\n\n\treturn a;"]);
    expect(html).toContain('aria-label="Copy code"');
    expect(html).toContain(">ts<");
    expect(html).toContain("<p>after</p>");
  });

  it("wraps the block, unless the caller asks it to scroll on its own", () => {
    expect(markdown("```\nx\n```")).toContain("whitespace-pre-wrap");
    const scrolling: string = renderToStaticMarkup(<Markdown source={"```\nx\n```"} scrollCode />);
    expect(scrolling).toContain("overflow-x-auto");
    expect(scrolling).toContain('tabindex="0"');
  });

  it("closes only on the same character, at least as long, alone on its line", () => {
    expect(codeBlocks(markdown("````md\n```js\ncode\n```\n````"))).toEqual(["```js\ncode\n```"]);
    expect(codeBlocks(markdown("~~~\n```\n~~~"))).toEqual(["```"]);
    expect(codeBlocks(markdown("```\n```js\nstill code\n```   "))).toEqual(["```js\nstill code"]);
  });

  it("strips the indent of a fence inside a list", () => {
    expect(codeBlocks(markdown("- item\n    ```sh\n    ls\n      -l\n    ```"))).toEqual(["ls\n  -l"]);
  });

  it("runs an unclosed fence to the end, as while streaming", () => {
    expect(codeBlocks(markdown("```py\nprint(1)"))).toEqual(["print(1)"]);
  });

  it("does not take inline triple backticks for a fence", () => {
    expect(markdown("```not a block``` here\nnext")).not.toContain("<pre");
  });
});

describe("ordered lists", () => {
  it("goes on counting after a block between the items", () => {
    const html: string = markdown("1. a\n```\nx\n```\n2. b");
    expect(html).toContain('<ol start="2"');
    expect(html).not.toContain('start="1"');
  });
});

describe("tables", () => {
  it("renders cells with inline markdown and keeps an escaped pipe", () => {
    const html: string = markdown("| Name | Note |\n|:-----|-----:|\n| `a` | x \\| y |\n\nafter");
    expect(count(html, "th>") + count(html, "th ")).toBe(2);
    expect(count(html, "td")).toBe(2);
    expect(html).toContain("x | y");
    expect(html).toContain("<code");
    expect(html).toContain("<p>after</p>");
    expect(html).toMatch(/<div[^>]*overflow-x-auto[^>]*tabindex="0"|<div[^>]*tabindex="0"[^>]*overflow-x-auto/);
    expect(html).toContain("[overflow-wrap:normal]");
  });

  it("pads short rows and keeps the extra cells of long ones", () => {
    const html: string = markdown("a|b\n-|-\nonly|");
    expect(count(html, "p>")).toBe(0);
    const long: string = markdown("a|b\n-|-\n1|2|3|4");
    expect(long).toContain("2 | 3 | 4");
  });

  it("leaves pipes without a delimiter row as text", () => {
    expect(markdown("a | b\nc | d")).not.toContain("<table");
    expect(markdown("a | b\n---")).not.toContain("<table");
  });

  it("ends a table where a fence opens, and keeps an escaped pipe that ends a row", () => {
    expect(codeBlocks(markdown("a|b\n-|-\n1|2\n```sh |\nls\n```\nafter"))).toEqual(["ls"]);
    expect(markdown("| a | b \\|\n|-|-|\n| 1 | x \\|")).not.toContain("\\");
    expect(count(markdown("a|b\n-|-\n```x``` | y"), "td")).toBe(2);
  });

  it("caps columns and rows without hiding text", () => {
    const wide: string = markdown(`${"h|".repeat(33)}\n${"-|".repeat(33)}\n${"c|".repeat(33)}`);
    expect(wide).not.toContain("<table");
    const tall: string = markdown(["a|b", "-|-", ...Array.from({ length: 300 }, (_, row) => `r${row}|v`)].join("\n"));
    expect(count(tall, "tr>")).toBe(201);
    expect(tall).toContain("r299|v");
  });
});

describe("words that fade in one by one", () => {
  const faded = (source: string): string => renderToStaticMarkup(<Markdown source={source} words />);
  const spans = (html: string): number => html.split("data-word").length - 1;
  const text = (html: string): string => html.replace(/<[^>]*>/g, "");

  it("wraps paragraphs, headings, bold, code and links, and nothing else", () => {
    const source = "# Two words\n\nSay **very bold** `a b` [the link](https://x.test/y)\n\n- one item\n\n| h |\n|---|\n| c d |\n\n```\nx y\n```";
    const html = faded(source);
    expect(text(html)).toBe(text(markdown(source)));
    // Two, words, Say, very, bold, the code, the link and the three spaces between those pieces.
    expect(html).toContain('<span data-word="">Two </span><span data-word="">words</span>');
    expect(html).toContain('<strong><span data-word="">very </span>');
    expect(html).toMatch(/<code data-word=""[^>]*>a b<\/code>/);
    expect(html).toMatch(/<a data-word=""[^>]*>the link<\/a>/);
    for (const whole of ["one item", "c d", "x y"]) expect(html).toContain(whole);
    expect(markdown(source)).not.toContain("data-word");
  });

  it("keeps the number of spans bounded, counting only what fades", () => {
    expect(spans(faded("word ".repeat(10_000)))).toBeLessThanOrEqual(60);
    expect(spans(faded(Array(500).fill("word ".repeat(20).trim()).join("\n\n")))).toBe(500);
    expect(spans(faded(`${"word ".repeat(30).trim()}\n\n\`\`\`\n${"code ".repeat(1500)}\n\`\`\``))).toBe(30);
  });
});

describe("hostile input", () => {
  it("never builds elements, images or unsafe links out of it, in text or tables", () => {
    const attack: string = '<script>alert(1)</script> <svg onload=alert(1)> <img src=https://evil.test/x.png> ![i](https://evil.test/y.png) [j](javascript:alert(1)) [d](data:text/html,x)';
    for (const source of [attack, `a|b\n-|-\n${attack}|x`, `\`\`\`<img src=x>\n${attack}\n\`\`\``, `## ${attack}`]) {
      expect(markdown(source)).not.toMatch(/<(script|svg|img|a)[ >]/);
    }
  });

  it("stays fast and bounded at the contract's text limit", () => {
    const limit: number = 64 * 1024;
    const sources: string[] = [
      "*".repeat(limit),
      "_".repeat(limit),
      "`".repeat(limit),
      "~".repeat(limit),
      "|".repeat(limit),
      `\`\`\`${"a".repeat(limit - 4)}\``,
      `a|b\n-|-\n${"|".repeat(limit - 8)}`,
      `a|b\n${"-".repeat(limit - 8)} x`,
      `${" ".repeat(limit / 2)}\`\`\`${" ".repeat(limit / 2)}`,
      `${"h|".repeat(32)}\n${"-|".repeat(32)}\n${"c|\n".repeat(20_000)}`,
      // Many tables, each under the caps of one.
      `${"|".repeat(33)}\n${"-|".repeat(32)}\n${"|\n".repeat(200)}`.repeat(130),
    ];
    for (const source of sources) {
      const started: number = Date.now();
      const html: string = markdown(source);
      expect(Date.now() - started).toBeLessThan(5000);
      expect(count(html, "td")).toBeLessThanOrEqual(200 * 32);
    }
  });
});
