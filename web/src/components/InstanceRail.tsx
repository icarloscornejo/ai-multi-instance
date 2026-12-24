import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
  useSortable,
} from "@dnd-kit/sortable";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { CSS } from "@dnd-kit/utilities";
import type { ChildState, Instance, PrEventsResponse, ReportedConductor, UpdateStatus } from "../types";
import { prEventsBadgeText, prEventsBadgeTitle } from "../prEvents";
import { needsPerson, sortByWaiting } from "../agentState";
import { THEME_LABELS, nextThemePreference, type Theme, type ThemePreference } from "../theme";
import { getHostRailWidth, setHostRailWidth } from "../hostPrefs";
import { groupInstances, remoteLabel, reorderNormal, type ConductorGroup, type RemoteOrchestrator } from "../railGroups";
import { formatCountdown } from "../ui";
import { FITTED_STATE, NETWORK_ICON, SCREEN_ICON, TERMINAL_ICON, WHEEL_ICON, splitKey } from "./InstanceCard";
import { StatusLabel } from "./primitives";
import { UpdatePopover } from "./UpdatePopover";

const DEFAULT_RAIL_WIDTH = 248;
const MIN_RAIL_WIDTH = 180;
const MAX_RAIL_WIDTH = 440;

// The former TabBar.tsx, reshaped from a horizontal tab strip into the desktop rail of the
// Sidebar Workbench layout (see the approved redesign in
// ~/Downloads/ai-multi-instance-claude-code-handoff/03-main.html). Selection, drag reorder,
// inline rename, close, and the update popover/dedupe logic are unchanged from TabBar; only
// their axis and presentation moved from horizontal to vertical.
interface InstanceRailProps {
  instances: Instance[];
  activeInstanceId: string | null;
  agentStates: Record<string, ChildState>;
  prEvents?: PrEventsResponse;
  conductors?: ReportedConductor[];
  // The closed orchestrators and conductors, remembered by this device.
  collapsedIds: string[];
  onToggleGroup: (id: string) => void;
  openRemoteId?: string;
  onOpenRemote: (remote: RemoteOrchestrator) => void;
  updateStatus: UpdateStatus | null;
  updateRequired: boolean;
  countdownMs: number;
  applying: boolean;
  onSelect: (instanceId: string) => void;
  onRename: (instanceId: string, newLabel: string) => void;
  onReorder: (orderedIds: string[]) => void;
  onAddClick: () => void;
  onUpdateClick: () => void;
  onApplyNow: () => void;
  onSettingsClick: () => void;
  onCloseRequest: (instance: Instance) => void;
  theme: Theme;
  // What was chosen; names the button. Defaults to the resolved mode.
  themePreference?: ThemePreference;
  onToggleTheme: () => void;
  // Lets the shell suppress the terminal's own visibility-focus while a rename is open, so
  // selecting-then-double-clicking an inactive row doesn't lose the rename input to the
  // newly-visible terminal (see TerminalView's suppressAutoFocus prop for the full story).
  onEditingChange: (isEditing: boolean) => void;
  needCount: number;
  needsOpen: boolean;
  onToggleNeeds: () => void;
  historyOpen: boolean;
  onToggleHistory: () => void;
  // The Workspace row only exists once there is a view for it to open.
  onWorkspaceClick?: () => void;
  workspaceOpen?: boolean;
}

interface RailRowProps {
  instance: Instance;
  isActive: boolean;
  agentState: ChildState | undefined;
  prEventsPending: number | undefined;
  prEventsProvider?: "gitlab";
  isEditing: boolean;
  draftLabel: string;
  editInputRef: RefObject<HTMLInputElement>;
  onSelect: (instanceId: string) => void;
  onStartEditing: (instance: Instance) => void;
  onDraftLabelChange: (value: string) => void;
  onCommitEditing: () => void;
  onCancelEditing: () => void;
  onCloseRequest: (instance: Instance) => void;
  keyboard: RowKeyboard;
}

interface RowKeyboard {
  // Rename started with F2: Enter and Escape hand focus back to the row.
  onRenameKey: (instance: Instance) => void;
  onEditorKey: (event: ReactKeyboardEvent, commit: () => void) => void;
  onMove: (instanceId: string, step: 1 | -1) => void;
}

function RailRow({
  instance,
  isActive,
  agentState,
  prEventsPending,
  prEventsProvider,
  isEditing,
  draftLabel,
  editInputRef,
  onSelect,
  onStartEditing,
  onDraftLabelChange,
  onCommitEditing,
  onCancelEditing,
  onCloseRequest,
  keyboard,
}: RailRowProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: instance.id,
    disabled: isEditing,
  });
  const labelSpanRef = useRef<HTMLSpanElement>(null);
  const [lockedWidth, setLockedWidth] = useState<number | null>(null);

  const lockWidth = (): void => {
    // Lock the input to the label's actual rendered width (proportional fonts make a
    // character-count estimate unreliable) so the row's text never resizes on double-click
    setLockedWidth(labelSpanRef.current?.offsetWidth ?? null);
  };
  const startEditing = (): void => {
    lockWidth();
    onStartEditing(instance);
  };

  const handleRowKey = (event: ReactKeyboardEvent): void => {
    if (event.key === "F2") {
      lockWidth();
      keyboard.onRenameKey(instance);
    } else if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      // Also keeps the rail from scrolling.
      event.preventDefault();
      keyboard.onMove(instance.id, event.key === "ArrowUp" ? -1 : 1);
    }
  };

  return (
    <div
      ref={setNodeRef}
      data-row-id={instance.id}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      // No dnd-kit attributes: they make the row a role=button around other buttons. Dragging is
      // pointer only; the keyboard selects through the button below, whose click bubbles here.
      {...(isEditing ? {} : listeners)}
      onClick={() => onSelect(instance.id)}
      onDoubleClick={startEditing}
      className={`group relative flex h-[37px] w-full shrink-0 items-center gap-[8px] rounded-[9px] border px-[9px] text-[13px] ${rowTone(isActive, agentState)} ${isDragging ? "z-10 opacity-80" : ""}`}
    >
      {isEditing ? (
        <input
          ref={editInputRef}
          value={draftLabel}
          onChange={(event) => onDraftLabelChange(event.target.value)}
          onBlur={onCommitEditing}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              keyboard.onEditorKey(event, onCommitEditing);
            } else if (event.key === "Escape") {
              keyboard.onEditorKey(event, onCancelEditing);
            }
          }}
          aria-label="Instance name"
          style={lockedWidth !== null ? { width: `${lockedWidth}px` } : undefined}
          className="min-w-0 bg-transparent text-[13px] outline-none"
        />
      ) : (
        <button
          type="button"
          data-row-button=""
          aria-current={isActive || undefined}
          aria-keyshortcuts="F2 Alt+ArrowUp Alt+ArrowDown"
          onKeyDown={handleRowKey}
          className="flex h-full min-w-0 flex-1 items-center gap-[8px] text-left"
        >
          <RailIcon name="terminal" />
          <RowName name={instance.label} title={renameTitle(instance.label)} spanRef={labelSpanRef} className="cursor-text" />
          <PrBadge pending={prEventsPending} provider={prEventsProvider} />
          {agentState !== undefined && <RailStatus kind={agentState} instanceId={instance.id} />}
        </button>
      )}
      {!isEditing && <CloseButton onClose={() => onCloseRequest(instance)} />}
    </div>
  );
}

const renameTitle = (name: string): string => `${name} (double-click to rename)`;

// The name takes the free room. With a ticket key, the key keeps its width and the rest is cut.
function RowName({ name, title, spanRef, className = "" }: { name: string; title: string; spanRef?: RefObject<HTMLSpanElement>; className?: string }) {
  const [key, rest] = splitKey(name);
  return (
    <span
      ref={spanRef}
      title={title}
      className={`flex-1 select-none ${key === "" ? "min-w-0 truncate" : "flex min-w-min"} ${className}`}
    >
      {key === "" ? (
        name
      ) : (
        <>
          <span data-ticket-key className="whitespace-nowrap">
            {key}
          </span>
          {/* w-0: adds nothing to the name's minimum width, which is the key's. */}
          <span className="w-0 flex-1 truncate whitespace-pre">{rest}</span>
        </>
      )}
    </span>
  );
}

function rowTone(isActive: boolean, kind: ChildState | undefined): string {
  const base: string = isActive ? "border-line font-[650]" : "border-transparent";
  // Opaque tints mixed over the panel, as in the V4. The active row keeps its own fill.
  const fill: string = isActive
    ? "bg-soft"
    : needsPerson(kind) || kind === "stalled"
      ? "bg-[color-mix(in_srgb,var(--color-red)_7%,var(--color-panel))]"
      : "hover:bg-soft";
  return `${base} ${fill} text-txt-bright`;
}

const ICON_PATHS = {
  inbox: <path d="M3 5h18v14H3zM3 13h5l2 3h4l2-3h5" />,
  terminal: TERMINAL_ICON,
  network: NETWORK_ICON,
  wheel: WHEEL_ICON,
  screen: SCREEN_ICON,
  panel: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M15 4v16" />
    </>
  ),
};

function RailIcon({ name }: { name: keyof typeof ICON_PATHS }) {
  return (
    <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
      {ICON_PATHS[name]}
    </svg>
  );
}

// A footer row's text glyph, hidden so it stays out of the button's name.
function Glyph({ children }: { children: string }) {
  return <span aria-hidden="true">{children}</span>;
}

const NAV_ROW: string = "flex h-[37px] w-full shrink-0 items-center gap-[8px] rounded-[9px] border px-[9px] text-left text-[13px]";

function PrBadge({ pending, provider }: { pending: number | undefined; provider?: "gitlab" }) {
  if (prEventsBadgeText(pending) === null) return null;
  return (
    <span title={prEventsBadgeTitle(provider)} className="shrink-0 rounded-sm border border-accent-border px-[4px] text-[10px] font-semibold text-txt-secondary">
      PR {prEventsBadgeText(pending)}
    </span>
  );
}

function CloseButton({ onClose }: { onClose: () => void }) {
  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        onClose();
      }}
      title="Close instance"
      // The negative margin cancels the row's gap while hidden.
      className="-ml-[8px] w-0 shrink-0 overflow-hidden text-[12px] leading-none text-txt-secondary opacity-0 transition-[width,opacity] hover:text-diff-removed group-hover:ml-0 group-hover:w-[12px] group-hover:opacity-100 focus-visible:ml-0 focus-visible:w-[12px] focus-visible:opacity-100"
    >
      ✕
    </button>
  );
}

// Orchestrator and child rows: never draggable, so they select through a native button.
function GroupRow({
  isChild,
  trailing,
  closeButton,
  name,
  fullName,
  isActive,
  agentState,
  isEditing,
  draftLabel,
  editInputRef,
  onSelect,
  onStartEditing,
  onDraftLabelChange,
  onCommitEditing,
  onCancelEditing,
  rowId,
  onRenameKey,
  onEditorKey,
}: {
  rowId: string;
  onRenameKey: () => void;
  onEditorKey: RowKeyboard["onEditorKey"];
  isChild: boolean;
  trailing: ReactNode;
  closeButton?: ReactNode;
  name: string;
  fullName: string;
  isActive: boolean;
  agentState: ChildState | undefined;
  isEditing: boolean;
  draftLabel: string;
  editInputRef: RefObject<HTMLInputElement>;
  onSelect: () => void;
  onStartEditing: () => void;
  onDraftLabelChange: (value: string) => void;
  onCommitEditing: () => void;
  onCancelEditing: () => void;
}) {
  return (
    <div
      data-row-id={rowId}
      data-rail-child={isChild ? "" : undefined}
      // A child is two levels in: tighter, so its key and state icon fit the narrowest rail.
      className={`group flex min-w-0 shrink-0 items-center gap-[8px] rounded-[9px] border ${
        isChild ? "h-[32px] w-full pr-[5px] text-[12px]" : "h-[37px] flex-1 pr-[9px] text-[13px]"
      } ${rowTone(isActive, agentState)}`}
    >
      {isEditing ? (
        <input
          ref={editInputRef}
          value={draftLabel}
          onChange={(event) => onDraftLabelChange(event.target.value)}
          onBlur={onCommitEditing}
          onKeyDown={(event) => {
            if (event.key === "Enter") onEditorKey(event, onCommitEditing);
            else if (event.key === "Escape") onEditorKey(event, onCancelEditing);
          }}
          aria-label="Instance name"
          className="min-w-0 flex-1 bg-transparent outline-none"
        />
      ) : (
        <>
          <button
            type="button"
            aria-current={isActive || undefined}
            onClick={onSelect}
            onDoubleClick={onStartEditing}
            data-row-button=""
            aria-keyshortcuts="F2"
            onKeyDown={(event) => {
              if (event.key === "F2") onRenameKey();
            }}
            className={`flex h-full min-w-0 flex-1 items-center text-left ${isChild ? "gap-[5px] pl-[5px]" : "gap-[8px] pl-[9px]"}`}
          >
            <RailIcon name={isChild ? "terminal" : "network"} />
            <RowName name={name} title={fullName} />
            {trailing}
          </button>
          {closeButton}
        </>
      )}
    </div>
  );
}

function RailStatus({ kind, instanceId, isChild = false }: { kind: ChildState | undefined; instanceId: string; isChild?: boolean }) {
  const size: string = isChild ? "text-[10px] [&>span]:text-[10px]" : "text-[11px]";
  return (
    <span className={`${FITTED_STATE} !min-w-[13px] ${size}`}>
      <StatusLabel kind={kind ?? "unknown"} instanceId={instanceId} />
    </span>
  );
}

// The line on the left that shows what belongs to the row above.
function Level({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="ml-[8px] flex min-w-0 shrink-0 flex-col border-l border-border-strong pl-[3px]">
      {children}
    </div>
  );
}

function Chevron({ expanded }: { expanded: boolean }) {
  return <span aria-hidden="true">{expanded ? "⌄" : "›"}</span>;
}

function GroupToggle({ name, expanded, onToggle }: { name: string; expanded: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={expanded}
      aria-label={`${expanded ? "Collapse" : "Expand"} ${name}`}
      className="h-[30px] w-[25px] shrink-0 rounded-[9px] p-[3px] text-[13px] text-txt-bright hover:bg-soft"
    >
      <Chevron expanded={expanded} />
    </button>
  );
}

// A conductor (drvr) has no session of its own: its row only opens and closes.
function ConductorRow({ conductor, expanded, onToggle }: { conductor: ConductorGroup; expanded: boolean; onToggle: () => void }) {
  const { name, silent, children } = conductor;
  return (
    <button
      type="button"
      onClick={onToggle}
      // A free one has nothing to open.
      aria-expanded={children.length > 0 ? expanded : undefined}
      className="flex min-h-[33px] w-full shrink-0 items-center gap-[8px] rounded-[9px] px-[6px] py-[2px] text-left text-[13px] text-txt-bright hover:bg-soft"
    >
      <Chevron expanded={expanded && children.length > 0} />
      <RailIcon name="wheel" />
      <span className="min-w-0 flex-1">
        <span className="block truncate" title={name}>
          {name}
        </span>
        {silent && <span className="block text-[10px] text-status-warn">Not reporting</span>}
      </span>
      <span className="shrink-0 rounded-sm border border-border-strong px-[4px] text-[10px] font-semibold text-txt-secondary">Driver</span>
      <span className="shrink-0 text-[11px] font-[650] tabular-nums text-txt-secondary">{children.length === 0 ? "Free" : children.length}</span>
    </button>
  );
}

function RailLabel({ children }: { children: ReactNode }) {
  return (
    <div className="shrink-0 px-[9px] pb-[7px] pt-[18px] text-[10px] font-bold uppercase leading-[12px] tracking-[.09em] text-txt-secondary">
      {children}
    </div>
  );
}

export function InstanceRail({
  instances,
  activeInstanceId,
  agentStates,
  prEvents,
  conductors: reported,
  collapsedIds,
  onToggleGroup,
  openRemoteId,
  onOpenRemote,
  updateStatus,
  updateRequired,
  countdownMs,
  applying,
  onSelect,
  onRename,
  onReorder,
  onAddClick,
  onUpdateClick,
  onApplyNow,
  onSettingsClick,
  onCloseRequest,
  theme,
  themePreference = theme,
  onToggleTheme,
  onEditingChange,
  needCount,
  needsOpen,
  onToggleNeeds,
  historyOpen,
  onToggleHistory,
  onWorkspaceClick,
  workspaceOpen = false,
}: InstanceRailProps) {
  const [editingInstanceId, setEditingInstanceId] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState<string>("");
  const [popoverOpen, setPopoverOpen] = useState<boolean>(false);
  const [width, setWidth] = useState<number>(() => getHostRailWidth(DEFAULT_RAIL_WIDTH));
  const editInputRef = useRef<HTMLInputElement>(null);
  const updateContainerRef = useRef<HTMLDivElement>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  // Drag-resize handle on the right edge. Width is applied directly on every pointermove (no
  // CSS transition) so the terminal's own ResizeObserver-driven fit() tracks the live width
  // instead of racing a transition; only the final width is persisted, on pointer release.
  const dragStartRef = useRef<{ pointerX: number; startWidth: number } | null>(null);
  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    dragStartRef.current = { pointerX: event.clientX, startWidth: width };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragStartRef.current;
    if (drag === null) {
      return;
    }
    const nextWidth: number = Math.min(
      MAX_RAIL_WIDTH,
      Math.max(MIN_RAIL_WIDTH, drag.startWidth + (event.clientX - drag.pointerX))
    );
    setWidth(nextWidth);
  };
  const handlePointerUp = (): void => {
    if (dragStartRef.current === null) {
      return;
    }
    dragStartRef.current = null;
    setHostRailWidth(width);
  };
  // Tracks which remote commit we already auto-opened the popover for, so a poll refresh
  // (or the user re-dismissing with Later) does not keep popping it back up on its own.
  // Persisted to localStorage (not just a plain ref) so a full page reload, e.g. right
  // after an update applies, does not forget a commit it already showed and reopen it.
  const autoShownForCommitRef = useRef<string | null>(localStorage.getItem("ccdash.updatePopoverShownCommit"));

  useEffect(() => {
    if (updateRequired || updateStatus?.updateAvailable !== true || updateStatus.remoteCommit === null) {
      return;
    }
    if (autoShownForCommitRef.current !== updateStatus.remoteCommit) {
      autoShownForCommitRef.current = updateStatus.remoteCommit;
      localStorage.setItem("ccdash.updatePopoverShownCommit", updateStatus.remoteCommit);
      setPopoverOpen(true);
    }
  }, [updateRequired, updateStatus]);

  useEffect(() => {
    if (!popoverOpen) {
      return;
    }
    const handlePointerDown = (event: PointerEvent): void => {
      if (!updateContainerRef.current?.contains(event.target as Node)) {
        setPopoverOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        setPopoverOpen(false);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [popoverOpen]);

  const handleUpdateButtonClick = (): void => {
    if (updateRequired) {
      onUpdateClick();
    } else if (updateStatus?.updateAvailable === true) {
      setPopoverOpen((previousOpen) => !previousOpen);
    } else {
      onUpdateClick();
    }
  };

  // parentId too: a detach arriving mid-rename remounts the row, and the new input needs focus.
  const editingParentId: string | undefined = instances.find((instance) => instance.id === editingInstanceId)?.parentId;
  useEffect(() => {
    if (editingInstanceId !== null) {
      editInputRef.current?.focus();
      editInputRef.current?.select();
    }
  }, [editingInstanceId, editingParentId]);

  useEffect(() => {
    onEditingChange(editingInstanceId !== null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingInstanceId]);

  // Keyboard rename and reorder: the row that gets focus back once it renders again.
  const asideRef = useRef<HTMLElement>(null);
  const renamedByKeyRef = useRef<boolean>(false);
  const pendingFocusRef = useRef<string | null>(null);
  const [moveAnnouncement, setMoveAnnouncement] = useState<string>("");
  useEffect(() => {
    if (pendingFocusRef.current === null || editingInstanceId !== null) return;
    asideRef.current
      ?.querySelector<HTMLElement>(`[data-row-id="${window.CSS.escape(pendingFocusRef.current)}"] [data-row-button]`)
      ?.focus();
    pendingFocusRef.current = null;
  }, [editingInstanceId, instances]);

  const startEditing = (instance: Instance): void => {
    renamedByKeyRef.current = false;
    setEditingInstanceId(instance.id);
    setDraftLabel(instance.label);
  };

  const commitEditing = (): void => {
    if (editingInstanceId !== null && draftLabel.trim() !== "") {
      onRename(editingInstanceId, draftLabel.trim());
    }
    setEditingInstanceId(null);
  };

  const { groups, conductors, normal } = groupInstances(instances, reported);
  const normalIds: string[] = normal.map((instance) => instance.id);

  const keyboard: RowKeyboard = {
    onRenameKey: (instance) => {
      startEditing(instance);
      renamedByKeyRef.current = true;
    },
    onEditorKey: (event, finish) => {
      // Not for the update popover's Escape, nor a click on the row that gets focus next.
      event.preventDefault();
      event.stopPropagation();
      if (renamedByKeyRef.current) pendingFocusRef.current = editingInstanceId;
      finish();
    },
    onMove: (instanceId, step) => {
      const target: number = normalIds.indexOf(instanceId) + step;
      const nextIds: string[] | null = reorderNormal(
        instances.map((instance) => instance.id),
        normalIds,
        instanceId,
        normalIds[target] ?? null,
      );
      if (nextIds === null) return;
      pendingFocusRef.current = instanceId;
      const label: string = instances.find((instance) => instance.id === instanceId)?.label ?? "";
      setMoveAnnouncement(`${label} moved to position ${target + 1} of ${normalIds.length}`);
      onReorder(nextIds);
    },
  };

  const handleDragEnd = (event: DragEndEvent): void => {
    const { active, over } = event;
    const nextIds: string[] | null = reorderNormal(
      instances.map((instance) => instance.id),
      normalIds,
      String(active.id),
      over === null ? null : String(over.id),
    );
    if (nextIds !== null) {
      onReorder(nextIds);
    }
  };

  const groupRowProps = (instance: Instance) => ({
    isActive: instance.id === activeInstanceId,
    agentState: agentStates[instance.id],
    isEditing: editingInstanceId === instance.id,
    draftLabel,
    editInputRef,
    onDraftLabelChange: setDraftLabel,
    onCommitEditing: commitEditing,
    onCancelEditing: () => setEditingInstanceId(null),
    onSelect: () => onSelect(instance.id),
    onStartEditing: () => startEditing(instance),
    rowId: instance.id,
    onRenameKey: () => keyboard.onRenameKey(instance),
    onEditorKey: keyboard.onEditorKey,
  });

  const prBadge = (instance: Instance) => (
    <PrBadge pending={prEvents?.[instance.id]?.pending} provider={prEvents?.[instance.id]?.provider} />
  );

  const childRow = (child: Instance) => (
    <GroupRow
      key={child.id}
      {...groupRowProps(child)}
      isChild
      name={child.tag?.label ?? child.label}
      fullName={renameTitle(child.tag === undefined ? child.label : `${child.tag.label} · ${child.label}`)}
      trailing={
        <>
          {prBadge(child)}
          <RailStatus kind={agentStates[child.id]} instanceId={child.id} isChild />
        </>
      }
      closeButton={<CloseButton onClose={() => onCloseRequest(child)} />}
    />
  );

  const conductorRow = (conductor: ConductorGroup) => {
    const expanded: boolean = !collapsedIds.includes(conductor.id);
    return (
      <Fragment key={conductor.id}>
        <ConductorRow conductor={conductor} expanded={expanded} onToggle={() => onToggleGroup(conductor.id)} />
        {expanded && conductor.children.length > 0 && (
          <Level label={`Sessions of ${conductor.name}`}>{sortByWaiting(conductor.children, agentStates).map(childRow)}</Level>
        )}
      </Fragment>
    );
  };

  const orchestratorRows = groups.map((group) => {
    const expanded: boolean = !collapsedIds.includes(group.id);
    const name: string = group.orchestrator !== undefined ? group.orchestrator.label : remoteLabel(group.remote);
    const state: ChildState | undefined = group.orchestrator && agentStates[group.orchestrator.id];
    return (
      <Fragment key={group.id}>
        <div className="flex w-full shrink-0 items-center">
          <GroupToggle name={name} expanded={expanded} onToggle={() => onToggleGroup(group.id)} />
          {group.orchestrator !== undefined ? (
            <GroupRow
              {...groupRowProps(group.orchestrator)}
              isChild={false}
              name={name}
              fullName={renameTitle(name)}
              trailing={
                <>
                  {prBadge(group.orchestrator)}
                  {state !== undefined && <RailStatus kind={state} instanceId={group.id} />}
                </>
              }
            />
          ) : (
            <button
              type="button"
              aria-current={openRemoteId === group.id || undefined}
              onClick={() => onOpenRemote(group.remote as RemoteOrchestrator)}
              className={`flex h-[37px] min-w-0 flex-1 items-center gap-[8px] rounded-[9px] border px-[9px] text-left text-[13px] ${rowTone(openRemoteId === group.id, undefined)}`}
            >
              <RailIcon name="screen" />
              <span className="min-w-0 flex-1 truncate" title={name}>
                {name}
              </span>
            </button>
          )}
        </div>
        {expanded && group.conductors.length + group.children.length > 0 && (
          <Level label={`Under ${name}`}>
            {group.conductors.map(conductorRow)}
            {sortByWaiting(group.children, agentStates).map(childRow)}
          </Level>
        )}
      </Fragment>
    );
  });

  return (
    <aside
      ref={asideRef}
      aria-label="Instances"
      className="relative flex shrink-0 flex-col gap-[10px] border-r border-border bg-surface p-[18px_12px_12px]"
      style={{ width: `${width}px` }}
    >
      {/* Absolutely positioned and centered on the border-r above, not a flex sibling: a
          real layout-width handle stacked next to that 1px border reads as one thick,
          always-visible bar instead of the thin hairline the rest of the app uses. This
          way only the hover state (a wider hit target than the visible line) is wider. */}
      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        title="Drag to resize"
        className="absolute -right-[3px] top-0 z-10 h-full w-[6px] cursor-col-resize touch-none bg-transparent hover:bg-accent-border/40 active:bg-accent-border/40"
      />
      <div className="flex items-center gap-[10px] px-[9px] pb-[15px] text-[15px] font-bold tracking-[-.02em] text-txt-primary">
        <span
          aria-hidden="true"
          className="grid h-[29px] w-[29px] place-items-center rounded-[8px] bg-ink text-[12px] tracking-[-.08em] text-ink-on"
        >
          MI
        </span>
        Multi-Instance
      </div>
      <div data-move-announcer="" aria-live="polite" className="sr-only">{moveAnnouncement}</div>

      {/* Outside the scroll area, so neither scrolling nor a filter can hide it. */}
      <button
        type="button"
        onClick={onToggleNeeds}
        aria-pressed={needsOpen}
        aria-label={`Needs you, ${needCount} sessions`}
        className={`flex h-[46px] w-full shrink-0 items-center gap-[8px] rounded-[9px] border border-border-strong px-[9px] py-[7px] text-left text-[13px] text-txt-bright ${needsOpen ? "!border-line bg-soft font-[650]" : "hover:bg-soft"}`}
      >
        <RailIcon name="inbox" />
        <strong className="min-w-0 flex-1 truncate font-[650]">Needs you</strong>
        <span className={`tabular-nums ${needCount > 0 ? "text-status-warn" : "text-[11px] font-[650] text-txt-secondary"}`}>{needCount}</span>
      </button>

      <div className="rail-scroll flex min-h-0 flex-1 flex-col overflow-y-auto px-px py-[2px]">
        {onWorkspaceClick !== undefined && (
          <button type="button" onClick={onWorkspaceClick} aria-pressed={workspaceOpen} className={`${NAV_ROW} ${rowTone(workspaceOpen, undefined)}`}>
            <RailIcon name="panel" />
            Workspace
          </button>
        )}
        {(groups.length > 0 || conductors.length > 0) && (
          <>
            <RailLabel>Orchestrators</RailLabel>
            {orchestratorRows}
            {conductors.map(conductorRow)}
          </>
        )}
        <RailLabel>Instances</RailLabel>
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          modifiers={[restrictToVerticalAxis]}
          onDragEnd={handleDragEnd}
        >
          <SortableContext items={normalIds} strategy={verticalListSortingStrategy}>
            {normal.map((instance) => (
              <RailRow
                key={instance.id}
                instance={instance}
                isActive={instance.id === activeInstanceId}
                agentState={agentStates[instance.id]}
                prEventsPending={prEvents?.[instance.id]?.pending}
                prEventsProvider={prEvents?.[instance.id]?.provider}
                isEditing={editingInstanceId === instance.id}
                draftLabel={draftLabel}
                editInputRef={editInputRef}
                onSelect={onSelect}
                onStartEditing={startEditing}
                onDraftLabelChange={setDraftLabel}
                onCommitEditing={commitEditing}
                onCancelEditing={() => setEditingInstanceId(null)}
                onCloseRequest={onCloseRequest}
                keyboard={keyboard}
              />
            ))}
          </SortableContext>
        </DndContext>
        <button type="button" onClick={onAddClick} title="New instance" className={`${NAV_ROW} mt-[8px] border-border text-txt-bright hover:bg-soft`}>
          <Glyph>＋</Glyph>
          New instance
        </button>
      </div>

      <div className="flex shrink-0 flex-col border-t border-border pt-[8px]">
        <button
          type="button"
          onClick={onToggleTheme}
          title={`Switch to ${THEME_LABELS[nextThemePreference(themePreference)]}`}
          className={`${NAV_ROW} border-transparent text-txt-bright hover:bg-soft`}
        >
          <Glyph>◐</Glyph>
          Appearance
          <span className="ml-auto text-[11px] font-[650] text-txt-secondary">{THEME_LABELS[themePreference === "system" ? theme : themePreference]}</span>
        </button>
        <button
          type="button"
          onClick={onToggleHistory}
          aria-pressed={historyOpen}
          className={`${NAV_ROW} text-txt-bright hover:bg-soft ${historyOpen ? "border-line bg-soft font-[650]" : "border-transparent"}`}
        >
          <Glyph>↶</Glyph>
          History
        </button>
        <div ref={updateContainerRef} className="relative">
          <button
            type="button"
            onClick={handleUpdateButtonClick}
            title={
              updateRequired
                ? updateStatus?.blockedReason !== null && updateStatus?.blockedReason !== undefined
                  ? "Required update blocked: open the update screen for details"
                  : "Required update: open the update screen for details"
                : updateStatus?.pendingRestart === true
                  ? "Restart pending: open the update screen for details"
                  : updateStatus?.updateAvailable === true
                    ? "Update available: click for details"
                    : "Check for dashboard updates"
            }
            className={
              updateRequired
                ? `${NAV_ROW} border-transparent bg-diff-removed font-semibold tabular-nums text-on-accent hover:brightness-[1.08]`
                : `${NAV_ROW} relative border-transparent text-txt-bright hover:bg-soft`
            }
          >
            <Glyph>↻</Glyph>
            {updateRequired
              ? updateStatus?.blockedReason !== null && updateStatus?.blockedReason !== undefined
                ? "Update blocked"
                : `Updating in ${formatCountdown(countdownMs)}`
              : "Update"}
            {!updateRequired && updateStatus?.updateAvailable === true && (
              <span className="absolute right-[10px] top-[9px] h-[5px] w-[5px] rounded-full bg-accent" />
            )}
          </button>
          {popoverOpen && updateStatus !== null && updateStatus.updateAvailable && (
            <UpdatePopover
              status={updateStatus}
              applying={applying}
              onSeeWhatsNew={() => {
                setPopoverOpen(false);
                onUpdateClick();
              }}
              onLater={() => setPopoverOpen(false)}
              onUpdateNow={() => {
                setPopoverOpen(false);
                onApplyNow();
              }}
            />
          )}
        </div>
        <button
          type="button"
          onClick={onSettingsClick}
          title="Configure locations"
          className={`${NAV_ROW} border-transparent text-txt-bright hover:bg-soft`}
        >
          <Glyph>⚙</Glyph>
          Settings
        </button>
      </div>
    </aside>
  );
}
