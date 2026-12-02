import { useEffect, useState, type ReactNode } from "react";
import { KEY_BAR_CATALOG, type KeyBarKeyId, type KeyBarPref } from "../keyBar";
import { TerminalZoomButtons } from "./TerminalView";

// V4's mobile .terminal-bottom button: a bordered chip.
const KEY_CLASS_NAME: string =
  "flex min-h-[40px] min-w-[27px] flex-1 shrink-0 items-center justify-center rounded-sm border border-line2 bg-panel px-[6px] py-[4px] text-[10px] leading-[normal] text-txt-primary active:bg-soft";

interface KeyButtonProps {
  label: ReactNode;
  title: string;
  onPress: () => void;
}

function KeyButton({ label, title, onPress }: KeyButtonProps) {
  return (
    <button
      type="button"
      title={title}
      // Without this, the pointerdown blurs the terminal's helper textarea and
      // dismisses the keyboard before onPress ever runs
      onPointerDown={(event) => event.preventDefault()}
      onClick={onPress}
      className={KEY_CLASS_NAME}
    >
      {label}
    </button>
  );
}

interface MobileKeyBarProps {
  prefs: KeyBarPref[];
  onSendKey: (data: string) => void;
  onSwitch: () => void;
  onActions: () => void;
}

export function MobileKeyBar({ prefs, onSendKey, onSwitch, onActions }: MobileKeyBarProps) {
  const [pasteAvailable, setPasteAvailable] = useState<boolean>(false);

  // navigator.clipboard.readText requires a secure context; hide the button
  // entirely rather than show one that silently fails on plain http://
  useEffect(() => {
    setPasteAvailable(window.isSecureContext && navigator.clipboard?.readText !== undefined);
  }, []);

  const paste = async (): Promise<void> => {
    try {
      const text: string = await navigator.clipboard.readText();
      if (text !== "") {
        onSendKey(text);
      }
    } catch {
      // Permission denied or unsupported; nothing to recover from here
    }
  };

  const enabledIds = new Set<KeyBarKeyId>(prefs.filter((pref) => pref.enabled).map((pref) => pref.id));
  const orderedEntries = prefs
    .filter((pref) => enabledIds.has(pref.id))
    .map((pref) => KEY_BAR_CATALOG.find((entry) => entry.id === pref.id))
    .filter((entry): entry is (typeof KEY_BAR_CATALOG)[number] => entry !== undefined);

  return (
    // The safe-area clearance lives on this outer wrapper (pb-safe, see index.css), separate
    // from the row of keys below: putting both on the same box (an earlier pass did) let the
    // safe-area padding eat into the row's own height on notched phones instead of just adding
    // clearance underneath it.
    <div className="flex shrink-0 flex-col border-t border-line bg-panel pb-safe">
      <div className="flex gap-[4px] overflow-x-auto p-[8px]">
        <TerminalZoomButtons className={KEY_CLASS_NAME} />
        {orderedEntries.map((entry) =>
          entry.id === "ctrlV" ? (
            pasteAvailable && <KeyButton key={entry.id} label={entry.label} title={entry.title} onPress={() => void paste()} />
          ) : (
            <KeyButton key={entry.id} label={entry.label} title={entry.title} onPress={() => onSendKey(entry.sequence!)} />
          ),
        )}
        <button type="button" aria-label="Switch instance" title="Switch instance" onClick={onSwitch} className={KEY_CLASS_NAME}>
          ▤
        </button>
        <button type="button" aria-label="Session actions" title="Session actions" onClick={onActions} className={KEY_CLASS_NAME}>
          ⋯
        </button>
      </div>
    </div>
  );
}
