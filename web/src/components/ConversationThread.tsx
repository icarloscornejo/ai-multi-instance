// The thread of one conversation as a timeline: grouped actions, the plan and each subagent. It knows
// only the contract's event kinds, never a provider's.
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type HTMLAttributes, type ReactElement, type ReactNode } from "react";
import { toItems } from "../../../server/src/conversationReducer";
import { currentKeys, groupActions, groupTitle, outcomeOf, turnState, type Action, type ActionGroup, type TurnState } from "../conversationGroups";
import type { ConversationEvent, ConversationStatus } from "../types";
import { Icon, OutcomeMark, ROW_FONT, Running, SUMMARY, Tool } from "./ConversationTool";
import { Markdown } from "./Markdown";

type Of<K extends ConversationEvent["kind"]> = Extract<ConversationEvent, { kind: K }>;

interface EventRow {
  key: string;
  event: ConversationEvent;
}
// A question the person answered: it reads as said, not as an action.
interface AnsweredRow {
  key: string;
  answered: Of<"tool_result">;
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
  // The event that opened the block.
  eventId: string;
  rows: Row[];
}
type Row = ActionGroup | EventRow | AnsweredRow | PlanRow | AgentRow;

// Everything between two user messages is one turn of the agent.
interface Turn {
  user: boolean;
  rows: Row[];
  interrupted?: boolean;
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

export interface KnownKeys {
  actions: Map<string, string>;
  groups: Map<string, string>;
  turns: Map<string, string>;
}

const groupsIn = (rows: Row[]): ActionGroup[] =>
  rows.flatMap((row) => ("actions" in row ? [row] : "rows" in row ? groupsIn(row.rows) : []));

// Keeps every key a row was first drawn under: an action that gains its call or its result, a group
// that gains members at either end. Actions first, then groups, then turns, which it returns: each
// level is named by the kept keys of the one below.
export function keepKeys(turns: Turn[], known: KnownKeys): string[] {
  const groups: ActionGroup[] = groupsIn(turns.flatMap((turn) => turn.rows));
  const actions: Action[] = groups.flatMap((group) => group.actions);
  // Either of its two events may have drawn it first.
  const drawn = actions.map(({ call, result }) => ({ rows: [call, result].flatMap((event) => (event ? [{ key: `ev:${event.eventId}` }] : [])) }));
  keyTurns(drawn, known.actions).forEach((key, index) => {
    actions[index].key = key;
  });
  // A former orphan result names the group last: the rows it now joins were drawn as a group of their own.
  const drawnByCall = ({ key, call }: Action): boolean => key === `ev:${call?.eventId}`;
  const named = groups.map(({ actions: members }) => ({ rows: [...members.filter(drawnByCall), ...members.filter((member) => !drawnByCall(member))] }));
  keyTurns(named, known.groups).forEach((key, index) => {
    groups[index].key = `group:${key}`;
  });
  return keyTurns(turns, known.turns);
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

// A plan with no steps is not drawn, so it does not end a group either.
const arranged = (rows: Row[]): Row[] => groupActions(rows.filter((row) => !("plan" in row) || row.plan.items.length > 0));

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
    // The agent went on after an interruption.
    agentTurn.interrupted = false;
    return agentTurn.rows;
  };
  const agentRow = (agentId: string, eventId: string): AgentRow => {
    let row: AgentRow | undefined = agents.get(agentId);
    if (row === undefined) {
      row = { key: `agent:${agentId}`, agentId, status: "unknown", eventId, rows: [] };
      agents.set(agentId, row);
      mainRows().push(row);
    }
    return row;
  };
  const rowsOf = ({ agentId, eventId }: { agentId?: string; eventId: string }): Row[] =>
    agentId === undefined ? mainRows() : agentRow(agentId, eventId).rows;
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
      const key: string = rowKey(first, shared);
      if (item.result?.answers) rowsOf(first).push({ key, answered: item.result });
      else rowsOf(first).push({ key, actions: [{ key, ...item, decision: decisions.get(first.callId) }] });
      continue;
    }
    const { event } = item;
    if (event.kind === "status" && event.value === "interrupted" && event.agentId === undefined) {
      const last: Turn | undefined = turns.at(-1);
      if (last && !last.user) last.interrupted = true;
      continue;
    }
    if (!shown(event) || (event.kind === "approval" && decisions.has(event.requestId))) continue;
    if (event.kind === "message" && event.role === "user" && event.agentId === undefined) {
      turns.push({ user: true, rows: [{ key: rowKey(event, shared), event }] });
      agentTurn = null;
      latest.clear();
      continue;
    }
    if (event.kind === "subagent") {
      const row: AgentRow = agentRow(event.agentId, event.eventId);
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
        rowsOf(event).push(row);
      }
      row.plan = event;
      latest.set(scope, row);
      continue;
    }
    rowsOf(event).push({ key: rowKey(event, shared), event });
  }
  for (const row of latest.values()) row.active = true;
  for (const row of agents.values()) row.rows = arranged(row.rows);
  for (const turn of turns) turn.rows = arranged(turn.rows);
  return turns.filter((turn) => turn.rows.length > 0);
}

// What the person opened or closed by hand, over what the thread does on its own.
interface Folds {
  choices: ReadonlyMap<string, boolean>;
  onFold: (key: string, open: boolean, pin?: string) => void;
}
const FoldContext = createContext<Folds>({ choices: new Map(), onFold: () => {} });

// Which events are live, and who hears of each row as it is first drawn.
export const ArrivalContext = createContext<{ fresh: ReadonlySet<string>; enter: (id: string, node: HTMLElement, fresh: boolean) => void }>({
  fresh: new Set(),
  enter: () => {},
});

// A row's own element. It tells once, at mount, that it is there.
function Arrival({ id, eventIds, ...div }: { id: string; eventIds: (string | undefined)[] } & HTMLAttributes<HTMLDivElement>): ReactElement {
  const { fresh, enter } = useContext(ArrivalContext);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current !== null) enter(id, ref.current, eventIds.some((eventId) => eventId !== undefined && fresh.has(eventId)));
  }, []);
  return <div ref={ref} {...div} />;
}

// Only a plan starts afresh at the end of the turn: what was chosen while it ran no longer applies.
const foldKey = (state: TurnState, key: string): string => `${state === "ended" ? "after" : "during"}:${key}`;

const onClickFold =
  (onFold: Folds["onFold"], key: string, open: boolean) =>
  (event: { preventDefault: () => void }): void => {
    event.preventDefault();
    onFold(key, !open);
  };

const muted = (text: string): ReactNode => <p className="break-words text-[13px] text-txt-secondary">{text}</p>;
// The person's message: a bubble at the right of the conversation column.
export const OWN_MESSAGE: string = "ml-auto w-fit min-w-0 max-w-[84%] rounded-[18px] rounded-br-[5px] bg-panel3 px-[14px] py-[9px]";

const caption = (text: string): ReactNode => <p className="text-[13px] font-[650] text-txt-secondary">{text}</p>;

// A pending question is not an action: with no card, its row is the only place with the whole question.
const QUESTIONS: ReadonlySet<string> = new Set(["AskUserQuestion", "request_user_input"]);
// The mark of a row that was in a group when the person closed (false) or opened (true) it.
const shut = (key: string): string => `shut:${key}`;

function Content({ event }: { event: ConversationEvent }): ReactNode {
  const { fresh } = useContext(ArrivalContext);
  // Kept as it was drawn: taking the spans out would drop a selection and read the text again.
  const [words] = useState(() => fresh.has(event.eventId) && event.kind === "message" && event.role !== "user");
  switch (event.kind) {
    case "message":
      return <Markdown source={event.text} scrollCode words={words} />;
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

// The last list the provider sent, counted as it is. Completed only when every step is done.
function Plan({ row, state }: { row: PlanRow; state: TurnState }): ReactElement {
  const { choices, onFold } = useContext(FoldContext);
  const { items } = row.plan;
  const done: number = items.filter((item) => item.state === "completed").length;
  const live: boolean = row.active && state !== "ended";
  const title: string = done === items.length ? "Plan completed" : live ? "Plan" : "Plan incomplete";
  const key: string = foldKey(state, row.key);
  const open: boolean = choices.get(key) ?? live;
  return (
    <details data-plan="" open={open} className="rounded-sm border border-line bg-panel text-[13px]">
      <summary className={`${SUMMARY} px-[14px]`} onClick={onClickFold(onFold, key, open)}>
        <Icon name="plan" />
        <span className="min-w-0 flex-1 font-[650] text-txt-primary">{title}</span>
        <span className="flex-none">{`${done}/${items.length} steps`}</span>
      </summary>
      <ol className="grid grid-cols-2 gap-[7px] px-[14px] pb-[12px] pt-[4px] max-md:grid-cols-1 max-md:gap-[10px]">
        {/* The list is replaced whole and ids may repeat or be missing: position is the key. */}
        {items.map((item, index) => {
          const working: boolean = live && item.state === "in_progress";
          return (
            <li key={index} className={`flex min-w-0 items-start gap-[8px] ${working ? "font-[600] text-txt-primary" : "text-txt-secondary"}`}>
              {working ? <Running /> : <Icon name={item.state === "completed" ? "check" : "circle"} />}
              <span className="min-w-0 [overflow-wrap:anywhere]">{item.text}</span>
              {/* Unknown would look like pending without its word. */}
              {/* With nothing turning, the word says which step is at work. */}
              <span className={item.state === "unknown" ? "flex-none" : working ? "sr-only motion-reduce:not-sr-only" : "sr-only"}>
                {STEP_WORD[item.state]}
              </span>
            </li>
          );
        })}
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
function Subagent({ row, state }: { row: AgentRow; state: TurnState }): ReactElement {
  const { choices, onFold } = useContext(FoldContext);
  // Its bare key: the end of the turn does not close it.
  const open: boolean = choices.get(row.key) ?? false;
  return (
    <details data-agent={row.agentId} open={open} className="rounded-md border border-l-[3px] border-line2 border-l-accent-border bg-panel text-[13px]">
      <summary className={`${SUMMARY} flex-wrap px-[14px]`} onClick={onClickFold(onFold, row.key, open)}>
        <Icon name="agent" />
        <span className="min-w-0 flex-1 font-[650] text-txt-primary [overflow-wrap:anywhere]">
          {row.label ? `Subagent · ${row.label}` : "Subagent"}
        </span>
        <span className={`flex flex-none items-center gap-[6px] ${row.status === "error" ? "font-[650] text-diff-removed" : ""}`}>
          {row.status === "running" && <Running />}
          {row.status === "completed" && <Icon name="check" className="text-diff-added" />}
          {AGENT_WORD[row.status]}
        </span>
      </summary>
      <div className="mx-[14px] mb-[14px] flex min-w-0 flex-col gap-[8px] border-l-2 border-line2 pl-[12px] text-[15px]">
        {row.rows.length === 0 ? (
          muted("No activity recorded")
        ) : (
          // Anchors only while open: a row in a closed block still reports a height.
          <Rows rows={row.rows} state={row.status === "unknown" ? state : turnState(row.status)} top={open} />
        )}
      </div>
    </details>
  );
}

// What the person answered: not a message of theirs, so not an article.
const answer = (text: string): ReactNode => (
  <div className="border-l-[3px] border-line2 pl-[14px]">
    {caption("Answer")}
    <p className="[overflow-wrap:anywhere]">{text}</p>
  </div>
);

function Answered({ result }: { result: Of<"tool_result"> }): ReactElement {
  return (
    <div className="flex flex-col gap-[8px]">
      {result.answers?.map(({ question, answer: given }, index) => (
        <div key={index} className="flex flex-col gap-[4px]">
          <p className="[overflow-wrap:anywhere]">{question}</p>
          {answer(given)}
        </div>
      ))}
      {result.truncated && muted("Cut by the source.")}
    </div>
  );
}

// A run of actions: the settled ones under one button, those at work always on screen.
function Group({ group, state, current, top }: { group: ActionGroup; state: TurnState; current: Set<string>; top: boolean }): ReactElement {
  const { choices, onFold } = useContext(FoldContext);
  const settled: Action[] = group.actions.filter(({ key }) => !current.has(key));
  const grouped: boolean = settled.length > 1;
  const id: string = group.key;
  // A row opened by hand opens the group it falls into, unless it was in it when the person closed it.
  const open: boolean = choices.get(id) === true || settled.some(({ key }) => choices.get(key) === true && choices.get(shut(key)) !== false);
  const toggle = (): void => {
    for (const { key } of settled) onFold(shut(key), !open);
    onFold(id, !open);
  };
  // The scroll holds its place by what is really on screen (useThreadScroll).
  const anchor = (visible: boolean): "" | undefined => (top && visible ? "" : undefined);
  const failed: number = settled.filter((action) => outcomeOf(action, state) === "error").length;
  const unknown: number = settled.filter((action) => outcomeOf(action, state) === "unknown").length;
  return (
    <div data-group="">
      {grouped && (
        <button type="button" data-item={anchor(!open)} aria-expanded={open} onClick={toggle} className={`${SUMMARY} ${ROW_FONT}`}>
          <Icon name={settled[0].call?.tool ?? "unknown"} rail />
          <span className="min-w-0 font-[650] text-txt-primary">{groupTitle(settled)}</span>
          <span className="flex-1" />
          {failed > 0 && <span className="flex-none font-[650] text-diff-removed">{`! ${failed} failed`}</span>}
          {unknown > 0 && <span className="flex-none">{`${unknown} unknown`}</span>}
          {failed === 0 && unknown === 0 && <OutcomeMark outcome="success" />}
        </button>
      )}
      {group.actions.map((action) => {
        const working: boolean = current.has(action.key);
        const asking: boolean = working && action.result === undefined && QUESTIONS.has(action.call?.name ?? "");
        return (
          <Arrival
            key={action.key}
            id={action.key}
            eventIds={[action.call?.eventId, action.result?.eventId]}
            data-item={anchor(!grouped || open || working)}
            hidden={grouped && !open && !working}
            className={grouped && !working ? "pl-[12px]" : undefined}
          >
            <Tool
              call={action.call}
              result={action.result}
              outcome={outcomeOf(action, state)}
              rail={!grouped || working}
              foldKey={action.key}
              // A press holds its open group open, or takes the row out of an earlier closure.
              pin={grouped && open && !working ? id : shut(action.key)}
              open={choices.get(action.key) ?? asking}
              onFold={onFold}
            />
            {/* A question's hook record says "Allowed", which is not what was answered. */}
            {action.decision !== undefined && action.call?.name !== "AskUserQuestion" && answer(action.decision)}
          </Arrival>
        );
      })}
    </div>
  );
}

// The rows of one scope: a turn's (`top`) or a subagent's.
function Rows({ rows, state, top = false }: { rows: Row[]; state: TurnState; top?: boolean }): ReactElement {
  const current: Set<string> = currentKeys(rows, state);
  return (
    <>
      {rows.map((row) => {
        const view: ReactNode = <RowView row={row} state={state} current={current} top={top} />;
        // A group's own rows come in one by one.
        if ("actions" in row)
          return (
            <div key={row.key} className="min-w-0">
              {view}
            </div>
          );
        // A message goes by its event: its row key changes when a later turn repeats its item.
        const event: ConversationEvent | undefined = "event" in row ? row.event : "answered" in row ? row.answered : undefined;
        const message = event?.kind === "message" ? event : undefined;
        const eventId: string | undefined = "plan" in row ? row.plan.eventId : "rows" in row ? row.eventId : event?.eventId;
        return (
          // data-item is what the scroll holds its place by. Not plans nor subagent blocks: an older
          // page can move them up. A group places its own.
          <Arrival
            key={row.key}
            id={message?.eventId ?? row.key}
            // The person already saw their own message as the sent row.
            eventIds={message?.role === "user" ? [] : [eventId]}
            data-item={top && event !== undefined ? "" : undefined}
            className="min-w-0"
          >
            {view}
          </Arrival>
        );
      })}
    </>
  );
}

function RowView({ row, state, current, top }: { row: Row; state: TurnState; current: Set<string>; top: boolean }): ReactNode {
  if ("plan" in row) return <Plan row={row} state={state} />;
  if ("rows" in row) return <Subagent row={row} state={state} />;
  if ("actions" in row) return <Group group={row} state={state} current={current} top={top} />;
  if ("answered" in row) return <Answered result={row.answered} />;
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

// The line the agent's work hangs on. The icons of its own actions sit on it, not a subagent's.
const RAIL: string =
  "ml-[10px] flex min-w-0 flex-col gap-[10px] border-l border-line2 pb-[6px] pl-[24px] max-md:pl-[16px] [&>div>[data-group]_[data-rail]]:-ml-[33px] [&>div>[data-group]_[data-rail]]:bg-terminal [&>div>[data-group]_[data-rail]]:outline-4 [&>div>[data-group]_[data-rail]]:outline-solid [&>div>[data-group]_[data-rail]]:outline-terminal max-md:[&>div>[data-group]_[data-rail]]:-ml-[25px]";

// What the person opened or closed, by conversation: leaving the tab or visiting Settings unmounts the thread.
const folded = new Map<string, ReadonlyMap<string, boolean>>();

export function Thread({ events, agent, status }: { events: ConversationEvent[]; agent: string; status: ConversationStatus }): ReactElement {
  const known = useRef<KnownKeys>({ actions: new Map(), groups: new Map(), turns: new Map() });
  const conversationKey: string = events[0]?.conversationKey ?? "";
  const [choices, setChoices] = useState<ReadonlyMap<string, boolean>>(() => folded.get(conversationKey) ?? new Map());
  const onFold = useCallback(
    (key: string, open: boolean, pin?: string): void => {
      setChoices((held) => {
        const next = new Map(held).set(key, open);
        if (pin !== undefined) next.set(pin, true);
        folded.set(conversationKey, next);
        return next;
      });
    },
    [conversationKey],
  );
  const folds: Folds = useMemo(() => ({ choices, onFold }), [choices, onFold]);
  const turns: Turn[] = toTurns(events);
  const keys: string[] = keepKeys(turns, known.current);
  return (
    <FoldContext.Provider value={folds}>
      {/* Markdown's own sizes are for the inspector; the variants give it the thread's. */}
      <div className="flex flex-col gap-[24px] text-[15px] leading-[1.55] text-txt-primary empty:hidden [&_h3]:text-[15px] [&_p]:whitespace-pre-wrap [&_pre]:text-[12px] [&_pre]:leading-[1.5]">
        {events.some(isUnverified) && (
          <p role="note" className="rounded-md border border-line px-[12px] py-[8px] text-[13px] text-txt-secondary">
            This CLI version is not verified. Parts of the conversation may be missing.
          </p>
        )}
        {turns.map((turn, index) => {
          const state: TurnState = index === turns.length - 1 && !turn.interrupted ? turnState(status) : "ended";
          return turn.user ? (
            <article aria-label="You" key={keys[index]} className={OWN_MESSAGE}>
              <p className="sr-only">You</p>
              <Rows rows={turn.rows} state={state} top />
            </article>
          ) : (
            <article aria-label={agent} key={keys[index]} className="flex min-w-0 flex-col gap-[8px]">
              <div className="flex items-center gap-[10px]">
                <Icon name="author" size={21} />
                <p className="text-[14px] font-[650]">{agent}</p>
              </div>
              <div className={RAIL}>
                <Rows rows={turn.rows} state={state} top />
              </div>
            </article>
          );
        })}
      </div>
    </FoldContext.Provider>
  );
}
