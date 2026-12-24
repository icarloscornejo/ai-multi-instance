import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { formatWaited, type Need } from "../needsYou";
import type { SessionData } from "../types";
import { Button, StatusLabel } from "./primitives";

const ROW_POLL_MS = 5_000;

export function needReason(kind: Need["kind"], data: SessionData | undefined, lines: string[]): string {
  if (kind === "stalled") return "Idle threshold exceeded · session still active";
  return data?.snapshot?.question?.text ?? lines.slice(-2).join(" · ");
}

// What a row says besides its name: the external snapshot, plus the terminal tail when a
// waiting session has no external question.
function useRowData(instanceId: string, kind: Need["kind"]): { data: SessionData | undefined; lines: string[] } {
  const [row, setRow] = useState<{ data: SessionData | undefined; lines: string[] }>({ data: undefined, lines: [] });

  useEffect(() => {
    let cancelled: boolean = false;
    const refresh = async (): Promise<void> => {
      if (document.hidden) return;
      // A blip keeps what was last read; the next tick tries again.
      const data: SessionData | undefined = await api
        .getSessionData(instanceId, AbortSignal.timeout(ROW_POLL_MS))
        .catch(() => undefined);
      const tail: { lines: string[] } | undefined =
        kind !== "stalled" && data?.snapshot?.question === undefined
          ? await api.getTerminalTail(instanceId, AbortSignal.timeout(ROW_POLL_MS)).catch(() => undefined)
          : undefined;
      if (!cancelled) setRow((previous) => ({ data: data ?? previous.data, lines: tail?.lines ?? previous.lines }));
    };
    void refresh();
    const intervalId: number = window.setInterval(() => void refresh(), ROW_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [instanceId, kind]);

  return row;
}

function ChevronIcon() {
  // Inline on the text baseline, as in the V4: that is what makes these buttons 38px tall.
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="inline h-[17px] w-[17px] align-baseline"
    >
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

// A possible wait keeps the color of waiting, broken: it is not confirmed.
const BARS: Record<Need["kind"], string> = {
  waiting: "bg-diff-removed",
  possible: "border-l-[3px] border-dashed border-diff-removed",
  stalled: "bg-diff-removed",
};

function NeedRow({ need, onOpen }: { need: Need; onOpen: (instanceId: string) => void }) {
  const { instance, parent, parentName, kind, since } = need;
  const { data, lines } = useRowData(instance.id, kind);
  const reason: string = needReason(kind, data, lines);
  // It dates the question, so only with one on screen.
  const staleSince: string | null | undefined = data?.snapshot?.question && data.stale ? data.updatedAt : undefined;

  return (
    <li className="grid grid-cols-[4px_minmax(0,1fr)_auto] items-center gap-[12px] border-line p-[12px_13px_12px_0] max-md:grid-cols-[3px_minmax(0,1fr)] max-md:gap-[9px] max-md:p-[11px_11px_11px_0] [&+li]:border-t">
      <div
        aria-hidden="true"
        className={`h-full min-h-[44px] w-[3px] rounded-r-[3px] ${BARS[kind]}`}
      />
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-[9px]">
          <strong className="text-txt-bright">{instance.tag?.label ?? instance.label}</strong>
          <StatusLabel kind={need.state} />
          <span className="text-[12px] text-txt-secondary">{parent?.label ?? parentName ?? "Standalone"}</span>
        </div>
        {reason !== "" && <p className="mt-[5px] leading-[1.45] text-txt-primary [overflow-wrap:anywhere]">{reason}</p>}
        {staleSince && (
          <small className="text-[12px] text-txt-secondary">
            Question updated{" "}
            {Math.max(0, Math.floor((Date.now() - Date.parse(staleSince)) / 60_000))}m ago
          </small>
        )}
      </div>
      <div className="flex items-center gap-[8px] max-md:col-start-2 max-md:justify-between">
        <span className="whitespace-nowrap font-mono text-[11px] tabular-nums text-txt-secondary">
          {formatWaited(since, Date.now())} {kind === "possible" ? "possibly waiting" : kind}
        </span>
        <Button variant={kind === "waiting" ? "primary" : "secondary"} className="max-md:min-h-[42px]" onClick={() => onOpen(instance.id)}>
          {kind === "waiting" ? "Respond" : "Inspect"} <ChevronIcon />
        </Button>
      </div>
    </li>
  );
}

// Every session that needs the person, oldest need first.
export function NeedsYou({ needs, onOpen, onClose }: { needs: Need[]; onOpen: (instanceId: string) => void; onClose: () => void }) {
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Takes the keyboard away from the terminal this view covers.
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  return (
    <section
      aria-label="Needs you"
      // On the view itself, so Escape in a modal or a rail rename never closes it.
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
      className="h-full overflow-y-auto bg-app text-[13px] leading-[normal] text-txt-primary"
    >
      <div className="mx-auto flex max-w-[1450px] flex-col gap-[25px] p-[28px_28px_36px] max-[1150px]:p-[24px_22px] max-md:gap-[22px] max-md:p-[19px_14px_28px]">
        <div className="flex items-start gap-[14px]">
          <div className="min-w-0 flex-1">
            <div className="text-[10px] font-bold uppercase tracking-[.09em] text-txt-secondary">Workspace / Inbox</div>
            {/* An h2: the app already has its one h1. */}
            <h2
              ref={headingRef}
              tabIndex={-1}
              className="mt-[7px] text-[29px] font-[650] leading-[1.15] tracking-[-.045em] text-txt-bright outline-none max-md:text-[26px]"
            >
              Needs you
            </h2>
            <p className="mt-[7px] text-[12px] text-txt-secondary">Every session that needs your input, oldest first.</p>
          </div>
        </div>
        <div>
          <h3 className="mb-[11px] text-[16px] font-[650] tracking-[-.02em] text-txt-bright">
            Your turn and stalled <span className="text-[11px] tabular-nums text-txt-secondary">{needs.length}</span>
          </h3>
          {needs.length === 0 ? (
            <p className="rounded-[13px] border border-dashed border-line2 p-[35px_18px] text-center leading-[1.6] text-txt-secondary">
              You’re all caught up. No sessions need attention.
            </p>
          ) : (
            <NeedList needs={needs} onOpen={onOpen} />
          )}
        </div>
      </div>
    </section>
  );
}

// The rows of the inbox.
export function NeedList({ needs, onOpen }: { needs: Need[]; onOpen: (instanceId: string) => void }) {
  return (
    <ul className="overflow-hidden rounded-[13px] border border-line bg-surface text-[13px] leading-[normal]">
      {needs.map((need) => (
        <NeedRow key={need.instance.id} need={need} onOpen={onOpen} />
      ))}
    </ul>
  );
}
