import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal, type ITheme } from "@xterm/xterm";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { api } from "../api";
import { precedes, visibleFocusables } from "../focus";
import { useIsMobile } from "../hooks/useIsMobile";
import {
  CONNECT_LIMIT_MS,
  HeldInput,
  RETURN_COALESCE_MS,
  SocketHealth,
  TICK_MS,
  TICK_STEP_CAP_MS,
  indicatorLevel,
  type IndicatorLevel,
} from "../connectionHealth";
import { logConnection } from "../connectionLog";
import { useWakeRetry } from "../hooks/useWakeRetry";
import { FONT_SIZE_CHANGE_EVENT, getHostFontSize, setHostFontSize, type FontSizeChange, type ZoomScope } from "../hostPrefs";
import { PROVIDER_OPTIONS } from "../providerOptions";
import { INITIAL_RECONNECT_STATE, reduceConnection, type ReconnectState } from "../reconnectPolicy";
import {
  hasVisibleText,
  isBackgroundLoss,
  isDomRendererPath,
  recordWebglLoss,
  releaseWebglContexts,
  shouldHoldWebgl,
} from "../terminalPaint";
import { decodeOsc52Payload } from "../osc52";
import { pickPastedImage } from "../pastedImage";
import { btnGhost } from "../ui";
import { RetryRing } from "./RetryRing";
import { copyText } from "./Sidebar";
import type { Instance } from "../types";
import type { Theme } from "../theme";

export interface TerminalViewHandle {
  // Sends, or holds while the terminal is reconnecting. False when neither happened; with
  // "confirmed" nothing is ever held, so true means it was sent.
  sendInput: (data: string, options?: { confirmed: boolean }) => boolean;
  // Only once the terminal is on screen: a hidden one cannot take the keyboard.
  focus: () => void;
}

// Instances the server closed for good (4004), for the life of the page: opening Settings and
// coming back remounts every terminal, and none of those may try again.
const fatalInstances = new Map<string, string>();
// Sequences xterm writes by itself (focus and mouse reports). Nobody typed them, so they are never
// held or reported as not sent.
const TERMINAL_REPORT = /^\x1b\[(?:[IO]$|<|M)/;
// A bridge that stays up this long ends the outage: see reconnectPolicy.ts.
const STABLE_AFTER_MS = 1_000;
const NOT_SENT_NOTICE_MS = 6_000;
const NOT_SENT_NOTICE = "Not sent: input typed while reconnecting.";
const SOCKET_STATE_NAMES = ["connecting", "open", "closing", "closed"] as const;

// Mostly 1px steps; 14.9 is inserted between 14 and 15 because that jump felt too big.
const FONT_SIZES = [10, 11, 12, 13, 14, 14.9, 15, 16, 17, 18] as const;
const MIN_FONT_SIZE = FONT_SIZES[0];
const MOBILE_DEFAULT_FONT_SIZE = 12;

// Steps through FONT_SIZES by index rather than adding a fixed delta, since the steps aren't
// uniform. It only broadcasts and saves: every mounted terminal applies the new size from
// FONT_SIZE_CHANGE_EVENT, so there is a single code path.
function stepZoom(previousSize: number, direction: 1 | -1, scope: ZoomScope): void {
  const currentIndex: number = FONT_SIZES.indexOf(previousSize as (typeof FONT_SIZES)[number]);
  const nextIndex: number = Math.min(
    FONT_SIZES.length - 1,
    Math.max(0, (currentIndex === -1 ? 0 : currentIndex) + direction)
  );
  const nextSize: number = FONT_SIZES[nextIndex];
  if (nextSize !== previousSize) {
    setHostFontSize(nextSize, scope);
  }
}

interface TerminalZoomButtonsProps {
  // Replaces the default look of each button.
  className?: string;
  scope?: ZoomScope;
  // The size in use while nothing is saved for the scope.
  fallbackFontSize?: number;
}

// The defaults are the mobile ones, so a mobile bar can render it without props.
export function TerminalZoomButtons({
  className = "h-[36px] w-[36px] rounded-[9px] border border-border-strong bg-surface text-[11px] font-normal text-txt-primary hover:bg-soft",
  scope = "main",
  fallbackFontSize = MOBILE_DEFAULT_FONT_SIZE,
}: TerminalZoomButtonsProps) {
  return (
    <>
      {([-1, 1] as const).map((direction) => (
        <button
          key={direction}
          type="button"
          // Keeps focus in the terminal, so the mobile keyboard does not close.
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => stepZoom(getHostFontSize(fallbackFontSize, scope), direction, scope)}
          title={direction === 1 ? "Increase text size (Cmd +)" : "Decrease text size (Cmd -)"}
          aria-label={`${direction === 1 ? "Increase" : "Decrease"} terminal font size`}
          className={className}
        >
          {direction === 1 ? "A+" : "A−"}
        </button>
      ))}
    </>
  );
}

// ANSI palette aligned to the design tokens. The neutrals (background/foreground/cursor) mirror
// --color-terminal/-terminal-text/-terminal-muted from index.css so the terminal surface itself
// is monochromatic per the approved redesign; the ANSI colors (red/green/blue/...) are kept as
// semantic content coloring, not branding, so they stay saturated and are not derived from
// tokens.
const terminalThemeDark: ITheme = {
  background: "#101011",
  foreground: "#ededf0",
  cursor: "#ededf0",
  cursorAccent: "#101011",
  selectionBackground: "rgba(255,255,255,0.18)",
  black: "#4d5058",
  red: "#c1615c",
  green: "#7ec699",
  yellow: "#d7ba7d",
  blue: "#7d9fc4",
  magenta: "#b491c8",
  cyan: "#7dcfb6",
  white: "#a2a2a8",
  brightBlack: "#6b6d70",
  brightRed: "#d3766f",
  brightGreen: "#93d4ab",
  brightYellow: "#e3c78f",
  brightBlue: "#94b4d4",
  brightMagenta: "#c6a6d8",
  brightCyan: "#94dcc6",
  brightWhite: "#f2f2f0",
};

const terminalThemeLight: ITheme = {
  background: "#ffffff",
  foreground: "#202124",
  cursor: "#202124",
  cursorAccent: "#ffffff",
  selectionBackground: "rgba(0,0,0,0.14)",
  black: "#2b2c2f",
  red: "#b3413a",
  green: "#2f8f5b",
  yellow: "#a67c1e",
  blue: "#3f6fa8",
  magenta: "#8a5aa8",
  cyan: "#1f8f7d",
  white: "#626268",
  brightBlack: "#75777c",
  brightRed: "#c1544a",
  brightGreen: "#3aa76a",
  brightYellow: "#b98f2c",
  brightBlue: "#4c7fb8",
  brightMagenta: "#9c6cb8",
  brightCyan: "#2a9f8c",
  brightWhite: "#101113",
};

const terminalThemesByMode: Record<Theme, ITheme> = {
  dark: terminalThemeDark,
  light: terminalThemeLight,
};

interface TerminalViewProps {
  instance: Instance;
  visible: boolean;
  // Which saved zoom this terminal follows: "panel" while it sits in the side panel.
  zoomScope?: ZoomScope;
  theme: Theme;
  // Mobile navigates into the terminal screen without the user having tapped inside
  // the terminal itself; auto-focusing there would pop the native keyboard unprompted
  focusOnVisible?: boolean;
  // True while the desktop rail has an inline rename open. Selecting a row starts this
  // instance's terminal becoming visible before the double-click that opens the rename
  // input is even processed, so without this the visibility effect's own focus() (two rAF
  // later, see below) steals focus back from the still-open rename field. The rail is
  // responsible for keeping this true until the rename commits or cancels.
  suppressAutoFocus?: boolean;
  // True only for an instance this browser tab itself just created (see App.tsx's
  // createInstance) - read once, at mount, to seed agentBooting below; the parent does not
  // control this afterward. A page reload reconnecting to an already-running instance should
  // never show the boot overlay, so this stays false/undefined for every instance this tab
  // did not just create itself, even if the server's own readiness state is still "booting".
  awaitingAgentReady?: boolean;
}

// How long to keep the terminal covered before giving up on ever hearing back from the
// server (see terminal.ts's own AGENT_READY_WAIT_TIMEOUT_MS, a shorter 20s) - the last line
// of defense so a missed/dropped ready frame never hides the terminal forever.
const AGENT_BOOT_OVERLAY_MAX_MS = 25_000;

// tmux runs with mouse mode off (see disableTmuxMouseAndAltScreen in server/src/tmux.ts), so
// terminal.modes.mouseTrackingMode reflects only whatever the app running INSIDE the pane
// asked for (a TUI like Claude Code's own fullscreen mode) - tmux itself no longer claims it.
// When an app does own the mouse, xterm's own built-in touch-scroll goes to sleep (it only
// runs while no mouse tracking is active), so we drive the app's scroll ourselves by dispatching
// synthetic wheel events. Measured directly against a live Claude Code session (raw SGR mouse
// reports via tmux send-keys, diffing tmux capture-pane before/after each one): every wheel
// report moves Claude Code's own view by exactly one line, regardless of the WheelEvent's deltaY
// magnitude (xterm's mouse encoder always emits exactly one mouse report per event and ignores
// deltaY beyond a non-zero check, see @xterm/xterm's Terminal.ts sendEvent/Viewport.getLinesScrolled).
// So this constant is "how many lines of finger travel it takes to fire one report", and 1 is the
// only value that keeps finger travel and Claude Code's scroll in a true 1:1 ratio.
const APP_OWNED_TICK_LINES = 1;
// Floor between consecutive app-owned reports, measured directly against a live Claude Code
// session: sending raw SGR wheel reports via tmux send-keys and diffing tmux capture-pane
// before/after showed Claude Code's own render loop applies roughly 2x scroll acceleration
// once consecutive reports arrive less than ~25-30ms apart (clean, unaccelerated 1:1 held at
// every spacing tested from 30ms up; a zero-delay burst nearly doubled the scrolled distance).
// This is enforced against the timestamp of the last report actually SENT (lastAppOwnedReportAt
// below), not just as a delay between dispatch passes - a touchmove/touchend can call the
// dispatcher directly at any time, so the throttle has to live at the send site itself.
const APP_OWNED_REPORT_INTERVAL_MS = 34;
// Every call while coasting is spaced at a flat MOMENTUM_TICK_INTERVAL_MS (see
// dispatchAppOwnedTicks), so this is calibrated per call, not per elapsed time. Higher value =
// slower decay = longer coast; tune by feel.
const APP_OWNED_MOMENTUM_DECAY_PER_TICK = 0.98;

// Not used by the app-owned pipeline above (which re-arms at APP_OWNED_REPORT_INTERVAL_MS in
// every case - Claude Code's own accel threshold applies whether the finger is down or
// coasting). Reserved for the still-unimplemented native-mode (mouseTrackingMode === "none")
// local inertia: that path has no round trip and no Claude-Code-side acceleration to respect,
// so it can re-check at a much tighter, animation-frame-like cadence once it exists.
const MOMENTUM_TICK_INTERVAL_MS = 20;
const MOMENTUM_MIN_VELOCITY_PX_PER_MS = 0.02;

// xterm-addon-webgl keeps ONE glyph texture atlas per render config (font/size/theme/dpr)
// shared across every terminal that matches it, not one atlas per terminal (see
// acquireTextureAtlas in @xterm/addon-webgl's source). Every instance in this app mounts
// at once and stays mounted (see App.tsx's terminal pool), so with a shared font/size they
// all share the same atlas object. clearTextureAtlas() wipes that shared atlas's texture but
// only re-queues a redraw for the terminal that called it; every other terminal is left with
// its glyph model pointing at texture coordinates that are now stale or hold a different
// glyph, which reads as corrupted/shifted characters. This registry lets the one-time font-
// ready wipe (below) reach every live terminal, not just the one that triggered it.
const liveWebglAddons = new Set<WebglAddon>();
const liveTerminals = new Set<Terminal>();
// Guards the atlas wipe below to run exactly once per page load: a terminal mounted after
// fonts have already finished loading has nothing to wipe, and wiping again would just
// re-trigger the same cross-terminal corruption this fix is for.
let fontsAtlasWipeDone = false;

// The slice of xterm's private core used to put the DOM renderer back (see restoreDomRenderer).
interface XtermCoreInternals {
  _createRenderer(): unknown;
  _renderService: { setRenderer(renderer: unknown): void; handleResize(cols: number, rows: number): void };
}

// Page-wide WebGL fallback state, shared by every terminal: a GPU that cannot keep a context
// fails for all of them, so once it is given up on no terminal asks for WebGL again until the
// page is reloaded (the page itself is never reloaded automatically).
let webglGivenUp = false;
let webglLossTimes: number[] = [];
// performance.now() of the last time the page went to the background. See isBackgroundLoss.
let lastPageHiddenAtMs: number | null = null;
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    lastPageHiddenAtMs = performance.now();
  }
});

function DisconnectedOverlay({
  onReconnect,
  fatalReason,
  opaque,
}: {
  onReconnect: () => void;
  // Present only for a close code that will not clear on retry (see FATAL_CLOSE_CODES in
  // reconnectPolicy.ts): swaps the tone to danger, stops the ring spinning (nothing is
  // actually in progress), shows the server's actual reason instead of the generic
  // auto-retry copy, and offers no retry.
  fatalReason: string | null;
  // While an agent is still booting nothing of the half set up terminal may show through.
  opaque: boolean;
}) {
  const tone: "accent" | "danger" = fatalReason !== null ? "danger" : "accent";
  return (
    <div className={`absolute inset-0 flex items-center justify-center ${opaque ? "bg-app" : "bg-app/80"}`}>
      <div className="flex w-[280px] flex-col items-center gap-[14px] rounded-lg border border-border bg-surface p-[26px] shadow-modal">
        <RetryRing size={38} tone={tone} spinning={fatalReason === null}>
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-[15px] w-[15px]"
          >
            <path d="M1 9a16 16 0 0 1 22 0M5 13a10.5 10.5 0 0 1 14 0M8.5 17a5.5 5.5 0 0 1 7 0" />
            <line x1="12" y1="21" x2="12.01" y2="21" />
          </svg>
        </RetryRing>
        <div className="flex flex-col items-center gap-[3px] text-center">
          <span className="text-[13px] font-semibold text-txt-bright">Session disconnected</span>
          <span className="break-words text-[11.5px] text-txt-secondary">
            {fatalReason ?? "Retrying automatically..."}
          </span>
        </div>
        {fatalReason === null && (
          <button type="button" onClick={onReconnect} className={`${btnGhost} px-[14px] py-[6px] text-[11.5px]`}>
            Reconnect now
          </button>
        )}
      </div>
    </div>
  );
}

// Opaque (bg-app, not the semi-transparent bg-app/80 DisconnectedOverlay uses) and above the
// terminal's own controls (z-20 vs their z-10, see the scroll-to-bottom/zoom buttons further
// below): nothing behind it - not xterm's canvas, not a half-drawn frame, not a disconnect
// notice underneath - should be visible while an agent is still booting.
function AgentBootingOverlay({ providerLabel }: { providerLabel: string }) {
  return (
    <div className="absolute inset-0 z-20 flex items-center justify-center bg-app">
      <div className="flex w-[280px] flex-col items-center gap-[14px] rounded-lg border border-border bg-surface p-[26px] shadow-modal">
        <RetryRing size={38} tone="accent">
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-[15px] w-[15px]"
          >
            <polyline points="4 17 10 11 4 5" />
            <line x1="12" y1="19" x2="20" y2="19" />
          </svg>
        </RetryRing>
        <div className="flex flex-col items-center gap-[3px] text-center">
          <span className="text-[13px] font-semibold text-txt-bright">Starting {providerLabel}</span>
          <span className="break-words text-[11.5px] text-txt-secondary">Setting up the session...</span>
        </div>
      </div>
    </div>
  );
}

// The non-blocking notice shown once there has been no usable bridge for a few visible seconds
// (see indicatorLevel), before the full overlay. It carries the last close reason when there is
// one. It does not render while fatal: the fatal overlay already shows that reason with its
// spinner stopped.
function ReconnectIndicator({ reason }: { reason: string }) {
  return (
    <div
      data-testid="reconnect-indicator"
      className="flex items-center gap-[8px] rounded-md border border-border-strong bg-surface px-[12px] py-[6px] shadow-lg"
    >
      <RetryRing size={13} tone="accent">
        <span />
      </RetryRing>
      <span className="max-w-[280px] break-words text-[11.5px] text-txt-secondary">{reason}</span>
    </div>
  );
}

export const TerminalView = forwardRef<TerminalViewHandle, TerminalViewProps>(function TerminalView(
  { instance, visible, zoomScope = "main", theme, focusOnVisible = true, suppressAutoFocus = false, awaitingAgentReady = false },
  forwardedRef
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const webglAddonRef = useRef<WebglAddon | null>(null);
  // attach/release live in the terminal-creation effect's closure (they need the terminal);
  // the visibility effect, which runs on its own schedule, reaches them through this ref.
  const webglControlsRef = useRef<{ attach: () => void; release: () => void } | null>(null);
  // Read by attach inside that closure, which would otherwise see the value from mount time.
  const visibleRef = useRef<boolean>(visible);
  visibleRef.current = visible;
  const socketRef = useRef<WebSocket | null>(null);
  // Lives outside the connection effect (which reruns on every connectionEpoch bump) so the
  // backoff keeps counting across reconnect attempts instead of resetting each time. This is
  // the ONLY place normalAttempt/attachStreak/fatalReason/transientNotice are written; every
  // callback below (onopen, onmessage, onclose, wake, manual reconnect) goes through
  // reduceConnection instead of mutating a counter directly. That single-writer rule is what
  // makes reconnectPolicy.test.ts meaningful: while any callback could still reach in and
  // reset a counter on its own, the original bug (backoff never growing because onopen reset
  // it) could always be reintroduced with every reducer test still green.
  const reconnectStateRef = useRef<ReconnectState>(INITIAL_RECONNECT_STATE);
  // Liveness of the current socket (see connectionHealth.ts); null between a close and the next
  // connection attempt.
  const healthRef = useRef<SocketHealth | null>(null);
  // Closes the current socket from this side and moves on without waiting for its "close".
  const localCloseRef = useRef<(reason: string) => void>(() => {});
  // Date.now() when the current connection attempt started.
  const connectStartedAtRef = useRef<number>(0);
  const probeStartedAtRef = useRef<number>(0);
  // The scheduled retry, and whether one came due while this terminal was not on screen.
  const retryTimeoutRef = useRef<number | undefined>(undefined);
  const retryPendingRef = useRef<boolean>(false);
  // Input typed while there is no usable bridge; survives the socket being replaced.
  const heldInputRef = useRef<HeldInput>(new HeldInput());
  // Visible time on screen without a usable bridge, what the indicators are derived from.
  const waitingMsRef = useRef<number>(0);
  const lastReturnAtRef = useRef<number>(0);
  const hiddenSinceReturnRef = useRef<boolean>(false);
  const isMobile = useIsMobile();
  // The server's default is tuned for desktop; mobile starts at the V4's smaller size
  // until the user picks their own (persisted per-device via hostPrefs, shared by every
  // instance open on that device).
  // Mobile keeps one zoom for everything; on desktop the panel has its own (zoomScope).
  const activeScope: ZoomScope = isMobile ? "main" : zoomScope;
  const activeScopeRef = useRef<ZoomScope>(activeScope);
  activeScopeRef.current = activeScope;
  const [fontSize, setFontSize] = useState<number>(() =>
    getHostFontSize(isMobile ? MOBILE_DEFAULT_FONT_SIZE : instance.fontSize, activeScope)
  );
  // Seeded once from the prop at mount, never re-derived from it afterward - see
  // TerminalViewProps.awaitingAgentReady's own comment for why. Flipped to false either by the
  // server's ready frame (socket.onmessage below) or by the fallback timeout right below.
  const [agentBooting, setAgentBooting] = useState<boolean>(awaitingAgentReady);
  // Mirrors agentBooting for revealIfPainted below, which runs from xterm's onWriteParsed
  // and from the socket's onmessage - both live in effects that must not re-run on every
  // agentBooting flip, so they read this ref instead of closing over the state value.
  const agentBootingRef = useRef(agentBooting);
  agentBootingRef.current = agentBooting;
  // True once the server's ready frame has arrived for this launch - see socket.onmessage
  // below. Persists across reconnects (a ref, not state reset by any effect) since a launch
  // is only ever "seen ready" once.
  const readyFrameSeenRef = useRef(false);
  // Reveals the terminal only once BOTH the server says the agent is ready AND the agent has
  // actually painted something into the current viewport - see terminalPaint.ts's own
  // comment for why only the viewport (not scrollback) counts. Stable across renders (no
  // deps) so it can be registered once on the Terminal instance (onWriteParsed, below) and
  // also called from the socket effect without either effect needing to depend on it.
  const revealIfPainted = useCallback((): void => {
    const terminal = terminalRef.current;
    if (
      agentBootingRef.current &&
      readyFrameSeenRef.current &&
      terminal !== null &&
      hasVisibleText(terminal.buffer.active, terminal.rows)
    ) {
      setAgentBooting(false);
    }
  }, []);
  useEffect(() => {
    if (!agentBooting) return;
    // ponytail: a hard ceiling, not a confirmation of anything - the server has its own,
    // shorter timeout (see AGENT_READY_WAIT_TIMEOUT_MS in terminal.ts); this is only the
    // last-resort net for a dropped ready frame or a socket that never got a chance to
    // receive it in time.
    const timeoutId = window.setTimeout(() => setAgentBooting(false), AGENT_BOOT_OVERLAY_MAX_MS);
    return () => window.clearTimeout(timeoutId);
  }, [agentBooting]);
  const [indicator, setIndicator] = useState<IndicatorLevel>("none");
  const [notSent, setNotSent] = useState<boolean>(false);
  const notSentTimeoutRef = useRef<number | undefined>(undefined);
  // Non-null only for close codes the server sends when retrying can never succeed on its
  // own (4004 unknown instance, 4005 out-of-ptys/missing folder, see index.ts). The reason
  // string, when the server sent one, is what DisconnectedOverlay shows instead of "Retrying
  // automatically..."; retry scheduling is skipped entirely for these. Mirrors
  // reconnectStateRef.current.fatalReason; kept as separate React state purely so it
  // re-renders the overlay (the ref itself is not observed by React).
  const [fatalDisconnectReason, setFatalDisconnectReason] = useState<string | null>(null);
  // Non-blocking notice for a discarded-input close (4007, see reconnectPolicy.ts). Distinct
  // from fatalDisconnectReason: the connection keeps retrying normally, this only tells the
  // user some typed input never made it to the server.
  const [transientNotice, setTransientNotice] = useState<string | null>(null);
  // Mirrors reconnectStateRef.current.lastErrorReason (see reconnectPolicy.ts): the reason of
  // the latest non-fatal close, if it had one, shown by ReconnectIndicator.
  const [lastErrorReason, setLastErrorReason] = useState<string | null>(null);
  const [connectionEpoch, setConnectionEpoch] = useState<number>(0);
  // On mobile every instance mounts hidden (display: none) in the always-rendered pool, so
  // fit() measures a zero-width container and the socket would open with xterm's 80x24
  // fallback baked into the initial pty size. Deferring the connection until this instance
  // has actually been shown once means the first fit is real, so the pty (and tmux's first
  // redraw) is sized correctly from the start instead of needing a later resize that
  // reflows a buffer already full of 80-column content and leaves the viewport unanchored
  // from the tail.
  const [hasBeenVisible, setHasBeenVisible] = useState<boolean>(visible);
  // xterm measures its cell size once when the terminal is created (and again only if
  // fontFamily/fontSize change later), never in reaction to the font finishing its network
  // load. Creating the terminal before JetBrains Mono is ready bakes in the fallback font's
  // (shorter) cell height, so fit() overcounts rows and the bottom ones render past the
  // container's clipped edge. Gating terminal creation on the font being ready means the
  // only measurement that matters always uses the real font.
  const [fontReady, setFontReady] = useState<boolean>(false);
  useEffect(() => {
    let cancelled = false;
    // Also waits on 600 (the weight the terminal renders bold text with, see
    // fontWeightBold below): if only 400 were awaited here, a bold glyph drawn before 600
    // finishes downloading would render with synthesized (faux) bold and, under the WebGL
    // renderer, get baked into its texture atlas with that wrong shape permanently.
    Promise.all([
      document.fonts.load(`${fontSize}px "JetBrains Mono"`),
      document.fonts.load(`600 ${fontSize}px "JetBrains Mono"`),
    ])
      .catch(() => {
        // Fall through to fallback-font metrics rather than never creating the terminal
      })
      .then(() => {
        if (!cancelled) {
          setFontReady(true);
        }
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Whether the "scroll to bottom" button is shown; driven by the .xterm-viewport "scroll"
  // listener in the terminal-creation effect below (xterm's own buffer sync suppresses its
  // onScroll event for this, see that listener's own comment).
  const [showScrollToBottom, setShowScrollToBottom] = useState<boolean>(false);
  // Set inside the terminal-creation effect to that render's stopDraining, so
  // handleScrollToBottomClick (defined outside the effect) can reach it without depending on
  // effect internals across re-runs.
  const stopActiveGestureRef = useRef<() => void>(() => {});
  const touchScrollRef = useRef<{ lastClientY: number; accumulatedPx: number; released: boolean } | null>(null);

  const showNotSent = useCallback((): void => {
    setNotSent(true);
    window.clearTimeout(notSentTimeoutRef.current);
    notSentTimeoutRef.current = window.setTimeout(() => setNotSent(false), NOT_SENT_NOTICE_MS);
  }, []);

  // Input may go out: an open socket, attached, with no check outstanding.
  const isUnblocked = useCallback(
    (): boolean => socketRef.current?.readyState === WebSocket.OPEN && healthRef.current?.unblocked === true,
    []
  );

  const flushHeldInput = useCallback((): void => {
    if (!isUnblocked()) return;
    const { data, dropped } = heldInputRef.current.take(Date.now());
    if (dropped) showNotSent();
    for (const chunk of data) socketRef.current?.send(JSON.stringify({ type: "input", data: chunk }));
  }, [isUnblocked, showNotSent]);

  // Every byte of input goes through here: typed, pasted, or pressed on a key bar or a button.
  const sendInput = useCallback(
    (data: string, options?: { confirmed: boolean }): boolean => {
      if (fatalInstances.has(instance.id)) return false;
      const unblocked: boolean = isUnblocked();
      if (!unblocked && (options?.confirmed === true || TERMINAL_REPORT.test(data))) return false;
      const offer = heldInputRef.current.offer(data, unblocked, Date.now());
      if (offer === "send") socketRef.current?.send(JSON.stringify({ type: "input", data }));
      else if (offer === "discarded") showNotSent();
      return offer !== "discarded";
    },
    [instance.id, isUnblocked, showNotSent]
  );

  useImperativeHandle(forwardedRef, () => ({ sendInput, focus: () => terminalRef.current?.focus() }), [sendInput]);

  // On screen right now. The visible prop alone is not enough: the mobile home screen hides the
  // pool with display: none while the selected instance is still "visible".
  const isShown = useCallback(
    (): boolean =>
      visibleRef.current && (containerRef.current?.clientWidth ?? 0) > 0 && document.visibilityState === "visible",
    []
  );

  const resetIndicator = useCallback((): void => {
    waitingMsRef.current = 0;
    setIndicator("none");
  }, []);

  // The one way to open a new socket, so that several callers can never open two.
  const connect = useCallback((): void => {
    window.clearTimeout(retryTimeoutRef.current);
    retryTimeoutRef.current = undefined;
    retryPendingRef.current = false;
    setConnectionEpoch((previousEpoch) => previousEpoch + 1);
  }, []);

  // The single point where reconnectStateRef is written (see its declaration above): every
  // caller below hands this an event instead of touching the counters directly, and reads
  // back only the effect it needs (a retry delay). fatalDisconnectReason/transientNotice are
  // mirrored into React state here so the overlay re-renders; reconnectStateRef itself stays
  // a plain ref since nothing else needs a render off of normalAttempt/attachStreak changing.
  const applyConnectionEvent = useCallback((event: Parameters<typeof reduceConnection>[1]) => {
    const { state, effect } = reduceConnection(reconnectStateRef.current, event);
    reconnectStateRef.current = state;
    setFatalDisconnectReason(state.fatalReason);
    setTransientNotice(state.transientNotice);
    setLastErrorReason(state.lastErrorReason);
    return effect;
  }, []);

  const safeFit = useCallback((): void => {
    const container = containerRef.current;
    const fitAddon = fitAddonRef.current;
    // fit() on a hidden container (display: none) computes garbage dimensions
    if (container === null || fitAddon === null || container.clientWidth === 0) {
      return;
    }
    fitAddon.fit();
  }, []);

  // The keyboard zoom reads the live value off the terminal, see stepZoom.
  const applyZoom = useCallback((direction: 1 | -1): void => {
    const terminal = terminalRef.current;
    if (terminal !== null) {
      stepZoom(terminal.options.fontSize ?? MIN_FONT_SIZE, direction, activeScopeRef.current);
    }
  }, []);

  // Create the xterm terminal, once per instance, deferred until fontReady (see its
  // declaration above): creating it earlier would measure cell size with the fallback font.
  useEffect(() => {
    if (!fontReady) {
      return;
    }
    const container = containerRef.current;
    if (container === null) {
      return;
    }
    const terminal = new Terminal({
      // "Apple Symbols" is the only font in this stack with monochrome glyphs for
      // Claude Code's status icons (play/pause); without it iOS falls through to
      // Apple Color Emoji for the glyphs it does have and draws nothing for the
      // ones it doesn't
      fontFamily: '"JetBrains Mono", "Apple Symbols", ui-monospace, monospace',
      fontSize,
      // xterm's default bold weight is 700, which main.tsx never imports (only 400/500/600
      // are); requesting an unloaded weight makes the browser synthesize (faux) bold by
      // algorithmically thickening the nearest available glyph, which visibly warps curved
      // letters. 600 is loaded and reads as bold in a monospace terminal.
      fontWeightBold: 600,
      theme: terminalThemesByMode[theme],
      cursorBlink: true,
      scrollback: 5000,
      smoothScrollDuration: 120,
      allowProposedApi: true,
      // Some TUIs send truecolor values (e.g. pure black) that bypass the theme palette;
      // this rewrites them on the fly so they are always readable on the background
      minimumContrastRatio: 4.5,
      // tmux itself no longer claims the mouse (see disableTmuxMouseAndAltScreen in
      // server/src/tmux.ts), but an app running inside the pane still can (Claude Code's own
      // fullscreen TUI, vim, ...) and normal click-drag is then captured by that app; holding
      // Option forces xterm's native selection for copying regardless. Option is no longer
      // needed just to get Claude Code's own selection onto this browser's clipboard: that
      // arrives as OSC 52 and is handled below.
      macOptionClickForcesSelection: true,
      // Option+click by default "moves the cursor" by sending arrow keys to the pty;
      // Claude Code interprets up-arrows as history and fills the input with
      // the previous prompt
      altClickMovesCursor: false,
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.open(container);

    // Claude Code copies its own selection with `tmux load-buffer -w`, which tmux forwards to
    // the outer terminal (this one) as OSC 52; without a handler xterm drops it, and the
    // alternative (pbcopy) writes to the clipboard of the machine the pane runs on, not the
    // one this browser is on. terminal.dispose() below releases the handler.
    //
    // Over plain http:// the only copy path is execCommand, which Chrome allows for ~5 s after
    // the last mousedown/keydown (counted from the press, not the release). A long drag-select
    // can outlive that, so a refused copy is kept and retried on the next mousedown/keydown,
    // which reopens the window.
    let pendingClipboardText: string | null = null;
    terminal.parser.registerOscHandler(52, (payload: string): boolean => {
      // Every instance stays mounted; a hidden session must not overwrite the clipboard or
      // pull focus away from the visible one.
      if (!visibleRef.current) {
        return true;
      }
      const textToCopy: string | null = decodeOsc52Payload(payload);
      if (textToCopy === null) {
        return true;
      }
      copyText(textToCopy).then(
        (copied: boolean) => {
          pendingClipboardText = copied ? null : textToCopy;
        },
        (error: unknown) => {
          console.error("Copying the terminal selection failed", error);
        }
      );
      return true;
    });
    const retryPendingClipboardCopy = (): void => {
      const textToCopy: string | null = pendingClipboardText;
      if (textToCopy === null) {
        return;
      }
      // Cleared before retrying so a copy that is refused again is dropped, not retried forever
      pendingClipboardText = null;
      copyText(textToCopy).catch((error: unknown) => {
        console.error("Retrying the terminal selection copy failed", error);
      });
    };
    container.addEventListener("mousedown", retryPendingClipboardCopy, true);
    container.addEventListener("keydown", retryPendingClipboardCopy, true);

    // The agent reads a pasted image from the clipboard of the machine it runs on, which is not
    // this browser's when the dashboard is opened from another machine; xterm only forwards text
    // and drops the image. Upload it and paste the saved file's path instead: the agent turns a
    // pasted image path into an attachment, same as dragging a file onto the terminal.
    let tornDown = false;
    const handlePaste = (event: ClipboardEvent): void => {
      const clipboardData: DataTransfer | null = event.clipboardData;
      if (clipboardData === null) {
        return;
      }
      const pastedImage: File | null = pickPastedImage(
        Array.from(clipboardData.files),
        clipboardData.getData("text/plain")
      );
      if (pastedImage === null) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      api.uploadPastedImage(pastedImage).then(
        ({ path: savedPath }: { path: string }) => {
          if (!tornDown) {
            terminal.paste(`${savedPath} `);
          }
        },
        (error: unknown) => {
          console.error("Uploading the pasted image failed", error);
        }
      );
    };
    container.addEventListener("paste", handlePaste, true);

    terminalRef.current = terminal;
    fitAddonRef.current = fitAddon;
    liveTerminals.add(terminal);

    // DOM renderer repaints the whole pane's DOM nodes on every redraw; on mobile that's
    // the single most expensive step in the touch-scroll round trip. WebGL renders to a
    // canvas instead, which is cheap enough that it stops being the bottleneck. Mobile
    // browsers reclaim the WebGL context whenever the app is backgrounded, which used to
    // degrade to the DOM renderer for the rest of the session; the DOM renderer draws text
    // through the browser's own text engine instead of the WebGL glyph atlas, so the font
    // visibly changed shape mid-session until the next reload. Recreating the addon on loss
    // keeps the renderer, and therefore the glyph shapes, stable.
    //
    // Only the visible terminal holds a context (see shouldHoldWebgl): every instance stays
    // mounted, and a context per mounted terminal exceeds what mobile Chrome allows per page,
    // which kills the oldest terminals' canvas (the terminal area shows Chrome's sad face).
    // Hidden terminals use xterm's DOM renderer, the same path as a browser with no WebGL.
    //
    // The addon's canvases are found by diffing .xterm-screen's children around loadAddon, which
    // avoids reaching into the addon's internals.
    let webglCanvases: HTMLCanvasElement[] = [];
    let webglAttachedAtMs = 0;
    const screenCanvases = (): HTMLCanvasElement[] =>
      Array.from(container.querySelectorAll<HTMLCanvasElement>(".xterm-screen canvas"));

    // Safe to call twice. Disposing the addon alone does not free its GL context in Chromium,
    // so the context is lost explicitly first.
    const releaseWebglAddon = (): void => {
      const webglAddon = webglAddonRef.current;
      if (webglAddon === null) {
        return;
      }
      webglAddonRef.current = null;
      liveWebglAddons.delete(webglAddon);
      releaseWebglContexts(webglCanvases);
      webglCanvases = [];
      try {
        webglAddon.dispose();
      } catch {
        // Expected on this xterm version, see restoreDomRenderer. The context was already
        // released above, so there is nothing left to free.
      }
      restoreDomRenderer();
    };

    // The addon's dispose ends by putting xterm's DOM renderer back, but on xterm 5.5 it throws
    // just before that step (it reads core._store, which this version lacks), leaving the
    // terminal with no renderer at all: a blank area, which defeats the fallback to DOM. So the
    // same step is repeated here when the DOM renderer is missing. Uses xterm internals, like
    // the addon itself.
    const restoreDomRenderer = (): void => {
      if (container.querySelector(".xterm-rows") !== null) {
        return;
      }
      try {
        const core = (terminal as unknown as { _core: XtermCoreInternals })._core;
        core._renderService.setRenderer(core._createRenderer());
        core._renderService.handleResize(terminal.cols, terminal.rows);
      } catch (error) {
        console.warn("Could not restore the DOM renderer after releasing WebGL", error);
      }
    };

    const attachWebglAddon = (): void => {
      // Idempotent: the visibility effect also reruns while still visible (focusOnVisible
      // flips across the mobile breakpoint), and a second addon would orphan the first one's
      // context.
      if (
        webglAddonRef.current !== null ||
        !shouldHoldWebgl({
          visible: visibleRef.current,
          pageVisible: document.visibilityState === "visible",
          domRendererPath: isDomRendererPath(window.location.pathname),
          givenUp: webglGivenUp,
        })
      ) {
        return;
      }
      const canvasesBefore = new Set<HTMLCanvasElement>(screenCanvases());
      const addedCanvases = (): HTMLCanvasElement[] =>
        screenCanvases().filter((canvas) => !canvasesBefore.has(canvas));
      const webglAddon = new WebglAddon();
      try {
        webglAddon.onContextLoss(() => {
          // A loss reported for an addon we already released (our own loseContext() fires it
          // 3 s later) is not a failure and must not trigger a retry.
          if (webglAddonRef.current !== webglAddon) {
            return;
          }
          const backgroundLoss = isBackgroundLoss({
            pageVisible: document.visibilityState === "visible",
            lastPageHiddenAtMs,
            attachedAtMs: webglAttachedAtMs,
          });
          releaseWebglAddon();
          if (!backgroundLoss) {
            const result = recordWebglLoss(webglLossTimes, performance.now());
            webglLossTimes = result.lossTimes;
            webglGivenUp = webglGivenUp || result.givenUp;
          }
          // Skipped by the check inside when the page is hidden or WebGL was just given up on.
          attachWebglAddon();
          // Whether that lands on WebGL again or falls through to the DOM renderer, the canvas
          // is stale until new data writes a row; if nothing is being written (e.g. a prompt
          // already sitting idle), force every row to repaint immediately.
          terminal.refresh(0, terminal.rows - 1);
        });
        terminal.loadAddon(webglAddon);
      } catch {
        // No WebGL2 support, or the renderer threw halfway: its constructor appends its canvases
        // before creating the shaders and only registers their cleanup afterwards, so they would
        // stay on top of the DOM renderer's rows and keep their context.
        const leftoverCanvases = addedCanvases();
        releaseWebglContexts(leftoverCanvases);
        for (const canvas of leftoverCanvases) {
          canvas.remove();
        }
        try {
          webglAddon.dispose();
        } catch {
          // Half-built addon: nothing further to free.
        }
        // Retrying on every instance switch would repeat the same failure.
        webglGivenUp = true;
        terminal.refresh(0, terminal.rows - 1);
        return;
      }
      webglAddonRef.current = webglAddon;
      webglCanvases = addedCanvases();
      webglAttachedAtMs = performance.now();
      liveWebglAddons.add(webglAddon);
    };
    webglControlsRef.current = { attach: attachWebglAddon, release: releaseWebglAddon };
    attachWebglAddon();

    // A retry that was skipped because the page was in the background has nothing else to
    // bring WebGL back for the visible terminal once the page returns.
    const handlePageVisibilityChange = (): void => {
      if (document.visibilityState !== "visible" || webglAddonRef.current !== null) {
        return;
      }
      attachWebglAddon();
      if (webglAddonRef.current !== null) {
        terminal.refresh(0, terminal.rows - 1);
      }
    };
    document.addEventListener("visibilitychange", handlePageVisibilityChange);

    // terminal.open() (above) creates .xterm-viewport internally: the actual scrollable
    // element xterm's own touch/wheel handling and local scrollback (buffer.active) live on
    // (see @xterm/xterm's Viewport.ts).
    const viewportElement = container.querySelector<HTMLDivElement>(".xterm-viewport");

    // xterm syncs its own scrollTop from buffer state with suppressScrollEvent: true (see
    // Viewport.ts's _handleScroll), so terminal.onScroll never fires for a plain user scroll.
    // This DOM listener on the underlying element fires for every scroll regardless of source
    // (touch, wheel, or xterm auto-following new output), which is what the button needs.
    const handleViewportScroll = (): void => {
      const activeTerminal = terminalRef.current;
      if (activeTerminal === null) {
        return;
      }
      const buffer = activeTerminal.buffer.active;
      setShowScrollToBottom(buffer.viewportY < buffer.baseY);
    };
    viewportElement?.addEventListener("scroll", handleViewportScroll, { passive: true });

    terminal.onData((typedData: string) => void sendInput(typedData));

    // Fires after every write is parsed into the buffer - the cheapest hook available to
    // notice "the agent just painted something" without polling. revealIfPainted no-ops
    // instantly once agentBootingRef is false, so this costs nothing for the rest of the
    // session.
    terminal.onWriteParsed(revealIfPainted);

    terminal.onResize(({ cols, rows }: { cols: number; rows: number }) => {
      const socket = socketRef.current;
      if (socket !== null && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: "resize", cols, rows }));
      }
    });

    // Ctrl+Shift+. leaves the terminal (Tab belongs to the agent): to the closest control
    // before it, staying inside the side panel when it is there.
    const leaveTerminal = (): void => {
      const target: HTMLElement | undefined = visibleFocusables(container.closest("[data-session-panel]") ?? document)
        .filter((element) => !container.contains(element) && precedes(element, container))
        .at(-1);
      if (target === undefined) terminal.blur();
      else target.focus();
    };

    // Cmd/Ctrl +/- adjust zoom only when focus is inside the terminal
    terminal.attachCustomKeyEventHandler((event: KeyboardEvent): boolean => {
      if (event.type === "keydown" && event.code === "Period" && event.ctrlKey && event.shiftKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        event.stopPropagation();
        leaveTerminal();
        return false;
      }
      if (event.type !== "keydown" || !(event.metaKey || event.ctrlKey)) {
        return true;
      }
      if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        applyZoom(1);
        return false;
      }
      if (event.key === "-") {
        event.preventDefault();
        applyZoom(-1);
        return false;
      }
      return true;
    });

    // Touch scroll only needs custom handling when the pane's mouse tracking is owned by an
    // app running inside it (see APP_OWNED_TICK_LINES above): xterm's own built-in touch-scroll
    // goes to sleep while that's active, so we drive the app's scroll via synthetic wheel
    // reports instead. Otherwise (the common case: tmux itself never claims the mouse, see
    // disableTmuxMouseAndAltScreen in server/src/tmux.ts) xterm's own touchstart/touchmove
    // listeners on its own element already move .xterm-viewport's scrollTop directly against
    // the local scrollback - there is nothing for this component to do.
    let dragVelocityPxPerMs = 0;
    let lastMoveTimestamp = 0;
    let lastMomentumTimestamp = 0;
    let momentumTimeoutId: number | null = null;
    // Timestamp of the last app-owned wheel report actually SENT (0 = none sent yet). Enforces
    // APP_OWNED_REPORT_INTERVAL_MS against real send times, not just against the next scheduled
    // timer - see dispatchAppOwnedTicks, which can also be called directly and immediately from
    // handleTouchMove/handleTouchRelease on every event, not only from its own re-arm timer.
    let lastAppOwnedReportAt = 0;

    const stopDraining = (): void => {
      if (momentumTimeoutId !== null) {
        window.clearTimeout(momentumTimeoutId);
        momentumTimeoutId = null;
      }
      touchScrollRef.current = null;
    };
    // Exposes stopDraining to handleScrollToBottomClick (defined outside this effect), so a
    // click can immediately kill any in-flight app-owned momentum coast.
    stopActiveGestureRef.current = stopDraining;

    // Advances the coast's velocity/accumulated distance for one momentum step while the finger
    // is up; a no-op while it's still down, since an active drag is driven by handleTouchMove's
    // own accumulation instead. Only ADDS distance from decaying velocity - it does not decide
    // whether to stop draining. Those are different questions: velocity below the threshold just
    // means the coast has nothing further to contribute, not that whatever whole lines are
    // already sitting in accumulatedPx should be discarded. The caller (dispatchAppOwnedTicks)
    // decides when to actually stop, based on whether anything is left to send.
    const advanceMomentumIfReleased = (
      touchState: { accumulatedPx: number; released: boolean },
      decayPerTick: number
    ): void => {
      if (!touchState.released || Math.abs(dragVelocityPxPerMs) < MOMENTUM_MIN_VELOCITY_PX_PER_MS) {
        return;
      }
      const now: number = performance.now();
      const elapsedMs: number = lastMomentumTimestamp === 0 ? 0 : now - lastMomentumTimestamp;
      lastMomentumTimestamp = now;
      touchState.accumulatedPx += dragVelocityPxPerMs * elapsedMs;
      dragVelocityPxPerMs *= decayPerTick;
    };

    // The pane's mouse tracking is owned by whatever app is running (not tmux, see
    // APP_OWNED_TICK_LINES above), so there's no ack to pace against - but there IS a real rate
    // limit to respect (APP_OWNED_REPORT_INTERVAL_MS, see its definition). This is a genuine
    // rate limiter keyed off the timestamp of the last report actually sent, not just a delay
    // between dispatch passes: handleTouchMove and handleTouchRelease both call this directly,
    // as often as once per touch event (which can arrive faster than the interval), so the
    // throttle has to be enforced at the send site itself or a fast swipe would still burst
    // reports closer together than Claude Code can take without accelerating.
    const dispatchAppOwnedTicks = (
      activeTerminal: Terminal,
      touchState: { lastClientY: number; accumulatedPx: number; released: boolean }
    ): void => {
      if (momentumTimeoutId !== null) {
        window.clearTimeout(momentumTimeoutId);
        momentumTimeoutId = null;
      }
      if (touchState.released) {
        advanceMomentumIfReleased(touchState, APP_OWNED_MOMENTUM_DECAY_PER_TICK);
      }
      const lineHeightPx: number = container.clientHeight / Math.max(1, activeTerminal.rows);
      const tickPx: number = APP_OWNED_TICK_LINES * lineHeightPx;
      const hasFullLine = (): boolean => Math.abs(touchState.accumulatedPx) >= tickPx;
      const elapsedSinceLastReport: number =
        lastAppOwnedReportAt === 0 ? Infinity : performance.now() - lastAppOwnedReportAt;
      if (hasFullLine() && elapsedSinceLastReport >= APP_OWNED_REPORT_INTERVAL_MS) {
        const direction: number = Math.sign(touchState.accumulatedPx);
        touchState.accumulatedPx -= direction * tickPx;
        // DOM_DELTA_LINE with deltaY of exactly +-1, not pixels: xterm's Viewport.getLinesScrolled
        // divides a pixel deltaY by its own measured row height and floors the result into a
        // fractional accumulator (_wheelPartialScroll), so a pixel-mode event can silently produce
        // zero lines (and get dropped by sendEvent's `amount === 0` check) if tickPx ever undershoots
        // that internal row height. Line mode multiplies by scrollSensitivity (1, unchanged by this
        // app) with no division or accumulator, guaranteeing this event always becomes exactly one
        // mouse report - matching APP_OWNED_TICK_LINES's 1:1 contract regardless of pixel rounding.
        activeTerminal.element?.dispatchEvent(
          new WheelEvent("wheel", {
            deltaY: direction,
            deltaMode: WheelEvent.DOM_DELTA_LINE,
            bubbles: true,
            cancelable: true,
          })
        );
        lastAppOwnedReportAt = performance.now();
      }
      const stillCoasting: boolean =
        touchState.released && Math.abs(dragVelocityPxPerMs) >= MOMENTUM_MIN_VELOCITY_PX_PER_MS;
      if (hasFullLine() || stillCoasting) {
        // Either there's a whole line already waiting (possibly just throttled above, possibly
        // more than one line's worth) or the coast can still add more - either way, something
        // will need sending again. Wait out exactly the rest of the throttle window if that's
        // why nothing went out this pass, otherwise wait a full interval before checking again.
        const waitMs: number =
          hasFullLine() && elapsedSinceLastReport < APP_OWNED_REPORT_INTERVAL_MS
            ? APP_OWNED_REPORT_INTERVAL_MS - elapsedSinceLastReport
            : APP_OWNED_REPORT_INTERVAL_MS;
        momentumTimeoutId = window.setTimeout(() => dispatchAppOwnedTicks(activeTerminal, touchState), waitMs);
      } else if (touchState.released) {
        // Genuinely done: released, no whole line left to drain, and the coast has decayed
        // below the threshold. Only stop tracking here when the finger is actually up - during
        // an active drag, a sub-tickPx leftover is the normal case (most touchmoves don't cross
        // a full line on their own), and stopping here would wipe touchScrollRef and silently
        // ignore every touchmove for the rest of the gesture until the next touchstart.
        stopDraining();
      }
    };

    const handleTouchStart = (event: TouchEvent): void => {
      // Cancel any momentum still coasting from a previous gesture before touching state at all:
      // without this, a re-touch mid-coast replaces touchScrollRef below, but the OLD momentum
      // timeout (still scheduled from before this touch started) fires later against that stale
      // closure's touchState, sees released:true with zero velocity (dragVelocityPxPerMs was just
      // reset), and calls stopDraining() - which wipes out the NEW gesture's state this handler is
      // about to create. The result: a drag that starts during another gesture's momentum silently
      // loses every report until the next touchstart.
      stopDraining();
      if (event.touches.length !== 1) {
        return;
      }
      touchScrollRef.current = { lastClientY: event.touches[0].clientY, accumulatedPx: 0, released: false };
      dragVelocityPxPerMs = 0;
      lastMoveTimestamp = event.timeStamp;
      lastMomentumTimestamp = 0;
    };

    const handleTouchMove = (event: TouchEvent): void => {
      const activeTerminal = terminalRef.current;
      const touchState = touchScrollRef.current;
      if (activeTerminal === null || touchState === null || event.touches.length !== 1) {
        return;
      }
      const currentClientY: number = event.touches[0].clientY;
      const movedPx: number = touchState.lastClientY - currentClientY;
      const elapsedMs: number = Math.max(1, event.timeStamp - lastMoveTimestamp);
      dragVelocityPxPerMs = movedPx / elapsedMs;
      lastMoveTimestamp = event.timeStamp;
      touchState.lastClientY = currentClientY;
      if (activeTerminal.modes.mouseTrackingMode === "none") {
        // No app inside the pane wants the mouse: let xterm's own native touch-scroll
        // (already registered on its own element) handle the drag against its local
        // scrollback directly. Nothing further to do here.
        return;
      }
      // Without this the browser treats the gesture as unhandled and falls back to native
      // pull-to-refresh/rubber-banding once it reaches an edge.
      event.preventDefault();
      touchState.accumulatedPx += movedPx;
      dispatchAppOwnedTicks(activeTerminal, touchState);
    };

    const handleTouchRelease = (event: TouchEvent): void => {
      if (event.touches.length > 0) {
        return;
      }
      const activeTerminal = terminalRef.current;
      const touchState = touchScrollRef.current;
      if (activeTerminal === null || touchState === null) {
        return;
      }
      touchState.released = true;
      if (activeTerminal.modes.mouseTrackingMode === "none") {
        // Native mode: xterm's own touch-scroll already handled the drag directly against its
        // local scrollback, there is no app-owned pipeline to hand off to.
        stopDraining();
        return;
      }
      // Always hand off to the dispatcher, even if the finger was already slow/stopped when it
      // lifted (no fling): it decides whether there's still a whole line of accumulated
      // distance to flush before actually stopping, instead of discarding it here regardless.
      lastMomentumTimestamp = performance.now();
      dispatchAppOwnedTicks(activeTerminal, touchState);
    };

    container.addEventListener("touchstart", handleTouchStart, { passive: true });
    container.addEventListener("touchmove", handleTouchMove, { passive: false });
    container.addEventListener("touchend", handleTouchRelease, { passive: true });
    container.addEventListener("touchcancel", handleTouchRelease, { passive: true });

    // The container can resize outside any of the other repaint triggers below, e.g. a
    // mobile browser's address bar collapsing mid-session (100dvh grows the layout when
    // that happens). fit() alone only sends the new size to the pty; it does not repaint
    // the newly revealed rows, so without a forced refresh here they stay blank until some
    // unrelated event (reopening the screen, toggling the keyboard) happens to trigger one.
    const resizeObserver = new ResizeObserver(() => {
      safeFit();
      const terminal = terminalRef.current;
      if (terminal !== null) {
        terminal.refresh(0, terminal.rows - 1);
      }
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      container.removeEventListener("mousedown", retryPendingClipboardCopy, true);
      container.removeEventListener("keydown", retryPendingClipboardCopy, true);
      container.removeEventListener("paste", handlePaste, true);
      tornDown = true;
      viewportElement?.removeEventListener("scroll", handleViewportScroll);
      container.removeEventListener("touchstart", handleTouchStart);
      container.removeEventListener("touchmove", handleTouchMove);
      container.removeEventListener("touchend", handleTouchRelease);
      container.removeEventListener("touchcancel", handleTouchRelease);
      stopDraining();
      socketRef.current?.close();
      liveTerminals.delete(terminal);
      document.removeEventListener("visibilitychange", handlePageVisibilityChange);
      webglControlsRef.current = null;
      // terminal.dispose() alone would leave the active instance's GL context alive.
      releaseWebglAddon();
      try {
        terminal.dispose();
      } catch {
        // xterm-addon-webgl can throw from its own internal teardown if the WebGL
        // context was already lost/disposed by the time terminal.dispose() reaches it
        // (see onContextLoss above). The terminal is being torn down either way, and
        // with no error boundary in this app an uncaught throw here crashes the whole
        // React tree instead of just this component.
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fontReady]);

  // fontReady above only gates on the latin subset of 400/600 (the unicode-range that
  // document.fonts.load's plain-ASCII probe string matches); other subsets (latin-ext,
  // greek, cyrillic, ...) can still be mid-download when the terminal starts drawing. The
  // WebGL renderer bakes whatever glyph shape was current into its texture atlas and never
  // re-checks it, so a glyph drawn from a still-loading subset stays wrong until something
  // clears the atlas. document.fonts.ready resolves once every requested font this page has
  // asked for (including those late subsets) has finished, so it is the right point to wipe
  // the atlas and let the next repaint redraw everything with the fonts actually loaded.
  //
  // This must run exactly once for the whole page, not once per instance: the atlas is a
  // single object shared by every terminal with the same render config (see liveWebglAddons
  // above), so clearing it from one instance's effect already invalidates every other live
  // terminal's glyph model. Wiping every live atlas and then force-refreshing every live
  // terminal keeps all of them in sync with the clear instead of just the one that
  // triggered it. A terminal that mounts after this has already run has nothing to fix:
  // fonts finished loading before its own atlas was ever populated.
  useEffect(() => {
    let cancelled = false;
    document.fonts.ready.then(() => {
      if (cancelled || fontsAtlasWipeDone) {
        return;
      }
      fontsAtlasWipeDone = true;
      for (const addon of liveWebglAddons) {
        addon.clearTextureAtlas();
      }
      for (const liveTerminal of liveTerminals) {
        liveTerminal.refresh(0, liveTerminal.rows - 1);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [fontReady]);

  // WebSocket connection to the tmux bridge; a new connectionEpoch (see connect) opens a new one.
  // Deferred until hasBeenVisible so the first fit (right below) measures a real,
  // on-screen container instead of a hidden one (see hasBeenVisible's declaration above),
  // and until fontReady so that fit exists at all (the terminal itself isn't created
  // before then, see fontReady's declaration above) and measures with the real font.
  useEffect(() => {
    if (!hasBeenVisible || !fontReady) {
      return;
    }
    const fatalReason: string | undefined = fatalInstances.get(instance.id);
    if (fatalReason !== undefined) {
      applyConnectionEvent({ kind: "close", code: 4004, reason: fatalReason });
      return;
    }
    // fit() is synchronous and the layout is settled when this effect runs (it runs
    // after the commit); we measure real cols/rows BEFORE opening the socket so we
    // can send them in the URL. The server uses this as the pty's initial size instead
    // of a hardcoded value, so tmux never draws for a different size than the client
    // on the first frame (see bridgeTerminal in server/src/terminal.ts).
    safeFit();
    const terminalBeforeConnect = terminalRef.current;
    const sizeQuery: string =
      terminalBeforeConnect !== null
        ? `?cols=${terminalBeforeConnect.cols}&rows=${terminalBeforeConnect.rows}`
        : "";
    const wsProtocol: string = window.location.protocol === "https:" ? "wss" : "ws";
    const socket = new WebSocket(`${wsProtocol}://${window.location.host}/ws/terminal/${instance.id}${sizeQuery}`);
    socketRef.current = socket;
    const health = new SocketHealth();
    healthRef.current = health;
    connectStartedAtRef.current = Date.now();
    const startedAt: number = performance.now();
    const elapsedMs = (): number => Math.round(performance.now() - startedAt);
    let firstFrameSeen = false;
    let stableTimeoutId: number | undefined;

    // Everything that ends this socket goes through here, whichever side closed it.
    const drop = (code: number, reason: string): void => {
      window.clearTimeout(stableTimeoutId);
      healthRef.current = null;
      const { retryDelayMs: delayMs } = applyConnectionEvent({ kind: "close", code, reason });
      logConnection(instance.id, `close ${code} ${reason}`.trim());
      if (delayMs === null) {
        // Fatal (4004, see reconnectPolicy.ts): a final state, shown at once and never retried.
        fatalInstances.set(instance.id, reason);
        if (heldInputRef.current.clear()) showNotSent();
        return;
      }
      logConnection(instance.id, `retry in ${delayMs} ms`);
      window.clearTimeout(retryTimeoutRef.current);
      retryTimeoutRef.current = window.setTimeout(() => {
        retryTimeoutRef.current = undefined;
        if (isShown()) connect();
        else retryPendingRef.current = true;
      }, delayMs);
    };

    // A socket closed from this side may take long to say so (a dead network never does), so its
    // handlers are removed and the reconnect starts now.
    localCloseRef.current = (reason: string): void => {
      if (socket.readyState !== WebSocket.CONNECTING && socket.readyState !== WebSocket.OPEN) return;
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.close();
      drop(1006, reason);
    };

    socket.onopen = () => {
      health.opened();
      applyConnectionEvent({ kind: "open" });
      safeFit();
      const terminal = terminalRef.current;
      if (terminal !== null) {
        socket.send(JSON.stringify({ type: "resize", cols: terminal.cols, rows: terminal.rows }));
        // A reconnect on mobile often coincides with the same background/foreground cycle
        // that can silently drop the WebGL context; force a full repaint so nothing is left
        // showing whatever was on screen before the drop.
        terminal.refresh(0, terminal.rows - 1);
      }
      // Sent immediately, before the server could possibly have finished attaching (it
      // spawns the pty and registers its message handler only after a successful attach,
      // see bridgeTerminal in server/src/terminal.ts). This ping sits in the server's
      // pre-attach buffer until then, so the pong that eventually comes back is a
      // deterministic bridgeReady signal even for a session that produces no output on its
      // own. No other ping may go out before it: see SocketHealth.
      socket.send(JSON.stringify({ type: "ping" }));
    };
    socket.onmessage = (event: MessageEvent) => {
      health.frame();
      if (!firstFrameSeen) {
        firstFrameSeen = true;
        logConnection(instance.id, `first frame after ${elapsedMs()} ms`);
      }
      if (typeof event.data === "string") {
        // Apple Color Emoji has no art at all for U+23F5 (auto-accept), so without this
        // swap iOS draws nothing there, not even a fallback emoji. U+25B6/U+25CF are
        // common dingbats with much wider default text-presentation font coverage.
        // Pause (U+23F8) has real emoji art and is left as-is on purpose.
        const text = event.data
          .replace(/\u23F5/g, "\u25B6")
          .replace(/\u23FA/g, "\u25CF");
        terminalRef.current?.write(text);
        return;
      }
      // A binary frame is either the server's heartbeat pong (empty, see PONG_FRAME in
      // terminal.ts) or the agent-ready signal (a single byte, see AGENT_READY_FRAME) -
      // Blob.size distinguishes them synchronously, no need to read either frame's content.
      if (event.data instanceof Blob && event.data.size > 0) {
        readyFrameSeenRef.current = true;
        // Not a synchronous check: xterm queues write() calls and parses them on a later
        // tick (see @xterm/xterm's WriteBuffer), so text already sent before this frame
        // (e.g. instance-loader.sh's `clear`) may not be applied to the buffer yet. An empty
        // write with a callback is a FIFO barrier - it only runs once everything queued
        // ahead of it has been parsed, so revealIfPainted here sees the buffer's true state
        // instead of racing it.
        terminalRef.current?.write("", revealIfPainted);
        return;
      }
      // An empty binary frame: the pong.
      const answered = health.pong();
      if (answered === "validated") {
        applyConnectionEvent({ kind: "bridgeReady" });
        stableTimeoutId = window.setTimeout(() => {
          applyConnectionEvent({ kind: "stable" });
          resetIndicator();
        }, STABLE_AFTER_MS);
      } else if (answered === "probeAnswered") {
        logConnection(instance.id, `probe answered after ${Math.round(performance.now() - probeStartedAtRef.current)} ms`);
        resetIndicator();
      }
      if (answered !== null) {
        setIndicator("none");
        flushHeldInput();
      }
    };
    // A real disconnect (server restart from tsx watch, self-update, etc.) keeps retrying
    // on a growing backoff instead of stranding the user on the manual Reconnect button
    socket.onclose = (event: CloseEvent) => drop(event.code, event.reason);

    return () => {
      socket.onmessage = null;
      socket.onclose = null;
      socket.close();
      window.clearTimeout(stableTimeoutId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectionEpoch, instance.id, hasBeenVisible, fontReady]);

  // The one clock of the connection: liveness, the indicators, held input going stale and
  // retries waiting for this terminal to be shown. It only counts while the page is visible, so
  // a frozen or throttled timer never kills a healthy socket or paints a late indicator.
  useEffect(() => {
    if (!hasBeenVisible) return;
    let lastTickAt: number = performance.now();
    const intervalId = window.setInterval(() => {
      const now: number = performance.now();
      const elapsed: number = now - lastTickAt;
      lastTickAt = now;
      if (document.visibilityState !== "visible") return;
      if (heldInputRef.current.expire(Date.now())) showNotSent();
      if (retryPendingRef.current && isShown()) connect();
      const socket = socketRef.current;
      const action = healthRef.current?.tick(elapsed) ?? null;
      if (action === "ping" && socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: "ping" }));
      } else if (action === "dead") {
        const reason: string =
          socket?.readyState === WebSocket.CONNECTING
            ? "Connection attempt timed out."
            : "Connection went silent (no response from the server).";
        localCloseRef.current(reason);
      }
      if (!isShown()) {
        resetIndicator();
      } else if (!isUnblocked()) {
        waitingMsRef.current += Math.min(elapsed, TICK_STEP_CAP_MS);
        setIndicator(indicatorLevel(waitingMsRef.current));
      }
    }, TICK_MS);
    return () => window.clearInterval(intervalId);
  }, [hasBeenVisible, connect, isShown, isUnblocked, resetIndicator, showNotSent]);

  useEffect(() => {
    const handleHidden = (): void => {
      if (document.visibilityState !== "hidden") return;
      healthRef.current?.hidden();
      hiddenSinceReturnRef.current = true;
      resetIndicator();
    };
    document.addEventListener("visibilitychange", handleHidden);
    return () => {
      document.removeEventListener("visibilitychange", handleHidden);
      window.clearTimeout(retryTimeoutRef.current);
      window.clearTimeout(notSentTimeoutRef.current);
    };
  }, [resetIndicator]);

  // Back to the page, or back online. A healthy socket is only checked, with no UI; one that is
  // already gone is replaced at once. Several events arrive for one return.
  useWakeRetry(() => {
    if (fatalInstances.has(instance.id)) return;
    const now: number = performance.now();
    const socket = socketRef.current;
    const wasHidden: boolean = hiddenSinceReturnRef.current;
    const isNewReturn: boolean = wasHidden || now - lastReturnAtRef.current >= RETURN_COALESCE_MS;
    hiddenSinceReturnRef.current = false;
    lastReturnAtRef.current = now;
    if (isNewReturn) {
      resetIndicator();
      if (socket !== null) logConnection(instance.id, `return, socket ${SOCKET_STATE_NAMES[socket.readyState]}`);
    }
    applyConnectionEvent({ kind: "wake" });
    if (retryTimeoutRef.current !== undefined || retryPendingRef.current) {
      if (isShown()) connect();
      return;
    }
    if (socket === null) return;
    const health = healthRef.current;
    if (health?.validated && socket.readyState === WebSocket.OPEN) {
      if (health.probe(now)) {
        probeStartedAtRef.current = now;
        socket.send(JSON.stringify({ type: "ping" }));
      }
      return;
    }
    // Still connecting or attaching: left alone, unless it has hung there since before a lock.
    const isPending: boolean = socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN;
    // wasHidden: a mere refocus of a visible page must not restart an attach that is just slow.
    if (wasHidden && isPending && Date.now() - connectStartedAtRef.current > CONNECT_LIMIT_MS) {
      localCloseRef.current("Reconnecting after the tab was inactive.");
      if (isShown()) connect();
    }
  });

  // The terminal already exists with the mount-time palette; on theme toggle
  // only the active palette needs reassigning, no need to recreate the session
  useEffect(() => {
    if (terminalRef.current !== null) {
      terminalRef.current.options.theme = terminalThemesByMode[theme];
    }
  }, [theme]);

  // Applying the zoom (see applyZoom above) only ever broadcasts FONT_SIZE_CHANGE_EVENT;
  // every mounted instance, including the one that triggered it, picks up the new size
  // here. safeFit already no-ops on a hidden container (clientWidth === 0), and the
  // visibility effect below re-fits when an instance becomes visible again, so applying
  // this while hidden is safe.
  const applySize = useCallback(
    (nextSize: number): void => {
      setFontSize(nextSize);
      if (terminalRef.current !== null) {
        terminalRef.current.options.fontSize = nextSize;
        requestAnimationFrame(() => safeFit());
      }
    },
    [safeFit]
  );

  useEffect(() => {
    const handleFontSizeChange = (event: Event): void => {
      const { fontSize: nextSize, scope } = (event as CustomEvent<FontSizeChange>).detail;
      if (scope === activeScopeRef.current) applySize(nextSize);
    };
    window.addEventListener(FONT_SIZE_CHANGE_EVENT, handleFontSizeChange);
    return () => window.removeEventListener(FONT_SIZE_CHANGE_EVENT, handleFontSizeChange);
  }, [applySize]);

  // Moving between the panel and the full view swaps to the zoom of the new scope.
  const previousScopeRef = useRef<ZoomScope>(activeScope);
  useEffect(() => {
    if (previousScopeRef.current === activeScope) return;
    previousScopeRef.current = activeScope;
    applySize(getHostFontSize(instance.fontSize, activeScope));
  }, [activeScope, instance.fontSize, applySize]);

  useEffect(() => {
    if (visible && !hasBeenVisible) {
      setHasBeenVisible(true);
    }
  }, [visible, hasBeenVisible]);

  // Read inside the rAF callback below (not closed over directly) so a rename that opens or
  // closes between this effect scheduling and the rAF actually firing is still respected.
  const suppressAutoFocusRef = useRef<boolean>(suppressAutoFocus);
  suppressAutoFocusRef.current = suppressAutoFocus;

  // What held the focus when this view opened, for the late-font focus below.
  const focusedAtOpenRef = useRef<Element | null>(null);

  // When becoming visible again the container recovers real dimensions: re-fit and focus.
  // Double rAF because returning from Settings may leave the flex layout not yet settled
  // on the first frame (a single rAF sometimes measures the container mid-transition).
  useEffect(() => {
    if (!visible) {
      // Only the visible terminal holds a WebGL context (see the comment where it is attached).
      webglControlsRef.current?.release();
      return;
    }
    // A no-op when it already holds one: this effect also reruns when focusOnVisible changes.
    webglControlsRef.current?.attach();
    focusedAtOpenRef.current = document.activeElement;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        safeFit();
        // The terminal may have just switched renderers, or its canvas gone stale while it
        // was hidden; force a full repaint rather than waiting for the next write to touch
        // every row.
        const terminal = terminalRef.current;
        if (terminal !== null) {
          terminal.refresh(0, terminal.rows - 1);
        }
        if (focusOnVisible && !suppressAutoFocusRef.current) {
          terminalRef.current?.focus();
        }
      });
    });
  }, [visible, safeFit, focusOnVisible]);

  // With a slow font the terminal is created after the focus above already ran. Focus it now,
  // unless the user has moved to something else since the view opened (a dialog, an input).
  useEffect(() => {
    if (!fontReady || !visible || !focusOnVisible || suppressAutoFocusRef.current) return;
    const focused: Element | null = document.activeElement;
    if (focused === document.body || focused === focusedAtOpenRef.current) {
      terminalRef.current?.focus();
    }
    // Only when the terminal gets created; later openings are the visibility effect's job.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fontReady]);

  // Selecting a rail row and double-clicking to rename it race: the click already made this
  // instance visible (see suppressAutoFocusRef above), so once the rename actually commits or
  // cancels, hand focus back to the terminal instead of leaving it stranded on whatever the
  // rail did with its own input.
  const wasSuppressingAutoFocusRef = useRef<boolean>(suppressAutoFocus);
  useEffect(() => {
    const wasSuppressing = wasSuppressingAutoFocusRef.current;
    wasSuppressingAutoFocusRef.current = suppressAutoFocus;
    // Only a focus left on the body: a keyboard rename returns it to the rail row.
    if (wasSuppressing && !suppressAutoFocus && visible && focusOnVisible && document.activeElement === document.body) {
      terminalRef.current?.focus();
    }
  }, [suppressAutoFocus, visible, focusOnVisible]);

  // No terminal reset: the last screen stays painted until tmux redraws it.
  const reconnect = (): void => {
    applyConnectionEvent({ kind: "manualReconnect" });
    resetIndicator();
    connect();
  };
  const overlayShown: boolean = fatalDisconnectReason !== null || indicator === "overlay";

  const handleScrollToBottomClick = useCallback((): void => {
    // Kill any in-flight app-owned momentum coast immediately, so a mobile swipe-then-tap
    // can't keep dispatching wheel ticks into the pane after this click.
    stopActiveGestureRef.current();
    // Scrolls xterm's own local buffer; the .xterm-viewport "scroll" listener above hides
    // the button once viewportY catches up to baseY, no need to set state here.
    terminalRef.current?.scrollToBottom();
  }, []);

  // Terminal surface padding: the left and top gap matches what xterm's column fit leaves on the right
  // (measured 16 to 18px on desktop at 1280 and 1440), so the right side has none of its own.
  const surfacePaddingClassName: string = isMobile
    ? "pl-[8px] pt-[8px] pb-[19px]"
    : zoomScope === "panel"
      ? "pl-[16px] pt-[16px] pb-[26px]"
      : "pl-[16px] pt-[16px] pb-[16px]";
  // Small floating buttons (22x22), as before the V4 sizing made them too big.
  const floatingButtonClassName: string =
    "h-[22px] w-[22px] rounded-[5px] border border-border-strong bg-surface text-[10px] font-normal text-txt-primary hover:bg-soft";

  return (
    <div className={`flex-1 min-h-0 flex-col ${visible ? "flex" : "hidden"}`}>
      <div
        className="relative flex-1 min-h-0 overflow-hidden"
        style={{ background: terminalThemesByMode[theme].background }}
      >
        {/* The padding lives on a wrapper: FitAddon sizes the grid from containerRef's own box. */}
        <div className={`h-full w-full ${surfacePaddingClassName}`}>
          <div ref={containerRef} className="h-full w-full" style={{ touchAction: "none" }} />
        </div>
        {/* A disconnect that lasts while the agent is still booting replaces the boot cover, and
            is opaque then so the half set up terminal underneath never shows. */}
        {overlayShown ? (
          <DisconnectedOverlay onReconnect={reconnect} fatalReason={fatalDisconnectReason} opaque={agentBooting} />
        ) : (
          agentBooting && (
            <AgentBootingOverlay
              providerLabel={
                instance.shellOnly === true
                  ? "Terminal"
                  : (PROVIDER_OPTIONS.find((option) => option.value === instance.provider)?.label ?? "Terminal")
              }
            />
          )
        )}
        {/* Both notices share one top-center stack (rather than each being independently
            absolutely-positioned at the same spot) because they CAN legitimately both be
            non-null at once: transientNotice (4007) deliberately survives a subsequent 4006
            close (see reconnectPolicy.test.ts), which is exactly when lastErrorReason gets
            set again - without stacking, the two would render on top of each other. */}
        <div className="absolute top-[10px] left-1/2 z-30 flex -translate-x-1/2 flex-col items-center gap-[6px]">
          {/* Non-blocking: a 4007 close (see reconnectPolicy.ts) means some input was dropped
              but the connection is still retrying normally, possibly without ever showing the
              full DisconnectedOverlay at all. Shown independently of it so the user sees it. */}
          {transientNotice !== null && (
            <div className="rounded-md border border-border-strong bg-surface px-[12px] py-[6px] text-[11.5px] text-txt-secondary shadow-lg">
              {transientNotice}
            </div>
          )}
          {notSent && (
            <div
              role="status"
              className="rounded-md border border-border-strong bg-surface px-[12px] py-[6px] text-[11.5px] text-txt-secondary shadow-lg"
            >
              {NOT_SENT_NOTICE}
            </div>
          )}
          {indicator !== "none" && fatalDisconnectReason === null && (
            <ReconnectIndicator reason={lastErrorReason ?? "Reconnecting..."} />
          )}
        </div>
        {showScrollToBottom && (
          <button
            type="button"
            onClick={handleScrollToBottomClick}
            aria-label="Scroll to bottom"
            title="Scroll to bottom"
            // z-10: xterm draws internal canvases (e.g. .xterm-link-layer) with their own
            // explicit z-index (up to 8, see @xterm/xterm/css/xterm.css) inside containerRef;
            // without a higher z-index of our own this sibling button sits behind them and
            // never receives (or shows through) a click.
            className={`absolute right-[18px] z-10 flex h-[30px] w-[30px] items-center justify-center rounded-full border border-border-strong bg-surface text-txt-secondary shadow-lg ${
              isMobile ? "bottom-[42px]" : "bottom-[64px]"
            }`}
          >
            ↓
          </button>
        )}
        {!isMobile && (
          <div className="absolute bottom-[16px] right-[18px] z-10 flex gap-[3px] rounded-[10px] border border-border-strong bg-surface p-[3px] shadow-[var(--shadow-1)]">
            <TerminalZoomButtons scope={activeScope} fallbackFontSize={instance.fontSize} className={floatingButtonClassName} />
          </div>
        )}
      </div>
      {/* On a phone the zoom buttons get their own row under xterm instead of floating over its
          last lines, where the agent's input sits. */}
      {isMobile && (
        <div className="flex h-[44px] shrink-0 items-center justify-end gap-[6px] px-[14px]" style={{ background: terminalThemesByMode[theme].background }}>
          <TerminalZoomButtons scope={activeScope} fallbackFontSize={MOBILE_DEFAULT_FONT_SIZE} />
        </div>
      )}
    </div>
  );
});

TerminalView.displayName = "TerminalView";
