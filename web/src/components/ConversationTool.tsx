// One tool call of the thread, with its result. Everything shown comes from the events: no line, count,
// exit code or success is made up, and nothing here runs or sends anything.
import { memo, type ReactElement, type ReactNode } from "react";
import type { ConversationEvent, ConversationFileChange } from "../types";
import { CopyButton } from "./Markdown";

type Of<K extends ConversationEvent["kind"]> = Extract<ConversationEvent, { kind: K }>;

export interface ToolProps {
  call?: Of<"tool_call">;
  result?: Of<"tool_result">;
}

const LABELS = { read: "Read", search: "Search", edit: "Edit", command: "Command", unknown: undefined };
const STATUS_WORD: Record<Of<"tool_result">["status"], string> = { success: "Done", error: "Failed", unknown: "Unknown" };
const CHANGE_WORD: Record<ConversationFileChange["change"], string> = { add: "Added", modify: "Modified", delete: "Deleted", unknown: "Changed" };

interface Limit {
  lines: number;
  characters: number;
}
// What one row draws, closed or open: rows render while closed. Copy still gets everything.
const TEXT_LIMIT: Limit = { lines: 40, characters: 4000 };
// Shared by all the files of a row.
const DIFF_LIMIT: Limit = { lines: 400, characters: 32_000 };

function clip(text: string, { lines, characters }: Limit): { shown: string; cut: boolean } {
  const shown: string = text.slice(0, characters).split("\n").slice(0, lines).join("\n");
  return { shown, cut: isCut(shown, text) };
}

// The newline that ends a text is not a line left out.
const isCut = (shown: string, full: string): boolean => shown.length < full.replace(/\n$/, "").length;

const isBinary = ({ binary, diff = "" }: ConversationFileChange): boolean =>
  binary === true || diff.includes("\u0000") || /^(Binary files .* differ|GIT binary patch)$/m.test(diff);

type Mark = "+" | "-" | "";

// Which lines of a diff are changes. With hunks, what comes before the first one is the file header.
function marks(diff: string): Mark[] {
  const hunks: boolean = /^@@/m.test(diff);
  const headerLines: number = !hunks && /^--- .*\n\+\+\+ /.test(diff) ? 2 : 0;
  let inBody: boolean = !hunks;
  return diff.split("\n").map((line, index): Mark => {
    if (line.startsWith("@@")) inBody = true;
    else if (inBody && index >= headerLines) {
      if (line.startsWith("+")) return "+";
      if (line.startsWith("-")) return "-";
    }
    return "";
  });
}

// The line that opens a row: tools, plans and subagent blocks share it.
export const SUMMARY: string =
  "flex min-h-[32px] cursor-pointer list-none items-center gap-[8px] rounded-sm text-txt-secondary before:content-['▸'] max-md:min-h-[44px] [[open]>&]:before:content-['▾'] [&::-webkit-details-marker]:hidden";

const BOX = "rounded-md border border-line bg-panel2 font-mono";

const note = (text: string): ReactNode => <p className="text-[12px] text-txt-secondary">{text}</p>;

function Header({ title, children }: { title: ReactNode; children?: ReactNode }): ReactElement {
  return (
    <div className="flex items-center gap-[8px] text-[11px] text-txt-secondary">
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{title}</span>
      {children}
    </div>
  );
}

function Text({ name, value }: { name: "Input" | "Output"; value: string }): ReactElement {
  const { shown, cut } = clip(value, TEXT_LIMIT);
  return (
    <div>
      <Header title={name}>
        <CopyButton label={`Copy ${name.toLowerCase()}`} value={value} />
      </Header>
      <pre className={`${BOX} whitespace-pre-wrap px-[12px] py-[10px] [overflow-wrap:anywhere]`}>{shown}</pre>
      {cut && note("Truncated: showing the first part.")}
    </div>
  );
}

const LINE_TONE: Record<Mark, string> = { "+": "bg-diff-added-dim", "-": "bg-diff-removed-dim", "": "" };

// `shown` is what is left of the row's budget for this file. A cut event makes counts partial.
function Change({ change, shown, partial }: { change: ConversationFileChange; shown: string; partial: boolean }): ReactElement {
  const { path } = change;
  // An empty diff records no line: the same as none.
  const diff: string | undefined = change.diff || undefined;
  const binary: boolean = isBinary(change);
  const marked: Mark[] = diff === undefined || binary ? [] : marks(diff);
  const counts =
    diff === undefined || binary || partial
      ? null
      : { added: marked.filter((mark) => mark === "+").length, removed: marked.filter((mark) => mark === "-").length };
  return (
    <div>
      <Header
        title={
          <>
            <span className="font-mono text-txt-primary">{path}</span> {CHANGE_WORD[change.change]}
            {counts && (
              <>
                {" "}
                <span className="text-diff-added">{`+${counts.added}`}</span> <span className="text-diff-removed">{`−${counts.removed}`}</span>
              </>
            )}
          </>
        }
      >
        {diff !== undefined && !binary && <CopyButton label={`Copy diff of ${path}`} value={diff} />}
      </Header>
      {binary ? (
        note("Binary file, not shown.")
      ) : diff === undefined ? (
        note("No diff available.")
      ) : (
        <>
          {shown !== "" && (
            // It scrolls inside itself, so the keyboard has to reach it.
            <pre role="group" aria-label={`Diff of ${path}`} tabIndex={0} className={`${BOX} overflow-x-auto py-[6px]`}>
              <code className="block w-max min-w-full">
                {shown.replace(/\n$/, "").split("\n").map((line, index) => (
                  <span key={index} className={`block px-[12px] ${LINE_TONE[marked[index]]}`}>
                    {line || " "}
                  </span>
                ))}
              </code>
            </pre>
          )}
          {isCut(shown, diff) && note(shown === "" ? "Truncated: not shown." : "Truncated: showing the first part.")}
        </>
      )}
    </div>
  );
}

function changeBlocks(changes: ConversationFileChange[], partial: boolean): ReactNode[] {
  let { lines, characters } = DIFF_LIMIT;
  return changes.map((change, index) => {
    const { shown } = clip(isBinary(change) ? "" : (change.diff ?? ""), { lines, characters });
    if (shown !== "") {
      lines -= shown.split("\n").length;
      characters -= shown.length;
    }
    return <Change key={index} change={change} shown={shown} partial={partial} />;
  });
}

// Memoized: every streamed event redraws the thread, and a row would read its whole diffs again.
export const Tool = memo(function Tool({ call, result }: ToolProps): ReactElement {
  const label: string = (call?.tool && LABELS[call.tool]) ?? call?.name ?? "Result";
  const changes: ConversationFileChange[] = result?.changes ?? [];
  const paths: string | undefined =
    changes.length === 0 ? undefined : `${changes[0].path}${changes.length > 1 ? ` +${changes.length - 1} more` : ""}`;
  const failed: string = result?.status === "error" ? "font-[650] text-diff-removed" : "";
  return (
    <details className="text-[13px]">
      <summary className={SUMMARY}>
        <span className="flex-none font-[650]">{label}</span>
        <span className="min-w-0 flex-1 truncate">{call?.summary?.slice(0, 200) || paths}</span>
        {result?.exitCode !== undefined && <span className={`flex-none ${failed}`}>{`exit ${result.exitCode}`}</span>}
        {result && <span className={`flex-none ${failed}`}>{STATUS_WORD[result.status]}</span>}
      </summary>
      <div className="flex min-w-0 flex-col gap-[6px]">
        {call?.summary && <Text name="Input" value={call.summary} />}
        {result?.output && <Text name="Output" value={result.output} />}
        {changeBlocks(changes, result?.truncated === true)}
        {(call?.truncated || result?.truncated) && note("Cut by the source.")}
      </div>
    </details>
  );
});
