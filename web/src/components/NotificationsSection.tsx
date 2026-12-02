import { useState } from "react";
import {
  KIND_LABELS,
  getNotificationPrefs,
  permissionState,
  setNotificationPrefs,
  type NotificationKind,
  type NotificationPrefs,
  type PermissionState,
} from "../notifications";
import { btnOutline } from "../ui";

const EXPLANATIONS: Record<PermissionState, string> = {
  default: "This browser has not been asked for permission yet.",
  granted: "Notifications are allowed in this browser.",
  denied: "Notifications are blocked. Allow them for this site in the browser settings. Needs you still works.",
  insecure:
    "Browsers only allow notifications on a secure address: open MI at http://localhost on the Mac, or through the https tunnel. Needs you still works.",
  unsupported: "This browser cannot show notifications from an open tab. Needs you still works.",
};

// Saved at once, per device, like Appearance: Cancel does not revert them.
export function NotificationsSection({ panelClassName }: { panelClassName: string }) {
  const [prefs, setPrefs] = useState<NotificationPrefs>(getNotificationPrefs);
  const [permission, setPermission] = useState<PermissionState>(permissionState);

  const toggle = (kind: NotificationKind): void => {
    const next: NotificationPrefs = { ...prefs, [kind]: !prefs[kind] };
    setPrefs(next);
    setNotificationPrefs(next);
  };

  const askPermission = (): void => {
    Notification.requestPermission()
      .then(() => setPermission(permissionState()))
      .catch((error: unknown) => console.error("Could not ask for notification permission:", error));
  };

  return (
    <section className="flex flex-col gap-[10px]">
      <div className="flex flex-col gap-[4px]">
        <h2 className="text-[15px] font-semibold text-txt-bright">Notifications</h2>
        <p className="text-[11.5px] leading-[1.5] text-txt-secondary">
          Browser notifications while MI is open in a tab, set per device. They show the session name and state only.
        </p>
      </div>
      <div className={panelClassName}>
        {(Object.keys(KIND_LABELS) as NotificationKind[]).map((kind) => (
          <label key={kind} className="flex items-center justify-between gap-[8px] text-[12px] text-txt-body">
            {KIND_LABELS[kind]}
            <input type="checkbox" checked={prefs[kind]} onChange={() => toggle(kind)} />
          </label>
        ))}
      </div>
      <p role="status" className="text-[11.5px] leading-[1.5] text-txt-secondary">
        {EXPLANATIONS[permission]}
      </p>
      {permission === "default" && (
        <button type="button" onClick={askPermission} className={`${btnOutline} self-start`}>
          Enable notifications
        </button>
      )}
    </section>
  );
}
