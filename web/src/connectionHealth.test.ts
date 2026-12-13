import { describe, expect, it } from "vitest";
import { HeldInput, SocketHealth, indicatorLevel, type HealthAction } from "./connectionHealth";

// Runs the visible clock in 250 ms ticks and returns what it asked for, with the time of each action.
function run(health: SocketHealth, totalMs: number): [number, HealthAction][] {
  const actions: [number, HealthAction][] = [];
  for (let at = 250; at <= totalMs; at += 250) {
    const action: HealthAction | null = health.tick(250);
    if (action !== null) actions.push([at, action]);
  }
  return actions;
}

function validated(): SocketHealth {
  const health = new SocketHealth();
  health.opened();
  health.pong();
  return health;
}

describe("SocketHealth", () => {
  it("gives a connection attempt 8 s", () => {
    expect(run(new SocketHealth(), 9_000)[0]).toEqual([8_250, "dead"]);
  });

  it("gives a slow attach 25 s and pings nothing meanwhile", () => {
    const health = new SocketHealth();
    health.opened();
    expect(health.probe(0)).toBe(false);
    expect(run(health, 25_000)).toEqual([]);
    expect(run(health, 500)[0]).toEqual([250, "dead"]);
  });

  it("pings after 10 s idle and declares death 5 s after an unanswered ping, never for silence alone", () => {
    const health = validated();
    expect(run(health, 15_000)).toEqual([[10_000, "ping"]]);
    expect(run(health, 500)[0]).toEqual([250, "dead"]);
  });

  it("keeps a socket that answers its heartbeat", () => {
    const health = validated();
    run(health, 10_000);
    health.frame();
    health.pong();
    expect(run(health, 9_750)).toEqual([]);
  });

  it("does not count time a frozen timer skipped", () => {
    const health = validated();
    run(health, 10_000);
    expect(health.tick(600_000)).toBeNull();
  });

  it("blocks during a probe and unblocks on its own pong only", () => {
    const health = validated();
    run(health, 10_000); // heartbeat ping 1, unanswered
    expect(health.probe(10_000)).toBe(true); // ping 2
    expect(health.unblocked).toBe(false);
    expect(health.pong()).toBeNull(); // the old heartbeat's pong
    expect(health.unblocked).toBe(false);
    expect(health.pong()).toBe("probeAnswered");
    expect(health.unblocked).toBe(true);
  });

  it("replaces a mute socket 1.5 s after the probe, even while output keeps arriving", () => {
    const health = validated();
    health.probe(0);
    const actions: (HealthAction | null)[] = [];
    for (let step = 0; step < 7; step++) {
      health.frame();
      actions.push(health.tick(250));
    }
    expect(actions.slice(0, 6)).toEqual([null, null, null, null, null, null]);
    expect(actions[6]).toBe("dead");
  });

  it("sends one probe for several return events, and a new one after another hide, still blocked", () => {
    const health = validated();
    expect(health.probe(0)).toBe(true);
    expect(health.probe(10)).toBe(false);
    health.hidden();
    expect(health.unblocked).toBe(false);
    expect(health.probe(20)).toBe(true);
    health.pong();
    expect(health.unblocked).toBe(false);
    health.pong();
    expect(health.unblocked).toBe(true);
    expect(health.probe(30)).toBe(false);
    expect(health.probe(600)).toBe(true);
  });
});

describe("indicatorLevel", () => {
  it("shows nothing for 3 s, then the compact indicator, then the overlay at 8 s", () => {
    expect([0, 2_750, 3_000, 7_750, 8_000].map(indicatorLevel)).toEqual(["none", "none", "compact", "compact", "overlay"]);
  });
});

describe("HeldInput", () => {
  it("sends straight through when unblocked", () => {
    expect(new HeldInput().offer("a", true, 0)).toBe("send");
  });

  it("holds input and hands it out once, in order", () => {
    const held = new HeldInput();
    expect(held.offer("a", false, 0)).toBe("held");
    held.offer("b", false, 100);
    expect(held.take(200)).toEqual({ data: ["a", "b"], dropped: false });
    expect(held.take(200)).toEqual({ data: [], dropped: false });
  });

  it("drops the whole batch once its oldest key is too old, even before any tick", () => {
    const held = new HeldInput();
    held.offer("rm x", false, 0);
    held.offer("\r", false, 4_900);
    expect(held.take(5_100)).toEqual({ data: [], dropped: true });
  });

  it("reports the drop from the tick and discards a key that follows within 1 s", () => {
    const held = new HeldInput();
    held.offer("echo", false, 0);
    expect(held.expire(4_900)).toBe(false);
    expect(held.expire(5_100)).toBe(true);
    expect(held.offer("\r", true, 5_900)).toBe("discarded");
    expect(held.offer("y", false, 6_200)).toBe("held");
    expect(held.offer("z", true, 6_300)).toBe("send");
  });

  it("drops a batch that outgrows its cap", () => {
    const held = new HeldInput();
    held.offer("a".repeat(4_000), false, 0);
    expect(held.offer("b".repeat(200), false, 10)).toBe("discarded");
    expect(held.take(20)).toEqual({ data: [], dropped: false });
  });
});
