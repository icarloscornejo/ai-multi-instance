import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, setUnauthorizedHandler, type LaunchEvent } from "./api";
import { ConnectionLostScreen } from "./components/ConnectionLostScreen";
import { DeleteConfirmModal } from "./components/DeleteConfirmModal";
import { EmptyState } from "./components/EmptyState";
import { GateScreen } from "./components/GateScreen";
import { HistoryView } from "./components/HistoryView";
import { InstanceRail } from "./components/InstanceRail";
import { MobileHome } from "./components/MobileHome";
import { MobileKeyBar } from "./components/MobileKeyBar";
import { MobileTerminalChrome, RenameField, SwitcherDialog } from "./components/MobileTerminalChrome";
import { Button } from "./components/primitives";
import type { OnRead } from "./hooks/usePhoneRow";
import { ConversationBoundary } from "./components/ConversationBoundary";
import { ConversationPanel } from "./components/ConversationPanel";
import { canRead, conversationFlags } from "../../server/src/conversationFlags";
import { DetailsTab, RemoteOrchestratorView, SessionTabs, ViewTopbar, WorkspaceInspector, type SessionTabKey } from "./components/WorkspaceViews";
import { NeedsYou } from "./components/NeedsYou";
import { isOpenOldestKey, listNeeds, reportedTurns, yourTurn, type Need } from "./needsYou";
import { conductorName, remoteId, type RemoteOrchestrator } from "./railGroups";
import { NewInstanceModal } from "./components/NewInstanceModal";
import { RequiredUpdateBanner } from "./components/RequiredUpdateBanner";
import { RestartConfirmModal } from "./components/RestartConfirmModal";
import { ServerErrorScreen } from "./components/ServerErrorScreen";
import { SetupScreen } from "./components/SetupScreen";
import { InspectorContent, Sidebar } from "./components/Sidebar";
import { TerminalView, type TerminalViewHandle } from "./components/TerminalView";
import { UpdateScreen } from "./components/UpdateScreen";
import { useIsMobile, useMediaQuery } from "./hooks/useIsMobile";
import {
  getHostCollapsedOrchestrators,
  getHostInspectorVisible,
  preferredView,
  removeBoardChoice,
  setHostCollapsedOrchestrators,
  setHostInspectorVisible,
  setHostInstanceView,
} from "./hostPrefs";
import { TextSizeButtons } from "./components/TextSizeButtons";
import { WorkspaceHeader } from "./components/WorkspaceHeader";
import { isPlainTerminal, sessionStatus } from "./liveStatusFormatting";
import { SessionPanel } from "./components/SessionPanel";
import { useFocusCycle } from "./focus";
import { SendInputContext } from "./components/ExternalData";
import { adjacentChild } from "./childSession";
import { useLiveStatus } from "./hooks/useLiveStatus";
import { useAgentStates } from "./hooks/useAgentStates";
import { useNotifications } from "./hooks/useNotifications";
import { notificationsActive } from "./notifications";
import { usePrEvents } from "./hooks/usePrEvents";
import { useVisualViewport } from "./hooks/useVisualViewport";
import { useWakeLock } from "./hooks/useWakeLock";
import { useWakeRetry } from "./hooks/useWakeRetry";
import {
  applyThemePreference,
  getInitialTheme,
  getInitialThemePreference,
  nextThemePreference,
  persistThemePreference,
  type Theme,
  type ThemePreference,
} from "./theme";
import { getInitialKeyBarPrefs, persistKeyBarPrefs, type KeyBarPref } from "./keyBar";
import {
  getInitialRestoreTarget,
  persistRestoreTargetToSession,
  resolveRestoredScreen,
  type MobileScreen,
} from "./mobileSession";
import { reconcileFetchedInstances, shouldApplyRefresh } from "./instanceSync";
import { retryDelayMs } from "./retry";
import { restartNotice, shouldApplyLateNotice, type RestartNotice } from "./restartAction";
import { AgentEntriesContext, conductorsOf, shownState, StatesStaleContext } from "./agentState";
import type {
  ChildState,
  CreateInstancePayload,
  DashboardConfig,
  Instance,
  UpdateInstancePayload,
  UpdateStatus,
} from "./types";

// Most load failures (tsx watch restarting the server during a self-update) resolve on the
// very next retry, well under this delay, so the full-screen ConnectionLostScreen/
// ServerErrorScreen is held back instead of shown immediately: flashing it for a blip that
// clears in a few hundred ms is just noise. A real outage still surfaces it soon enough.
const LOAD_FAILURE_DISPLAY_DELAY_MS = 1_500;

// How often a visible tab re-reads the instance list so a change made from another device
// (create, delete, rename, reorder) shows up without a manual reload.
const INSTANCES_REFRESH_INTERVAL_MS = 5_000;
// A GET that hangs (slow tunnel, dead connection) must not hold the single in-flight slot
// forever, or every later poll would be skipped and the tab would never resync.
const INSTANCES_REFRESH_TIMEOUT_MS = 10_000;
// Carlos: waiting longer than this for a restart answer feels stuck. The server keeps going if
// it is slower; the notice then says to check the terminal.
const RESTART_ANSWER_DEADLINE_MS = 10_000;
const RESTART_NOTICE_VISIBLE_MS = 6_000;

export function App() {
  const [config, setConfig] = useState<DashboardConfig | null>(null);
  const [instances, setInstances] = useState<Instance[]>([]);
  const [activeInstanceId, setActiveInstanceId] = useState<string | null>(null);
  const [isNewInstanceModalOpen, setIsNewInstanceModalOpen] = useState<boolean>(false);
  // On mobile Settings owns a history entry; read here to survive a reload.
  const [settingsOpen, setSettingsOpen] = useState<boolean>(() => window.history.state?.settings === true);
  const settingsOpenRef = useRef<boolean>(false);
  settingsOpenRef.current = settingsOpen;
  const [updateViewOpen, setUpdateViewOpen] = useState<boolean>(false);
  const [autoApplyOnOpen, setAutoApplyOnOpen] = useState<boolean>(false);
  const [deleteRequest, setDeleteRequest] = useState<Instance | null>(null);
  const [restartRequest, setRestartRequest] = useState<Instance | null>(null);
  // The state file vanishes after /exit and reappears for the new process while the request is
  // still running, so the button is gated by this flag, not by the agent state.
  const [restartingInstanceIds, setRestartingInstanceIds] = useState<ReadonlySet<string>>(new Set());
  const [restartNoticeShown, setRestartNoticeShown] = useState<RestartNotice | null>(null);
  // Which restart the shown notice belongs to, so a late answer never overwrites another restart's notice.
  const restartNoticeOwner = useRef<string | null>(null);
  const restartSequence = useRef(0);
  const [loadFailure, setLoadFailure] = useState<"connection" | "server" | null>(null);
  // Mirrors loadFailure for the wake-retry handler below, which is registered once and
  // would otherwise close over the initial (stale) value instead of the live one.
  const loadFailureRef = useRef<"connection" | "server" | null>(null);
  loadFailureRef.current = loadFailure;
  const loadRetryAttemptRef = useRef<number>(0);
  const loadRetryTimeoutIdRef = useRef<number | undefined>(undefined);
  // See LOAD_FAILURE_DISPLAY_DELAY_MS: holds the pending "show the failure screen" timer so
  // a retry that succeeds before it fires can cancel it instead of the screen flashing on.
  const loadFailureDisplayTimeoutIdRef = useRef<number | undefined>(undefined);
  const loadRef = useRef<() => void>(() => undefined);
  const [gateOpen, setGateOpen] = useState<boolean>(false);
  // Mirrors gateOpen for the pageshow handler below, which is registered once and would
  // otherwise close over the initial (stale) value instead of the live one.
  const gateOpenRef = useRef<boolean>(false);
  gateOpenRef.current = gateOpen;
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null);
  const [applyDeadline, setApplyDeadline] = useState<number | null>(null);
  const [countdownMs, setCountdownMs] = useState<number>(0);
  const [applying, setApplying] = useState<boolean>(false);
  // Mirror applying/updateViewOpen for the background poll effect below, which has an
  // empty dependency array and would otherwise close over stale (initial) values.
  const applyingRef = useRef<boolean>(false);
  applyingRef.current = applying;
  const updateViewOpenRef = useRef<boolean>(false);
  updateViewOpenRef.current = updateViewOpen;
  const autoApplyFiredRef = useRef<boolean>(false);
  const [theme, setTheme] = useState<Theme>(getInitialTheme);
  const [themePreference, setThemePreference] = useState<ThemePreference>(getInitialThemePreference);
  const [keyBarPrefs, setKeyBarPrefs] = useState<KeyBarPref[]>(getInitialKeyBarPrefs);
  const isMobile: boolean = useIsMobile();
  // Restored synchronously from sessionStorage, but ONLY when the initial isMobile value is
  // true: `isMobile` above is already settled for this render by the time this initializer runs,
  // so a desktop load never picks up a stale "terminal" from a previous mobile session - without
  // that guard, a desktop tab could start hidden-but-"terminal" internally and jump straight into
  // it the moment the window narrows past the mobile breakpoint. Whether this restored screen is
  // still valid (does the remembered instance actually exist) can't be known yet at this point -
  // instances haven't loaded - so that correction happens once load() resolves, see
  // instancesLoaded below.
  const [mobileScreen, setMobileScreen] = useState<MobileScreen>(() =>
    isMobile ? getInitialRestoreTarget().screen : "home"
  );
  // True once the initial instances list has actually loaded (see load()'s success branch
  // below). Gates two things that would otherwise be wrong during the loading window: the
  // terminal-with-no-instance fallback (350ish lines down) and the sessionStorage/history sync
  // effect (just below it) - both need to know the real instance list before they can safely act,
  // or they'd wrongly treat "still loading" the same as "there is no such instance".
  const [instancesLoaded, setInstancesLoaded] = useState<boolean>(false);
  // Live mirrors for refreshInstances below, which is reached from a registered-once interval
  // and wake handler and would otherwise close over the values from the render it was created in
  // (an activeInstanceId of null from mount would make the first refresh deselect everything).
  const instancesRef = useRef<Instance[]>([]);
  instancesRef.current = instances;
  const activeInstanceIdRef = useRef<string | null>(null);
  activeInstanceIdRef.current = activeInstanceId;
  const instancesLoadedRef = useRef<boolean>(false);
  instancesLoadedRef.current = instancesLoaded;
  const isMobileRef = useRef<boolean>(isMobile);
  isMobileRef.current = isMobile;
  const mobileScreenRef = useRef<MobileScreen>(mobileScreen);
  mobileScreenRef.current = mobileScreen;
  // Guard state for refreshInstances (see shouldApplyRefresh): `syncGeneration` moves whenever a
  // refresh or a local mutation starts or ends, `pendingMutations` counts local mutations still
  // in flight, and `refreshInFlight` keeps a single GET going at a time so a slow connection's
  // response is never invalidated by the next tick before it can land.
  const syncGenerationRef = useRef<number>(0);
  const pendingMutationsRef = useRef<number>(0);
  const refreshInFlightRef = useRef<boolean>(false);
  // True while the desktop rail has an inline rename open; suppresses the active terminal's
  // own visibility-focus so a rename on a just-selected row doesn't lose focus to xterm two
  // rAF later (see TerminalView's suppressAutoFocus prop).
  const [railEditingActive, setRailEditingActive] = useState<boolean>(false);

  // Wide desktop docks the inspector and remembers the person's choice on this device. At 1150
  // px and below it is an overlay that starts closed on every visit: opening it there is never
  // saved, so it can neither stick open nor hide the docked inspector on a wide screen later.
  const isNarrowDesktop: boolean = useMediaQuery("(max-width: 1150px)");
  const [inspectorChoice, setInspectorChoice] = useState<boolean | null>(getHostInspectorVisible);
  const [narrowInspectorOpen, setNarrowInspectorOpen] = useState<boolean>(false);
  useEffect(() => {
    setNarrowInspectorOpen(false);
  }, [isNarrowDesktop]);
  const inspectorOpen: boolean = isNarrowDesktop ? narrowInspectorOpen : (inspectorChoice ?? true);
  const toggleInspector = (): void => {
    if (isNarrowDesktop) {
      setNarrowInspectorOpen(!inspectorOpen);
      return;
    }
    setInspectorChoice(!inspectorOpen);
    setHostInspectorVisible(!inspectorOpen);
  };
  const terminalHandlesRef = useRef<Map<string, TerminalViewHandle>>(new Map());
  const { keyboardOpen, height: visualViewportHeight } = useVisualViewport();
  // A phone held sideways is wider than the mobile breakpoint and has a keyboard all the same.
  const touchScreen: boolean = useMediaQuery("(pointer: coarse)");
  // The panel's child while its Terminal tab is up.
  const [panelTerminalId, setPanelTerminalId] = useState<string | null>(null);
  // A child shown in the side panel over the current screen. Everything keys on panelChild, so
  // a child that vanished never leaves an empty overlay.
  // Restored on a reload, so the history entry never outlives its panel.
  const [panelId, setPanelId] = useState<string | null>(() => window.history.state?.panel ?? null);
  const panelOpenerRef = useRef<HTMLElement | null>(null);
  // Set when the delete dialog was opened by the panel's Cancel; it outlives the child there.
  const [deleteFromPanel, setDeleteFromPanel] = useState<boolean>(false);
  const panelChild: Instance | undefined = instances.find(
    (candidate) => candidate.id === panelId && candidate.parentId !== undefined
  );
  useWakeLock(isMobile && (mobileScreen === "terminal" || panelChild !== undefined));
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusCycle(panelRef, panelChild !== undefined || deleteFromPanel);
  // Quick answers in the side panel and the inspector type into that session's own terminal.
  const sendToTerminal = useCallback(
    (instanceId: string, data: string, options?: { confirmed: boolean }): boolean =>
      terminalHandlesRef.current.get(instanceId)?.sendInput(data, options) ?? false,
    [],
  );
  const sendKeyToPanel = (data: string): void => {
    sendToTerminal(panelChild?.id ?? "", data);
  };

  // A hidden tab keeps polling only to notify, and never behind the password gate.
  const pollWhileHidden = useCallback((): boolean => !gateOpenRef.current && notificationsActive(), []);
  const { agentStates, agentEntries, loaded: agentStatesLoaded, stale: statesStale } = useAgentStates(instancesLoaded, pollWhileHidden);
  // Kept across polls, so a reported wait has one start. Running it twice changes nothing.
  const turnsRef = useRef<Record<string, string>>({});
  turnsRef.current = reportedTurns(turnsRef.current, agentEntries, Date.now());
  const needs: Need[] = listNeeds(agentEntries, instances, turnsRef.current);
  const needCount: number = yourTurn(needs).length;
  const conductors = conductorsOf(agentEntries);
  // Which orchestrators and conductors are closed, shared by the rail and both homes.
  const [collapsedIds, setCollapsedIds] = useState<string[]>(getHostCollapsedOrchestrators);
  const toggleGroup = (id: string): void => {
    const next: string[] = collapsedIds.includes(id) ? collapsedIds.filter((other) => other !== id) : [...collapsedIds, id];
    setCollapsedIds(next);
    setHostCollapsedOrchestrators(next);
  };
  // The other computer's orchestrator on screen. Kept as data, so it stays if its drivers go away.
  const [remote, setRemote] = useState<RemoteOrchestrator | null>(() => window.history.state?.remote ?? null);
  // The view covering the terminals. On mobile it owns a browser history entry, so Back closes it.
  // Read here to survive a reload.
  const [view, setView] = useState<"needs" | "history" | "workspace" | "remote" | null>(() => window.history.state?.view ?? null);
  const viewRef = useRef(view);
  viewRef.current = view;
  // The orchestrator whose Details opened History; undefined from the rail or the mobile home. Kept
  // as an id in the history entry too, so a reload keeps the scope.
  const [historyParentId, setHistoryParentId] = useState<string | undefined>(() => window.history.state?.historyParent);
  const historyParent: Instance | undefined = instances.find((candidate) => candidate.id === historyParentId);
  // The tab open now and its session; any other session opens with its preferred view.
  const [sessionTab, setSessionTab] = useState<{ instanceId: string; key: SessionTabKey } | null>(null);
  const [tabKeyboardFocus, setTabKeyboardFocus] = useState<boolean>(false);
  // The phone's session switcher.
  const [switcherOpen, setSwitcherOpen] = useState<boolean>(false);
  // The thread's scroll goes to the phone's row through a ref, so the row's changes draw only the row.
  const readRef = useRef<OnRead | null>(null);
  const onRead = useCallback<OnRead>((moved, top) => readRef.current?.(moved, top), []);
  // What the chips say. agentStates stays the hook's word, which restart and answers depend on.
  const shownStates: Record<string, ChildState> = Object.fromEntries(
    // The answer's `conductors` key is no entry and matches no instance.
    Object.entries(agentEntries).map(([instanceId, entry]) => [instanceId, shownState(entry) as ChildState]),
  );

  useEffect(removeBoardChoice, []);

  // The terminal screen of the active session, where the session tabs live.
  const sessionInstance: Instance | undefined = instances.find((candidate) => candidate.id === activeInstanceId);
  const sessionShown: boolean =
    view === null && (!isMobile || mobileScreen === "terminal") && sessionInstance !== undefined;
  const wantedTab: SessionTabKey =
    !sessionShown || sessionInstance === undefined
      ? "terminal"
      : // Details is no tab on desktop: a carried one reads as the preferred view.
        sessionTab?.instanceId === sessionInstance.id && (isMobile || sessionTab.key !== "details")
        ? sessionTab.key
        : preferredView(sessionInstance.id, sessionInstance.provider);
  // The server enforces the flags; this only keeps the tab of a turned off view out of sight.
  const conversationFlagsNow = conversationFlags(config?.conversation);
  const readsSession: boolean =
    sessionInstance === undefined ||
    (canRead(conversationFlagsNow, sessionInstance.provider) && !isPlainTerminal(sessionInstance));
  const shownTab: SessionTabKey = wantedTab === "conversation" && !readsSession ? "terminal" : wantedTab;
  // A failed read leaves the tab: the server still refuses it.
  const refreshConfig = (): void => void api.getConfig().then(setConfig, () => undefined);
  const detailsShown: boolean = shownTab === "details";
  const conversationShown: boolean = shownTab === "conversation";
  // The tabs can go away while focused, and React reports no blur then.
  useEffect(() => {
    if (!sessionShown) setTabKeyboardFocus(false);
  }, [sessionShown]);
  // From a conversation to its terminal: the focus lands on the tab, and stays there. A pending
  // request sends it into the terminal instead, where the answer is typed.
  const openTerminalTab = (focusTerminal?: boolean): void => {
    // Only for now: a conversation that cannot be shown keeps the stored choice.
    setSessionTab(activeInstanceId === null ? null : { instanceId: activeInstanceId, key: "terminal" });
    setTabKeyboardFocus(!focusTerminal);
    if (focusTerminal) setPendingFocusId(activeInstanceId);
    else document.querySelector<HTMLElement>('[aria-label="Session views"] [role="tab"]')?.focus();
  };
  // The terminal to focus once it is on screen.
  const [pendingFocusId, setPendingFocusId] = useState<string | null>(null);
  useEffect(() => {
    if (pendingFocusId === null) return;
    const onScreen: boolean =
      panelChild !== undefined
        ? panelTerminalId === pendingFocusId
        : shownTab === "terminal" && activeInstanceId === pendingFocusId;
    if (!onScreen) return;
    terminalHandlesRef.current.get(pendingFocusId)?.focus();
    setPendingFocusId(null);
  }, [pendingFocusId, panelChild, panelTerminalId, shownTab, activeInstanceId]);

  // Single live-status poll for the active instance, shared by the top bar and Details. Off on
  // mobile unless the Details tab shows: the phone's row runs its own.
  const { liveStatus: activeLiveStatus, gitBranch: activeGitBranch } = useLiveStatus(
    activeInstanceId ?? "",
    activeInstanceId !== null && (!isMobile || detailsShown)
  );
  const prEvents = usePrEvents(instancesLoaded);

  const updateRequired: boolean =
    updateStatus?.requiredUpdate === true && updateStatus.updateAvailable === true;

  // Resolves and applies themePreference (mirroring "system" into the resolved `theme` via
  // onThemeChange), and keeps it synced live as the OS preference changes
  useEffect(() => {
    persistThemePreference(themePreference);
    return applyThemePreference(themePreference, setTheme);
  }, [themePreference]);

  useEffect(() => {
    persistKeyBarPrefs(keyBarPrefs);
  }, [keyBarPrefs]);

  // Any request hitting a 401 (not just the initial load) flips the app into the
  // password gate; the login page IS the app, so nothing else needs to change here
  useEffect(() => {
    setUnauthorizedHandler(() => setGateOpen(true));
    return () => setUnauthorizedHandler(null);
  }, []);

  // Mobile back-navigation out of a terminal (history.back()) can land the browser on a
  // bfcache snapshot of this same page frozen from before the post-login reload, replaying
  // a stale gateOpen=true instead of the live (unlocked) state. Forcing a real reload in
  // that specific case is the standard fix: it's exactly what a manual refresh already does.
  // Every other bfcache restore (backgrounding the tab and coming back, the common mobile
  // case) must NOT reload: the React tree and the terminal's xterm buffer survived in
  // memory untouched, so reloading here would only throw away real state (which instance/
  // screen you were on) for no reason.
  useEffect(() => {
    const handlePageShow = (event: PageTransitionEvent): void => {
      if (event.persisted && gateOpenRef.current) {
        window.location.reload();
      }
    };
    window.addEventListener("pageshow", handlePageShow);
    return () => window.removeEventListener("pageshow", handlePageShow);
  }, []);

  // The server briefly drops off (tsx watch restarts it) while an update is applying,
  // so a failed initial load keeps retrying instead of stranding the user on a dead end
  useEffect(() => {
    let cancelled: boolean = false;

    const load = (): void => {
      Promise.all([api.getConfig(), api.listInstances()])
        .then(([loadedConfig, loadedInstances]) => {
          if (cancelled) {
            return;
          }
          loadRetryAttemptRef.current = 0;
          window.clearTimeout(loadFailureDisplayTimeoutIdRef.current);
          loadFailureDisplayTimeoutIdRef.current = undefined;
          setLoadFailure(null);
          setConfig(loadedConfig);
          setInstances(loadedInstances);
          // On mobile, a per-tab session target (sessionStorage) takes priority over the
          // global "last viewed instance" (localStorage): that's what keeps two mobile tabs on
          // different instances from restoring the same one (see mobileSession.ts's header
          // comment). Desktop never had a session target to begin with, so it always falls
          // through to the global one, unchanged from before.
          const sessionTarget = isMobile ? getInitialRestoreTarget() : null;
          const sessionInstanceExists: boolean =
            sessionTarget?.instanceId !== null &&
            sessionTarget !== null &&
            loadedInstances.some((candidate) => candidate.id === sessionTarget.instanceId);
          const rememberedId: string | null =
            sessionInstanceExists && sessionTarget !== null
              ? sessionTarget.instanceId
              : localStorage.getItem("ccdash.activeInstanceId");
          const rememberedInstance: Instance | undefined = loadedInstances.find(
            (candidate) => candidate.id === rememberedId
          );
          const initialInstance: Instance | undefined = rememberedInstance ?? loadedInstances[0];
          setActiveInstanceId(initialInstance?.id ?? null);
          // Corrects the synchronous, optimistic restoration from mount (mobileScreen's own
          // useState initializer): that one couldn't yet know whether the remembered instance
          // still exists, only what was saved. resolveRestoredScreen degrades to home when it
          // doesn't - a deleted instance is not a terminal worth showing.
          if (sessionTarget !== null) {
            setMobileScreen(resolveRestoredScreen(sessionTarget, sessionInstanceExists));
          }
          setInstancesLoaded(true);
        })
        .catch((error: Error) => {
          if (cancelled) {
            return;
          }
          if (error instanceof ApiError && error.status === 401) {
            // Not a dead server, just a missing/expired auth cookie: the onUnauthorized
            // handler above already opens the gate, so no reconnect-retry loop here
            return;
          }
          // An ApiError means the server responded (even if with a 4xx/5xx); anything else
          // (fetch's TypeError) means the server never answered at all
          const failureType: "connection" | "server" = error instanceof ApiError ? "server" : "connection";
          if (loadFailureRef.current !== null) {
            // Already on-screen (retries have been failing past the delay below): reflect
            // the current failure type immediately instead of waiting out another delay.
            setLoadFailure(failureType);
          } else if (loadFailureDisplayTimeoutIdRef.current === undefined) {
            loadFailureDisplayTimeoutIdRef.current = window.setTimeout(() => {
              loadFailureDisplayTimeoutIdRef.current = undefined;
              setLoadFailure(failureType);
            }, LOAD_FAILURE_DISPLAY_DELAY_MS);
          }
          loadRetryTimeoutIdRef.current = window.setTimeout(load, retryDelayMs(loadRetryAttemptRef.current));
          loadRetryAttemptRef.current += 1;
        });
    };

    loadRef.current = load;
    load();
    return () => {
      cancelled = true;
      window.clearTimeout(loadRetryTimeoutIdRef.current);
      window.clearTimeout(loadFailureDisplayTimeoutIdRef.current);
    };
  }, []);

  // Re-reads the instance list so this tab converges with what other devices did. Background
  // and best-effort: a failure is ignored (the initial load owns the retry/error screens, and
  // a 401 already opens the gate through the unauthorized handler), the next tick tries again.
  const refreshInstances = useCallback((): void => {
    if (
      !instancesLoadedRef.current ||
      (document.hidden && (gateOpenRef.current || !notificationsActive())) ||
      refreshInFlightRef.current ||
      pendingMutationsRef.current > 0
    ) {
      return;
    }
    refreshInFlightRef.current = true;
    syncGenerationRef.current += 1;
    const capturedGeneration: number = syncGenerationRef.current;
    api
      .listInstances(AbortSignal.timeout(INSTANCES_REFRESH_TIMEOUT_MS))
      .then((fetchedInstances) => {
        if (!shouldApplyRefresh(capturedGeneration, syncGenerationRef.current, pendingMutationsRef.current)) {
          return;
        }
        const reconciled = reconcileFetchedInstances(
          instancesRef.current,
          fetchedInstances,
          activeInstanceIdRef.current
        );
        if (reconciled.instances !== instancesRef.current) {
          setInstances(reconciled.instances);
        }
        if (reconciled.activeInstanceId !== activeInstanceIdRef.current) {
          setActiveInstanceId(reconciled.activeInstanceId);
        }
        // The terminal it was showing is gone: send mobile home explicitly, otherwise the
        // next thing typed on the key bar would land in whatever terminal is left.
        if (reconciled.activeRemoved && isMobileRef.current && mobileScreenRef.current === "terminal") {
          setMobileScreen("home");
        }
      })
      .catch(() => undefined)
      .finally(() => {
        refreshInFlightRef.current = false;
      });
  }, []);

  useEffect(() => {
    if (!instancesLoaded) {
      return;
    }
    const intervalId: number = window.setInterval(refreshInstances, INSTANCES_REFRESH_INTERVAL_MS);
    return () => {
      window.clearInterval(intervalId);
      // Invalidate a response still in flight so it cannot land after this effect is gone.
      syncGenerationRef.current += 1;
    };
  }, [instancesLoaded, refreshInstances]);

  // Wraps every local create/update/reorder/delete request. While one is pending no refresh
  // starts, and a refresh that began earlier is invalidated both when the mutation starts and
  // when it ends, so a GET the server answered before committing the change can never roll the
  // change back (or bring a just-deleted instance back).
  const trackMutation = useCallback(async <T,>(run: () => Promise<T>): Promise<T> => {
    pendingMutationsRef.current += 1;
    syncGenerationRef.current += 1;
    try {
      return await run();
    } finally {
      pendingMutationsRef.current -= 1;
      syncGenerationRef.current += 1;
    }
  }, []);

  // While a load failure is being retried on a backoff timer, coming back to the
  // foreground (or the network coming back) should not have to wait out the rest of
  // that delay: retry immediately and reset the backoff, same as a fresh failure would.
  // With no failure pending, coming back to the foreground is exactly when this tab is most
  // likely to be behind what other devices did, so it refreshes the instance list instead.
  useWakeRetry(() => {
    if (loadFailureRef.current === null) {
      refreshInstances();
      return;
    }
    window.clearTimeout(loadRetryTimeoutIdRef.current);
    loadRetryAttemptRef.current = 0;
    loadRef.current();
  });

  // Keeps updateStatus fresh in the background so the toolbar indicator, popover, and
  // mandatory-update banner reflect reality without the user opening the Update screen.
  // Skips polling while the tab is hidden (each check runs a git fetch against GitHub, and
  // a forgotten background tab shouldn't burn through rate limits) and fires one right away
  // when the tab becomes visible again instead of waiting out the rest of the interval.
  // Also skips while an apply is in flight or the Update screen is open: applyUpdate() holds
  // a server-side mutex and returns a stale snapshot to concurrent checks, so a poll landing
  // mid-apply could overwrite fresh state with an outdated "update available" for a commit
  // that is, by the time the response arrives, already applied.
  useEffect(() => {
    let cancelled: boolean = false;
    const poll = (): void => {
      if (document.hidden || applyingRef.current || updateViewOpenRef.current) {
        return;
      }
      api
        .checkForUpdate()
        .then((freshStatus) => {
          // A poll already in flight when an apply started isn't stopped by the guard
          // above (that only blocks new polls from firing); re-check here too so its
          // stale response, arriving after the fact, can't overwrite the fresh status.
          if (!cancelled && !applyingRef.current && !updateViewOpenRef.current) {
            setUpdateStatus(freshStatus);
          }
        })
        .catch(() => undefined);
    };
    const handleVisibilityChange = (): void => {
      if (!document.hidden) {
        poll();
      }
    };
    poll();
    const intervalId: number = window.setInterval(poll, 30_000);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, []);

  const applyUpdateNow = useCallback(async (): Promise<void> => {
    if (applying) {
      return;
    }
    setApplying(true);
    autoApplyFiredRef.current = true;
    setApplyDeadline(null);
    try {
      const resultStatus: UpdateStatus = await api.applyUpdate();
      setUpdateStatus(resultStatus);
      if (resultStatus.blockedReason !== null) {
        setUpdateViewOpen(true);
      }
    } catch {
      setUpdateViewOpen(true);
    } finally {
      setApplying(false);
    }
  }, [applying]);

  // "Update now" from the banner or popover should show the update screen applying
  // rather than installing silently in the background
  const openUpdateScreenAndApply = useCallback((): void => {
    setAutoApplyOnOpen(true);
    setUpdateViewOpen(true);
  }, []);

  // Arms a 5-minute deadline the first time a required update appears, and disarms it
  // (re-allowing a future arm) once the requirement clears, e.g. after a successful apply
  useEffect(() => {
    if (updateRequired && applyDeadline === null && !autoApplyFiredRef.current) {
      setApplyDeadline(Date.now() + 5 * 60 * 1000);
    }
    if (!updateRequired) {
      setApplyDeadline(null);
      autoApplyFiredRef.current = false;
    }
  }, [updateRequired, applyDeadline]);

  // Ticks the live countdown and fires the forced install exactly once at zero
  useEffect(() => {
    if (applyDeadline === null) {
      setCountdownMs(0);
      return;
    }
    const tick = (): void => {
      const remainingMs: number = Math.max(0, applyDeadline - Date.now());
      setCountdownMs(remainingMs);
      if (remainingMs === 0 && !autoApplyFiredRef.current) {
        void applyUpdateNow();
      }
    };
    tick();
    const intervalId: number = window.setInterval(tick, 250);
    return () => window.clearInterval(intervalId);
  }, [applyDeadline, applyUpdateNow]);

  useEffect(() => {
    if (activeInstanceId !== null) {
      localStorage.setItem("ccdash.activeInstanceId", activeInstanceId);
    }
  }, [activeInstanceId]);

  // The one place that keeps sessionStorage AND window.history.state in sync with React state,
  // instead of every call site (enterMobileTerminal, MobileTerminalChrome's onSelectInstance,
  // confirmDelete picking a fallback instance, ...) having to remember to do it. Reacting to
  // STATE rather than to specific callbacks is what makes this correct regardless of which of
  // those call sites actually changed activeInstanceId - see mobileSession.ts's header comment
  // for why the target has to include instanceId, not just the screen, and this repo's git
  // history (699ac35 -> this change) for the race this replaces: writing on every render
  // (including the very first, before load() had resolved anything) used to overwrite the real
  // stored target with "home"/null before it was ever read back.
  //
  // Gated on instancesLoaded so it never runs during the ambiguous window between mount and
  // load() resolving: if a crash happens in that window, the next load simply restores whatever
  // was there from the START of this session, which is exactly as good as before this feature
  // existed - never worse.
  useEffect(() => {
    if (!isMobile || !instancesLoaded) {
      return;
    }
    persistRestoreTargetToSession({ screen: mobileScreen, instanceId: activeInstanceId });

    const desiredHistoryState = mobileScreen === "terminal" ? { mobileScreen: "terminal", instanceId: activeInstanceId } : null;
    const currentHistoryState = window.history.state as
      | { mobileScreen?: unknown; instanceId?: unknown; view?: unknown; settings?: unknown }
      | null;
    // A view's or Settings' entry sits on top of the terminal's: pushing over it (a reload on
    // one) would leave a Back that changes nothing.
    if (desiredHistoryState === null || currentHistoryState?.view !== undefined || currentHistoryState?.settings !== undefined) {
      return;
    }
    if (currentHistoryState?.mobileScreen !== "terminal") {
      // Home -> terminal: exactly one new entry, so a single Back always lands on home.
      window.history.pushState(desiredHistoryState, "");
    } else if (currentHistoryState.instanceId !== desiredHistoryState.instanceId) {
      // Already viewing a terminal, just switched instance: update the CURRENT entry instead of
      // pushing another one, or every instance switch would pile up a new Back stop.
      window.history.replaceState(desiredHistoryState, "");
    }
  }, [isMobile, instancesLoaded, mobileScreen, activeInstanceId]);

  // Hardware/gesture back and forward share this one handler. Derives both the screen AND which
  // instance from event.state (pushed/replaced by the effect above) instead of always forcing
  // "home": that old behavior made Forward, after a Back out of a terminal, do nothing useful.
  useEffect(() => {
    const handlePopState = (event: PopStateEvent): void => {
      const state = event.state as
        | {
            mobileScreen?: unknown;
            instanceId?: unknown;
            view?: "needs" | "history" | "remote";
            remote?: RemoteOrchestrator;
            historyParent?: string;
            panel?: string;
            settings?: boolean;
          }
        | null;
      const leftSettings: boolean = settingsOpenRef.current && state?.settings !== true;
      setSettingsOpen(state?.settings === true);
      if (leftSettings) {
        // Nothing underneath changed while Settings was up, except a session picked from a
        // notification: keep it, and bring the terminal's entry in line with it.
        if (viewRef.current === null && mobileScreenRef.current === "terminal") {
          const entry = { mobileScreen: "terminal", instanceId: activeInstanceIdRef.current };
          if (state?.mobileScreen === "terminal") window.history.replaceState({ ...state, ...entry }, "");
          else window.history.pushState(entry, "");
        }
        return;
      }
      setView(state?.view ?? null);
      setRemote(state?.remote ?? null);
      setHistoryParentId(state?.historyParent);
      setPanelId(state?.panel ?? null);
      if (state?.mobileScreen === "terminal") {
        setMobileScreen("terminal");
        if (typeof state.instanceId === "string") {
          setActiveInstanceId(state.instanceId);
        }
      } else {
        setMobileScreen("home");
      }
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  // Deleting the last-viewed instance (or closing it) can leave activeInstanceId null, or
  // pointing at an instance that no longer exists (e.g. popstate restoring a stale entry for one
  // deleted meanwhile), while still "inside" the terminal screen; fall back to home rather than
  // show nothing. Gated on instancesLoaded for the same reason as the sync effect above: during
  // the loading window activeInstanceId is legitimately still settling, not actually invalid.
  useEffect(() => {
    if (!isMobile || !instancesLoaded || mobileScreen !== "terminal") {
      return;
    }
    const activeInstanceStillExists: boolean = instances.some((candidate) => candidate.id === activeInstanceId);
    if (!activeInstanceStillExists) {
      setMobileScreen("home");
    }
  }, [isMobile, instancesLoaded, mobileScreen, activeInstanceId, instances]);

  // Update is not user-reachable on mobile: no toolbar/rail to host a "check for updates"
  // entry point there, and the small screen isn't a good fit for the commit-comparison UI.
  // A required update still applies itself automatically via the countdown effect below,
  // regardless of screen size; only the optional, user-initiated path is unavailable here.

  // History/sessionStorage sync is handled entirely by the effect above, reacting to state - this
  // only needs to set the state itself.
  const enterMobileTerminal = useCallback((instanceId: string): void => {
    setActiveInstanceId(instanceId);
    setMobileScreen("terminal");
  }, []);

  const closeMobileTerminal = useCallback((): void => {
    window.history.back();
  }, []);

  const sendKeyToActiveTerminal = useCallback(
    (data: string): void => {
      if (activeInstanceId === null) {
        return;
      }
      terminalHandlesRef.current.get(activeInstanceId)?.sendInput(data);
    },
    [activeInstanceId]
  );

  const agentEntriesRef = useRef(agentEntries);
  agentEntriesRef.current = agentEntries;
  // The one way to go to a session (rail, Needs you, N, create): it also closes the open view,
  // even when the session picked is already the active one. One that needs the person opens on
  // its terminal.
  const openSession = useCallback(
    (instanceId: string): void => {
      setView(null);
      setPanelId(null);
      setSessionTab(agentEntriesRef.current[instanceId]?.needSince === undefined ? null : { instanceId, key: "terminal" });
      // A shortcut goes to a session with the focus still on a tab: its terminal takes it.
      setTabKeyboardFocus(false);
      if (isMobileRef.current) {
        // The view's or panel's entry becomes the terminal's, so Back skips what was left.
        // Not while Settings is up: its own entry stays until Settings is left.
        if (!settingsOpenRef.current && (window.history.state?.view !== undefined || window.history.state?.panel !== undefined)) {
          window.history.replaceState({ mobileScreen: "terminal", instanceId }, "");
        }
        enterMobileTerminal(instanceId);
      } else {
        setActiveInstanceId(instanceId);
      }
    },
    [enterMobileTerminal]
  );

  // Answering a need means its terminal.
  const openNeed = useCallback(
    (instanceId: string): void => {
      openSession(instanceId);
      setSessionTab({ instanceId, key: "terminal" });
    },
    [openSession]
  );

  // The session panel's "Open full": the same tab, full size.
  const openFull = (instanceId: string, key: SessionTabKey): void => {
    openSession(instanceId);
    setSessionTab({ instanceId, key });
  };

  // A child opens over the current screen; any other session opens as before.
  const openPanel = (instanceId: string): void => {
    if (instancesRef.current.find((candidate) => candidate.id === instanceId)?.parentId === undefined) {
      openNeed(instanceId);
      return;
    }
    panelOpenerRef.current = document.activeElement as HTMLElement | null;
    if (isMobile) window.history.pushState({ ...window.history.state, panel: instanceId }, "");
    setPanelId(instanceId);
  };

  const closePanel = (): void => {
    // Consumes the entry the panel pushed; popstate then clears it.
    if (window.history.state?.panel !== undefined) window.history.back();
    else setPanelId(null);
  };
  const closePanelRef = useRef(closePanel);
  closePanelRef.current = closePanel;

  const stepPanel = (step: 1 | -1): void => {
    if (panelChild === undefined) return;
    const nextId: string = adjacentChild(instances, panelChild.id, step);
    if (window.history.state?.panel !== undefined) window.history.replaceState({ ...window.history.state, panel: nextId }, "");
    setPanelId(nextId);
  };

  // Cancelled, detached or deleted elsewhere. Runs once per disappearance.
  const panelChildGone: boolean = instancesLoaded && panelId !== null && panelChild === undefined;
  useEffect(() => {
    if (panelChildGone) closePanelRef.current();
  }, [panelChildGone, panelId]);

  // Focus returns to what opened the panel, else to the heading of the screen underneath.
  const panelWasOpenRef = useRef<boolean>(false);
  useEffect(() => {
    if (panelId !== null) {
      panelWasOpenRef.current = true;
      return;
    }
    if (!panelWasOpenRef.current) return;
    // A dialog that outlives the panel (a Cancel session warning) keeps the focus until it
    // closes, which runs this again.
    if (document.querySelector("[aria-modal]:not([data-session-panel])") !== null) return;
    panelWasOpenRef.current = false;
    const opener: HTMLElement | null = panelOpenerRef.current;
    const fallback = document.querySelector<HTMLElement>('[aria-label="Needs you"] h2');
    // Safari does not focus a clicked button, so the opener can be the body.
    (opener?.isConnected && opener !== document.body ? opener : fallback)?.focus();
  }, [panelId, deleteRequest, restartRequest]);

  const detachChild = async (childId: string): Promise<void> => {
    await trackMutation(() => api.detachInstance(childId));
    setInstances((previous) =>
      previous.map((candidate) => (candidate.id === childId ? { ...candidate, parentId: undefined } : candidate))
    );
  };

  // A click never closes Settings or Update (unsaved edits, an apply in progress): the session is
  // selected underneath. One that closed meanwhile is ignored.
  useNotifications(
    instancesLoaded && !gateOpen && loadFailure === null && config?.configured === true,
    agentStatesLoaded,
    needs,
    (instanceId) => {
      if (instancesRef.current.some((candidate) => candidate.id === instanceId)) openNeed(instanceId);
    },
  );

  const openSettings = (): void => {
    if (isMobile) window.history.pushState({ ...window.history.state, settings: true }, "");
    setSettingsOpen(true);
  };
  // Consumes the entry Back would; popstate then closes Settings.
  const closeSettings = (): void => {
    if (window.history.state?.settings === true) window.history.back();
    else setSettingsOpen(false);
  };

  const openMobileView = (opened: "needs" | "history", parentId?: string): void => {
    // The view's own top bar offers it again: a second entry would make Back look dead.
    if (view === opened && historyParentId === parentId) return;
    window.history.pushState({ view: opened, historyParent: parentId }, "");
    setHistoryParentId(parentId);
    setView(opened);
  };

  const openRemote = (opened: RemoteOrchestrator): void => {
    if (isMobile) window.history.pushState({ view: "remote", remote: opened }, "");
    setRemote(opened);
    setView("remote");
  };

  const openNeedsView = (): void => (isMobile ? openMobileView("needs") : setView("needs"));
  const openHistoryView = (parentId?: string): void => {
    if (isMobile) openMobileView("history", parentId);
    else {
      setHistoryParentId(parentId);
      setView("history");
    }
  };

  // Close and Escape consume the same entry Back would; popstate then closes the view.
  const closeView = (): void => {
    if (window.history.state?.view !== undefined) {
      window.history.back();
    } else {
      setView(null);
    }
  };

  const oldestNeedId: string | undefined = needs[0]?.instance.id;
  const workspaceShown: boolean = !gateOpen && loadFailure === null && config?.configured === true && !settingsOpen;
  useEffect(() => {
    if (!workspaceShown || oldestNeedId === undefined) return;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (!isOpenOldestKey(event) || document.querySelector("[aria-modal]") !== null) return;
      event.preventDefault();
      openNeed(oldestNeedId);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [workspaceShown, oldestNeedId, openNeed]);

  // Instance ids created by THIS browser tab, read once by TerminalView (see its
  // awaitingAgentReady prop) to decide whether to show the boot overlay. Never removed: a
  // page reload resets this to empty anyway (the whole point - see App.tsx's own comment at
  // the state declaration), and TerminalView only reads it at mount, so a stale entry here is
  // harmless.
  const [awaitingAgentReadyIds, setAwaitingAgentReadyIds] = useState<Set<string>>(new Set());

  const createInstance = async (
    payload: CreateInstancePayload,
    onProgress?: (event: LaunchEvent) => void
  ): Promise<void> => {
    const createdInstance: Instance = await trackMutation(() => api.createInstance(payload, onProgress));
    // Replace-by-id rather than a blind append: the server saves the instance before the launch
    // stream ends, so a refresh from another path could already have added this same id.
    setInstances((previousInstances) =>
      previousInstances.some((candidate) => candidate.id === createdInstance.id)
        ? previousInstances.map((candidate) => (candidate.id === createdInstance.id ? createdInstance : candidate))
        : [...previousInstances, createdInstance]
    );
    setAwaitingAgentReadyIds((previousIds) => new Set(previousIds).add(createdInstance.id));
    setIsNewInstanceModalOpen(false);
    openSession(createdInstance.id);
  };

  const updateInstance = useCallback((instanceId: string, payload: UpdateInstancePayload): void => {
    setInstances((previousInstances) =>
      previousInstances.map((candidate) =>
        candidate.id === instanceId ? { ...candidate, ...normalizePayload(candidate, payload) } : candidate
      )
    );
    trackMutation(() => api.updateInstance(instanceId, payload)).catch((error: Error) => {
      console.error("Could not save the change:", error.message);
    });
  }, [trackMutation]);

  const confirmDelete = async (children?: "close" | "detach"): Promise<{ warning?: string }> => {
    if (deleteRequest === null) {
      return {};
    }
    const targetInstance: Instance = deleteRequest;
    let deleteResult: { warning?: string };
    try {
      deleteResult = await trackMutation(() => api.deleteInstance(targetInstance.id, children));
    } catch (error) {
      // A failed close may still have closed some children; the dialog shows the error.
      if (children === "close") void refreshInstances();
      throw error;
    }
    setInstances((previousInstances) => {
      const remainingInstances: Instance[] = previousInstances
        .filter((candidate) => candidate.id !== targetInstance.id && !(children === "close" && candidate.parentId === targetInstance.id))
        .map((candidate) => (candidate.parentId === targetInstance.id ? { ...candidate, parentId: undefined } : candidate));
      if (activeInstanceId !== null && !remainingInstances.some((candidate) => candidate.id === activeInstanceId)) {
        setActiveInstanceId(remainingInstances[0]?.id ?? null);
      }
      return remainingInstances;
    });
    // With a warning the modal stays mounted to show it; the user closes it.
    if (deleteResult.warning === undefined) {
      setDeleteRequest(null);
      setDeleteFromPanel(false);
    }
    return deleteResult;
  };

  // The dialog closes at once; the sidebar shows the pending state and the outcome comes back as a notice.
  const confirmRestart = async (): Promise<void> => {
    if (restartRequest === null) {
      return;
    }
    setRestartRequest(null);
    await runRestart(restartRequest);
  };

  const runRestart = async (target: Instance): Promise<void> => {
    setRestartingInstanceIds((previousIds) => new Set(previousIds).add(target.id));
    restartSequence.current += 1;
    const owner = `restart-${restartSequence.current}`;
    const showNotice = (shown: RestartNotice): void => {
      restartNoticeOwner.current = owner;
      setRestartNoticeShown(shown);
    };
    const notice: RestartNotice = await restartNotice(target.label, api.restartInstance(target.id), RESTART_ANSWER_DEADLINE_MS, (lateNotice) => {
      if (shouldApplyLateNotice(restartNoticeOwner.current, owner)) showNotice(lateNotice);
    });
    setRestartingInstanceIds((previousIds) => {
      const remainingIds: Set<string> = new Set(previousIds);
      remainingIds.delete(target.id);
      return remainingIds;
    });
    showNotice(notice);
  };

  useEffect(() => {
    if (restartNoticeShown === null) return;
    const timer = setTimeout(() => {
      restartNoticeOwner.current = null;
      setRestartNoticeShown(null);
    }, RESTART_NOTICE_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [restartNoticeShown]);

  const reorderInstances = (orderedIds: string[]): void => {
    setInstances((previousInstances) => {
      const instanceById: Map<string, Instance> = new Map(
        previousInstances.map((instance) => [instance.id, instance])
      );
      return orderedIds.map((id) => instanceById.get(id) as Instance);
    });
    trackMutation(() => api.reorderInstances(orderedIds)).catch((error: Error) => {
      console.error("Could not save the new order:", error.message);
    });
  };

  if (gateOpen) {
    return <GateScreen onUnlocked={() => window.location.reload()} />;
  }
  if (loadFailure === "connection") {
    return <ConnectionLostScreen />;
  }
  if (loadFailure === "server") {
    return <ServerErrorScreen />;
  }
  if (config === null) {
    return (
      <div className="flex h-dvh-full items-center justify-center text-[13px] text-txt-secondary">Loading...</div>
    );
  }
  if (!config.configured) {
    return <SetupScreen onConfigured={setConfig} isMobile={isMobile} />;
  }
  if (settingsOpen) {
    return (
      <SetupScreen
        initialLocations={config.locations}
        initialEnabledProviders={config.enabledProviders}
        geminiMissing={config.availability?.gemini === "missing"}
        initialGitlabTokenEnv={config.gitlabTokenEnv ?? {}}
        onConfigured={(newConfig) => {
          setConfig(newConfig);
          closeSettings();
        }}
        onClose={closeSettings}
        themePreference={themePreference}
        onThemeChange={setThemePreference}
        isMobile={isMobile}
        showKeyBarPicker={isMobile}
        keyBarPrefs={keyBarPrefs}
        onKeyBarPrefsChange={setKeyBarPrefs}
      />
    );
  }
  const activeInstance: Instance | undefined = instances.find(
    (candidate) => candidate.id === activeInstanceId
  );

  // In the top bar on desktop, a strip of their own on a phone.
  const sessionTabs = sessionShown ? (
    <SessionTabs
      inBar={!isMobile}
      value={shownTab}
      onChange={(next, clicked) => {
        if (activeInstanceId === null) return;
        if (clicked && next !== "details") setHostInstanceView(activeInstanceId, next);
        setSessionTab({ instanceId: activeInstanceId, key: next });
      }}
      onKeyboardFocus={setTabKeyboardFocus}
      conversation={readsSession}
    />
  ) : null;

  return (
    <AgentEntriesContext.Provider value={agentEntries}>
    <StatesStaleContext.Provider value={statesStale}>
    <SendInputContext.Provider value={sendToTerminal}>
    <div
      // index.html asks for viewport-fit=cover, so a notched phone held sideways needs the insets.
      className="pl-safe pr-safe pt-safe flex h-dvh-full flex-col"
      // dvh already tracks the native keyboard on Android (interactive-widget=resizes-content
      // in index.html), but iOS Safari never shrinks dvh for the keyboard; pinning to the
      // measured visualViewport height covers that case without needing a fixed/offset
      // MobileKeyBar or any manual padding math.
      style={(isMobile || touchScreen) && keyboardOpen ? { height: `${visualViewportHeight}px` } : undefined}
    >
      {updateRequired && (
        <RequiredUpdateBanner
          countdownMs={countdownMs}
          blockedReason={updateStatus?.blockedReason ?? null}
          applying={applying}
          onUpdateNow={openUpdateScreenAndApply}
          onOpenUpdateScreen={() => setUpdateViewOpen(true)}
        />
      )}
      {/* A view brings its own top bar. */}
      {isMobile && view === null && mobileScreen === "terminal" && activeInstance !== undefined && (
        <MobileTerminalChrome
          instance={activeInstance}
          instances={instances}
          onBack={closeMobileTerminal}
          shown={shownStates[activeInstance.id] ?? agentStates[activeInstance.id]}
          tabs={sessionTabs}
          conversation={readsSession}
          over={conversationShown}
          rowScope={conversationShown && panelChild === undefined ? activeInstance.id : null}
          readRef={readRef}
          onCloseRequest={setDeleteRequest}
          agentState={agentStates[activeInstance.id]}
          restartPending={restartingInstanceIds.has(activeInstance.id)}
          onRestartRequest={setRestartRequest}
          needCount={needCount}
          onNeedsClick={() => openMobileView("needs")}
          onSettingsClick={openSettings}
          onSwitch={() => setSwitcherOpen(true)}
        />
      )}

      {/* Desktop is a grid so the top bar spans the session and Details; the menu keeps both rows. */}
      <div
        className={
          isMobile
            ? "relative flex min-h-0 flex-1"
            : "relative grid min-h-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] grid-rows-[auto_minmax(0,1fr)] [&>aside]:col-start-1 [&>aside]:row-span-2 [&>aside]:row-start-1"
        }
      >
        {/* Desktop rail and inspector are fixed sibling slots ({!isMobile && ...}), never a
            wrapper the terminal pool itself moves in or out of: see the pool's own comment
            below for why that distinction matters. */}
        {!isMobile && (
          <InstanceRail
            instances={instances}
            activeInstanceId={view === "workspace" || view === "remote" ? null : activeInstanceId}
            agentStates={shownStates}
            prEvents={prEvents}
            conductors={conductors}
            collapsedIds={collapsedIds}
            onToggleGroup={toggleGroup}
            openRemoteId={view === "remote" && remote !== null ? remoteId(remote) : undefined}
            onOpenRemote={openRemote}
            updateStatus={updateStatus}
            updateRequired={updateRequired}
            countdownMs={countdownMs}
            applying={applying}
            onSelect={openSession}
            needCount={needCount}
            needsOpen={view === "needs"}
            onToggleNeeds={() => setView((open) => (open === "needs" ? null : "needs"))}
            historyOpen={view === "history"}
            onToggleHistory={() => {
              setHistoryParentId(undefined);
              setView((open) => (open === "history" ? null : "history"));
            }}
            onWorkspaceClick={() => setView((open) => (open === "workspace" ? null : "workspace"))}
            workspaceOpen={view === "workspace"}
            onRename={(instanceId, newLabel) => updateInstance(instanceId, { label: newLabel })}
            onReorder={reorderInstances}
            onAddClick={() => setIsNewInstanceModalOpen(true)}
            onUpdateClick={() => setUpdateViewOpen(true)}
            onApplyNow={openUpdateScreenAndApply}
            onSettingsClick={openSettings}
            onCloseRequest={setDeleteRequest}
            theme={theme}
            themePreference={themePreference}
            onToggleTheme={() => setThemePreference(nextThemePreference(themePreference))}
            onEditingChange={setRailEditingActive}
          />
        )}

        {!isMobile && activeInstance !== undefined && view === null && (
          <WorkspaceHeader
            label={activeInstance.label}
            instanceId={activeInstance.id}
            state={
              sessionStatus(activeInstance, activeLiveStatus, shownStates[activeInstance.id] ?? agentStates[activeInstance.id]) ??
              undefined
            }
            tabs={sessionTabs}
            textSize={
              <TextSizeButtons
                scope={conversationShown ? "conversation" : "main"}
                basePx={activeInstance.fontSize}
                percent
                labelClassName="mr-[6px] hidden whitespace-nowrap text-[12px] text-txt-secondary @min-[900px]:block"
                className="flex h-[38px] w-[34px] shrink-0 items-center justify-center rounded-sm border border-transparent bg-transparent text-[12px] text-txt-primary transition-colors hover:bg-soft"
              />
            }
            detailsOpen={inspectorOpen}
            onToggleDetails={toggleInspector}
          />
        )}
        <div className={`relative flex min-w-0 flex-1 flex-col ${isMobile ? "" : "col-start-2 row-start-2 min-h-0"}`}>
          {/* Covers the column; the terminals stay mounted underneath. Above MobileHome (z-10). */}
          {view !== null && (
            <main className="absolute inset-0 z-20 flex flex-col bg-app">
              {view === "remote" && remote !== null ? (
                <RemoteOrchestratorView remote={remote} onBack={isMobile ? closeView : undefined} />
              ) : (
              <>
              <ViewTopbar
                title={view === "needs" ? "Needs you" : view === "history" ? (historyParent?.label ?? "History") : "Workspace"}
                mobile={
                  isMobile
                    ? { onBack: closeView, needCount, onNeedsClick: openNeedsView, onSettingsClick: openSettings }
                    : undefined
                }
                inspector={isMobile ? undefined : { open: inspectorOpen, onToggle: toggleInspector }}
              />
              <div className="min-h-0 flex-1">
                {view === "needs" ? (
                  <NeedsYou needs={needs} onOpen={openPanel} onClose={closeView} />
                ) : view === "history" ? (
                  <HistoryView key={historyParent?.id ?? "all"} onClose={closeView} parent={historyParent} />
                ) : (
                  <MobileHome
                    embedded
                    instances={instances}
                    agentStates={shownStates}
                    prEvents={prEvents}
                    conductors={conductors}
                    collapsedIds={collapsedIds}
                    onToggleGroup={toggleGroup}
                    onOpenRemote={openRemote}
                    onOpenInstance={openSession}
                    onOpenChild={openPanel}
                    onNewInstance={() => setIsNewInstanceModalOpen(true)}
                    onSettingsClick={openSettings}
                    onDeleteRequest={setDeleteRequest}
                    needs={needs}
                    needCount={needCount}
                    onNeedsClick={openNeedsView}
                    onHistoryClick={() => openHistoryView()}
                  />
                )}
              </div>
              </>
              )}
            </main>
          )}
          {/* bg-terminal only while there are terminals: the empty state sits on the app
              background. Only classes change here, the pool keeps its position in the tree. */}
          {/* Exactly one main: this container, or the view above while it covers it. */}
          <div
            role={view === null ? "main" : undefined}
            // The phone's row lies over the conversation, which keeps that room at its top.
            className={`relative flex min-h-0 flex-1 ${!isMobile && instances.length > 0 ? "bg-terminal" : ""} ${
              isMobile && conversationShown ? "[--phone-row:49px]" : ""
            }`}
          >
            <h1 className="sr-only">AI Multi-Instance</h1>
            {/* Always mounted, so a change is announced even when the count stays the same. */}
            <div data-needs-announcer="" aria-live="polite" className="sr-only">
              {needs
                .map(({ instance, kind, parent }) => `${instance.label} ${kind}${parent === undefined ? "" : ` in ${parent.label}`}`)
                .join(", ")}
            </div>
            {/* The terminal pool: always rendered at this exact tree position, only its
                className toggles, so xterm never remounts when crossing the mobile/desktop
                breakpoint or navigating between the mobile home and terminal screens. */}
            {/* The side panel is this same wrapper moved over the screen, never a second terminal. */}
            {panelChild !== undefined && <div aria-hidden="true" className="fixed inset-0 z-30 bg-overlay" onClick={closePanel} />}
            <div
              ref={panelRef}
              {...(panelChild !== undefined && {
                role: "dialog",
                "aria-modal": true,
                "aria-labelledby": "session-panel-title",
                "data-session-panel": "",
              })}
              // iOS does not shrink the layout viewport for the keyboard, see the root's height.
              style={
                panelChild !== undefined && (isMobile || touchScreen) && keyboardOpen
                  ? { bottom: "auto", height: `${visualViewportHeight}px` }
                  : undefined
              }
              className={
                panelChild !== undefined
                  ? `fixed bottom-0 right-0 top-0 z-40 flex min-w-0 flex-col bg-terminal shadow-modal ${
                      isMobile
                        ? "left-0"
                        : "w-[min(790px,96vw)] overflow-hidden rounded-l-[16px] border border-border-strong"
                    }`
                  : isMobile && mobileScreen !== "terminal"
                    ? "hidden"
                    : "flex min-w-0 flex-1 flex-col"
              }
            >
              {panelChild !== undefined && (
                <SessionPanel
                  key={panelChild.id}
                  child={panelChild}
                  parentName={instances.find((candidate) => candidate.id === panelChild.parentId)?.label ?? conductorName(panelChild.parentId)}
                  entry={agentEntries[panelChild.id]}
                  restartPending={restartingInstanceIds.has(panelChild.id)}
                  isMobile={isMobile}
                  conversation={canRead(conversationFlagsNow, panelChild.provider)}
                  onConversationDisabled={refreshConfig}
                  onStep={stepPanel}
                  onClose={closePanel}
                  // A child that needs the person opens on its terminal, where the answer goes.
                  initialView={
                    agentEntries[panelChild.id]?.needSince !== undefined
                      ? "terminal"
                      : preferredView(panelChild.id, panelChild.provider)
                  }
                  onChooseView={(chosen) => {
                    setHostInstanceView(panelChild.id, chosen);
                    setSessionTab((open) => (open?.instanceId === panelChild.id ? null : open));
                  }}
                  onTerminalShown={(shown) => setPanelTerminalId(shown ? panelChild.id : null)}
                  onOpenFull={(key) => openFull(panelChild.id, key)}
                  onFocusTerminal={() => setPendingFocusId(panelChild.id)}
                  onSendKey={sendKeyToPanel}
                  onRestart={() => setRestartRequest(panelChild)}
                  onCancelSession={() => {
                    setDeleteFromPanel(true);
                    setDeleteRequest(panelChild);
                  }}
                  onDetach={detachChild}
                  onUpdate={updateInstance}
                  prEventsInfo={prEvents[panelChild.id]}
                />
              )}
              {instances.length === 0 && !isMobile ? (
                <EmptyState onNewInstance={() => setIsNewInstanceModalOpen(true)} />
              ) : (
                instances.map((instance) => (
                  <TerminalView
                    key={instance.id}
                    ref={(handle) => {
                      if (handle) {
                        terminalHandlesRef.current.set(instance.id, handle);
                      } else {
                        terminalHandlesRef.current.delete(instance.id);
                      }
                    }}
                    instance={instance}
                    visible={
                      panelChild !== undefined
                        ? instance.id === panelChild.id && instance.id === panelTerminalId
                        : instance.id === activeInstanceId && view === null && shownTab === "terminal"
                    }
                    zoomScope={panelChild?.id === instance.id ? "panel" : "main"}
                    theme={theme}
                    focusOnVisible={!isMobile && panelChild === undefined}
                    suppressAutoFocus={!isMobile && (railEditingActive || tabKeyboardFocus)}
                    awaitingAgentReady={awaitingAgentReadyIds.has(instance.id)}
                  />
                ))
              )}
              {conversationShown && panelChild === undefined && activeInstance !== undefined && (
                <ConversationBoundary key={activeInstance.id} instanceId={activeInstance.id} onOpenTerminal={openTerminalTab}>
                  <ConversationPanel
                    instanceId={activeInstance.id}
                    resizable={!isMobile}
                    onRead={isMobile ? onRead : undefined}
                    wait={agentEntries[activeInstance.id]?.wait}
                    turn={agentEntries[activeInstance.id]?.turnStartedAt}
                    onOpenTerminal={openTerminalTab}
                    onDisabled={refreshConfig}
                  />
                </ConversationBoundary>
              )}
              {detailsShown && panelChild === undefined && activeInstance !== undefined && (
                <DetailsTab key={activeInstance.id}>
                  {isMobile && <RenameField instance={activeInstance} onUpdate={updateInstance} />}
                  <InspectorContent
                    instance={activeInstance}
                    liveStatus={activeLiveStatus}
                    gitBranch={activeGitBranch}
                    onUpdate={updateInstance}
                    onDeleteRequest={setDeleteRequest}
                    agentState={agentStates[activeInstance.id]}
                    restartPending={restartingInstanceIds.has(activeInstance.id)}
                    onRestartRequest={setRestartRequest}
                    prEventsInfo={prEvents[activeInstance.id]}
                    activeChildren={instances.filter((candidate) => candidate.parentId === activeInstance.id).length}
                    onOpenHistory={() => openHistoryView(activeInstance.id)}
                    onDetach={isMobile ? detachChild : undefined}
                  />
                  {isMobile && (
                    <Button
                      onClick={() => {
                        // Terminal first: one that never connected would drop the key unseen.
                        openTerminalTab();
                        sendKeyToActiveTerminal("\x03");
                      }}
                    >
                      Send Ctrl+C
                    </Button>
                  )}
                </DetailsTab>
              )}
              {panelChild !== undefined && isMobile && (
                <MobileKeyBar prefs={keyBarPrefs} onSendKey={sendKeyToPanel} />
              )}
            </div>

            {isMobile && mobileScreen === "home" && (
              <div className="absolute inset-0 z-10 bg-app">
                <MobileHome
                  instances={instances}
                  agentStates={shownStates}
                  prEvents={prEvents}
                  conductors={conductors}
                  collapsedIds={collapsedIds}
                  onToggleGroup={toggleGroup}
                  onOpenRemote={openRemote}
                  onOpenInstance={enterMobileTerminal}
                  onOpenChild={openPanel}
                  onNewInstance={() => setIsNewInstanceModalOpen(true)}
                  onSettingsClick={openSettings}
                  onDeleteRequest={setDeleteRequest}
                  needs={needs}
                  needCount={needCount}
                  onNeedsClick={() => openMobileView("needs")}
                  onHistoryClick={() => openMobileView("history")}
                />
              </div>
            )}
          </div>
        </div>

        {/* Always a flex box so the inspector's own aside stretches to a bounded height and keeps
            its vertical scroll. The overlay starts under the top bar (48 px for a session, 58 for a
            view's own) so the toggle stays reachable. */}
        {!isMobile && inspectorOpen && view !== null && view !== "remote" && !(view === "history" && historyParent !== undefined && historyParent.id === activeInstanceId) && (
          <div className={`flex min-h-0 ${isNarrowDesktop ? "absolute bottom-0 right-0 top-[58px] z-30 shadow-modal" : "col-start-3 row-start-2"}`}>
            <WorkspaceInspector
              active={instances.length}
              needCount={needCount}
              orchestrators={instances.filter((candidate) => candidate.orchestrator !== undefined).length}
            />
          </div>
        )}
        {!isMobile && activeInstance !== undefined && inspectorOpen && (view === null || (view === "history" && historyParent?.id === activeInstance.id)) && (
          <div
            className={`flex min-h-0 ${
              isNarrowDesktop
                ? `absolute bottom-0 right-0 z-20 shadow-modal ${view === null ? "top-[48px]" : "top-[58px]"}`
                : "col-start-3 row-start-2"
            }`}
          >
            <Sidebar
              instance={activeInstance}
              liveStatus={activeLiveStatus}
              gitBranch={activeGitBranch}
              onUpdate={updateInstance}
              onDeleteRequest={setDeleteRequest}
              agentState={agentStates[activeInstance.id]}
              restartPending={restartingInstanceIds.has(activeInstance.id)}
              onRestartRequest={setRestartRequest}
              prEventsInfo={prEvents[activeInstance.id]}
              activeChildren={instances.filter((candidate) => candidate.parentId === activeInstance.id).length}
              onOpenHistory={() => {
                // The narrow overlay would cover the History it just opened.
                setNarrowInspectorOpen(false);
                openHistoryView(activeInstance.id);
              }}
              onDetach={detachChild}
            />
          </div>
        )}
      </div>

      {isMobile && sessionShown && shownTab === "terminal" && activeInstance !== undefined && panelChild === undefined && (
        <MobileKeyBar prefs={keyBarPrefs} onSendKey={sendKeyToActiveTerminal} />
      )}

      {switcherOpen && (
        <SwitcherDialog
          instances={instances}
          currentId={activeInstanceId ?? ""}
          onSelect={openSession}
          onNewInstance={() => setIsNewInstanceModalOpen(true)}
          onClose={() => setSwitcherOpen(false)}
        />
      )}

      {isNewInstanceModalOpen && (
        <NewInstanceModal
          instances={instances}
          enabledProviders={config.enabledProviders}
          geminiMissing={config.availability?.gemini === "missing"}
          onCreate={createInstance}
          onClose={() => setIsNewInstanceModalOpen(false)}
        />
      )}

      {restartRequest !== null && (
        <RestartConfirmModal instance={restartRequest} onConfirm={() => void confirmRestart()} onClose={() => setRestartRequest(null)} />
      )}

      {restartNoticeShown !== null && (
        <div
          role="status"
          // At the top on a phone: at the bottom it would cover the terminal's key bar.
          className={`fixed bottom-[16px] right-[16px] z-50 max-w-[360px] rounded-[10px] border border-border-strong bg-surface px-[12px] py-[8px] text-[12px] leading-[1.5] shadow-[var(--shadow-2)] max-md:bottom-auto max-md:left-[16px] max-md:top-[16px] ${
            restartNoticeShown.tone === "ok" ? "text-txt-body" : restartNoticeShown.tone === "warn" ? "text-status-warn" : "text-diff-removed"
          }`}
        >
          {restartNoticeShown.text}
        </div>
      )}

      {deleteRequest !== null && (
        <DeleteConfirmModal
          instance={deleteRequest}
          childCount={instances.filter((candidate) => candidate.parentId === deleteRequest.id).length}
          cancelSession={deleteRequest.parentId !== undefined}
          onConfirm={confirmDelete}
          onClose={() => {
            setDeleteRequest(null);
            setDeleteFromPanel(false);
          }}
        />
      )}

      {/* Approved redesign: Update is an overlay above the current app/terminal context,
          not a full-screen replacement (see the handoff's "Update is an overlay/modal"
          correction). The terminal pool above stays mounted and connected the whole time;
          Modal's useFocusTrap (see Modal.tsx) is what stops a keystroke meant for this dialog
          from still reaching the covered terminal's xterm textarea. */}
      {updateViewOpen && (
        <UpdateScreen
          initialStatus={updateStatus}
          autoApply={autoApplyOnOpen}
          onStatusChange={setUpdateStatus}
          onClose={() => {
            setUpdateViewOpen(false);
            setAutoApplyOnOpen(false);
          }}
        />
      )}
    </div>
    </SendInputContext.Provider>
    </StatesStaleContext.Provider>
    </AgentEntriesContext.Provider>
  );
}

// PATCH accepts null to clear a field, but local state uses the same types as the API
function normalizePayload(instance: Instance, payload: UpdateInstancePayload): Partial<Instance> {
  const normalized: Partial<Instance> = {};
  if (payload.label !== undefined) normalized.label = payload.label;
  if (payload.command !== undefined) normalized.command = payload.command;
  if (payload.model !== undefined) normalized.model = payload.model;
  if (payload.effort !== undefined) normalized.effort = payload.effort;
  if (payload.prEvents !== undefined) {
    normalized.prEvents = { enabled: false, paused: false, ...instance.prEvents, ...payload.prEvents };
  }
  // Replaced, not merged: an omitted optional key means it was cleared.
  if (payload.orchestrator !== undefined && instance.orchestrator !== undefined) normalized.orchestrator = payload.orchestrator;
  return normalized;
}
