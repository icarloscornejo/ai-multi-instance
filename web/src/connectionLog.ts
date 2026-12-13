// Opt-in diagnostic log of the terminal connection, kept on this device. It records events and
// timings only, never what was typed or printed.
const ENABLED_KEY = "ccdash.connectionLog.enabled";
const ENTRIES_KEY = "ccdash.connectionLog";
export const CONNECTION_LOG_LIMIT = 300;

export function isConnectionLogEnabled(): boolean {
  return localStorage.getItem(ENABLED_KEY) === "1";
}

export function setConnectionLogEnabled(enabled: boolean): void {
  if (enabled) localStorage.setItem(ENABLED_KEY, "1");
  else localStorage.removeItem(ENABLED_KEY);
}

export function readConnectionLog(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(ENTRIES_KEY) ?? "[]");
    return Array.isArray(stored) ? stored : [];
  } catch {
    return [];
  }
}

export function clearConnectionLog(): void {
  localStorage.removeItem(ENTRIES_KEY);
}

export function logConnection(instanceId: string, event: string): void {
  if (!isConnectionLogEnabled()) return;
  const entries: string[] = [...readConnectionLog(), `${new Date().toISOString()} ${instanceId} ${event}`];
  try {
    localStorage.setItem(ENTRIES_KEY, JSON.stringify(entries.slice(-CONNECTION_LOG_LIMIT)));
  } catch {
    // A full storage must never break the terminal.
  }
}

// Page wide, not tied to a terminal: opening Settings unmounts them.
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => logConnection("page", `page ${document.visibilityState}`));
}
