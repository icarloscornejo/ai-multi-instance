import { useState } from "react";
import {
  clearConnectionLog,
  isConnectionLogEnabled,
  readConnectionLog,
  setConnectionLogEnabled,
} from "../connectionLog";
import { btnOutline } from "../ui";
import { copyText } from "./Sidebar";

// Saved at once, per device, like Appearance and Notifications.
export function ConnectionLogSection({ panelClassName }: { panelClassName: string }) {
  const [enabled, setEnabled] = useState<boolean>(isConnectionLogEnabled);
  const [entries, setEntries] = useState<string[]>(readConnectionLog);
  const [copyFailed, setCopyFailed] = useState<boolean>(false);
  const text: string = entries.join("\n");
  const copy = async (): Promise<void> => {
    setCopyFailed(!(await copyText(readConnectionLog().join("\n")).catch(() => false)));
  };

  return (
    <section aria-label="Connection log" className="flex flex-col gap-[10px]">
      <h2 className="text-[16px] font-[650] tracking-[-.02em] text-txt-bright">Connection log</h2>
      <p className="text-[12px] leading-[1.5] text-txt-secondary">
        Records when this device hides and returns and what the terminal connection does. Never what you type or see.
      </p>
      <div className={panelClassName}>
        <label className="flex items-center justify-between gap-[8px] text-[13px] text-txt-primary">
          Record the connection
          <input
            type="checkbox"
            checked={enabled}
            onChange={() => {
              setConnectionLogEnabled(!enabled);
              setEnabled(!enabled);
            }}
          />
        </label>
      </div>
      {entries.length > 0 && (
        <pre tabIndex={0} className="max-h-[220px] overflow-auto rounded-md border border-border bg-surface p-[10px] text-[11px] text-txt-secondary">
          {text}
        </pre>
      )}
      <div className="flex gap-[8px]">
        <button type="button" onClick={() => setEntries(readConnectionLog())} className={btnOutline}>
          Refresh
        </button>
        <button type="button" onClick={() => void copy()} className={btnOutline}>
          {copyFailed ? "Copy failed" : "Copy"}
        </button>
        <button
          type="button"
          onClick={() => {
            clearConnectionLog();
            setEntries([]);
          }}
          className={btnOutline}
        >
          Clear
        </button>
      </div>
    </section>
  );
}
