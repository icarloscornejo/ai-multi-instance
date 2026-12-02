import { useContext, useEffect, useState } from "react";
import { api } from "../api";
import { restartBlockReason } from "../restartAction";
import type { AgentState, Instance, PrEventsResponse, UpdateInstancePayload } from "../types";
import { errorTextClassName } from "../ui";
import { ActionSheet, type ActionSheetAction } from "./ActionSheet";
import { SendInputContext } from "./ExternalData";
import { InstanceSettingsSheet } from "./InstanceSettingsSheet";
import { Modal } from "./Modal";
import { Button } from "./primitives";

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

interface SessionActionsProps {
  instance: Instance;
  agentState: AgentState | undefined;
  restartPending: boolean;
  activeChildren: number;
  prEventsInfo?: PrEventsResponse[string];
  onUpdate: (instanceId: string, payload: UpdateInstancePayload) => void;
  onRestartRequest: (instance: Instance) => void;
  onCloseRequest: (instance: Instance) => void;
  onClose: () => void;
}

// The "Session actions" menu and the dialogs it opens, shared by the key bar, the terminal's ⋯
// and the side panel. Mounted only while one of them is open.
export function SessionActions({ onClose, onCloseRequest, ...props }: SessionActionsProps) {
  const { instance, agentState, restartPending, onRestartRequest } = props;
  const [openDialog, setOpenDialog] = useState<"actions" | "settings" | "detach" | "done">("actions");
  const sendInput = useContext(SendInputContext);

  const restartBlocked: string | null = restartBlockReason(agentState, restartPending, instance.provider);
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

  // The sheet closes itself before running an action, so "done" only sticks when the action did
  // not open another dialog here.
  useEffect(() => {
    if (openDialog === "done") onClose();
  }, [openDialog, onClose]);

  if (openDialog === "done") return null;
  if (openDialog === "detach") return <DetachDialog instance={instance} onClose={onClose} />;
  if (openDialog === "settings") {
    return <InstanceSettingsSheet {...props} onDeleteRequest={onCloseRequest} onClose={onClose} />;
  }
  return (
    <ActionSheet
      title="Session actions"
      actions={actions}
      onClose={() => setOpenDialog((current) => (current === "actions" ? "done" : current))}
    />
  );
}
