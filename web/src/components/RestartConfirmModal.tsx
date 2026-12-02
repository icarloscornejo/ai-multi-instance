import type { Instance } from "../types";
import { Modal } from "./Modal";
import { btnGhost, btnPrimary } from "../ui";

interface RestartConfirmModalProps {
  instance: Instance;
  // Starts the restart in the background; the outcome shows as a notice, not in this dialog.
  onConfirm: () => void;
  onClose: () => void;
}

export function RestartConfirmModal({ instance, onConfirm, onClose }: RestartConfirmModalProps) {
  return (
    <Modal
      title="Restart session"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className={btnGhost}>
            Cancel
          </button>
          <button type="button" onClick={onConfirm} className={btnPrimary}>
            Restart
          </button>
        </>
      }
    >
      <p className="text-[13px] leading-[normal] text-txt-primary">
        This ends the running process of <strong className="text-txt-bright">{instance.label}</strong> and starts it again,
        keeping the conversation. A draft typed in the prompt blocks the restart, so clear it first.
      </p>
    </Modal>
  );
}
