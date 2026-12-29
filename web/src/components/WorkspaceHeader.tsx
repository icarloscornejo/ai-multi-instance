import type { ReactNode } from "react";
import type { StatusKind } from "../agentState";
import { StatusLabel } from "./primitives";

interface WorkspaceHeaderProps {
  label: string;
  // Lets the state word name the session's orchestrator.
  instanceId?: string;
  state?: StatusKind;
  tabs: ReactNode;
  // The text size buttons of the open tab.
  textSize?: ReactNode;
  detailsOpen: boolean;
  onToggleDetails: () => void;
}

// The one top bar of the desktop. It spans the session and the Details panel, so its center
// stays put when the panel opens.
export function WorkspaceHeader({ label, instanceId, state, tabs, textSize, detailsOpen, onToggleDetails }: WorkspaceHeaderProps) {
  return (
    <header className="@container col-span-2 col-start-2 row-start-1 h-[48px] min-w-0 shrink-0 border-b border-line bg-panel">
      {/* Equal side tracks keep the middle in the middle. A narrow bar gives that up to fit.
          From 900 px they are wider, to hold the name of the text size. */}
      <div className="grid h-full grid-cols-[minmax(200px,1fr)_minmax(0,auto)_minmax(200px,1fr)] items-stretch gap-[10px] px-[12px] @max-[640px]:grid-cols-[auto_minmax(0,1fr)_auto] @min-[900px]:grid-cols-[minmax(280px,1fr)_minmax(0,auto)_minmax(280px,1fr)]">
        <div className="min-w-0">{tabs}</div>
        <div className="flex min-w-0 items-center justify-center gap-[10px] overflow-hidden">
          <span title={label} className="min-w-0 truncate text-[14px] font-[650] leading-[normal] text-txt-bright">
            {label}
          </span>
          {state !== undefined && (
            <span className="shrink-0">
              <StatusLabel kind={state} instanceId={instanceId} />
            </span>
          )}
        </div>
        <div className="flex items-center justify-end gap-[2px]">
          {textSize}
          <button
            type="button"
            aria-label="Details"
            title="Details"
            aria-expanded={detailsOpen}
            onClick={onToggleDetails}
            className="flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-sm border border-transparent bg-transparent text-txt-primary transition-colors hover:bg-soft"
          >
            <svg
              aria-hidden="true"
              className="shrink-0"
              width="17"
              height="17"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.65"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <path d="M15 4v16" />
            </svg>
          </button>
        </div>
      </div>
    </header>
  );
}
