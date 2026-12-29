import { useEffect, useLayoutEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { conversationScale } from "../hostPrefs";
import { useConversationWidth, useTextSize } from "../hooks/useHostPrefs";
import { useIsMobile } from "../hooks/useIsMobile";
import { ConversationEdges } from "./ConversationEdges";
import { CONVERSATION_DISABLED } from "../../../server/src/conversationFlags";
import { conversationOutbox, hidden, useOutbox, type Outgoing } from "../conversationOutbox";
import { conversationStore, sensitiveActionsAllowed, useConversation, type ConversationState } from "../conversationStore";
import { canCompose, clockTime, conversationView, heldRows, type ConversationNotice } from "../conversationView";
import { ConversationComposer, SendRefusal, type Refusal } from "./ConversationComposer";
import { CLOSED_TITLE, ClosedRequest, ConversationRequest, usePendingRequest } from "./ConversationRequest";
import { useThreadScroll } from "../hooks/useThreadScroll";
import type { OnRead } from "../hooks/usePhoneRow";
import type { ConversationIdentity, WaitEvidence } from "../types";
import { ArrivalContext, OWN_MESSAGE, Thread } from "./ConversationThread";
import { Icon } from "./ConversationTool";
import { Button } from "./primitives";

const AGENTS: Record<ConversationIdentity["provider"], string> = { claude: "Claude", codex: "Codex", cursor: "Cursor", gemini: "Gemini", custom: "Agent" };

const DELIVERY: Record<Outgoing["phase"], string> = {
  waiting: "Sending…",
  sending: "Sending…",
  queued: "Queued",
  sent: "Sent, not yet in the transcript",
  uncertain: "Not confirmed. MI will not send it again: check the terminal.",
  failed: "Failed",
};

// A message not in the transcript yet, drawn like the person's own so it does not jump when it is.
function LocalRow({ conversationKey, message }: { conversationKey: string; message: Outgoing }): ReactNode {
  const { actionId, phase, detail, files } = message;
  const [problem, setProblem] = useState<string>();
  const failed: boolean = phase === "failed";
  return (
    <article aria-label="You" className={`${OWN_MESSAGE} text-[15px] leading-[1.55] text-txt-primary`}>
      <p className="sr-only">You</p>
      {failed && <p className="text-[13px] text-diff-removed">{`Failed: ${detail ?? "it was not typed."}`}</p>}
      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
        {message.text || `${files.length} image${files.length === 1 ? "" : "s"}`}
      </p>
      {failed ? (
        <div className="mt-[6px] flex flex-wrap items-center gap-[8px] text-[13px]">
          <Button
            onClick={(event) => {
              keepFocus(event.currentTarget, "log");
              conversationOutbox.retry(conversationKey, actionId);
            }}
          >
            Retry
          </Button>
          <Button
            onClick={(event) => {
              const panel: HTMLElement | null = event.currentTarget.closest<HTMLElement>('[role="tabpanel"]');
              const why: string | undefined = conversationOutbox.takeBack(conversationKey, actionId, conversationKey);
              setProblem(why);
              if (why === undefined) panel?.querySelectorAll<HTMLElement>('[aria-label="Message"]')[0]?.focus();
            }}
          >
            Edit
          </Button>
          <Button
            onClick={(event) => {
              keepFocus(event.currentTarget, "log");
              conversationOutbox.remove(conversationKey, actionId);
            }}
          >
            Delete
          </Button>
          {problem !== undefined && <span role="status">{problem}</span>}
        </div>
      ) : (
        <p className={`text-[12px] ${phase === "uncertain" ? "text-status-warn" : "text-txt-secondary"}`}>{DELIVERY[phase]}</p>
      )}
    </article>
  );
}

// The pressed button goes away: the focus stays on what held it.
const keepFocus = (button: HTMLElement, role: "log" | "tabpanel"): void =>
  button.closest<HTMLElement>(`[role="${role}"]`)?.focus();

const historyRow: string = "flex flex-wrap items-center justify-center gap-[12px] text-[12px] text-txt-secondary";

// The top of the thread: what there is of the history before the first message.
function History({ state, instanceId }: { state: ConversationState; instanceId: string }): ReactNode {
  const { before, incomplete, loadingOlder, pageFailed, stale } = state;
  const store = conversationStore(instanceId);
  const older = (label: string): ReactNode => (
    <Button
      disabled={stale}
      onClick={(event) => {
        keepFocus(event.currentTarget, "log");
        void store.loadOlder();
      }}
    >
      {label}
    </Button>
  );
  return (
    <>
      {incomplete && (
        <div className={`${historyRow} border-b border-dashed border-line2 pb-[8px]`}>
          Older history is missing
          <Button
            onClick={(event) => {
              keepFocus(event.currentTarget, "log");
              store.retry();
            }}
          >
            Retry
          </Button>
        </div>
      )}
      {before !== null && (
        <div className={historyRow}>
          {loadingOlder ? (
            "Loading earlier messages"
          ) : pageFailed ? (
            <>
              Could not load earlier messages
              {older("Retry")}
            </>
          ) : (
            older("Load earlier messages")
          )}
        </div>
      )}
    </>
  );
}

// Nothing for a moment: a quick load must not flash a skeleton.
const SKELETON_AFTER_MS = 300;

function Loading(): ReactNode {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SKELETON_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!shown) return null;
  return (
    <div className="convo convo-band flex flex-col gap-[14px] py-[20px]">
      <span className="sr-only">Loading conversation</span>
      {["w-[40%] self-end", "w-[85%]", "w-[70%]", "w-[55%] self-end", "w-[80%]"].map((shape) => (
        <div key={shape} aria-hidden="true" className={`skel h-[16px] ${shape}`} />
      ))}
    </div>
  );
}

interface NoticeProps {
  notice: ConversationNotice;
  docked: boolean;
  onRetry: () => void;
  onOpenTerminal: (focusTerminal?: boolean) => void;
}

export function Notice({ notice, docked, onRetry, onOpenTerminal }: NoticeProps): ReactNode {
  return (
    <div
      className={
        docked
          ? "convo convo-band my-[12px] flex flex-wrap items-center gap-[12px] rounded-md border border-line2 bg-panel2 px-[12px] py-[8px]"
          : "convo m-auto flex max-w-[480px] flex-col items-center gap-[10px] p-[20px] text-center"
      }
    >
      {notice.welcome && <Icon name="author" size={32} />}
      <div className={`min-w-0 break-words text-[13px] text-txt-secondary ${docked ? "flex-[1_1_180px]" : ""}`}>
        <strong className={`block ${notice.welcome ? "text-[19px]" : "text-[15px]"} ${notice.warn ? "text-status-warn" : "text-txt-primary"}`}>
          {notice.busy && <span aria-hidden="true" className="spinner mr-[8px] inline-block align-[-2px] motion-reduce:!animate-none" />}
          {notice.title}
        </strong>
        {notice.detail}
      </div>
      {notice.retry && (
        <Button
          onClick={(event) => {
            keepFocus(event.currentTarget, "tabpanel");
            onRetry();
          }}
        >
          Retry
        </Button>
      )}
      {notice.terminal && (
        <Button variant="primary" onClick={() => onOpenTerminal(notice.focusTerminal)}>
          Open Terminal
        </Button>
      )}
    </div>
  );
}

// Shared with the panel's error fallback. pb-safe: a phone has no key bar under this tab. On touch,
// everything to tap is 44 px.
export const panelClassName: string =
  "pb-safe flex min-h-0 min-w-0 flex-1 bg-terminal pointer-coarse:[&_button]:min-h-[var(--convo-touch,44px)] pointer-coarse:[&_button]:min-w-[var(--convo-touch,44px)] pointer-coarse:[&_summary]:min-h-[var(--convo-touch,44px)]";

interface ConversationPanelProps {
  instanceId: string;
  id?: string;
  wait?: WaitEvidence;
  // The turn the agent is on, when it is running one.
  turn?: string;
  onOpenTerminal: (focusTerminal?: boolean) => void;
  // The server turned the view off.
  onDisabled: () => void;
  // Desktop, full view: the column's edges can be dragged. Else it uses all the width.
  resizable?: boolean;
  // Phone: the person's scrolling, for the row over the thread.
  onRead?: OnRead;
}

export function ConversationPanel({ instanceId, id, wait, turn, onOpenTerminal, onDisabled, resizable = false, onRead }: ConversationPanelProps) {
  const phone: boolean = useIsMobile();
  const scale: number = conversationScale(useTextSize("conversation", phone), phone);
  // .convo's zoom shrinks these below 1: under 16 px iPhone zooms the page on focus, and
  // 44 px is what a finger needs. Rounded up, so the drawn size never lands just under.
  const unzoomed = (px: number): string => `${Math.ceil(px / Math.min(1, scale))}px`;
  const width: number = useConversationWidth();
  const state: ConversationState = useConversation(instanceId);
  const store = conversationStore(instanceId);
  const errorCode: string | undefined = state.error?.code;
  useEffect(() => {
    // Asked of the store: subscribing has just cleared the error an earlier visit left.
    if (conversationStore(instanceId).getState().error?.code !== CONVERSATION_DISABLED) return;
    onDisabled();
    onOpenTerminal();
    // The callbacks are new on every render and are not what this waits for.
  }, [errorCode, instanceId]);
  const conversationKey: string = state.identity?.conversationKey ?? "";
  const { sent } = useOutbox(conversationKey);
  // Before paint, so a message and the event that replaces it are never both on screen.
  useLayoutEffect(() => conversationOutbox.reconcile(conversationKey, state.events), [conversationKey, state.events, sent]);
  const pending = usePendingRequest(instanceId, state.capabilities?.approvals.support === "supported", wait !== undefined);
  // Never one of the conversation that was here before.
  const card = pending.card?.request.conversationKey === state.identity?.conversationKey ? pending.card : undefined;
  // Only an open card stands for the wait: behind a closed one the notice comes back.
  const request = card?.phase === "pending" || card?.phase === "sent" ? card.request : undefined;
  const closed = card?.phase === "resolved" || card?.phase === "expired" ? { request: card.request, phase: card.phase } : undefined;
  // What is above the box, or hidden behind an event that may be it, is not drawn in the thread.
  const held: Outgoing[] = heldRows(sent, state);
  const rows: Outgoing[] = sent.filter((each) => !held.includes(each) && !hidden(each));
  const view = conversationView(state, clockTime, request === undefined ? wait : undefined, rows.length > 0);
  const { thread } = view;
  // The card says it better than the wait or read-only notice. One about the connection stays.
  const notice = request === undefined || state.stale || view.notice?.retry ? view.notice : undefined;
  // With its instance: the panel is not remounted for another one.
  const [refused, setRefused] = useState<{ instanceId: string; result: Refusal; requestId?: string }>();
  // A refused answer says nothing more once its card has ended.
  const ended: boolean = closed !== undefined && refused?.requestId === closed.request.requestId;
  // Dropped, not only hidden: it would be back once the card is dismissed.
  useEffect(() => {
    if (ended) setRefused(undefined);
  }, [ended]);
  const refusal: Refusal | undefined = refused?.instanceId === instanceId && !ended ? refused.result : undefined;
  // One way to Terminal on screen: the notice's, else the refused answer's, else the card's.
  const noticeTerminal: boolean = notice?.terminal === true;
  const cardTerminal: boolean = !noticeTerminal && refusal === undefined;
  const { scroller, content, atEnd, onScroll, toEnd, follow, enter } = useThreadScroll(instanceId, state.generation, () => {
    if (!state.pageFailed) void store.loadOlder();
  }, onRead);
  // A thread that empties (/clear) sends no scroll event.
  useEffect(() => {
    if (!thread) onRead?.(0, 0);
  }, [thread, onRead]);
  const arrival = useMemo(() => ({ fresh: state.fresh, enter }), [state.fresh, enter]);
  return (
    <div
      id={id}
      role="tabpanel"
      aria-label="Conversation"
      tabIndex={-1}
      className={`${panelClassName} flex-col`}
      style={{ "--convo-size": scale, "--convo-input": unzoomed(16), "--convo-touch": unzoomed(44), "--convo-width": resizable ? `${width}px` : "100vw" } as CSSProperties}
    >
      {/* Kept while empty, so the scroll is wired from the start. */}
      <div className={thread ? "relative min-h-0 flex-1" : "hidden"}>
        <div
          ref={scroller}
          role="log"
          aria-label="Messages"
          tabIndex={0}
          onScroll={onScroll}
          // --phone-row: room for the row that lies over the top, so hiding it never resizes this box.
          className="relative h-full scroll-pt-[var(--phone-row,0px)] overflow-auto px-[20px] pb-[calc(20px*var(--convo-size,1))] pt-[calc(var(--phone-row,0px)_+_20px*var(--convo-size,1))] [overflow-anchor:none] max-md:px-[14px]"
        >
          {/* Holds the edges beside the text, which the hook must not take for rows. */}
          <div className="relative mx-auto min-h-full max-w-[var(--convo-width)]">
            <div ref={content} className="convo flex flex-col gap-[16px]">
              {/* Headings inside a message are h3: this keeps the page's outline in order. */}
              <h2 className="sr-only">Messages</h2>
              <History state={state} instanceId={instanceId} />
              <ArrivalContext.Provider value={arrival}>
                <Thread key={state.events[0]?.conversationKey} events={state.events} agent={AGENTS[state.identity?.provider ?? "custom"]} status={state.status} />
              </ArrivalContext.Provider>
              {rows.map((message) => (
                <LocalRow key={message.actionId} conversationKey={conversationKey} message={message} />
              ))}
            </div>
            {resizable && thread && <ConversationEdges />}
          </div>
        </div>
        {!atEnd && (
          <Button onClick={toEnd} className="convo absolute bottom-[10px] left-1/2 -translate-x-1/2 shadow-modal">
            Latest
          </Button>
        )}
      </div>
      {/* Outside the scroll, so the thread cannot push it away. Always in the tree, so a change
          is announced. */}
      {/* The same parent always, so the status is never remounted. */}
      <div className={thread ? "contents" : "relative flex min-h-0 flex-1"}>
        <div
          role="status"
          className={`empty:absolute ${thread ? "max-h-[40%] flex-none overflow-auto" : "flex min-h-0 flex-1 overflow-auto pt-[var(--phone-row,0px)]"}`}
        >
          {view.loading && <Loading key={instanceId} />}
          {notice && <Notice notice={notice} docked={thread} onRetry={store.retry} onOpenTerminal={onOpenTerminal} />}
        </div>
        {/* A new conversation: the message box has a width to change too. Beside the status, so
            they are not read out with the notice. */}
        {resizable && !thread && canCompose(state) && (
          <div className="pointer-events-none absolute inset-0 overflow-hidden px-[20px]">
            <div className="relative mx-auto h-full max-w-[var(--convo-width)]">
              <ConversationEdges />
            </div>
          </div>
        )}
      </div>
      {/* Above the card, so the card is what sits on the composer. */}
      <SendRefusal refusal={refusal} onOpenTerminal={noticeTerminal ? undefined : onOpenTerminal} />
      {request !== undefined && (
        <ConversationRequest
          key={request.requestId}
          instanceId={instanceId}
          request={request}
          sent={card?.phase === "sent"}
          disabled={!sensitiveActionsAllowed(state)}
          terminal={cardTerminal}
          onOpenTerminal={onOpenTerminal}
          onSend={() => {
            setRefused(undefined);
            pending.sending();
          }}
          onResult={(outcome, result) => {
            pending.answered(request.requestId, outcome);
            setRefused(result && { instanceId, result, requestId: request.requestId });
          }}
        />
      )}
      {closed !== undefined && (
        <ClosedRequest
          key={closed.request.requestId}
          {...closed}
          terminal={cardTerminal}
          onOpenTerminal={onOpenTerminal}
          onDismiss={(button) => {
            keepFocus(button, "tabpanel");
            pending.dismiss();
          }}
        />
      )}
      {/* The card changes without the person doing anything: say so. */}
      <p aria-live="polite" className="sr-only">
        {closed && `Request: ${CLOSED_TITLE[closed.phase]}`}
      </p>
      {canCompose(state) && (
        <ConversationComposer
          key={state.identity!.conversationKey}
          instanceId={instanceId}
          state={state}
          // The wait can end before the card does, and a draft sent then would land in the dialog.
          wait={request === undefined ? wait : (wait ?? "pending")}
          turn={turn}
          onOpenTerminal={onOpenTerminal}
          hideTerminal={noticeTerminal || refusal !== undefined || request !== undefined || closed?.phase === "expired"}
          onResult={(result) => setRefused(result && { instanceId, result })}
          // Only that warning: one raised since stays.
          onWithdraw={(result) => setRefused((current) => (current?.result === result ? undefined : current))}
          onSent={follow}
        />
      )}
    </div>
  );
}
