import { useContext, useEffect, useState, type ReactNode } from "react";
import { api } from "../api";
import { useLiveStatus } from "../hooks/useLiveStatus";
import { restartBlockReason } from "../restartAction";
import type { AgentState, AgentStatesResponse, Instance, PrEventsResponse, UpdateInstancePayload } from "../types";
import { errorTextClassName } from "../ui";
import { ActionSheet, type ActionSheetAction } from "./ActionSheet";
import { SendInputContext } from "./ExternalData";
import { InstanceSettingsSheet } from "./InstanceSettingsSheet";
import { Modal } from "./Modal";
import { SESSION_ACTIONS_EVENT, SESSION_SWITCHER_EVENT } from "./MobileKeyBar";
import { Button, StatusLabel } from "./primitives";
import { InspectorContent } from "./Sidebar";

interface MobileTerminalChromeProps {
  instance: Instance;
  instances: Instance[];
  onBack: () => void;
  onSelectInstance: (instanceId: string) => void;
  onNewInstance: () => void;
  onUpdate: (instanceId: string, payload: UpdateInstancePayload) => void;
  onCloseRequest: (instance: Instance) => void;
  agentState: AgentState | undefined;
  restartPending: boolean;
  onRestartRequest: (instance: Instance) => void;
  prEventsInfo?: PrEventsResponse[string];
  needCount: number;
  onNeedsClick: () => void;
  onSettingsClick: () => void;
}

// V4's .topbar ghost button at phone width.
function HeaderButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="flex min-h-[40px] shrink-0 items-center justify-center rounded-sm border border-transparent bg-transparent px-[11px] py-[8px] text-[13px] leading-[normal] text-txt-primary hover:bg-soft"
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

function SwitcherDialog({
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
        const state: AgentState | undefined = states[candidate.id]?.state;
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
            {state !== undefined && <StatusLabel kind={state} showDot />}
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

function DetachDialog({ instance, onClose }: { instance: Instance; onClose: () => void }) {
  const [detaching, setDetaching] = useState<boolean>(false);
  const [detachError, setDetachError] = useState<string | null>(null);

  // The instance list's own refresh picks the change up.
  const detach = (): void => {
    setDetaching(true);
    api
      .detachInstance(instance.id)
      .then(onClose)
      .catch((error: Error) => {
        setDetachError(error.message);
        setDetaching(false);
      });
  };

  return (
    <Modal
      title="Detach session"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Keep linked
          </Button>
          <Button variant="primary" disabled={detaching} onClick={detach}>
            Detach
          </Button>
        </>
      }
    >
      <p className="text-[12.5px] leading-[1.5] text-txt-body">
        <strong className="text-txt-bright">{instance.label}</strong> keeps running as a normal instance. Its orchestrator no
        longer manages it.
      </p>
      {detachError !== null && <div className={errorTextClassName}>{detachError}</div>}
    </Modal>
  );
}

type OpenDialog = "switcher" | "actions" | "settings" | "details" | "detach" | null;

export function MobileTerminalChrome({
  instance,
  instances,
  onBack,
  onSelectInstance,
  onNewInstance,
  onUpdate,
  onCloseRequest,
  agentState,
  restartPending,
  onRestartRequest,
  prEventsInfo,
  needCount,
  onNeedsClick,
  onSettingsClick,
}: MobileTerminalChromeProps) {
  const [openDialog, setOpenDialog] = useState<OpenDialog>(null);
  const sendInput = useContext(SendInputContext);
  const close = (): void => setOpenDialog(null);

  useEffect(() => {
    const openSwitcher = (): void => setOpenDialog("switcher");
    const openActions = (): void => setOpenDialog("actions");
    window.addEventListener(SESSION_SWITCHER_EVENT, openSwitcher);
    window.addEventListener(SESSION_ACTIONS_EVENT, openActions);
    return () => {
      window.removeEventListener(SESSION_SWITCHER_EVENT, openSwitcher);
      window.removeEventListener(SESSION_ACTIONS_EVENT, openActions);
    };
  }, []);

  const restartBlocked: string | null = restartBlockReason(agentState, restartPending, instance.provider);
  const activeChildren: number = instances.filter((candidate) => candidate.parentId === instance.id).length;
  const isChild: boolean = instance.parentId !== undefined;
  const actions: ActionSheetAction[] = [
    { label: "Send Ctrl+C", onSelect: () => void sendInput(instance.id, "\x03") },
    {
      label: "Restart",
      disabled: restartBlocked !== null,
      title: restartBlocked ?? undefined,
      onSelect: () => onRestartRequest(instance),
    },
    { label: "Instance settings", onSelect: () => setOpenDialog("settings") },
    ...(isChild ? [{ label: "Detach from orchestrator", onSelect: () => setOpenDialog("detach") }] : []),
    { label: isChild ? "Cancel session" : "Close instance", danger: true, onSelect: () => onCloseRequest(instance) },
  ];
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
      <header className="flex min-h-[58px] shrink-0 items-center gap-[6px] border-b border-line bg-panel px-[12px] py-[8px]">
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
        <HeaderButton label="Inspector" onClick={() => setOpenDialog("details")}>
          <Icon>
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <path d="M15 4v16" />
          </Icon>
        </HeaderButton>
      </header>

      {openDialog === "switcher" && (
        <SwitcherDialog
          instances={instances}
          currentId={instance.id}
          onSelect={onSelectInstance}
          onNewInstance={onNewInstance}
          onClose={close}
        />
      )}

      {openDialog === "actions" && (
        // Only its own close: an action may already have opened the next dialog.
        <ActionSheet
          title="Session actions"
          actions={actions}
          onClose={() => setOpenDialog((current) => (current === "actions" ? null : current))}
        />
      )}

      {openDialog === "details" && <DetailsDialog {...inspectorProps} onClose={close} />}

      {openDialog === "detach" && <DetachDialog instance={instance} onClose={close} />}

      {openDialog === "settings" && <InstanceSettingsSheet {...inspectorProps} onClose={close} />}
    </>
  );
}
