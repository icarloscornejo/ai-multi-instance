import { useEffect, useState } from "react";
import { api } from "../api";
import { nextTick } from "../externalData";
import type { SessionData } from "../types";

const POLL_MS = 3_000;
const TIMEOUT_MS = 10_000;

export interface SessionDataResult {
  data: SessionData | undefined;
  // The last poll failed, so `data` is the previous answer.
  unreachable: boolean;
}

export function useSessionData(instanceId: string): SessionDataResult {
  const [held, setHeld] = useState<SessionDataResult & { owner: string }>({ owner: instanceId, data: undefined, unreachable: false });

  useEffect(() => {
    let cancelled: boolean = false;
    let inFlight: boolean = false;
    const poll = (): void => {
      if (inFlight || document.hidden) return;
      inFlight = true;
      const readAt: number = nextTick();
      api
        .getSessionData(instanceId, AbortSignal.timeout(TIMEOUT_MS))
        .then((data) => {
          if (!cancelled) setHeld({ owner: instanceId, data: { ...data, readAt }, unreachable: false });
        })
        .catch(() => {
          if (!cancelled) setHeld((previous) => ({ ...previous, unreachable: true }));
        })
        .finally(() => {
          inFlight = false;
        });
    };
    poll();
    const intervalId: number = window.setInterval(poll, POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [instanceId]);

  // The first render after a switch still holds the previous session's answer.
  return held.owner === instanceId ? held : { data: undefined, unreachable: false };
}
