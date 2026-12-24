import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { api, ApiError } from "../api";
import { useModalEscapeStack } from "./Modal";
import { NotificationsSection } from "./NotificationsSection";
import { ConnectionLogSection } from "./ConnectionLogSection";
import { AppearanceSection } from "./AppearanceSection";
import { GradientEffect } from "./GradientEffect";
import type { ThemePreference } from "../theme";
import { copyText } from "./Sidebar";
import { GEMINI_MISSING, PROVIDER_OPTIONS } from "../providerOptions";
import {
  gitlabTokenEnvFromRows,
  gitlabTokenEnvRowsFromMap,
  validateGitlabTokenEnvRows,
  type GitlabTokenEnvRow,
} from "../gitlabTokenEnv";
import { KEY_BAR_CATALOG, reorderById, type KeyBarPref } from "../keyBar";
import type { AgentProvider, DashboardConfig, TunnelPhase, TunnelStatus } from "../types";
import {
  btnGhost,
  btnOutline,
  btnPrimary,
  btnSecondary,
  errorTextClassName,
  hintTextClassName,
  inputClassName,
  inputErrorClassName,
} from "../ui";

const PANEL_SHELL: string =
  "flex flex-col overflow-hidden rounded-[13px] border border-border bg-surface [&>*+*]:border-t [&>*+*]:border-border";
// Bordered list of rows shared by every section: padding on the rows, a divider between them.
const PANEL_CLASS_NAME: string = `${PANEL_SHELL} [&>*]:min-h-[50px] [&>*]:px-[12px] [&>*]:py-[9px] max-md:[&>*]:p-[8px]`;
const ACCESS_PANEL_CLASS_NAME: string = `${PANEL_SHELL} [&>*]:p-[16px]`;

const SECTION_TITLE_CLASS_NAME: string = "text-[16px] font-[650] tracking-[-.02em] text-txt-bright";
const SECTION_TEXT_CLASS_NAME: string = "text-[12px] leading-[1.5] text-txt-secondary";
const BLOCK_TITLE_CLASS_NAME: string = "text-[13px] font-[650] text-txt-bright";
const ROW_TEXT_CLASS_NAME: string = "text-[13px] text-txt-primary";
// V4 ghost icon button, for the row actions.
const ROW_BUTTON_CLASS_NAME: string =
  "flex min-h-[34px] min-w-[32px] shrink-0 items-center justify-center rounded-sm border border-transparent p-[5px] text-[13px] text-txt-primary hover:bg-soft disabled:cursor-not-allowed disabled:opacity-55 max-md:min-h-[40px]";

interface SetupScreenProps {
  initialLocations?: string[];
  initialEnabledProviders?: AgentProvider[];
  geminiMissing?: boolean;
  // Host to token-variable NAME. Undefined means the stored map was never loaded, so it is not sent.
  initialGitlabTokenEnv?: Record<string, string>;
  onConfigured: (config: DashboardConfig) => void;
  onClose?: () => void;
  // Mobile only: desktop never renders this section
  showKeyBarPicker?: boolean;
  keyBarPrefs?: KeyBarPref[];
  onKeyBarPrefsChange?: (prefs: KeyBarPref[]) => void;
  // Gates the Remote access (tunnel) section: never on mobile, and desktop-only hostname below
  isMobile?: boolean;
  // Settings only: first-run Setup has no Appearance section.
  themePreference?: ThemePreference;
  onThemeChange?: (preference: ThemePreference) => void;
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

interface MoveButtonsProps {
  name: string;
  // Absent at that end of the list, which disables the button.
  onUp?: () => void;
  onDown?: () => void;
}

function MoveButtons({ name, onUp, onDown }: MoveButtonsProps) {
  return (
    <>
      <button type="button" disabled={onUp === undefined} aria-label={`Move ${name} up`} onClick={onUp} className={ROW_BUTTON_CLASS_NAME}>
        ↑
      </button>
      <button type="button" disabled={onDown === undefined} aria-label={`Move ${name} down`} onClick={onDown} className={ROW_BUTTON_CLASS_NAME}>
        ↓
      </button>
    </>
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
    <div className="flex flex-col gap-[9px]">
      <h3 className={BLOCK_TITLE_CLASS_NAME}>Same Wi-Fi network</h3>
      <p className={SECTION_TEXT_CLASS_NAME}>Open MI from another device on your local network.</p>
      <code className="break-all font-mono text-[13px] text-txt-primary">{url}</code>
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
    <div className="flex flex-col gap-[9px]">
      <div className="flex items-center gap-[10px]">
        <h3 className={BLOCK_TITLE_CLASS_NAME}>Remote access</h3>
        {status !== null && (
          <b className="ml-auto text-[13px] font-bold capitalize text-txt-primary">{status.state}</b>
        )}
      </div>
      <p className={SECTION_TEXT_CLASS_NAME}>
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
            className={btnSecondary}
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
    <div className="flex flex-col gap-[9px]">
      <h3 className={BLOCK_TITLE_CLASS_NAME}>Sign out other devices</h3>
      <p className={SECTION_TEXT_CLASS_NAME}>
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
  geminiMissing = false,
  initialGitlabTokenEnv,
  onConfigured,
  onClose,
  showKeyBarPicker = false,
  keyBarPrefs,
  onKeyBarPrefsChange,
  isMobile = false,
  themePreference,
  onThemeChange,
}: SetupScreenProps) {
  const [locations, setLocations] = useState<LocationRow[]>(() => rowsFromInitial(initialLocations));
  const [existsMap, setExistsMap] = useState<Record<string, boolean>>({});
  const [enabledProviders, setEnabledProviders] = useState<AgentProvider[]>(
    initialEnabledProviders ?? PROVIDER_OPTIONS.map((option) => option.value)
  );
  const [gitlabRows, setGitlabRows] = useState<GitlabTokenEnvRow[]>(() => gitlabTokenEnvRowsFromMap(initialGitlabTokenEnv));
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState<boolean>(false);

  // No-op when onClose is absent (first-run setup, before any locations are configured):
  // Escape still needs a handler on the stack so it does not fall through to whatever is behind it.
  useModalEscapeStack(onClose ?? (() => undefined));
  // Only first-run Setup shows a gradient theme; Settings stays on solid surfaces.
  const firstRun: boolean = onClose === undefined;

  const toggleProvider = (value: AgentProvider): void => {
    setEnabledProviders((previous) =>
      previous.includes(value) ? previous.filter((provider) => provider !== value) : [...previous, value],
    );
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

  const moveLocation = (index: number, offset: -1 | 1): void => {
    setLocations((previousLocations) => {
      const next: LocationRow[] = previousLocations.slice();
      [next[index], next[index + offset]] = [next[index + offset], next[index]];
      return next;
    });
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
  const validationErrors: string[] = locations.flatMap((row) => {
    const errorText: string | null = rowError(row);
    return errorText === null ? [] : [`${row.value.trim()}: ${errorText}`];
  });
  if (enabledProviders.length === 0) {
    validationErrors.push("At least one agent must remain enabled.");
  }
  const gitlabValidation = validateGitlabTokenEnvRows(gitlabRows);
  const canSave: boolean =
    locations.some((row) => row.value.trim() !== "") && validationErrors.length === 0 && gitlabValidation.valid;
  // Keys switched off are not in the bar, so the arrows skip over them.
  const enabledKeyIds: KeyBarPref["id"][] = (keyBarPrefs ?? []).filter((pref) => pref.enabled).map((pref) => pref.id);
  const moveKeyTo = (id: KeyBarPref["id"], neighborId: KeyBarPref["id"] | undefined): (() => void) | undefined => {
    if (neighborId === undefined || keyBarPrefs === undefined || onKeyBarPrefsChange === undefined) {
      return undefined;
    }
    return () => onKeyBarPrefsChange(reorderById(keyBarPrefs, id, neighborId));
  };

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
      <div className={`flex h-screen items-center justify-center px-[16px] ${firstRun ? "gradient-surface" : ""}`}>
        {firstRun && <GradientEffect />}
        <div className={`${firstRun ? "gradient-card" : ""} flex w-full max-w-[480px] flex-col items-center gap-[10px] rounded-lg border border-dashed border-border-strong p-[32px] text-center`}>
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
    <div className={`flex h-dvh-full flex-col bg-app leading-[normal] ${firstRun ? "gradient-surface" : ""}`}>
      {firstRun && <GradientEffect />}
      {/* Full-page pagebar, replacing the old centered floating card: matches the approved
          05-settings.html composition. Cancel/Save live here instead of at the bottom of the
          form so they stay reachable without scrolling on a long Setup/Settings page. */}
      <header className="flex h-[58px] shrink-0 items-center gap-[8px] border-b border-border bg-surface px-[14px] sm:px-[24px]">
        <strong className="text-[15px] font-bold text-txt-bright">{onClose !== undefined ? "Settings" : "Initial setup"}</strong>
        <div className="flex-1" />
        {onClose !== undefined && (
          <button type="button" onClick={onClose} className={`${btnGhost} max-md:min-h-[40px]`}>
            Cancel
          </button>
        )}
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={!canSave || saving}
          className={`${btnPrimary} max-md:min-h-[40px]`}
        >
          {saving ? "Saving…" : "Save"}
        </button>
      </header>

      <main className={`flex-1 overflow-y-auto ${firstRun ? "gradient-frame" : ""}`}>
        <div className={`${firstRun ? "gradient-card" : ""} mx-auto max-w-[1800px] px-[16px] py-[24px] sm:px-[28px] sm:py-[42px] lg:px-[48px]`}>
          {errorMessage !== null && <div className={`mb-[18px] ${errorTextClassName}`}>{errorMessage}</div>}
        <div className={contentLayoutClassName}>
          <div className="flex flex-col min-[768px]:col-span-2">
            <div className="text-[10px] font-bold uppercase tracking-[.09em] text-txt-secondary">AI Multi-Instance</div>
            <h1 className="my-[12px] text-[26px] font-[650] leading-[1.15] tracking-[-.045em] text-txt-bright min-[768px]:text-[29px]">
              {onClose !== undefined ? "Your workspace" : "Set up your workspace"}
            </h1>
            <p className="text-[12.5px] leading-[1.6] text-txt-secondary">
              {onClose !== undefined
                ? "Manage access, locations and agents."
                : "Choose where sessions can open and which agents are available."}
            </p>
          </div>
            <section className="flex min-w-0 flex-col gap-[10px]">
            <div className="flex flex-col gap-[10px]">
              <h2 className={SECTION_TITLE_CLASS_NAME}>Locations</h2>
              <p className={SECTION_TEXT_CLASS_NAME}>Folders where terminals open. Multiple instances can share a location.</p>
            </div>

            <div className={PANEL_CLASS_NAME}>
              {locations.map((row, index) => (
                <div key={row.id} className="flex items-center gap-[8px] max-md:gap-[4px]">
                  <input
                    className={`${inputClassName} min-w-0 flex-1 font-mono text-[12px]!`}
                    value={row.value}
                    aria-label="Location path"
                    aria-invalid={rowError(row) !== null}
                    placeholder="/Users/your-user/projects/my-repo"
                    onChange={(event) => setLocationAt(row.id, event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        void handleSave();
                      }
                    }}
                  />
                  <MoveButtons
                    name="location"
                    onUp={index === 0 ? undefined : () => moveLocation(index, -1)}
                    onDown={index === locations.length - 1 ? undefined : () => moveLocation(index, 1)}
                  />
                  <button
                    type="button"
                    onClick={() => removeLocationAt(row.id)}
                    title="Remove location"
                    aria-label="Remove location"
                    className={ROW_BUTTON_CLASS_NAME}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>

            <button type="button" onClick={addLocation} className={`${btnSecondary} self-start`}>
              + Add location
            </button>
            </section>

            <div className="mt-[4px] flex min-w-0 flex-col gap-[32px] min-[768px]:mt-0">
            {showAccess && (
              <section className="flex flex-col gap-[10px]">
                <h2 className={SECTION_TITLE_CLASS_NAME}>Access</h2>
                <p className={SECTION_TEXT_CLASS_NAME}>Available on the local desktop host.</p>
                {/* Each block hides itself (LAN until its address loads), so the divider and
                    padding live on the children, not on fixed slots. */}
                <div className={ACCESS_PANEL_CLASS_NAME}>
                  <LanAccessSection />
                  <TunnelSection />
                  <SessionsSection />
                </div>
              </section>
            )}

            <section className="flex flex-col gap-[10px]">
              <h2 className={SECTION_TITLE_CLASS_NAME}>Agents</h2>
              <p className={SECTION_TEXT_CLASS_NAME}>At least one agent must remain enabled.</p>
              <div className={PANEL_CLASS_NAME}>
                {PROVIDER_OPTIONS.map((option) => (
                  <label key={option.value} className={`flex items-center justify-between gap-[8px] max-md:gap-[4px] ${ROW_TEXT_CLASS_NAME}`}>
                    {option.label}
                    {option.value === "gemini" && geminiMissing ? " (not available)" : ""}
                    <input
                      type="checkbox"
                      checked={enabledProviders.includes(option.value)}
                      onChange={() => toggleProvider(option.value)}
                    />
                  </label>
                ))}
              </div>
              {geminiMissing && <p className={SECTION_TEXT_CLASS_NAME}>{GEMINI_MISSING}</p>}
            </section>

            {showKeyBarPicker && keyBarPrefs !== undefined && onKeyBarPrefsChange !== undefined && (
              <section className="flex flex-col gap-[10px]">
                <h2 className={SECTION_TITLE_CLASS_NAME}>Helper keys</h2>
                <p className={SECTION_TEXT_CLASS_NAME}>Keys shown above the on-screen keyboard. At least one must stay enabled.</p>
                <div className={PANEL_CLASS_NAME}>
                  {keyBarPrefs.map((pref) => {
                    const entry = KEY_BAR_CATALOG.find((catalogEntry) => catalogEntry.id === pref.id);
                    if (entry === undefined) {
                      return null;
                    }
                    const enabledIndex: number = enabledKeyIds.indexOf(pref.id);
                    const isLastEnabled: boolean = pref.enabled && enabledKeyIds.length === 1;
                    return (
                      <div key={pref.id} className="flex items-center gap-[8px] max-md:gap-[4px]">
                        <label
                          title={entry.title}
                          className={`flex min-w-0 flex-1 items-center gap-[10px] ${ROW_TEXT_CLASS_NAME} ${isLastEnabled ? "opacity-50" : ""}`}
                        >
                          <input
                            type="checkbox"
                            checked={pref.enabled}
                            disabled={isLastEnabled}
                            aria-label={entry.title}
                            onChange={() => toggleKeyBarPref(pref.id)}
                          />
                          <span className="font-mono">{entry.label}</span>
                        </label>
                        {pref.enabled && (
                          <MoveButtons
                            name={entry.title}
                            onUp={moveKeyTo(pref.id, enabledKeyIds[enabledIndex - 1])}
                            onDown={moveKeyTo(pref.id, enabledKeyIds[enabledIndex + 1])}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {onClose !== undefined && themePreference !== undefined && onThemeChange !== undefined && (
              <AppearanceSection themePreference={themePreference} onThemeChange={onThemeChange} panelClassName={PANEL_CLASS_NAME} />
            )}

            {onClose !== undefined && <NotificationsSection panelClassName={PANEL_CLASS_NAME} />}

            {onClose !== undefined && <ConnectionLogSection panelClassName={PANEL_CLASS_NAME} />}

            {initialGitlabTokenEnv !== undefined && (
              <section className="flex flex-col gap-[10px]">
                <h2 className={SECTION_TITLE_CLASS_NAME}>GitLab tokens</h2>
                <p className={SECTION_TEXT_CLASS_NAME}>
                  For each self-hosted GitLab, the name of the environment variable that holds its token where the server
                  starts. Only the name is saved, never the token.
                </p>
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
                    className={`${btnSecondary} self-start`}
                  >
                    Add GitLab host
                  </button>
                </div>
              </section>
            )}

            {validationErrors.length > 0 && (
              <p role="alert" className="break-words text-[13px] text-diff-removed">
                {validationErrors.join(". ")}
              </p>
            )}
          </div>
        </div>
        </div>
      </main>
    </div>
  );
}
