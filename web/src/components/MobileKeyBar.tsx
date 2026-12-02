import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { KEY_BAR_CATALOG, type KeyBarKeyId, type KeyBarPref } from "../keyBar";

// ponytail: window events join the bar to the header that owns the switcher and the actions,
// because App renders the two apart. Replace with props once App wires them.
export const SESSION_SWITCHER_EVENT = "ccdash:session-switcher";
export const SESSION_ACTIONS_EVENT = "ccdash:session-actions";

// V4's mobile .terminal-bottom button: a bordered chip.
const KEY_CLASS_NAME: string =
  "flex min-h-[40px] min-w-[32px] flex-1 shrink-0 items-center justify-center rounded-sm border border-line2 bg-panel px-[6px] py-[4px] text-[10px] leading-[normal] text-txt-primary active:bg-soft";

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
}

export function MobileKeyBar({ prefs, onSendKey }: MobileKeyBarProps) {
  const [pasteAvailable, setPasteAvailable] = useState<boolean>(false);
  const barRef = useRef<HTMLDivElement>(null);
  // The side panel's bar types into a child the header does not know about, and the panel has
  // its own action buttons: no switcher or actions there.
  const [inPanel, setInPanel] = useState<boolean>(false);

  useLayoutEffect(() => {
    setInPanel((barRef.current?.closest("[data-session-panel]") ?? null) !== null);
  }, []);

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
    <div ref={barRef} className="flex shrink-0 flex-col border-t border-line bg-panel pb-safe">
      <div className="flex gap-[4px] overflow-x-auto p-[8px]">
        {orderedEntries.map((entry) =>
          entry.id === "ctrlV" ? (
            pasteAvailable && <KeyButton key={entry.id} label={entry.label} title={entry.title} onPress={() => void paste()} />
          ) : (
            <KeyButton key={entry.id} label={entry.label} title={entry.title} onPress={() => onSendKey(entry.sequence!)} />
          ),
        )}
        {!inPanel && (
          <>
            <button
              type="button"
              aria-label="Switch instance"
              title="Switch instance"
              onClick={() => window.dispatchEvent(new Event(SESSION_SWITCHER_EVENT))}
              className={KEY_CLASS_NAME}
            >
              ▤
            </button>
            <button
              type="button"
              aria-label="Session actions"
              title="Session actions"
              onClick={() => window.dispatchEvent(new Event(SESSION_ACTIONS_EVENT))}
              className={KEY_CLASS_NAME}
            >
              ⋯
            </button>
          </>
        )}
      </div>
    </div>
  );
}
