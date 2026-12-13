import type { ReactNode } from "react";
import { conversationStore, useConversation, type ConversationState } from "../conversationStore";
import { conversationView, type ConversationNotice } from "../conversationView";
import { useThreadScroll } from "../hooks/useThreadScroll";
import type { ConversationEvent } from "../types";
import { Button } from "./primitives";

const muted = (text: string): ReactNode => <p className="truncate text-[13px] text-txt-secondary">{text}</p>;

// Plain text on purpose: the thread's real rendering replaces this.
function Entry({ event }: { event: ConversationEvent }): ReactNode {
  switch (event.kind) {
    case "message":
      return (
        <div>
          <p className="text-[12px] font-[650] text-txt-secondary">{event.role === "user" ? "You" : "Agent"}</p>
          <p className="whitespace-pre-wrap break-words text-[15px] leading-[1.55] text-txt-primary">{event.text}</p>
        </div>
      );
    case "tool_call":
      return muted(event.name);
    case "tool_result":
      return muted(`Result: ${event.status}`);
    case "approval":
      return muted(event.summary);
    case "question":
      return muted(event.prompt);
    case "error":
      return muted(event.message);
    case "unsupported":
      return muted("Unsupported content");
    case "status":
      return null;
  }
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

interface NoticeProps {
  notice: ConversationNotice;
  docked: boolean;
  onRetry: () => void;
  onOpenTerminal: () => void;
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
        <strong className={`block text-[15px] ${notice.warn ? "text-status-warn" : "text-txt-primary"}`}>{notice.title}</strong>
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
        <Button variant="primary" onClick={onOpenTerminal}>
          Open Terminal
        </Button>
      )}
    </div>
  );
}

export function ConversationPanel({ instanceId, onOpenTerminal }: { instanceId: string; onOpenTerminal: () => void }) {
  const state: ConversationState = useConversation(instanceId);
  const store = conversationStore(instanceId);
  const { thread, notice } = conversationView(state);
  const { scroller, content, atEnd, onScroll, toEnd } = useThreadScroll(instanceId, state.generation, () => {
    if (!state.pageFailed) void store.loadOlder();
  });
  return (
    <div role="tabpanel" aria-label="Conversation" tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 flex-col bg-terminal">
      {/* Kept while empty, so the scroll is wired from the start. */}
      <div className={thread ? "relative min-h-0 flex-1" : "hidden"}>
        <div
          ref={scroller}
          role="log"
          aria-label="Messages"
          tabIndex={0}
          onScroll={onScroll}
          className="relative h-full overflow-auto p-[20px] [overflow-anchor:none]"
        >
          <div ref={content} className="mx-auto flex max-w-[820px] flex-col gap-[16px]">
            <History state={state} instanceId={instanceId} />
            {state.events.map((event) => (
              <div key={event.kind === "message" ? (event.itemId ?? event.eventId) : event.eventId} data-item="" className="empty:hidden">
                <Entry event={event} />
              </div>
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
        {notice && <Notice notice={notice} docked={thread} onRetry={store.retry} onOpenTerminal={onOpenTerminal} />}
      </div>
    </div>
  );
}
