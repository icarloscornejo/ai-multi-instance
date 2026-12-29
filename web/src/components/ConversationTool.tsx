// One tool call of the thread, with its result. Everything shown comes from the events: no line, count,
// exit code or success is made up, and nothing here runs or sends anything.
import { memo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { MAX_TEXT, MAX_TOOL_RESULT_BYTES } from "../../../server/src/conversationContract";
import { COMMAND_OUTPUT } from "../../../server/src/slashCommands";
import type { Outcome } from "../conversationGroups";
import type { ConversationEvent, ConversationFileChange } from "../types";
import { CopyButton } from "./Markdown";
import { Modal } from "./Modal";

type Of<K extends ConversationEvent["kind"]> = Extract<ConversationEvent, { kind: K }>;

export interface ToolProps {
  call?: Of<"tool_call">;
  result?: Of<"tool_result">;
}

const LABELS = { read: "Read", search: "Search", edit: "Edit", command: "Command", unknown: undefined };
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

const ICONS = {
  check: "M5 12.5l4.5 4.5L19 7",
  circle: "M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0",
  run: "M20 12a8 8 0 1 1-8-8",
  read: "M6 3h8l4 4v14H6zM9 11h6M9 15h6",
  search: "M16 10.5a5.5 5.5 0 1 1-11 0 5.5 5.5 0 1 1 11 0M15 15l5 5",
  edit: "M5 19l1-4L16 5l3 3L9 18z",
  command: "M5 6l6 6-6 6M13 18h6",
  unknown: "M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0",
  agent: "M4 4h6v6H4zM14 14h6v6h-6zM7 10v7h7",
  plan: "M4 6l1.5 1.5L8 5M11 6h9M4 12l1.5 1.5L8 11M11 12h9M4 18h4M11 18h9",
  author: "M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6L5.6 18.4M8.6 3.7l6.8 16.6M15.4 3.7L8.6 20.3M3.7 8.6l16.6 6.8M20.3 8.6L3.7 15.4",
};
export type IconName = keyof typeof ICONS;

// `rail` marks the icon the timeline hangs on its line.
export function Icon({ name, size = 17, rail, className = "" }: { name: IconName; size?: number; rail?: boolean; className?: string }): ReactElement {
  return (
    <svg
      aria-hidden="true"
      data-rail={rail ? "" : undefined}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`flex-none ${className}`}
    >
      <path d={ICONS[name]} />
    </svg>
  );
}

export const Running = (): ReactElement => <Icon name="run" className="animate-spin text-status-info motion-reduce:animate-none" />;

const OUTCOME_WORD: Record<Exclude<Outcome, "success">, string> = { error: "Failed", unknown: "Unknown", open: "No result yet", running: "Running" };

export function OutcomeMark({ outcome }: { outcome: Outcome }): ReactElement {
  if (outcome === "success") {
    return (
      <span className="flex flex-none text-diff-added">
        <Icon name="check" />
        <span className="sr-only">Done</span>
      </span>
    );
  }
  return (
    <span className={`flex flex-none items-center gap-[6px] ${outcome === "error" ? "font-[650] text-diff-removed" : ""}`}>
      {OUTCOME_WORD[outcome]}
      {outcome === "running" && <Running />}
    </span>
  );
}

// The line that opens a row: tools, groups, plans and subagent blocks share it. It ends in a chevron.
export const SUMMARY: string =
  "flex min-h-[32px] w-full cursor-pointer list-none items-center gap-[8px] rounded-sm text-left text-txt-secondary hover:bg-soft max-md:min-h-[var(--convo-touch,44px)] [&::-webkit-details-marker]:hidden after:mx-[4px] after:size-[6px] after:flex-none after:rotate-45 after:border-r-[1.5px] after:border-t-[1.5px] after:content-[''] [[open]>&]:after:rotate-[135deg] aria-expanded:after:rotate-[135deg]";
export const ROW_FONT: string = "font-mono text-[13px] max-md:text-[12px]";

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

interface RowProps extends ToolProps {
  outcome: Outcome;
  open: boolean;
  rail: boolean;
  foldKey: string;
  // Also set true by a press on this row: its open group, or its way out of an earlier closure.
  pin?: string;
  onFold: (key: string, open: boolean, pin?: string) => void;
}

// Memoized: every streamed event redraws the thread, and an open row would read its whole diffs again.
export const Tool = memo(function Tool({ call, result, outcome, open, rail, foldKey, pin, onFold }: RowProps): ReactElement {
  // Where the full view is mounted: outside the row, which can fold by itself while the view is open.
  const [full, setFull] = useState<Element | null>(null);
  const label: string = (call?.tool && LABELS[call.tool]) ?? call?.name ?? "Result";
  const changes: ConversationFileChange[] = result?.changes ?? [];
  const paths: string | undefined =
    changes.length === 0 ? undefined : `${changes[0].path}${changes.length > 1 ? ` +${changes.length - 1} more` : ""}`;
  const failed: string = result?.status === "error" ? "font-[650] text-diff-removed" : "";
  const recorded: boolean = Boolean(call?.summary || result?.output || changes.length > 0 || result?.status === "error");
  const more: string = `View full ${changes.length > 0 ? "diff" : result?.output ? "output" : "input"}`;
  // An open row still at work stands out from the line it hangs on.
  const live: boolean = open && (outcome === "running" || outcome === "open");
  return (
    <details open={open} className={`text-[13px] ${live ? "rounded-r-sm border-l-2 border-status-info bg-panel px-[12px] pb-[8px]" : ""}`}>
      <summary
        className={`${SUMMARY} ${ROW_FONT}`}
        // Not onToggle: it also fires when the code opens a row, which is not the person's choice.
        onClick={(event) => {
          event.preventDefault();
          onFold(foldKey, !open, pin);
        }}
      >
        <Icon name={call?.tool ?? "unknown"} rail={rail && !live} />
        <span className="flex-none font-[650] text-txt-primary">{label}</span>
        <span className="min-w-0 flex-1 truncate">
          {call?.summary?.slice(0, 200) ||
            paths ||
            (call?.name === COMMAND_OUTPUT ? result?.output?.split("\n")[0].slice(0, 200) : undefined)}
        </span>
        {result?.exitCode !== undefined && <span className={`flex-none ${failed}`}>{`exit ${result.exitCode}`}</span>}
        <OutcomeMark outcome={outcome} />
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
                setFull(event.currentTarget.closest('[role="tabpanel"]') ?? document.body);
              }}
              className="min-h-[24px] rounded-sm px-[10px] text-[13px] font-[650] text-txt-secondary"
            >
              {more} <span aria-hidden="true">↗</span>
            </button>
          </>
        ) : (
          note("No detail recorded.")
        ))}
      {full &&
        createPortal(
          <Modal title={label} widthClassName="w-[min(940px,94vw)]" onClose={() => setFull(null)}>
            <div role="group" aria-label={`Full ${label}`} tabIndex={0} className="max-h-[72dvh] overflow-y-auto overscroll-contain">
              <Detail call={call} result={result} full />
            </div>
          </Modal>,
          full,
        )}
    </details>
  );
});
