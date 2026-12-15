// The permission request or question the terminal is showing, answered from the page. The server
// lists only what a hook is still waiting on and checks every answer again. Key it by requestId, so
// nothing chosen for one request is ever sent for another.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { parseConversationReceipt } from "../../../server/src/conversationContract";
import { api } from "../api";
import { NO_REQUESTS, answered, dismissed, listed, sending, type AnswerOutcome, type CardPhase, type CardState } from "../requestLifecycle";
import { inputClassName } from "../ui";
import type { PendingRequest, RequestChoice, RequestQuestion } from "../types";
import type { Refusal } from "./ConversationComposer";
import { Button } from "./primitives";

const POLL_MS = 1000;
// A card can replace another under the finger: a click already on its way must not answer it.
const ARM_MS = 600;
// The server saying one of these means nobody can answer that request from here any more.
const CLOSED_CODES: readonly string[] = ["no-request", "already-answered", "identity-changed"];

// Asked while the agent may be waiting, and until the card that is up has ended.
export function usePendingRequest(instanceId: string, supported: boolean, waiting: boolean) {
  const [held, setHeld] = useState<{ instanceId: string; state: CardState }>();
  const state: CardState = supported && held?.instanceId === instanceId ? held.state : NO_REQUESTS;
  const phase: CardPhase | undefined = state.card?.phase;
  const polling: boolean = supported && (waiting || phase === "pending" || phase === "sent");
  const polls = useRef(0);
  // A change to the state of this instance only: a late result must not land on another one.
  const change = (next: (state: CardState) => CardState): void =>
    setHeld((current) => (current?.instanceId === instanceId ? { instanceId, state: next(current.state) } : current));
  useEffect(() => () => setHeld(undefined), [instanceId, supported]);
  useEffect(() => {
    if (!polling) return;
    let current = true;
    const ask = (): void => {
      const poll: number = ++polls.current;
      // A failed ask says nothing: the card stays, with what was typed into it.
      void api.getConversationRequests(instanceId).then(
        (requests) => {
          if (!current) return;
          setHeld((held) => ({
            instanceId,
            state: listed(held?.instanceId === instanceId ? held.state : NO_REQUESTS, poll, requests[0], Date.now()),
          }));
        },
        () => {},
      );
    };
    ask();
    const timer = setInterval(ask, POLL_MS);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [instanceId, polling]);
  return {
    card: state.card,
    sending: (): void => change(sending),
    answered: (requestId: string, outcome: AnswerOutcome): void => change((state) => answered(state, requestId, outcome)),
    dismiss: (): void => change(dismissed),
  };
}

interface Answer {
  selected: string[];
  other: string;
}

interface RequestProps {
  instanceId: string;
  request: PendingRequest;
  // An answer is on its way, or was taken.
  sent: boolean;
  // The page is not up to date.
  disabled: boolean;
  onOpenTerminal: (focusTerminal?: boolean) => void;
  onSend: () => void;
  onResult: (outcome: AnswerOutcome, refusal?: Refusal) => void;
}

const cardClassName: string =
  "mx-auto my-[8px] flex max-h-[60%] w-[calc(100%-40px)] max-w-[820px] flex-none flex-col gap-[10px] overflow-auto rounded-md border border-line2 bg-panel2 p-[12px] text-[13px] text-txt-secondary max-md:w-[calc(100%-28px)]";
const detailClassName: string =
  "max-h-[30vh] min-h-[40px] overflow-auto whitespace-pre-wrap break-all rounded-sm bg-terminal p-[8px] text-txt-primary";
const row: string = "flex flex-wrap items-center gap-[8px]";
const choiceRow: string = "flex items-start gap-[8px] py-[2px] pointer-coarse:min-h-[44px] pointer-coarse:items-center";

const labelOf = (request: PendingRequest): string => (request.kind === "question" ? "Claude is asking" : "Permission request");

interface QuestionProps {
  name: string;
  question: RequestQuestion;
  answer: Answer;
  disabled: boolean;
  onChange: (answer: Answer) => void;
}

function Question({ name, question, answer, disabled, onChange }: QuestionProps): ReactNode {
  const { header, multiSelect, options } = question;
  // A single choice is one option or one text, never both.
  const pick = (label: string, checked: boolean): void =>
    onChange(
      multiSelect
        ? { ...answer, selected: checked ? [...answer.selected, label] : answer.selected.filter((entry) => entry !== label) }
        : { selected: [label], other: "" },
    );
  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className="pb-[4px] font-bold text-txt-primary">
        {header !== "" && <span className="block text-[12px] font-normal text-txt-secondary">{header}</span>}
        {question.question}
      </legend>
      {options.map(({ label, description }) => (
        <label key={label} className={choiceRow}>
          <input
            type={multiSelect ? "checkbox" : "radio"}
            name={name}
            checked={answer.selected.includes(label)}
            onChange={(event) => pick(label, event.target.checked)}
          />
          <span className="min-w-0 break-words">
            <span className="text-txt-primary">{label}</span>
            {description !== undefined && <span className="block text-[12px]">{description}</span>}
          </span>
        </label>
      ))}
      <input
        type="text"
        aria-label={`Other answer to: ${question.question}`}
        placeholder="Other…"
        value={answer.other}
        onChange={(event) => onChange({ selected: multiSelect ? answer.selected : [], other: event.target.value })}
        className={`${inputClassName} mt-[4px] w-full pointer-coarse:min-h-[44px] pointer-coarse:text-[16px]`}
      />
    </fieldset>
  );
}

// No button here looks or acts as the default one: approving takes a deliberate press.
export function ConversationRequest({ instanceId, request, sent, disabled, onOpenTerminal, onSend, onResult }: RequestProps): ReactNode {
  const [confirming, setConfirming] = useState<number>();
  const [answers, setAnswers] = useState<Answer[]>(() => (request.questions ?? []).map(() => ({ selected: [], other: "" })));
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setArmed(true), ARM_MS);
    return () => clearTimeout(timer);
  }, []);
  const off: boolean = disabled || sent || !armed;

  const send = async (choice: RequestChoice): Promise<void> => {
    onSend();
    setConfirming(undefined);
    const reply: unknown = await api
      .answerConversationRequest(instanceId, { requestId: request.requestId, conversationKey: request.conversationKey, choice })
      .catch(() => undefined);
    const parsed = parseConversationReceipt(reply);
    if (parsed.ok && parsed.value.state === "dispatched") return onResult("dispatched");
    const code: string = (parsed.ok && parsed.value.error?.code) || "";
    onResult(CLOSED_CODES.includes(code) ? "closed" : "failed", {
      sent: false,
      // Only the server can say nothing was done.
      refused: parsed.ok && parsed.value.state === "failed",
      title: parsed.ok ? "Not answered" : "The answer may not have arrived",
      detail: (parsed.ok && parsed.value.error?.message) || "Check the terminal.",
    });
  };

  const openTerminal = <Button onClick={() => onOpenTerminal(true)}>Open Terminal</Button>;
  const asking: boolean = request.kind === "question";
  const readable: boolean = !asking || (request.questions?.length ?? 0) > 0;
  const complete: boolean = answers.every(({ selected, other }) => selected.length > 0 || other.trim() !== "");
  const effect: string | undefined = request.always.find(({ index }) => index === confirming)?.effect;

  return (
    <section aria-label={labelOf(request)} className={cardClassName}>
      <strong className="text-[15px] text-status-warn">{asking ? "Claude is asking" : `Claude wants to use ${request.toolName}`}</strong>
      <span className="break-words">
        In <span className="break-all text-txt-primary">{request.cwd}</span>
        {!asking && ". Allow once covers only this request."}
      </span>
      {asking ? (
        (request.questions ?? []).map((question, position) => (
          <Question
            key={question.question}
            name={`${request.requestId}-${position}`}
            question={question}
            answer={answers[position]}
            disabled={off}
            onChange={(answer) => setAnswers(answers.map((entry, index) => (index === position ? answer : entry)))}
          />
        ))
      ) : (
        <pre tabIndex={0} className={detailClassName}>
          {request.detail}
        </pre>
      )}
      {!asking && !request.allowable && <span>This is too long to show in full here. Allow it from the terminal.</span>}
      {!asking && <span>The terminal may offer more options.</span>}
      {effect !== undefined ? (
        // Keyed: a reused button would not take the focus Cancel asks for.
        <div key="confirm" role="group" aria-label="Confirm always allow" className={row}>
          <span className="min-w-0 flex-[1_1_240px] break-words text-txt-primary">{effect}</span>
          <Button disabled={off} onClick={() => void send({ type: "always", index: confirming!, confirmed: true })}>
            Confirm
          </Button>
          {/* Focused, so a second Enter never confirms. */}
          <Button autoFocus onClick={() => setConfirming(undefined)}>
            Cancel
          </Button>
        </div>
      ) : (
        <div key="choices" className={row}>
          {!asking && (
            <>
              <Button disabled={off || !request.allowable} onClick={() => void send({ type: "allow" })}>
                Allow once
              </Button>
              {request.always.map(({ index }) => (
                <Button key={index} disabled={off} onClick={() => setConfirming(index)}>
                  Always allow{request.always.length > 1 ? ` (${index + 1})` : ""}…
                </Button>
              ))}
              <Button variant="danger" disabled={off} onClick={() => void send({ type: "deny" })}>
                Deny
              </Button>
            </>
          )}
          {asking && readable && (
            <Button variant="primary" disabled={off || !complete} onClick={() => void send({ type: "answers", answers })}>
              Send answers
            </Button>
          )}
          {openTerminal}
        </div>
      )}
    </section>
  );
}

export const CLOSED_TITLE: Record<"resolved" | "expired", string> = { resolved: "No longer open", expired: "Expired" };

interface ClosedProps {
  request: PendingRequest;
  phase: "resolved" | "expired";
  onOpenTerminal: (focusTerminal?: boolean) => void;
  onDismiss: (button: HTMLElement) => void;
}

// What became of a card that was up. It has nothing that answers.
export function ClosedRequest({ request, phase, onOpenTerminal, onDismiss }: ClosedProps): ReactNode {
  return (
    <section aria-label={labelOf(request)} className={cardClassName}>
      <strong className="text-[15px] text-txt-primary">{CLOSED_TITLE[phase]}</strong>
      {request.kind === "question" ? (
        (request.questions ?? []).map(({ question }) => (
          <span key={question} className="break-words">
            {question}
          </span>
        ))
      ) : (
        <pre tabIndex={0} className={detailClassName}>
          {request.detail}
        </pre>
      )}
      <div className={row}>
        <Button onClick={() => onOpenTerminal(true)}>Open Terminal</Button>
        <Button onClick={(event) => onDismiss(event.currentTarget)}>Dismiss</Button>
      </div>
    </section>
  );
}
