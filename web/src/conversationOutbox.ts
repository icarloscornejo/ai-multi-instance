// What the person wrote, per conversation: the draft, and the messages sent but not yet in the
// transcript. In memory only, so a reload forgets both. Nothing here ever sends.
// shortcut: never evicted, evict with the conversation stores when that weighs.
import { useSyncExternalStore } from "react";
import type { ConversationEvent, ConversationReceipt } from "../../server/src/conversationContract";
import { sentText } from "../../server/src/sentText";

export interface Outgoing {
  actionId: string;
  text: string;
  // The newest event the view had at send time, by the server's clock: older ones are not this one.
  since?: string;
  // How many went with it.
  images?: number;
  phase: "sending" | "sent" | "uncertain";
}

export interface Box {
  draft: string;
  // Attached to the draft, not uploaded yet.
  files: File[];
  sent: Outgoing[];
  // A send was refused for a draft in Terminal: its revision, until the person answers.
  conflict?: string;
}

const EMPTY: Box = { draft: "", files: [], sent: [] };
// An answer only moves a message forward.
const RANK: Record<Outgoing["phase"], number> = { sending: 0, sent: 1, uncertain: 2 };

export function createOutbox() {
  const boxes = new Map<string, Box>();
  // Events that already stand for a message: one replaces at most one.
  const used = new Set<string>();
  const listeners = new Set<() => void>();
  // The /clear posted per instance, and the sends that follow their draft to another conversation.
  const clears = new Map<string, { from: string; generation: string }>();
  const followers = new Map<string, string>();

  const get = (key: string): Box => boxes.get(key) ?? EMPTY;
  const set = (key: string, box: Box): void => {
    boxes.set(key, box);
    for (const listener of listeners) listener();
  };
  const advance = (key: string, actionId: string, phase: Outgoing["phase"]): void => {
    const box: Box = get(key);
    if (!box.sent.some((each) => each.actionId === actionId && RANK[phase] > RANK[each.phase])) return;
    set(key, { ...box, sent: box.sent.map((each) => (each.actionId === actionId ? { ...each, phase } : each)) });
  };
  const without = (box: Box, actionId: string): Outgoing[] => box.sent.filter((each) => each.actionId !== actionId);

  return {
    get,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    setDraft(key: string, draft: string): void {
      set(key, { ...get(key), draft });
    },
    setFiles(key: string, files: File[]): void {
      set(key, { ...get(key), files });
    },
    setConflict(key: string, conflict: string | undefined): void {
      set(key, { ...get(key), conflict });
    },
    add(key: string, message: Omit<Outgoing, "phase">): void {
      set(key, { draft: "", files: [], sent: [...get(key).sent, { ...message, phase: "sending" }] });
    },
    answered: advance,
    // A /clear is on its way: what is written from here belongs to the conversation it opens.
    clearing(instanceId: string, key: string, generation: string): void {
      clears.set(instanceId, { from: key, generation });
    },
    // It was not typed.
    stayed(instanceId: string): void {
      clears.delete(instanceId);
    },
    // The instance shows `key` now: the draft follows a /clear, never a restart.
    arrived(instanceId: string, key: string, generation: string): void {
      const clear = clears.get(instanceId);
      if (clear === undefined || clear.from === key) return;
      clears.delete(instanceId);
      if (clear.generation !== generation) return;
      const from: Box = get(clear.from);
      const to: Box = get(key);
      set(key, { ...to, draft: [from.draft, to.draft].filter(Boolean).join("\n"), files: [...from.files, ...to.files] });
      set(clear.from, { ...from, draft: "", files: [] });
      for (const { actionId, phase } of from.sent) if (phase === "sending") followers.set(actionId, key);
    },
    // Nothing was typed: the text and images go back, in front of anything added since.
    refused(key: string, actionId: string, text: string, files: File[] = [], conflict?: string): void {
      const follower: string | undefined = followers.get(actionId);
      if (follower !== undefined) {
        followers.delete(actionId);
        set(key, { ...get(key), sent: without(get(key), actionId) });
        // The conflict was of the old conversation's terminal.
        key = follower;
        conflict = get(key).conflict;
      }
      const box: Box = get(key);
      set(key, {
        conflict,
        draft: [text, box.draft].filter(Boolean).join("\n"),
        // May pass the limit: none is dropped, the composer keeps Send off until some are removed.
        files: [...files, ...box.files],
        sent: without(box, actionId),
      });
    },
    // Every view of the instance hears every receipt: an id not held here is another one's.
    receipt({ actionId, state, eventId }: Pick<ConversationReceipt, "actionId" | "state" | "eventId">): void {
      for (const [key, box] of boxes) {
        if (!box.sent.some((each) => each.actionId === actionId)) continue;
        if (state === "confirmed") {
          if (eventId !== undefined) used.add(eventId);
          set(key, { ...box, sent: without(box, actionId) });
        } else if (state === "dispatched") advance(key, actionId, "sent");
        else if (state === "uncertain") advance(key, actionId, "uncertain");
      }
    },
    // Drops each message the transcript now has, oldest first. An unconfirmed one may never have
    // been typed, so an identical resend gets the event before it.
    reconcile(key: string, events: readonly ConversationEvent[]): void {
      const box: Box = get(key);
      if (box.sent.length === 0) return;
      const found = new Set<string>();
      const inOrder: Outgoing[] = [...box.sent].sort((a, b) => Number(a.phase === "uncertain") - Number(b.phase === "uncertain"));
      for (const { actionId, text, since, images = 0 } of inOrder) {
        const match: ConversationEvent | undefined = events.find(
          (event) =>
            event.kind === "message" &&
            event.role === "user" &&
            event.agentId === undefined &&
            !used.has(event.eventId) &&
            sentText(event.text, images) === text.trim() &&
            (since === undefined || Date.parse(event.timestamp) > Date.parse(since)),
        );
        if (match === undefined) continue;
        used.add(match.eventId);
        found.add(actionId);
      }
      if (found.size > 0) set(key, { ...box, sent: box.sent.filter((each) => !found.has(each.actionId)) });
    },
  };
}

export type Outbox = ReturnType<typeof createOutbox>;

export const conversationOutbox: Outbox = createOutbox();

export function useOutbox(conversationKey: string): Box {
  const read = (): Box => conversationOutbox.get(conversationKey);
  return useSyncExternalStore(conversationOutbox.subscribe, read, read);
}
