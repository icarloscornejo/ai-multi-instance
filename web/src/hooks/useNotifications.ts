import { useEffect, useRef } from "react";
import { api } from "../api";
import type { Need } from "../needsYou";
import { closeEvents, getNotificationPrefs, needEvents, notify, permissionState, takeFresh } from "../notifications";

const HISTORY_POLL_MS = 5_000;
const HISTORY_TIMEOUT_MS = 10_000;

// needsLoaded: the first agent-states answer has arrived, so `needs` is real and can be the baseline.
export function useNotifications(
  enabled: boolean,
  needsLoaded: boolean,
  needs: Need[],
  onOpen: (instanceId: string) => void,
): void {
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;
  const seenNeedsRef = useRef<Set<string> | null>(null);
  const seenClosesRef = useRef<Set<string> | null>(null);

  useEffect(() => {
    if (!needsLoaded) return;
    const { seen, fresh } = takeFresh(seenNeedsRef.current, needEvents(needs));
    seenNeedsRef.current = seen;
    notify(fresh, (instanceId) => onOpenRef.current(instanceId));
  }, [needsLoaded, needs]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let inFlight = false;
    const poll = (): void => {
      // Read every tick: Settings can change either one at any time.
      const prefs = getNotificationPrefs();
      if (permissionState() !== "granted" || !(prefs.failed || prefs.completed)) {
        seenClosesRef.current = null;
        return;
      }
      if (inFlight) return;
      inFlight = true;
      // ponytail: today only (the server's day), so a close between the last tick and midnight is
      // missed; ask from yesterday if that ever matters.
      api
        .getHistoryToday(AbortSignal.timeout(HISTORY_TIMEOUT_MS))
        .then((records) => {
          if (cancelled) return;
          const { seen, fresh } = takeFresh(seenClosesRef.current, closeEvents(records));
          seenClosesRef.current = seen;
          notify(fresh, (instanceId) => onOpenRef.current(instanceId));
        })
        // Best effort: the next tick asks again, and a 401 already opens the gate.
        .catch((error: unknown) => console.warn("Could not check closed sessions:", error))
        .finally(() => {
          inFlight = false;
        });
    };
    poll();
    const intervalId = window.setInterval(poll, HISTORY_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [enabled]);
}
