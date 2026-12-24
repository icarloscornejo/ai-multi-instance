import { useEffect, useState } from "react";

const ACTIVITY_POLL_MS = 10_000;

export interface ActivityEntry {
  at: string;
  type: string;
  sessionId: string;
  label: string;
}

// Every session's events, newest first. A failed request keeps the last list.
export function useActivity(): ActivityEntry[] {
  const [activity, setActivity] = useState<ActivityEntry[]>([]);
  useEffect(() => {
    const cleanup = new AbortController();
    const load = (): void => {
      if (document.hidden) return;
      fetch("/api/activity", { signal: cleanup.signal })
        .then((response) => (response.ok ? response.json() : null))
        .then((body: unknown) => {
          if (Array.isArray(body)) setActivity(body as ActivityEntry[]);
        })
        // The other polls already surface an unreachable server or a lost session.
        .catch(() => undefined);
    };
    load();
    const intervalId: number = window.setInterval(load, ACTIVITY_POLL_MS);
    return () => {
      cleanup.abort();
      window.clearInterval(intervalId);
    };
  }, []);
  return activity;
}
