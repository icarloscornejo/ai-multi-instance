import { useEffect, useState } from "react";
import { useLiveStatus } from "../hooks/useLiveStatus";
import type { AgentState, Instance, PrEventsResponse, UpdateInstancePayload } from "../types";
import { BottomSheet } from "./BottomSheet";
import { InspectorContent } from "./Sidebar";

interface InstanceSettingsSheetProps {
  instance: Instance;
  onUpdate: (instanceId: string, payload: UpdateInstancePayload) => void;
  onDeleteRequest: (instance: Instance) => void;
  agentState: AgentState | undefined;
  restartPending: boolean;
  onRestartRequest: (instance: Instance) => void;
  onClose: () => void;
  prEventsInfo?: PrEventsResponse[string];
  activeChildren: number;
}

export function InstanceSettingsSheet({
  instance,
  onUpdate,
  onDeleteRequest,
  agentState,
  restartPending,
  onRestartRequest,
  onClose,
  prEventsInfo,
  activeChildren,
}: InstanceSettingsSheetProps) {
  const [labelDraft, setLabelDraft] = useState<string>(instance.label);
  // Only polls while this sheet is open, unlike the desktop workbench which polls whenever visible
  const { liveStatus, gitBranch } = useLiveStatus(instance.id, true);

  useEffect(() => {
    setLabelDraft(instance.label);
  }, [instance.id, instance.label]);

  return (
    <BottomSheet onClose={onClose} label={instance.label}>
      {/* Same sections and rules as the desktop inspector (InspectorContent). Mobile has no rail
          to rename from, so the label input stays here, above them. The buttons get a phone
          sized tap target. */}
      <div className="flex max-h-[75vh] flex-col gap-[14px] overflow-y-auto px-[20px] pb-[16px] [&_button]:min-h-[36px] [&_button]:min-w-[36px]">
        <div>
          <div className="mb-[6px] text-[10px] font-bold uppercase tracking-[.06em] text-txt-secondary">Label</div>
          <input
            aria-label="Label"
            className="w-full rounded-sm border border-border-strong bg-app px-[11px] py-[9px] text-[13px] text-txt-body outline-none focus:border-accent-border"
            value={labelDraft}
            onChange={(event) => setLabelDraft(event.target.value)}
            onBlur={() => {
              const trimmed: string = labelDraft.trim();
              if (trimmed !== "" && trimmed !== instance.label) {
                onUpdate(instance.id, { label: trimmed });
              } else {
                setLabelDraft(instance.label);
              }
            }}
          />
        </div>
        <InspectorContent
          instance={instance}
          liveStatus={liveStatus}
          gitBranch={gitBranch}
          onUpdate={onUpdate}
          agentState={agentState}
          restartPending={restartPending}
          prEventsInfo={prEventsInfo}
          showHeading={false}
          activeChildren={activeChildren}
          onRestartRequest={(target) => {
            onClose();
            onRestartRequest(target);
          }}
          onDeleteRequest={(target) => {
            onClose();
            onDeleteRequest(target);
          }}
        />
      </div>
    </BottomSheet>
  );
}
