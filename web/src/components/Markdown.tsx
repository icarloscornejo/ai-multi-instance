// Our own Markdown subset (epic decision): headings, lists, bold, italics, code and http links.
// It only builds React elements, so raw HTML stays text and nothing is ever fetched.
import { memo, type ReactElement, type ReactNode } from "react";
import { safeLink } from "../externalData";

// Every quantifier is bounded, so a 64 KiB line cannot turn quadratic. Images come first so they
// stay literal text instead of turning into a link.
const INLINE =
  /(!\[[^\]\n]{0,500}\]\([^()\s]{0,2048}\))|`([^`\n]{1,1000})`|\[([^[\]\n]{1,500})\]\(([^()\s]{1,2048})\)|\*\*([^*\n]{1,1000})\*\*|\*([^*\n]{1,1000})\*|(?<![A-Za-z0-9])_([^_\n]{1,1000})_(?![A-Za-z0-9])/g;

export const linkClassName = "text-txt-bright underline";

function inline(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  let end = 0;
  for (const match of text.matchAll(INLINE)) {
    const [whole, image, code, label, url, bold, star, underscore] = match;
    parts.push(text.slice(end, match.index));
    end = match.index + whole.length;
    const key: number = match.index;
    const href: string | null = safeLink(url);
    if (image !== undefined) parts.push(whole);
    else if (code !== undefined) parts.push(<code key={key} className="rounded-sm bg-soft px-[3px] font-mono">{code}</code>);
    else if (label !== undefined)
      parts.push(
        href === null ? whole : (
          <a key={key} href={href} target="_blank" rel="noopener noreferrer" className={linkClassName}>
            {label}
          </a>
        ),
      );
    else if (bold !== undefined) parts.push(<strong key={key}>{inline(bold)}</strong>);
    else parts.push(<em key={key}>{inline(star ?? underscore)}</em>);
  }
  parts.push(text.slice(end));
  return parts;
}

// The s flag lets `.` take U+2028 and \r, otherwise `\s+` backtracks through every split.
const LIST_ITEM = /^\s{0,8}([-*+]|\d{1,9}\.)\s+(.*)$/s;
const HEADING = /^(#{1,6})\s+(.*)$/s;

// Memoized: the views re-render on every poll with the same source.
export const Markdown = memo(function Markdown({ source }: { source: string }): ReactElement {
  const lines: string[] = source.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let index = 0;
  while (index < lines.length) {
    const key: number = index;
    const line: string = lines[index];
    const heading = HEADING.exec(line);
    const item = LIST_ITEM.exec(line);
    if (line.startsWith("```")) {
      const code: string[] = [];
      for (index++; index < lines.length && !lines[index].startsWith("```"); index++) code.push(lines[index]);
      index++;
      blocks.push(
        <pre key={key} className="whitespace-pre-wrap rounded-sm bg-soft p-[8px] font-mono text-[11px]">
          {code.join("\n")}
        </pre>,
      );
    } else if (heading !== null) {
      index++;
      const size: string = heading[1].length < 3 ? "text-[16px] font-[650] tracking-[-.02em]" : "text-[13px] font-[650]";
      blocks.push(
        <h3 key={key} className={`text-txt-bright ${size}`}>
          {inline(heading[2])}
        </h3>,
      );
    } else if (item !== null) {
      const ordered: boolean = /\d/.test(item[1]);
      const items: ReactNode[] = [];
      for (let next = LIST_ITEM.exec(line); next !== null && /\d/.test(next[1]) === ordered; next = LIST_ITEM.exec(lines[index] ?? "")) {
        items.push(<li key={index}>{inline(next[2])}</li>);
        index++;
      }
      const List = ordered ? "ol" : "ul";
      blocks.push(
        <List key={key} className={`pl-[18px] ${ordered ? "list-decimal" : "list-disc"}`}>
          {items}
        </List>,
      );
    } else {
      index++;
      if (line.trim() !== "") blocks.push(<p key={key}>{inline(line)}</p>);
    }
  }
  return <div className="flex flex-col gap-[6px] [overflow-wrap:anywhere]">{blocks}</div>;
});
