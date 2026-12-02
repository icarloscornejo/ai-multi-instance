import type { AgentState } from "../types";
import { SegmentedControl } from "./primitives";

interface WorkspaceHeaderProps {
  label: string;
  // The V4 header shows no state word; App still passes it.
  agentState: AgentState | undefined;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  // Only orchestrators have a board to switch to.
  view?: WorkspaceView;
  onViewChange?: (view: WorkspaceView) => void;
}

export type WorkspaceView = "terminal" | "board";

export function ViewSwitch({ view, onViewChange }: { view: WorkspaceView; onViewChange: (view: WorkspaceView) => void }) {
  return (
    // On mobile the V4 switch spans the width with taller buttons.
    <div className="max-md:w-full max-md:[&>*]:flex max-md:[&>*]:w-full [&_button]:min-w-[60px] max-md:[&_button]:min-h-[35px] max-md:[&_button]:flex-1">
      <SegmentedControl
        label="View"
        options={[{ value: "terminal", label: "Terminal" }, { value: "board", label: "Board" }]}
        value={view}
        onChange={onViewChange}
      />
    </div>
  );
}

export function WorkspaceHeader({ label, inspectorOpen, onToggleInspector, view, onViewChange }: WorkspaceHeaderProps) {
  return (
    <header className="flex h-[58px] shrink-0 items-center gap-[12px] border-b border-line bg-panel px-[20px]">
      <span title={label} className="min-w-0 truncate text-[14px] font-[650] leading-[normal] text-txt-bright">
        {label}
      </span>
      {view !== undefined && onViewChange !== undefined && <ViewSwitch view={view} onViewChange={onViewChange} />}
      <div className="flex-1" />
      <button
        type="button"
        aria-label="Inspector"
        title="Inspector"
        aria-expanded={inspectorOpen}
        onClick={onToggleInspector}
        className="flex h-[38px] w-[41px] shrink-0 items-center justify-center rounded-sm border border-transparent bg-transparent px-[11px] py-[8px] text-[13px] font-normal leading-[normal] text-txt-primary transition-colors hover:bg-soft"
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
    </header>
  );
}
