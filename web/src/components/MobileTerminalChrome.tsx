import { useEffect, useState, type ReactNode } from "react";
import { api } from "../api";
import { useLiveStatus } from "../hooks/useLiveStatus";
import type { AgentState, AgentStatesResponse, ChildState,Instance, PrEventsResponse, UpdateInstancePayload } from "../types";
import { Modal } from "./Modal";
import { shownState } from "../agentState";
import { StatusLabel } from "./primitives";
import { InspectorContent } from "./Sidebar";
import { ViewSwitch, type WorkspaceView } from "./WorkspaceHeader";

interface MobileTerminalChromeProps {
  instance: Instance;
  instances: Instance[];
  onBack: () => void;
  // Only orchestrators have a board to switch to.
  view?: WorkspaceView;
  onViewChange: (view: WorkspaceView) => void;
  onUpdate: (instanceId: string, payload: UpdateInstancePayload) => void;
  onCloseRequest: (instance: Instance) => void;
  agentState: AgentState | undefined;
  restartPending: boolean;
  onRestartRequest: (instance: Instance) => void;
  prEventsInfo?: PrEventsResponse[string];
  needCount: number;
  onNeedsClick: () => void;
  onSettingsClick: () => void;
  onSwitch: () => void;
  onActions: () => void;
}

// V4's .topbar ghost button at phone width.
function HeaderButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="flex min-h-[40px] shrink-0 items-center justify-center rounded-sm border border-transparent bg-transparent px-[11px] py-[8px] text-[13px] leading-[normal] text-txt-primary hover:bg-soft pointer-coarse:min-h-[44px] pointer-coarse:min-w-[40px]"
    >
      {children}
    </button>
  );
}

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      className="h-[17px] w-[17px] shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

// Mounted only while open, so the inspector's polling stops with it.
function DetailsDialog({
  onClose,
  ...inspector
}: Omit<Parameters<typeof InspectorContent>[0], "liveStatus" | "gitBranch"> & { onClose: () => void }) {
  const { liveStatus, gitBranch } = useLiveStatus(inspector.instance.id, true);
  return (
    <Modal title="Details" onClose={onClose}>
      <InspectorContent {...inspector} liveStatus={liveStatus} gitBranch={gitBranch} showHeading={false} />
    </Modal>
  );
}

export function SwitcherDialog({
  instances,
  currentId,
  onSelect,
  onNewInstance,
  onClose,
}: {
  instances: Instance[];
  currentId: string;
  onSelect: (instanceId: string) => void;
  onNewInstance: () => void;
  onClose: () => void;
}) {
  const [states, setStates] = useState<AgentStatesResponse>({});

  useEffect(() => {
    // Without states the rows still switch, so a failed read only leaves them unlabeled.
    api
      .getAgentStates()
      .then(setStates)
      .catch((error: Error) => console.error("Could not read the session states:", error.message));
  }, []);

  const rowClassName: string =
    "flex min-h-[37px] w-full shrink-0 items-center gap-[8px] rounded-sm border border-transparent px-[9px] py-[7px] text-left text-[13px] leading-[normal] text-txt-primary hover:bg-soft";

  return (
    <Modal title="Switch instance" onClose={onClose}>
      {instances.map((candidate) => {
        const state: ChildState | undefined = shownState(states[candidate.id]);
        return (
          <button
            key={candidate.id}
            type="button"
            aria-current={candidate.id === currentId ? "true" : undefined}
            onClick={() => {
              onClose();
              onSelect(candidate.id);
            }}
            className={rowClassName}
          >
            <span className="min-w-0 flex-1 truncate">{candidate.label}</span>
            {state !== undefined && <StatusLabel kind={state} instanceId={candidate.id} showDot />}
          </button>
        );
      })}
      <button
        type="button"
        onClick={() => {
          onClose();
          onNewInstance();
        }}
        className={rowClassName}
      >
        + New instance
      </button>
    </Modal>
  );
}

export function MobileTerminalChrome({
  instance,
  instances,
  onBack,
  view,
  onViewChange,
  onUpdate,
  onCloseRequest,
  agentState,
  restartPending,
  onRestartRequest,
  prEventsInfo,
  needCount,
  onNeedsClick,
  onSettingsClick,
  onSwitch,
  onActions,
}: MobileTerminalChromeProps) {
  const [detailsOpen, setDetailsOpen] = useState<boolean>(false);
  const activeChildren: number = instances.filter((candidate) => candidate.parentId === instance.id).length;
  const inspectorProps = {
    instance,
    onUpdate,
    onDeleteRequest: onCloseRequest,
    agentState,
    restartPending,
    onRestartRequest,
    prEventsInfo,
    activeChildren,
  };

  return (
    <>
      <header className="flex min-h-[58px] shrink-0 flex-wrap items-center gap-[6px] border-b border-line bg-panel px-[12px] py-[8px]">
        <HeaderButton label="Back" onClick={onBack}>
          <Icon>
            <path d="m15 6-6 6 6 6" />
          </Icon>
        </HeaderButton>
        <span className="min-w-0 flex-1 truncate text-[14px] font-[650] text-txt-bright">{instance.label}</span>
        <HeaderButton label={`Needs you, ${needCount} sessions`} onClick={onNeedsClick}>
          <Icon>
            <path d="M3 5h18v14H3zM3 13h5l2 3h4l2-3h5" />
          </Icon>
          {needCount}
        </HeaderButton>
        <HeaderButton label="Settings" onClick={onSettingsClick}>
          ⚙
        </HeaderButton>
        <HeaderButton label="Inspector" onClick={() => setDetailsOpen(true)}>
          <Icon>
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <path d="M15 4v16" />
          </Icon>
        </HeaderButton>
        <HeaderButton label="Switch instance" onClick={onSwitch}>
          <Icon>
            <rect x="3" y="4" width="18" height="6" rx="1.5" />
            <rect x="3" y="14" width="18" height="6" rx="1.5" />
          </Icon>
        </HeaderButton>
        <HeaderButton label="Session actions" onClick={onActions}>
          ⋯
        </HeaderButton>
        {view !== undefined &&<ViewSwitch view={view} onViewChange={onViewChange} />}
      </header>

      {detailsOpen && <DetailsDialog {...inspectorProps} onClose={() => setDetailsOpen(false)} />}
    </>
  );
}
