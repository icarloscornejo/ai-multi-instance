import { describe, expect, it } from "vitest";
import {
  beginAnswer,
  canAnswer,
  externalCost,
  literalText,
  lockEntry,
  markTyped,
  newestEvents,
  questionKey,
  releaseAnswer,
  safeLink,
  typedStillValid,
  updatedAgo,
} from "./externalData";
import type { LiveStatus, SessionData, SessionQuestion } from "./types";

const QUESTION: SessionQuestion = { text: "Keep it?", options: [{ label: "Yes", text: "yes" }] };
const data = (extra: Partial<SessionData> = {}): SessionData => ({
  snapshot: { question: QUESTION },
  stale: false,
  updatedAt: null,
  ...extra,
});
const live = (sessionCostUsd: number): LiveStatus => ({ available: true, sessionCostUsd });

describe("literalText", () => {
  it("turns every control character, DEL and C1 included, into a space and adds no Enter", () => {
    expect(literalText("a\r\nb\tc\u001b[31m\u007f\u009bd")).toBe("a  b c [31m  d");
  });
});

describe("canAnswer", () => {
  const key = questionKey(QUESTION) as string;

  it("allows only a fresh, waiting session with the same question", () => {
    expect(canAnswer(key, data(), "waiting")).toBe(true);
    const reordered = { options: [{ text: "yes", label: "Yes" }], text: "Keep it?" };
    expect(canAnswer(key, data({ snapshot: { question: reordered } }), "waiting")).toBe(true);
  });

  it("refuses when stale, not waiting, changed or gone", () => {
    expect(canAnswer(key, data({ stale: true }), "waiting")).toBe(false);
    expect(canAnswer(key, {} as SessionData, "waiting")).toBe(false);
    expect(canAnswer(key, data(), "working")).toBe(false);
    expect(canAnswer(key, data(), undefined)).toBe(false);
    expect(canAnswer(key, data({ snapshot: { question: { text: "Other?" } } }), "waiting")).toBe(false);
    expect(canAnswer(key, data({ snapshot: {} }), "waiting")).toBe(false);
  });
});

describe("answer lock", () => {
  it("refuses a second answer and ignores a foreign token", () => {
    const token = beginAnswer("lock-1", "k");
    expect(token).not.toBeNull();
    expect(beginAnswer("lock-1", "k")).toBeNull();
    releaseAnswer("lock-1", (token as number) + 1);
    markTyped("lock-1", token as number);
    expect(lockEntry("lock-1")).toMatchObject({ key: "k", status: "typed" });
    releaseAnswer("lock-1", token as number);
    expect(lockEntry("lock-1")).toBeUndefined();
  });

  it("keeps the typed lock until a fresh change or the session moves on", () => {
    const key = questionKey(QUESTION) as string;
    expect(typedStillValid(key, data(), "waiting")).toBe(true);
    expect(typedStillValid(key, data(), undefined)).toBe(true);
    expect(typedStillValid(key, data({ stale: true, snapshot: {} }), "waiting")).toBe(true);
    expect(typedStillValid(key, undefined, "waiting")).toBe(true);
    expect(typedStillValid(key, data({ snapshot: {} }), "waiting")).toBe(false);
    expect(typedStillValid(key, data(), "working")).toBe(false);
    expect(typedStillValid(key, data(), "idle")).toBe(false);
  });
});

describe("external cost", () => {
  it("shows it apart only when it differs from the native cost, never a sum", () => {
    expect(externalCost(live(1.234), { cost: 1.231 })).toBeNull();
    expect(externalCost(live(1.23), { cost: 1.24 })).toBe("$1.24");
    expect(externalCost(live(0), { cost: 3 })).toBe("$3.00");
    expect(externalCost(undefined, { cost: 0 })).toBe("$0.00");
    expect(externalCost(live(1), {})).toBeNull();
  });
});

describe("links, events and age", () => {
  it("allows only http and https links", () => {
    expect(safeLink("https://example.com/a")).toBe("https://example.com/a");
    for (const url of ["javascript:alert(1)", "data:text/html,x", "file:///etc", "/relative", "http://", undefined]) {
      expect(safeLink(url)).toBeNull();
    }
  });

  it("keeps the eight newest events and words the age in minutes", () => {
    const events = Array.from({ length: 10 }, (_, time) => ({ time, text: String(time) }));
    expect(newestEvents(events).map((event) => event.time)).toEqual([9, 8, 7, 6, 5, 4, 3, 2]);
    const now: number = Date.parse("2026-03-02T12:00:00Z");
    expect(updatedAgo("2026-03-02T11:55:00Z", now)).toBe("Updated 5 min ago");
    expect(updatedAgo("2026-03-02T11:59:40Z", now)).toBe("Updated 0 min ago");
  });
});
