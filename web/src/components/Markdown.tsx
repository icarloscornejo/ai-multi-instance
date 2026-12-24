// Our own Markdown subset (epic decision): headings, lists, tables, bold, italics, code and http
// links. It only builds React elements, so raw HTML stays text and nothing is ever fetched.
import { memo, useState, type ReactElement, type ReactNode, type RefObject } from "react";
import { safeLink } from "../externalData";
import { copyText } from "./Sidebar";

// Every quantifier is bounded, so a 64 KiB line cannot turn quadratic. Images come first so they
// stay literal text instead of turning into a link.
const INLINE =
  /(!\[[^\]\n]{0,500}\]\([^()\s]{0,2048}\))|`([^`\n]{1,1000})`|\[([^[\]\n]{1,500})\]\(([^()\s]{1,2048})\)|\*\*([^*\n]{1,1000})\*\*|\*([^*\n]{1,1000})\*|(?<![A-Za-z0-9])_([^_\n]{1,1000})_(?![A-Za-z0-9])/g;

export const linkClassName = "text-txt-bright underline";

// A word keeps the space after it, so a span wraps and copies like the plain text.
const toWords = (text: string): string[] => text.split(/(?<=\s)(?=\S)/);
// Words that would start in the same frame share a span: 850 ms hold about 53 frames.
const FRAMES = 53;

// With a `size`, the text comes in spans of that many words, each marked to fade in. A code or a
// link is one of them.
function inline(text: string, size: number = 0): ReactNode[] {
  const parts: ReactNode[] = [];
  let end = 0;
  const mark: "" | undefined = size > 0 ? "" : undefined;
  const plain = (from: number, value: string): void => {
    if (size === 0 || value === "") {
      parts.push(value);
      return;
    }
    const words: string[] = toWords(value);
    for (let start = 0; start < words.length; start += size)
      parts.push(
        <span key={`${from}-${start}`} data-word="">
          {words.slice(start, start + size).join("")}
        </span>,
      );
  };
  for (const match of text.matchAll(INLINE)) {
    const [whole, image, code, label, url, bold, star, underscore] = match;
    plain(end, text.slice(end, match.index));
    end = match.index + whole.length;
    const key: number = match.index;
    const href: string | null = safeLink(url);
    if (image !== undefined) plain(key, whole);
    else if (code !== undefined)
      parts.push(<code key={key} data-word={mark} className="rounded-sm bg-soft px-[3px] font-mono">{code}</code>);
    else if (label !== undefined)
      parts.push(
        href === null ? whole : (
          <a key={key} data-word={mark} href={href} target="_blank" rel="noopener noreferrer" className={linkClassName}>
            {label}
          </a>
        ),
      );
    else if (bold !== undefined) parts.push(<strong key={key}>{inline(bold, size)}</strong>);
    else parts.push(<em key={key}>{inline(star ?? underscore, size)}</em>);
  }
  plain(end, text.slice(end));
  return parts;
}

// The s flag lets `.` take U+2028 and \r, otherwise `\s+` backtracks through every split.
const LIST_ITEM = /^\s{0,8}([-*+]|\d{1,9}\.)\s+(.*)$/s;
const HEADING = /^(#{1,6})\s+(.*)$/s;
const FENCE = /^( {0,8})(`{3,}|~{3,})(.*)$/s;
// Past these a table costs more elements than it helps; what is over stays readable as text. The
// cells are a budget of the whole message, so many tables cannot multiply them.
const MAX_COLUMNS = 32;
const MAX_ROWS = 200;
const MAX_CELLS: number = MAX_COLUMNS * MAX_ROWS;

// A backtick after three of them is inline code, not a fence.
function opening(line: string): RegExpExecArray | null {
  const fence: RegExpExecArray | null = FENCE.exec(line);
  return fence !== null && fence[2][0] === "`" && fence[3].includes("`") ? null : fence;
}

// Only the fence's own character, at least as many: "```js" inside a block does not close it.
function closes(line: string, marker: string): boolean {
  const end: string = line.trim();
  return line.length - line.trimStart().length <= 8 && end.length >= marker.length && end === marker[0].repeat(end.length);
}

// Split, then test cell by cell: one regex for a whole delimiter row backtracks badly.
const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replaceAll("\\|", "|"));

function tableHeader(line: string, next: string): string[] | null {
  if (!line.includes("|") || !next.includes("|")) return null;
  const delimiter: string[] = cells(next);
  if (delimiter.length > MAX_COLUMNS || !delimiter.every((cell) => /^:?-+:?$/.test(cell))) return null;
  const header: string[] = cells(line);
  return header.length === delimiter.length ? header : null;
}

// What happened, in the words the button shows. Refused, `source` is left selected to copy by hand.
export async function copyOrSelect(value: string, source?: HTMLElement | null): Promise<string> {
  if (await copyText(value).catch(() => false)) return "Copied";
  if (!source) return "Copy failed";
  // After copyText: its fallback moves the focus and the selection.
  getSelection()?.selectAllChildren(source);
  return "Selected, copy it by hand";
}

// Copies the whole value, which may be more than what is on screen.
export function CopyButton({ label, value, source }: { label: string; value: string; source?: RefObject<HTMLElement | null> }): ReactElement {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async (): Promise<void> => {
    setCopied(await copyOrSelect(value, source?.current));
    setTimeout(() => setCopied(null), 1500);
  };
  return (
    <button type="button" aria-label={label} onClick={() => void copy()} className="min-h-[24px] flex-none rounded-sm px-[6px]">
      <span aria-live="polite">{copied ?? "Copy"}</span>
    </button>
  );
}

function CodeBlock({ info, code, scroll }: { info: string; code: string; scroll: boolean }): ReactElement {
  return (
    <div className="rounded-sm bg-soft">
      <div className="flex items-center justify-between gap-[8px] px-[8px] pt-[4px] text-[11px] text-txt-secondary">
        <span className="truncate font-mono">{info.trim().split(/\s/)[0].slice(0, 20)}</span>
        <CopyButton label="Copy code" value={code} />
      </div>
      {/* One that scrolls inside itself has to be reachable with the keyboard. */}
      <pre
        {...(scroll && { role: "group", "aria-label": "Code", tabIndex: 0 })}
        className={`${scroll ? "overflow-x-auto whitespace-pre" : "whitespace-pre-wrap"} px-[8px] pb-[8px] font-mono text-[11px]`}
      >
        {code}
      </pre>
    </div>
  );
}

interface MarkdownProps {
  source: string;
  scrollCode?: boolean;
  // Paragraphs and headings come in spans to fade in one by one; the rest comes in whole.
  words?: boolean;
}

// Memoized: the views re-render on every poll with the same source.
export const Markdown = memo(function Markdown({ source, scrollCode = false, words = false }: MarkdownProps): ReactElement {
  const lines: string[] = source.split(/\r?\n/);
  // A paragraph or a heading is drawn last, once the words of all of them are counted.
  const blocks: (ReactElement | ((size: number) => ReactElement))[] = [];
  let wordCount = 0;
  const count = (text: string): void => {
    if (words) wordCount += toWords(text).length;
  };
  let index = 0;
  let cellsLeft: number = MAX_CELLS;
  while (index < lines.length) {
    const key: number = index;
    const line: string = lines[index];
    const heading = HEADING.exec(line);
    const item = LIST_ITEM.exec(line);
    const fence = opening(line);
    const header = tableHeader(line, lines[index + 1] ?? "");
    if (fence !== null) {
      const [, indent, marker, info] = fence;
      const indented = new RegExp(`^ {0,${indent.length}}`);
      const code: string[] = [];
      // Unclosed runs to the end: that is a block still being written.
      for (index++; index < lines.length && !closes(lines[index], marker); index++) code.push(lines[index].replace(indented, ""));
      index++;
      blocks.push(<CodeBlock key={key} info={info} code={code.join("\n")} scroll={scrollCode} />);
    } else if (header !== null && header.length <= cellsLeft) {
      cellsLeft -= header.length;
      const rows: ReactNode[] = [];
      for (index += 2; rows.length < MAX_ROWS && header.length <= cellsLeft; index++) {
        const next: string = lines[index] ?? "";
        if (!next.includes("|") || opening(next) !== null) break;
        cellsLeft -= header.length;
        const row: string[] = cells(next);
        if (row.length > header.length) row.push(row.splice(header.length - 1).join(" | "));
        rows.push(
          <tr key={index}>
            {header.map((_, column) => (
              <td key={column} className="border-b border-line p-[6px] align-top">
                {inline(row[column] ?? "")}
              </td>
            ))}
          </tr>,
        );
      }
      blocks.push(
        <div key={key} className="overflow-x-auto" tabIndex={0}>
          {/* Normal wrapping, so a wide table scrolls instead of squeezing to one letter per line. */}
          <table className="w-full border-collapse text-left [overflow-wrap:normal]">
            <thead>
              <tr>
                {header.map((cell, column) => (
                  <th key={column} className="border-b border-line p-[6px] font-semibold">
                    {inline(cell)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>{rows}</tbody>
          </table>
        </div>,
      );
    } else if (heading !== null) {
      index++;
      const size: string = heading[1].length < 3 ? "text-[16px] font-[650] tracking-[-.02em]" : "text-[13px] font-[650]";
      count(heading[2]);
      blocks.push((span) => (
        <h3 key={key} className={`text-txt-bright ${size}`}>
          {inline(heading[2], span)}
        </h3>
      ));
    } else if (item !== null) {
      const ordered: boolean = /\d/.test(item[1]);
      const items: ReactNode[] = [];
      for (let next = LIST_ITEM.exec(line); next !== null && /\d/.test(next[1]) === ordered; next = LIST_ITEM.exec(lines[index] ?? "")) {
        items.push(<li key={index}>{inline(next[2])}</li>);
        index++;
      }
      const List = ordered ? "ol" : "ul";
      // A code block between two steps splits the list: the second half keeps its number.
      const first: number = ordered ? Number.parseInt(item[1], 10) : 1;
      blocks.push(
        <List key={key} start={first === 1 ? undefined : first} className={`pl-[18px] ${ordered ? "list-decimal" : "list-disc"}`}>
          {items}
        </List>,
      );
    } else {
      index++;
      if (line.trim() !== "") {
        count(line);
        blocks.push((span) => <p key={key}>{inline(line, span)}</p>);
      }
    }
  }
  const size: number = Math.ceil(wordCount / FRAMES);
  return (
    <div className="flex flex-col gap-[6px] [overflow-wrap:anywhere]">
      {blocks.map((block) => (typeof block === "function" ? block(size) : block))}
    </div>
  );
});
