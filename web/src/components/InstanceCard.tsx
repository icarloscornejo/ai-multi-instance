import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { api } from "../api";
import type { AgentState, Instance } from "../types";
import { agentStateLabel, agentStateTone } from "../agentState";
import { usageLine } from "../liveStatusFormatting";
import { prEventsBadgeText, prEventsBadgeTitle } from "../prEvents";
import { worktreeLabel } from "../worktreeLabel";

const PROVIDER_LABELS = {
  claude: "Claude",
  codex: "Codex",
  cursor: "Cursor",
  custom: "Custom",
} as const;

const LONG_PRESS_MS = 450;
const LONG_PRESS_MOVE_TOLERANCE_PX = 10;

interface InstanceCardProps {
  instance: Instance;
  agentState?: AgentState;
  prEventsPending?: number;
  prEventsProvider?: "gitlab";
  onOpen: () => void;
  onLongPress: () => void;
}

export function InstanceCard({ instance, agentState, prEventsPending, prEventsProvider, onOpen, onLongPress }: InstanceCardProps) {
  const worktreeInfo = worktreeLabel(instance);
  const prBadge: string | null = prEventsBadgeText(prEventsPending);
  const [branch, setBranch] = useState<string | null>(null);
  const [usage, setUsage] = useState<string | null>(null);
  const pressTimerRef = useRef<number | null>(null);
  const pressStartRef = useRef<{ x: number; y: number } | null>(null);
  const longPressFiredRef = useRef<boolean>(false);

  // One-shot lookups, not polled: the card just needs the branch and the usage at a glance
  // (live status lives in the settings sheet). Independent on purpose: a failed usage lookup
  // must not take the branch with it, and the branch keeps coming from the pane's own git.
  useEffect(() => {
    let cancelled: boolean = false;
    api
      .getInstanceGit(instance.id)
      .then((result) => {
        if (!cancelled) {
          setBranch(result.branch ?? null);
        }
      })
      .catch(() => undefined);
    api
      .getInstanceLiveStatus(instance.id)
      .then((result) => {
        if (!cancelled) {
          setUsage(usageLine(result));
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [instance.id]);

  const clearPressTimer = (): void => {
    if (pressTimerRef.current !== null) {
      window.clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
    }
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    pressStartRef.current = { x: event.clientX, y: event.clientY };
    longPressFiredRef.current = false;
    pressTimerRef.current = window.setTimeout(() => {
      longPressFiredRef.current = true;
      onLongPress();
    }, LONG_PRESS_MS);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const start = pressStartRef.current;
    if (start === null) {
      return;
    }
    const distance: number = Math.hypot(event.clientX - start.x, event.clientY - start.y);
    if (distance > LONG_PRESS_MOVE_TOLERANCE_PX) {
      clearPressTimer();
    }
  };

  return (
    <button
      type="button"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={clearPressTimer}
      onPointerLeave={clearPressTimer}
      onClick={() => {
        if (longPressFiredRef.current) {
          longPressFiredRef.current = false;
          return;
        }
        onOpen();
      }}
      className="flex min-h-[74px] w-full items-center gap-[10px] rounded-[13px] border border-border bg-surface px-[13px] py-[13px] text-left active:bg-raised"
    >
      <div className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-semibold tracking-[-.015em] text-txt-bright">{instance.label}</span>
        <div className="mt-[5px] flex flex-col gap-[3px]">
          {branch !== null && <span className="truncate font-mono text-[11px] text-txt-secondary">{branch}</span>}
          <span className="truncate text-[11px] text-txt-secondary">
            {usage !== null && <span className="font-mono">{usage} · </span>}
            {PROVIDER_LABELS[instance.provider]}
            {instance.model !== null ? ` · ${instance.model}` : ""}
            {instance.effort !== null ? ` · ${instance.effort}` : ""}
          </span>
          {worktreeInfo !== null && <span className="truncate text-[11px] text-txt-secondary">Worktree of {worktreeInfo.sourceName}</span>}
        </div>
      </div>
      {prBadge !== null && (
        <span title={prEventsBadgeTitle(prEventsProvider)} className="shrink-0 rounded-sm border border-accent-border px-[5px] py-[1px] text-[10px] font-semibold text-txt-secondary">
          PR {prBadge}
        </span>
      )}
      {agentState !== undefined && (
        <span className={`shrink-0 text-[11px] font-semibold ${agentStateTone(agentState)}`}>{agentStateLabel(agentState)}</span>
      )}
      <svg
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="shrink-0 text-txt-dim"
      >
        <path d="m9 6 6 6-6 6" />
      </svg>
    </button>
  );
}
