import { useEffect, useRef, useState } from "react";
import { cardStatus, costText, STATUS_WORDS, type CardStatus } from "../boardModel";
import { repoName } from "../history";
import { useLiveStatus } from "../hooks/useLiveStatus";
import { useSessionData } from "../hooks/useSessionData";
import { restartBlockReason } from "../restartAction";
import type { AgentStatesResponse, Instance } from "../types";
import { errorTextClassName, statusTone, type StatusKind } from "../ui";
import { ExternalData } from "./ExternalData";
import { Modal } from "./Modal";
import { Button, IconButton } from "./primitives";

interface SessionPanelProps {
  child: Instance;
  entry: AgentStatesResponse[string] | undefined;
  restartPending: boolean;
  isMobile: boolean;
  wide: boolean;
  onToggleWide: () => void;
  onStep: (step: 1 | -1) => void;
  onClose: () => void;
  onOpenFull: () => void;
  onSendKey: (data: string) => void;
  onRestart: () => void;
  onCancelSession: () => void;
  onDetach: () => Promise<void>;
}

const clockTime = (iso: string): string => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

// The panel's header and actions. The terminal below it is the child's own from App's pool,
// so there is never a second socket. Keyed by child id: nothing carries over on j and k.
export function SessionPanel(props: SessionPanelProps) {
  const { child, entry, restartPending, isMobile, onStep, onClose } = props;
  const { liveStatus, gitBranch } = useLiveStatus(child.id, true);
  const { data, unreachable } = useSessionData(child.id);
  const [confirmDetach, setConfirmDetach] = useState<boolean>(false);
  const [detachError, setDetachError] = useState<string | null>(null);
  const [detaching, setDetaching] = useState<boolean>(false);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const handlersRef = useRef({ onStep, onClose });
  handlersRef.current = { onStep, onClose };

  // Takes the keyboard without handing it to the terminal.
  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as Element | null;
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      // xterm types into a textarea, so the terminal keeps Escape, j and k.
      if (target?.closest?.("input,textarea,select,[contenteditable]")) return;
      // Another dialog is on top: the panel itself is the only one allowed.
      if (document.querySelector("[aria-modal]:not([data-session-panel])") !== null) return;
      const { onStep: step, onClose: close } = handlersRef.current;
      const action = event.key === "Escape" ? close : event.key === "j" ? () => step(1) : event.key === "k" ? () => step(-1) : null;
      if (action === null) return;
      // Capture phase: runs before a modal removes itself and keeps Needs you's own Escape out.
      event.preventDefault();
      event.stopPropagation();
      action();
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, []);

  const status: CardStatus = cardStatus(entry);
  const tone: string = statusTone(STATUS_WORDS[status] as StatusKind);
  const restartBlocked: string | null = restartBlockReason(entry?.state, restartPending);
  const since: string | undefined = entry?.needSince ?? entry?.updatedAt;
  const facts: (string | null | undefined)[] = [
    repoName(child.worktree?.sourcePath ?? child.locationPath),
    child.worktree?.branch ?? liveStatus?.branch ?? gitBranch,
    child.provider,
    liveStatus?.model ?? child.model,
    `Started ${clockTime(child.createdAt)}`,
    since === undefined ? null : `Since ${clockTime(since)}`,
    // An external amount shows once, labeled, in the external block below.
    (liveStatus?.sessionCostUsd ?? 0) > 0 || data?.snapshot?.cost === undefined ? costText(liveStatus ?? undefined, data) : null,
  ];
  const title: string = child.tag?.label ?? child.label;

  return (
    // Capped and scrolling as one block, so long external data never pushes the terminal away.
    <div className="flex max-h-[55%] min-h-0 shrink-0 flex-col gap-[8px] overflow-y-auto border-b border-line bg-panel p-[14px] *:shrink-0">
      <div className="flex flex-wrap items-center gap-[8px]">
        {isMobile && <Button onClick={onClose}>Back</Button>}
        <h2
          id="session-panel-title"
          ref={titleRef}
          tabIndex={-1}
          className="min-w-0 flex-1 break-words text-[18px] font-bold text-txt-bright outline-none!"
        >
          {title}
        </h2>
        <IconButton label="Previous session" onClick={() => onStep(-1)}>
          ‹
        </IconButton>
        <IconButton label="Next session" onClick={() => onStep(1)}>
          ›
        </IconButton>
        {!isMobile && (
          <Button aria-pressed={props.wide} onClick={props.onToggleWide}>
            Wide panel
          </Button>
        )}
        <Button onClick={props.onOpenFull}>Open full</Button>
        {!isMobile && (
          <IconButton label="Close panel" onClick={onClose}>
            ✕
          </IconButton>
        )}
      </div>
      <div className="flex flex-wrap gap-x-[10px] gap-y-[2px] text-[12px] text-txt-secondary">
        <span className={`font-semibold ${tone === "text-txt-dim" ? "text-txt-secondary" : tone}`}>{STATUS_WORDS[status]}</span>
        {facts.map((fact, index) => fact && <span key={index} className="break-all">{fact}</span>)}
      </div>
      <div className="flex flex-wrap gap-[6px]">
        <Button onClick={() => props.onSendKey("\u0003")}>Ctrl+C</Button>
        <Button onClick={props.onRestart} disabled={restartBlocked !== null} title={restartBlocked ?? undefined}>
          Restart
        </Button>
        <Button variant="danger" onClick={props.onCancelSession}>
          Cancel session
        </Button>
        <Button
          onClick={() => {
            setDetachError(null);
            setConfirmDetach(true);
          }}
        >
          Detach
        </Button>
      </div>
      <ExternalData instanceId={child.id} data={data} unreachable={unreachable} state={entry?.state} live={liveStatus ?? undefined} />
      {confirmDetach && (
        <Modal
          title="Detach session"
          onClose={() => setConfirmDetach(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirmDetach(false)}>
                Keep linked
              </Button>
              <Button
                variant="primary"
                disabled={detaching}
                onClick={() => {
                  setDetaching(true);
                  void props.onDetach().catch((error: Error) => {
                    setDetachError(error.message);
                    setDetaching(false);
                  });
                }}
              >
                Detach
              </Button>
            </>
          }
        >
          <p className="text-[12.5px] leading-[1.5] text-txt-body">
            <strong className="text-txt-bright">{title}</strong> keeps running as a normal instance. Its orchestrator no longer
            manages it.
          </p>
          {detachError !== null && <div className={errorTextClassName}>{detachError}</div>}
        </Modal>
      )}
    </div>
  );
}
