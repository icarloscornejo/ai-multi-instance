import { useContext, useEffect, useImperativeHandle, useState, type MutableRefObject, type ReactNode } from "react";
import { useLiveStatus } from "../hooks/useLiveStatus";
import { usePhoneRow, type OnRead } from "../hooks/usePhoneRow";
import { sessionStatus } from "../liveStatusFormatting";
import { restartBlockReason } from "../restartAction";
import type { AgentState, AgentStatesResponse, ChildState, Instance, UpdateInstancePayload } from "../types";
import { AgentEntriesContext, shownState, type StatusKind } from "../agentState";
import { BottomSheet } from "./BottomSheet";
import { LineIcon } from "./InstanceCard";
import { Modal } from "./Modal";
import { StatusLabel } from "./primitives";
import { MOBILE_DEFAULT_FONT_SIZE, TextSizeButtons } from "./TextSizeButtons";

interface PhoneMenuProps {
  instance: Instance;
  // Whether the session has a Conversation, which has its own text size.
  conversation: boolean;
  agentState: AgentState | undefined;
  restartPending: boolean;
  needCount: number;
  onNeedsClick: () => void;
  onSwitch: () => void;
  onSettingsClick: () => void;
  onRestartRequest: (instance: Instance) => void;
  onCloseRequest: (instance: Instance) => void;
}

interface MobileTerminalChromeProps extends PhoneMenuProps {
  instances: Instance[];
  onBack: () => void;
  shown?: StatusKind;
  tabs: ReactNode;
  // The row lies over what comes under it, so it can leave without resizing it.
  over: boolean;
  // The thread whose reading hides the row; null where the row stays.
  rowScope: string | null;
  // Filled with what hides and shows the row, so that a scroll draws only the row.
  readRef: MutableRefObject<OnRead | null>;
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
  const states: AgentStatesResponse = useContext(AgentEntriesContext);

  const rowClassName: string =
    "flex min-h-[37px] w-full shrink-0 items-center gap-[8px] rounded-sm border border-transparent px-[9px] py-[7px] text-left text-[13px] leading-[normal] text-txt-primary hover:bg-soft";

  return (
    <Modal title="Switch session" onClose={onClose}>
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
            {state !== undefined && <StatusLabel kind={state} instanceId={candidate.id} />}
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

// The Label of a session, renamed on blur. A phone has no rail to rename from.
export function RenameField({
  instance,
  onUpdate,
}: {
  instance: Instance;
  onUpdate: (instanceId: string, payload: UpdateInstancePayload) => void;
}) {
  const [labelDraft, setLabelDraft] = useState<string>(instance.label);

  useEffect(() => {
    setLabelDraft(instance.label);
  }, [instance.id, instance.label]);

  return (
    <div>
      <div className="mb-[6px] text-[10px] font-bold uppercase tracking-[.06em] text-txt-secondary">Label</div>
      <input
        aria-label="Label"
        className="w-full rounded-sm border border-txt-dim bg-app px-[11px] py-[9px] text-[13px] text-txt-body outline-none focus:border-accent"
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
  );
}

export function PhoneMenu({
  instance,
  conversation,
  agentState,
  restartPending,
  needCount,
  onNeedsClick,
  onSwitch,
  onSettingsClick,
  onRestartRequest,
  onCloseRequest,
  onClose,
}: PhoneMenuProps & { onClose: () => void }) {
  const restartBlocked: string | null = restartBlockReason(agentState, restartPending, instance.provider);
  const rowClassName: string =
    "flex min-h-[50px] w-full shrink-0 items-center gap-[12px] rounded-sm px-[10px] text-left text-[15px]";
  // Closed first, so a dialog the action opens gives the focus back to the Menu button.
  const row = (icon: ReactNode, label: string, onSelect: () => void, extra: ReactNode = null, color = "text-txt-primary", blocked: string | null = null) => (
    <button
      type="button"
      disabled={blocked !== null}
      title={blocked ?? undefined}
      aria-label={extra === null ? undefined : `${label}, ${needCount} sessions`}
      onClick={() => {
        onClose();
        onSelect();
      }}
      className={`${rowClassName} hover:bg-soft disabled:opacity-40 ${color}`}
    >
      <LineIcon>{icon}</LineIcon>
      {label}
      {extra}
    </button>
  );

  return (
    <BottomSheet onClose={onClose} label="Menu">
      <div className="flex max-h-[75dvh] flex-col overflow-y-auto px-[12px] pb-[12px]">
        {(conversation ? (["main", "conversation"] as const) : (["main"] as const)).map((scope) => (
          // No gap between the buttons, so the name fits on a 320 px phone.
          <div key={scope} className={`${rowClassName} gap-0! text-txt-primary`}>
            <LineIcon>
              <path d="M4 7V5h16v2M12 5v14M9 19h6" />
            </LineIcon>
            <TextSizeButtons
              scope={scope}
              basePx={MOBILE_DEFAULT_FONT_SIZE}
              percent
              labelClassName="ml-[12px] min-w-0 flex-1"
              className="h-[44px] w-[44px] shrink-0 rounded-sm text-[15px] text-txt-primary"
            />
          </div>
        ))}
        {row(
          <path d="M3 5h18v14H3zM3 13h5l2 3h4l2-3h5" />,
          "Needs you",
          onNeedsClick,
          <span className="ml-auto tabular-nums">{needCount}</span>,
        )}
        {row(
          <>
            <rect x="3" y="4" width="18" height="6" rx="1.5" />
            <rect x="3" y="14" width="18" height="6" rx="1.5" />
          </>,
          "Switch session",
          onSwitch,
        )}
        {row(
          <>
            <circle cx="12" cy="12" r="3" />
            <path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1" />
          </>,
          "Settings",
          onSettingsClick,
        )}
        {row(<path d="M4 12a8 8 0 1 0 3-6M4 4v4h4" />, "Restart", () => onRestartRequest(instance), null, "text-txt-primary", restartBlocked)}
        {row(
          <path d="M6 6l12 12M18 6 6 18" />,
          // A child's dialog is called that.
          instance.parentId !== undefined ? "Cancel session" : "Close session",
          () => onCloseRequest(instance),
          null,
          "text-diff-removed",
        )}
      </div>
    </BottomSheet>
  );
}

const rowButtonClassName: string = "flex h-[44px] w-[40px] shrink-0 items-center justify-center rounded-sm text-txt-primary hover:bg-soft";

// The phone's only bar: back, the session, its views and the menu.
export function MobileTerminalChrome({ instances, onBack, shown, tabs, over, rowScope, readRef, ...menu }: MobileTerminalChromeProps) {
  const { instance, onSwitch } = menu;
  const [menuOpen, setMenuOpen] = useState<boolean>(false);
  // Both live here, not in App: their changes must not draw the thread again.
  const { hidden, onRead } = usePhoneRow(rowScope);
  useImperativeHandle(readRef, () => onRead, [onRead]);
  const { liveStatus } = useLiveStatus(instance.id, true);
  const state: StatusKind | null = sessionStatus(instance, liveStatus, shown);

  return (
    <>
      {/* Clips the row as it leaves, so it never crosses the update banner or the phone's status bar. */}
      <div className={`pointer-events-none relative z-10 h-[49px] shrink-0 overflow-hidden ${over ? "-mb-[49px]" : ""}`}>
        {/* Never invisible or inert while hidden: taking the focus is one way it comes back. */}
        <header
          data-phone-row=""
          className={`pointer-events-auto flex h-full items-center border-b border-line bg-panel px-[4px] transition-transform duration-[180ms] [&_button]:focus-visible:-outline-offset-2! ${
            hidden ? "-translate-y-full" : ""
          }`}
        >
          <button type="button" aria-label="Back" title="Back" onClick={onBack} className={rowButtonClassName}>
            <LineIcon>
              <path d="m15 6-6 6 6 6" />
            </LineIcon>
          </button>
          <button
            type="button"
            title={instance.label}
            aria-haspopup="dialog"
            onClick={onSwitch}
            className="flex min-h-[44px] min-w-0 flex-1 items-center gap-[6px] rounded-sm px-[4px] text-left hover:bg-soft"
          >
            <span className="min-w-0 truncate text-[15px] font-[650] text-txt-bright">{instance.label}</span>
            {state !== null && <StatusLabel kind={state} instanceId={instance.id} iconOnly />}
            <span className="sr-only">Switch session</span>
          </button>
          {tabs}
          <button
            type="button"
            aria-label="Menu"
            title="Menu"
            aria-haspopup="dialog"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(true)}
            className={rowButtonClassName}
          >
            <LineIcon>
              <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="2.6" />
            </LineIcon>
          </button>
        </header>
      </div>
      {/* Outside the header: a translate would hold a fixed child to it. */}
      {menuOpen && <PhoneMenu {...menu} onClose={() => setMenuOpen(false)} />}
    </>
  );
}
