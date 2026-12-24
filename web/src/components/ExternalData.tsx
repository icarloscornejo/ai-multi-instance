// The external producer's snapshot, drawn as supplied. MI never interprets the workflow.
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactElement } from "react";
import { api } from "../api";
import {
  beginAnswer,
  canAnswer,
  literalText,
  lockEntry,
  markTyped,
  questionKey,
  releaseAnswer,
  subscribeLocks,
  typedStillValid,
  updatedAgo,
} from "../externalData";
import type { AgentState, SessionData } from "../types";
import { errorTextClassName } from "../ui";
import { Button, StatusLabel } from "./primitives";

// Types into that session's own terminal; false when nothing was sent or held. While the terminal
// is reconnecting input is held for a moment, unless "confirmed" asks for a send that happens now.
export type SendInput = (instanceId: string, text: string, options?: { confirmed: boolean }) => boolean;
export const SendInputContext = createContext<SendInput>(() => false);

const READ_TIMEOUT_MS = 10_000;

// Arrow, Home and End move through a tablist; the chosen tab takes the focus.
export function onTabListKeyDown(event: KeyboardEvent<HTMLDivElement>, index: number, count: number, choose: (next: number) => void): void {
  const targets: Record<string, number> = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: count - 1 };
  if (!(event.key in targets)) return;
  event.preventDefault();
  const next: number = (targets[event.key] + count) % count;
  choose(next);
  (event.currentTarget.children[next] as HTMLElement).focus();
}

// The quick answer rules of the question band.
function useAnswer(instanceId: string, data: SessionData | undefined, unreachable: boolean, state: AgentState | undefined) {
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
      } else if (!send(instanceId, literalText(text), { confirmed: true })) {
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

  const key: string | null = questionKey(data?.snapshot?.question);
  const answerable: boolean = key !== null && !unreachable && canAnswer(key, data, state);
  return { key, answerable, answer, lock, notice };
}

const isStale = (data: SessionData): boolean => data.stale === true && typeof data.updatedAt === "string";

const bandClassName = "border-b border-line bg-panel px-[20px] max-[767px]:px-[13px]";

interface SessionContextProps {
  instanceId: string;
  data: SessionData | undefined;
  unreachable: boolean;
  state: AgentState | undefined;
  // The status that asks for the person, with its minutes; null shows no question band.
  need: { status: "waiting" | "stalled"; minutes: number | null } | null;
}

// The band of the question being asked, in the side panel and above Details.
// Callers key it by instance id, so a pending answer never carries over to another session.
export function SessionContext({ instanceId, data, unreachable, state, need }: SessionContextProps): ReactElement {
  const { key, answerable, answer, lock, notice } = useAnswer(instanceId, data, unreachable, state);
  const snapshot = data?.snapshot;
  const stale: boolean = data !== undefined && !!snapshot && isStale(data);
  const question = snapshot?.question;
  const messages: ReactElement = (
    <>
      {lock?.status === "typed" && <div role="status" className="text-[12px]">Typed in the terminal. Press Enter there to send.</div>}
      {notice !== null && <div role="alert" className={errorTextClassName}>{notice}</div>}
    </>
  );
  return (
    <div className="text-txt-primary [overflow-wrap:anywhere]">
      {need !== null ? (
        <div className="flex flex-col gap-[10px] border-b border-line bg-panel px-[20px] py-[14px] max-[767px]:px-[14px] max-[767px]:py-[12px]">
          <div className="flex items-center gap-[10px]">
            <StatusLabel kind={need.status} />
            {need.minutes !== null && (
              <span className="text-[12px] text-txt-secondary">
                {need.minutes}m {need.status === "stalled" ? "idle" : "waiting"}
              </span>
            )}
          </div>
          <p className="whitespace-pre-wrap text-[13px] leading-[1.55]">
            {need.status === "stalled"
              ? "This session has exceeded its idle timeout. It remains active."
              : (question?.text ?? "Terminal awaiting input. Read the latest output below.")}
          </p>
          {need.status === "waiting" && key !== null && question?.options && question.options.length > 0 && (
            <div className="flex flex-wrap gap-[10px]">
              {question.options.map((option, index) => (
                <Button
                  key={index}
                  variant={index === 0 ? "primary" : "secondary"}
                  className="max-[767px]:min-h-[42px]"
                  disabled={!answerable || lock !== undefined}
                  title={stale ? "The question is stale" : option.text}
                  onClick={() => void answer(key, option.text)}
                >
                  {option.label}
                </Button>
              ))}
            </div>
          )}
          {/* A label can differ from what it types, and a title is invisible on touch. */}
          {need.status === "waiting" &&
            question?.options
              ?.filter((option) => literalText(option.text) !== option.label)
              .map((option, index) => (
                <div key={index} className="text-[11px] text-txt-secondary">
                  {option.label} types: <code className="whitespace-pre-wrap">{literalText(option.text)}</code>
                </div>
              ))}
          {need.status === "waiting" && question !== undefined && stale && data?.updatedAt && (
            <div className="text-[11px] text-txt-secondary">{updatedAgo(data.updatedAt, Date.now())}</div>
          )}
          {messages}
        </div>
      ) : (
        (lock?.status === "typed" || notice !== null) && <div className={`${bandClassName} py-[12px]`}>{messages}</div>
      )}
    </div>
  );
}
