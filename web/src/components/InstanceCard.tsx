import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import type { AgentState, Instance } from "../types";
import { prEventsBadgeText, prEventsBadgeTitle } from "../prEvents";
import { worktreeLabel } from "../worktreeLabel";
import { StatusLabel } from "./primitives";

const PROVIDER_LABELS = {
  claude: "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  custom: "Custom",
} as const;

const LONG_PRESS_MS = 450;
const LONG_PRESS_MOVE_TOLERANCE_PX = 10;

// The V4 "network" and "terminal" icons.
const NETWORK_ICON = (
  <>
    <rect x="9" y="3" width="6" height="5" rx="1" />
    <rect x="3" y="16" width="6" height="5" rx="1" />
    <rect x="15" y="16" width="6" height="5" rx="1" />
    <path d="M12 8v4M6 16v-4h12v4" />
  </>
);
const TERMINAL_ICON = (
  <>
    <rect x="3" y="4" width="18" height="16" rx="3" />
    <path d="m7 9 3 3-3 3m6 0h4" />
  </>
);

export function LineIcon({ children }: { children: React.ReactNode }) {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      {children}
    </svg>
  );
}

interface InstanceCardProps {
  instance: Instance;
  agentState?: AgentState;
  // Idle past its orchestrator's threshold: shown instead of the hook's state.
  stalled?: boolean;
  // Replaces the "provider · repo" line (the orchestrator's child summary).
  subtitle?: string;
  prEventsPending?: number;
  prEventsProvider?: "gitlab";
  onOpen: () => void;
  onLongPress: () => void;
}

export function InstanceCard({ instance, agentState, stalled,subtitle, prEventsPending, prEventsProvider, onOpen, onLongPress }: InstanceCardProps) {
  // A worktree's own folder is named after the session, so the source repo is the useful name.
  const repo: string = worktreeLabel(instance)?.sourceName ?? instance.locationPath.split("/").filter(Boolean).pop() ?? instance.locationPath;
  const prBadge: string | null = prEventsBadgeText(prEventsPending);
  const pressTimerRef = useRef<number | null>(null);
  const pressStartRef = useRef<{ x: number; y: number } | null>(null);
  const longPressFiredRef = useRef<boolean>(false);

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
      className="flex min-h-[74px] w-full items-center gap-[12px] rounded-[13px] border border-border bg-surface px-[13px] py-[16px] text-left leading-[normal] text-txt-primary active:bg-raised"
    >
      <LineIcon>{instance.orchestrator === undefined ? TERMINAL_ICON : NETWORK_ICON}</LineIcon>
      <span className="min-w-0 flex-1">
        <strong className="block text-[15px] font-bold [overflow-wrap:anywhere]">{instance.label}</strong>
        <small className="mt-[5px] block text-[12px] text-txt-secondary [overflow-wrap:anywhere]">
          {subtitle ?? `${PROVIDER_LABELS[instance.provider]} · ${repo}`}
        </small>
      </span>
      {prBadge !== null && (
        <span title={prEventsBadgeTitle(prEventsProvider)} className="shrink-0 rounded-sm border border-accent-border px-[5px] py-[1px] text-[10px] font-semibold text-txt-secondary">
          PR {prBadge}
        </span>
      )}
      {(stalled || agentState !== undefined) && <StatusLabel kind={stalled ? "stalled" : agentState!} showDot />}
      <LineIcon>
        <path d="m9 6 6 6-6 6" />
      </LineIcon>
    </button>
  );
}
