// The thread of one conversation, as in docs/mi-3.0/ux/conversation-view.html. It knows only the
// contract's event kinds, never a provider's.
import { useRef, type ReactElement, type ReactNode } from "react";
import { toItems } from "../../../server/src/conversationReducer";
import type { ConversationEvent } from "../types";
import { SUMMARY, Tool, type ToolProps } from "./ConversationTool";
import { Markdown } from "./Markdown";

type Of<K extends ConversationEvent["kind"]> = Extract<ConversationEvent, { kind: K }>;

interface ToolRow extends ToolProps {
  key: string;
  // What the person said to its permission prompt.
  decision?: string;
}
interface EventRow {
  key: string;
  event: ConversationEvent;
}
interface PlanRow {
  key: string;
  plan: Of<"plan">;
  active: boolean;
}
// Everything one subagent did, apart from the main thread.
interface AgentRow {
  key: string;
  agentId: string;
  label?: string;
  status: Of<"subagent">["status"];
  rows: Row[];
}
type Row = ToolRow | EventRow | PlanRow | AgentRow;

// Everything between two user messages is one turn of the agent.
interface Turn {
  user: boolean;
  rows: Row[];
}

// A turn keeps the key its rows were first drawn under: an older page can put rows, and even the
// user message that opens it, before the ones on screen, which must not be rebuilt. It can also move
// a plan or a subagent's block to an earlier turn, so keys are given from the last turn back: the
// ones on screen keep theirs and none is given twice.
export function keyTurns(turns: { rows: { key: string }[] }[], known: Map<string, string>): string[] {
  const used = new Set<string>();
  const keys: string[] = [];
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const { rows } = turns[index];
    let key: string = rows.map((row) => known.get(row.key)).find((held) => held !== undefined && !used.has(held)) ?? rows[0].key;
    while (used.has(key)) key += "+";
    used.add(key);
    for (const row of rows) known.set(row.key, key);
    keys[index] = key;
  }
  return keys;
}

// A notice about the whole conversation, so it is drawn once and never as something the agent said.
const isUnverified = (event: ConversationEvent): boolean => event.kind === "unsupported" && event.category === "unverified-version";

const shown = (event: ConversationEvent): boolean =>
  event.kind !== "status" && !isUnverified(event) && !(event.kind === "message" && event.text.trim() === "");

// A message's item inside its scope: two subagents may use the same item id.
const itemOf = (event: Of<"message"> & { itemId: string }): string =>
  event.agentId === undefined ? event.itemId : `${event.agentId}\u0000${event.itemId}`;

const hasItem = (event: ConversationEvent): event is Of<"message"> & { itemId: string } =>
  event.kind === "message" && event.itemId !== undefined;

// The message items that more than one row carries.
function sharedItems(events: ConversationEvent[]): Set<string> {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const event of events) {
    if (!hasItem(event) || !shown(event)) continue;
    (seen.has(itemOf(event)) ? shared : seen).add(itemOf(event));
  }
  return shared;
}

// Keys are prefixed by what they name, so ids of different sources cannot collide, and a message
// keeps its key while partials replace it. callIds may repeat; eventIds cannot.
function rowKey(event: ConversationEvent, shared: Set<string>): string {
  if (!hasItem(event)) return `ev:${event.eventId}`;
  const item: string = itemOf(event);
  return shared.has(item) ? `m:${event.turnId ?? ""}:${item}` : `m:${item}`;
}

export function toTurns(events: ConversationEvent[]): Turn[] {
  const turns: Turn[] = [];
  const shared: Set<string> = sharedItems(events);
  const agents = new Map<string, AgentRow>();
  // Plan ids are only unique inside one scope: the main thread ("") or one subagent.
  const plans = new Map<string, PlanRow>();
  // The plan each scope updated last since the last user message: the only ones still active.
  const latest = new Map<string, PlanRow>();
  let agentTurn: Turn | null = null;
  const mainRows = (): Row[] => {
    if (agentTurn === null) {
      agentTurn = { user: false, rows: [] };
      turns.push(agentTurn);
    }
    return agentTurn.rows;
  };
  const agentRow = (agentId: string): AgentRow => {
    let row: AgentRow | undefined = agents.get(agentId);
    if (row === undefined) {
      row = { key: `agent:${agentId}`, agentId, status: "unknown", rows: [] };
      agents.set(agentId, row);
      mainRows().push(row);
    }
    return row;
  };
  const rowsOf = (agentId: string | undefined): Row[] => (agentId === undefined ? mainRows() : agentRow(agentId).rows);
  const calls = new Set<string>(
    events.flatMap((event) => (event.kind === "tool_call" || event.kind === "tool_result" ? [event.callId] : [])),
  );
  // An answered permission is said on its call. Without the call it is a line of its own.
  const decisions = new Map<string, string>(
    events.flatMap((event) => (event.kind === "approval" && calls.has(event.requestId) ? [[event.requestId, event.summary]] : [])),
  );

  for (const item of toItems(events)) {
    if (!("event" in item)) {
      const first: Of<"tool_call"> | Of<"tool_result"> = item.call ?? item.result;
      rowsOf(first.agentId).push({ key: rowKey(first, shared), ...item, decision: decisions.get(first.callId) });
      continue;
    }
    const { event } = item;
    if (!shown(event) || (event.kind === "approval" && decisions.has(event.requestId))) continue;
    if (event.kind === "message" && event.role === "user" && event.agentId === undefined) {
      turns.push({ user: true, rows: [{ key: rowKey(event, shared), event }] });
      agentTurn = null;
      latest.clear();
      continue;
    }
    if (event.kind === "subagent") {
      const row: AgentRow = agentRow(event.agentId);
      row.status = event.status;
      row.label = event.label ?? row.label;
      continue;
    }
    if (event.kind === "plan") {
      const scope: string = event.agentId ?? "";
      const key: string = `plan:${scope}\u0000${event.itemId}`;
      let row: PlanRow | undefined = plans.get(key);
      if (row === undefined) {
        row = { key, plan: event, active: false };
        plans.set(key, row);
        rowsOf(event.agentId).push(row);
      }
      row.plan = event;
      latest.set(scope, row);
      continue;
    }
    rowsOf(event.agentId).push({ key: rowKey(event, shared), event });
  }
  for (const row of latest.values()) row.active = true;
  return turns;
}

const muted = (text: string): ReactNode => <p className="break-words text-[13px] text-txt-secondary">{text}</p>;
const caption = (text: string): ReactNode => <p className="text-[12px] font-[650] text-txt-secondary">{text}</p>;

function Content({ event }: { event: ConversationEvent }): ReactNode {
  switch (event.kind) {
    case "message":
      return <Markdown source={event.text} scrollCode />;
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

const STEP_WORD: Record<Of<"plan">["items"][number]["state"], string> = {
  pending: "Pending",
  in_progress: "In progress",
  completed: "Done",
  unknown: "Unknown",
};

// Only the steps and states the provider sent: nothing is counted or worked out from them.
function Plan({ plan, active }: Omit<PlanRow, "key">): ReactElement {
  return (
    <details data-plan="" open={active} className="text-[13px]">
      <summary className={SUMMARY}>
        <span className="font-[650]">{active ? "Plan" : "Earlier plan"}</span>
      </summary>
      <ol className="flex flex-col gap-[4px] pl-[18px]">
        {/* The list is replaced whole and ids may repeat or be missing: position is the key. */}
        {plan.items.map((item, index) => (
          <li key={index} className="flex gap-[8px]">
            <span className="w-[76px] flex-none text-txt-secondary">{STEP_WORD[item.state]}</span>
            <span className="min-w-0 [overflow-wrap:anywhere]">{item.text}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}

const AGENT_WORD: Record<AgentRow["status"], string> = {
  running: "Running",
  completed: "Done",
  error: "Failed",
  interrupted: "Stopped",
  unknown: "Unknown",
};

// A subagent lives inside its own agent's process: there is nothing here to open or stop on its own.
function Subagent({ row }: { row: AgentRow }): ReactElement {
  return (
    <details data-agent={row.agentId} className="text-[13px]">
      <summary className={SUMMARY}>
        <span className="flex-none font-[650]">Subagent</span>
        <span className="min-w-0 flex-1 truncate">{row.label}</span>
        <span className={`flex-none ${row.status === "error" ? "font-[650] text-diff-removed" : ""}`}>{AGENT_WORD[row.status]}</span>
      </summary>
      <div className="ml-[4px] flex min-w-0 flex-col gap-[8px] border-l border-line pl-[12px] text-[15px]">
        {row.rows.length === 0
          ? muted("No activity recorded")
          : row.rows.map((inner) => (
              <div key={inner.key} className="min-w-0">
                <RowView row={inner} />
              </div>
            ))}
      </div>
    </details>
  );
}

// What the person answered: not a message of theirs, so not an article.
const answered = (text: string): ReactNode => (
  <div className="border-l-[3px] border-line2 pl-[14px]">
    {caption("Answer")}
    <p className="[overflow-wrap:anywhere]">{text}</p>
  </div>
);

function ToolView({ call, result, decision }: Omit<ToolRow, "key">): ReactNode {
  if (result?.answers) {
    return (
      <div className="flex flex-col gap-[8px]">
        {result.answers.map(({ question, answer }, index) => (
          <div key={index} className="flex flex-col gap-[4px]">
            <p className="[overflow-wrap:anywhere]">{question}</p>
            {answered(answer)}
          </div>
        ))}
        {result.truncated && muted("Cut by the source.")}
      </div>
    );
  }
  return (
    <>
      <Tool call={call} result={result} />
      {/* A question's hook record says "Allowed", which is not what was answered. */}
      {decision !== undefined && call?.name !== "AskUserQuestion" && answered(decision)}
    </>
  );
}

function RowView({ row }: { row: Row }): ReactNode {
  if ("plan" in row) return <Plan plan={row.plan} active={row.active} />;
  if ("rows" in row) return <Subagent row={row} />;
  if (!("event" in row)) return <ToolView call={row.call} result={row.result} decision={row.decision} />;
  const { event } = row;
  // Only a subagent's task gets here: the person's own messages open a turn of their own.
  const task: boolean = event.kind === "message" && event.role === "user" && event.agentId !== undefined;
  return (
    <>
      {task && caption("Task")}
      <Content event={event} />
    </>
  );
}

export function Thread({ events, agent }: { events: ConversationEvent[]; agent: string }): ReactElement {
  const known = useRef(new Map<string, string>());
  const turns: Turn[] = toTurns(events);
  const keys: string[] = keyTurns(turns, known.current);
  return (
    // Markdown's own sizes are for the inspector; the variants give it the thread's.
    <div className="flex flex-col gap-[24px] text-[15px] leading-[1.55] text-txt-primary empty:hidden [&_h3]:text-[15px] [&_p]:whitespace-pre-wrap [&_pre]:text-[12px] [&_pre]:leading-[1.5]">
      {events.some(isUnverified) && (
        <p role="note" className="rounded-md border border-line px-[12px] py-[8px] text-[13px] text-txt-secondary">
          This CLI version is not verified. Parts of the conversation may be missing.
        </p>
      )}
      {turns.map((turn, index) => (
        <article
          key={keys[index]}
          aria-label={turn.user ? "You" : agent}
          className={turn.user ? "max-w-[85%] self-end rounded-lg bg-panel3 px-[14px] py-[8px]" : "flex min-w-0 flex-col gap-[8px]"}
        >
          {!turn.user && caption(agent)}
          {turn.rows.map((row) => (
            // data-item is what the scroll holds its place by (useThreadScroll). Not plans nor
            // subagent blocks: an older page can move them up.
            <div key={row.key} data-item={"plan" in row || "rows" in row ? undefined : ""} className="min-w-0">
              <RowView row={row} />
            </div>
          ))}
        </article>
      ))}
    </div>
  );
}
