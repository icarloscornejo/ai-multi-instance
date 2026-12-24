import { useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { CONVERSATION_DISABLED } from "../../../server/src/conversationFlags";
import { conversationOutbox, useOutbox, type Outgoing } from "../conversationOutbox";
import { conversationStore, sensitiveActionsAllowed, useConversation, type ConversationState } from "../conversationStore";
import { canCompose, clockTime, conversationView, type ConversationNotice } from "../conversationView";
import { ConversationComposer, SendRefusal, type Refusal } from "./ConversationComposer";
import { CLOSED_TITLE, ClosedRequest, ConversationRequest, usePendingRequest } from "./ConversationRequest";
import { useThreadScroll } from "../hooks/useThreadScroll";
import type { ConversationIdentity, WaitEvidence } from "../types";
import { ArrivalContext, Thread } from "./ConversationThread";
import { Button } from "./primitives";

const AGENTS: Record<ConversationIdentity["provider"], string> = { claude: "Claude", codex: "Codex", cursor: "Cursor", custom: "Agent" };

const DELIVERY: Record<Outgoing["phase"], string> = {
  sending: "Sending…",
  sent: "Sent, not yet in the transcript",
  uncertain: "Not confirmed. MI will not send it again: check the terminal.",
};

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
    <div className="mx-auto flex w-full max-w-[820px] flex-col gap-[14px] p-[20px]">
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
          ? "mx-auto my-[12px] flex w-[calc(100%-40px)] max-w-[820px] flex-wrap items-center gap-[12px] rounded-md border border-line2 bg-panel2 px-[12px] py-[8px]"
          : "m-auto flex max-w-[480px] flex-col items-center gap-[10px] p-[20px] text-center"
      }
    >
      <div className={`min-w-0 break-words text-[13px] text-txt-secondary ${docked ? "flex-[1_1_180px]" : ""}`}>
        <strong className={`block text-[15px] ${notice.warn ? "text-status-warn" : "text-txt-primary"}`}>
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
  "pb-safe flex min-h-0 min-w-0 flex-1 bg-terminal pointer-coarse:[&_button]:min-h-[44px] pointer-coarse:[&_button]:min-w-[44px] pointer-coarse:[&_summary]:min-h-[44px]";

interface ConversationPanelProps {
  instanceId: string;
  id?: string;
  wait?: WaitEvidence;
  // The turn the agent is on, when it is running one.
  turn?: string;
  onOpenTerminal: (focusTerminal?: boolean) => void;
  // The server turned the view off.
  onDisabled: () => void;
}

export function ConversationPanel({ instanceId, id, wait, turn, onOpenTerminal, onDisabled }: ConversationPanelProps) {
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
  const view = conversationView(state, clockTime, request === undefined ? wait : undefined, sent.length > 0);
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
  });
  const arrival = useMemo(() => ({ fresh: state.fresh, enter }), [state.fresh, enter]);
  return (
    <div id={id} role="tabpanel" aria-label="Conversation" tabIndex={-1} className={`${panelClassName} flex-col`}>
      {/* Kept while empty, so the scroll is wired from the start. */}
      <div className={thread ? "relative min-h-0 flex-1" : "hidden"}>
        <div
          ref={scroller}
          role="log"
          aria-label="Messages"
          tabIndex={0}
          onScroll={onScroll}
          className="relative h-full overflow-auto p-[20px] [overflow-anchor:none] max-md:px-[14px]"
        >
          <div ref={content} className="mx-auto flex max-w-[820px] flex-col gap-[16px]">
            {/* Headings inside a message are h3: this keeps the page's outline in order. */}
            <h2 className="sr-only">Messages</h2>
            <History state={state} instanceId={instanceId} />
            <ArrivalContext.Provider value={arrival}>
              <Thread events={state.events} agent={AGENTS[state.identity?.provider ?? "custom"]} status={state.status} />
            </ArrivalContext.Provider>
            {sent.map((message) => (
              <article
                key={message.actionId}
                aria-label="You"
                className="max-w-[85%] self-end rounded-lg border border-dashed border-line2 bg-panel3 px-[14px] py-[8px] text-[15px] leading-[1.55] text-txt-primary"
              >
                <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {message.text || `${message.images} image${message.images === 1 ? "" : "s"}`}
                </p>
                <p className={`text-[12px] ${message.phase === "uncertain" ? "text-status-warn" : "text-txt-secondary"}`}>
                  {DELIVERY[message.phase]}
                </p>
              </article>
            ))}
          </div>
        </div>
        {!atEnd && (
          <Button onClick={toEnd} className="absolute bottom-[10px] left-1/2 -translate-x-1/2 shadow-modal">
            Latest
          </Button>
        )}
      </div>
      {/* Outside the scroll, so the thread cannot push it away. Always in the tree, so a change
          is announced. */}
      <div
        role="status"
        className={`empty:absolute ${thread ? "max-h-[40%] flex-none overflow-auto" : "flex min-h-0 flex-1 overflow-auto"}`}
      >
        {view.loading && <Loading key={instanceId} />}
        {notice && <Notice notice={notice} docked={thread} onRetry={store.retry} onOpenTerminal={onOpenTerminal} />}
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
