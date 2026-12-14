// The send box of the Conversation view. Every send is confirmed: nothing can tell whether the
// terminal holds a draft or a menu. The message shows in the thread only once the transcript has it.
import { useRef, useState, type ReactNode } from "react";
import { api } from "../api";
import type { ConversationState } from "../conversationStore";
import { sendBlocked, sendResult, type SendResult } from "../conversationView";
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
export function ConversationComposer({ instanceId, state, wait, onOpenTerminal, refused, onResult }: ComposerProps): ReactNode {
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

  const openTerminal = <Button onClick={() => onOpenTerminal(true)}>Open Terminal</Button>;

  return (
    <div className={`${column} flex flex-col gap-[8px] py-[10px]`}>
      {blocked !== undefined && (
        <div className={note}>
          <span className="min-w-0 flex-[1_1_180px]">{blocked}</span>
          {!refused && openTerminal}
        </div>
      )}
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
      </div>
    </div>
  );
}
