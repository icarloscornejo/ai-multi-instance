// Pure rules for telling a live terminal socket from a dead one, for when to say so, and for the
// input typed meanwhile. Time is fed in as visible milliseconds, so a frozen or throttled timer
// never kills a healthy socket. TerminalView owns the socket and the interval.

export const CONNECT_LIMIT_MS = 8_000;
// Open but no pong yet: the server is still attaching (session lock, restart, spawn retries).
const ATTACH_LIMIT_MS = 25_000;
const HEARTBEAT_IDLE_MS = 10_000;
const HEARTBEAT_LIMIT_MS = 5_000;
const PROBE_LIMIT_MS = 1_500;
// Return events (visibilitychange, pageshow, focus, online) arrive together.
export const RETURN_COALESCE_MS = 500;
export const TICK_MS = 250;
export const TICK_STEP_CAP_MS = 500;

export type HealthAction = "ping" | "dead";

// The server answers every ping with one empty binary frame, in order, once it has attached, so a
// ping is identified by its ordinal. Before that it merges all pings into one (see
// server/src/attachBuffer.ts), so only the one sent on open is allowed until its pong arrives.
export class SocketHealth {
  private isOpen = false;
  private isValidated = false;
  private sent = 0;
  private pongs = 0;
  // Time spent in the current wait: connecting or attaching.
  private waitedMs = 0;
  private idleMs = 0;
  private heartbeat: { sequence: number; waitedMs: number } | null = null;
  private pendingProbe: { sequence: number; waitedMs: number } | null = null;
  private lastProbeAt: number | null = null;
  private hiddenSinceProbe = false;

  get validated(): boolean {
    return this.isValidated;
  }

  // Input may be sent.
  get unblocked(): boolean {
    return this.isValidated && this.pendingProbe === null;
  }

  // The caller sends the first ping itself.
  opened(): void {
    this.isOpen = true;
    this.waitedMs = 0;
  }

  // Any frame: a socket that delivers data is not dead, though only a pong answers a ping.
  frame(): void {
    this.idleMs = 0;
    if (this.heartbeat !== null) this.heartbeat.waitedMs = 0;
  }

  pong(): "validated" | "probeAnswered" | null {
    this.frame();
    if (!this.isValidated) {
      this.isValidated = true;
      return "validated";
    }
    this.pongs += 1;
    if (this.heartbeat !== null && this.pongs >= this.heartbeat.sequence) this.heartbeat = null;
    if (this.pendingProbe !== null && this.pongs >= this.pendingProbe.sequence) {
      this.pendingProbe = null;
      return "probeAnswered";
    }
    return null;
  }

  // True when the caller must send a ping to check the socket after a return.
  probe(now: number): boolean {
    if (!this.isValidated) return false;
    const recent: boolean = this.lastProbeAt !== null && now - this.lastProbeAt < RETURN_COALESCE_MS;
    if (!this.hiddenSinceProbe && (this.pendingProbe !== null || recent)) return false;
    this.hiddenSinceProbe = false;
    this.lastProbeAt = now;
    this.sent += 1;
    this.pendingProbe = { sequence: this.sent, waitedMs: 0 };
    this.heartbeat = null;
    return true;
  }

  // Input stays blocked: only the pong of a probe sent after the return unblocks it.
  hidden(): void {
    this.hiddenSinceProbe = true;
    // Time waited before the lock does not count against an outstanding ping.
    if (this.pendingProbe !== null) this.pendingProbe.waitedMs = 0;
    if (this.heartbeat !== null) this.heartbeat.waitedMs = 0;
  }

  tick(elapsedMs: number): HealthAction | null {
    const step: number = Math.min(elapsedMs, TICK_STEP_CAP_MS);
    if (!this.isValidated) {
      this.waitedMs += step;
      return this.waitedMs > (this.isOpen ? ATTACH_LIMIT_MS : CONNECT_LIMIT_MS) ? "dead" : null;
    }
    if (this.pendingProbe !== null) {
      this.pendingProbe.waitedMs += step;
      return this.pendingProbe.waitedMs > PROBE_LIMIT_MS ? "dead" : null;
    }
    if (this.heartbeat !== null) {
      this.heartbeat.waitedMs += step;
      return this.heartbeat.waitedMs > HEARTBEAT_LIMIT_MS ? "dead" : null;
    }
    this.idleMs += step;
    if (this.idleMs < HEARTBEAT_IDLE_MS) return null;
    this.idleMs = 0;
    this.sent += 1;
    this.heartbeat = { sequence: this.sent, waitedMs: 0 };
    return "ping";
  }
}

export type IndicatorLevel = "none" | "compact" | "overlay";

const COMPACT_AFTER_MS = 3_000;
const OVERLAY_AFTER_MS = 8_000;

export function indicatorLevel(waitingMs: number): IndicatorLevel {
  if (waitingMs >= OVERLAY_AFTER_MS) return "overlay";
  return waitingMs >= COMPACT_AFTER_MS ? "compact" : "none";
}

export const HELD_INPUT_TTL_MS = 5_000;
const HELD_INPUT_CAP = 4_096;
// Keys right after a drop belong to what was dropped: an Enter must not arrive alone.
const AFTER_DROP_MS = 1_000;

export type Offer = "send" | "held" | "discarded";

// Input typed while there is no usable bridge. It is dropped as a whole once its oldest key is too
// old: replaying only the newer half would run something the user did not type.
export class HeldInput {
  private entries: { data: string; at: number }[] = [];
  private discardUntil = 0;

  offer(data: string, unblocked: boolean, now: number): Offer {
    if (this.expire(now) || now < this.discardUntil) return "discarded";
    if (unblocked) return "send";
    const size: number = this.entries.reduce((total, entry) => total + entry.data.length, data.length);
    if (size > HELD_INPUT_CAP) {
      this.drop(now);
      return "discarded";
    }
    this.entries.push({ data, at: now });
    return "held";
  }

  // True when this call dropped what was held.
  expire(now: number): boolean {
    if (this.entries.length === 0 || now - this.entries[0].at < HELD_INPUT_TTL_MS) return false;
    this.drop(now);
    return true;
  }

  take(now: number): { data: string[]; dropped: boolean } {
    const dropped: boolean = this.expire(now);
    const data: string[] = this.entries.map((entry) => entry.data);
    this.entries = [];
    return { data, dropped };
  }

  // True when there was something to lose.
  clear(): boolean {
    const had: boolean = this.entries.length > 0;
    this.entries = [];
    return had;
  }

  private drop(now: number): void {
    this.entries = [];
    this.discardUntil = now + AFTER_DROP_MS;
  }
}
