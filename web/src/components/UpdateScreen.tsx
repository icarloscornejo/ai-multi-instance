import { useEffect, useState } from "react";
import { api, ApiError } from "../api";
import { retryDelayMs } from "../retry";
import type { UpdateStatus } from "../types";
import { deriveUpdateState, type UpdateViewState } from "../updateState";
import { Modal } from "./Modal";
import { Button, IconButton } from "./primitives";
import { ResetConfirmModal } from "./ResetConfirmModal";

// ~250+500+1000+2000ms = up to 3.75s of silent retrying before falling back to the manual
// offline state - see runApply's own comment for what this covers.
const APPLY_RESTART_RETRY_ATTEMPTS = 4;

interface UpdateScreenProps {
  initialStatus: UpdateStatus | null;
  autoApply?: boolean;
  onStatusChange: (status: UpdateStatus) => void;
  onClose: () => void;
}

function shortHash(hash: string): string {
  return hash.slice(0, 7);
}

function SkeletonLine({ widthClassName }: { widthClassName: string }) {
  return <div className={`skel h-[11px] ${widthClassName}`} />;
}

// One status line per state. V4 draws the three that stop an update in red, one size up.
function StatusLine({
  state,
  changelogCount,
  blockedReason,
}: {
  state: UpdateViewState;
  changelogCount: number;
  blockedReason: string | null;
}) {
  const failed: boolean = state === "offline" || state === "blocked" || state === "diverged";
  return (
    <div
      role="status"
      className={`min-w-0 leading-[normal] ${failed ? "text-[13px] text-diff-removed" : "text-[12px] text-txt-secondary"}`}
    >
      {state === "checking" && "Checking for updates…"}
      {state === "applying" && "Applying update…"}
      {state === "offline" && "Could not reach update server."}
      {state === "current" && "You are up to date."}
      {state === "available" && `${changelogCount} ${changelogCount === 1 ? "commit" : "commits"} behind`}
      {state === "restart" && "Update applied. Restart pending."}
      {state === "blocked" && blockedReason}
      {state === "diverged" && "Local commits have diverged."}
    </div>
  );
}

function CommitBlock({ label, hash, subject }: { label: string; hash: string | null; subject: string | null }) {
  return (
    <div className="flex flex-col gap-[9px] rounded-[13px] border border-border bg-surface p-[15px]">
      <span className="text-[10px] font-bold uppercase leading-[12px] tracking-[.09em] text-txt-secondary">{label}</span>
      {hash === null ? (
        <>
          <SkeletonLine widthClassName="w-[70px]" />
          <SkeletonLine widthClassName="w-[90%]" />
        </>
      ) : (
        <>
          <span className="text-[13px] leading-[normal] text-txt-bright [font-family:monospace]">{shortHash(hash)}</span>
          <span className="text-[13px] leading-[normal] text-txt-primary">{subject}</span>
        </>
      )}
    </div>
  );
}

export function UpdateScreen({ initialStatus, autoApply = false, onStatusChange, onClose }: UpdateScreenProps) {
  const [status, setStatus] = useState<UpdateStatus | null>(initialStatus);
  const [phase, setPhase] = useState<"checking" | "applying" | "idle">(autoApply ? "applying" : "checking");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [showResetConfirm, setShowResetConfirm] = useState<boolean>(false);

  const runReset = async (): Promise<void> => {
    setErrorMessage(null);
    try {
      const result = await api.resetToRemote();
      setStatus(result);
      onStatusChange(result);
    } catch (error) {
      setErrorMessage(error instanceof ApiError ? error.message : "Could not reset to origin/main.");
    }
  };

  const runCheck = (): void => {
    setPhase("checking");
    setErrorMessage(null);
    api
      .checkForUpdate()
      .then((result) => {
        setStatus(result);
        onStatusChange(result);
        setPhase("idle");
      })
      .catch((error) => {
        setErrorMessage(error instanceof ApiError ? error.message : "Could not check for updates.");
        setPhase("idle");
      });
  };

  const runApply = async (): Promise<void> => {
    setPhase("applying");
    setErrorMessage(null);
    try {
      const result = await api.applyUpdate();
      setStatus(result);
      onStatusChange(result);
      setPhase("idle");
      return;
    } catch (error) {
      if (error instanceof ApiError) {
        setErrorMessage(error.message);
        setPhase("idle");
        return;
      }
      // Not an ApiError: a raw network failure, most likely `tsx watch` restarting the dev
      // server mid-request because the update it just applied touched server/src (see
      // updateTransaction.ts's own comment on this exact race). The update itself already
      // succeeded in the detached child; recheck instead of reporting a false failure.
    }
    for (let attempt = 0; attempt < APPLY_RESTART_RETRY_ATTEMPTS; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs(attempt)));
      try {
        const result = await api.checkForUpdate();
        setStatus(result);
        onStatusChange(result);
        setPhase("idle");
        return;
      } catch (error) {
        if (error instanceof ApiError) {
          setErrorMessage(error.message);
          setPhase("idle");
          return;
        }
      }
    }
    setErrorMessage("Could not apply the update.");
    setPhase("idle");
  };

  useEffect(() => {
    // Update now, from the banner or popover, already knows an update is pending,
    // so it jumps straight to applying instead of re-checking first
    if (autoApply) {
      runApply();
    } else {
      runCheck();
    }
    // Only on mount: either a fresh check or an immediate apply, once per time the screen opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // No Escape listener of its own: Modal's useModalEscapeStack (see Modal.tsx) already closes
  // the topmost overlay on Escape, so with ResetConfirmModal open on top of this one, Escape
  // closes only the reset confirmation instead of also closing Update underneath it.

  const busy: boolean = phase === "checking" || phase === "applying";
  const checking: boolean = phase === "checking";
  const viewState: UpdateViewState = deriveUpdateState(phase, errorMessage, status);
  // A restart can be pending while newer commits wait, so Apply stays reachable there.
  const canApply: boolean =
    (viewState === "available" || viewState === "restart") && status?.updateAvailable === true;
  const canReset: boolean =
    (viewState === "diverged" || viewState === "blocked") && status?.resetLosesWork === true;
  // Reloading is the whole restart only for "auto" once the frontend is published; a "manual"
  // restart needs the process relaunched, which no button here can do.
  const canReload: boolean =
    viewState === "restart" && !canApply && status?.restartKind === "auto" && !status.frontendPublishPending;

  return (
    // The V4 dialog is 2px narrower on phones than Modal's own cap.
    <Modal title="Update" onClose={onClose} widthClassName="w-[540px] max-md:w-[calc(100vw-32px)]">
      <div className="flex flex-col gap-[10px] text-[13px] leading-[normal] text-txt-primary">
        <div className="flex items-center gap-[10px]">
          <StatusLine
            state={viewState}
            changelogCount={status?.changelog.length ?? 0}
            blockedReason={status?.blockedReason ?? null}
          />
          {/* Never dimmed, as in the V4; a click while a request is running does nothing. */}
          <IconButton label="Check again" onClick={busy ? undefined : runCheck} aria-disabled={busy} className="ml-auto">
            ↻
          </IconButton>
        </div>

        {/* Side by side from 768px, stacked at 767px and below, the app's own mobile breakpoint. */}
        <div className="grid grid-cols-1 items-stretch gap-[8px] min-[768px]:grid-cols-[1fr_24px_1fr]">
          <CommitBlock label="Current" hash={status?.currentCommit ?? null} subject={status?.currentSubject ?? null} />
          <div aria-hidden="true" className="self-center text-center text-[13px] leading-[normal] text-txt-secondary rotate-90 min-[768px]:rotate-0">→</div>
          <CommitBlock label="Latest" hash={status?.remoteCommit ?? null} subject={status?.remoteSubject ?? null} />
        </div>

        {status !== null && !checking && viewState !== "offline" && status.lastError !== null && (
          <div className="rounded-sm border border-diff-removed-border bg-diff-removed-dim px-[12px] py-[10px] text-[11.5px] text-txt-body">
            ⚠ {status.lastError}
          </div>
        )}

        {showResetConfirm && status !== null && (
          <ResetConfirmModal
            localOnlyCommits={status.localOnlyCommits}
            onConfirm={async () => {
              await runReset();
              setShowResetConfirm(false);
            }}
            onClose={() => setShowResetConfirm(false)}
          />
        )}

        {viewState === "available" && status !== null && (
          <>
            <h2 className="text-[16px] font-[650] leading-[normal] tracking-[-.02em] text-txt-primary">What’s new</h2>
            {/* shrink-0: the modal body scrolls instead of squeezing the list. */}
            <div className="max-h-[170px] shrink-0 overflow-y-auto rounded-[13px] border border-border bg-surface">
              {status.changelog.map((entry) => (
                <div key={entry.hash} className="flex min-h-[50px] items-center gap-[8px] border-t border-border px-[12px] py-[9px] text-[13px] leading-[normal] text-txt-primary first:border-t-0 max-md:gap-[4px] max-md:p-[8px]">
                  <span className="shrink-0 [font-family:monospace]">{entry.shortHash}</span>
                  <span className="min-w-0">{entry.subject}</span>
                </div>
              ))}
            </div>
          </>
        )}

        {/* "auto" means no manual relaunch is needed, but for a frontend-affecting change that is
            no longer the same thing as "already live": the server/src side is already running
            (tsx watch restarted it), but web/dist is rebuilt asynchronously by
            updateTransaction.ts. frontendPublishPending distinguishes "still building" from
            "published, just needs a reload" - conflating them would tell the user to reload into
            a build that isn't there yet. */}
        {status !== null && !checking && status.pendingRestart && status.restartKind === "auto" && status.frontendPublishPending && (
          <div className="text-[11.5px] text-accent">
            {status.frontendPublishError !== null
              ? `Publishing the updated frontend failed: ${status.frontendPublishError}`
              : "Publishing the updated frontend…"}
          </div>
        )}

        <div data-update-footer="" className="flex items-center justify-between gap-[10px]">
          <Button onClick={onClose}>Close</Button>
          {canApply && (
            <Button variant="primary" onClick={runApply}>
              Apply update
            </Button>
          )}
          {canReload && (
            <Button variant="primary" onClick={() => window.location.reload()}>
              Restart
            </Button>
          )}
          {canReset && (
            <Button variant="danger" onClick={() => setShowResetConfirm(true)}>
              Reset and update
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
