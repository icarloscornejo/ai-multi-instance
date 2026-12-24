import * as nodePty from "@lydell/node-pty";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { persistableSession, snapshotDirectory, type Snapshot } from "./liveStatus";
import type { WebSocket, RawData } from "ws";
import type { AttachBuffer } from "./attachBuffer";
import {
  AttachCancelledError,
  LocationMissingError,
  PtySpawnError,
  TooManyPtysError,
  describeError,
  isRetriableSpawnError,
  recordAttachFailure,
  shortErrorMessage,
  systemClock,
  truncateCloseReason,
  type SpawnAttemptDetail,
} from "./attachErrors";
import {
  clearAgentReadiness,
  isAgentReady,
  markAgentBooting,
  markAgentReady,
  onAgentReady,
} from "./agentReadiness";
import {
  LAUNCH_COMMAND_ENV_NAME,
  READY_CHANNEL_ENV_NAME,
  buildLaunchCommand,
  buildLoaderInvocation,
  buildReadyChannelName,
  buildShellOnlyReadyCommand,
} from "./launch";
import { computeMaxLivePtys, getPtmxMax } from "./ptyCapacity";
import { pathExists } from "./paths";
import { sessionDataPath } from "./sessionData";
import { withSessionLock } from "./sessionLock";
import { loadState } from "./store";
import {
  TmuxError,
  createSession,
  disableTmuxMouseAndAltScreen,
  getSessionPresence,
  isDuplicateSessionError,
  isSessionInitIncomplete,
  killSession,
  markSessionInitComplete,
  markSessionLaunching,
  sendCommandToSession,
  setSessionEnvironment,
  waitForChannelSignal,
} from "./tmux";
import type { InstanceRecord } from "./types";

// Re-exported so existing importers of terminal.ts (index.ts) don't need to know these moved
// to attachErrors.ts, which had to be dependency-free (see its header comment) for testing.
export { AttachCancelledError, LocationMissingError, PtySpawnError, TooManyPtysError };

interface ClientControlMessage {
  type: "input" | "resize" | "ping";
  data?: string;
  cols?: number;
  rows?: number;
}

// Answers the client's application-level liveness ping (see the heartbeat in TerminalView.tsx)
// with a single empty binary frame. Binary, not text: the client's onmessage only treats
// string frames as terminal output (see terminal.ts's counterpart), so a binary pong is
// silently invisible to the pty stream instead of needing its own message-type parsing there.
const PONG_FRAME = new Uint8Array(0);

// Tells the client the agent (or shell) is now up - see agentReadiness.ts and
// watchForAgentReady below. A single non-empty byte, distinguished from PONG_FRAME by the
// client checking Blob.size (0 vs 1) rather than reading either frame's actual content.
const AGENT_READY_FRAME = new Uint8Array([1]);

// How long to wait for instance-loader.sh's "tmux wait-for -S" before giving up and revealing
// the terminal anyway (see markAgentReady's call site in watchForAgentReady) - a silent or
// crashed launch must not hide the terminal forever.
const AGENT_READY_WAIT_TIMEOUT_MS = 20_000;
// Not an estimate of when the agent paints (the client decides that itself, see
// hasVisibleText/onWriteParsed in TerminalView.tsx) - purely an ordering cushion. The pane's
// pre-launch bytes (instance-loader.sh's own `clear`) travel through the attach's own pty
// stream, while this ready frame travels through tmux's wait-for channel plus this sleep;
// without some cushion here, a client fast enough could see the ready frame before the
// `clear` reaches it and read the agent's OLD prompt as "already painted".
const AGENT_READY_GRACE_MS = 400;

interface InitialSize {
  cols: number;
  rows: number;
}

const FALLBACK_COLS = 120;
const FALLBACK_ROWS = 32;

// macOS caps ptys at kern.tty.ptmx_max - a SYSTEM-WIDE limit (511 by default), confirmed
// against Apple's own XNU source (bsd/kern/tty_ptmx.c) while chasing this exact bug down:
// every attach that failed with the opaque "posix_spawnp failed." traced back to this pool
// being exhausted machine-wide, not to anything wrong with this process. This gate only ever
// sees THIS process's own pty count - it cannot see pressure from other terminals/processes on
// the machine - so it is deliberately derived from the system's actual ptmx_max (see
// ptyCapacity.ts's computeMaxLivePtys) rather than a fixed constant that would either waste
// headroom (if ptmx_max is later raised) or starve every other terminal app on the machine (the
// previous fixed 480 left only 31 ptys of margin below the 511 default - which is exactly the
// scenario that emptied the pool in the first place). Computed once, at module load - see
// ptyCapacity.ts's own comment on why reading ptmx_max here (a one-time sysctl call at process
// startup, long before the first attach) is fine even though spawning a process to diagnose a
// LIVE spawn failure would not be.
//
// This remains the ONLY gate that actually rejects an attach for pty-capacity reasons. The
// system-wide pty count (ptyCapacity.ts's countSystemDynamicPtys) is informational only, never
// a second gate: it measurably overcounts under normal churn (a pty's /dev node is reclaimed
// when its OWNING PROCESS exits, not when the pty is destroyed - see that module's own
// comment), so treating it as authoritative would reject perfectly good attaches. It exists
// solely to enrich the diagnostic detail when THIS gate fires, or when a spawn genuinely fails
// (see buildFailureDetail in index.ts).
const MAX_LIVE_PTYS = computeMaxLivePtys(getPtmxMax());
let livePtyCount = 0;

// Read-only outside this module: exposed for index.ts's diagnostic detail (see
// buildFailureDetail there), never as a second admission gate - see MAX_LIVE_PTYS's comment.
export function getLivePtyCount(): number {
  return livePtyCount;
}

// node-pty's IPty type only declares kill(), which sends SIGHUP but leaves the pty's
// master file descriptor open (see UnixTerminal.prototype.kill vs .destroy in
// unixTerminal.js). Only destroy() closes that fd before signaling the shell, so calling
// kill() here was the source of a slow pty fd leak that eventually exhausted
// kern.tty.ptmx_max. destroy() exists on the runtime UnixTerminal instance but isn't part
// of the public IPty interface, hence the cast. Idempotent and safe to call more than
// once per process (double-release from both the race guard and the close handler).
function releasePty(attachProcess: nodePty.IPty): void {
  if ((attachProcess as { _released?: boolean })._released === true) {
    return;
  }
  (attachProcess as { _released?: boolean })._released = true;
  livePtyCount -= 1;
  const destroyable = attachProcess as unknown as { destroy?: () => void };
  if (typeof destroyable.destroy === "function") {
    destroyable.destroy();
  } else {
    attachProcess.kill();
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// A single failure must cost one terminal, never the whole process. Closing a socket is
// itself capable of throwing (see truncateCloseReason's header comment: an untruncated,
// multi-byte reason used to make ws's close() throw a RangeError from inside the very catch
// block meant to handle the original failure), so this is the LAST line of defense and must
// not itself be able to escalate: try close(), and only if that throws, fall back to
// terminate() (which drops the TCP connection immediately, no close handshake, but cannot
// itself reject on an oversized reason since it takes none). Any exception from terminate()
// is swallowed - there is nothing further this function can do about a socket that won't even
// tear down cleanly, and letting that exception escape would defeat the entire point.
export function closeSocketSafely(socket: WebSocket, code: number, reason: string): void {
  const truncatedReason = truncateCloseReason(reason);
  try {
    if (socket.readyState === socket.OPEN || socket.readyState === socket.CONNECTING) {
      socket.close(code, truncatedReason);
    }
  } catch {
    try {
      socket.terminate();
    } catch {
      // Nothing more this process can do about a socket that won't even terminate cleanly;
      // swallowing here is what keeps a broken socket from becoming a process crash.
    }
  }
}

// The one teardown routine every post-bridge failure path (onData, the pty's own "error"
// listener, a malformed control message) funnels through. releasePty is already idempotent
// (see its _released flag above), which is what lets this run safely alongside the "close"
// listener registered right after spawn (bridgeTerminal, below) without ever double-
// decrementing livePtyCount - that count gates MAX_LIVE_PTYS admission, so a drift there would
// be silent and cumulative for the rest of the process's life. releasePty's own destroy()/
// kill() call is wrapped too: this function must be able to absorb a failure in EITHER half
// (pty teardown or socket close) and still attempt the other.
//
// Always logs, throttled through the same recordAttachFailure used for pre-bridge failures
// (attachErrors.ts) - a post-bridge failure being contained (instead of crashing the process)
// must not also mean it becomes invisible. Without this, `npm run dev`'s own terminal would
// show nothing at all for a resize exploit, a broken pipe, or a pty stream error: the user
// would just see a tab quietly reconnect with no way to tell what happened or fix it later.
//
// Takes `unknown`, not a pre-extracted string: every caller below used to convert to
// `.message` before calling this, which threw away code/errno/stack before this function ever
// saw the error - the exact loss this whole diagnostic effort exists to stop. The two
// representations this derives are DELIBERATELY separate and neither depends on the other
// succeeding (see describeError/shortErrorMessage's header comment in attachErrors.ts):
// shortErrorMessage feeds both the visible part of the log line and the WebSocket close
// reason (same as before - this function is not the place that decides to widen what a
// client sees), while describeError's richer detail goes to console only, via
// recordAttachFailure's lazy buildDetail.
function teardownAttach(socket: WebSocket, attachProcess: nodePty.IPty, instanceId: string, code: number, rawError: unknown): void {
  const shortMessage = shortErrorMessage(rawError);
  const failureMessage = recordAttachFailure(instanceId, shortMessage, systemClock, () => describeError(rawError));
  if (failureMessage !== null) {
    console.error(`[server] ${failureMessage}`);
  }
  try {
    releasePty(attachProcess);
  } catch {
    // A pty that won't tear down cleanly must not block closing the socket below - the user
    // still needs to see the terminal go away and reconnect, even if this process is left
    // with a wedged child process (a much smaller problem than a full server crash).
  }
  closeSocketSafely(socket, code, shortMessage);
}

// Post-bridge failures (a pty stream error, a throw while handling a client message) are not
// pre-bridge ATTACH failures - the attach already succeeded once - so they deliberately do not
// reuse 4006/closeCodeForAttachError (that would wrongly feed the client's slow attachStreak
// backoff for something that isn't a repeated attach failure; see reconnectPolicy.ts). 1011 is
// the WebSocket spec's own "server encountered an unexpected condition" code, which falls
// through reconnectPolicy's normal-drop branch: the client reconnects at its ordinary cadence
// and re-runs the full attach pipeline from scratch, same as any other drop.
const POST_BRIDGE_FAILURE_CLOSE_CODE = 1011;

// Shared by the initial-size query string (index.ts) and every live "resize" message
// (handleMessage below) so a client cannot bypass the guard by only exploiting one of the two
// paths - both used to be validated separately (and the initial-size path had no upper bound
// at all). Positive finite integers alone are not enough: axis-only bounds still let through
// a geometry whose PRODUCT is enormous (e.g. one huge axis and one merely-large one), which
// can still blow up tmux's own grid allocation and redraw cost. MAX_AXIS and MAX_CELLS are
// both generous relative to any real xterm.js viewport (a 4K display at a tiny font is still
// only in the low hundreds of columns/rows) while remaining far short of what would let a
// single malicious/buggy resize message meaningfully stress the server.
const MAX_TERMINAL_AXIS = 2_000;
const MAX_TERMINAL_CELLS = 300_000;

export function validateTerminalSize(cols: unknown, rows: unknown): InitialSize | null {
  if (
    typeof cols !== "number" ||
    typeof rows !== "number" ||
    !Number.isInteger(cols) ||
    !Number.isInteger(rows) ||
    cols <= 0 ||
    rows <= 0 ||
    cols > MAX_TERMINAL_AXIS ||
    rows > MAX_TERMINAL_AXIS ||
    cols * rows > MAX_TERMINAL_CELLS
  ) {
    return null;
  }
  return { cols, rows };
}

// Most spikes in pty pressure (another terminal closing, an unrelated agent process
// exiting) clear within a second or two; retrying the spawn itself inside the same attach
// absorbs that transient case invisibly instead of surfacing a failure the client would
// have to notice and retry on its own. ~2.6s total ceiling across 4 attempts.
export const SPAWN_RETRY_DELAYS_MS: readonly number[] = [300, 800, 1500];

// Wraps a single pty spawn attempt with retry-on-resource-pressure. `spawnAttempt` is called
// synchronously (node-pty's spawn throws synchronously rather than rejecting a promise) and
// may be called more than once. `isStillWanted` is checked before each retry's sleep - not
// before the first attempt, since the caller is expected to have already checked this right
// before calling spawnWithRetry - so a socket that closed while this was sleeping doesn't
// waste a pty attaching for a client that is already gone.
export async function spawnWithRetry(
  spawnAttempt: () => nodePty.IPty,
  isStillWanted: () => boolean,
  delaysMs: readonly number[] = SPAWN_RETRY_DELAYS_MS
): Promise<nodePty.IPty> {
  const maxAttempts = delaysMs.length + 1;
  let lastError: Error | null = null;
  // Every failed attempt's own outcome, not just the last one - see SpawnAttemptDetail's
  // header comment in attachErrors.ts for why the decisive signal is often in an EARLIER
  // attempt (e.g. attempt 1 carries a real errno, attempt 4 is the opaque posix_spawnp
  // message), which discarding down to only the last error throws away.
  const attemptDetails: SpawnAttemptDetail[] = [];

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const attemptStartedAt = Date.now();
    try {
      return spawnAttempt();
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      const errnoError = lastError as NodeJS.ErrnoException;
      attemptDetails.push({
        attemptIndex: attempt,
        durationMs: Date.now() - attemptStartedAt,
        name: lastError.name,
        message: lastError.message,
        code: errnoError.code,
        errno: errnoError.errno,
        syscall: errnoError.syscall,
      });
      if (!isRetriableSpawnError(lastError)) {
        // Not the diagnosed signature (e.g. tmux missing from PATH, a bad cwd): a real
        // configuration/programming problem retrying can never fix. Propagate immediately,
        // unwrapped, instead of silently retrying (and hiding) it for several seconds.
        throw lastError;
      }
      if (attempt === maxAttempts) {
        break;
      }
      if (!isStillWanted()) {
        throw new AttachCancelledError("Attach cancelled while waiting to retry pty spawn");
      }
      await sleep(delaysMs[attempt - 1]);
    }
  }

  throw new PtySpawnError(lastError?.message ?? "pty spawn failed", maxAttempts, attemptDetails);
}

// Guards concurrent attaches for the SAME tmux session (multiple browser tabs on one
// instance, or a client retrying while a previous attempt is still mid-init) from racing
// each other through session creation. Keyed by tmuxSession, not instance id, since that's
// what tmux itself keys on. Set synchronously (no `await` between the map lookup and the
// `.set` call below) so two calls arriving back-to-back can never both see it empty: Node's
// single-threaded event loop only lets one of them run until it yields at an `await`, and by
// then the second caller already finds the first's promise in the map.
const sessionInitInFlight = new Map<string, Promise<void>>();

// The whole "create session, launch the provider" sequence is treated as ONE unit for two
// separate reasons:
//
// 1. Cancellation: createSession (tmux.ts, chained new-session + marker set, then 3 more tmux
//    calls) and the sendCommandToSession that launches the provider (2 more tmux calls) are
//    several tmux invocations spread across two functions. If a cancellation check ran
//    between them, a socket closing mid-sequence would leave a tmux session that exists
//    (getSessionPresence would report it "present") but was never handed a provider. So: no
//    cancellation check anywhere inside this function, only before calling it and after it
//    returns (see bridgeTerminal below). The init-incomplete marker (tmux.ts) is what makes
//    this survivable even so: a session left in that state reads as "confirmed incomplete"
//    to the next ensureSessionReady call instead of being silently accepted forever - see
//    that function below for the full mechanism and its history.
//
// 2. A per-command timeout (see DEFAULT_TMUX_TIMEOUT_MS in tmux.ts) can ALSO fire mid-
//    sequence, with the exact same half-initialized consequence, even with no cancellation
//    involved at all: killing tmux's own client process on timeout does not undo commands
//    the tmux SERVER already applied (new-session already ran; only the later provider
//    launch timed out). The catch below cleans that up, but ONLY when it is provably safe:
//
//    - never once the launch command may have been delivered (`launchMayHaveBeenApplied`).
//      setSessionEnvironment calls (the real launch command, and the ready-channel name -
//      see agentReadiness.ts) run first and are not gated by the flag: a failure there means
//      nothing was launched, so it falls through to the same cleanup as markSessionLaunching
//      failing below. The flag is set synchronously right before sendCommandToSession in
//      EITHER branch (the loader invocation for a real agent, or the trivial "clear;
//      wait-for" for shellOnly) - both send the pane's command and Enter as two separate tmux
//      calls; a timeout on either kills the client, not whatever is now running in the pane.
//      Any failure from the send onward preserves.
//    - never when the error is `duplicate session` - positive proof this call did not create
//      the session, so it is not ours to kill.
//
//    watchForAgentReady is started (fire-and-forget, never awaited here) right before each
//    branch's sendCommandToSession, not after: if the send itself throws with the session
//    preserved, the watcher is already running independently on tmux's own wait-for channel
//    and will still resolve the instance's readiness via its own timeout, instead of leaving
//    it stuck at "booting" with nothing but the client's own fallback timeout to save it.
//
//    The marker is the complementary guard for the case where THIS process dies before the
//    catch runs: "created" -> a future attach recreates; "launching" -> a future attach
//    preserves. See tmux.ts's isSessionInitIncomplete.
//
//    Residual race, deliberately not closed here: a timeout on new-session itself is
//    ambiguous (applied or not), so with two dashboard PROCESSES one could still kill a
//    session the other just created, via an error that isn't "duplicate session". Closing
//    that needs an ownership token set atomically with new-session and a server-side
//    check-and-kill; out of scope (high complexity, requires concurrent dashboards).
//
// Exported and parameterised with `onSessionCreated` because POST /api/instances (routes.ts)
// needs to run the EXACT same guarded sequence, with one extra step wedged in: it persists
// the instance record right after the session exists and BEFORE the provider launch, so a
// launch that half-applies can never leave a live agent in a session with no instance record
// pointing at it. The attach path (initializeSession below) passes no hook.
// `onProgress` (POST /api/instances passes it, the attach path does not) is fired around the
// two visible sub-steps for a streaming progress log. It is deliberately the weakest possible
// hook: synchronous, never awaited, wrapped so a throwing implementation is swallowed here.
// Nothing about the guarded sequence, its error handling, or `launchMayHaveBeenApplied`
// depends on it - with the callback absent or broken, this function does the exact same tmux
// calls and reaches the exact same outcome.
type SessionProgressStep = "create-session" | "launch-agent";

// Fire-and-forget: waits on the tmux "wait-for" channel this launch minted (see
// buildReadyChannelName), then marks the instance ready after a short fixed grace period (see
// AGENT_READY_GRACE_MS). Never throws and never blocks its caller - started BEFORE
// sendCommandToSession, not after, so a failure sending the launch command (the session may
// still be preserved, see initializeInstanceSession's catch below) does not leave this
// instance stuck at "booting" with nothing left to resolve it besides the client's own
// fallback timeout.
function watchForAgentReady(instance: InstanceRecord, channelName: string): void {
  void (async () => {
    const signaled = await waitForChannelSignal(channelName, AGENT_READY_WAIT_TIMEOUT_MS);
    if (signaled) {
      await sleep(AGENT_READY_GRACE_MS);
    }
    markAgentReady(instance.id, channelName);
  })();
}

// The saved session id is written when a browser looks at an instance, which may never happen to a
// child: its own snapshot is newer.
async function resumeSessionFor(instance: InstanceRecord): Promise<string | undefined> {
  const saved: string | undefined = instance.sessionId ?? undefined;
  if (instance.parentId === undefined) return saved;
  let snapshot: Snapshot;
  try {
    snapshot = JSON.parse(await readFile(path.join(snapshotDirectory(), `${instance.id}.json`), "utf8")) as Snapshot;
  } catch {
    return saved;
  }
  return persistableSession(instance, snapshot, { kind: "none" })?.sessionId ?? saved;
}

export async function initializeInstanceSession(
  instance: InstanceRecord,
  onSessionCreated?: () => Promise<void>,
  onProgress?: (step: SessionProgressStep, phase: "start" | "done") => void,
  // Orchestrator credentials; the persist hook then runs late, so a failed env set saves nothing.
  extraEnvironment?: Record<string, string>
): Promise<void> {
  const reportProgress = (step: SessionProgressStep, phase: "start" | "done"): void => {
    try {
      onProgress?.(step, phase);
    } catch {
      // A progress sink failure must never interrupt initialization - see the note above.
    }
  };
  if (extraEnvironment !== undefined && instance.shellOnly === true) {
    // The late persist only exists on the agent launch path; a shell would never be saved.
    throw new Error("A shell-only session cannot carry orchestrator credentials");
  }
  let launchMayHaveBeenApplied = false;
  try {
    reportProgress("create-session", "start");
    await createSession(instance.tmuxSession, instance.locationPath, { MI_SESSION_DATA: sessionDataPath(instance.id) });
    reportProgress("create-session", "done");
    if (extraEnvironment !== undefined) {
      for (const [name, value] of Object.entries(extraEnvironment)) {
        try {
          await setSessionEnvironment(instance.tmuxSession, name, value);
        } catch {
          // A tmux failure can echo the command line, which holds the value.
          throw new Error(`Could not set ${name} in the session`);
        }
      }
    }
    if (extraEnvironment === undefined) {
      await onSessionCreated?.();
    }
    const channelName: string = buildReadyChannelName(instance);
    await setSessionEnvironment(instance.tmuxSession, READY_CHANNEL_ENV_NAME, channelName);
    markAgentBooting(instance.id, channelName);
    if (instance.shellOnly !== true) {
      reportProgress("launch-agent", "start");
      // The real launch command (flags, --settings JSON, resume fallback) goes through the
      // session's own environment rather than being typed into the pane, so the pane only ever
      // shows the short loader invocation below - see buildLoaderInvocation's header comment.
      await setSessionEnvironment(
        instance.tmuxSession,
        LAUNCH_COMMAND_ENV_NAME,
        buildLaunchCommand(instance, { resumeSessionId: await resumeSessionFor(instance) })
      );
      await markSessionLaunching(instance.tmuxSession);
      if (extraEnvironment !== undefined) await onSessionCreated?.();
      launchMayHaveBeenApplied = true;
      // Started before sendCommandToSession, not after - see watchForAgentReady's own comment.
      watchForAgentReady(instance, channelName);
      await sendCommandToSession(instance.tmuxSession, buildLoaderInvocation());
      reportProgress("launch-agent", "done");
    } else {
      launchMayHaveBeenApplied = true;
      watchForAgentReady(instance, channelName);
      await sendCommandToSession(instance.tmuxSession, buildShellOnlyReadyCommand(channelName));
    }
    await markSessionInitComplete(instance.tmuxSession);
  } catch (error) {
    if (!launchMayHaveBeenApplied && !isDuplicateSessionError(error)) {
      // This instance's session never ends up existing, so there is nothing left for the
      // watcher above to usefully wait 20s for - dropping it now lets a future WS attach for
      // this instance id (if any) default to isAgentReady's "untracked -> ready" behavior
      // immediately instead of appearing to still be booting.
      clearAgentReadiness(instance.id);
      try {
        await killSession(instance.tmuxSession);
      } catch {
        // Best-effort: if the session never actually got created (e.g. the very first
        // tmux call itself failed/timed out before "new-session" ran), this just fails
        // harmlessly and there is nothing to clean up.
      }
    }
    throw error;
  }
}

async function initializeSession(instance: InstanceRecord): Promise<void> {
  await initializeInstanceSession(instance);
}

// Ensures the instance's tmux session exists and is fully initialized - joining an already
// in-flight attempt for the same session instead of racing it (see sessionInitInFlight
// above). This function's shape is the result of getting it wrong twice, in two opposite and
// both destructive directions, so both are recorded here rather than left to be
// rediscovered:
//
//   1. First attempt: an in-memory "poisoned" set that killed-then-recreated a session once
//      cleanup failed. Rejected because tmux's own kill-session REJECTS when the target
//      session doesn't exist, and getSessionPresence collapsing a timeout into the same
//      state as "gone" meant a session that was merely stalled - not actually missing -
//      could get stuck failing forever on the kill step, a permanently dead terminal.
//
//   2. Second attempt: a "ready" marker set only once init completed, treating any session
//      alive WITHOUT that marker as incomplete and recreating it. Rejected because every
//      session that already existed before this marker was introduced has no marker at
//      all - the very first attach after deploying that version would have destroyed every
//      live session on the machine, agents and scrollback included. The README promises
//      the opposite twice over (sessions and their output survive dashboard restarts).
//
// The design that survived: the marker (tmux.ts's SESSION_INIT_MARKER_OPTION) proves
// INCOMPLETENESS, never readiness, and only a "created" reading (this process made it, no
// launch attempted yet) counts as proof it is safe to recreate. A "launching" session (a
// provider launch that may have been applied - a live agent could be in it), a legacy "1"
// session, a session with no marker, a failed marker read, and an already-complete session
// are all preserved untouched. The invariant this exists to protect: destroying a session
// must require positive evidence it was left incomplete BEFORE any launch, never the mere
// absence of evidence it's fine. See tmux.ts's isSessionInitIncomplete/getSessionPresence.
export async function ensureSessionReady(instance: InstanceRecord): Promise<void> {
  const existing = sessionInitInFlight.get(instance.tmuxSession);
  if (existing !== undefined) {
    return existing;
  }

  // The actual work runs inside withSessionLock (sessionLock.ts), not just the single-flight
  // map above - those are two different things. sessionInitInFlight only DEDUPLICATES
  // concurrent attaches for the SAME session onto one shared execution; it does nothing for a
  // DELETE (routes.ts) running concurrently, since DELETE never populates or checks this map.
  // withSessionLock is what actually orders this against DELETE: both acquire the SAME lock
  // for this tmuxSession, so whichever arrives first runs to completion before the other's
  // body starts - closing the race where DELETE kills the session and, before it removes the
  // registry entry, this recreates it (a fresh orphan through a different path than the one
  // DELETE's own catch{} used to leak through).
  const readyPromise = withSessionLock(instance.tmuxSession, async () => {
    const presence = await getSessionPresence(instance.tmuxSession);

    if (presence === "unknown") {
      // A timeout or a wedged tmux server is not proof the session is gone - it might be
      // perfectly healthy. Surface this as a normal recoverable attach failure (the caller,
      // bridgeTerminal, already treats any thrown error here that way) so the client retries
      // instead of this function risking a destructive decision on ambiguous information.
      throw new TmuxError("Could not confirm the tmux session's state; retrying automatically.");
    }

    if (presence === "absent") {
      // Re-check the registry from inside the lock, not the `instance` argument (a snapshot
      // taken before this lock was acquired, possibly stale): a DELETE that just ran under
      // this same lock, for this same session, may have removed the record in the meantime.
      // Recreating a session for an instance that is being deleted would resurrect exactly
      // the "live session, no registry entry" state this whole locking scheme exists to
      // prevent - just with the roles reversed.
      const currentState = await loadState();
      const stillRegistered = currentState.instances.some((candidate) => candidate.id === instance.id);
      if (!stillRegistered) {
        throw new Error(`Instance ${instance.id} was deleted while its session was being prepared.`);
      }
      await initializeSession(instance);
      return;
    }

    // presence === "present" from here on.
    const initState = await isSessionInitIncomplete(instance.tmuxSession);
    if (initState !== "confirmed-incomplete") {
      // "not-confirmed-incomplete" (legacy session, legacy "1" marker, already-complete
      // session, unreadable marker) OR "confirmed-launching" (a provider launch that may
      // already be running an agent): preserve as-is. Only a "created" marker - set by this
      // version, before any launch - authorizes recreation. Migrate sessions that were alive
      // before native scroll existed; set-option is idempotent, no cost in repeating it.
      await disableTmuxMouseAndAltScreen(instance.tmuxSession);
      return;
    }

    // Confirmed incomplete: this exact process created this session and never got as far as
    // attempting the provider launch - the marker reading "created" is positive proof no user
    // work could exist in it yet. Safe to recreate from scratch.
    await killSession(instance.tmuxSession).catch(() => {
      // Best-effort: if the session already vanished on its own between the presence check
      // above and here, there is nothing left to clean up.
    });
    await initializeSession(instance);
  });

  sessionInitInFlight.set(instance.tmuxSession, readyPromise);
  try {
    await readyPromise;
  } finally {
    sessionInitInFlight.delete(instance.tmuxSession);
  }
}

export async function bridgeTerminal(
  socket: WebSocket,
  instance: InstanceRecord,
  initialSize: InitialSize | null,
  attachBuffer: AttachBuffer,
  stopBuffering: () => void
): Promise<void> {
  // Locations are validated at instance-creation time (see routes.ts) but never again;
  // a folder deleted, unmounted, or renamed afterward otherwise surfaces as a raw
  // tmux/pty spawn failure instead of a message that explains what actually happened.
  if (!(await pathExists(instance.locationPath))) {
    throw new LocationMissingError(`Folder no longer exists: ${instance.locationPath}`);
  }

  const isStillWanted = (): boolean => socket.readyState === socket.OPEN;

  // Checkpoint before the non-interruptible unit (see initializeSession's comment for why
  // there is no checkpoint inside it): a socket that already closed while we were awaiting
  // pathExists above gets out now instead of paying for a tmux session nobody will use.
  if (!isStillWanted()) {
    throw new AttachCancelledError("Attach cancelled before session initialization");
  }

  await ensureSessionReady(instance);

  // Checkpoint after the non-interruptible unit: the session is now guaranteed either
  // freshly created-with-provider or already alive, so it's safe for the next attach
  // (this retry, or someone else's) to find it ready regardless of what we do next.
  if (!isStillWanted()) {
    throw new AttachCancelledError("Attach cancelled after session initialization");
  }

  if (livePtyCount >= MAX_LIVE_PTYS) {
    throw new TooManyPtysError(
      "Too many open terminals on the server right now; retrying automatically as capacity frees up."
    );
  }

  const attachProcess = await spawnWithRetry(
    () =>
      nodePty.spawn("tmux", ["attach-session", "-t", instance.tmuxSession], {
        name: "xterm-256color",
        cols: initialSize?.cols ?? FALLBACK_COLS,
        rows: initialSize?.rows ?? FALLBACK_ROWS,
        cwd: instance.locationPath,
        env: process.env as Record<string, string>,
      }),
    isStillWanted
  );
  livePtyCount += 1;

  // Registered immediately, with no await in between: if the WS already closed while we
  // were awaiting ensureSessionReady/spawnWithRetry above, this still catches it
  // and releases the pty instead of leaking it. Re-registered as a no-op-safe handler
  // below once the rest of the bridge is wired up (releasePty is idempotent).
  socket.on("close", () => releasePty(attachProcess));

  if (socket.readyState !== socket.OPEN) {
    releasePty(attachProcess);
    return;
  }

  // Tells the client's HTML boot overlay (see TerminalView.tsx) whether it can reveal the
  // terminal right away or has to keep waiting - immediately if the instance is already
  // ready (or was never tracked at all: an old instance, a server restart), otherwise once
  // watchForAgentReady (above, in initializeInstanceSession) resolves it. socket.send can
  // throw (a broken pipe, a race with close); caught per-listener so it never takes down the
  // notification to any OTHER socket still waiting on the same instance, and the listener is
  // always removed via `finally` either way.
  if (isAgentReady(instance.id)) {
    try {
      socket.send(AGENT_READY_FRAME);
    } catch {
      // Same reasoning as the teardownAttach-guarded sends further down: a send failing
      // here costs nothing beyond this one frame, the client's own fallback timeout covers it.
    }
  } else {
    const unsubscribeFromAgentReady = onAgentReady(instance.id, () => {
      try {
        if (socket.readyState === socket.OPEN) {
          socket.send(AGENT_READY_FRAME);
        }
      } catch {
        // A broken socket must not stop this instance's OTHER waiting sockets from
        // being notified - see teardownAttach's header comment for the same principle.
      } finally {
        unsubscribeFromAgentReady();
      }
    });
    socket.on("close", unsubscribeFromAgentReady);
  }

  // node-pty rethrows any stream error that isn't EAGAIN/EIO UNLESS the consumer has
  // registered its own "error" listener (see unixTerminal.js: `if
  // (this.listeners('error').length < 2) { throw err; }` - node-pty's own internal listener
  // is always the first, so ours has to exist for that check to pass). IPty's public type
  // only declares onData/onExit, not a raw "error" event, but Terminal.prototype.on/listeners
  // (terminal.js) delegate directly to the underlying socket's EventEmitter for any event
  // other than "close", which is exactly the listener count node-pty's own check inspects -
  // hence the cast. Without this, a pty stream error after a perfectly successful attach
  // could still throw as an uncaught exception from inside an EventEmitter callback and take
  // the whole server down with it - this listener existing at all, regardless of what it
  // does, is what prevents that.
  (attachProcess as unknown as { on: (event: "error", listener: (error: Error) => void) => void }).on(
    "error",
    (error: Error) => {
      teardownAttach(socket, attachProcess, instance.id, POST_BRIDGE_FAILURE_CLOSE_CODE, error);
    }
  );

  attachProcess.onData((outputChunk: string) => {
    try {
      if (socket.readyState === socket.OPEN) {
        socket.send(outputChunk);
      }
    } catch (error) {
      // socket.send() throwing (a broken pipe, a send after a race with close) must cost
      // only this terminal - see teardownAttach's header comment.
      teardownAttach(socket, attachProcess, instance.id, POST_BRIDGE_FAILURE_CLOSE_CODE, error);
    }
  });

  // If the pty dies (kill-session from outside, tmux crash), the client must be notified
  attachProcess.onExit(() => {
    if (socket.readyState === socket.OPEN) {
      closeSocketSafely(socket, 4001, "tmux session ended");
    }
  });

  const handleMessage = (rawMessage: RawData): void => {
    try {
      let controlMessage: ClientControlMessage;
      try {
        controlMessage = JSON.parse(rawMessage.toString()) as ClientControlMessage;
      } catch {
        return;
      }
      if (controlMessage.type === "input" && typeof controlMessage.data === "string") {
        attachProcess.write(controlMessage.data);
      } else if (controlMessage.type === "resize") {
        // Shared with the initial-size query string in index.ts (see validateTerminalSize's
        // header comment for why): this is the guard that used to accept `Infinity` (typeof
        // Infinity === "number" and Infinity > 0 both pass a naive check) and hand it
        // straight to node-pty's resize(), which throws explicitly for infinite dimensions -
        // an exception any connected tab could trigger on demand, previously uncontained.
        const validatedSize = validateTerminalSize(controlMessage.cols, controlMessage.rows);
        if (validatedSize !== null) {
          attachProcess.resize(validatedSize.cols, validatedSize.rows);
        }
      } else if (controlMessage.type === "ping" && socket.readyState === socket.OPEN) {
        socket.send(PONG_FRAME);
      }
    } catch (error) {
      // Catch-all for the whole handler: a throw from attachProcess.write/resize or
      // socket.send here is a WebSocket "message" EventEmitter callback, so an uncaught
      // exception here would otherwise crash the entire process, not just this terminal.
      teardownAttach(socket, attachProcess, instance.id, POST_BRIDGE_FAILURE_CLOSE_CODE, error);
    }
  };

  // The client may send its first "resize" (and even type, and its immediate onopen ping -
  // see TerminalView.tsx) while we are still awaiting ensureSessionReady/spawnWithRetry
  // above; those messages were captured by attachBuffer via the synchronous buffer set up
  // by our caller (see index.ts). stopBuffering() detaches that buffer's listener and, with
  // no await in between, we drain it in order before hooking into live messages - there is
  // no window where a message can be lost. That immediate ping being replayed here as an
  // ordinary "ping" control message is exactly what produces the pong the client is waiting
  // for to mark the bridge ready (see TerminalView.tsx's onopen/onmessage).
  stopBuffering();
  for (const bufferedMessage of attachBuffer.drain()) {
    handleMessage(bufferedMessage);
  }
  socket.on("message", handleMessage);
  // Pty release on socket close is already wired up right after spawn, above, so the
  // tmux session itself stays alive with its output; nothing further to register here.
}
