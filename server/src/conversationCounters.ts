// Local failure counters of the conversation view. Only a category and a fixed code ever get in:
// never a path, a message or anything read from a transcript.
export type FailureCategory = "resolver" | "parser" | "stream" | "auth" | "capability";

const LOG_EVERY_MS = 60_000;

export interface ConversationCounters {
  count: (category: FailureCategory, code: string) => void;
  snapshot: () => Record<FailureCategory, Record<string, number>>;
}

export function createConversationCounters(
  now: () => number = Date.now,
  log: (line: string) => void = console.log
): ConversationCounters {
  const totals: Record<FailureCategory, Record<string, number>> = { resolver: {}, parser: {}, stream: {}, auth: {}, capability: {} };
  const logged = new Map<string, { atMs: number; held: number }>();
  return {
    count(category, code) {
      totals[category][code] = (totals[category][code] ?? 0) + 1;
      const key = `${category} ${code}`;
      const last = logged.get(key);
      if (last !== undefined && now() - last.atMs < LOG_EVERY_MS) {
        last.held += 1;
        return;
      }
      logged.set(key, { atMs: now(), held: 0 });
      log(`[server] conversation failure: ${key}${last !== undefined && last.held > 0 ? ` (${last.held} more since the last line)` : ""}`);
    },
    snapshot: () => structuredClone(totals),
  };
}

export const conversationCounters: ConversationCounters = createConversationCounters();
