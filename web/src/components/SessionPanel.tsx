import { useEffect, useRef, useState, type ReactElement } from "react";
import { childStatus, costText } from "../childSession";
import type { PreferredView } from "../hostPrefs";
import { hookWords } from "../hooks/useAgentStates";
import { useLiveStatus } from "../hooks/useLiveStatus";
import { useSessionData } from "../hooks/useSessionData";
import { PROVIDER_LABELS } from "../liveStatusFormatting";
import type { AgentStatesResponse, Instance, PrEventsResponse, UpdateInstancePayload } from "../types";
import { ConversationBoundary } from "./ConversationBoundary";
import { ConversationPanel } from "./ConversationPanel";
import type { SessionTabKey } from "./WorkspaceViews";
import { onTabListKeyDown, SessionContext } from "./ExternalData";
import { Button, IconButton, StatusLabel } from "./primitives";
import { InspectorContent } from "./Sidebar";

interface SessionPanelProps {
  child: Instance;
  // The orchestrator's name.
  parentName?: string;
  entry: AgentStatesResponse[string] | undefined;
  restartPending: boolean;
  isMobile: boolean;
  // False while reading is turned off for this session.
  conversation: boolean;
  onConversationDisabled: () => void;
  onStep: (step: 1 | -1) => void;
  onClose: () => void;
  // The tab the panel opens on.
  initialView: PreferredView;
  onChooseView: (view: PreferredView) => void;
  // App shows the child's terminal only then: one connected while hidden would be sized 80x24.
  onTerminalShown: (shown: boolean) => void;
  onFocusTerminal: () => void;
  onOpenFull: (tab: SessionTabKey) => void;
  onSendKey: (data: string) => void;
  onRestart: () => void;
  onCancelSession: () => void;
  onDetach: (instanceId: string) => Promise<void>;
  onUpdate: (instanceId: string, payload: UpdateInstancePayload) => void;
  prEventsInfo?: PrEventsResponse[string];
}

const TERMINAL = "terminal";
const CONVERSATION = "conversation";
const DETAILS = "details";

const minutesSince = (iso: string): number => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60_000));
const ghostClassName = "border-transparent! bg-transparent! hover:bg-soft! max-[767px]:min-h-[40px]";

// The panel's header, bands and tabs. The terminal below it is the child's own from App's pool,
// so there is never a second socket: the other tabs only hide it. Keyed by child id: nothing
// carries over on j and k.
export function SessionPanel(props: SessionPanelProps) {
  const { child, entry, restartPending, isMobile, onStep, onClose, parentName } = props;
  const { liveStatus, gitBranch } = useLiveStatus(child.id, true);
  const { data, unreachable } = useSessionData(child.id);
  const [chosenTab, setChosenTab] = useState<string>(props.initialView);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const handlersRef = useRef({ onStep, onClose });
  handlersRef.current = { onStep, onClose };

  // Takes the keyboard without handing it to the terminal.
  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as Element | null;
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      // xterm types into a textarea, so the terminal keeps Escape, j and k.
      if (target?.closest?.("input,textarea,select,[contenteditable]")) return;
      // Another dialog is on top: the panel itself is the only one allowed.
      if (document.querySelector("[aria-modal]:not([data-session-panel])") !== null) return;
      const { onStep: step, onClose: close } = handlersRef.current;
      const action = event.key === "Escape" ? close : event.key === "j" ? () => step(1) : event.key === "k" ? () => step(-1) : null;
      if (action === null) return;
      // Capture phase: runs before a modal removes itself and keeps Needs you's own Escape out.
      event.preventDefault();
      event.stopPropagation();
      action();
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, []);

  const status = childStatus(entry);
  const provider = liveStatus?.provider ?? child.provider;
  const hookWord = entry === undefined ? undefined : hookWords({ [child.id]: entry })[child.id];
  const title: string = child.tag?.label ?? child.label;
  const cost: string | null = costText(liveStatus ?? undefined);

  // The answer box goes by MI's own reading, or a reported state would hide an open question.
  const seen = childStatus(entry && { ...entry, reported: undefined });
  const since: string | undefined = seen === "waiting" ? (entry?.needSince ?? entry?.updatedAt) : entry?.updatedAt;
  const need =
    seen === "waiting" || seen === "stalled" ? { status: seen, minutes: since === undefined ? null : minutesSince(since) } : null;

  const tabs: { key: string; name: string }[] = [
    { key: TERMINAL, name: "Terminal" },
    // The panel has no Conversation tab on a phone.
    ...(isMobile || !props.conversation ? [] : [{ key: CONVERSATION, name: "Conversation" }]),
    { key: DETAILS, name: "Details" },
  ];
  // Only a click (or Enter and Space) saves: arrowing through the tabs picks nothing.
  const choose = (key: string): void => {
    setChosenTab(key);
    if (key === TERMINAL || key === CONVERSATION) props.onChooseView(key);
  };
  // Only for now, like the full view: an unavailable conversation keeps the stored choice.
  const openTerminal = (focusTerminal?: boolean): void => {
    setChosenTab(TERMINAL);
    if (focusTerminal) props.onFocusTerminal();
    else document.getElementById("session-tab-0")?.focus();
  };
  // Conversation can be turned off while it is the chosen tab.
  const index: number = Math.max(0, tabs.findIndex((tab) => tab.key === chosenTab));
  const selected: string = tabs[index].key;
  const onTerminal: boolean = selected === TERMINAL;
  const terminalSeenRef = useRef<boolean>(false);
  useEffect(() => {
    terminalSeenRef.current ||= onTerminal;
    props.onTerminalShown(onTerminal);
    return () => props.onTerminalShown(false);
  }, [onTerminal]);
  // A terminal that never connected would drop the key unseen: show it first.
  const sendCtrlC = (): void => {
    if (!terminalSeenRef.current) setChosenTab(TERMINAL);
    props.onSendKey("\u0003");
  };

  return (
    // On the terminal tab the block is capped so a long question never pushes the terminal
    // away. The other tabs take the whole panel and hide what follows (terminal and key bar).
    <div
      className={`flex min-h-0 flex-col bg-panel text-[13px] leading-[normal] text-txt-primary ${
        onTerminal ? "max-h-[60%] shrink-0" : "flex-1 [&~*]:hidden!"
      }`}
    >
      <div className="flex shrink-0 items-start gap-[12px] border-b border-line px-[20px] py-[19px] max-[767px]:flex-wrap max-[767px]:gap-[5px] max-[767px]:p-[14px]">
        <div className="min-w-0 flex-1 break-words max-[767px]:basis-full">
          <h2
            id="session-panel-title"
            ref={titleRef}
            tabIndex={-1}
            className="text-[20px] font-[650] leading-[normal] tracking-[-.02em] text-txt-primary outline-none! max-[767px]:text-[18px]"
          >
            {title}
          </h2>
          <div className="mt-[6px] text-[12px] text-txt-secondary">
            {child.label}
            {parentName !== undefined && ` · ${parentName}`}
          </div>
          <div className="mt-[7px] flex flex-wrap items-center gap-[10px] text-[12px] text-txt-secondary">
            {status === undefined ? <span>No status</span> : <StatusLabel kind={status} instanceId={child.id} />}
            <span className="mt-[6px]">
              {PROVIDER_LABELS[provider]}
              {cost !== null && ` · ${cost}`}
            </span>
          </div>
        </div>
        <IconButton label="Previous session" className={`min-w-[30px]! ${ghostClassName}`} onClick={() => onStep(-1)}>
          ‹
        </IconButton>
        <IconButton label="Next session" className={`min-w-[30px]! ${ghostClassName}`} onClick={() => onStep(1)}>
          ›
        </IconButton>
        <Button
          className="max-[767px]:min-h-[40px]"
          onClick={() => props.onOpenFull(selected as SessionTabKey)}
        >
          Open full
        </Button>
        <IconButton label="Close panel" className={ghostClassName} onClick={onClose}>
          ✕
        </IconButton>
      </div>
      <div className="min-h-0 overflow-y-auto *:shrink-0">
        <SessionContext instanceId={child.id} data={data} unreachable={unreachable} state={entry?.state} need={need} />
      </div>
      <div
        role="tablist"
        aria-label="Session views"
        onKeyDown={(event) => onTabListKeyDown(event, index, tabs.length, (next) => setChosenTab(tabs[next].key))}
        className="flex shrink-0 gap-[4px] overflow-x-auto border-b border-line bg-panel px-[15px]"
      >
        {tabs.map((tab, position) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            id={`session-tab-${position}`}
            aria-selected={position === index}
            // The terminal is a sibling of this block, not a panel of its own.
            aria-controls={onTerminal ? undefined : "session-tabpanel"}
            tabIndex={position === index ? 0 : -1}
            onClick={() => choose(tab.key)}
            // The focus ring is drawn inwards: the scrolling bar would clip an outer one.
            className={`whitespace-nowrap border-b-2 px-[11px] py-[12px] text-[13px] leading-[normal] focus-visible:-outline-offset-2! ${
              position === index ? "border-ink font-[650] text-txt-primary" : "border-transparent text-txt-secondary"
            }`}
          >
            {tab.name}
          </button>
        ))}
      </div>
      {selected === CONVERSATION && (
        <ConversationBoundary instanceId={child.id} id="session-tabpanel" onOpenTerminal={openTerminal}>
          <ConversationPanel
            instanceId={child.id}
            id="session-tabpanel"
            wait={entry?.wait}
            turn={entry?.turnStartedAt}
            onOpenTerminal={openTerminal}
            onDisabled={props.onConversationDisabled}
          />
        </ConversationBoundary>
      )}
      {!onTerminal && selected !== CONVERSATION && (
        <div
          role="tabpanel"
          id="session-tabpanel"
          aria-labelledby={`session-tab-${index}`}
          tabIndex={0}
          className="flex min-h-0 flex-1 flex-col gap-[16px] overflow-auto p-[22px] text-[13px] text-txt-primary [overflow-wrap:anywhere] *:shrink-0"
        >
          <InspectorContent
            instance={child}
            liveStatus={liveStatus}
            gitBranch={gitBranch ?? child.worktree?.branch ?? null}
            onUpdate={props.onUpdate}
            prEventsInfo={props.prEventsInfo}
            agentState={hookWord}
            restartPending={restartPending}
            onRestartRequest={props.onRestart}
            onDeleteRequest={props.onCancelSession}
            onDetach={props.onDetach}
          />
          {/* On desktop this is the only Ctrl+C button. */}
          <Button onClick={sendCtrlC}>Send Ctrl+C</Button>
        </div>
      )}
    </div>
  );
}
