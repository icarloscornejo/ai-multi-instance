import type { ReactNode } from "react";
import { useConversation, type ConversationState } from "../conversationStore";
import type { ConversationEvent } from "../types";

function note({ identity, capabilities, connection, stale, error }: ConversationState): string {
  const unavailable: string = "Conversation is not available for this session.";
  const read = capabilities?.read;
  if (read !== undefined && read.support !== "supported") return `${unavailable} ${read.reason}`;
  if (identity === undefined) {
    if (connection === "connecting" && error === undefined) return "Loading the conversation";
    return error === undefined ? unavailable : `${unavailable} ${error.message}`;
  }
  if (stale) return "Showing the last content received.";
  return error?.message ?? "";
}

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

export function ConversationPanel({ instanceId }: { instanceId: string }) {
  const state: ConversationState = useConversation(instanceId);
  return (
    <div role="tabpanel" aria-label="Conversation" tabIndex={0} className="min-h-0 min-w-0 flex-1 overflow-auto bg-terminal p-[20px]">
      <div className="mx-auto flex max-w-[820px] flex-col gap-[16px]">
        {/* Stays in the tree while empty, so a change is announced. */}
        <p role="status" className="text-[13px] text-txt-secondary empty:absolute">
          {note(state)}
        </p>
        {state.events.map((event) => (
          <Entry key={event.eventId} event={event} />
        ))}
      </div>
    </div>
  );
}
