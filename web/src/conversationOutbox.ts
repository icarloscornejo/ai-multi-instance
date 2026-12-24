// What the person wrote, per conversation: the draft, and the messages not yet in the transcript,
// which it sends one at a time whether or not the view is on screen. In memory only, so a reload
// forgets both. A message whose POST started is never posted again on its own, except after MI
// refused it before typing.
// shortcut: never evicted, evict with the conversation stores when that weighs.
import { useSyncExternalStore } from "react";
import { parseConversationReceipt } from "../../server/src/conversationContract";
import type { ConversationEvent, ConversationReceipt } from "../../server/src/conversationContract";
import { sentText } from "../../server/src/sentText";
import { panelChoice, parseCommand } from "../../server/src/slashCommands";
import { api } from "./api";
import { ApiError } from "./apiError";
import { MAX_IMAGES } from "./pastedImage";
import { retryDelayMs } from "./retry";

export interface Outgoing {
  actionId: string;
  instanceId: string;
  text: string;
  files: File[];
  // waiting: only in this browser. queued: held by MI.
  phase: "waiting" | "sending" | "queued" | "sent" | "uncertain" | "failed";
  // The newest event when its POST started, by the server's clock: older ones are not this one.
  since?: string;
  // The server's reason, shown as is.
  detail?: string;
  // ask: its receipt must be read before anything goes out. unknown: MI does not know the id.
  doubt?: "ask" | "unknown";
  // Its withdraw is on its way.
  taking?: true;
  // The event that stands for it: guessed by text while MI may still hold it, or named by MI.
  eventId?: string;
  // Names of its images, so a new attempt does not upload again.
  uploaded?: string[];
  // Which Stop found it not yet at MI: it is never sent unless that one is refused.
  stopped?: number;
  replaceDraft?: string;
  // Continue's own text, never given to the editor.
  continuing?: true;
}

export interface Box {
  draft: string;
  // Attached to the draft, not uploaded yet.
  files: File[];
  sent: Outgoing[];
  // A send was refused for a draft in Terminal: its revision, until the person answers.
  conflict?: string;
}

export interface Outcome {
  phase: Outgoing["phase"];
  detail?: string;
}

export interface OutboxIo {
  // Answers the name the server gave the image.
  upload(file: File, signal: AbortSignal): Promise<string>;
  send(instanceId: string, body: Parameters<typeof api.sendConversationMessage>[1], signal: AbortSignal): Promise<unknown>;
  withdraw(instanceId: string, body: { actionId: string; conversationKey: string }, signal: AbortSignal): Promise<unknown>;
  receipt(instanceId: string, actionId: string, signal: AbortSignal): Promise<unknown>;
}

// Present only while the instance's conversation is live.
interface Link {
  conversationKey: string;
  events: readonly ConversationEvent[];
  abort: AbortController;
}

const EMPTY: Box = { draft: "", files: [], sent: [] };
// An answer only moves a message forward, unless its receipt is what was asked for.
const RANK: Record<Outgoing["phase"], number> = { waiting: 0, sending: 1, queued: 2, sent: 3, failed: 4, uncertain: 4 };
// Refused before anything was typed or reserved, for a moment only.
const PASSING: ReadonlySet<string> = new Set(["terminal-active", "not-ready"]);
const TOO_MANY: string = `Remove an image first: a message can have ${MAX_IMAGES} images at most.`;
const BEHIND: string = "A message before this one could not be sent, so this one was not typed.";
const STOPPED: string = "The turn was stopped before this message was typed.";

// Not crypto.randomUUID: it is missing on the plain http of the local network.
export const newActionId = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");

export const newestAt = (events: readonly ConversationEvent[]): string | undefined =>
  events.reduce<string | undefined>(
    (newest, { timestamp }) => (newest === undefined || Date.parse(timestamp) > Date.parse(newest) ? timestamp : newest),
    undefined,
  );

// Not drawn: an equal event may be this one. MI's answer says so, or brings the row back.
export const hidden = ({ phase, doubt, eventId }: Outgoing): boolean =>
  eventId !== undefined && (phase === "queued" || phase === "sending" || doubt === "ask");

const pause = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

export function createOutbox(io: OutboxIo) {
  const boxes = new Map<string, Box>();
  // Events that already stand for a message: one replaces at most one.
  const used = new Set<string>();
  const listeners = new Set<() => void>();
  // The /clear posted per instance, and the sends that follow their draft to another conversation.
  const clears = new Map<string, { from: string; generation: string }>();
  const followers = new Map<string, string>();
  const links = new Map<string, Link>();
  // The conversation each instance was last seen on.
  const lastKeys = new Map<string, string>();
  const pumping = new Set<string>();
  // Keys held back by a Stop that has not been answered.
  const paused = new Map<string, number>();
  const waiters = new Map<string, (outcome: Outcome) => void>();
  let stops: number = 0;
  let version: number = 0;

  const get = (key: string): Box => boxes.get(key) ?? EMPTY;
  const find = (key: string, actionId: string): Outgoing | undefined => get(key).sent.find((each) => each.actionId === actionId);
  const finish = (actionId: string, outcome: Outcome): void => {
    const resolve = waiters.get(actionId);
    waiters.delete(actionId);
    resolve?.(outcome);
  };
  const set = (key: string, box: Box): void => {
    boxes.set(key, box);
    version += 1;
    // Whoever waits for a message hears once it is no longer on its way.
    for (const actionId of waiters.keys()) {
      const message: Outgoing | undefined = box.sent.find((each) => each.actionId === actionId);
      if (message === undefined || message.phase === "waiting" || message.phase === "sending" || message.doubt === "ask") continue;
      finish(actionId, { phase: message.phase, detail: message.detail });
    }
    for (const listener of listeners) listener();
  };
  const update = (key: string, actionId: string, change: Partial<Outgoing>): void => {
    const box: Box = get(key);
    set(key, { ...box, sent: box.sent.map((each) => (each.actionId === actionId ? { ...each, ...change } : each)) });
  };
  // `outcome`: what a removal means. Left out, the transcript has it.
  const drop = (key: string, actionId: string, outcome: Outcome = { phase: "sent" }): void => {
    const box: Box = get(key);
    if (!box.sent.some((each) => each.actionId === actionId)) return;
    finish(actionId, outcome);
    set(key, { ...box, sent: box.sent.filter((each) => each.actionId !== actionId) });
  };

  // Back to an editor: the text and images go in front of anything added since. May pass the image
  // limit: none is dropped, the composer keeps Send off until some are removed.
  const giveBack = (fromKey: string, toKey: string, message: Outgoing, conflict?: string): void => {
    drop(fromKey, message.actionId, { phase: "failed", detail: message.detail });
    const box: Box = get(toKey);
    set(toKey, {
      ...box,
      conflict: conflict ?? box.conflict,
      draft: [message.text, box.draft].filter(Boolean).join("\n"),
      files: [...message.files, ...box.files],
    });
  };

  const fail = (key: string, message: Outgoing, detail: string | undefined): void => {
    if (message.continuing) return drop(key, message.actionId, { phase: "failed", detail });
    update(key, message.actionId, { phase: "failed", detail, doubt: undefined, taking: undefined, eventId: undefined });
  };
  // Like the server's queue: it never skips one and never reorders.
  const failBehind = (key: string): void => {
    for (const message of get(key).sent) if (message.phase === "waiting") fail(key, message, BEHIND);
  };
  const settleStopped = (key: string): void => {
    if (paused.has(key)) return;
    for (const message of get(key).sent) {
      if (message.phase === "waiting" && message.stopped !== undefined) fail(key, message, STOPPED);
    }
  };
  // Elsewhere than the conversation on screen, a draft would be one nobody sees.
  const away = (message: Outgoing, key: string): boolean => (lastKeys.get(message.instanceId) ?? key) !== key;

  // Every receipt is applied here: the answer to a POST or a withdraw, a GET and the stream.
  const settle = (
    key: string,
    actionId: string,
    receipt: Pick<ConversationReceipt, "state" | "error" | "draft" | "eventId">,
    fromStream: boolean,
  ): void => {
    const message: Outgoing | undefined = find(key, actionId);
    if (message === undefined) return;
    const { state, eventId } = receipt;
    const detail: string | undefined = receipt.error?.message;
    if (state === "confirmed") {
      if (eventId !== undefined) used.add(eventId);
      // From the stream the event is already in the store. An answer can beat it: the row stays.
      if (fromStream || (eventId === undefined ? hidden(message) : message.eventId === eventId)) return drop(key, actionId);
      if (message.phase === "failed") return;
      return update(key, actionId, { phase: "sent", eventId, doubt: undefined, taking: undefined });
    }
    if (state === "withdrawn") {
      if (message.phase === "failed") return;
      if (message.continuing) return drop(key, actionId, { phase: "failed" });
      if (away(message, key)) return fail(key, message, "Taken back, not sent.");
      return giveBack(key, key, message);
    }
    if (state === "pending") return;
    const next: Outgoing["phase"] = state === "dispatched" ? "sent" : state;
    const forward: boolean =
      message.doubt !== undefined || RANK[next] > RANK[message.phase] || (next === "queued" && message.phase === "queued");
    if (!forward) return;
    // Something equal was in the transcript and MI no longer holds it: that was this one.
    if (hidden(message) && (next === "sent" || next === "uncertain")) return drop(key, actionId);
    if (next === "queued") return update(key, actionId, { phase: "queued", detail, doubt: undefined, eventId: undefined });
    if (next !== "failed") {
      return update(key, actionId, { phase: next, detail, doubt: undefined, taking: undefined });
    }
    const code: string | undefined = receipt.error?.code;
    // Refused after a /clear moved the tab: back to the box on screen. The old terminal's conflict stays behind.
    const follower: string | undefined = followers.get(actionId);
    if (follower !== undefined && !message.continuing) {
      followers.delete(actionId);
      return giveBack(key, follower, { ...message, detail });
    }
    // A choice of a panel never waits: it was for what was on screen then.
    if (message.phase === "sending" && !message.continuing && !panelChoice(message.text) && code !== undefined && PASSING.has(code)) {
      return update(key, actionId, { phase: "waiting", detail, eventId: undefined });
    }
    // MI no longer has the image: a new attempt uploads it again.
    if (code === "image-missing") update(key, actionId, { uploaded: undefined });
    if (code === "terminal-draft" && !away(message, key)) {
      const conflict: string | undefined = message.continuing ? undefined : receipt.draft?.revision;
      if (message.continuing) return drop(key, actionId, { phase: "failed", detail });
      // Never joined with what was typed since: "Replace" would send both. It keeps its own row.
      const box: Box = get(key);
      if (box.draft === "" && box.files.length === 0) return giveBack(key, key, { ...message, detail }, conflict);
    }
    fail(key, find(key, actionId)!, detail);
  };

  // One request at a time per conversation. Each turn picks one job from the current state, does its
  // one await and starts over, so nothing decided before an await is used to post after it.
  const pump = async (key: string): Promise<void> => {
    if (pumping.has(key)) return;
    pumping.add(key);
    let attempt: number = 0;
    const later = (): Promise<void> => pause(retryDelayMs(attempt++));
    try {
      for (;;) {
        const { sent } = get(key);
        const asked: Outgoing | undefined = sent.find((each) => each.doubt === "ask");
        const next: Outgoing | undefined = asked ?? sent.find((each) => each.phase === "waiting");
        const link: Link | undefined = next && links.get(next.instanceId);
        if (next === undefined || link === undefined) break;
        const { actionId, instanceId } = next;
        const { signal } = link.abort;
        if (asked !== undefined) {
          let answer: unknown;
          try {
            answer = await io.receipt(instanceId, actionId, signal);
          } catch (error) {
            if (!(error instanceof ApiError) || error.status !== 404) {
              if (!signal.aborted) await later();
              continue;
            }
            const row: Outgoing | undefined = find(key, actionId);
            if (row?.doubt !== "ask") continue;
            if (row.eventId !== undefined) drop(key, actionId);
            else update(key, actionId, { phase: "uncertain", doubt: "unknown", taking: undefined });
            continue;
          }
          if (find(key, actionId)?.doubt !== "ask") continue;
          const parsed = parseConversationReceipt(answer);
          if (!parsed.ok || parsed.value.state === "pending") await later();
          else settle(key, actionId, parsed.value, false);
          continue;
        }
        if (link.conversationKey !== key || paused.has(key)) break;
        if (next.files.length > 0 && next.uploaded === undefined) {
          let names: string[];
          try {
            names = await Promise.all(next.files.map((file) => io.upload(file, signal)));
          } catch (error) {
            const row: Outgoing | undefined = find(key, actionId);
            if (row?.phase !== "waiting") continue;
            // A proxy that cannot reach MI answers 502 or so: only MI's own refusal ends it.
            if (error instanceof ApiError && error.status < 500) {
              fail(key, row, "An image could not be uploaded.");
              failBehind(key);
            } else if (!signal.aborted) await later();
            continue;
          }
          if (find(key, actionId)?.phase === "waiting") update(key, actionId, { uploaded: names });
          continue;
        }
        update(key, actionId, { phase: "sending", since: newestAt(link.events), detail: undefined });
        const answer: unknown = await io
          .send(
            instanceId,
            {
              actionId,
              conversationKey: key,
              text: next.text,
              ...(next.uploaded !== undefined && { images: next.uploaded }),
              ...(next.replaceDraft !== undefined && { replaceDraft: next.replaceDraft }),
              ...(!next.continuing && { queue: true }),
            },
            signal,
          )
          .catch(() => undefined);
        const parsed = parseConversationReceipt(answer);
        const posted: boolean = find(key, actionId)?.phase === "sending";
        if (!parsed.ok) {
          if (posted) update(key, actionId, { phase: "uncertain", doubt: "ask" });
          continue;
        }
        settle(key, actionId, parsed.value, false);
        const row: Outgoing | undefined = find(key, actionId);
        if (row?.phase === "sending") update(key, actionId, { phase: "uncertain", doubt: "ask" });
        else if (row?.phase === "waiting") {
          settleStopped(key);
          await later();
        } else {
          attempt = 0;
          // Also when the stream said it first.
          if (parsed.value.state === "failed") failBehind(key);
        }
      }
    } finally {
      pumping.delete(key);
    }
  };

  const endPause = (key: string): void => {
    paused.delete(key);
    settleStopped(key);
    void pump(key);
  };

  return {
    get,
    // Changes with any box.
    version: (): number => version,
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

    // The instance's conversation while it is live, undefined while it is not.
    connection(instanceId: string, live?: { conversationKey: string; events: readonly ConversationEvent[] }): void {
      const current: Link | undefined = links.get(instanceId);
      if (live === undefined) {
        if (current === undefined) return;
        links.delete(instanceId);
        // A request hanging in a dead tunnel becomes a lost answer now.
        current.abort.abort();
        // A Stop that hangs there too must not hold back what is written meanwhile.
        for (const [key, box] of boxes) if (paused.has(key) && box.sent.some((each) => each.instanceId === instanceId)) endPause(key);
        // Its own conversation may have held nothing when Stop was pressed.
        if (paused.has(current.conversationKey)) endPause(current.conversationKey);
        return;
      }
      lastKeys.set(instanceId, live.conversationKey);
      if (current?.conversationKey === live.conversationKey) {
        current.events = live.events;
        return;
      }
      // Not aborted on a new conversation: the link is fine, and a /clear is answered after the move.
      links.set(instanceId, { ...live, abort: current?.abort ?? new AbortController() });
      // What MI held may have been typed or forgotten meanwhile, in any of its conversations.
      for (const [key, box] of boxes) {
        const mine: Outgoing[] = box.sent.filter((each) => each.instanceId === instanceId);
        if (mine.length === 0) continue;
        for (const message of mine) if (message.phase === "queued") update(key, message.actionId, { doubt: "ask" });
        void pump(key);
      }
    },

    // Empties the editor at once. Resolves when the message is no longer on its way.
    send(
      instanceId: string,
      key: string,
      written: Pick<Outgoing, "actionId" | "text" | "files" | "continuing" | "replaceDraft">,
    ): Promise<Outcome> {
      const box: Box = get(key);
      const outcome = new Promise<Outcome>((resolve) => waiters.set(written.actionId, resolve));
      const sent: Outgoing[] = [...box.sent, { ...written, instanceId, phase: "waiting" }];
      // Continue leaves the draft, its images and the conflict as they are.
      set(key, written.continuing ? { ...box, sent } : { draft: "", files: [], sent });
      void pump(key);
      return outcome;
    },

    // Every view of the instance hears every receipt: an id not held here is another one's.
    receipt(receipt: Pick<ConversationReceipt, "actionId" | "state" | "error" | "draft" | "eventId">): void {
      for (const [key, box] of boxes) {
        if (!box.sent.some((each) => each.actionId === receipt.actionId)) continue;
        settle(key, receipt.actionId, receipt, true);
        void pump(key);
      }
    },

    // Drops each message the transcript now has, one event each, unconfirmed ones last.
    reconcile(key: string, events: readonly ConversationEvent[]): void {
      const { sent } = get(key);
      if (sent.length === 0) return;
      const inOrder: Outgoing[] = [...sent].sort((a, b) => Number(a.phase === "uncertain") - Number(b.phase === "uncertain"));
      for (const message of inOrder) {
        const { actionId, text, since, files, phase, eventId, doubt, continuing } = message;
        // Claude writes a refused /resume line too: only its receipt says what it came to.
        if (phase === "waiting" || phase === "failed" || hidden(message) || parseCommand(text)?.name === "/resume") continue;
        if (eventId !== undefined) {
          if (events.some((event) => event.eventId === eventId)) drop(key, actionId);
          continue;
        }
        const match: ConversationEvent | undefined = events.find(
          (event) =>
            event.kind === "message" &&
            event.role === "user" &&
            event.agentId === undefined &&
            !used.has(event.eventId) &&
            sentText(event.text, files.length) === text.trim() &&
            (since === undefined || Date.parse(event.timestamp) > Date.parse(since)),
        );
        if (match === undefined) continue;
        used.add(match.eventId);
        // By text only, and the same can be typed in Terminal: its receipt decides.
        if (phase === "queued") {
          update(key, actionId, { eventId: match.eventId, doubt: "ask" });
          void pump(key);
        } else if (doubt === "ask" || (phase === "sending" && !continuing)) update(key, actionId, { eventId: match.eventId });
        else drop(key, actionId);
      }
    },

    // Gives the last held message back to the editor. Answers why nothing changed, if it did not.
    async recover(key: string): Promise<string | undefined> {
      const box: Box = get(key);
      const target: Outgoing | undefined = [...box.sent]
        .reverse()
        .find((each) => !each.continuing && !hidden(each) && ["waiting", "sending", "queued"].includes(each.phase));
      // One on its way can only be asked for once MI has answered.
      if (target === undefined || target.phase === "sending" || target.taking) return;
      if (box.files.length + target.files.length > MAX_IMAGES) return TOO_MANY;
      if (target.phase === "waiting") return void giveBack(key, key, target);
      const { actionId, instanceId } = target;
      const link: Link | undefined = links.get(instanceId);
      if (link === undefined) return "Reconnecting. MI still holds this message.";
      update(key, actionId, { taking: true });
      let answer: unknown;
      try {
        answer = await io.withdraw(instanceId, { actionId, conversationKey: key }, link.abort.signal);
      } catch {
        answer = undefined;
      }
      if (find(key, actionId) === undefined) return;
      const parsed = parseConversationReceipt(answer);
      if (!parsed.ok) {
        if (find(key, actionId)?.taking) update(key, actionId, { taking: undefined, doubt: "ask" });
        void pump(key);
        return;
      }
      update(key, actionId, { taking: undefined });
      settle(key, actionId, parsed.value, false);
      void pump(key);
      return ["dispatched", "confirmed", "pending"].includes(parsed.value.state)
        ? "It was already typed, so it stays in the conversation."
        : undefined;
    },

    // Edit, and Recover of one written for another conversation: only this browser changes.
    takeBack(fromKey: string, actionId: string, toKey: string): string | undefined {
      const message: Outgoing | undefined = find(fromKey, actionId);
      if (message === undefined) return;
      if (get(toKey).files.length + message.files.length > MAX_IMAGES) return TOO_MANY;
      giveBack(fromKey, toKey, message);
    },
    // A new id: the server keeps the failed one.
    retry(key: string, actionId: string): void {
      const message: Outgoing | undefined = find(key, actionId);
      if (message?.phase !== "failed") return;
      const { instanceId, text, files, uploaded } = message;
      const box: Box = get(key);
      set(key, {
        ...box,
        sent: [
          ...box.sent.filter((each) => each !== message),
          { actionId: newActionId(), instanceId, text, files, uploaded, phase: "waiting" },
        ],
      });
      void pump(key);
    },
    remove(key: string, actionId: string): void {
      drop(key, actionId, { phase: "failed" });
    },

    // At the press of Stop. Call the result with the answer: refused is the server saying nothing
    // was pressed. Anything less counts as stopped, since its queue ends before the key.
    stopping(key: string): (refused: boolean) => void {
      const stop: number = (stops += 1);
      paused.set(key, stop);
      for (const message of get(key).sent) {
        if ((message.phase === "waiting" || message.phase === "sending") && message.stopped === undefined) {
          update(key, message.actionId, { stopped: stop });
        }
      }
      return (refused) => {
        if (refused) {
          for (const message of get(key).sent) if (message.stopped === stop) update(key, message.actionId, { stopped: undefined });
        }
        if (paused.get(key) === stop) endPause(key);
      };
    },

    // Written for another conversation of the instance and still not in any transcript.
    stranded(instanceId: string, key: string): { conversationKey: string; message: Outgoing }[] {
      return [...boxes].flatMap(([conversationKey, box]) =>
        conversationKey === key
          ? []
          : box.sent
              .filter((each) => each.instanceId === instanceId && each.phase !== "sent" && !each.continuing)
              .map((message) => ({ conversationKey, message })),
      );
    },

    // Instances whose socket is needed with no view open: something can still move.
    pendingInstances(): string[] {
      const found = new Set<string>();
      for (const [key, box] of boxes) {
        for (const message of box.sent) {
          const movable: boolean = (message.phase === "waiting" || message.phase === "sending") && !away(message, key);
          if (movable || message.doubt === "ask") found.add(message.instanceId);
        }
      }
      return [...found];
    },
  };
}

export type Outbox = ReturnType<typeof createOutbox>;

export const conversationOutbox: Outbox = createOutbox({
  upload: async (file, signal) => (await api.uploadPastedImage(file, signal)).path.split("/").pop()!,
  send: (instanceId, body, signal) => api.sendConversationMessage(instanceId, body, signal),
  withdraw: (instanceId, body, signal) => api.withdrawConversationMessage(instanceId, body, signal),
  receipt: (instanceId, actionId, signal) => api.getConversationReceipt(instanceId, actionId, signal),
});

export function useOutbox(conversationKey: string): Box {
  // By the version too: the composer also lists what other conversations still hold.
  useSyncExternalStore(conversationOutbox.subscribe, conversationOutbox.version, conversationOutbox.version);
  return conversationOutbox.get(conversationKey);
}
