import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import type { ChildState, Instance } from "../types";
import { prEventsBadgeText, prEventsBadgeTitle } from "../prEvents";
import { worktreeLabel } from "../worktreeLabel";
import { StatusLabel } from "./primitives";

const PROVIDER_LABELS = {
  claude: "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  gemini: "Gemini",
  custom: "Custom",
} as const;

const LONG_PRESS_MS = 450;
const LONG_PRESS_MOVE_TOLERANCE_PX = 10;

// The V4 "network" and "terminal" icons.
export const NETWORK_ICON = (
  <>
    <rect x="9" y="3" width="6" height="5" rx="1" />
    <rect x="3" y="16" width="6" height="5" rx="1" />
    <rect x="15" y="16" width="6" height="5" rx="1" />
    <path d="M12 8v4M6 16v-4h12v4" />
  </>
);
export const WHEEL_ICON = (
  <>
    <circle cx="12" cy="12" r="9" />
    <circle cx="12" cy="12" r="2.5" />
    <path d="M12 3v6.5M4.2 16.5l5.6-3.2M19.8 16.5l-5.6-3.2" />
  </>
);
export const SCREEN_ICON = (
  <>
    <rect x="3" y="4" width="18" height="12" rx="2" />
    <path d="M8 20h8M12 16v4" />
  </>
);

// A leading ticket key is never cut: it is shown apart from the rest of the name.
export function splitKey(name: string): [key: string, rest: string] {
  const key: string = /^[A-Z][A-Z0-9]*-\d+/.exec(name)?.[0] ?? "";
  return [key, name.slice(key.length)];
}

// Around a StatusLabel that gives way to the key: the word is cut, the icon stays in line.
export const FITTED_STATE: string =
  "min-w-0 [&>span]:block [&>span]:truncate [&>span>svg]:mr-[5px] [&>span>svg]:inline-block [&>span>svg]:align-[-2px]";

export const TERMINAL_ICON = (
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
  agentState?: ChildState;
  // Replaces the "provider · repo" line (the orchestrator's child summary).
  subtitle?: string;
  prEventsPending?: number;
  prEventsProvider?: "gitlab";
  onOpen: () => void;
  onLongPress: () => void;
}

export function InstanceCard({ instance, agentState, subtitle, prEventsPending, prEventsProvider, onOpen, onLongPress }: InstanceCardProps) {
  // A worktree's own folder is named after the session, so the source repo is the useful name.
  const repo: string = worktreeLabel(instance)?.sourceName ?? instance.locationPath.split("/").filter(Boolean).pop() ?? instance.locationPath;
  const prBadge: string | null = prEventsBadgeText(prEventsPending);
  const [key, rest] = splitKey(instance.label);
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
      {/* With a key, never narrower than it. */}
      <span className={`flex-1 ${key === "" ? "min-w-0" : "min-w-min"}`}>
        <strong className="block text-[15px] font-bold [overflow-wrap:anywhere]">
          {key !== "" && (
            <span data-ticket-key className="whitespace-nowrap">
              {key}
            </span>
          )}
          {rest}
        </strong>
        <small className="mt-[5px] block text-[12px] text-txt-secondary [overflow-wrap:anywhere]">
          {subtitle ?? `${PROVIDER_LABELS[instance.provider]} · ${repo}`}
        </small>
      </span>
      {prBadge !== null && (
        <span title={prEventsBadgeTitle(prEventsProvider)} className="shrink-0 rounded-sm border border-accent-border px-[5px] py-[1px] text-[10px] font-semibold text-txt-secondary">
          PR {prBadge}
        </span>
      )}
      {agentState !== undefined && (
        <span className={FITTED_STATE}>
          <StatusLabel kind={agentState} instanceId={instance.id} />
        </span>
      )}
      <LineIcon>
        <path d="m9 6 6 6-6 6" />
      </LineIcon>
    </button>
  );
}
