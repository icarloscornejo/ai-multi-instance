// The thread of one conversation, as in docs/mi-3.0/ux/conversation-view.html. It knows only the
// contract's event kinds, never a provider's.
import { useRef, type ReactElement, type ReactNode } from "react";
import { toItems } from "../../../server/src/conversationReducer";
import type { ConversationEvent } from "../types";
import { Tool, type ToolProps } from "./ConversationTool";
import { Markdown } from "./Markdown";

type Of<K extends ConversationEvent["kind"]> = Extract<ConversationEvent, { kind: K }>;

interface ToolRow extends ToolProps {
  key: string;
}
type Row = ToolRow | { key: string; event: ConversationEvent };

// Everything between two user messages is one turn of the agent.
interface Turn {
  user: boolean;
  rows: Row[];
}

// A turn keeps the key its rows were first drawn under: an older page can put rows, and even the
// user message that opens it, before the ones on screen, which must not be rebuilt.
export function turnKey(turn: Turn, known: Map<string, string>): string {
  const key: string = turn.rows.map((row) => known.get(row.key)).find((held) => held !== undefined) ?? turn.rows[0].key;
  for (const row of turn.rows) known.set(row.key, key);
  return key;
}

const shown = (event: ConversationEvent): boolean =>
  event.kind !== "status" && !(event.kind === "message" && event.text.trim() === "");

// The message item ids that more than one row carries.
function sharedItems(events: ConversationEvent[]): Set<string> {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const event of events) {
    if (event.kind !== "message" || event.itemId === undefined || !shown(event)) continue;
    (seen.has(event.itemId) ? shared : seen).add(event.itemId);
  }
  return shared;
}

// Keys are prefixed by what they name, so ids of different sources cannot collide, and a message
// keeps its key while partials replace it. callIds may repeat; eventIds cannot.
function rowKey(event: ConversationEvent, shared: Set<string>): string {
  if (event.kind !== "message" || event.itemId === undefined) return `ev:${event.eventId}`;
  return shared.has(event.itemId) ? `m:${event.turnId ?? ""}:${event.itemId}` : `m:${event.itemId}`;
}

export function toTurns(events: ConversationEvent[]): Turn[] {
  const turns: Turn[] = [];
  const shared: Set<string> = sharedItems(events);
  let agentTurn: Turn | null = null;
  for (const item of toItems(events)) {
    let row: Row;
    if ("event" in item) {
      const { event } = item;
      if (!shown(event)) continue;
      row = { key: rowKey(event, shared), event };
      if (event.kind === "message" && event.role === "user") {
        turns.push({ user: true, rows: [row] });
        agentTurn = null;
        continue;
      }
    } else {
      row = { key: rowKey(item.call ?? item.result, shared), ...item };
    }
    if (agentTurn === null) {
      agentTurn = { user: false, rows: [] };
      turns.push(agentTurn);
    }
    agentTurn.rows.push(row);
  }
  return turns;
}

const muted = (text: string): ReactNode => <p className="break-words text-[13px] text-txt-secondary">{text}</p>;

function Content({ event }: { event: ConversationEvent }): ReactNode {
  switch (event.kind) {
    case "message":
      return <Markdown source={event.text} />;
    case "error":
      return (
        <div className="rounded-md border border-diff-removed-border bg-diff-removed-dim px-[12px] py-[8px]">
          <p className="text-[12px] font-[650] text-diff-removed">Error</p>
          <p className="break-words">{event.message}</p>
        </div>
      );
    case "approval":
      return muted(event.summary);
    case "question":
      return muted(event.prompt);
    case "unsupported":
      return muted("Unsupported content");
    default:
      return null;
  }
}

export function Thread({ events, agent }: { events: ConversationEvent[]; agent: string }): ReactElement {
  const turnKeys = useRef(new Map<string, string>());
  return (
    // Markdown's own sizes are for the inspector; the variants give it the thread's.
    <div className="flex flex-col gap-[24px] text-[15px] leading-[1.55] text-txt-primary empty:hidden [&_h3]:text-[15px] [&_p]:whitespace-pre-wrap [&_pre]:text-[12px] [&_pre]:leading-[1.5]">
      {toTurns(events).map((turn) => (
        <article
          key={turnKey(turn, turnKeys.current)}
          aria-label={turn.user ? "You" : agent}
          className={turn.user ? "max-w-[85%] self-end rounded-lg bg-panel3 px-[14px] py-[8px]" : "flex min-w-0 flex-col gap-[8px]"}
        >
          {!turn.user && <p className="text-[12px] font-[650] text-txt-secondary">{agent}</p>}
          {turn.rows.map((row) => (
            // data-item is what the scroll holds its place by (useThreadScroll).
            <div key={row.key} data-item="" className="min-w-0">
              {"event" in row ? <Content event={row.event} /> : <Tool {...row} />}
            </div>
          ))}
        </article>
      ))}
    </div>
  );
}
