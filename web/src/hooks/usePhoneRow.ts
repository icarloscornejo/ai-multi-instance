// The phone's row over a conversation: away while reading down, back with a small move up.
import { useCallback, useEffect, useRef, useState } from "react";

// Same number as the h-[49px] in MobileTerminalChrome and --phone-row in App.
export const ROW_PX = 49;
// A shaking finger is not a change of direction.
const TURN_PX = 8;

export type OnRead = (moved: number, top: number) => void;

// `travel`: px moved against the present state.
export interface PhoneRow {
  hidden: boolean;
  travel: number;
}
export const SHOWN: PhoneRow = { hidden: false, travel: 0 };

export function nextRow(row: PhoneRow, moved: number, top: number): PhoneRow {
  if (top <= ROW_PX) return SHOWN;
  const travel: number = row.hidden ? Math.min(0, row.travel + moved) : Math.max(0, row.travel + moved);
  return Math.abs(travel) < TURN_PX ? { hidden: row.hidden, travel } : { hidden: !row.hidden, travel: 0 };
}

// `scope` is the thread the row lies over, null where it stays.
export function usePhoneRow(scope: string | null): { hidden: boolean; onRead: OnRead } {
  const row = useRef<PhoneRow>(SHOWN);
  const [hidden, setHidden] = useState<boolean>(false);

  const set = useCallback((next: PhoneRow): void => {
    row.current = next;
    setHidden(next.hidden);
  }, []);
  const onRead = useCallback<OnRead>((moved, top) => set(nextRow(row.current, moved, top)), [set]);

  useEffect(() => {
    set(SHOWN);
    if (scope === null) return;
    // Every dialog takes the focus as it opens, so this covers "a dialog opens" too.
    const onFocus = (event: Event): void => {
      const target = event.target as Element;
      if ((target.closest("[aria-modal]") ?? target.closest("[data-phone-row]")) !== null) set(SHOWN);
    };
    document.addEventListener("focusin", onFocus);
    return () => document.removeEventListener("focusin", onFocus);
  }, [scope, set]);

  return { hidden: scope !== null && hidden, onRead };
}
