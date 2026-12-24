import { STATES } from "./agentState";
import type { Need } from "./needsYou";
import type { HistoryRecord } from "./types";

// Browser notifications only, while a tab is open (no push, no service worker).
export type NotificationKind = "waiting" | "stalled" | "failed" | "completed";
export type NotificationPrefs = Record<NotificationKind, boolean>;
export type PermissionState = NotificationPermission | "insecure" | "unsupported";

// The part of a history record read here.
export type ClosedRecord = Pick<HistoryRecord, "recordId" | "id" | "label"> & {
  result: { status: "completed" | "failed" | "cancelled"; text?: string } | null;
};

export interface NotificationEvent {
  key: string;
  kind: NotificationKind;
  instanceId: string;
  label: string;
  // The state's name, when it says more than the kind.
  body?: string;
}

export const KIND_LABELS: Record<NotificationKind, string> = {
  waiting: "Your turn",
  stalled: "Stalled",
  failed: "Failed",
  completed: "Completed",
};

const STORAGE_KEY = "ccdash.notifications";
const DEFAULT_PREFS: NotificationPrefs = { waiting: true, stalled: true, failed: true, completed: false };

export function getNotificationPrefs(): NotificationPrefs {
  const prefs: NotificationPrefs = { ...DEFAULT_PREFS };
  let stored: unknown = null;
  try {
    stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  if (typeof stored !== "object" || stored === null) return prefs;
  for (const kind of Object.keys(prefs) as NotificationKind[]) {
    const value: unknown = (stored as Record<string, unknown>)[kind];
    if (typeof value === "boolean") prefs[kind] = value;
  }
  return prefs;
}

export function setNotificationPrefs(prefs: NotificationPrefs): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
}

export function permissionState(): PermissionState {
  // Android only notifies from a service worker: its constructor throws even when granted.
  if (/Android/i.test(navigator.userAgent)) return "unsupported";
  // Checked before the API itself, which some browsers hide on plain http (http://ai.local).
  if (!window.isSecureContext) return "insecure";
  if (typeof Notification === "undefined") return "unsupported";
  return Notification.permission;
}

export function notificationsActive(): boolean {
  return permissionState() === "granted" && Object.values(getNotificationPrefs()).some(Boolean);
}

export function needEvents(needs: Need[]): NotificationEvent[] {
  return needs.map(({ instance, kind: needKind, state, since }) => {
    // One notification per wait, whether or not it is verified later.
    const kind: NotificationKind = needKind === "possible" ? "waiting" : needKind;
    return { key: `need:${instance.id}:${kind}:${since}`, kind, instanceId: instance.id, label: instance.label, body: STATES[state].name };
  });
}

// A cancelled close is not a failure, and a close with no result is neither.
export function closeEvents(records: ClosedRecord[]): NotificationEvent[] {
  return records.flatMap((record) => {
    const status = record.result?.status;
    if (status !== "completed" && status !== "failed") return [];
    return [{ key: `close:${record.recordId}`, kind: status, instanceId: record.id, label: record.label }];
  });
}

// A null `seen` is the first look: what is already there is no transition. Keys are never dropped,
// so a need that vanishes for one poll does not notify again.
export function takeFresh(
  seen: ReadonlySet<string> | null,
  events: NotificationEvent[],
): { seen: Set<string>; fresh: NotificationEvent[] } {
  const fresh: NotificationEvent[] = seen === null ? [] : events.filter((event) => !seen.has(event.key));
  return { seen: new Set([...(seen ?? []), ...events.map((event) => event.key)]), fresh };
}

export function notify(events: NotificationEvent[], onOpen: (instanceId: string) => void): void {
  if (events.length === 0 || permissionState() !== "granted") return;
  const prefs: NotificationPrefs = getNotificationPrefs();
  for (const event of events) {
    if (!prefs[event.kind]) continue;
    try {
      // Name and state only: no prompt, path, branch or result text leaves the page.
      const notification = new Notification(event.label, { body: event.body ?? KIND_LABELS[event.kind], tag: event.key });
      notification.onclick = (): void => {
        window.focus();
        notification.close();
        // A completed or failed session is closed: there is nothing to open.
        if (event.kind === "waiting" || event.kind === "stalled") onOpen(event.instanceId);
      };
    } catch (error) {
      console.error("Could not show a notification:", error);
    }
  }
}
