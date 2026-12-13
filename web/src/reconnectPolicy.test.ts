import { describe, expect, it } from "vitest";
import { RETRY_MAX_DELAY_MS, SLOW_RETRY_MAX_DELAY_MS } from "./retry";
import { INITIAL_RECONNECT_STATE, reduceConnection, type ReconnectState } from "./reconnectPolicy";

function closeEvent(code: number, reason = "") {
  return { kind: "close" as const, code, reason };
}

describe("reduceConnection", () => {
  // The regression this whole module exists for: TerminalView.tsx's onopen used to reset
  // the ONLY retry counter directly, and since the WebSocket handshake always completes
  // before a pre-bridge attach failure closes it (index.ts's handleUpgrade finishes before
  // bridgeTerminal runs), every 4006 cycle looked like open->close(4006)->open->close(4006)
  // and the backoff computed from a counter freshly reset to 0 every time never grew past
  // 250ms. This test fails against that old behavior and passes only once "open" is wired
  // to leave attachStreak alone.
  it("grows the attach-failure backoff across repeated open -> close(4006) cycles, up to the 30s cap", () => {
    let state: ReconnectState = INITIAL_RECONNECT_STATE;
    const observedDelays: (number | null)[] = [];
    for (let cycle = 0; cycle < 9; cycle += 1) {
      ({ state } = reduceConnection(state, { kind: "open" }));
      const result = reduceConnection(state, closeEvent(4006, "posix_spawnp failed."));
      state = result.state;
      observedDelays.push(result.effect.retryDelayMs);
    }
    expect(observedDelays).toEqual([250, 500, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
    expect(state.attachStreak).toBe(9);
  });

  it("resets the attach streak back to 250ms once bridgeReady fires in between", () => {
    let state: ReconnectState = INITIAL_RECONNECT_STATE;
    // Build up a streak first
    for (let i = 0; i < 4; i += 1) {
      ({ state } = reduceConnection(state, { kind: "open" }));
      ({ state } = reduceConnection(state, closeEvent(4006)));
    }
    expect(state.attachStreak).toBeGreaterThan(0);

    ({ state } = reduceConnection(state, { kind: "open" }));
    ({ state } = reduceConnection(state, { kind: "bridgeReady" }));
    expect(state.attachStreak).toBe(0);
    expect(state.normalAttempt).toBe(0);

    const nextFailure = reduceConnection(state, closeEvent(4006));
    expect(nextFailure.effect.retryDelayMs).toBe(250);
  });

  it("wake resets only the normal backoff, not the attach streak", () => {
    let state: ReconnectState = INITIAL_RECONNECT_STATE;
    ({ state } = reduceConnection(state, { kind: "open" }));
    ({ state } = reduceConnection(state, closeEvent(4006)));
    ({ state } = reduceConnection(state, { kind: "open" }));
    ({ state } = reduceConnection(state, closeEvent(4000))); // the immediate retry
    ({ state } = reduceConnection(state, closeEvent(4000))); // a backed off drop
    expect(state.attachStreak).toBe(1);
    expect(state.normalAttempt).toBe(1);

    ({ state } = reduceConnection(state, { kind: "wake" }));
    expect(state.normalAttempt).toBe(0);
    expect(state.attachStreak).toBe(1);
  });

  it("manualReconnect resets both counters and clears fatal/transient state", () => {
    let state: ReconnectState = INITIAL_RECONNECT_STATE;
    ({ state } = reduceConnection(state, closeEvent(4006)));
    ({ state } = reduceConnection(state, closeEvent(4007, "overflow")));
    expect(state.attachStreak).toBe(1);
    expect(state.transientNotice).not.toBeNull();

    ({ state } = reduceConnection(state, { kind: "manualReconnect" }));
    expect(state).toEqual(INITIAL_RECONNECT_STATE);
  });

  it("4004 sets a fatal reason and schedules no retry (a deleted instance's uuid never returns)", () => {
    const result = reduceConnection(INITIAL_RECONNECT_STATE, closeEvent(4004, "Unknown instance"));
    expect(result.effect.retryDelayMs).toBeNull();
    expect(result.state.fatalReason).toBe("Unknown instance");
  });

  // 4005 (missing folder) used to be fatal too, on the assumption a deleted/unmounted/renamed
  // folder never comes back. That assumption was wrong: remounting the drive or undoing the
  // rename fixes it with zero client-side action. The current server never actually sends
  // 4005 anymore (see reconnectPolicy.ts's FATAL_CLOSE_CODES comment), but the client still
  // treats it exactly like 4006 - the slow attach-streak backoff, not fatal - for
  // compatibility across a rolling restart.
  it("4005 retries via the slow attach-streak backoff instead of being fatal", () => {
    const result = reduceConnection(INITIAL_RECONNECT_STATE, closeEvent(4005, "Folder no longer exists"));
    expect(result.effect.retryDelayMs).toBe(250);
    expect(result.state.fatalReason).toBeNull();
    expect(result.state.attachStreak).toBe(1);
  });

  it("a fatal reason is cleared once a fresh attempt opens", () => {
    const { state: afterFatal } = reduceConnection(INITIAL_RECONNECT_STATE, closeEvent(4004, "Unknown instance"));
    expect(afterFatal.fatalReason).not.toBeNull();
    const { state: afterOpen } = reduceConnection(afterFatal, { kind: "open" });
    expect(afterOpen.fatalReason).toBeNull();
  });

  it("4000 and an unlabeled close use the normal 5s cap, not the 30s slow cap", () => {
    let state: ReconnectState = INITIAL_RECONNECT_STATE;
    for (let i = 0; i < 10; i += 1) {
      const result = reduceConnection(state, closeEvent(4000));
      state = result.state;
      expect(result.effect.retryDelayMs).toBeLessThanOrEqual(RETRY_MAX_DELAY_MS);
    }
    const unlabeled = reduceConnection(INITIAL_RECONNECT_STATE, closeEvent(1006));
    expect(unlabeled.effect.retryDelayMs).toBeLessThanOrEqual(RETRY_MAX_DELAY_MS);
  });

  it("4007 (input overflow) uses the normal backoff, not the attach streak", () => {
    let state: ReconnectState = INITIAL_RECONNECT_STATE;
    const result = reduceConnection(state, closeEvent(4007, "Some input was discarded."));
    state = result.state;
    expect(result.effect.retryDelayMs).toBeLessThanOrEqual(RETRY_MAX_DELAY_MS);
    expect(state.attachStreak).toBe(0);
    expect(state.normalAttempt).toBe(1);
    expect(state.transientNotice).toBe("Some input was discarded.");
  });

  it("transientNotice from a 4007 survives a subsequent open and a subsequent 4006 close, only bridgeReady clears it", () => {
    let state: ReconnectState = INITIAL_RECONNECT_STATE;
    ({ state } = reduceConnection(state, closeEvent(4007, "dropped input")));
    expect(state.transientNotice).toBe("dropped input");

    ({ state } = reduceConnection(state, { kind: "open" }));
    expect(state.transientNotice).toBe("dropped input");

    ({ state } = reduceConnection(state, closeEvent(4006)));
    expect(state.transientNotice).toBe("dropped input");

    ({ state } = reduceConnection(state, { kind: "bridgeReady" }));
    expect(state.transientNotice).toBeNull();
  });

  it("interleaving 4006 and 4007 advances each counter independently without cross-contamination", () => {
    let state: ReconnectState = INITIAL_RECONNECT_STATE;
    const attachDelay1 = reduceConnection(state, closeEvent(4006)).effect.retryDelayMs;
    ({ state } = reduceConnection(state, closeEvent(4006)));
    const overflowDelay1 = reduceConnection(state, closeEvent(4007)).effect.retryDelayMs;
    ({ state } = reduceConnection(state, closeEvent(4007)));
    const attachDelay2 = reduceConnection(state, closeEvent(4006)).effect.retryDelayMs;

    expect(attachDelay1).toBe(250); // attachStreak was 0
    expect(overflowDelay1).toBe(250); // normalAttempt was 0, independent of attachStreak=1
    expect(attachDelay2).toBe(500); // attachStreak was 1, unaffected by the 4007 in between
  });

  describe("immediate retry", () => {
    // One bridge that came up and dropped before being stable, per cycle.
    function cycle(state: ReconnectState): { state: ReconnectState; delayMs: number | null } {
      ({ state } = reduceConnection(state, { kind: "open" }));
      ({ state } = reduceConnection(state, { kind: "bridgeReady" }));
      const result = reduceConnection(state, closeEvent(1006));
      return { state: result.state, delayMs: result.effect.retryDelayMs };
    }

    it("retries at 0 ms once, then backs off while no bridge stays up", () => {
      let state: ReconnectState = INITIAL_RECONNECT_STATE;
      const delays: (number | null)[] = [];
      for (let index = 0; index < 3; index += 1) {
        const step = cycle(state);
        state = step.state;
        delays.push(step.delayMs);
      }
      expect(delays).toEqual([0, 250, 500]);
    });

    it("is re-armed by a stable bridge", () => {
      let state: ReconnectState = cycle(cycle(INITIAL_RECONNECT_STATE).state).state;
      ({ state } = reduceConnection(state, { kind: "stable" }));
      expect(cycle(state).delayMs).toBe(0);
    });
  });

  describe("lastErrorReason", () => {
    it("is set from a 4006 close's reason", () => {
      const { state } = reduceConnection(INITIAL_RECONNECT_STATE, closeEvent(4006, "posix_spawnp failed."));
      expect(state.lastErrorReason).toBe("posix_spawnp failed.");
    });

    it("is set from an uncategorized close's reason too (e.g. a locally-forced close)", () => {
      const { state } = reduceConnection(INITIAL_RECONNECT_STATE, closeEvent(1006, "Connection went silent."));
      expect(state.lastErrorReason).toBe("Connection went silent.");
    });

    // The critical timing property: the handshake ("open") always completes before the
    // server's attach can fail, so clearing lastErrorReason on "open" would erase the message
    // right as the user is about to read it - the exact same hazard attachStreak's own
    // comment documents.
    it("survives a subsequent 'open' event", () => {
      let state = reduceConnection(INITIAL_RECONNECT_STATE, closeEvent(4006, "attach failed")).state;
      ({ state } = reduceConnection(state, { kind: "open" }));
      expect(state.lastErrorReason).toBe("attach failed");
    });

    it("is cleared only by bridgeReady or manualReconnect, not by open", () => {
      let state = reduceConnection(INITIAL_RECONNECT_STATE, closeEvent(4006, "attach failed")).state;
      ({ state } = reduceConnection(state, { kind: "open" }));
      expect(state.lastErrorReason).not.toBeNull();
      ({ state } = reduceConnection(state, { kind: "bridgeReady" }));
      expect(state.lastErrorReason).toBeNull();
    });

    it("a reason-less close leaves no message, so the indicator falls back to its own text", () => {
      let state = reduceConnection(INITIAL_RECONNECT_STATE, closeEvent(4006, "posix_spawnp failed.")).state;
      ({ state } = reduceConnection(state, closeEvent(1006, "")));
      expect(state.lastErrorReason).toBeNull();
    });

    // C2: precedence between a stale attach-failure message and a fresh, unrelated 4007
    // notice - the two must never show at once (see reduceClose's 4007 branch).
    it("a 4007 (input overflow) clears a previous lastErrorReason instead of leaving it stale", () => {
      let state = reduceConnection(INITIAL_RECONNECT_STATE, closeEvent(4006, "attach failed")).state;
      expect(state.lastErrorReason).toBe("attach failed");
      ({ state } = reduceConnection(state, closeEvent(4007, "some input was dropped")));
      expect(state.lastErrorReason).toBeNull();
      expect(state.transientNotice).toBe("some input was dropped");
    });

    it("manualReconnect clears lastErrorReason along with everything else", () => {
      let state = reduceConnection(INITIAL_RECONNECT_STATE, closeEvent(4006, "attach failed")).state;
      ({ state } = reduceConnection(state, { kind: "manualReconnect" }));
      expect(state.lastErrorReason).toBeNull();
    });

    it("wake does not touch lastErrorReason - a wake is not proof the pending attach recovered", () => {
      let state = reduceConnection(INITIAL_RECONNECT_STATE, closeEvent(4006, "attach failed")).state;
      ({ state } = reduceConnection(state, { kind: "wake" }));
      expect(state.lastErrorReason).toBe("attach failed");
    });
  });
});
