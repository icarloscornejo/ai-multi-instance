import { useEffect, useState } from "react";
import { api } from "../api";
import type { HistoryRecord, LiveStatus, SessionData } from "../types";

const FAST_POLL_MS = 10_000;
const SLOW_POLL_MS = 30_000;
const REQUEST_TIMEOUT_MS = 10_000;

// Runs one sweep at a time while the tab is visible; the signal stops it on unmount.
function poll(
  intervalMs: number,
  sweep: (signal: () => AbortSignal, stopped: () => boolean) => Promise<void>,
): () => void {
  const cleanup = new AbortController();
  let running: boolean = false;
  const run = (): void => {
    if (running || document.hidden) return;
    running = true;
    sweep(
      () => AbortSignal.any([cleanup.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
      () => cleanup.signal.aborted || document.hidden,
    ).finally(() => {
      running = false;
    });
  };
  run();
  const intervalId: number = window.setInterval(run, intervalMs);
  document.addEventListener("visibilitychange", run);
  return () => {
    cleanup.abort();
    window.clearInterval(intervalId);
    document.removeEventListener("visibilitychange", run);
  };
}

export interface BoardData {
  history: HistoryRecord[];
  historyFailed: boolean;
  sessionData: Record<string, SessionData>;
  liveStatus: Record<string, LiveStatus>;
}

// What the board needs beyond instances and agent states. The caller keys the board by
// orchestrator, so state never crosses orchestrators. A failed request keeps the last value.
// ponytail: one request per child, one after another; add a batch endpoint if 30 children hurt.
export function useBoardData(childIds: string[]): BoardData {
  const [history, setHistory] = useState<HistoryRecord[]>([]);
  const [historyFailed, setHistoryFailed] = useState<boolean>(false);
  const [sessionData, setSessionData] = useState<Record<string, SessionData>>({});
  const [liveStatus, setLiveStatus] = useState<Record<string, LiveStatus>>({});
  const childKey: string = childIds.join(",");

  useEffect(
    () =>
      poll(FAST_POLL_MS, async (signal) => {
        try {
          setHistory(await api.getHistoryToday(signal()));
          setHistoryFailed(false);
        } catch {
          setHistoryFailed(true);
        }
      }),
    // Asked again when the children change, so a just-closed one shows up at once.
    [childKey],
  );

  useEffect(() => {
    const ids: string[] = childKey === "" ? [] : childKey.split(",");
    const sweepEach =
      <Value,>(read: (id: string, signal: AbortSignal) => Promise<Value>, keep: (id: string, value: Value) => void) =>
      async (signal: () => AbortSignal, stopped: () => boolean): Promise<void> => {
        for (const id of ids) {
          if (stopped()) return;
          // One child failing must not stop the others; the next sweep asks again.
          await read(id, signal()).then(
            (value) => keep(id, value),
            () => undefined,
          );
        }
      };
    const stopData = poll(
      FAST_POLL_MS,
      sweepEach(api.getSessionData, (id, value) => setSessionData((all) => ({ ...all, [id]: value }))),
    );
    const stopLive = poll(
      SLOW_POLL_MS,
      sweepEach(api.getInstanceLiveStatus, (id, value) => setLiveStatus((all) => ({ ...all, [id]: value }))),
    );
    return () => {
      stopData();
      stopLive();
    };
  }, [childKey]);

  return { history, historyFailed, sessionData, liveStatus };
}
