// The external producer's snapshot, drawn as supplied. MI never interprets the workflow.
import { createContext, useContext, useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactElement } from "react";
import { api } from "../api";
import {
  beginAnswer,
  canAnswer,
  dollars,
  externalCost,
  literalText,
  lockEntry,
  markTyped,
  newestEvents,
  questionKey,
  releaseAnswer,
  safeLink,
  subscribeLocks,
  typedStillValid,
  updatedAgo,
} from "../externalData";
import type { AgentState, LiveStatus, SessionData, SessionEvent, SessionTab } from "../types";
import { errorTextClassName, segmentedButtonClassName } from "../ui";
import { linkClassName, Markdown } from "./Markdown";
import { Button, MetricRow } from "./primitives";

// Types into that session's own terminal; false when its socket is not open.
export const SendInputContext = createContext<(instanceId: string, text: string) => boolean>(() => false);

const READ_TIMEOUT_MS = 10_000;
const SEVERITY_CLASS_NAMES: Record<NonNullable<SessionEvent["severity"]>, string> = {
  neutral: "text-txt-secondary",
  success: "text-diff-added",
  warning: "text-status-warn",
  error: "text-diff-removed",
};

interface ExternalDataProps {
  instanceId: string;
  data: SessionData | undefined;
  unreachable: boolean;
  state: AgentState | undefined;
  live: LiveStatus | undefined;
  className?: string;
}

function Tabs({ tabs }: { tabs: SessionTab[] }): ReactElement {
  const [chosen, setChosen] = useState<string>(tabs[0].name);
  const id: string = useId();
  const index: number = Math.max(0, tabs.findIndex((tab) => tab.name === chosen));
  const tab: SessionTab = tabs[index];
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const targets: Record<string, number> = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 };
    if (!(event.key in targets)) return;
    event.preventDefault();
    const next: number = (targets[event.key] + tabs.length) % tabs.length;
    setChosen(tabs[next].name);
    (event.currentTarget.children[next] as HTMLElement).focus();
  };
  return (
    <div className="flex flex-col gap-[8px]">
      <div role="tablist" aria-label="External tabs" onKeyDown={onKeyDown} className="flex flex-wrap gap-[4px]">
        {tabs.map((one, position) => (
          <button
            key={one.name}
            type="button"
            role="tab"
            id={`${id}-${position}`}
            aria-selected={position === index}
            aria-controls={`${id}-panel`}
            tabIndex={position === index ? 0 : -1}
            onClick={() => setChosen(one.name)}
            className={segmentedButtonClassName(position === index)}
          >
            {one.name}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${index}`}>
        {tab.type === "markdown" && <Markdown source={tab.content} />}
        {tab.type === "table" && (
          <div className="overflow-x-auto" tabIndex={0}>
            {/* Normal wrapping, so a wide table scrolls instead of squeezing to one letter per line. */}
            <table className="w-full text-left [overflow-wrap:normal]">
              <thead>
                <tr>
                  {tab.columns.map((column, position) => (
                    <th key={position} className="border-b border-line p-[4px] font-semibold">{column}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {tab.rows.map((row, position) => (
                  <tr key={position}>
                    {row.map((cell, cellPosition) => (
                      <td key={cellPosition} className="border-b border-line p-[4px] align-top">{String(cell ?? "")}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {tab.type === "key-value" && (
          <dl className="flex flex-col gap-[4px] [overflow-wrap:anywhere]">
            {Object.entries(tab.values).map(([key, value]) => (
              <div key={key} className="flex flex-wrap justify-between gap-x-[10px]">
                <dt className="text-txt-secondary">{key}</dt>
                <dd className="font-mono text-txt-bright">{String(value ?? "")}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </div>
  );
}

// Callers key it by instance id, so a pending answer never carries over to another session.
export function ExternalData({ instanceId, data, unreachable, state, live, className = "" }: ExternalDataProps): ReactElement | null {
  const send = useContext(SendInputContext);
  const readLock = () => lockEntry(instanceId);
  const lock = useSyncExternalStore(subscribeLocks, readLock, readLock);
  const [notice, setNotice] = useState<string | null>(null);
  const latestRef = useRef({ data, unreachable });
  latestRef.current = { data, unreachable };
  const aliveRef = useRef<boolean>(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (lock?.status !== "typed" || (data?.readAt ?? 0) <= (lock.typedAt ?? 0)) return;
    if (!typedStillValid(lock.key, data, state)) releaseAnswer(instanceId, lock.token);
  }, [instanceId, lock, data, state]);

  const snapshot = data?.snapshot;
  if (!data || !snapshot) return null;
  const { stages, question, budget, events = [], tabs = [] } = snapshot;
  const cost: string | null = externalCost(live, snapshot);
  const stale: boolean = data.stale === true && typeof data.updatedAt === "string";
  if (!stale && !stages && !question && cost === null && budget === undefined && events.length === 0 && tabs.length === 0 && notice === null) return null;

  const key: string | null = questionKey(question);
  const answerable: boolean = key !== null && !unreachable && canAnswer(key, data, state);

  const answer = async (asked: string, text: string): Promise<void> => {
    const refuse = (reason: string): void => setNotice(`Nothing was sent: ${reason}.`);
    const token: number | null = beginAnswer(instanceId, asked);
    if (token === null) return refuse("an answer is already pending or typed");
    setNotice(null);
    let typed: boolean = false;
    try {
      const signal: AbortSignal = AbortSignal.timeout(READ_TIMEOUT_MS);
      const [fresh, states] = await Promise.all([api.getSessionData(instanceId, signal), api.getAgentStates(signal, true)]);
      const latest = latestRef.current;
      // Closed or switched while reading: the person is no longer looking at this question.
      if (!aliveRef.current) return;
      if (latest.unreachable || !canAnswer(asked, latest.data, "waiting") || !canAnswer(asked, fresh, states[instanceId]?.state)) {
        refuse("the question changed, went stale or the session is no longer waiting");
      } else if (!send(instanceId, literalText(text))) {
        refuse("the terminal is not connected");
      } else {
        typed = true;
        markTyped(instanceId, token);
      }
    } catch {
      refuse("the session could not be read");
    } finally {
      if (!typed) releaseAnswer(instanceId, token);
    }
  };

  return (
    // Not a landmark: the panel and the inspector behind it can both be on screen.
    <div data-external="" className={`flex flex-col gap-[10px] text-[12px] text-txt-body [overflow-wrap:anywhere] ${className}`.trim()}>
      {/* Secondary, not SectionHeader's dim: dim text fails contrast in the light theme. */}
      <h3 className="text-[10px] font-semibold uppercase tracking-[.08em] text-txt-secondary">External data</h3>
      {stale && <div className="text-txt-secondary">{updatedAgo(data.updatedAt as string, Date.now())}</div>}
      {stages && (
        <ol aria-label="Stages" className="flex flex-wrap gap-[5px]">
          {stages.names.map((name, index) => (
            <li
              key={name}
              aria-current={index === stages.current ? "step" : undefined}
              className={`rounded-sm bg-soft px-[8px] py-[4px] text-[11px] ${index === stages.current ? "font-bold text-txt-bright" : "text-txt-secondary"}`}
            >
              {name}
              {index === stages.current && " · Current"}
            </li>
          ))}
        </ol>
      )}
      {question && key !== null && (
        <div className="flex flex-col gap-[8px]">
          <p className={`whitespace-pre-wrap ${answerable ? "font-semibold text-txt-bright" : "text-txt-secondary"}`}>{question.text}</p>
          {question.options && question.options.length > 0 && (
            <div className="flex flex-wrap gap-[6px]">
              {question.options.map((option, index) => (
                <Button key={index} disabled={!answerable || lock !== undefined} title={option.text} onClick={() => void answer(key, option.text)}>
                  {option.label}
                </Button>
              ))}
            </div>
          )}
          {/* A label can differ from what it types, and a title is invisible on touch. */}
          {question.options
            ?.filter((option) => literalText(option.text) !== option.label)
            .map((option, index) => (
              <div key={index} className="text-[11px] text-txt-secondary">
                {option.label} types: <code className="whitespace-pre-wrap">{literalText(option.text)}</code>
              </div>
            ))}
          {lock?.status === "typed" && <div role="status">Typed in the terminal. Press Enter there to send.</div>}
        </div>
      )}
      {notice !== null && <div role="alert" className={errorTextClassName}>{notice}</div>}
      {cost !== null && <MetricRow label="External cost" value={cost} />}
      {budget !== undefined && <MetricRow label="Budget" value={dollars(budget)} />}
      {events.length > 0 && (
        <ul aria-label="External events" className="flex flex-col gap-[4px]">
          {newestEvents(events).map((event, index) => {
            const severity = event.severity ?? "neutral";
            const href: string | null = safeLink(event.link);
            return (
              <li key={index}>
                <span className="font-mono text-txt-secondary">
                  {new Date(event.time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </span>{" "}
                {severity !== "neutral" && <span className={`font-semibold ${SEVERITY_CLASS_NAMES[severity]}`}>{severity} </span>}
                {event.text}{" "}
                {href !== null && (
                  <a href={href} target="_blank" rel="noopener noreferrer" className={linkClassName}>
                    Link
                  </a>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {tabs.length > 0 && <Tabs tabs={tabs} />}
    </div>
  );
}
