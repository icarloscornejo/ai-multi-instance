// The send box of the Conversation view. Enter or the button hands the message to the outbox, also
// while the agent works or the connection is down; what has not been typed yet is listed above the
// box, and Recover or Esc takes the last one back. Stop is one press: Interrupted only once the agent
// says so, and then Continue sends a new turn with its own press. Images are picked, pasted or
// dropped and stay here until the send; "/" lists the commands, and picking one only completes it.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  COMMAND_REFUSALS,
  commandRefusal,
  parseCommand,
  SLASH_COMMANDS,
  type CommandRefusal,
  type SlashCommand,
} from "../../../server/src/slashCommands";
import { api } from "../api";
import { imageProblem, MAX_IMAGES, PASTABLE_IMAGE_ACCEPT, pastedFiles } from "../pastedImage";
import { completeCommand, normalizeCommand, slashMatches } from "../slashMenu";
import { conversationOutbox, newActionId, newestAt, useOutbox, type Outcome, type Outgoing } from "../conversationOutbox";
import { conversationStore, sensitiveActionsAllowed, type ConversationState } from "../conversationStore";
import { heldRows, planCount, sendBlocked, sendsOnEnter, stopResult, turnRunning, type Refusal } from "../conversationView";
import { useMediaQuery } from "../hooks/useIsMobile";
import type { ConversationEvent, WaitEvidence } from "../types";
import { ConversationCommand } from "./ConversationCommand";
import { Button, IconButton } from "./primitives";

const CONTINUE_TEXT = "Continue from where you were interrupted, with the same context.";

// The last stop asked for. Outside the component, so it and its late answer outlive a look at another
// tab. `resumed`: a message is on its way or accepted. `over`: nothing more to offer, no turn promised.
interface Stop {
  conversationKey: string;
  turn: string;
  phase: "requested" | "confirmed" | "unconfirmed" | "failed" | "resumed" | "over";
  // The newest event when it was confirmed: a user message after it is a later turn.
  since?: string;
  warning?: Refusal;
}

let held: Stop | undefined;
const heldListeners = new Set<() => void>();
const hold = (next: Stop | undefined): void => {
  held = next;
  for (const listener of heldListeners) listener();
};
const subscribeHeld = (listener: () => void): (() => void) => {
  heldListeners.add(listener);
  return () => void heldListeners.delete(listener);
};
const readHeld = (): Stop | undefined => held;

// The pressed button goes away: the focus stays on the panel.
const keepFocus = (button: HTMLElement): void => button.closest<HTMLElement>('[role="tabpanel"]')?.focus();

// Counts from the server's start of the turn. The interval only redraws: it never ends a turn.
function Working({ turn }: { turn?: string }): ReactNode {
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((tick) => tick + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds: number | undefined =
    turn === undefined ? undefined : Math.max(0, Math.floor((Date.now() - Date.parse(turn)) / 1000));
  return (
    <span className="flex items-center gap-[8px] text-txt-primary">
      <span aria-hidden="true" className="spinner motion-reduce:!animate-none" />
      <span role="status">Working</span>
      {seconds !== undefined && (
        <span aria-hidden="true" className="tabular-nums text-txt-secondary">{`${Math.floor(seconds / 60)}m ${seconds % 60}s`}</span>
      )}
    </span>
  );
}

const heldLabel = ({ phase }: Outgoing, live: boolean): string =>
  phase === "queued" ? "Queued" : live ? "Sending…" : "Waiting for connection";

const imageCount = ({ length }: File[]): string => `${length} image${length === 1 ? "" : "s"}`;

interface ComposerProps {
  instanceId: string;
  state: ConversationState;
  wait?: WaitEvidence;
  turn?: string;
  onOpenTerminal: (focusTerminal?: boolean) => void;
  // Something else on screen has the Open Terminal button, or none is needed.
  hideTerminal: boolean;
  onResult: (refusal: Refusal | undefined) => void;
  // Takes back a warning, if it is still the one shown.
  onWithdraw: (refusal: Refusal) => void;
  // A message was just put in the thread.
  onSent: () => void;
}

export type { Refusal };

const note: string = "flex flex-wrap items-center gap-[8px] text-[13px] text-txt-secondary";
// The thread's size and width: see .convo-band.
const column: string = "convo convo-band flex-none max-md:[--convo-gutter:28px]";
const popup: string = "rounded-[15px] border border-line2 bg-panel2";
const round: string = "rounded-full!";

const icon = (path: string, fill: string = "none"): ReactNode => (
  <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill={fill} stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
    <path d={path} />
  </svg>
);
const CLIP: string = "M21 11l-8.5 8.5a5 5 0 0 1-7-7L14 4a3.3 3.3 0 0 1 4.700 4.700L10 17.400a1.700 1.700 0 0 1-2.400-2.400L15 7.500";
const ARROW_UP: string = "M12 19V5M5 12l7-7 7 7";
const SQUARE: string = "M7 7h10v10H7z";

function Thumbnail({ file, onRemove }: { file: File; onRemove: () => void }): ReactNode {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const made: string = URL.createObjectURL(file);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);
  return (
    <li className="relative flex-none">
      <img src={url} alt={file.name} className="h-[54px] w-[72px] rounded-md border border-line2 object-cover" />
      {/* The circle stays small; on touch the button around it is 44 px. */}
      <button
        type="button"
        aria-label={`Remove ${file.name}`}
        title={`Remove ${file.name}`}
        onClick={onRemove}
        className="absolute right-0 top-0 flex items-start justify-end p-[2px]"
      >
        <span aria-hidden="true" className="flex h-[20px] w-[20px] items-center justify-center rounded-full border border-line2 bg-surface text-[13px] leading-none text-txt-primary">
          ×
        </span>
      </button>
    </li>
  );
}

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
export function ConversationComposer({ instanceId, state, wait, turn, onOpenTerminal, hideTerminal, onResult, onWithdraw, onSent }: ComposerProps): ReactNode {
  const conversationKey: string = state.identity!.conversationKey;
  // Outside the component, so it is still there after another view, tab or session.
  const { draft: text, files, sent, conflict } = useOutbox(conversationKey);
  const provider = state.identity!.provider;
  const canAttach: boolean = state.capabilities?.attachments.support === "supported";
  const canCommand: boolean = state.capabilities?.slashCommands.support === "supported";
  // The session's own list, asked for once a command is being typed. The built-ins stand in until then.
  const [listed, setListed] = useState<SlashCommand[]>();
  const commands: SlashCommand[] = canCommand ? (listed ?? SLASH_COMMANDS[provider] ?? []) : [];
  const typingCommand: boolean = canCommand && text.startsWith("/");
  useEffect(() => {
    if (!typingCommand) return;
    void api
      .getConversationCommands(instanceId)
      .then((answer) => {
        if (Array.isArray(answer) && answer.length > 0) setListed(answer);
      })
      .catch(() => {});
  }, [instanceId, typingCommand]);
  const generation: string | undefined = state.identity!.generation;
  useEffect(() => conversationOutbox.arrived(instanceId, conversationKey, generation ?? ""), [instanceId, conversationKey, generation]);
  const [problem, setProblem] = useState<string>();
  const picker = useRef<HTMLInputElement>(null);
  const listId: string = useId();
  // The draft the list was closed on, by Escape or by picking: typing anything else opens it again.
  const [dismissed, setDismissed] = useState<string>();
  const [active, setActive] = useState(0);
  const [caret, setCaret] = useState<number>();
  // Where the caret goes once a completion is in the box.
  const moveCaret = useRef<number>();
  const box = useRef<HTMLTextAreaElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const touch: boolean = useMediaQuery("(pointer: coarse)");

  const stored: Stop | undefined = useSyncExternalStore(subscribeHeld, readHeld, readHeld);
  const asked: Stop | undefined =
    stored?.conversationKey === conversationKey && (turn === undefined || turn === stored.turn) ? stored : undefined;
  const { since } = asked ?? {};
  const laterTurn: boolean =
    since !== undefined &&
    state.events.some(
      (event) =>
        event.kind === "message" && event.role === "user" && event.agentId === undefined && Date.parse(event.timestamp) > Date.parse(since),
    );
  const phase: Stop["phase"] | undefined = asked?.phase === "confirmed" && laterTurn ? "over" : asked?.phase;
  const halted: boolean = phase === "confirmed" || phase === "resumed" || phase === "over";
  const running: boolean = turnRunning(state, wait, turn) && !halted;
  const live: boolean = sensitiveActionsAllowed(state);
  const blocked: string | undefined = sendBlocked(
    {
      ...state,
      status:
        phase === "confirmed" ? "idle" : running ? "running" : phase === "over" && state.status === "running" ? "unknown" : state.status,
    },
    wait,
  );
  const waitingTurn: boolean = phase === "resumed" && state.status !== "idle" && live && wait === undefined;
  const count = phase === "confirmed" ? planCount(state.events) : undefined;

  // The stop of another conversation is dropped, with any answer still on its way.
  useEffect(() => {
    if (held !== undefined && held.conversationKey !== conversationKey) hold(undefined);
  }, [conversationKey]);
  const previousStatus = useRef(state.status);
  // A new turn ends the stop: another turn start, or running after idle (the same turn can wait).
  useEffect(() => {
    const was = previousStatus.current;
    previousStatus.current = state.status;
    if (held?.conversationKey !== conversationKey) return;
    if ((turn === undefined || turn === held.turn) && !(was === "idle" && state.status === "running")) return;
    if (held.warning !== undefined) onWithdraw(held.warning);
    hold(undefined);
  }, [turn, state.status]);
  // Also after coming back to the tab: the answer may have arrived meanwhile.
  const warning: Refusal | undefined = asked?.warning;
  useEffect(() => {
    if (warning !== undefined) onResult(warning);
  }, [warning]);

  const waitingRows: Outgoing[] = heldRows(sent, state);
  // Continue's own text is not the person's to take back.
  const recoverable: Outgoing | undefined = [...waitingRows].reverse().find((each) => !each.continuing);
  const stranded = conversationOutbox.stranded(instanceId, conversationKey);
  // Something of this conversation is still to be typed.
  const unsent: boolean = sent.some((each) => each.phase === "waiting" || each.phase === "sending" || each.phase === "queued");
  const outgoing: string = normalizeCommand(text);
  const name: string | undefined = parseCommand(outgoing)?.name;
  const commandWithImages: boolean = canCommand && files.length > 0 && name !== undefined;
  // One of the four alone opens its panel instead of being sent.
  const opens: string | undefined = canCommand && commands.some((each) => each.name === outgoing && each.runs === "panel") ? outgoing : undefined;
  const [panelName, setPanelName] = useState<string>();
  // Said before sending. A name this list does not have yet is the server's to refuse.
  const code: CommandRefusal | undefined = canCommand && opens === undefined ? commandRefusal(outgoing, commands) : undefined;
  const refusedCommand: CommandRefusal | undefined =
    code === "terminal-command" && !commands.some((each) => each.name === name) ? undefined : code;
  // A refused send gives its images back, on top of any added meanwhile.
  const tooMany: boolean = files.length > MAX_IMAGES;
  const nothing: boolean = text.trim() === "" && files.length === 0;
  // A panel types nothing, so it opens whatever the agent is doing and leaves the images attached.
  const sendOff: boolean =
    opens === undefined && (blocked !== undefined || nothing || commandWithImages || tooMany || refusedCommand !== undefined);
  const closePanel = useCallback((): void => {
    setPanelName(undefined);
    box.current?.focus();
  }, []);
  const matches: SlashCommand[] =
    dismissed === text ? [] : slashMatches(text, commands, Math.min(caret ?? text.length, text.length));
  const highlighted: number = Math.min(active, matches.length - 1);

  useLayoutEffect(() => {
    if (moveCaret.current === undefined) return;
    box.current?.setSelectionRange(moveCaret.current, moveCaret.current);
    moveCaret.current = undefined;
  });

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
    box.current?.focus();
  };

  // The window, so a drop that misses the box never makes the browser open the file and lose the draft.
  const drop = useRef<(files: File[]) => void>(attach);
  drop.current = canAttach ? attach : () => {};
  useEffect(() => {
    const over = (event: DragEvent): void => {
      // Not while another view covers this one.
      if (!event.dataTransfer?.types.includes("Files") || box.current?.offsetParent === null) return;
      event.preventDefault();
      if (event.type === "drop") drop.current(Array.from(event.dataTransfer.files));
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", over);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", over);
    };
  }, []);

  // React 18 does not deliver onCancel on a file input.
  useEffect(() => {
    const input: HTMLInputElement | null = picker.current;
    const back = (): void => box.current?.focus();
    input?.addEventListener("cancel", back);
    return () => input?.removeEventListener("cancel", back);
  }, [canAttach]);

  const pick = (command: SlashCommand): void => {
    const completed = completeCommand(text, command.name);
    conversationOutbox.setDraft(conversationKey, completed.text);
    setDismissed(completed.text);
    setCaret(completed.caret);
    moveCaret.current = completed.caret;
  };

  // `continuing`: Continue's own text, which leaves the draft and its images as they are.
  const send = async (
    message: string,
    attached: File[],
    { continuing = false, replaceDraft }: { continuing?: boolean; replaceDraft?: string } = {},
  ): Promise<void> => {
    // Before any await: a second press finds the stop already resumed.
    const stoppedTurn: string | undefined =
      held?.conversationKey === conversationKey && held.phase === "confirmed" ? held.turn : undefined;
    if (stoppedTurn !== undefined) hold({ ...held!, phase: "resumed" });
    const settle = (next: Stop["phase"]): void => {
      if (held?.conversationKey === conversationKey && held.turn === stoppedTurn) hold({ ...held, phase: next });
    };
    setProblem(undefined);
    onResult(undefined);
    const clearing: boolean = parseCommand(message)?.name === "/clear";
    if (clearing) conversationOutbox.clearing(instanceId, conversationKey, generation ?? "");
    const answered: Promise<Outcome> = conversationOutbox.send(instanceId, conversationKey, {
      actionId: newActionId(),
      text: message,
      files: attached,
      ...(continuing && { continuing }),
      ...(replaceDraft !== undefined && { replaceDraft }),
    });
    onSent();
    if (!continuing) box.current?.focus();
    const { phase: ended, detail } = await answered;
    // It was not typed.
    if (clearing && ended === "failed") conversationOutbox.stayed(instanceId);
    // Nothing typed: the stop offers Continue again. Anything less certain never does.
    if (ended === "failed") {
      settle("confirmed");
      // A message says it on its own row; Continue has none.
      if (continuing) onResult({ refused: true, title: "Not sent", detail: detail ?? "Check the terminal." });
    } else if (ended === "uncertain") {
      settle("over");
      onResult({ refused: false, title: "It may have been sent", detail: detail ?? "Check the terminal before sending it again." });
    }
  };

  // What the box holds at the press: a second one finds it empty.
  const submit = (replaceDraft?: string): void => {
    const { draft, files: attached } = conversationOutbox.get(conversationKey);
    const message: string = normalizeCommand(draft);
    if (opens !== undefined) {
      setPanelName(opens);
      conversationOutbox.setDraft(conversationKey, "");
      return onResult(undefined);
    }
    if (sendOff || (message.trim() === "" && attached.length === 0)) return;
    void send(message, attached, { replaceDraft });
  };

  const stoppable: boolean =
    state.capabilities?.interrupt.support === "supported" && state.status === "running" && !halted;
  const canStop: boolean =
    stoppable && live && wait === undefined && turn !== undefined && (phase === undefined || phase === "failed");

  const stop = async (running: string, button?: HTMLElement): Promise<void> => {
    if (button) keepFocus(button);
    onResult(undefined);
    hold({ conversationKey, turn: running, phase: "requested" });
    // Before the request: what has not left yet must not go after the stop.
    const stopped = conversationOutbox.stopping(conversationKey);
    const answer: unknown = await api
      .stopConversationTurn(instanceId, { actionId: newActionId(), conversationKey, turnStartedAt: running })
      .catch(() => undefined);
    const refusal: Refusal | undefined = stopResult(answer);
    stopped(refusal?.refused === true);
    // The answer of a stop that has been dropped says nothing at all.
    if (held?.conversationKey !== conversationKey || held.turn !== running) return;
    if (refusal === undefined) {
      hold({ ...held, phase: "confirmed", since: newestAt(conversationStore(instanceId).getState().events) ?? running });
    } else {
      // "Not stopped" typed nothing, so it can be pressed again.
      hold({ ...held, phase: refusal.title === "Not stopped" ? "failed" : "unconfirmed", warning: refusal });
    }
  };

  const resume = (button: HTMLElement): void => {
    if (held?.phase !== "confirmed") return;
    keepFocus(button);
    onResult(undefined);
    void send(CONTINUE_TEXT, [], { continuing: true });
  };

  const recover = async (): Promise<void> => {
    onResult(undefined);
    box.current?.focus();
    setProblem(await conversationOutbox.recover(conversationKey));
  };

  const openTerminal = <Button onClick={() => onOpenTerminal(true)}>Open Terminal</Button>;

  return (
    <div className={`${column} flex flex-col gap-[8px] py-[10px]`}>
      {(running || blocked !== undefined || waitingTurn) && (
        <div className={note}>
          {running && <Working turn={turn} />}
          <span className="min-w-0 flex-[1_1_180px]">{waitingTurn ? "Waiting for the new turn to start." : blocked}</span>
          {!hideTerminal && live && wait === undefined && !running && !waitingTurn && panelName === undefined && openTerminal}
        </div>
      )}
      <div role="status" className={`${note} empty:hidden`}>
        {phase === "requested" && "Stop requested…"}
      </div>
      {phase === "confirmed" && live && (
        <div className={note}>
          <strong className="text-txt-primary">Interrupted</strong>
          {count !== undefined && <span>{`${count.done}/${count.total} steps done`}</span>}
          {/* Off over the conflict card: a send would take the card away unanswered. */}
          {/* Never held: its text is not the person's to take back. */}
          <Button disabled={!live || blocked !== undefined || unsent || conflict !== undefined} onClick={(event) => resume(event.currentTarget)}>
            Continue
          </Button>
          <span className="basis-full">Sends a new turn that asks the agent to go on with the same context.</span>
        </div>
      )}
      {conflict !== undefined && (
        <div ref={card} role="group" aria-label="Terminal draft" className={`${popup} ${note} p-[12px]`}>
          <span className="min-w-0 flex-[1_1_240px]">
            <strong className="block text-txt-primary">Replace the draft in Terminal?</strong>
            The terminal input holds text that was not sent. Replacing it erases it.
          </span>
          <Button variant="primary" disabled={sendOff} onClick={() => submit(conflict)}>
            Replace and send
          </Button>
          <Button
            data-cancel
            onClick={() => {
              conversationOutbox.setConflict(conversationKey, undefined);
              box.current?.focus();
            }}
          >
            Cancel
          </Button>
          {blocked === undefined && !hideTerminal && openTerminal}
        </div>
      )}
      <div role="status" className={`${note} empty:hidden`}>
        {commandWithImages && opens === undefined
          ? "A command takes no images. Remove them to send it."
          : tooMany
            ? `A message can have ${MAX_IMAGES} images at most. Remove some to send it.`
            : refusedCommand !== undefined
              ? COMMAND_REFUSALS[refusedCommand]
              : problem}
        {refusedCommand !== undefined && blocked === undefined && !hideTerminal && openTerminal}
      </div>
      {stranded.length > 0 && (
        <ul aria-label="Messages of another conversation" className={`${popup} max-h-[24dvh] overflow-auto p-[5px]`}>
          {stranded.map(({ conversationKey: from, message }) => {
            const untyped: boolean = message.phase === "waiting" || message.phase === "failed";
            return (
              <li key={message.actionId} className={`${note} px-[10px] py-[4px]`}>
                <span className="min-w-0 flex-[1_1_180px]">
                  <strong className="block text-status-warn">
                    {untyped ? "Not sent" : "Not confirmed"}: written for another conversation
                  </strong>
                  <span className="whitespace-pre-wrap text-txt-primary [overflow-wrap:anywhere]">
                    {message.text || imageCount(message.files)}
                  </span>
                </span>
                {untyped ? (
                  <Button
                    onClick={() => {
                      setProblem(conversationOutbox.takeBack(from, message.actionId, conversationKey));
                      box.current?.focus();
                    }}
                  >
                    Recover
                  </Button>
                ) : (
                  <Button
                    onClick={(event) => {
                      keepFocus(event.currentTarget);
                      conversationOutbox.remove(from, message.actionId);
                    }}
                  >
                    Delete
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {waitingRows.length > 0 && (
        <ul aria-label="Held messages" className={`${popup} max-h-[16dvh] overflow-auto p-[5px]`}>
          {waitingRows.map((message) => (
            <li key={message.actionId} className="flex items-center gap-[10px] px-[10px] py-[4px] text-[13px]">
              <span className="flex-none text-status-info">{heldLabel(message, live)}</span>
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 text-txt-primary [overflow-wrap:anywhere]">{message.text || imageCount(message.files)}</span>
                {message.detail !== undefined && <span className="block text-txt-secondary">{message.detail}</span>}
              </span>
              {message.text !== "" && message.files.length > 0 && (
                <span className="flex-none text-txt-secondary">{imageCount(message.files)}</span>
              )}
              {message === recoverable && (
                <Button
                  disabled={message.phase === "sending" || message.taking || (message.phase === "queued" && !live)}
                  onClick={() => void recover()}
                >
                  Recover
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {panelName !== undefined && (
        <ConversationCommand
          key={panelName}
          instanceId={instanceId}
          conversationKey={conversationKey}
          name={panelName}
          off={blocked !== undefined || unsent || !live}
          onOpenTerminal={!hideTerminal || panelName === "/permissions" || panelName === "/config" ? () => onOpenTerminal(true) : undefined}
          onResult={onResult}
          onClose={closePanel}
        />
      )}
      {matches.length > 0 && (
        <ul id={listId} role="listbox" aria-label="Commands" className={`${popup} max-h-[220px] overflow-auto p-[5px]`}>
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
              className={`flex cursor-pointer items-center gap-[10px] rounded-md px-[10px] py-[6px] text-[13px] pointer-coarse:min-h-[var(--convo-touch,44px)] ${
                index === highlighted ? "bg-panel3" : ""
              }`}
            >
              <span className="flex-none font-mono text-txt-primary">{command.name}</span>
              <span className="min-w-0 flex-1 text-txt-secondary">{command.description}</span>
              {command.runs === "terminal" && <span className="flex-none text-[12px] text-txt-secondary">Terminal only</span>}
            </li>
          ))}
        </ul>
      )}
      <div className="relative isolate flex flex-wrap items-end gap-[5px] rounded-[12px] border border-line2 bg-surface px-[10px] py-[9px] focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-status-info">
        {/* A layer of its own, so the box keeps its size. */}
        {running && wait === undefined && (
          <span aria-hidden="true" data-working="" className="ui-working pointer-events-none absolute -inset-px -z-10" />
        )}
        {files.length > 0 && (
          <ul aria-label="Attached images" className="flex w-full gap-[6px] overflow-x-auto">
            {files.map((file, index) => (
              <Thumbnail
                key={index}
                file={file}
                onRemove={() => {
                  conversationOutbox.setFiles(conversationKey, files.filter((each) => each !== file));
                  setProblem(undefined);
                  box.current?.focus();
                }}
              />
            ))}
          </ul>
        )}
        <textarea
          ref={box}
          aria-label="Message"
          aria-controls={matches.length > 0 ? listId : undefined}
          aria-activedescendant={matches.length > 0 ? `${listId}-${highlighted}` : undefined}
          placeholder="Message Claude…"
          rows={1}
          value={text}
          onPaste={(event) => {
            const pasted: File[] = canAttach
              ? pastedFiles(Array.from(event.clipboardData.files), event.clipboardData.getData("text/plain"))
              : [];
            if (pasted.length === 0) return;
            event.preventDefault();
            attach(pasted);
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onChange={(event) => {
            conversationOutbox.setDraft(conversationKey, event.target.value);
            setCaret(event.target.selectionStart);
            setDismissed(undefined);
            setActive(0);
            onResult(undefined);
          }}
          onKeyDown={(event) => {
            const { key, shiftKey, ctrlKey, metaKey, altKey, keyCode } = event;
            const { isComposing } = event.nativeEvent;
            const escape: boolean = key === "Escape" && !isComposing && keyCode !== 229;
            // One step per press: a held key does nothing, here or behind.
            if (escape && event.repeat) {
              event.preventDefault();
              event.stopPropagation();
              return;
            }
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
            // After the command list: the last held message, and with none the turn.
            if (escape && !shiftKey && !ctrlKey && !metaKey && !altKey && (recoverable !== undefined || canStop)) {
              event.preventDefault();
              event.stopPropagation();
              if (recoverable !== undefined) void recover();
              else void stop(turn!);
              return;
            }
            if (!sendsOnEnter({ key, shiftKey, ctrlKey, metaKey, altKey, keyCode, isComposing }, touch)) return;
            // Never a new line, also while Send is off.
            event.preventDefault();
            // Cancel, so a second Enter never erases the draft in Terminal.
            if (conflict !== undefined) card.current?.querySelector<HTMLButtonElement>("[data-cancel]")?.focus();
            else submit();
          }}
          // A placeholder that wrapped would make the empty box two lines.
          className="max-h-[160px] min-h-[34px] min-w-[180px] flex-1 resize-none bg-transparent px-[4px] py-[7px] text-[15px] text-txt-primary focus-visible:outline-none! [field-sizing:content] placeholder:overflow-hidden placeholder:whitespace-nowrap placeholder:text-txt-dim max-md:min-w-0 pointer-coarse:min-h-[var(--convo-touch,44px)] pointer-coarse:py-[10px] pointer-coarse:text-[length:var(--convo-input,16px)]"
        />
        <div className="ml-auto flex items-center gap-[5px]">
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
              <IconButton label="Attach" className={round} onClick={() => picker.current?.click()}>
                {icon(CLIP)}
              </IconButton>
            </>
          )}
          {stoppable && (
            <IconButton
              label="Stop"
              className={round}
              disabled={!canStop}
              onClick={(event) => void stop(turn!, event.currentTarget)}
            >
              {icon(SQUARE, "currentColor")}
            </IconButton>
          )}
          <Button
            variant="primary"
            aria-label="Send"
            title="Send"
            className={`${round} min-w-[34px] px-0!`}
            disabled={sendOff || conflict !== undefined}
            onClick={() => submit()}
          >
            {icon(ARROW_UP)}
          </Button>
        </div>
      </div>
    </div>
  );
}
