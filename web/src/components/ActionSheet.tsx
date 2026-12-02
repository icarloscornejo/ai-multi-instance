import { Modal } from "./Modal";
import { Button } from "./primitives";

export interface ActionSheetAction {
  label: string;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  // Why it is disabled.
  title?: string;
}

interface ActionSheetProps {
  title?: string;
  actions: ActionSheetAction[];
  onClose: () => void;
}

// V4 draws the actions as a centered dialog of plain buttons, closed with its X.
export function ActionSheet({ title = "Actions", actions, onClose }: ActionSheetProps) {
  return (
    <Modal title={title} onClose={onClose}>
      {actions.map((action) => (
        <Button
          key={action.label}
          variant={action.danger === true ? "danger" : "secondary"}
          disabled={action.disabled}
          title={action.title}
          className="shrink-0"
          onClick={() => {
            // Closed first, so a dialog the action opens returns focus to the trigger.
            onClose();
            action.onSelect();
          }}
        >
          {action.label}
        </Button>
      ))}
    </Modal>
  );
}
