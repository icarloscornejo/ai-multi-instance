import { shownState } from "./agentState";
import { dollars } from "./externalData";
import { formatCompactNumber } from "./liveStatusFormatting";
import type { AgentStatesResponse, ChildState, Instance, LiveStatus, SessionData } from "./types";

export const childStatus = (entry: AgentStatesResponse[string] | undefined): ChildState | undefined => shownState(entry);

// The next or previous sibling in list order, wrapping; the same id when there is none.
export function adjacentChild(instances: Instance[], childId: string, step: 1 | -1): string {
  const parentId: string | undefined = instances.find((one) => one.id === childId)?.parentId;
  const siblings: Instance[] = instances.filter((one) => parentId !== undefined && one.parentId === parentId);
  const index: number = siblings.findIndex((one) => one.id === childId);
  return index === -1 ? childId : siblings[(index + step + siblings.length) % siblings.length].id;
}

// Native cost, else the external producer's, else tokens. Two sources are never added up.
// The statusline writes 0 when it has no cost, so 0 counts as unknown.
export function costText(live: LiveStatus | undefined, data: SessionData | undefined): string | null {
  if ((live?.sessionCostUsd ?? 0) > 0) return dollars(live?.sessionCostUsd as number);
  if (data?.snapshot?.cost !== undefined) return dollars(data.snapshot.cost);
  const tokens: number = (live?.inputTokens ?? 0) + (live?.outputTokens ?? 0);
  return tokens > 0 ? `${formatCompactNumber(tokens)} tokens` : null;
}
