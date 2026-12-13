import { RETRY_MAX_DELAY_MS, SLOW_RETRY_MAX_DELAY_MS, retryDelayMs } from "./retry";

// Close code the server sends for the one condition that genuinely never comes back on its
// own: the instance was removed from the registry. instanceId is a uuid, so a deleted
// instance can never return under the same id - auto-retrying against it forever would just
// open a socket every 30s against something that by definition cannot exist again.
//
// 4005 (the instance's folder is missing) used to be fatal too, on the theory that a deleted/
// unmounted/renamed folder "never comes back without user action". That theory was wrong: the
// folder DOES come back the instant the user remounts the drive or undoes the rename, and
// until this changed, the client just sat there refusing to retry while the fix was one
// Finder action away. The current server (closeCodeForAttachError in server/src/attachErrors.ts)
// no longer sends 4005 at all - every pre-bridge failure, LocationMissingError included, comes
// through as plain 4006 now. It stays listed alongside 4006 below purely for
// forward/backward compatibility across a rolling restart of the dashboard itself (an older
// server binary briefly still emitting it against a newer client, or vice versa) - it must
// keep meaning "pre-bridge attach failure, slow retry" even if no currently-running server
// version actually produces it.
const FATAL_CLOSE_CODES = new Set<number>([4004]);

// Pre-bridge attach failure close codes (server/src/index.ts's closeCodeForAttachError, e.g.
// the pty spawn failing because macOS's system-wide pty pool is exhausted). Distinct from a
// plain drop because retrying at the normal 250ms-5s cadence would just hammer a resource
// that is under pressure from OUTSIDE this one connection; see attachStreak below. 4005 is
// included for the compatibility reason documented on FATAL_CLOSE_CODES above, even though no
// currently-running server version sends it.
const ATTACH_FAILURE_CLOSE_CODES = new Set<number>([4006, 4005]);

// The server discarded buffered pre-bridge input because it grew past its cap (see
// server/src/attachBuffer.ts). This is NOT an attach failure: the attach itself may well
// have succeeded moments later, so it must not feed the slow attachStreak backoff (doing
// so would penalize a user for typing a lot while the connection was still opening).
const INPUT_OVERFLOW_CLOSE_CODE = 4007;

const DEFAULT_FATAL_REASON = "This session cannot be restored.";
const DEFAULT_OVERFLOW_REASON = "Some input was discarded and could not be sent.";

export type ConnectionEvent =
  | { kind: "open" }
  | { kind: "bridgeReady" } // the server's first pong; the only valid proof the bridge is operational
  | { kind: "stable" } // the bridge has stayed up long enough to call the outage over
  | { kind: "wake" }
  | { kind: "manualReconnect" }
  | { kind: "close"; code: number; reason: string };

export interface ReconnectState {
  // Counts consecutive drops (server restart, network blip) after the immediate retry below.
  // Reset by "stable"/"wake"/"manualReconnect", never by "open" or "bridgeReady": a server can
  // answer and exit at once, over and over.
  normalAttempt: number;
  // The first drop of an outage retries at 0 ms. Re-armed by "stable" and "manualReconnect".
  immediateRetry: boolean;
  // Counts consecutive PRE-BRIDGE attach failures (close code 4006). Deliberately NOT
  // reset by "open", since the WebSocket handshake always completes before the server-side
  // attach can fail (see index.ts: handleUpgrade finishes before bridgeTerminal runs) - if
  // this reset on open, the backoff below would never grow past its first step. Only reset
  // by "bridgeReady" (real proof the attach succeeded), "wake", or "manualReconnect".
  attachStreak: number;
  // Set only while a FATAL close is the last thing that happened; cleared by "open" (a
  // fresh attempt is in flight) and "manualReconnect". Read directly by the caller to
  // decide whether to render the fatal/non-retrying state.
  fatalReason: string | null;
  // Set by an INPUT_OVERFLOW_CLOSE_CODE close; deliberately survives "open" (the retry the
  // overflow itself scheduled) so the user has a real chance to see it before it's replaced.
  // Only "bridgeReady" (proof the connection is actually usable again) or "manualReconnect"
  // clear it - clearing it on "open" would let a fast successive overflow erase the first
  // notice before it was ever rendered.
  transientNotice: string | null;
  // Why it is retrying, shown in the compact indicator. Replaced by every non-fatal close
  // (null when the close had no reason, and on a 4007, which has its own transientNotice);
  // also cleared by "bridgeReady" and "manualReconnect". Not by "open": the handshake
  // completes before the server's attach can fail.
  lastErrorReason: string | null;
}

export interface ReconnectEffect {
  // Milliseconds to wait before the next reconnect attempt, or null when no retry should
  // be scheduled (a fatal close, or a non-close event that doesn't itself trigger one).
  retryDelayMs: number | null;
}

export const INITIAL_RECONNECT_STATE: ReconnectState = {
  normalAttempt: 0,
  immediateRetry: true,
  attachStreak: 0,
  fatalReason: null,
  transientNotice: null,
  lastErrorReason: null,
};

const NO_EFFECT: ReconnectEffect = { retryDelayMs: null };

export function reduceConnection(
  state: ReconnectState,
  event: ConnectionEvent
): { state: ReconnectState; effect: ReconnectEffect } {
  switch (event.kind) {
    case "open":
      // A fresh handshake is in flight. No counter resets: this event fires before the server
      // has had any chance to prove (or fail) the attach - see attachStreak's own comment.
      return { state: { ...state, fatalReason: null }, effect: NO_EFFECT };

    case "bridgeReady":
      // Real proof the attach succeeded: its failure streak and messages are over.
      return {
        state: { ...state, attachStreak: 0, transientNotice: null, lastErrorReason: null },
        effect: NO_EFFECT,
      };

    case "stable":
      return { state: { ...state, normalAttempt: 0, immediateRetry: true }, effect: NO_EFFECT };

    case "wake":
      // Mirrors today's useWakeRetry: only the normal-drop counter resets, so coming back
      // to a foregrounded tab never inherits an accumulated normal-backoff delay. The
      // attach streak and transientNotice are left alone; a wake does not prove the
      // pending attach recovered.
      return { state: { ...state, normalAttempt: 0 }, effect: NO_EFFECT };

    case "manualReconnect":
      // An explicit user action always gets a clean slate on every axis.
      return { state: { ...INITIAL_RECONNECT_STATE }, effect: NO_EFFECT };

    case "close":
      return reduceClose(state, event.code, event.reason);
  }
}

function reduceClose(
  state: ReconnectState,
  code: number,
  reason: string
): { state: ReconnectState; effect: ReconnectEffect } {
  if (FATAL_CLOSE_CODES.has(code)) {
    return {
      state: { ...state, fatalReason: reason || DEFAULT_FATAL_REASON },
      effect: { retryDelayMs: null },
    };
  }

  if (ATTACH_FAILURE_CLOSE_CODES.has(code)) {
    const delayMs = retryDelayMs(state.attachStreak, SLOW_RETRY_MAX_DELAY_MS);
    return {
      state: {
        ...state,
        attachStreak: state.attachStreak + 1,
        fatalReason: null,
        lastErrorReason: reason || null,
      },
      effect: { retryDelayMs: delayMs },
    };
  }

  if (code === INPUT_OVERFLOW_CLOSE_CODE) {
    // Uses normalAttempt, not attachStreak: an overflow is not an attach failure (the
    // connection may have attached fine right up until the buffer overran), so it must not
    // push the user toward the 30s slow-retry ceiling just for having typed a lot.
    const delayMs = retryDelayMs(state.normalAttempt, RETRY_MAX_DELAY_MS);
    return {
      state: {
        ...state,
        normalAttempt: state.normalAttempt + 1,
        fatalReason: null,
        transientNotice: reason || DEFAULT_OVERFLOW_REASON,
        // An overflow is not an attach failure and has its own dedicated notice above; a
        // stale attach-failure message from an earlier 4006 must not keep showing alongside
        // it, which is exactly what would happen if this were left untouched like
        // transientNotice itself is on every other branch.
        lastErrorReason: null,
      },
      effect: { retryDelayMs: delayMs },
    };
  }

  // Everything else (4000, 1006, a server restart, and closes this client makes itself, whose
  // reason TerminalView.tsx passes in): one immediate retry, then normal backoff.
  // transientNotice, if any, is intentionally left untouched here too.
  const next: ReconnectState = { ...state, fatalReason: null, lastErrorReason: reason || null };
  if (state.immediateRetry) {
    return { state: { ...next, immediateRetry: false }, effect: { retryDelayMs: 0 } };
  }
  return {
    state: { ...next, normalAttempt: state.normalAttempt + 1 },
    effect: { retryDelayMs: retryDelayMs(state.normalAttempt, RETRY_MAX_DELAY_MS) },
  };
}
