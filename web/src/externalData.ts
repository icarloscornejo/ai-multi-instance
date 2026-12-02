// Pure rules for the external session snapshot (docs/mi-2.0/contracts), plus the answer lock.
import type { AgentState, LiveStatus, SessionData, SessionEvent, SessionQuestion, SessionSnapshot } from "./types";

export const dollars = (amount: number): string => `$${amount.toFixed(2)}`;

// No control character can submit or escape.
export const literalText = (text: string): string => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");

export const questionKey = (question: SessionQuestion | undefined): string | null =>
  question === undefined ? null : JSON.stringify([question.text, (question.options ?? []).map((one) => [one.label, one.text])]);

// Fails closed: anything missing counts as stale or not waiting.
export const canAnswer = (key: string, data: SessionData | undefined, state: AgentState | undefined): boolean =>
  state === "waiting" && data?.stale === false && questionKey(data.snapshot?.question) === key;

// A typed answer stays locked until fresh data shows another question or the session moves on.
export const typedStillValid = (key: string, data: SessionData | undefined, state: AgentState | undefined): boolean =>
  state !== "working" && state !== "idle" && !(data?.stale === false && questionKey(data.snapshot?.question) !== key);

// The statusline writes 0 when it has no cost, so 0 counts as unknown. Never summed.
export function externalCost(live: LiveStatus | undefined, snapshot: SessionSnapshot): string | null {
  if (snapshot.cost === undefined) return null;
  const native: number = live?.sessionCostUsd ?? 0;
  return native > 0 && dollars(native) === dollars(snapshot.cost) ? null : dollars(snapshot.cost);
}

export function safeLink(url: string | undefined): string | null {
  if (url === undefined || !/^https?:\/\//i.test(url)) return null;
  try {
    new URL(url);
    return url;
  } catch {
    return null;
  }
}

export const newestEvents = (events: SessionEvent[]): SessionEvent[] => [...events].sort((a, b) => b.time - a.time).slice(0, 8);

export const updatedAgo = (iso: string, nowMs: number): string =>
  `Updated ${Math.max(0, Math.floor((nowMs - Date.parse(iso)) / 60_000))} min ago`;

// One answer per session at a time, shared by every view and surviving their remounts.
export interface AnswerLock {
  token: number;
  key: string;
  status: "sending" | "typed";
  // Only a read started after this may release the lock: another view can still hold an older one.
  typedAt?: number;
}

let lastTick = 0;
export const nextTick = (): number => ++lastTick;

const locks = new Map<string, AnswerLock>();
const listeners = new Set<() => void>();
let lastToken = 0;

const changed = (): void => listeners.forEach((listener) => listener());

export const lockEntry = (instanceId: string): AnswerLock | undefined => locks.get(instanceId);

export function subscribeLocks(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function beginAnswer(instanceId: string, key: string): number | null {
  if (locks.has(instanceId)) return null;
  locks.set(instanceId, { token: ++lastToken, key, status: "sending" });
  changed();
  return lastToken;
}

export function markTyped(instanceId: string, token: number): void {
  const entry: AnswerLock | undefined = locks.get(instanceId);
  if (entry?.token !== token) return;
  locks.set(instanceId, { ...entry, status: "typed", typedAt: nextTick() });
  changed();
}

export function releaseAnswer(instanceId: string, token: number): void {
  if (locks.get(instanceId)?.token !== token) return;
  locks.delete(instanceId);
  changed();
}
