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
import type { AgentState, Instance, PrEventsResponse, UpdateStatus } from "../types";
import { prEventsBadgeText, prEventsBadgeTitle } from "../prEvents";
import { agentStateLabel, agentStateTone, sortByWaiting } from "../agentState";
import type { Theme } from "../theme";
import {
  getHostCollapsedOrchestrators,
  getHostRailWidth,
  setHostCollapsedOrchestrators,
  setHostRailWidth,
} from "../hostPrefs";
import { groupInstances, reorderNormal } from "../railGroups";
import { formatCountdown } from "../ui";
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
  agentStates: Record<string, AgentState>;
  prEvents?: PrEventsResponse;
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
}

interface RailRowProps {
  instance: Instance;
  isActive: boolean;
  agentState: AgentState | undefined;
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
      className={`group relative flex h-[37px] w-full shrink-0 items-center gap-[8px] rounded-[9px] border px-[10px] text-[13px] ${rowTone(isActive, agentState)} ${isDragging ? "z-10 opacity-80" : ""}`}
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
          <span
            ref={labelSpanRef}
            className="min-w-0 flex-1 truncate cursor-text select-none"
            title={renameTitle(instance.label)}
          >
            {instance.label}
          </span>
          <PrBadge pending={prEventsPending} provider={prEventsProvider} />
          {agentState !== undefined && (
            <span className={`shrink-0 text-[11px] font-semibold ${agentStateTone(agentState)}`}>
              {agentStateLabel(agentState)}
            </span>
          )}
        </button>
      )}
      {!isEditing && <CloseButton onClose={() => onCloseRequest(instance)} />}
    </div>
  );
}

const renameTitle = (name: string): string => `${name} (double-click to rename)`;

function rowTone(isActive: boolean, agentState: AgentState | undefined): string {
  const base: string = isActive
    ? "border-line bg-soft font-semibold text-txt-bright"
    : "border-transparent text-txt-secondary hover:bg-soft hover:text-txt-body";
  return `${base} ${agentState === "waiting" && !isActive ? "bg-status-warn/10" : ""}`;
}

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
      className="w-0 shrink-0 overflow-hidden text-[12px] leading-none text-txt-secondary opacity-0 transition-[width,opacity] hover:text-diff-removed group-hover:w-[12px] group-hover:opacity-100 focus-visible:w-[12px] focus-visible:opacity-100"
    >
      ✕
    </button>
  );
}

// Orchestrator and child rows: never draggable, so they select through a native button.
function GroupRow({
  isChild,
  leading,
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
  leading?: ReactNode;
  trailing: ReactNode;
  closeButton?: ReactNode;
  name: string;
  fullName: string;
  isActive: boolean;
  agentState: AgentState | undefined;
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
      className={`group flex w-full shrink-0 items-center rounded-[9px] border pr-[10px] ${
        isChild ? "h-[32px] text-[12px]" : "h-[37px] pl-[3px] text-[13px]"
      } ${rowTone(isActive, agentState)}`}
    >
      {leading}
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
            className={`flex h-full min-w-0 flex-1 items-center gap-[6px] text-left ${isChild ? "pl-[27px]" : "pl-[6px]"}`}
          >
            <span className="min-w-0 flex-1 select-none truncate" title={fullName}>
              {name}
            </span>
            {trailing}
          </button>
          {closeButton}
        </>
      )}
    </div>
  );
}

function ChildStatus({ agentState }: { agentState: AgentState | undefined }) {
  if (agentState !== undefined) {
    return (
      <span className="shrink-0 capitalize">
        <StatusLabel kind={agentState} showDot />
      </span>
    );
  }
  return (
    <span className="inline-flex shrink-0 items-center gap-[6px] text-[11px] font-semibold text-txt-secondary">
      <span data-dot="" aria-hidden="true" className="h-[6px] w-[6px] rounded-full bg-current" />
      Unknown
    </span>
  );
}

function RailLabel({ children }: { children: ReactNode }) {
  return (
    <div className="shrink-0 px-[9px] pb-[7px] pt-[12px] text-[10px] font-bold uppercase tracking-[.08em] text-txt-secondary">
      {children}
    </div>
  );
}

export function InstanceRail({
  instances,
  activeInstanceId,
  agentStates,
  prEvents,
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
  onToggleTheme,
  onEditingChange,
  needCount,
  needsOpen,
  onToggleNeeds,
  historyOpen,
  onToggleHistory,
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

  const { groups, normal } = groupInstances(instances);
  const normalIds: string[] = normal.map((instance) => instance.id);
  const [collapsedIds, setCollapsedIds] = useState<string[]>(getHostCollapsedOrchestrators);

  const toggleCollapsed = (orchestratorId: string): void => {
    const next: string[] = collapsedIds.includes(orchestratorId)
      ? collapsedIds.filter((id) => id !== orchestratorId)
      : [...collapsedIds, orchestratorId];
    setCollapsedIds(next);
    setHostCollapsedOrchestrators(next);
  };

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

  const orchestratorRows = groups.map(({ orchestrator, children }) => {
    const expanded: boolean = !collapsedIds.includes(orchestrator.id);
    const waiting: number = children.filter((child) => agentStates[child.id] === "waiting").length;
    return (
      <Fragment key={orchestrator.id}>
        <GroupRow
          {...groupRowProps(orchestrator)}
          isChild={false}
          name={orchestrator.label}
          fullName={renameTitle(orchestrator.label)}
          leading={
            <button
              type="button"
              onClick={() => toggleCollapsed(orchestrator.id)}
              aria-expanded={expanded}
              aria-label={`${expanded ? "Collapse" : "Expand"} ${orchestrator.label}`}
              className="h-[30px] w-[22px] shrink-0 rounded-[6px] text-txt-secondary hover:text-txt-bright"
            >
              {expanded ? "⌄" : "›"}
            </button>
          }
          trailing={
            <>
              {prBadge(orchestrator)}
              <span title={`${children.length} child sessions`} className="shrink-0 text-[11px] font-semibold tabular-nums text-txt-secondary">
                {children.length}
              </span>
              <span
                title={`${waiting} waiting`}
                className={`shrink-0 text-[11px] font-semibold tabular-nums ${waiting > 0 ? "text-status-warn" : "text-txt-secondary"}`}
              >
                {waiting} waiting
              </span>
            </>
          }
        />
        {expanded &&
          sortByWaiting(children, agentStates).map((child) => (
            <GroupRow
              key={child.id}
              {...groupRowProps(child)}
              isChild
              name={child.tag?.label ?? child.label}
              fullName={renameTitle(child.tag === undefined ? child.label : `${child.tag.label} · ${child.label}`)}
              trailing={
                <>
                  {prBadge(child)}
                  <ChildStatus agentState={agentStates[child.id]} />
                </>
              }
              closeButton={<CloseButton onClose={() => onCloseRequest(child)} />}
            />
          ))}
      </Fragment>
    );
  });

  return (
    <aside
      ref={asideRef}
      aria-label="Instances"
      className="relative flex shrink-0 flex-col border-r border-border bg-surface p-[14px_12px]"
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
        className={`flex h-[37px] w-full shrink-0 items-center rounded-[9px] border px-[10px] text-left text-[13px] font-semibold ${rowTone(needsOpen, undefined)}`}
      >
        <span className="flex-1">Needs you</span>
        <span className={`text-[11px] tabular-nums ${needCount > 0 ? "text-status-warn" : "text-txt-secondary"}`}>{needCount}</span>
      </button>

      {/* One scroll for both sections; with no orchestrators the heading stays pinned above it. */}
      {groups.length === 0 && <RailLabel>Instances</RailLabel>}
      <div className="rail-scroll flex min-h-0 flex-1 flex-col overflow-y-auto">
        {groups.length > 0 && (
          <>
            <RailLabel>Orchestrators</RailLabel>
            {orchestratorRows}
            <RailLabel>Instances</RailLabel>
          </>
        )}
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
      </div>

      {/* Pinned under the list, not scrolling with it: unlike the old horizontal strip
          (Chrome-style, scrolled out of view with many tabs), a vertical rail with many
          instances would otherwise push this below the fold. */}
      <button
        type="button"
        onClick={onAddClick}
        title="New instance"
        className="mt-[6px] flex h-[36px] shrink-0 items-center gap-[8px] rounded-md border border-border bg-raised px-[10px] text-[13px] text-txt-secondary hover:bg-raised-2 hover:text-txt-bright"
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 5v14M5 12h14" />
        </svg>
        New instance
      </button>

      <div className="mt-[10px] flex flex-col gap-[2px] border-t border-border pt-[10px]">
        <button
          type="button"
          onClick={onToggleTheme}
          title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          className="flex h-[37px] w-full items-center gap-[8px] rounded-[9px] px-[9px] text-[13px] text-txt-secondary hover:bg-soft"
        >
          {theme === "dark" ? (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
            </svg>
          ) : (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
            </svg>
          )}
          Appearance
          <span className="ml-auto text-[11px] font-semibold text-txt-secondary">{theme === "dark" ? "Dark" : "Light"}</span>
        </button>
        <button
          type="button"
          onClick={onToggleHistory}
          aria-pressed={historyOpen}
          className={`flex h-[37px] w-full items-center gap-[8px] rounded-[9px] px-[9px] text-[13px] hover:bg-soft ${historyOpen ? "bg-soft font-semibold text-txt-bright" : "text-txt-secondary"}`}
        >
          <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 3" />
          </svg>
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
                ? "flex h-[37px] w-full items-center gap-[8px] rounded-[9px] bg-diff-removed px-[9px] text-[13px] font-semibold tabular-nums text-on-accent hover:brightness-[1.08]"
                : "relative flex h-[37px] w-full items-center gap-[8px] rounded-[9px] px-[9px] text-[13px] text-txt-secondary hover:bg-soft"
            }
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M20 6v5h-5" />
              <path d="M19 11a7 7 0 1 0 1 4" />
            </svg>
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
          className="flex h-[37px] w-full items-center gap-[8px] rounded-[9px] px-[9px] text-[13px] text-txt-secondary hover:bg-soft"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
          Settings
        </button>
      </div>
    </aside>
  );
}
