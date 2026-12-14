// The permission request or question the terminal is showing, answered from the page. The server
// lists only what a hook is still waiting on and checks every answer again. Key it by requestId, so
// nothing chosen for one request is ever sent for another.
import { useEffect, useState, type ReactNode } from "react";
import { parseConversationReceipt } from "../../../server/src/conversationContract";
import { api } from "../api";
import { inputClassName } from "../ui";
import type { PendingRequest, RequestChoice, RequestQuestion } from "../types";
import type { Refusal } from "./ConversationComposer";
import { Button } from "./primitives";

const POLL_MS = 1000;
// A card can replace another under the finger: a click already on its way must not answer it.
const ARM_MS = 600;

// Asked only while the agent may be waiting.
export function usePendingRequest(instanceId: string, active: boolean): PendingRequest | undefined {
  const [found, setFound] = useState<{ instanceId: string; request?: PendingRequest }>();
  useEffect(() => {
    if (!active) return;
    let current = true;
    const ask = (): void => {
      // A failed ask says nothing: the card stays, with what was typed into it.
      void api.getConversationRequests(instanceId).then(
        (requests) => current && setFound({ instanceId, request: requests[0] }),
        () => {},
      );
    };
    ask();
    const timer = setInterval(ask, POLL_MS);
    return () => {
      current = false;
      clearInterval(timer);
      setFound(undefined);
    };
  }, [instanceId, active]);
  return active && found?.instanceId === instanceId ? found.request : undefined;
}

interface Answer {
  selected: string[];
  other: string;
}

interface RequestProps {
  instanceId: string;
  request: PendingRequest;
  // The page is not up to date.
  disabled: boolean;
  onOpenTerminal: (focusTerminal?: boolean) => void;
  onResult: (refusal: Refusal | undefined) => void;
}

const row: string = "flex flex-wrap items-center gap-[8px]";
const choiceRow: string = "flex items-start gap-[8px] py-[2px] pointer-coarse:min-h-[44px] pointer-coarse:items-center";

interface QuestionProps {
  name: string;
  question: RequestQuestion;
  answer: Answer;
  disabled: boolean;
  onChange: (answer: Answer) => void;
}

function Question({ name, question, answer, disabled, onChange }: QuestionProps): ReactNode {
  const { multiSelect, options } = question;
  // A single choice is one option or one text, never both.
  const pick = (label: string, checked: boolean): void =>
    onChange(
      multiSelect
        ? { ...answer, selected: checked ? [...answer.selected, label] : answer.selected.filter((entry) => entry !== label) }
        : { selected: [label], other: "" },
    );
  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className="pb-[4px] font-bold text-txt-primary">{question.question}</legend>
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

export function ConversationRequest({ instanceId, request, disabled, onOpenTerminal, onResult }: RequestProps): ReactNode {
  const [sent, setSent] = useState(false);
  const [confirming, setConfirming] = useState<number>();
  const [answers, setAnswers] = useState<Answer[]>(() => (request.questions ?? []).map(() => ({ selected: [], other: "" })));
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setArmed(true), ARM_MS);
    return () => clearTimeout(timer);
  }, []);
  const off: boolean = disabled || sent || !armed;

  const send = async (choice: RequestChoice): Promise<void> => {
    setSent(true);
    setConfirming(undefined);
    onResult(undefined);
    const reply: unknown = await api
      .answerConversationRequest(instanceId, { requestId: request.requestId, conversationKey: request.conversationKey, choice })
      .catch(() => undefined);
    const parsed = parseConversationReceipt(reply);
    if (parsed.ok && parsed.value.state === "dispatched") return;
    setSent(false);
    onResult({
      sent: false,
      // Only the server can say nothing was done.
      refused: parsed.ok && parsed.value.state === "failed",
      title: parsed.ok ? "Not answered" : "The answer may not have arrived",
      detail: (parsed.ok && parsed.value.error?.message) || "Check the terminal.",
    });
  };

  const openTerminal = <Button onClick={() => onOpenTerminal(true)}>Open Terminal</Button>;
  const asking: boolean = request.kind === "question";
  const answered: boolean = answers.every(({ selected, other }) => selected.length > 0 || other.trim() !== "");
  const effect: string | undefined = request.always.find(({ index }) => index === confirming)?.effect;

  return (
    <section
      aria-label={asking ? "Claude is asking" : "Permission request"}
      className="mx-auto my-[8px] flex max-h-[60%] w-[calc(100%-40px)] max-w-[820px] flex-none flex-col gap-[10px] overflow-auto rounded-md border border-line2 bg-panel2 p-[12px] text-[13px] text-txt-secondary max-md:w-[calc(100%-28px)]"
    >
      <strong className="text-[15px] text-status-warn">{asking ? "Claude is asking" : `Claude wants to use ${request.toolName}`}</strong>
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
        <pre tabIndex={0} className="max-h-[30vh] min-h-[40px] overflow-auto whitespace-pre-wrap break-all rounded-sm bg-terminal p-[8px] text-txt-primary">
          {request.detail}
        </pre>
      )}
      {!asking && !request.allowable && <span>This is too long to show in full here. Allow it from the terminal.</span>}
      {effect !== undefined ? (
        <div role="group" aria-label="Confirm always allow" className={row}>
          <span className="min-w-0 flex-[1_1_240px] break-words text-txt-primary">{effect}</span>
          <Button variant="primary" disabled={off} onClick={() => void send({ type: "always", index: confirming!, confirmed: true })}>
            Confirm
          </Button>
          {/* Focused, so a second Enter never confirms. */}
          <Button autoFocus onClick={() => setConfirming(undefined)}>
            Cancel
          </Button>
        </div>
      ) : (
        <div className={row}>
          {asking ? (
            <Button
              variant="primary"
              disabled={off || !answered}
              onClick={() => void send({ type: "answers", answers })}
            >
              Send answers
            </Button>
          ) : (
            <>
              <Button variant="primary" disabled={off || !request.allowable} onClick={() => void send({ type: "allow" })}>
                Allow once
              </Button>
              <Button variant="danger" disabled={off} onClick={() => void send({ type: "deny" })}>
                Deny
              </Button>
              {request.always.map(({ index }) => (
                <Button key={index} disabled={off} onClick={() => setConfirming(index)}>
                  Always allow{request.always.length > 1 ? ` (${index + 1})` : ""}…
                </Button>
              ))}
            </>
          )}
          {openTerminal}
        </div>
      )}
    </section>
  );
}
