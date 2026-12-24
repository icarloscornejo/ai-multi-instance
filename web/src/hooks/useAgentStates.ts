import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { AgentState, AgentStatesResponse } from "../types";

const AGENT_STATES_POLL_MS = 2_000;
// A hung request must not hold the single in-flight slot forever.
const AGENT_STATES_TIMEOUT_MS = 10_000;

// Polls the batch endpoint while the tab is visible, or hidden when pollHidden says so (asked on
// every tick). A failed poll keeps the last map, so a blip flickers nothing and Needs you does not
// read as all done; after two in a row `stale` marks it as old.
export function useAgentStates(
  enabled: boolean,
  pollHidden: () => boolean,
): { agentStates: Record<string, AgentState>; agentEntries: AgentStatesResponse; loaded: boolean; stale: boolean } {
  const [agentEntries, setAgentEntries] = useState<AgentStatesResponse>({});
  const [loaded, setLoaded] = useState<boolean>(false);
  const [stale, setStale] = useState<boolean>(false);
  const failuresRef = useRef<number>(0);
  const inFlightRef = useRef<boolean>(false);
  const pollHiddenRef = useRef(pollHidden);
  pollHiddenRef.current = pollHidden;

  useEffect(() => {
    if (!enabled) {
      return;
    }
    let cancelled: boolean = false;
    const refresh = (): void => {
      if ((document.hidden && !pollHiddenRef.current()) || inFlightRef.current) {
        return;
      }
      inFlightRef.current = true;
      api
        .getAgentStates(AbortSignal.timeout(AGENT_STATES_TIMEOUT_MS))
        .then((entries) => {
          if (cancelled) {
            return;
          }
          setAgentEntries(entries);
          setLoaded(true);
          failuresRef.current = 0;
          setStale(false);
        })
        .catch(() => {
          failuresRef.current += 1;
          if (!cancelled && failuresRef.current >= 2) setStale(true);
        })
        .finally(() => {
          inFlightRef.current = false;
        });
    };
    refresh();
    const intervalId: number = window.setInterval(refresh, AGENT_STATES_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [enabled]);

  return { agentStates: hookWords(agentEntries), agentEntries, loaded, stale };
}

// What restart and answers go by. A child with no agent, no report or a dialog up has no hook word.
export function hookWords(entries: AgentStatesResponse): Record<string, AgentState> {
  const unreachable: readonly (string | undefined)[] = ["ended", "unknown", "blocked_by_dialog"];
  return Object.fromEntries(
    Object.entries(entries)
      .filter(([, entry]) => entry.standalone === true || !unreachable.includes(entry.childState))
      .map(([instanceId, entry]) => [instanceId, entry.state]),
  );
}
