import type { ReactNode } from "react";
import { onTabListKeyDown } from "./ExternalData";
import { remoteLabel, type RemoteOrchestrator } from "../railGroups";
import { LineIcon, SCREEN_ICON } from "./InstanceCard";
import { MetricRow, SectionHeader } from "./primitives";

export type SessionTabKey = "terminal" | "conversation" | "details";

const SESSION_TABS: { key: SessionTabKey; name: string }[] = [
  { key: "terminal", name: "Terminal" },
  { key: "conversation", name: "Conversation" },
  { key: "details", name: "Details" },
];

interface SessionTabsProps {
  value: SessionTabKey;
  // clicked: false while arrowing through the tabs, which saves no choice.
  onChange: (next: SessionTabKey, clicked: boolean) => void;
  // True while a tab chosen with the keyboard keeps the focus: the terminal must not take it.
  onKeyboardFocus: (held: boolean) => void;
  // False while reading is turned off for this session.
  conversation: boolean;
  // Inside the desktop top bar: no Details tab (it is the right panel there) and no strip of its own.
  inBar?: boolean;
}

// The session's views: in the top bar on desktop, V4's .tabs strip on a phone.
export function SessionTabs({ value, onChange, onKeyboardFocus, conversation, inBar = false }: SessionTabsProps) {
  const tabs = SESSION_TABS.filter(
    (tab) => (conversation || tab.key !== "conversation") && !(inBar && tab.key === "details"),
  );
  const index: number = tabs.findIndex((tab) => tab.key === value);
  return (
    // A landmark: the bar sits between the header and main.
    <nav aria-label="Session tabs" className={inBar ? "h-full" : "shrink-0"}>
    <div
      role="tablist"
      aria-label="Session views"
      onKeyDown={(event) =>
        onTabListKeyDown(event, index, tabs.length, (next) => {
          onKeyboardFocus(true);
          onChange(tabs[next].key, false);
        })
      }
      onBlur={(event) => {
        // Told after the focus lands: mid-blur it is on the body, and the terminal would take it.
        if (!event.currentTarget.contains(event.relatedTarget)) setTimeout(() => onKeyboardFocus(false), 0);
      }}
      className={inBar ? "flex h-full gap-[4px]" : "flex h-[43px] gap-[4px] border-b border-line bg-panel px-[15px]"}
    >
      {tabs.map((tab) => (
        <button
          key={tab.key}
          type="button"
          role="tab"
          aria-selected={tab.key === value}
          tabIndex={tab.key === value ? 0 : -1}
          onClick={() => {
            onKeyboardFocus(false);
            onChange(tab.key, true);
          }}
          className={`whitespace-nowrap border-b-2 px-[11px] py-[12px] text-[13px] leading-[normal] focus-visible:-outline-offset-2! ${
            tab.key === value ? "border-ink font-[650] text-txt-primary" : "border-transparent text-txt-secondary"
          }`}
        >
          {tab.name}
        </button>
      ))}
    </div>
    </nav>
  );
}

// The Details tab's body: the inspector the caller passes in.
export function DetailsTab({ children }: { children: ReactNode }) {
  return (
    <div
      role="tabpanel"
      aria-label="Details"
      tabIndex={0}
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-[16px] overflow-auto bg-terminal p-[22px] *:shrink-0"
    >
      {children}
    </div>
  );
}

// The right column of the views that belong to no session.
export function WorkspaceInspector({ active, needCount, orchestrators }: { active: number; needCount: number; orchestrators: number }) {
  return (
    <aside aria-label="Inspector" className="flex w-[286px] flex-none flex-col overflow-y-auto border-l border-border bg-panel2 p-[22px_18px]">
      <h2 className="mb-[18px] text-[14px] font-[650] tracking-[-.28px] text-txt-bright">Workspace</h2>
      <section className="flex flex-col gap-[9px] border-t border-border py-[15px]">
        <SectionHeader>Sessions</SectionHeader>
        <MetricRow label="Active" value={`${active}`} />
        <MetricRow label="Needs you" value={`${needCount}`} />
        <MetricRow label="Orchestrators" value={`${orchestrators}`} />
      </section>
    </aside>
  );
}

const topbarButton: string =
  "flex min-h-[38px] shrink-0 items-center justify-center gap-[4px] rounded-sm border border-transparent bg-transparent px-[11px] py-[8px] text-[13px] leading-[normal] text-txt-primary hover:bg-soft max-md:min-h-[40px]";

interface ViewTopbarProps {
  title: string;
  // Phone only.
  mobile?: { onBack: () => void; needCount: number; onNeedsClick: () => void; onSettingsClick: () => void };
  // Desktop only.
  inspector?: { open: boolean; onToggle: () => void };
}

// An orchestrator of another computer: only text, nothing here can act on it. Back only on a phone,
// which has no menu to leave by.
export function RemoteOrchestratorView({ remote, onBack }: { remote: RemoteOrchestrator; onBack?: () => void }) {
  const name: string = remoteLabel(remote);
  return (
    <>
      <div className="grid h-[48px] shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-[6px] border-b border-line bg-panel px-[12px]">
        {onBack && (
          <button type="button" aria-label="Back" onClick={onBack} className={`${topbarButton} justify-self-start`}>
            <LineIcon>
              <path d="m15 6-6 6 6 6" />
            </LineIcon>
          </button>
        )}
        <span className="col-start-2 min-w-0 truncate text-[14px] font-[650] text-txt-bright">{name}</span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-[10px] px-[24px] text-center text-txt-secondary">
        <LineIcon>{SCREEN_ICON}</LineIcon>
        <h2 className="text-[18px] font-[650] text-txt-bright">
          {remote.name} runs on {remote.computer}
        </h2>
        <p className="text-[13px] leading-[1.6]">
          Go to that computer to see it.
          <br />
          This one only runs its drivers.
        </p>
      </div>
    </>
  );
}

// V4's .topbar for Workspace, Needs you and History.
export function ViewTopbar({ title, mobile, inspector }: ViewTopbarProps) {
  return (
    // Not a header element: it can sit inside main, where a banner landmark is not allowed.
    <div className="flex min-h-[58px] shrink-0 items-center gap-[12px] border-b border-line bg-panel px-[20px] max-md:gap-[6px] max-md:px-[12px]">
      {mobile && (
        <button type="button" aria-label="Back" onClick={mobile.onBack} className={topbarButton}>
          <LineIcon>
            <path d="m15 6-6 6 6 6" />
          </LineIcon>
        </button>
      )}
      <span className="min-w-0 flex-1 truncate text-[14px] font-[650] text-txt-bright">{title}</span>
      {mobile && (
        <>
          <button type="button" aria-label={`Needs you, ${mobile.needCount} sessions`} onClick={mobile.onNeedsClick} className={topbarButton}>
            <LineIcon>
              <path d="M3 5h18v14H3zM3 13h5l2 3h4l2-3h5" />
            </LineIcon>
            {mobile.needCount}
          </button>
          <button type="button" aria-label="Settings" onClick={mobile.onSettingsClick} className={topbarButton}>
            ⚙
          </button>
        </>
      )}
      {inspector && (
        <button type="button" aria-label="Inspector" title="Inspector" aria-expanded={inspector.open} onClick={inspector.onToggle} className={topbarButton}>
          <LineIcon>
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <path d="M15 4v16" />
          </LineIcon>
        </button>
      )}
    </div>
  );
}
