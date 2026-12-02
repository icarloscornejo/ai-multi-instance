import { useState } from "react";
import { ApiError } from "../api";
import type { Instance } from "../types";
import { Modal } from "./Modal";
import { btnDanger, btnGhost, errorTextClassName } from "../ui";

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
  const [choice, setChoice] = useState<"close" | "detach" | undefined>(undefined);
  const [deleting, setDeleting] = useState<boolean>(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteWarning, setDeleteWarning] = useState<string | null>(null);

  const handleConfirm = async (): Promise<void> => {
    if (deleting) {
      return;
    }
    setDeleting(true);
    setDeleteError(null);
    try {
      const result: { warning?: string } = await onConfirm(childCount > 0 ? choice : undefined);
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
      title={words.title}
      onClose={onClose}
      footer={
        deleteWarning !== null ? (
          <button type="button" onClick={onClose} className={btnGhost}>
            Close
          </button>
        ) : (
          <>
            <button type="button" onClick={onClose} className={btnGhost}>
              {words.keep}
            </button>
            <button type="button" onClick={() => void handleConfirm()} disabled={deleting || (childCount > 0 && choice === undefined)} className={btnDanger}>
              {deleting ? words.busy : words.confirm}
            </button>
          </>
        )
      }
    >
      {deleteWarning !== null ? (
        <p className="text-[12.5px] leading-[1.5] text-txt-body">
          <strong className="text-txt-bright">{instance.label}</strong> {words.done} {deleteWarning}
        </p>
      ) : instance.worktree !== undefined ? (
        <p className="text-[12.5px] leading-[1.5] text-txt-body">
          The tmux session for <strong className="text-txt-bright">{instance.label}</strong> will be closed. It runs in a
          worktree at <span className="break-all font-mono">{instance.locationPath}</span>. If the worktree has no
          uncommitted changes the folder is removed, including any git-ignored files in it. Otherwise it is kept, and
          nothing protects it afterwards.
        </p>
      ) : (
        <p className="text-[12.5px] leading-[1.5] text-txt-body">
          The tmux session for <strong className="text-txt-bright">{instance.label}</strong> will be closed. The folder{" "}
          <span className="break-all font-mono">{instance.locationPath}</span> and its contents are untouched.
        </p>
      )}

      {deleteWarning === null && childCount > 0 && (
        <fieldset className="flex flex-col gap-[8px] text-[12.5px] text-txt-body">
          <legend className="mb-[8px]">
            This orchestrator has {childCount} live {childCount === 1 ? "child" : "children"}. What should happen to them?
          </legend>
          {([["close", "Close them"], ["detach", "Detach them"]] as const).map(([value, label]) => (
            <label key={value} className="flex items-center gap-[8px]">
              <input type="radio" name="children" checked={choice === value} onChange={() => setChoice(value)} />
              {label}
            </label>
          ))}
        </fieldset>
      )}

      {deleteError !== null && <div className={errorTextClassName}>{deleteError}</div>}
    </Modal>
  );
}
