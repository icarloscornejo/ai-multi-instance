import { Fragment, useEffect, useState } from "react";
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  verticalListSortingStrategy,
  useSortable,
} from "@dnd-kit/sortable";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { CSS } from "@dnd-kit/utilities";
import QRCode from "qrcode";
import { api, ApiError } from "../api";
import { useModalEscapeStack } from "./Modal";
import { NotificationsSection } from "./NotificationsSection";
import { copyText } from "./Sidebar";
import { SegmentedControl } from "./primitives";
import { PROVIDER_OPTIONS } from "../providerOptions";
import {
  gitlabTokenEnvFromRows,
  gitlabTokenEnvRowsFromMap,
  validateGitlabTokenEnvRows,
  type GitlabTokenEnvRow,
} from "../gitlabTokenEnv";
import type { ThemePreference } from "../theme";
import { KEY_BAR_CATALOG, reorderById, type KeyBarPref } from "../keyBar";
import type { AgentProvider, DashboardConfig, TunnelPhase, TunnelStatus } from "../types";
import {
  btnGhost,
  btnOutline,
  btnPrimary,
  errorTextClassName,
  hintTextClassName,
  inputClassName,
  inputErrorClassName,
} from "../ui";

// Bordered list of rows shared by every section: padding on the rows, a divider between them.
const PANEL_CLASS_NAME: string =
  "flex flex-col overflow-hidden rounded-lg border border-border bg-surface [&>*]:px-[12px] [&>*]:py-[9px] [&>*+*]:border-t [&>*+*]:border-border";

const THEME_OPTIONS: { value: ThemePreference; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];

const SHORTCUTS: [keys: string, action: string][] = [
  ["Ctrl+Shift+.", "Leave the terminal"],
  ["F2", "Rename the focused sidebar row"],
  ["Alt+Up / Alt+Down", "Move the focused instance"],
  ["N", "Open the oldest item that needs you"],
  ["/", "Search the board"],
  ["J / K", "Next or previous session in the side panel"],
  ["Esc", "Close the side panel or dialog"],
];

interface SetupScreenProps {
  initialLocations?: string[];
  initialEnabledProviders?: AgentProvider[];
  // Host to token-variable NAME. Undefined means the stored map was never loaded, so it is not sent.
  initialGitlabTokenEnv?: Record<string, string>;
  onConfigured: (config: DashboardConfig) => void;
  onClose?: () => void;
  // Settings only (never first-run setup); the rail's quick toggle stays binary on desktop
  showThemePicker?: boolean;
  themePreference?: ThemePreference;
  onThemePreferenceChange?: (preference: ThemePreference) => void;
  // Mobile only: desktop never renders this section
  showKeyBarPicker?: boolean;
  keyBarPrefs?: KeyBarPref[];
  onKeyBarPrefsChange?: (prefs: KeyBarPref[]) => void;
  // Gates the Remote access (tunnel) section: never on mobile, and desktop-only hostname below
  isMobile?: boolean;
}

interface LocationRow {
  id: string;
  value: string;
}

function makeRowId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function rowsFromInitial(initialLocations?: string[]): LocationRow[] {
  return (initialLocations !== undefined && initialLocations.length > 0 ? initialLocations : [""]).map((value) => ({
    id: makeRowId(),
    value,
  }));
}

interface SortableRowProps {
  row: LocationRow;
  errorText: string | null;
  onChange: (id: string, value: string) => void;
  onRemove: (id: string) => void;
  onEnter: () => void;
  autoFocus: boolean;
}

function SortableRow({ row, errorText, onChange, onRemove, onEnter, autoFocus }: SortableRowProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: row.id });

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={`flex flex-col gap-[5px] ${isDragging ? "z-10 opacity-80" : ""}`}
    >
      <div className="flex items-center gap-[8px]">
        <span
          {...attributes}
          {...listeners}
          style={{ touchAction: "none" }}
          className="w-[14px] shrink-0 cursor-grab text-center text-[13px] text-txt-secondary"
        >
          ⋮⋮
        </span>
        <input
          className={errorText !== null ? inputErrorClassName : inputClassName}
          value={row.value}
          placeholder="/Users/your-user/projects/my-repo"
          autoFocus={autoFocus}
          onChange={(event) => onChange(row.id, event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              onEnter();
            }
          }}
        />
        <button
          type="button"
          onClick={() => onRemove(row.id)}
          title="Remove location"
          className="flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-sm text-[13px] text-txt-secondary hover:bg-diff-removed-dim hover:text-diff-removed"
        >
          ✕
        </button>
      </div>
      {errorText !== null && <div className={`${errorTextClassName} ml-[22px]`}>⚠ {errorText}</div>}
    </div>
  );
}

interface SortableKeyRowProps {
  pref: KeyBarPref;
  label: string;
  disabled: boolean;
  onToggle: () => void;
}

function SortableKeyRow({ pref, label, disabled, onToggle }: SortableKeyRowProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: pref.id });

  return (
    <label
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={`flex items-center gap-[8px] text-[12px] text-txt-body ${isDragging ? "z-10 opacity-80" : ""} ${
        disabled ? "opacity-50" : ""
      }`}
    >
      <span
        {...attributes}
        {...listeners}
        style={{ touchAction: "none" }}
        className="w-[14px] shrink-0 cursor-grab text-center text-[13px] text-txt-secondary"
      >
        ⋮⋮
      </span>
      <input type="checkbox" checked={pref.enabled} disabled={disabled} onChange={onToggle} />
      {label}
    </label>
  );
}

function TunnelQr({ url }: { url: string }) {
  const [dataUrl, setDataUrl] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(url, { margin: 1, width: 180 })
      .then((result) => {
        if (!cancelled) setDataUrl(result);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [url]);

  if (dataUrl === null) {
    return null;
  }
  return (
    <img
      src={dataUrl}
      alt="QR code for the public tunnel URL"
      width={180}
      height={180}
      // Deliberately literal white, not a theme token: this is the QR's quiet zone, and
      // scanners need it to stay white regardless of dark mode for reliable decoding.
      className="rounded-sm border border-border-strong bg-white p-[8px]"
    />
  );
}

// The tunnel controls must never be reachable from outside the local machine: showing them
// through the public trycloudflare URL (or a plain LAN IP/localhost) would let anyone who
// finds that URL also spin up/tear down tunnels. "ai.local" is the desktop-only hostname
// Caddy proxies to the dev/prod server (see web/vite.config.ts), so it is the sole allowed host.
const TUNNEL_SECTION_ALLOWED_HOSTNAME = "ai.local";

// Separate from the tunnel: a phone already on the same Wi-Fi doesn't need cloudflared or
// its trycloudflare.com DNS lookup at all, just the machine's LAN IP (Caddy rewrites the
// Host header for any address, see Caddyfile), so this has no start/stop state of its own.
function LanAccessSection() {
  const isAllowedHost: boolean = window.location.hostname === TUNNEL_SECTION_ALLOWED_HOSTNAME;
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!isAllowedHost) {
      return;
    }
    api
      .getLanAddress()
      .then((result) => setUrl(result.url))
      .catch(() => undefined);
  }, []);

  if (!isAllowedHost || url === null) {
    return null;
  }

  return (
    <div className="flex flex-col gap-[8px]">
      <h3 className="text-[12.5px] font-semibold text-txt-bright">Same Wi-Fi network</h3>
      <p className="text-[11.5px] leading-[1.5] text-txt-secondary">
        On the same Wi-Fi as this machine, skip the tunnel and scan this instead.
      </p>
      <div className="flex flex-col items-start gap-[10px]">
        <TunnelQr url={url} />
        <a href={url} target="_blank" rel="noreferrer" className="break-all text-[12px] font-medium text-accent">
          {url}
        </a>
      </div>
    </div>
  );
}

// Mirrors server/src/tunnel.ts's phase transitions, in order, so the UI can show which steps
// are done, which is in progress, and which are still ahead while state === "starting".
const TUNNEL_PHASES: { phase: TunnelPhase; label: string }[] = [
  { phase: "checking-caddy", label: "Checking the local server" },
  { phase: "launching", label: "Starting cloudflared" },
  { phase: "verifying", label: "Verifying the public URL" },
];

function TunnelSection() {
  const isAllowedHost: boolean = window.location.hostname === TUNNEL_SECTION_ALLOWED_HOSTNAME;
  const [status, setStatus] = useState<TunnelStatus | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [needsPassword, setNeedsPassword] = useState<boolean>(false);
  const [passwordInput, setPasswordInput] = useState<string>("");
  const [settingPassword, setSettingPassword] = useState<boolean>(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [logs, setLogs] = useState<string | null>(null);
  const [logsLoading, setLogsLoading] = useState<boolean>(false);
  const [logsCopied, setLogsCopied] = useState<boolean>(false);

  useEffect(() => {
    if (!isAllowedHost) {
      return;
    }
    api
      .getTunnel()
      .then(setStatus)
      .catch(() => undefined);
  }, [isAllowedHost]);

  // A single fetch on mount misses everything that happens after: cloudflared dying on its
  // own (network blip), or a "running" tunnel that only just finished edge verification.
  // Poll while there's something that could still change; stop for "stopped"/"error" so a
  // closed tunnel doesn't keep hitting the API forever. Tighter interval while starting so the
  // step list (phase/url) advances close to live instead of catching up in 5s jumps.
  useEffect(() => {
    if (!isAllowedHost || (status?.state !== "starting" && status?.state !== "running")) {
      return;
    }
    let cancelled = false;
    const pollMs = status.state === "starting" ? 1_000 : 5_000;
    const interval = setInterval(() => {
      api
        .getTunnel()
        .then((result) => {
          // A slow response landing after this effect's own cleanup (state already moved on,
          // e.g. via handleStop or a fresher poll tick) would otherwise stomp a newer status.
          if (!cancelled) {
            setStatus(result);
          }
        })
        .catch(() => undefined);
    }, pollMs);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [isAllowedHost, status?.state]);

  // The mode is decided server-side; until a real status comes back, carry forward whatever the
  // last fetch said (defaulting to "quick") so the optimistic literals below stay well-typed.
  const knownMode: TunnelStatus["mode"] = status?.mode ?? "quick";

  const attemptStart = async (): Promise<void> => {
    setErrorMessage(null);
    setStatus({ mode: knownMode, state: "starting", phase: "checking-caddy", url: null, error: null, warning: null });
    try {
      setStatus(await api.startTunnel());
    } catch (error) {
      setStatus({ mode: knownMode, state: "stopped", phase: null, url: null, error: null, warning: null });
      if (error instanceof ApiError && error.status === 409) {
        setNeedsPassword(true);
        return;
      }
      setErrorMessage(error instanceof ApiError ? error.message : "Unexpected error starting the tunnel.");
    }
  };

  const handleStop = async (): Promise<void> => {
    setErrorMessage(null);
    try {
      setStatus(await api.stopTunnel());
    } catch (error) {
      setErrorMessage(error instanceof ApiError ? error.message : "Unexpected error stopping the tunnel.");
    }
  };

  const loadLogs = async (): Promise<void> => {
    setLogsLoading(true);
    try {
      setLogs(await api.getTunnelLogs());
    } catch (error) {
      setLogs(error instanceof ApiError ? `Error loading logs: ${error.message}` : "Error loading logs.");
    } finally {
      setLogsLoading(false);
    }
  };

  const handleSetPasswordAndStart = async (): Promise<void> => {
    const trimmedPassword: string = passwordInput.trim();
    if (trimmedPassword.length < 8) {
      setPasswordError("Password must be at least 8 characters.");
      return;
    }
    setPasswordError(null);
    setSettingPassword(true);
    try {
      await api.setPassword(trimmedPassword);
      setNeedsPassword(false);
      setPasswordInput("");
      await attemptStart();
    } catch (error) {
      setPasswordError(error instanceof ApiError ? error.message : "Unexpected error setting the password.");
    } finally {
      setSettingPassword(false);
    }
  };

  if (!isAllowedHost) {
    return null;
  }

  return (
    <div className="flex flex-col gap-[8px]">
      <div className="flex items-center gap-[8px]">
        <h3 className="text-[12.5px] font-semibold text-txt-bright">Remote access</h3>
        {status !== null && (
          <span className="rounded-full border border-border-strong px-[8px] py-[1px] text-[10px] font-medium text-txt-secondary">
            {knownMode === "named" ? "Named Tunnel" : "Quick Tunnel"}
          </span>
        )}
      </div>
      <p className="text-[11.5px] leading-[1.5] text-txt-secondary">
        Expose this dashboard over a public HTTPS URL via Cloudflare, so you can open it from your phone off the LAN.
        {knownMode === "named"
          ? " It uses a fixed hostname on your own domain and stays reachable across restarts."
          : " The URL is temporary and changes every time the tunnel restarts."}
      </p>
      {status !== null && knownMode === "quick" && (
        <p className={hintTextClassName}>
          Want a permanent URL on your own domain instead? Run{" "}
          <code className="rounded-sm bg-app px-[4px] py-[1px]">
            bash scripts/setup-named-tunnel.sh &lt;machine&gt;-mi.&lt;your-domain&gt;
          </code>{" "}
          from a terminal on this machine, then reload this page.
        </p>
      )}

      {needsPassword && (
        <div className="flex flex-col gap-[8px] rounded-sm border border-border-strong bg-app p-[10px]">
          <p className="text-[11.5px] leading-[1.5] text-txt-secondary">
            Set a password first: once this dashboard is reachable from the internet, its terminals need to stay
            behind a login.
          </p>
          <input
            type="password"
            value={passwordInput}
            placeholder="At least 8 characters"
            autoFocus
            className={passwordError !== null ? inputErrorClassName : inputClassName}
            onChange={(event) => setPasswordInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                void handleSetPasswordAndStart();
              }
            }}
          />
          {passwordError !== null && <div className={errorTextClassName}>{passwordError}</div>}
          <div className="flex gap-[8px]">
            <button
              type="button"
              onClick={() => void handleSetPasswordAndStart()}
              disabled={settingPassword}
              className={btnPrimary}
            >
              {settingPassword ? "Setting…" : "Set password and start"}
            </button>
            <button
              type="button"
              onClick={() => {
                setNeedsPassword(false);
                setPasswordInput("");
                setPasswordError(null);
              }}
              className={btnGhost}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {!needsPassword && status?.state === "starting" && (
        <ol className="flex flex-col gap-[4px]">
          {TUNNEL_PHASES.map(({ phase, label }, index) => {
            const currentIndex: number = TUNNEL_PHASES.findIndex((entry) => entry.phase === status.phase);
            const isDone: boolean = currentIndex !== -1 && index < currentIndex;
            const isCurrent: boolean = phase === status.phase;
            return (
              <li key={phase} className={`text-[11.5px] ${isCurrent ? "text-txt-bright" : "text-txt-secondary"}`}>
                {isDone ? "✓" : isCurrent ? "…" : "○"} {label}
              </li>
            );
          })}
        </ol>
      )}

      {!needsPassword && status?.phase === "verifying" && status.url !== null && (
        <a href={status.url} target="_blank" rel="noreferrer" className="break-all text-[12px] font-medium text-accent">
          {status.url}
        </a>
      )}

      {status?.state === "running" && status.url !== null && (
        <div className="flex flex-col items-start gap-[10px]">
          <TunnelQr url={status.url} />
          <a href={status.url} target="_blank" rel="noreferrer" className="break-all text-[12px] font-medium text-accent">
            {status.url}
          </a>
        </div>
      )}

      {!needsPassword && status?.warning !== null && status?.warning !== undefined && (
        <div className={hintTextClassName}>{status.warning}</div>
      )}

      {!needsPassword && (status?.error ?? errorMessage) !== null && (
        <div className={errorTextClassName}>{status?.error ?? errorMessage}</div>
      )}

      {!needsPassword && (
        <div className="flex gap-[8px]">
          {status?.state === "running" ? (
            <button type="button" onClick={() => void handleStop()} className={btnOutline}>
              Stop tunnel
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void attemptStart()}
              disabled={status?.state === "starting"}
              className={btnOutline}
            >
              {status?.state === "starting" ? "Starting…" : "Start tunnel"}
            </button>
          )}
          <button
            type="button"
            onClick={() => (logs === null ? void loadLogs() : setLogs(null))}
            className={btnGhost}
          >
            {logs === null ? "View logs" : "Hide logs"}
          </button>
        </div>
      )}

      {logs !== null && (
        <div className="flex flex-col gap-[6px]">
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-txt-secondary">cloudflared output (data/cloudflared.log)</span>
            <div className="flex gap-[8px]">
              <button
                type="button"
                onClick={() => {
                  void copyText(logs).then(() => {
                    setLogsCopied(true);
                    setTimeout(() => setLogsCopied(false), 1500);
                  });
                }}
                className={btnGhost}
              >
                {logsCopied ? "Copied" : "Copy"}
              </button>
              <button type="button" onClick={() => void loadLogs()} disabled={logsLoading} className={btnGhost}>
                {logsLoading ? "Refreshing…" : "Refresh"}
              </button>
            </div>
          </div>
          <pre className="max-h-[260px] overflow-auto whitespace-pre-wrap break-all rounded-sm border border-border-strong bg-app p-[10px] text-[10.5px] leading-[1.4] text-txt-secondary">
            {logs.length > 0 ? logs : "(empty)"}
          </pre>
        </div>
      )}
    </div>
  );
}

// Killswitch for lost or stolen devices. Same ai.local-only rule as the tunnel controls: the
// server refuses both calls from the public URL, this just avoids offering a dead button.
// A new password is the stronger option: without it, a device that saved the old password logs
// straight back in.
function SessionsSection() {
  const isAllowedHost: boolean = window.location.hostname === TUNNEL_SECTION_ALLOWED_HOSTNAME;
  const [newPassword, setNewPassword] = useState<string>("");
  const [isConfirming, setIsConfirming] = useState<boolean>(false);
  const [isWorking, setIsWorking] = useState<boolean>(false);
  const [resultMessage, setResultMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  if (!isAllowedHost) {
    return null;
  }

  const handleSignOutOtherDevices = async (): Promise<void> => {
    // Two taps instead of confirm(): the first arms the button, the second fires it.
    if (!isConfirming) {
      setIsConfirming(true);
      return;
    }
    const trimmedPassword: string = newPassword.trim();
    if (trimmedPassword.length > 0 && trimmedPassword.length < 8) {
      setErrorMessage("Password must be at least 8 characters.");
      setIsConfirming(false);
      return;
    }
    setErrorMessage(null);
    setResultMessage(null);
    setIsWorking(true);
    try {
      if (trimmedPassword.length > 0) {
        await api.setPassword(trimmedPassword);
      } else {
        await api.revokeAllSessions();
      }
      setNewPassword("");
      setResultMessage("All other devices were signed out.");
    } catch (error) {
      setErrorMessage(error instanceof ApiError ? error.message : "Unexpected error signing out other devices.");
    } finally {
      setIsWorking(false);
      setIsConfirming(false);
    }
  };

  return (
    <div className="flex flex-col gap-[8px]">
      <h3 className="text-[12.5px] font-semibold text-txt-bright">Sign out other devices</h3>
      <p className="text-[11.5px] leading-[1.5] text-txt-secondary">
        Ends every session except this one, including open terminals. If a device was lost, also set a new
        password and revoke its Cloudflare Access session, or a saved password logs it back in.
      </p>
      <input
        type="password"
        value={newPassword}
        placeholder="New password (optional, recommended if a device was lost)"
        className={errorMessage !== null ? inputErrorClassName : inputClassName}
        onChange={(event) => {
          setNewPassword(event.target.value);
          setIsConfirming(false);
        }}
      />
      {errorMessage !== null && <div className={errorTextClassName}>{errorMessage}</div>}
      {resultMessage !== null && <div className={hintTextClassName}>{resultMessage}</div>}
      <div className="flex gap-[8px]">
        <button
          type="button"
          onClick={() => void handleSignOutOtherDevices()}
          disabled={isWorking}
          className={btnOutline}
        >
          {isWorking ? "Signing out…" : isConfirming ? "Tap again to confirm" : "Sign out other devices"}
        </button>
        {isConfirming && !isWorking && (
          <button type="button" onClick={() => setIsConfirming(false)} className={btnGhost}>
            Cancel
          </button>
        )}
      </div>
    </div>
  );
}

export function SetupScreen({
  initialLocations,
  initialEnabledProviders,
  initialGitlabTokenEnv,
  onConfigured,
  onClose,
  showThemePicker = false,
  themePreference,
  onThemePreferenceChange,
  showKeyBarPicker = false,
  keyBarPrefs,
  onKeyBarPrefsChange,
  isMobile = false,
}: SetupScreenProps) {
  const [locations, setLocations] = useState<LocationRow[]>(() => rowsFromInitial(initialLocations));
  const [existsMap, setExistsMap] = useState<Record<string, boolean>>({});
  const [enabledProviders, setEnabledProviders] = useState<AgentProvider[]>(
    initialEnabledProviders ?? PROVIDER_OPTIONS.map((option) => option.value)
  );
  const [gitlabRows, setGitlabRows] = useState<GitlabTokenEnvRow[]>(() => gitlabTokenEnvRowsFromMap(initialGitlabTokenEnv));
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState<boolean>(false);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  // No-op when onClose is absent (first-run setup, before any locations are configured):
  // Escape still needs a handler on the stack so it does not fall through to whatever is behind it.
  useModalEscapeStack(onClose ?? (() => undefined));

  const toggleProvider = (value: AgentProvider): void => {
    setEnabledProviders((previous) => {
      if (previous.includes(value)) {
        return previous.length === 1 ? previous : previous.filter((provider) => provider !== value);
      }
      return [...previous, value];
    });
  };

  // Debounced folder-existence check: only asks about paths we haven't already resolved,
  // so typing across several rows doesn't spam the server on every keystroke.
  useEffect(() => {
    const timer = setTimeout(() => {
      locations.forEach((row) => {
        const trimmedValue: string = row.value.trim();
        if (trimmedValue !== "" && existsMap[trimmedValue] === undefined) {
          api
            .getLocationExists(trimmedValue)
            .then((result) => setExistsMap((previous) => ({ ...previous, [trimmedValue]: result.exists })))
            .catch(() => undefined);
        }
      });
    }, 400);
    return () => clearTimeout(timer);
  }, [locations, existsMap]);

  const setLocationAt = (id: string, value: string): void => {
    setLocations((previousLocations) => previousLocations.map((row) => (row.id === id ? { ...row, value } : row)));
  };

  const removeLocationAt = (id: string): void => {
    setLocations((previousLocations) => previousLocations.filter((row) => row.id !== id));
  };

  const addLocation = (): void => {
    setLocations((previousLocations) => [...previousLocations, { id: makeRowId(), value: "" }]);
  };

  const handleDragEnd = (event: DragEndEvent): void => {
    const { active, over } = event;
    if (over === null || active.id === over.id) {
      return;
    }
    const ids: string[] = locations.map((row) => row.id);
    const fromIndex: number = ids.indexOf(String(active.id));
    const toIndex: number = ids.indexOf(String(over.id));
    setLocations((previousLocations) => arrayMove(previousLocations, fromIndex, toIndex));
  };

  const handleKeyBarDragEnd = (event: DragEndEvent): void => {
    const { active, over } = event;
    if (over === null || active.id === over.id || keyBarPrefs === undefined || onKeyBarPrefsChange === undefined) {
      return;
    }
    onKeyBarPrefsChange(reorderById(keyBarPrefs, String(active.id) as KeyBarPref["id"], String(over.id) as KeyBarPref["id"]));
  };

  const toggleKeyBarPref = (id: KeyBarPref["id"]): void => {
    if (keyBarPrefs === undefined || onKeyBarPrefsChange === undefined) {
      return;
    }
    const enabledCount: number = keyBarPrefs.filter((pref) => pref.enabled).length;
    onKeyBarPrefsChange(
      keyBarPrefs.map((pref) => {
        if (pref.id !== id) {
          return pref;
        }
        if (pref.enabled && enabledCount === 1) {
          return pref;
        }
        return { ...pref, enabled: !pref.enabled };
      })
    );
  };

  const trimmedValues: string[] = locations.map((row) => row.value.trim());
  const rowError = (row: LocationRow): string | null => {
    const trimmedValue: string = row.value.trim();
    if (trimmedValue === "") {
      return null;
    }
    const firstIndexWithSameValue: number = trimmedValues.findIndex((value) => value === trimmedValue);
    const isDuplicate: boolean = locations.findIndex((candidate) => candidate.id === row.id) !== firstIndexWithSameValue;
    if (isDuplicate) {
      return "Already added, remove one of the duplicates";
    }
    if (existsMap[trimmedValue] === false) {
      return "Folder not found, check the path or remove it";
    }
    return null;
  };
  const errorCount: number = locations.filter((row) => rowError(row) !== null).length;
  const gitlabValidation = validateGitlabTokenEnvRows(gitlabRows);
  const canSave: boolean = locations.some((row) => row.value.trim() !== "") && errorCount === 0 && gitlabValidation.valid;

  const updateGitlabRow = (index: number, change: Partial<GitlabTokenEnvRow>): void => {
    setGitlabRows((previous) => previous.map((row, rowIndex) => (rowIndex === index ? { ...row, ...change } : row)));
  };

  const handleSave = async (): Promise<void> => {
    const trimmedLocations: string[] = locations.map((row) => row.value.trim()).filter((value) => value !== "");
    if (!canSave || saving) {
      return;
    }
    setSaving(true);
    setErrorMessage(null);
    try {
      // Only sent when the stored map was loaded, so a screen that never saw it cannot wipe it.
      const savedConfig: DashboardConfig = await api.saveConfig({
        locations: trimmedLocations,
        enabledProviders,
        ...(initialGitlabTokenEnv !== undefined ? { gitlabTokenEnv: gitlabTokenEnvFromRows(gitlabRows) } : {}),
      });
      onConfigured(savedConfig);
    } catch (error) {
      setErrorMessage(error instanceof ApiError ? error.message : "Unexpected error saving.");
      setSaving(false);
    }
  };

  if (locations.length === 0) {
    return (
      <div className="flex h-screen items-center justify-center px-[16px]">
        <div className="flex w-full max-w-[480px] flex-col items-center gap-[10px] rounded-lg border border-dashed border-border-strong p-[32px] text-center">
          <div className="flex h-[36px] w-[36px] items-center justify-center rounded-sm border border-border-strong text-[16px] text-txt-secondary">
            +
          </div>
          <div className="text-[12.5px] font-semibold text-txt-bright">No locations yet</div>
          <div className="max-w-[320px] text-[11.5px] leading-[1.5] text-txt-secondary">
            Add a folder to start opening Claude instances in it. You can add as many as you like.
          </div>
          <button type="button" onClick={addLocation} className={`${btnOutline} mt-[6px]`}>
            Add your first location
          </button>
        </div>
      </div>
    );
  }

  // From 768px (the useIsMobile cut) Locations (long, grows with every project) sits alone in the
  // left column and the other sections stack in the right one, under a full-width intro; below it all stacks.
  const contentLayoutClassName: string =
    "flex flex-col gap-[28px] min-[768px]:grid min-[768px]:grid-cols-2 min-[768px]:items-start min-[768px]:gap-x-[44px] min-[768px]:gap-y-[28px]";
  // Access exists only on the desktop host: the three sections each hide themselves elsewhere,
  // so the parent needs the same test to avoid an empty heading and panel.
  const showAccess: boolean = !isMobile && window.location.hostname === TUNNEL_SECTION_ALLOWED_HOSTNAME;

  return (
    // h-dvh-full (a hard viewport height), not min-h: with min-height the outer flex column
    // could grow taller than the viewport on a long form, and then the WHOLE page scrolls
    // (header included) instead of just the content below it. Capping the outer height and
    // keeping only the content div scrollable is what pins the pagebar in place.
    <div className="flex h-dvh-full flex-col bg-app">
      {/* Full-page pagebar, replacing the old centered floating card: matches the approved
          05-settings.html composition. Cancel/Save live here instead of at the bottom of the
          form so they stay reachable without scrolling on a long Setup/Settings page. */}
      <header className="flex h-[58px] shrink-0 items-center gap-[10px] border-b border-border bg-surface px-[14px] sm:px-[24px]">
        <strong className="text-[15px] font-semibold text-txt-bright">{onClose !== undefined ? "Settings" : "Initial setup"}</strong>
        <div className="flex-1" />
        {errorCount > 0 && (
          <span className="hidden text-[11px] text-diff-removed sm:inline">
            Fix the {errorCount} error{errorCount === 1 ? "" : "s"} above to save
          </span>
        )}
        {onClose !== undefined && (
          <button type="button" onClick={onClose} className={btnGhost}>
            Cancel
          </button>
        )}
        <button type="button" onClick={() => void handleSave()} disabled={!canSave || saving} className={btnPrimary}>
          {saving ? "Saving..." : "Save"}
        </button>
      </header>

      <main className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1800px] px-[16px] py-[24px] sm:px-[28px] sm:py-[42px] lg:px-[48px]">
          {errorMessage !== null && <div className={`mb-[18px] ${errorTextClassName}`}>{errorMessage}</div>}
          {errorCount > 0 && (
            <div className="mb-[14px] text-[11px] text-diff-removed sm:hidden">
              Fix the {errorCount} error{errorCount === 1 ? "" : "s"} above to save
            </div>
          )}
        <div className={contentLayoutClassName}>
          <div className="flex flex-col gap-[10px] min-[768px]:col-span-2">
            <div className="text-[10px] font-semibold uppercase tracking-[.09em] text-txt-secondary">AI Multi-Instance</div>
            <h1 className="text-[24px] font-semibold leading-[1.15] tracking-[-.03em] text-txt-bright">
              {onClose !== undefined ? "Your workspace" : "Set up your workspace"}
            </h1>
            <p className="text-[12.5px] leading-[1.6] text-txt-secondary">
              {onClose !== undefined
                ? "Manage locations, agents, appearance and access."
                : "Choose where sessions can open and which agents are available."}
            </p>
          </div>
            <section className="flex min-w-0 flex-col gap-[10px]">
            <div className="flex flex-col gap-[4px]">
              <h2 className="text-[15px] font-semibold text-txt-bright">Locations</h2>
              <p className="text-[12.5px] leading-[1.55] text-txt-secondary">
                Each location is a folder where terminals open. Open multiple instances in the same location at once.
                There's no per-folder limit.
              </p>
            </div>

            <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={[restrictToVerticalAxis]} onDragEnd={handleDragEnd}>
              <SortableContext items={locations.map((row) => row.id)} strategy={verticalListSortingStrategy}>
                <div className={PANEL_CLASS_NAME}>
                  {locations.map((row, index) => (
                    <SortableRow
                      key={row.id}
                      row={row}
                      errorText={rowError(row)}
                      onChange={setLocationAt}
                      onRemove={removeLocationAt}
                      onEnter={() => void handleSave()}
                      // Popping the on-screen keyboard the instant Settings opens is jarring on
                      // mobile; desktop keeps it since a physical keyboard has no such cost.
                      autoFocus={!isMobile && index === 0}
                    />
                  ))}
                </div>
              </SortableContext>
            </DndContext>

            <button
              type="button"
              onClick={addLocation}
              className="w-full rounded-sm border border-dashed border-border-strong py-[10px] text-[12px] font-semibold text-txt-secondary hover:border-accent-border hover:text-accent"
            >
              + Add location
            </button>
            </section>

            <div className="mt-[4px] flex min-w-0 flex-col gap-[32px] min-[768px]:mt-0">
            {showThemePicker && themePreference !== undefined && onThemePreferenceChange !== undefined && (
              <section className="flex flex-col items-start gap-[10px]">
                <h2 className="text-[15px] font-semibold text-txt-bright">Appearance</h2>
                <SegmentedControl label="Appearance" options={THEME_OPTIONS} value={themePreference} onChange={onThemePreferenceChange} />
              </section>
            )}

            {!isMobile && onClose !== undefined && (
              <section aria-labelledby="keyboard-shortcuts-title" className="flex flex-col gap-[10px]">
                <h2 id="keyboard-shortcuts-title" className="text-[15px] font-semibold text-txt-bright">Keyboard shortcuts</h2>
                <dl className="grid grid-cols-[auto_1fr] gap-x-[14px] gap-y-[6px] text-[12px] text-txt-secondary">
                  {SHORTCUTS.map(([keys, action]) => (
                    <Fragment key={keys}>
                      <dt>
                        <kbd className="font-mono text-txt-bright">{keys}</kbd>
                      </dt>
                      <dd>{action}</dd>
                    </Fragment>
                  ))}
                </dl>
              </section>
            )}

            {showKeyBarPicker && keyBarPrefs !== undefined && onKeyBarPrefsChange !== undefined && (
              <section className="flex flex-col gap-[10px]">
                <div className="flex flex-col gap-[4px]">
                  <h2 className="text-[15px] font-semibold text-txt-bright">Helper keys</h2>
                  <p className="text-[11.5px] leading-[1.5] text-txt-secondary">
                    Keys shown above the on-screen keyboard. At least one must stay enabled.
                  </p>
                </div>
                <DndContext
                  sensors={sensors}
                  collisionDetection={closestCenter}
                  modifiers={[restrictToVerticalAxis]}
                  onDragEnd={handleKeyBarDragEnd}
                >
                  <SortableContext items={keyBarPrefs.map((pref) => pref.id)} strategy={verticalListSortingStrategy}>
                    <div className={PANEL_CLASS_NAME}>
                      {keyBarPrefs.map((pref) => {
                        const entry = KEY_BAR_CATALOG.find((catalogEntry) => catalogEntry.id === pref.id);
                        if (entry === undefined) {
                          return null;
                        }
                        const isLastEnabled: boolean = pref.enabled && keyBarPrefs.filter((p) => p.enabled).length === 1;
                        return (
                          <SortableKeyRow
                            key={pref.id}
                            pref={pref}
                            label={`${entry.label} (${entry.title})`}
                            disabled={isLastEnabled}
                            onToggle={() => toggleKeyBarPref(pref.id)}
                          />
                        );
                      })}
                    </div>
                  </SortableContext>
                </DndContext>
              </section>
            )}

            <section className="flex flex-col gap-[10px]">
            <div className="flex flex-col gap-[4px]">
              <h2 className="text-[15px] font-semibold text-txt-bright">Agents</h2>
              <p className="text-[11.5px] leading-[1.5] text-txt-secondary">
                Agents shown when launching a new instance. At least one must stay enabled.
              </p>
            </div>
            <div className={PANEL_CLASS_NAME}>
              {PROVIDER_OPTIONS.map((option) => {
                const checked: boolean = enabledProviders.includes(option.value);
                const isLastEnabled: boolean = checked && enabledProviders.length === 1;
                return (
                  <label
                    key={option.value}
                    className={`flex items-center justify-between gap-[8px] text-[12px] text-txt-body ${isLastEnabled ? "opacity-50" : ""}`}
                  >
                    {option.label}
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={isLastEnabled}
                      onChange={() => toggleProvider(option.value)}
                    />
                  </label>
                );
              })}
            </div>
            </section>

            {initialGitlabTokenEnv !== undefined && (
              <section className="flex flex-col gap-[10px]">
                <div className="flex flex-col gap-[4px]">
                  <h2 className="text-[15px] font-semibold text-txt-bright">GitLab tokens</h2>
                  <p className="text-[11.5px] leading-[1.5] text-txt-secondary">
                    For each self-hosted GitLab, the name of the environment variable that holds its token where the server
                    starts. Only the name is saved, never the token.
                  </p>
                </div>
                <div className="flex flex-col gap-[10px]">
                  {gitlabRows.map((row, index) => {
                    const rowErrorText: string | null = gitlabValidation.errors[index];
                    return (
                      <div key={index} className="flex flex-col gap-[5px] rounded-lg border border-border bg-surface px-[12px] py-[9px]">
                        <div className="flex items-center gap-[8px]">
                          <input
                            className={rowErrorText !== null ? inputErrorClassName : inputClassName}
                            value={row.host}
                            aria-label="GitLab host"
                            placeholder="gitlab.example.com"
                            onChange={(event) => updateGitlabRow(index, { host: event.target.value })}
                          />
                          <input
                            className={rowErrorText !== null ? inputErrorClassName : inputClassName}
                            value={row.envName}
                            aria-label="Token variable name"
                            placeholder="GITLAB_CORP_TOKEN"
                            onChange={(event) => updateGitlabRow(index, { envName: event.target.value })}
                          />
                          <button
                            type="button"
                            onClick={() => setGitlabRows((previous) => previous.filter((_row, rowIndex) => rowIndex !== index))}
                            title="Remove host"
                            aria-label={`Remove ${row.host || "host"}`}
                            className="flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-sm text-[13px] text-txt-secondary hover:bg-diff-removed-dim hover:text-diff-removed"
                          >
                            ✕
                          </button>
                        </div>
                        {rowErrorText !== null && <div className={errorTextClassName}>⚠ {rowErrorText}</div>}
                      </div>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => setGitlabRows((previous) => [...previous, { host: "", envName: "" }])}
                    className={`${btnOutline} self-start`}
                  >
                    Add GitLab host
                  </button>
                </div>
              </section>
            )}

            {onClose !== undefined && <NotificationsSection panelClassName={PANEL_CLASS_NAME} />}

            {showAccess && (
              <section className="flex flex-col gap-[10px]">
                <h2 className="text-[15px] font-semibold text-txt-bright">Access</h2>
                {/* Each block hides itself (LAN until its address loads), so the divider and
                    padding live on the children, not on fixed slots. */}
                <div className={PANEL_CLASS_NAME + " [&>*]:py-[14px]"}>
                  <LanAccessSection />
                  <TunnelSection />
                  <SessionsSection />
                </div>
              </section>
            )}
          </div>
        </div>
        </div>
      </main>
    </div>
  );
}
