// The send box of the Conversation view. Every send is confirmed: nothing can tell whether the
// terminal holds a draft or a menu. The message shows in the thread only once the transcript has it.
// Stop is one press: it says requested until the agent itself says it was interrupted.
import { useRef, useState, type ReactNode } from "react";
import { api } from "../api";
import { sensitiveActionsAllowed, type ConversationState } from "../conversationStore";
import { sendBlocked, sendResult, stopResult, type SendResult } from "../conversationView";
import { inputClassName } from "../ui";
import type { WaitEvidence } from "../types";
import { Button } from "./primitives";

// Not crypto.randomUUID: it is missing on the plain http of the local network.
const newActionId = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");

interface ComposerProps {
  instanceId: string;
  state: ConversationState;
  wait?: WaitEvidence;
  turn?: string;
  onOpenTerminal: (focusTerminal?: boolean) => void;
  // True while SendRefusal shows one, which has its own Open Terminal.
  refused: boolean;
  onResult: (refusal: Refusal | undefined) => void;
}

export type Refusal = Extract<SendResult, { sent: false }>;

const note: string = "flex flex-wrap items-center gap-[8px] text-[13px] text-txt-secondary";
const column: string = "mx-auto w-full max-w-[860px] flex-none px-[20px] max-md:px-[14px]";

// Apart from the composer: the conversation can change under a send (/clear, a restart), and the
// warning must outlive the composer it was sent from.
export function SendRefusal({ refusal, onOpenTerminal }: { refusal?: Refusal; onOpenTerminal: ComposerProps["onOpenTerminal"] }): ReactNode {
  return (
    <div role="status" className={`${column} pt-[10px] empty:hidden`}>
      {refusal && (
        <div className={note}>
          <span className="min-w-0 flex-[1_1_180px]">
            <strong className="block text-status-warn">{refusal.title}</strong>
            {refusal.detail}
          </span>
          <Button onClick={() => onOpenTerminal(true)}>Open Terminal</Button>
        </div>
      )}
    </div>
  );
}

// Keyed by conversation, so a draft never goes to another session.
export function ConversationComposer({ instanceId, state, wait, turn, onOpenTerminal, refused, onResult }: ComposerProps): ReactNode {
  const [text, setText] = useState("");
  const [step, setStep] = useState<"writing" | "confirming" | "sending">("writing");
  const box = useRef<HTMLTextAreaElement>(null);
  const blocked: string | undefined = sendBlocked(state, wait);

  const send = async (): Promise<void> => {
    setStep("sending");
    const answer: unknown = await api
      .sendConversationMessage(instanceId, { actionId: newActionId(), conversationKey: state.identity!.conversationKey, text })
      .catch(() => undefined);
    const result: SendResult = sendResult(answer);
    if (result.sent) setText("");
    else onResult(result);
    setStep("writing");
    box.current?.focus();
  };

  // The stop asked for in this view. It stays with its turn, so the next one can be stopped.
  const [asked, setAsked] = useState<{ turn: string; phase: "requested" | "confirmed" | "unconfirmed" }>();
  const phase = asked !== undefined && asked.turn === turn ? asked.phase : undefined;
  const stoppable: boolean = state.capabilities?.interrupt.support === "supported" && state.status === "running";

  // The newest turn asked to stop: the answer for an older one must not land on it.
  const latest = useRef<string>();
  const stop = async (running: string): Promise<void> => {
    latest.current = running;
    onResult(undefined);
    setAsked({ turn: running, phase: "requested" });
    const answer: unknown = await api
      .stopConversationTurn(instanceId, {
        actionId: newActionId(),
        conversationKey: state.identity!.conversationKey,
        turnStartedAt: running,
      })
      .catch(() => undefined);
    if (latest.current !== running) return;
    const refusal: Refusal | undefined = stopResult(answer);
    // Only a warning is passed on: success must not clear one raised meanwhile.
    if (refusal !== undefined) onResult(refusal);
    // "Not stopped" typed nothing, so it can be pressed again.
    if (refusal?.title === "Not stopped") setAsked(undefined);
    else setAsked({ turn: running, phase: refusal === undefined ? "confirmed" : "unconfirmed" });
  };

  const openTerminal = <Button onClick={() => onOpenTerminal(true)}>Open Terminal</Button>;

  return (
    <div className={`${column} flex flex-col gap-[8px] py-[10px]`}>
      {blocked !== undefined && (
        <div className={note}>
          <span className="min-w-0 flex-[1_1_180px]">{blocked}</span>
          {!refused && openTerminal}
        </div>
      )}
      <div role="status" className={`${note} empty:hidden`}>
        {phase === "requested" && "Stop requested…"}
        {phase === "confirmed" && "Stop confirmed. Your last prompt may be back in the terminal input."}
      </div>
      {step === "confirming" ? (
        <div role="group" aria-label="Confirm sending" className={note}>
          <span className="min-w-0 flex-[1_1_240px]">
            MI cannot see a draft or a menu in the terminal. Anything already typed there is sent along.
          </span>
          <Button variant="primary" disabled={blocked !== undefined} onClick={() => void send()}>
            Send now
          </Button>
          {/* Focused, so a second Enter never confirms. */}
          <Button
            autoFocus
            onClick={() => {
              setStep("writing");
              box.current?.focus();
            }}
          >
            Cancel
          </Button>
          {openTerminal}
        </div>
      ) : null}
      <div className="flex items-end gap-[8px]">
        <textarea
          ref={box}
          aria-label="Message"
          placeholder="Message Claude…"
          rows={2}
          value={text}
          readOnly={step !== "writing"}
          onChange={(event) => {
            setText(event.target.value);
            onResult(undefined);
          }}
          className={`${inputClassName} max-h-[160px] min-w-0 flex-1 resize-none [field-sizing:content] pointer-coarse:text-[16px]`}
        />
        <Button
          variant="primary"
          disabled={blocked !== undefined || step !== "writing" || text.trim() === ""}
          onClick={() => {
            onResult(undefined);
            setStep("confirming");
          }}
        >
          Send
        </Button>
        {stoppable && (
          <Button
            disabled={!sensitiveActionsAllowed(state) || wait !== undefined || turn === undefined || phase !== undefined}
            onClick={() => void stop(turn!)}
          >
            Stop
          </Button>
        )}
      </div>
    </div>
  );
}
