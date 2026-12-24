import { useContext, useEffect, useState, type ReactNode } from "react";
import { AgentEntriesContext, shownState } from "../agentState";
import {
  PROVIDER_DEFAULT_COMMANDS,
  PROVIDER_LABELS,
  describeLiveStatus,
  formatAge,
  formatCompactNumber,
  formatLongResetTime,
  formatReview,
  formatShortResetTime,
  formatUpstream,
  isStopped,
  sessionStatus,
  upstreamFor,
} from "../liveStatusFormatting";
import type { AgentState, Instance, LiveStatus, PrEventsResponse, UpdateInstancePayload } from "../types";
import type { StatusKind } from "../agentState";
import { ExternalData } from "./ExternalData";
import { useSessionData } from "../hooks/useSessionData";
import { prEventsHeading } from "../prEvents";
import { restartBlockReason } from "../restartAction";
import { PrEventsControl } from "./PrEventsControl";
import { Button, MetricRow, SectionHeader, StatusLabel } from "./primitives";
import { safeLink } from "../externalData";
import { DetachDialog } from "./DetachDialog";
import { linkClassName } from "./Markdown";
import { SessionActivity } from "./WorkspaceViews";

interface SidebarProps {
  instance: Instance;
  // Lifted from a single useLiveStatus call at the desktop workbench level (App.tsx) instead
  // of polled here directly: the session bar above the terminal shows the same branch, and
  // two independent polls would double the request traffic and could show two different
  // snapshots for the same instance.
  liveStatus: LiveStatus | null;
  gitBranch: string | null;
  onUpdate: (instanceId: string, payload: UpdateInstancePayload) => void;
  onDeleteRequest: (instance: Instance) => void;
  agentState: AgentState | undefined;
  restartPending: boolean;
  onRestartRequest: (instance: Instance) => void;
  prEventsInfo?: PrEventsResponse[string];
  // Open child sessions, read only for an orchestrator.
  activeChildren?: number;
  // Opens the History of this orchestrator alone.
  onOpenHistory?: () => void;
  // Phones detach from Session actions instead.
  onDetach?: (instanceId: string) => Promise<void>;
}

function Section({ title, children, className = "" }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section className={`flex flex-col gap-[9px] break-words border-t border-border py-[15px] ${className}`.trim()}>
      <SectionHeader>{title}</SectionHeader>
      {children}
    </section>
  );
}

// A meter needs a real number: a missing or non-finite percent must not draw a full bar.
function pctFraction(pct: number | null | undefined): number | undefined {
  return typeof pct === "number" && Number.isFinite(pct) ? pct / 100 : undefined;
}

// navigator.clipboard requires a secure context (https, or the special-cased
// "localhost"/127.0.0.1 hosts): it silently throws on plain http://ai.local even
// though that resolves to loopback, so fall back to the legacy execCommand copy there.
// Resolves to whether the copy actually happened: execCommand returns false (instead of
// throwing) when the browser refuses it for lack of a recent user gesture, and callers that
// copy on behalf of a program (the terminal's OSC 52 handler) need to know so they can retry.
export async function copyText(value: string): Promise<boolean> {
  if (window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // fall through to the legacy fallback below
    }
  }
  // The temporary textarea takes focus; give it back afterwards so copying on behalf of the
  // terminal does not leave the user typing into <body>.
  const previouslyFocusedElement: Element | null = document.activeElement;
  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  try {
    return document.execCommand("copy");
  } finally {
    document.body.removeChild(textarea);
    if (previouslyFocusedElement instanceof HTMLElement) {
      previouslyFocusedElement.focus();
    }
  }
}

function CopyButton({ value, title }: { value: string; title: string }) {
  const [copied, setCopied] = useState<boolean>(false);

  const copy = async (): Promise<void> => {
    try {
      await copyText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch (error) {
      console.error("Copy to clipboard failed", error);
    }
  };

  return (
    <button
      type="button"
      onClick={() => void copy()}
      title={title}
      aria-label={title}
      className="shrink-0 text-txt-secondary hover:text-txt-secondary"
    >
      {copied ? (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="20 6 9 17 4 12" />
        </svg>
      ) : (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </svg>
      )}
    </button>
  );
}

// The V4 writes where a session runs as "folder / repo", plus "/ worktree" for a worktree. The
// full path stays in the tooltip and the copy button.
function shortLocation(instance: Instance): string {
  const path: string = instance.worktree?.sourcePath ?? instance.locationPath;
  const parts: string[] = path.split("/").filter((segment) => segment !== "").slice(-2);
  return [...parts, ...(instance.worktree !== undefined ? ["worktree"] : [])].join(" / ") || "/";
}

// A MetricRow whose value is more than text (a copy button, a link, a colored word).
function GitRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-[8px] text-[12px] leading-[15px]">
      <span className="text-txt-secondary">{label}</span>
      <span className="flex min-w-0 items-center gap-[6px] break-all text-right font-bold text-txt-bright">{children}</span>
    </div>
  );
}

// The inspector's sections, shared by the desktop sidebar and the phone settings sheet so both
// follow the same rules.
export function InspectorContent({
  instance,
  liveStatus,
  gitBranch,
  onUpdate,
  onDeleteRequest,
  agentState,
  restartPending,
  onRestartRequest,
  prEventsInfo,
  activeChildren = 0,
  showHeading = true,
  onOpenHistory,
  onDetach,
}: SidebarProps & { showHeading?: boolean }) {
  const [detachOpen, setDetachOpen] = useState<boolean>(false);
  const issueHref: string | null = safeLink(instance.tag?.link);
  const sessionData = useSessionData(instance.id);
  const maxChildren: number | undefined = instance.orchestrator?.config.maxChildren;
  // The pane's agent when known: it can differ from the one the instance was created with.
  // A stopped orchestrator has no state to be idle in, and the server relaunches it.
  const relaunches: boolean =
    instance.orchestrator !== undefined && instance.provider === "claude" && isStopped(liveStatus) && !restartPending;
  const restartBlocked: string | null = relaunches
    ? null
    : restartBlockReason(agentState, restartPending, liveStatus?.provider ?? instance.provider);
  const [commandDraft, setCommandDraft] = useState<string>(instance.command);

  // When switching tabs the sidebar shows a different instance: resync the draft
  useEffect(() => {
    setCommandDraft(instance.command);
  }, [instance.id, instance.command]);

  // "No agent" / "no data" answers carry the pane's branch too, so it keeps following checkouts
  // made with no agent running.
  const liveBranch: string | undefined = liveStatus?.branch ?? undefined;
  const view = describeLiveStatus(liveStatus, instance.provider);
  const dimmed: string = view.kind === "data" && view.stale ? " opacity-60" : "";
  const limitsDimmed: string = view.kind === "data" && view.limitsStale ? " opacity-60" : "";
  const displayedBranch: string | null = liveBranch ?? gitBranch;
  const fiveHour = view.kind === "data" ? view.fiveHour : null;
  const sevenDay = view.kind === "data" ? view.sevenDay : null;

  const live: LiveStatus | null = liveStatus !== null && liveStatus.available && view.kind === "data" ? liveStatus : null;
  const hasContext: boolean =
    live !== null && (live.contextUsed !== undefined || (live.contextPct !== undefined && Number.isFinite(live.contextPct)));
  const hasTokens: boolean = live !== null && (live.inputTokens !== undefined || live.outputTokens !== undefined);
  const hasExtra: boolean = live !== null && live.extraUsd != null && live.extraLimitUsd != null;
  // "Updated" does not count: it is a footnote of the metrics, not a metric.
  // Never a 0: agy does not always report its quota.
  const usageUnknown: boolean = instance.provider === "gemini" && fiveHour === null && sevenDay === null;
  const hasProviderRows: boolean =
    live !== null &&
    (usageUnknown ||
      hasContext ||
      hasTokens ||
      (live.sessionCostUsd ?? 0) > 0 ||
      fiveHour !== null ||
      sevenDay !== null ||
      hasExtra ||
      live.burnPerHour != null ||
      live.dayTotalUsd != null);

  let contextValue = "";
  if (live !== null && hasContext) {
    const pct: number | undefined = Number.isFinite(live.contextPct) ? live.contextPct : undefined;
    if (live.contextUsed === undefined) {
      contextValue = `${Math.round(pct ?? 0)}%`;
    } else if (live.contextSize === undefined) {
      contextValue = `${formatCompactNumber(live.contextUsed)} tokens`;
    } else {
      contextValue = `${formatCompactNumber(live.contextUsed)}/${formatCompactNumber(live.contextSize)}${
        pct === undefined ? "" : ` (${Math.round(pct)}%)`
      }`;
    }
  }

  const shown: StatusKind | undefined = shownState(useContext(AgentEntriesContext)[instance.id]) ?? agentState;
  const statusKind: StatusKind | null = sessionStatus(instance, liveStatus, shown);
  const upstream = displayedBranch === null ? null : upstreamFor(liveStatus, displayedBranch);
  let remote: { text: string; colorClass: string } | null = null;
  if (upstream !== null) {
    // The V4's two words for the common cases; ahead, behind and gone keep their detail.
    const formatted = formatUpstream(upstream);
    const text: string =
      upstream.state === "unpublished" ? "Local" : formatted.text === "up to date" ? "Pushed" : formatted.text;
    remote = { text, colorClass: formatted.colorClass === "text-txt-secondary" ? "" : formatted.colorClass };
  }
  const review = upstream === null || liveStatus?.review === undefined ? null : formatReview(liveStatus.review);

  return (
    // Its own column so the caller's gap does not open space between the bordered sections.
    <div className="flex shrink-0 flex-col text-[13px] leading-[normal] text-txt-primary">
      {showHeading && (
        <h2 className="mb-[18px] text-[14px] font-[650] tracking-[-.28px] text-txt-bright">
          {instance.orchestrator !== undefined ? "Orchestrator details" : "Instance details"}
        </h2>
      )}

      <Section title="Session">
        {statusKind !== null && (
          <div className="flex">
            <StatusLabel kind={statusKind} instanceId={instance.id} />
          </div>
        )}
        <MetricRow label="Provider" value={PROVIDER_LABELS[instance.provider]} />
        {view.kind === "data" && view.runningProvider !== null && (
          <div className="text-[11px] text-status-warn">Running: {PROVIDER_LABELS[view.runningProvider]}</div>
        )}
        {live !== null && (live.model !== undefined || live.effort !== undefined) && (
          <div className={`flex flex-col gap-[9px]${dimmed}`}>
            {live.model !== undefined && <MetricRow label="Model" value={live.model} />}
            {live.effort !== undefined && <MetricRow label="Effort" value={live.effort} />}
          </div>
        )}
        <MetricRow label="Uptime" value={formatAge(instance.createdAt).replace(" ago", "")} />
        <input
          aria-label="Command"
          className="note-field font-mono text-[12px] text-txt-body"
          value={commandDraft}
          placeholder={PROVIDER_DEFAULT_COMMANDS[instance.provider]}
          onChange={(event) => setCommandDraft(event.target.value)}
          onBlur={() =>
            onUpdate(instance.id, {
              command: commandDraft.trim() === "" ? PROVIDER_DEFAULT_COMMANDS[instance.provider] : commandDraft.trim(),
            })
          }
        />
        {/* With no metrics there is no Provider status section to carry the age, but a stale reading must stay visible. */}
        {view.kind === "data" && !hasProviderRows && view.stale && view.updatedAgo !== null && (
          <div className="text-[11px] text-status-warn">Updated {view.updatedAgo}</div>
        )}
        {view.kind === "loading" && <div className="text-[11px] text-txt-secondary">Loading...</div>}
        {view.kind === "empty" && <div className="text-[11px] leading-[1.5] text-txt-secondary">{view.message}</div>}
        {view.kind === "data" && view.unreachable && (
          <div className="text-[11px] leading-[1.5] text-status-warn">Dashboard unreachable, showing the last data received.</div>
        )}
        {view.kind === "data" && view.fromTranscript && (
          <div className="text-[11px] leading-[1.5] text-txt-secondary">
            Read from the agent's own files: it has not reported a statusline yet, so its cost is not available.
          </div>
        )}
      </Section>

      {instance.orchestrator !== undefined && (
        <Section title="Capacity">
          <MetricRow
            label="Active children"
            value={maxChildren === undefined ? `${activeChildren}` : `${activeChildren} / ${maxChildren}`}
            meterFraction={maxChildren === undefined ? undefined : activeChildren / maxChildren}
          />
          {onOpenHistory !== undefined && <Button onClick={onOpenHistory}>History</Button>}
        </Section>
      )}

      {instance.tag !== undefined && (
        <Section title="Issue">
          <span className="font-mono">{instance.tag.label}</span>
          {issueHref !== null && (
            <a href={issueHref} target="_blank" rel="noopener noreferrer" className={linkClassName}>
              View issue link
            </a>
          )}
        </Section>
      )}

      <Section title="Location">
        <div className="flex items-start gap-[8px]">
          <div title={instance.locationPath} className="min-w-0 flex-1 font-mono text-[13px] text-txt-primary">
            {shortLocation(instance)}
          </div>
          <CopyButton value={instance.locationPath} title="Copy location path" />
        </div>
        {displayedBranch !== null && (
          <GitRow label="Branch">
            {displayedBranch}
            {(liveStatus?.gitAdded ?? 0) + (liveStatus?.gitRemoved ?? 0) > 0 &&
              ` (+${liveStatus?.gitAdded ?? 0} -${liveStatus?.gitRemoved ?? 0})`}
            <CopyButton value={displayedBranch} title="Copy branch name" />
          </GitRow>
        )}
        {remote !== null && (
          <GitRow label="Remote">
            <span className={remote.colorClass}>{remote.text}</span>
          </GitRow>
        )}
        {review !== null && (
          <GitRow label="Pull request">
            {review.href !== null ? (
              <a
                href={review.href}
                target="_blank"
                rel="noopener noreferrer"
                title={review.title}
                className={`text-accent hover:underline${review.dimmed ? " opacity-60" : ""}`}
              >
                {review.text}
              </a>
            ) : (
              <span title={review.title} className={review.dimmed ? "opacity-60" : undefined}>
                {review.text}
              </span>
            )}
          </GitRow>
        )}
        <div>
          <div className="mb-[6px] text-[12px] text-txt-secondary">{prEventsHeading(prEventsInfo?.provider)}</div>
          <PrEventsControl instance={instance} info={prEventsInfo} onUpdate={onUpdate} sizeClass="text-[11px]" />
        </div>
      </Section>

      {live !== null && hasProviderRows && (
        <Section title="Provider status">
          <div className={`flex flex-col gap-[10px]${dimmed}`}>
            {hasContext && <MetricRow label="Context" value={contextValue} meterFraction={pctFraction(live.contextPct)} />}
            {hasTokens && (
              <MetricRow
                label="Tokens"
                value={[
                  live.inputTokens !== undefined ? `↓${formatCompactNumber(live.inputTokens)}` : null,
                  live.outputTokens !== undefined ? `↑${formatCompactNumber(live.outputTokens)}` : null,
                ]
                  .filter((part): part is string => part !== null)
                  .join(" ")}
              />
            )}
            {(live.sessionCostUsd ?? 0) > 0 && <MetricRow label="Session cost" value={`$${(live.sessionCostUsd ?? 0).toFixed(2)}`} />}
            {usageUnknown && <MetricRow label="Usage" value="Unknown" />}
            {(fiveHour !== null || sevenDay !== null) && (
              <div className={`flex flex-col gap-[10px]${limitsDimmed}`}>
                {fiveHour !== null && (
                  <MetricRow
                    label="5-hour limit"
                    value={`${Math.round(fiveHour.pct)}%${
                      fiveHour.resetsAt !== null ? ` → ${formatShortResetTime(fiveHour.resetsAt)}` : ""
                    }`}
                    meterFraction={pctFraction(fiveHour.pct)}
                  />
                )}
                {sevenDay !== null && (
                  <MetricRow
                    label="7-day limit"
                    value={`${Math.round(sevenDay.pct)}%${
                      sevenDay.resetsAt !== null ? ` → ${formatLongResetTime(sevenDay.resetsAt)}` : ""
                    }`}
                    meterFraction={pctFraction(sevenDay.pct)}
                  />
                )}
              </div>
            )}
            {hasExtra && (
              <MetricRow
                label="Extra usage"
                value={`$${(live.extraUsd ?? 0).toFixed(2)}/$${(live.extraLimitUsd ?? 0).toFixed(2)}`}
                meterFraction={(live.extraLimitUsd ?? 0) > 0 ? pctFraction(((live.extraUsd ?? 0) / (live.extraLimitUsd ?? 1)) * 100) : undefined}
              />
            )}
            {live.burnPerHour != null && <MetricRow label="Burn" value={`$${live.burnPerHour.toFixed(2)}/h`} />}
            {live.dayTotalUsd != null && <MetricRow label="Today" value={`$${live.dayTotalUsd.toFixed(2)}`} />}
          </div>
          {view.kind === "data" && view.updatedAgo !== null && (
            <div className={`text-[11px] ${view.stale ? "text-status-warn" : "text-txt-secondary"}`}>Updated {view.updatedAgo}</div>
          )}
        </Section>
      )}

      <ExternalData
        key={instance.id}
        instanceId={instance.id}
        data={sessionData.data}
        unreachable={sessionData.unreachable}
        state={agentState}
        live={live ?? undefined}
        className="border-t border-border py-[15px]"
      />

      <Section title="Actions">
        <Button
          onClick={() => onRestartRequest(instance)}
          disabled={restartBlocked !== null}
          title={restartBlocked ?? "Restart the session and resume the conversation"}
        >
          Restart
        </Button>
        {restartBlocked !== null && <div className="text-[11px] text-txt-secondary">{restartBlocked}</div>}
        {instance.parentId !== undefined && onDetach !== undefined && (
          <Button onClick={() => setDetachOpen(true)}>Detach from orchestrator</Button>
        )}
        {detachOpen && onDetach !== undefined && (
          <DetachDialog instance={instance} onDetach={onDetach} onClose={() => setDetachOpen(false)} />
        )}
        <Button variant="danger" onClick={() => onDeleteRequest(instance)}>
          {instance.parentId !== undefined ? "Cancel session" : "Close instance"}
        </Button>
      </Section>
    </div>
  );
}

export function Sidebar(props: SidebarProps) {
  return (
    <aside aria-label="Details" className="flex w-[286px] flex-none flex-col overflow-y-auto border-l border-border bg-panel2 p-[22px_18px]">
      {/* Keyed so a dialog left open never carries over to another session. */}
      <InspectorContent key={props.instance.id} {...props} />
      <SessionActivity instanceId={props.instance.id} />
    </aside>
  );
}
