import { useState } from "react";
import type { Instance } from "../types";
import { errorTextClassName } from "../ui";
import { Modal } from "./Modal";
import { Button } from "./primitives";

interface DetachDialogProps {
  instance: Instance;
  // Detaches and updates the list at once, without waiting for its refresh.
  onDetach: (instanceId: string) => Promise<void>;
  onClose: () => void;
}

export function DetachDialog({ instance, onDetach, onClose }: DetachDialogProps) {
  const [detaching, setDetaching] = useState<boolean>(false);
  const [detachError, setDetachError] = useState<string | null>(null);

  const detach = (): void => {
    setDetaching(true);
    onDetach(instance.id)
      .then(onClose)
      .catch((error: Error) => {
        setDetachError(error.message);
        setDetaching(false);
      });
  };

  return (
    <Modal
      title="Detach session"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Keep linked
          </Button>
          <Button variant="primary" disabled={detaching} onClick={detach}>
            Detach
          </Button>
        </>
      }
    >
      <p className="text-[12.5px] leading-[1.5] text-txt-body">
        <strong className="text-txt-bright">{instance.label}</strong> keeps running as a normal instance. Its orchestrator no
        longer manages it.
      </p>
      {detachError !== null && <div className={errorTextClassName}>{detachError}</div>}
    </Modal>
  );
}
