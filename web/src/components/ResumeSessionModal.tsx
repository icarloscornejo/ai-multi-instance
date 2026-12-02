import { Modal } from "./Modal";
import { btnPrimary, btnSecondary } from "../ui";

interface ResumeSessionModalProps {
  label: string;
  onChoose: (resumeSession: boolean) => void;
  onClose: () => void;
}

export function ResumeSessionModal({ label, onChoose, onClose }: ResumeSessionModalProps) {
  return (
    // Opens over New instance, whose backdrop already dims the app: this one stays clear
    <div className="contents [&>div]:bg-transparent">
      <Modal
        title="Resume session?"
        onClose={onClose}
        footer={
          <>
            <button type="button" onClick={() => onChoose(false)} className={btnSecondary}>
              Start new
            </button>
            <button type="button" onClick={() => onChoose(true)} className={btnPrimary}>
              Resume session
            </button>
          </>
        }
      >
        <p className="text-[13px] leading-[1.5] text-txt-primary">
          There is a recent session for <strong className="text-txt-bright">{label}</strong> in this location. Resume
          it, or start a fresh conversation?
        </p>
      </Modal>
    </div>
  );
}
