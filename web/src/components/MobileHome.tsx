import { useState } from "react";
import type { AgentState, Instance, PrEventsResponse } from "../types";
import { sortByWaiting } from "../agentState";
import { btnPrimary } from "../ui";
import { ActionSheet } from "./ActionSheet";
import { InstanceCard } from "./InstanceCard";

interface MobileHomeProps {
  instances: Instance[];
  agentStates: Record<string, AgentState>;
  prEvents?: PrEventsResponse;
  onOpenInstance: (instanceId: string) => void;
  onNewInstance: () => void;
  onSettingsClick: () => void;
  onDeleteRequest: (instance: Instance) => void;
  needCount: number;
  onNeedsClick: () => void;
  onHistoryClick: () => void;
}

export function MobileHome({
  instances,
  agentStates,
  prEvents,
  onOpenInstance,
  onNewInstance,
  onSettingsClick,
  onDeleteRequest,
  needCount,
  onNeedsClick,
  onHistoryClick,
}: MobileHomeProps) {
  const [longPressedInstance, setLongPressedInstance] = useState<Instance | null>(null);

  return (
    <div className="flex h-full flex-col">
      {/* Not a header element: it sits inside main, where a banner landmark is not allowed. */}
      <div className="flex h-[64px] shrink-0 items-center gap-[8px] px-[20px]">
        <span className="flex-1 truncate text-[20px] font-bold tracking-[-.03em] text-txt-bright">AI Multi-Instance</span>
        <button
          type="button"
          onClick={onNeedsClick}
          aria-label={`Needs you, ${needCount} sessions`}
          className="flex h-[38px] shrink-0 items-center gap-[6px] rounded-md bg-raised px-[10px] text-[12px] font-semibold text-txt-secondary"
        >
          Needs you
          <span className={needCount > 0 ? "text-status-warn" : "text-txt-secondary"}>{needCount}</span>
        </button>
        <button
          type="button"
          onClick={onSettingsClick}
          title="Settings"
          className="flex h-[38px] w-[38px] items-center justify-center rounded-md bg-raised text-txt-secondary hover:text-txt-body"
        >
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      </div>

      <div className="flex flex-1 flex-col gap-[9px] overflow-y-auto px-[14px] pb-[96px]">
        {instances.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-[16px]">
            <span className="text-[14px] text-txt-secondary">No active instances</span>
            <button type="button" onClick={onNewInstance} className={btnPrimary}>
              New instance
            </button>
          </div>
        ) : (
          sortByWaiting(instances, agentStates).map((instance) => (
            <InstanceCard
              key={instance.id}
              instance={instance}
              agentState={agentStates[instance.id]}
              prEventsPending={prEvents?.[instance.id]?.pending}
              prEventsProvider={prEvents?.[instance.id]?.provider}
              onOpen={() => onOpenInstance(instance.id)}
              onLongPress={() => setLongPressedInstance(instance)}
            />
          ))
        )}
        {/* At the end of the list: the header has no room for it at 375 px. */}
        <button type="button" onClick={onHistoryClick} className="shrink-0 py-[10px] text-[13px] font-semibold text-txt-secondary">
          History
        </button>
      </div>

      {instances.length > 0 && (
        <button
          type="button"
          onClick={onNewInstance}
          title="New instance"
          className="fixed bottom-[calc(22px+env(safe-area-inset-bottom))] right-[18px] flex h-[52px] w-[52px] items-center justify-center rounded-lg bg-accent text-[24px] font-semibold leading-none text-on-accent shadow-modal"
        >
          +
        </button>
      )}

      {longPressedInstance !== null && (
        <ActionSheet
          title={longPressedInstance.label}
          onClose={() => setLongPressedInstance(null)}
          actions={[
            {
              label: "Delete",
              danger: true,
              onSelect: () => onDeleteRequest(longPressedInstance),
            },
          ]}
        />
      )}
    </div>
  );
}
