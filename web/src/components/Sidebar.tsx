import { useEffect, useState, type ReactNode } from "react";
import {
  PROVIDER_DEFAULT_COMMANDS,
  PROVIDER_LABELS,
  describeLiveStatus,
  formatCompactNumber,
  formatLongResetTime,
  formatShortResetTime,
} from "../liveStatusFormatting";
import type { AgentState, Instance, LiveStatus, PrEventsResponse, UpdateInstancePayload } from "../types";
import { BranchGitLine } from "./BranchGitLine";
import { ExternalData } from "./ExternalData";
import { useSessionData } from "../hooks/useSessionData";
import { prEventsHeading } from "../prEvents";
import { restartBlockReason } from "../restartAction";
import { PrEventsControl } from "./PrEventsControl";
import { MetricRow, SectionHeader } from "./primitives";
import { worktreeLabel } from "../worktreeLabel";
import { draftFromConfig } from "../orchestratorConfig";
import { OrchestratorSettings } from "./OrchestratorFields";
import { agentStateLabel } from "../agentState";
import { isStopped } from "./Board";

// A deep path must not push its lines past the narrow phone sheet.
const MAX_TREE_INDENT_DEPTH = 6;

// Splits an absolute path into indented tree lines so long paths read top-to-bottom
// instead of wrapping mid-word in the narrow sidebar.
function pathToTreeLines(path: string): { text: string; depth: number }[] {
  const segments: string[] = path.split("/").filter((segment) => segment !== "");
  return [
    { text: "/", depth: 0 },
    ...segments.map((segment, index) => ({ text: `└ ${segment}`, depth: index + 1 })),
  ];
}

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
}

function Section({ title, children, className = "" }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section className={`flex flex-col gap-[10px] break-words border-t border-border pt-[12px] first:border-t-0 first:pt-0 ${className}`.trim()}>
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

// The inspector's sections, shared by the desktop sidebar and the phone settings sheet so both
// follow the same rules. The caller supplies the container (and its gap).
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
}: SidebarProps & { showHeading?: boolean }) {
  const sessionData = useSessionData(instance.id);
  const maxChildren: number | undefined = instance.orchestrator?.config.maxChildren;
  // The pane's agent when known: it can differ from the one the instance was created with.
  const restartBlocked: string | null = restartBlockReason(agentState, restartPending, liveStatus?.provider ?? instance.provider);
  const [commandDraft, setCommandDraft] = useState<string>(instance.command);

  // When switching tabs the sidebar shows a different instance: resync the draft
  useEffect(() => {
    setCommandDraft(instance.command);
  }, [instance.id, instance.command]);

  // "No agent" / "no data" answers carry the pane's branch too, so it keeps following checkouts
  // made with no agent running.
  const liveBranch: string | undefined = liveStatus?.branch ?? undefined;
  const worktreeInfo = worktreeLabel(instance);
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
  const hasProviderRows: boolean =
    live !== null &&
    (hasContext ||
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

  return (
    <>
      {showHeading && <div className="break-words text-[13px] font-bold text-txt-bright">{instance.label}</div>}

      <Section title="Session">
        {instance.orchestrator !== undefined && (
          <>
            <div className="text-[12px] text-txt-body">
              {isStopped(liveStatus) ? "Stopped" : agentStateLabel(agentState) || "No status"}
              <span className="text-txt-secondary"> · since {new Date(instance.createdAt).toLocaleDateString()}</span>
            </div>
            <MetricRow
              label="Capacity"
              value={maxChildren === undefined ? `${activeChildren} active` : `${activeChildren} of ${maxChildren}`}
              meterFraction={maxChildren === undefined ? undefined : activeChildren / maxChildren}
            />
          </>
        )}
        <MetricRow label="Provider" value={PROVIDER_LABELS[instance.provider]} />
        {view.kind === "data" && view.runningProvider !== null && (
          <div className="text-[11px] text-status-warn">Running: {PROVIDER_LABELS[view.runningProvider]}</div>
        )}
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
        {live !== null && (live.model !== undefined || live.effort !== undefined) && (
          <div className={`flex flex-col gap-[10px]${dimmed}`}>
            {live.model !== undefined && <MetricRow label="Model" value={live.model} />}
            {live.effort !== undefined && <MetricRow label="Effort" value={live.effort} />}
          </div>
        )}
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
        <Section title="Orchestrator">
          <OrchestratorSettings
            key={`${instance.id}:${JSON.stringify(draftFromConfig(instance.orchestrator.config))}`}
            config={instance.orchestrator.config}
            onSave={(config) => onUpdate(instance.id, { orchestrator: { config } })}
          />
        </Section>
      )}

      <Section title="Location">
        <div className="flex items-start gap-[8px]">
          <div className="min-w-0 flex-1 font-mono text-[11px] leading-[1.5] text-txt-secondary">
            {pathToTreeLines(instance.locationPath).map((line, index) => (
              <div key={index} className="break-all" style={{ paddingLeft: Math.min(line.depth, MAX_TREE_INDENT_DEPTH) * 10 }}>
                {line.text}
              </div>
            ))}
          </div>
          <CopyButton value={instance.locationPath} title="Copy location path" />
        </div>
        {worktreeInfo !== null && (
          <div className="text-[11px] text-txt-secondary">
            Worktree of {worktreeInfo.sourceName} ({worktreeInfo.branch})
          </div>
        )}
        {displayedBranch !== null && (
          <div>
            <div className="mb-[4px] flex items-center justify-between text-[12px] text-txt-secondary">
              Branch
              <CopyButton value={displayedBranch} title="Copy branch name" />
            </div>
            <div className="font-mono text-[12px] text-txt-bright">
              {displayedBranch}
              {(liveStatus?.gitAdded ?? 0) + (liveStatus?.gitRemoved ?? 0) > 0 && (
                <span>
                  {" "}
                  (+{liveStatus?.gitAdded ?? 0} -{liveStatus?.gitRemoved ?? 0})
                </span>
              )}
            </div>
            <BranchGitLine liveStatus={liveStatus} branch={displayedBranch ?? undefined} sizeClass="text-[11px]" />
          </div>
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
        className="border-t border-border pt-[12px]"
      />

      <Section title="Actions" className="mt-auto">
        <button
          type="button"
          onClick={() => onRestartRequest(instance)}
          disabled={restartBlocked !== null}
          title={restartBlocked ?? "Restart the session and resume the conversation"}
          className="self-start rounded-sm px-[6px] py-[6px] text-[12px] font-semibold text-txt-secondary hover:bg-raised hover:text-txt-bright disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
        >
          ↻ Restart session
        </button>
        {restartBlocked !== null && <div className="px-[6px] text-[11px] text-txt-secondary">{restartBlocked}</div>}
        <button
          type="button"
          onClick={() => onDeleteRequest(instance)}
          className="self-start rounded-sm px-[6px] py-[6px] text-[12px] font-semibold text-diff-removed hover:bg-diff-removed-dim"
        >
          ✕ Delete instance
        </button>
      </Section>
    </>
  );
}

export function Sidebar(props: SidebarProps) {
  return (
    <aside aria-label="Inspector" className="flex w-[286px] flex-none flex-col gap-[14px] overflow-y-auto border-l border-border bg-surface p-[18px_16px]">
      {/* Keeps the heading levels in order between the page h1 and the section h3s. */}
      <h2 className="sr-only">Inspector</h2>
      <InspectorContent {...props} />
    </aside>
  );
}
