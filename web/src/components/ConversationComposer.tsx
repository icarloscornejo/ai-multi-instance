// The send box of the Conversation view. Every send is confirmed: nothing can tell whether the
// terminal holds a draft or a menu. A confirmed message shows in the thread at once, marked until the
// transcript has it. Stop is one press: it says requested until the agent says it was interrupted.
// Attached images stay here until Send; "/" lists the commands, and picking one only fills the draft.
import { useId, useRef, useState, type ReactNode } from "react";
import { isComposerCommand, SLASH_COMMANDS, type SlashCommand } from "../../../server/src/slashCommands";
import { api } from "../api";
import { imageProblem, MAX_IMAGES, PASTABLE_IMAGE_ACCEPT, pickPastedImage } from "../pastedImage";
import { slashMatches } from "../slashMenu";
import { conversationOutbox, useOutbox } from "../conversationOutbox";
import { sensitiveActionsAllowed, type ConversationState } from "../conversationStore";
import { sendBlocked, sendResult, sendsOnEnter, stopResult, type SendResult } from "../conversationView";
import { useMediaQuery } from "../hooks/useIsMobile";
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
  // Something else on screen has the Open Terminal button, or none is needed.
  hideTerminal: boolean;
  onResult: (refusal: Refusal | undefined) => void;
  // A message was just put in the thread.
  onSent: () => void;
}

export type Refusal = Extract<SendResult, { sent: false }>;

const note: string = "flex flex-wrap items-center gap-[8px] text-[13px] text-txt-secondary";
const column: string = "mx-auto w-full max-w-[860px] flex-none px-[20px] max-md:px-[14px]";

// Apart from the composer: the conversation can change under a send (/clear, a restart), and the
// warning must outlive the composer it was sent from.
export function SendRefusal({ refusal, onOpenTerminal }: { refusal?: Refusal; onOpenTerminal?: ComposerProps["onOpenTerminal"] }): ReactNode {
  return (
    <div role="status" className={`${column} pt-[10px] empty:hidden`}>
      {refusal && (
        <div className={note}>
          <span className="min-w-0 flex-[1_1_180px]">
            <strong className="block text-status-warn">{refusal.title}</strong>
            {refusal.detail}
          </span>
          {onOpenTerminal && <Button onClick={() => onOpenTerminal(true)}>Open Terminal</Button>}
        </div>
      )}
    </div>
  );
}

// Keyed by conversation, so a draft never goes to another session.
export function ConversationComposer({ instanceId, state, wait, turn, onOpenTerminal, hideTerminal, onResult, onSent }: ComposerProps): ReactNode {
  const conversationKey: string = state.identity!.conversationKey;
  // Outside the component, so it is still there after another view, tab or session.
  const { draft: text, files, sent } = useOutbox(conversationKey);
  const provider = state.identity!.provider;
  const canAttach: boolean = state.capabilities?.attachments.support === "supported";
  const known: SlashCommand[] = (state.capabilities?.slashCommands.support === "supported" && SLASH_COMMANDS[provider]) || [];
  // Not while the agent may be waiting: these put the keyboard in the terminal, where its dialog is.
  const commands: SlashCommand[] = wait === undefined ? known : known.filter((command) => command.runs !== "terminal");
  const [problem, setProblem] = useState<string>();
  const picker = useRef<HTMLInputElement>(null);
  const listId: string = useId();
  // The draft the list was closed on, by Escape or by picking: typing anything else opens it again.
  const [dismissed, setDismissed] = useState<string>();
  const [active, setActive] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const touch: boolean = useMediaQuery("(pointer: coarse)");
  const blocked: string | undefined = sendBlocked(state, wait);
  // The request can outlive its message: the transcript may have it before the answer arrives.
  const [posting, setPosting] = useState(false);
  const inFlight: boolean = posting || sent.some((each) => each.phase === "sending");
  const commandWithImages: boolean = files.length > 0 && isComposerCommand(provider, text);
  // A refused send gives its images back, on top of any added meanwhile.
  const tooMany: boolean = files.length > MAX_IMAGES;
  const sendOff: boolean = blocked !== undefined || inFlight || text.trim() === "" || commandWithImages || tooMany;
  const matches: SlashCommand[] = confirming || dismissed === text ? [] : slashMatches(text, commands);
  const highlighted: number = Math.min(active, matches.length - 1);

  const attach = (added: File[]): void => {
    const kept: File[] = [...conversationOutbox.get(conversationKey).files];
    let refusedWhy: string | undefined;
    for (const file of added) {
      const why: string | undefined = imageProblem(file, kept.length);
      if (why === undefined) kept.push(file);
      else refusedWhy = why;
    }
    conversationOutbox.setFiles(conversationKey, kept);
    setProblem(refusedWhy);
    onResult(undefined);
  };

  const pick = (command: SlashCommand): void => {
    const draft: string = command.runs === "composer" ? command.name : "";
    conversationOutbox.setDraft(conversationKey, draft);
    setDismissed(draft);
    if (command.runs === "terminal") onOpenTerminal(true);
  };

  const askToSend = (): void => {
    onResult(undefined);
    setConfirming(true);
  };

  const send = async (): Promise<void> => {
    const actionId: string = newActionId();
    const since: string | undefined = state.events.reduce<string | undefined>(
      (newest, { timestamp }) => (newest === undefined || Date.parse(timestamp) > Date.parse(newest) ? timestamp : newest),
      undefined,
    );
    const attached: File[] = files;
    conversationOutbox.add(conversationKey, { actionId, text, since, images: attached.length });
    setConfirming(false);
    setProblem(undefined);
    onSent();
    box.current?.focus();
    setPosting(true);
    // Uploaded only now that Send is confirmed. The server takes back its own names, not paths.
    const images: string[] | undefined = await Promise.all(
      attached.map(async (file) => (await api.uploadPastedImage(file)).path.split("/").pop()!),
    ).catch(() => undefined);
    if (images === undefined) {
      setPosting(false);
      conversationOutbox.refused(conversationKey, actionId, text, attached);
      return onResult({ sent: false, refused: true, title: "Not sent", detail: "An image could not be uploaded." });
    }
    const answer: unknown = await api
      .sendConversationMessage(instanceId, { actionId, conversationKey, text, ...(images.length > 0 && { images }) })
      .catch(() => undefined);
    setPosting(false);
    const result: SendResult = sendResult(answer);
    if (result.sent) return conversationOutbox.answered(conversationKey, actionId, "sent");
    if (result.refused) conversationOutbox.refused(conversationKey, actionId, text, attached);
    // Already in the transcript: there is nothing left to warn about.
    else if (!conversationOutbox.get(conversationKey).sent.some((each) => each.actionId === actionId)) return;
    else conversationOutbox.answered(conversationKey, actionId, "uncertain");
    onResult(result);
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
          {!hideTerminal && openTerminal}
        </div>
      )}
      <div role="status" className={`${note} empty:hidden`}>
        {phase === "requested" && "Stop requested…"}
        {phase === "confirmed" && "Stop confirmed. Your last prompt may be back in the terminal input."}
      </div>
      {confirming ? (
        <div role="group" aria-label="Confirm sending" className={note}>
          <span className="min-w-0 flex-[1_1_240px]">
            MI cannot see a draft or a menu in the terminal. Anything already typed there is sent along.
          </span>
          <Button variant="primary" disabled={sendOff} onClick={() => void send()}>
            Send now
          </Button>
          {/* Focused, so a second Enter never confirms. */}
          <Button
            autoFocus
            onClick={() => {
              setConfirming(false);
              box.current?.focus();
            }}
          >
            Cancel
          </Button>
          {!hideTerminal && openTerminal}
        </div>
      ) : null}
      <div role="status" className={`${note} empty:hidden`}>
        {commandWithImages
          ? "A command takes no images. Remove them to send it."
          : tooMany
            ? `A message can have ${MAX_IMAGES} images at most. Remove some to send it.`
            : problem}
      </div>
      {files.length > 0 && (
        <ul aria-label="Attached images" className="flex flex-wrap gap-[8px]">
          {files.map((file, index) => (
            <li
              key={index}
              className="flex max-w-full items-center gap-[8px] rounded-md border border-line2 bg-panel2 py-[4px] pl-[10px] pr-[4px] text-[13px] text-txt-primary"
            >
              <span className="min-w-0 truncate">{file.name}</span>
              <Button
                aria-label={`Remove ${file.name}`}
                disabled={confirming}
                onClick={() => {
                  conversationOutbox.setFiles(conversationKey, files.filter((each) => each !== file));
                  setProblem(undefined);
                  box.current?.focus();
                }}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      {matches.length > 0 && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Commands"
          className="max-h-[220px] overflow-auto rounded-md border border-line2 bg-panel2 py-[4px]"
        >
          {matches.map((command, index) => (
            <li
              key={command.name}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === highlighted}
              ref={index === highlighted ? (option) => option?.scrollIntoView({ block: "nearest" }) : undefined}
              // The textarea keeps the focus and the phone keyboard.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(command)}
              className={`flex cursor-pointer items-center gap-[10px] px-[10px] py-[6px] text-[13px] pointer-coarse:min-h-[44px] ${
                index === highlighted ? "bg-panel3" : ""
              }`}
            >
              <span className="flex-none font-mono text-txt-primary">{command.name}</span>
              <span className="min-w-0 flex-1 text-txt-secondary">{command.description}</span>
              {command.runs === "terminal" && <span className="flex-none text-[12px] text-txt-secondary">Opens Terminal</span>}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-end gap-[8px]">
        <textarea
          ref={box}
          aria-label="Message"
          aria-controls={matches.length > 0 ? listId : undefined}
          aria-activedescendant={matches.length > 0 ? `${listId}-${highlighted}` : undefined}
          placeholder="Message Claude…"
          rows={2}
          value={text}
          readOnly={confirming}
          onPaste={(event) => {
            const image: File | null = canAttach
              ? pickPastedImage(Array.from(event.clipboardData.files), event.clipboardData.getData("text/plain"))
              : null;
            if (image === null || confirming) return;
            event.preventDefault();
            attach([image]);
          }}
          onChange={(event) => {
            conversationOutbox.setDraft(conversationKey, event.target.value);
            setDismissed(undefined);
            setActive(0);
            onResult(undefined);
          }}
          onKeyDown={(event) => {
            const { key, shiftKey, ctrlKey, metaKey, altKey, keyCode } = event;
            const { isComposing } = event.nativeEvent;
            // While an input method composes, the keys are its own.
            if (matches.length > 0 && !isComposing && keyCode !== 229 && !shiftKey && !ctrlKey && !metaKey && !altKey) {
              const step: number = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : 0;
              if (step !== 0 || key === "Enter" || key === "Tab" || key === "Escape") {
                event.preventDefault();
                // Only with the list open: Escape must not also close what is behind it.
                event.stopPropagation();
                if (step !== 0) setActive((highlighted + step + matches.length) % matches.length);
                else if (key === "Escape") setDismissed(text);
                else pick(matches[highlighted]);
                return;
              }
            }
            if (!sendsOnEnter({ key, shiftKey, ctrlKey, metaKey, altKey, keyCode, isComposing }, touch)) return;
            // Never a new line, also while Send is off.
            event.preventDefault();
            if (!sendOff && !confirming) askToSend();
          }}
          className={`${inputClassName} max-h-[160px] min-w-[180px] flex-1 resize-none [field-sizing:content] pointer-coarse:text-[16px]`}
        />
        {canAttach && (
          <>
            <input
              ref={picker}
              type="file"
              accept={PASTABLE_IMAGE_ACCEPT}
              multiple
              hidden
              aria-label="Images to attach"
              onChange={(event) => {
                attach(Array.from(event.target.files ?? []));
                // So the same file can be picked again after removing it.
                event.target.value = "";
              }}
            />
            <Button disabled={confirming} onClick={() => picker.current?.click()}>
              Attach
            </Button>
          </>
        )}
        <Button variant="primary" disabled={sendOff || confirming} onClick={askToSend}>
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
