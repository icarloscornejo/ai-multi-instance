// The one reducer of conversation events, for server and web: the same events give the same view, in
// arrival order. It derives nothing, so no status or permission exists that a record did not state.
// Pure on purpose: web imports this file, so no node imports.
import type { ConversationEvent } from "./conversationContract";

type Of<K extends ConversationEvent["kind"]> = Extract<ConversationEvent, { kind: K }>;

export type ConversationItem =
  | { event: Exclude<ConversationEvent, Of<"tool_call"> | Of<"tool_result">> }
  | { call: Of<"tool_call">; result?: Of<"tool_result"> }
  | { call?: undefined; result: Of<"tool_result"> };

// The ids a held message replaced or turned away: applied again, they would bring old text back.
// Keyed by the reducer's own copy, so the caller's events carry no memory from one view to another.
const replaced = new WeakMap<ConversationEvent, ReadonlySet<string>>();

function remembering(event: ConversationEvent, ids: Iterable<string>): ConversationEvent {
  const copy: ConversationEvent = { ...event };
  replaced.set(copy, new Set(ids));
  return copy;
}

// A message of a known item replaces it in place, and a partial never replaces a final one.
export function addEvent(events: ConversationEvent[], event: ConversationEvent): ConversationEvent[] {
  const known: boolean = events.some(
    (held) =>
      held.conversationKey === event.conversationKey &&
      (held.eventId === event.eventId || replaced.get(held)?.has(event.eventId) === true)
  );
  if (known) return events;
  if (event.kind === "message" && event.itemId !== undefined) {
    // The latest match: an event that names no turn belongs to the current one.
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const held: ConversationEvent = events[index];
      if (held.kind !== "message" || held.conversationKey !== event.conversationKey || held.itemId !== event.itemId) continue;
      // Item and call ids are only unique inside one subagent, or the main thread.
      if (held.agentId !== event.agentId) continue;
      if (held.turnId !== undefined && event.turnId !== undefined && held.turnId !== event.turnId) continue;
      const before: Iterable<string> = replaced.get(held) ?? [];
      // Both may carry a memory: an older page is reduced in front of what is already held.
      const next: ConversationEvent =
        held.phase === "final" && event.phase === "partial"
          ? remembering(held, [...before, ...(replaced.get(event) ?? []), event.eventId])
          : remembering(
              // The turn is kept, or a later turn's message of this item would match the row.
              held.turnId === undefined ? event : { ...event, turnId: held.turnId },
              [...before, ...(replaced.get(event) ?? []), held.eventId]
            );
      return events.map((other, at) => (at === index ? next : other));
    }
  }
  return [...events, event];
}

// Pairs tool results with their calls by the native call id only, never by position. A result goes
// to the latest call before it, or waits for the first one after it.
export function toItems(events: ConversationEvent[]): ConversationItem[] {
  const items: (ConversationItem | null)[] = [];
  const calls = new Map<string, { call: Of<"tool_call">; result?: Of<"tool_result"> }>();
  const waiting = new Map<string, number>();
  for (const event of events) {
    if (event.kind !== "tool_call" && event.kind !== "tool_result") {
      items.push({ event });
      continue;
    }
    const key: string = JSON.stringify([event.conversationKey, event.agentId ?? null, event.callId]);
    if (event.kind === "tool_call") {
      const item: { call: Of<"tool_call">; result?: Of<"tool_result"> } = { call: event };
      // Only the first early result: any other keeps its own row, as after a call.
      const early: number | undefined = waiting.get(key);
      waiting.delete(key);
      if (early !== undefined) {
        item.result = (items[early] as { result: Of<"tool_result"> }).result;
        items[early] = null;
      }
      calls.set(key, item);
      items.push(item);
      continue;
    }
    const open = calls.get(key);
    if (open !== undefined && open.result === undefined) {
      open.result = event;
      continue;
    }
    if (open === undefined && !waiting.has(key)) waiting.set(key, items.length);
    items.push({ result: event });
  }
  return items.filter((item) => item !== null);
}
