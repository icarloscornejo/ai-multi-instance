import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { api } from "../api";
import { cardStatus, costText, STATUS_WORDS, type CardStatus } from "../boardModel";
import type { PreferredView } from "../hostPrefs";
import { dollars, externalCost, newestEvents } from "../externalData";
import { repoName } from "../history";
import { hookWords } from "../hooks/useAgentStates";
import { useLiveStatus } from "../hooks/useLiveStatus";
import { useSessionData } from "../hooks/useSessionData";
import { describeLiveStatus, formatCompactNumber, PROVIDER_LABELS } from "../liveStatusFormatting";
import { restartBlockReason } from "../restartAction";
import type { AgentStatesResponse, Instance, SessionTab } from "../types";
import { errorTextClassName, type StatusKind } from "../ui";
import { BranchGitLine } from "./BranchGitLine";
import { ConversationBoundary } from "./ConversationBoundary";
import { ConversationPanel } from "./ConversationPanel";
import type { SessionTabKey } from "./WorkspaceViews";
import { EventLink, onTabListKeyDown, SessionContext, TabContent } from "./ExternalData";
import { linkClassName } from "./Markdown";
import { Modal } from "./Modal";
import { Button, IconButton, MetricRow, SectionHeader, StatusLabel } from "./primitives";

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
  // null: the open tab exists only here.
  onOpenFull: (tab: SessionTabKey | null) => void;
  onSendKey: (data: string) => void;
  onRestart: () => void;
  onCancelSession: () => void;
  onDetach: () => Promise<void>;
}

// The built-in tabs; external ones are keyed apart so a producer cannot shadow them.
const TERMINAL = "terminal";
const CONVERSATION = "conversation";
const DETAILS = "details";
const externalKey = (tab: SessionTab): string => `external:${tab.name}`;

const minutesSince = (iso: string): number => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60_000));
const eventClock = (time: number): string => new Date(time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
const ghostClassName = "border-transparent! bg-transparent! hover:bg-soft! max-[767px]:min-h-[40px]";

function Section({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <section className="flex flex-col gap-[10px] text-[12px]">
      <SectionHeader>{title}</SectionHeader>
      {children}
    </section>
  );
}

// The panel's header, bands and tabs. The terminal below it is the child's own from App's pool,
// so there is never a second socket: the other tabs only hide it. Keyed by child id: nothing
// carries over on j and k.
export function SessionPanel(props: SessionPanelProps) {
  const { child, entry, restartPending, isMobile, onStep, onClose, parentName } = props;
  const { liveStatus, gitBranch } = useLiveStatus(child.id, true);
  const { data, unreachable } = useSessionData(child.id);
  const [chosenTab, setChosenTab] = useState<string>(props.initialView);
  const [confirmDetach, setConfirmDetach] = useState<boolean>(false);
  const [detachError, setDetachError] = useState<string | null>(null);
  const [detaching, setDetaching] = useState<boolean>(false);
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

  const status: CardStatus = cardStatus(entry);
  const provider = liveStatus?.provider ?? child.provider;
  const hookWord = entry === undefined ? undefined : hookWords({ [child.id]: entry })[child.id];
  const restartBlocked: string | null = restartBlockReason(hookWord, restartPending, provider);
  const title: string = child.tag?.label ?? child.label;
  const cost: string | null = costText(liveStatus ?? undefined, data);

  // The answer box goes by MI's own reading, or a reported state would hide an open question.
  const seen: CardStatus = cardStatus(entry && { ...entry, reported: undefined });
  const since: string | undefined = seen === "waiting" ? (entry?.needSince ?? entry?.updatedAt) : entry?.updatedAt;
  const need =
    seen === "waiting" || seen === "stalled" ? { status: seen, minutes: since === undefined ? null : minutesSince(since) } : null;

  const externalTabs: SessionTab[] = data?.snapshot?.tabs ?? [];
  const tabs: { key: string; name: string }[] = [
    { key: TERMINAL, name: "Terminal" },
    // The panel has no Conversation tab on a phone.
    ...(isMobile || !props.conversation ? [] : [{ key: CONVERSATION, name: "Conversation" }]),
    { key: DETAILS, name: "Details" },
    ...externalTabs.map((tab) => ({
      key: externalKey(tab),
      name: tab.name.trim().toLowerCase() === CONVERSATION ? `${tab.name} (external)` : tab.name,
    })),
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
  // A producer can drop the chosen tab between two polls.
  const index: number = Math.max(0, tabs.findIndex((tab) => tab.key === chosenTab));
  const selected: string = tabs[index].key;
  const onTerminal: boolean = selected === TERMINAL;
  const external: SessionTab | undefined = externalTabs.find((tab) => externalKey(tab) === selected);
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

  const renderDetails = (): ReactElement => {
    const live = liveStatus?.available ? liveStatus : null;
    const view = describeLiveStatus(liveStatus, child.provider);
    const fiveHour = view.kind === "data" ? view.fiveHour : null;
    const branch: string | null = liveStatus?.branch ?? gitBranch ?? child.worktree?.branch ?? null;
    const snapshot = data?.snapshot;
    const budget: number | undefined = snapshot?.budget;
    const reported: string | null = snapshot ? externalCost(live ?? undefined, snapshot) : null;
    const nativeCost: number = live?.sessionCostUsd ?? 0;
    const events = snapshot?.events ?? [];
    const tokens: number = (live?.inputTokens ?? 0) + (live?.outputTokens ?? 0);
    const model: string | null = live?.model ?? child.model;
    return (
      <>
        <h2 className="text-[16px] font-[650] tracking-[-.02em] text-txt-primary">Instance details</h2>
        <Section title="Session">
          {status !== "none" && <StatusLabel kind={STATUS_WORDS[status] as StatusKind} instanceId={child.id} showDot />}
          <MetricRow label="Provider" value={PROVIDER_LABELS[provider]} />
          {model !== null && <MetricRow label="Model" value={model} />}
          <MetricRow label="Uptime" value={`${minutesSince(child.createdAt)}m`} />
        </Section>
        {child.tag !== undefined && (
          <Section title="Label">
            <span className="font-mono">{child.tag.label}</span>
            {child.tag.link !== undefined && /^https?:\/\//i.test(child.tag.link) && (
              <a href={child.tag.link} target="_blank" rel="noopener noreferrer" className={linkClassName}>
                View label link
              </a>
            )}
          </Section>
        )}
        <Section title="Location">
          <div className="font-mono">
            workspace / {repoName(child.worktree?.sourcePath ?? child.locationPath)}
            {child.worktree !== undefined && " / worktree"}
          </div>
          {branch !== null && <MetricRow label="Branch" value={branch} />}
          <BranchGitLine liveStatus={liveStatus} branch={branch ?? undefined} sizeClass="text-[11px]" />
        </Section>
        {live !== null && (
          <Section title="Provider status">
            {live.contextPct !== undefined && Number.isFinite(live.contextPct) && (
              <MetricRow label="Context" value={`${Math.round(live.contextPct)}%`} meterFraction={live.contextPct / 100} />
            )}
            {fiveHour !== null && <MetricRow label="5-hour limit" value={`${Math.round(fiveHour.pct)}%`} meterFraction={fiveHour.pct / 100} />}
            {provider === "gemini" && view.kind === "data" && view.fiveHour === null && view.sevenDay === null && <MetricRow label="Usage" value="Unknown" />}
            {nativeCost > 0 ? (
              <MetricRow label="Session cost" value={dollars(nativeCost)} />
            ) : (
              tokens > 0 && <MetricRow label="Tokens" value={formatCompactNumber(tokens)} />
            )}
          </Section>
        )}
        {(budget !== undefined || reported !== null) && (
          <Section title="External budget">
            {reported !== null && <MetricRow label="External cost" value={reported} />}
            {budget !== undefined && (
              <MetricRow
                label="Budget"
                value={dollars(budget)}
                meterFraction={nativeCost > 0 && budget > 0 ? nativeCost / budget : undefined}
              />
            )}
          </Section>
        )}
        {events.length > 0 && (
          <Section title="External events">
            <ul aria-label="External events" className="flex flex-col gap-[10px]">
              {newestEvents(events).map((event, position) => (
                <li key={position}>
                  {eventClock(event.time)} · <EventLink event={event} />
                </li>
              ))}
            </ul>
          </Section>
        )}
        <Section title="Actions">
          <Button onClick={sendCtrlC}>Send Ctrl+C</Button>
          <Button onClick={props.onRestart} disabled={restartBlocked !== null} title={restartBlocked ?? undefined}>
            Restart
          </Button>
          <Button
            onClick={() => {
              setDetachError(null);
              setConfirmDetach(true);
            }}
          >
            Detach from orchestrator
          </Button>
          <Button variant="danger" onClick={props.onCancelSession}>
            Cancel session
          </Button>
        </Section>
      </>
    );
  };

  return (
    // On the terminal tab the block is capped so long external data never pushes the terminal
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
            {status === "none" ? <span>No status</span> : <StatusLabel kind={STATUS_WORDS[status] as StatusKind} instanceId={child.id} showDot />}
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
          onClick={() => props.onOpenFull(external === undefined ? (selected as SessionTabKey) : null)}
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
          data-external=""
          className="flex min-h-0 flex-1 flex-col gap-[16px] overflow-auto p-[22px] text-[13px] text-txt-primary [overflow-wrap:anywhere] *:shrink-0"
        >
          {external === undefined ? (
            renderDetails()
          ) : (
            <>
              <h3 className="text-[10px] font-bold uppercase tracking-[.09em] text-txt-secondary">External data · {external.type}</h3>
              <TabContent tab={external} panel />
            </>
          )}
        </div>
      )}
      {confirmDetach && (
        <Modal
          title="Detach session"
          onClose={() => setConfirmDetach(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirmDetach(false)}>
                Keep linked
              </Button>
              <Button
                variant="primary"
                disabled={detaching}
                onClick={() => {
                  setDetaching(true);
                  void props.onDetach().catch((error: Error) => {
                    setDetachError(error.message);
                    setDetaching(false);
                  });
                }}
              >
                Detach
              </Button>
            </>
          }
        >
          <p className="text-[12.5px] leading-[1.5] text-txt-body">
            <strong className="text-txt-bright">{title}</strong> keeps running as a normal instance. Its orchestrator no longer
            manages it.
          </p>
          {detachError !== null && <div className={errorTextClassName}>{detachError}</div>}
        </Modal>
      )}
    </div>
  );
}
