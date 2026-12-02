import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { formatWaited, type Need } from "../needsYou";
import { Button, StatusLabel } from "./primitives";

const TAIL_POLL_MS = 5_000;

function TerminalTail({ instanceId }: { instanceId: string }) {
  const [lines, setLines] = useState<string[]>([]);

  useEffect(() => {
    let cancelled: boolean = false;
    const refresh = (): void => {
      if (document.hidden) return;
      api
        .getTerminalTail(instanceId, AbortSignal.timeout(TAIL_POLL_MS))
        .then((tail) => {
          if (!cancelled) setLines(tail.lines);
        })
        // A blip keeps the last lines; the next tick tries again.
        .catch(() => undefined);
    };
    refresh();
    const intervalId: number = window.setInterval(refresh, TAIL_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [instanceId]);

  if (lines.length === 0) return null;
  return (
    <pre className="mt-[6px] overflow-hidden whitespace-pre-wrap break-words font-mono text-[11px] leading-[1.5] text-txt-secondary">
      {lines.join("\n")}
    </pre>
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
      className="h-full overflow-y-auto bg-app p-[20px_16px]"
    >
      <div className="mx-auto flex max-w-[860px] flex-col gap-[14px]">
        <div className="flex items-center gap-[12px]">
          <div className="min-w-0 flex-1">
            <h2 ref={headingRef} tabIndex={-1} className="text-[22px] font-bold tracking-[-.02em] text-txt-bright outline-none">
              Needs you
            </h2>
            <p className="text-[13px] text-txt-secondary">Every session that needs your input, oldest first.</p>
          </div>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
        </div>
        {needs.length === 0 ? (
          <p className="rounded-lg border border-line bg-surface p-[20px] text-center text-[13px] text-txt-secondary">
            No sessions need you.
          </p>
        ) : (
          <NeedList needs={needs} onOpen={onOpen} />
        )}
      </div>
    </section>
  );
}

// Shared by the global inbox and an orchestrator's board.
export function NeedList({ needs, onOpen }: { needs: Need[]; onOpen: (instanceId: string) => void }) {
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface">
      {needs.map(({ instance, parent, kind, since }) => (
        <li key={instance.id} className="flex flex-col gap-[10px] p-[12px_13px] sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-[9px] text-[13px]">
              <strong className="text-txt-bright">{instance.tag?.label ?? instance.label}</strong>
              <StatusLabel kind={kind} showDot />
              {parent !== undefined && <span className="text-txt-secondary">{parent.label}</span>}
            </div>
            <TerminalTail instanceId={instance.id} />
          </div>
          <div className="flex shrink-0 items-center justify-between gap-[10px]">
            <span className="font-mono text-[11px] text-txt-secondary">
              {formatWaited(since, Date.now())} {kind}
            </span>
            <Button variant={kind === "waiting" ? "primary" : "secondary"} onClick={() => onOpen(instance.id)}>
              {kind === "waiting" ? "Respond" : "Inspect"}
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}
