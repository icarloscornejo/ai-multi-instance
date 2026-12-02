import { agentStateLabel, agentStateTone } from "../agentState";
import type { AgentState } from "../types";
import { Button } from "./primitives";

interface WorkspaceHeaderProps {
  label: string;
  agentState: AgentState | undefined;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
}

// The empty space between the state and the toggle is where the Terminal or Board switch goes
// once the board exists; nothing is rendered for it yet.
export function WorkspaceHeader({ label, agentState, inspectorOpen, onToggleInspector }: WorkspaceHeaderProps) {
  return (
    <header className="flex h-[58px] shrink-0 items-center gap-[12px] border-b border-line bg-panel px-[20px]">
      <span title={label} className="min-w-0 truncate text-[14px] font-semibold text-txt-bright">
        {label}
      </span>
      {agentState !== undefined && (
        // Idle and working use the secondary tone: the dim one fails AA on the panel.
        <span
          className={`shrink-0 text-[11px] font-semibold ${agentState === "waiting" ? agentStateTone(agentState) : "text-txt-secondary"}`}
        >
          {agentStateLabel(agentState)}
        </span>
      )}
      <div className="flex-1" />
      <Button aria-expanded={inspectorOpen} onClick={onToggleInspector}>
        {inspectorOpen ? "Hide inspector" : "Show inspector"}
      </Button>
    </header>
  );
}
