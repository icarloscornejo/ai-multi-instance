// One tool call of the thread, with its result. Everything shown comes from the events: no line, count,
// exit code or success is made up, and nothing here runs or sends anything.
import { memo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { MAX_TEXT, MAX_TOOL_RESULT_BYTES } from "../../../server/src/conversationContract";
import type { ConversationEvent, ConversationFileChange } from "../types";
import { CopyButton } from "./Markdown";
import { Modal } from "./Modal";

type Of<K extends ConversationEvent["kind"]> = Extract<ConversationEvent, { kind: K }>;

export interface ToolProps {
  call?: Of<"tool_call">;
  result?: Of<"tool_result">;
}

const LABELS = { read: "Read", search: "Search", edit: "Edit", command: "Command", unknown: undefined };
const STATUS_WORD: Record<Of<"tool_result">["status"], string> = { success: "Done", error: "Failed", unknown: "Unknown" };
const CHANGE_WORD: Record<ConversationFileChange["change"], string> = { add: "Added", modify: "Modified", delete: "Deleted", unknown: "Changed" };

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

// One block per run of lines with the same mark, not per line, so a long diff stays cheap. Each keeps
// its line breaks: the blocks joined are exactly the diff.
function runs(diff: string, marked: Mark[]): { mark: Mark; text: string }[] {
  const out: { mark: Mark; text: string }[] = [];
  diff.split("\n").forEach((line, index) => {
    const text: string = index < marked.length - 1 ? `${line}\n` : line;
    const last = out[out.length - 1];
    if (last?.mark === marked[index]) last.text += text;
    else out.push({ mark: marked[index], text });
  });
  return out;
}

const count = (value: number): string => value.toLocaleString("en-US");

// What the CLI wrote in the text itself when it kept only a part: these are its words, not MI's.
function agentCut(output: string): string | undefined {
  const claude = /^<persisted-output>\nOutput too large \(([^)\n]+)\)[\s\S]{0,2000}?\nPreview \(first ([^)\n]+)\)/.exec(output);
  if (claude !== null) return `The agent kept only the first ${claude[2]} of ${claude[1]}.`;
  // Anywhere in the text, so it says only what the text has.
  const codex: string[] = [...output.matchAll(/…(\d+) (tokens|chars) truncated…/g)].map((match) => `${match[1]} ${match[2]}`);
  return codex.length === 0 ? undefined : `This output has a truncation marker: ${codex.join(" and ")}.`;
}

// Always a line of the output, never a sentence of ours.
function errorLine(output: string): string {
  // The header a CLI writes first would win every time ("Script failed").
  const body: string = output.replace(/^(?:(?:Script failed|Exit code|Chunk ID|Wall time|Process exited with code|Total output lines|Original token count|Output:).*(?:\n|$))+/, "");
  // Node prints the throwing source line before the error, and its message can hold the same words.
  const lines: string[] = body.split("\n").filter((line) => line.trim() !== "" && !/^\s*throw\b/.test(line));
  const found: string | undefined = lines.find((line) => /(?:error|exception)\b|\bERR!|\b(?:failed|failure|fatal|denied|not found)\b/i.test(line));
  return (found ?? lines[lines.length - 1] ?? output.split("\n")[0]).slice(0, 200);
}

// The line that opens a row: tools, plans and subagent blocks share it.
export const SUMMARY: string =
  "flex min-h-[32px] cursor-pointer list-none items-center gap-[8px] rounded-sm text-txt-secondary before:content-['▸'] max-md:min-h-[44px] [[open]>&]:before:content-['▾'] [&::-webkit-details-marker]:hidden";

const BOX = "rounded-md border border-line bg-panel2 font-mono";
const PRE = "whitespace-pre-wrap font-mono !leading-[20px] [overflow-wrap:anywhere]";

const note = (text: string): ReactNode => <p className="text-[12px] text-txt-secondary">{text}</p>;

// A field the server cut is exactly as long as its limit.
const serverCut = (value: string, truncated: boolean | undefined): boolean => truncated === true && value.length === MAX_TEXT;
const serverNote = (): ReactNode => note(`MI's server cut this text at ${count(MAX_TEXT)} characters.`);

function Header({ title, children }: { title: ReactNode; children?: ReactNode }): ReactElement {
  return (
    <div className="flex items-center gap-[8px] text-[11px] text-txt-secondary">
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{title}</span>
      {children}
    </div>
  );
}

function Text({ name, value, cut, full }: { name: "Command" | "Input" | "Output"; value: string; cut?: boolean; full: boolean }): ReactElement {
  const source = useRef<HTMLPreElement>(null);
  const agent: string | undefined = name === "Output" ? agentCut(value) : undefined;
  return (
    <div>
      {/* The preview has no room for a name or a button: 140 px are for the text. */}
      {full && (
        <Header title={name}>
          <CopyButton label={`Copy ${name.toLowerCase()}`} value={value} source={source} />
        </Header>
      )}
      {serverCut(value, cut) && serverNote()}
      {agent !== undefined && note(agent)}
      <pre ref={source} className={full ? `${BOX} px-[12px] py-[10px] ${PRE}` : PRE}>
        {value}
      </pre>
    </div>
  );
}

const LINE_TONE: Record<Mark, string> = { "+": "bg-diff-added-dim", "-": "bg-diff-removed-dim", "": "" };

// A cut event makes counts partial.
function Change({ change, cut, full }: { change: ConversationFileChange; cut: boolean; full: boolean }): ReactElement {
  const source = useRef<HTMLElement>(null);
  const { path } = change;
  // An empty diff records no line: the same as none.
  const diff: string | undefined = change.diff || undefined;
  const binary: boolean = isBinary(change);
  const marked: Mark[] = diff === undefined || binary ? [] : marks(diff);
  const counts =
    diff === undefined || binary || cut
      ? null
      : { added: marked.filter((mark) => mark === "+").length, removed: marked.filter((mark) => mark === "-").length };
  // A rule and not the cause: the client cannot tell which field of a cut event was cut.
  const leftOut: string =
    cut && change.change !== "add" ? ` MI's server leaves a diff out when the result is over ${count(MAX_TOOL_RESULT_BYTES / 1024)} KiB.` : "";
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
        {full && diff !== undefined && !binary && <CopyButton label={`Copy diff of ${path}`} value={diff} source={source} />}
      </Header>
      {binary ? (
        note("Binary file, not shown.")
      ) : diff === undefined ? (
        note(`No diff available.${leftOut}`)
      ) : (
        <>
          {serverCut(diff, cut) && serverNote()}
          {/* It scrolls sideways inside itself, so the keyboard has to reach it. */}
          <pre role="group" aria-label={`Diff of ${path}`} tabIndex={0} className={`${full ? `${BOX} py-[6px]` : "font-mono"} overflow-x-auto !leading-[20px]`}>
            <code ref={source} className="block w-max min-w-full">
              {runs(diff, marked).map(({ mark, text }, index) => (
                <span key={index} className={`block px-[12px] ${LINE_TONE[mark]}`}>
                  {text}
                </span>
              ))}
            </code>
          </pre>
        </>
      )}
    </div>
  );
}

// Everything MI received about one action: the preview and the full view, which adds the copy buttons.
export function Detail({ call, result, full = false }: ToolProps & { full?: boolean }): ReactElement {
  const changes: ConversationFileChange[] = result?.changes ?? [];
  const failed: boolean = result?.status === "error";
  const output: string = result?.output ?? "";
  // An edit's summary is often only the path its change already names.
  const input: string = changes.some((change) => change.path === call?.summary) ? "" : (call?.summary ?? "");
  const truncated: boolean = result?.truncated === true;
  // Whether a notice above already says what was cut.
  const explained: boolean =
    (input !== "" && serverCut(input, call?.truncated)) ||
    serverCut(output, truncated) ||
    (truncated && changes.some((change) => !isBinary(change) && (change.diff ? serverCut(change.diff, true) : change.change !== "add")));
  return (
    <div className="flex min-w-0 flex-col gap-[6px]">
      {failed && <p className="font-[650] text-diff-removed [overflow-wrap:anywhere]">{output ? `Failed: ${errorLine(output)}` : "Failed"}</p>}
      {input !== "" && <Text name={call?.tool === "command" ? "Command" : "Input"} value={input} cut={call?.truncated} full={full} />}
      {failed && result?.exitCode !== undefined && <p>{`Exit code ${result.exitCode}`}</p>}
      {output !== "" && <Text name="Output" value={output} cut={truncated} full={full} />}
      {changes.map((change, index) => (
        <Change key={index} change={change} cut={truncated} full={full} />
      ))}
      {(call?.truncated || truncated) && !explained && note("The source was cut. Its limit is not recorded.")}
    </div>
  );
}

// Memoized: every streamed event redraws the thread, and an open row would read its whole diffs again.
export const Tool = memo(function Tool({ call, result }: ToolProps): ReactElement {
  const [open, setOpen] = useState(false);
  const [full, setFull] = useState(false);
  const label: string = (call?.tool && LABELS[call.tool]) ?? call?.name ?? "Result";
  const changes: ConversationFileChange[] = result?.changes ?? [];
  const paths: string | undefined =
    changes.length === 0 ? undefined : `${changes[0].path}${changes.length > 1 ? ` +${changes.length - 1} more` : ""}`;
  const failed: string = result?.status === "error" ? "font-[650] text-diff-removed" : "";
  const recorded: boolean = Boolean(call?.summary || result?.output || changes.length > 0 || result?.status === "error");
  const more: string = `View full ${changes.length > 0 ? "diff" : result?.output ? "output" : "input"}`;
  return (
    <details className="text-[13px]" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className={SUMMARY}>
        <span className="flex-none font-[650]">{label}</span>
        <span className="min-w-0 flex-1 truncate">{call?.summary?.slice(0, 200) || paths}</span>
        {result?.exitCode !== undefined && <span className={`flex-none ${failed}`}>{`exit ${result.exitCode}`}</span>}
        {result && <span className={`flex-none ${failed}`}>{STATUS_WORD[result.status]}</span>}
      </summary>
      {open &&
        (recorded ? (
          <>
            <div role="group" aria-label={`${label} detail`} tabIndex={0} className="max-h-[140px] overflow-y-auto overscroll-contain px-[10px] py-[10px]">
              <Detail call={call} result={result} />
            </div>
            <button
              type="button"
              aria-label={`${more}: ${label}`}
              onClick={(event) => {
                // Safari does not focus a clicked button, and the dialog gives the focus back to what had it.
                event.currentTarget.focus();
                setFull(true);
              }}
              className="min-h-[24px] rounded-sm px-[10px] text-[13px] font-[650] text-txt-secondary"
            >
              {more} <span aria-hidden="true">↗</span>
            </button>
          </>
        ) : (
          note("No detail recorded.")
        ))}
      {full && (
        <Modal title={label} widthClassName="w-[min(940px,94vw)]" onClose={() => setFull(false)}>
          <div role="group" aria-label={`Full ${label}`} tabIndex={0} className="max-h-[72dvh] overflow-y-auto overscroll-contain">
            <Detail call={call} result={result} full />
          </div>
        </Modal>
      )}
    </details>
  );
});
