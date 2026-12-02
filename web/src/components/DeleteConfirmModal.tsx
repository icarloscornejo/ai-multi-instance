import { useState } from "react";
import { ApiError } from "../api";
import type { Instance } from "../types";
import { Modal } from "./Modal";
import { btnDanger, btnGhost, btnSecondary, errorTextClassName } from "../ui";

const bodyClassName: string = "text-[13px] leading-[normal] text-txt-primary";

interface DeleteConfirmModalProps {
  instance: Instance;
  // Live children of an orchestrator; the person has to say what happens to them.
  childCount: number;
  // Cancelling a child from the side panel: same close, in the words of that action.
  cancelSession?: boolean;
  onConfirm: (children?: "close" | "detach") => Promise<{ warning?: string }>;
  onClose: () => void;
}

export function DeleteConfirmModal({ instance, childCount, cancelSession = false, onConfirm, onClose }: DeleteConfirmModalProps) {
  const words = cancelSession
    ? { title: "Cancel session", keep: "Keep session", confirm: "Cancel session", busy: "Cancelling...", failed: "Could not cancel the session.", done: "was cancelled." }
    : { title: "Delete instance", keep: "Cancel", confirm: "Delete", busy: "Deleting...", failed: "Could not delete the instance.", done: "was deleted." };
  // With live children the choice of what happens to them is the confirmation (V4).
  const orchestrator: boolean = childCount > 0;
  const [choice, setChoice] = useState<"close" | "detach" | undefined>(undefined);
  const [deleting, setDeleting] = useState<boolean>(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteWarning, setDeleteWarning] = useState<string | null>(null);

  const handleConfirm = async (children?: "close" | "detach"): Promise<void> => {
    if (deleting) {
      return;
    }
    setChoice(children);
    setDeleting(true);
    setDeleteError(null);
    try {
      const result: { warning?: string } = await onConfirm(children);
      setDeleteWarning(result.warning ?? null);
    } catch (error) {
      // A 409 lands here when the server could not confirm the tmux session actually died
      // (routes.ts's DELETE handler) - the instance was deliberately left in the registry, so
      // the modal must stay open and say why, instead of the confirmDelete caller silently
      // swallowing it as an unhandled rejection (see App.tsx's confirmDelete).
      setDeleteError(error instanceof ApiError ? error.message : words.failed);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Modal
      title={orchestrator ? "Close orchestrator" : words.title}
      onClose={onClose}
      footer={
        deleteWarning !== null ? (
          <button type="button" onClick={onClose} className={btnGhost}>
            Close
          </button>
        ) : orchestrator ? undefined : (
          <>
            <button type="button" onClick={onClose} className={btnGhost}>
              {words.keep}
            </button>
            <button type="button" onClick={() => void handleConfirm()} disabled={deleting} className={btnDanger}>
              {deleting ? words.busy : words.confirm}
            </button>
          </>
        )
      }
    >
      {deleteWarning === null && orchestrator && (
        <p className={bodyClassName}>
          {childCount} child {childCount === 1 ? "session remains" : "sessions remain"} active. Choose how to handle them.
        </p>
      )}

      {deleteWarning !== null ? (
        <p className={bodyClassName}>
          <strong className="text-txt-bright">{instance.label}</strong> {words.done} {deleteWarning}
        </p>
      ) : instance.worktree !== undefined ? (
        // Shown for an orchestrator too: it is the only warning that files can be removed.
        <p className={bodyClassName}>
          The tmux session for <strong className="text-txt-bright">{instance.label}</strong> will be closed. It runs in a
          worktree at <span className="break-all font-mono">{instance.locationPath}</span>. If the worktree has no
          uncommitted changes the folder is removed, including any git-ignored files in it. Otherwise it is kept, and
          nothing protects it afterwards.
        </p>
      ) : orchestrator ? null : (
        <p className={bodyClassName}>
          The tmux session for <strong className="text-txt-bright">{instance.label}</strong> will be closed. The folder{" "}
          <span className="break-all font-mono">{instance.locationPath}</span> and its contents are untouched.
        </p>
      )}

      {deleteWarning === null && orchestrator && (
        <>
          <button type="button" onClick={() => void handleConfirm("detach")} disabled={deleting} className={btnSecondary}>
            {deleting && choice === "detach" ? words.busy : "Detach children and close"}
          </button>
          <button type="button" onClick={() => void handleConfirm("close")} disabled={deleting} className={btnDanger}>
            {deleting && choice === "close" ? words.busy : "Cancel children and close"}
          </button>
        </>
      )}

      {deleteError !== null && <div className={errorTextClassName}>{deleteError}</div>}
    </Modal>
  );
}
