import { describe, expect, it } from "vitest";
import { NO_REQUESTS, answered, dismissed, listed, sending, type CardState } from "./requestLifecycle";
import type { PendingRequest } from "./types";

const NOW = Date.parse("2026-03-02T12:00:00.000Z");
const request = (id: string, expiresIn = 120_000): PendingRequest => ({
  requestId: id,
  conversationKey: "k",
  toolName: "Bash",
  kind: "permission",
  detail: "npm test",
  allowable: true,
  always: [],
  cwd: "/work",
  expiresAt: new Date(NOW + expiresIn).toISOString(),
});

let poll = 0;
const seen = (state: CardState, found?: PendingRequest, now = NOW): CardState => listed(state, ++poll, found, now);
const pending = (found = request("a")): CardState => seen(NO_REQUESTS, found);
const phase = (state: CardState): string | undefined => state.card?.phase;

describe("a card", () => {
  it("is resolved when another client answered, and expired near its deadline", () => {
    expect(phase(seen(pending()))).toBe("resolved");
    expect(phase(seen(pending(request("a", 9_000))))).toBe("expired");
    // A tab that slept past the deadline.
    expect(phase(seen(pending(), undefined, NOW + 600_000))).toBe("expired");
  });

  it("ignores a reply older than the last one applied", () => {
    const early = ++poll;
    const closed = seen(pending());
    expect(listed(closed, early, request("a"), NOW)).toBe(closed);
  });

  it("comes back if a newer reply lists it again, and goes once dismissed", () => {
    const closed = seen(pending());
    expect(phase(seen(closed, request("a")))).toBe("pending");
    expect(seen(closed).card).toBe(closed.card);
    expect(dismissed(closed).card).toBeUndefined();
  });

  it("stays sent while its answer is on the way, and goes once it is no longer listed", () => {
    const sent = sending(pending());
    expect(phase(seen(sent, request("a")))).toBe("sent");
    expect(seen(answered(sent, "a", "dispatched")).card).toBeUndefined();
  });

  it("takes one answer only, however often it is pressed", () => {
    const sent = sending(pending());
    expect(sending(sent)).toBe(sent);
  });

  it("never re-opens a request that was sent or refused as closed", () => {
    const done = seen(answered(sending(pending()), "a", "dispatched"));
    expect(seen(done, request("a")).card).toBeUndefined();

    const refused = answered(sending(pending()), "a", "closed");
    expect(phase(refused)).toBe("resolved");
    expect(phase(seen(refused, request("a")))).toBe("resolved");
    expect(phase(seen(dismissed(refused), request("a")))).not.toBe("pending");
  });

  it("is answerable again when the answer did not get through", () => {
    expect(phase(answered(sending(pending()), "a", "failed"))).toBe("pending");
    // Gone from the list while the failing answer was on its way.
    const gone = seen(sending(pending()));
    expect(phase(seen(answered(gone, "a", "failed"), request("a")))).toBe("pending");
  });

  it("is not touched by the result of another request", () => {
    const other = seen(sending(pending()), request("b"));
    expect(answered(other, "a", "closed").card).toBe(other.card);
    expect(phase(other)).toBe("pending");
  });
});
