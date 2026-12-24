import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Need } from "./needsYou";
import {
  closeEvents,
  getNotificationPrefs,
  needEvents,
  notificationsActive,
  notify,
  permissionState,
  setNotificationPrefs,
  takeFresh,
  type ClosedRecord,
} from "./notifications";
import type { Instance } from "./types";

let storage: Map<string, string>;
let shown: FakeNotification[];
const focus = vi.fn();

class FakeNotification {
  static permission: NotificationPermission = "granted";
  static requestPermission = vi.fn();
  onclick: (() => void) | null = null;
  close = vi.fn();
  constructor(
    readonly title: string,
    readonly options: NotificationOptions,
  ) {
    shown.push(this);
  }
}

beforeEach(() => {
  storage = new Map<string, string>();
  shown = [];
  focus.mockClear();
  FakeNotification.permission = "granted";
  FakeNotification.requestPermission.mockClear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string): string | null => storage.get(key) ?? null,
    setItem: (key: string, value: string): void => void storage.set(key, value),
  });
  vi.stubGlobal("Notification", FakeNotification);
  vi.stubGlobal("window", { isSecureContext: true, focus });
  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Macintosh)" });
});

const need = (id: string, kind: Need["kind"], since: string): Need => ({
  instance: { id, label: `label-${id}` } as Instance,
  parent: undefined,
  kind,
  state: kind,
  since,
});

const record = (recordId: string, status: "completed" | "failed" | "cancelled" | null): ClosedRecord => ({
  recordId,
  id: `id-${recordId}`,
  label: `label-${recordId}`,
  result: status === null ? null : { status, text: "secret details" },
});

describe("preferences", () => {
  it("defaults to everything but completed", () => {
    expect(getNotificationPrefs()).toEqual({ waiting: true, stalled: true, failed: true, completed: false });
  });

  it("persists a change on this device", () => {
    setNotificationPrefs({ ...getNotificationPrefs(), completed: true, waiting: false });
    expect(getNotificationPrefs()).toEqual({ waiting: false, stalled: true, failed: true, completed: true });
  });

  it("reads a corrupt value as the defaults", () => {
    storage.set("ccdash.notifications", "{nope");
    expect(getNotificationPrefs().waiting).toBe(true);
  });
});

describe("permission states", () => {
  it("passes the browser answer through", () => {
    for (const permission of ["default", "granted", "denied"] as const) {
      FakeNotification.permission = permission;
      expect(permissionState()).toBe(permission);
    }
  });

  it("is insecure without a secure context, even when the API is missing", () => {
    vi.stubGlobal("window", { isSecureContext: false });
    vi.stubGlobal("Notification", undefined);
    expect(permissionState()).toBe("insecure");
  });

  it("is unsupported without the API or on Android", () => {
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Linux; Android 14)" });
    expect(permissionState()).toBe("unsupported");
    vi.stubGlobal("navigator", { userAgent: "iPhone" });
    vi.stubGlobal("Notification", undefined);
    expect(permissionState()).toBe("unsupported");
  });

  it("is active only when granted and something is on", () => {
    expect(notificationsActive()).toBe(true);
    setNotificationPrefs({ waiting: false, stalled: false, failed: false, completed: false });
    expect(notificationsActive()).toBe(false);
    setNotificationPrefs({ waiting: true, stalled: false, failed: false, completed: false });
    FakeNotification.permission = "denied";
    expect(notificationsActive()).toBe(false);
  });

  it("never asks for permission by itself", () => {
    FakeNotification.permission = "default";
    notificationsActive();
    notify(needEvents([need("a", "waiting", "t1")]), () => undefined);
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled();
    expect(shown).toHaveLength(0);
  });
});

describe("transitions", () => {
  const keys = (events: { key: string }[]): string[] => events.map((event) => event.key);

  it("treats the first look as the baseline", () => {
    expect(takeFresh(null, needEvents([need("a", "waiting", "t1")])).fresh).toEqual([]);
  });

  it("fires once per need, not once per poll", () => {
    const baseline = takeFresh(null, []);
    const first = takeFresh(baseline.seen, needEvents([need("a", "waiting", "t1")]));
    expect(first.fresh).toHaveLength(1);
    expect(takeFresh(first.seen, needEvents([need("a", "waiting", "t1")])).fresh).toEqual([]);
  });

  it("notifies once for a possible wait that turns out to be pending", () => {
    const first = takeFresh(takeFresh(null, []).seen, needEvents([need("a", "possible", "t1")]));
    expect(first.fresh).toMatchObject([{ kind: "waiting" }]);
    expect(takeFresh(first.seen, needEvents([need("a", "waiting", "t1")])).fresh).toEqual([]);
  });

  it("does not repeat a need that flickers, but a new one does fire", () => {
    const first = takeFresh(takeFresh(null, []).seen, needEvents([need("a", "waiting", "t1")]));
    const gone = takeFresh(first.seen, []);
    expect(takeFresh(gone.seen, needEvents([need("a", "waiting", "t1")])).fresh).toEqual([]);
    expect(keys(takeFresh(gone.seen, needEvents([need("a", "waiting", "t2")])).fresh)).toHaveLength(1);
    expect(keys(takeFresh(gone.seen, needEvents([need("a", "stalled", "t1")])).fresh)).toHaveLength(1);
  });

  it("only completed and failed closes are events", () => {
    const events = closeEvents([record("1", "failed"), record("2", "cancelled"), record("3", null), record("4", "completed")]);
    expect(events.map((event) => event.kind)).toEqual(["failed", "completed"]);
  });
});

describe("showing", () => {
  it("carries only the session name and state", () => {
    notify(closeEvents([record("1", "failed")]), () => undefined);
    expect(shown[0].title).toBe("label-1");
    expect(shown[0].options.body).toBe("Failed");
    expect(JSON.stringify(shown[0].options)).not.toContain("secret");
  });

  it("skips a kind that is off", () => {
    notify(closeEvents([record("1", "completed")]), () => undefined);
    expect(shown).toHaveLength(0);
  });

  it("click focuses MI and opens only a live session", () => {
    const opened: string[] = [];
    notify([...needEvents([need("a", "waiting", "t1")]), ...closeEvents([record("1", "failed")])], (id) => opened.push(id));
    for (const notification of shown) notification.onclick?.();
    expect(focus).toHaveBeenCalledTimes(2);
    expect(opened).toEqual(["a"]);
    expect(shown[0].close).toHaveBeenCalled();
  });
});
