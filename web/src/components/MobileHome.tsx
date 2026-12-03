import { useState, type ReactNode } from "react";
import type { AgentState, Instance, PrEventsResponse } from "../types";
import { sortByWaiting } from "../agentState";
import type { Need } from "../needsYou";
import { btnGhost, btnPrimary } from "../ui";
import { ActionSheet } from "./ActionSheet";
import { GradientEffect } from "./GradientEffect";
import { InstanceCard, LineIcon } from "./InstanceCard";
import { NeedList } from "./NeedsYou";

interface MobileHomeProps {
  instances: Instance[];
  agentStates: Record<string, AgentState>;
  prEvents?: PrEventsResponse;
  onOpenInstance: (instanceId: string) => void;
  onNewInstance: () => void;
  onSettingsClick: () => void;
  onDeleteRequest: (instance: Instance) => void;
  needs: Need[];
  needCount: number;
  onNeedsClick: () => void;
  onHistoryClick: () => void;
  stalledIds?: ReadonlySet<string>;
  // The desktop Workspace view: App draws its top bar, and the rail already has History.
  embedded?: boolean;
}

// V4 ghost: the secondary button without fill or border. Topbar buttons are 40 px tall on mobile.
const ghostButton: string = `${btnGhost} shrink-0 !border-transparent !bg-transparent`;
const topbarButton: string = `${ghostButton} flex !min-h-[40px] items-center`;
const sectionTitle: string = "text-[16px] font-[650] leading-[normal] tracking-[-.02em] text-txt-bright";
const emptyBox: string = "rounded-[13px] border border-dashed border-border-strong px-[18px] py-[35px] text-center text-[13px] leading-[1.6] text-txt-secondary";

function Section({ title, action, children }: { title: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <div className="mb-[11px] flex items-center justify-between gap-[9px]">
        <h3 className={sectionTitle}>{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

export function MobileHome({
  instances,
  agentStates,
  prEvents,
  onOpenInstance,
  onNewInstance,
  onSettingsClick,
  onDeleteRequest,
  needs,
  needCount,
  onNeedsClick,
  onHistoryClick,
  stalledIds,
  embedded = false,
}: MobileHomeProps) {
  const [longPressedInstance, setLongPressedInstance] = useState<Instance | null>(null);

  const ids: Set<string> = new Set(instances.map((instance) => instance.id));
  const orchestrators: Instance[] = instances.filter((instance) => instance.orchestrator !== undefined);
  // Children are reached through their orchestrator; one whose parent is gone stays listed here.
  const standalone: Instance[] = instances.filter(
    (instance) => instance.orchestrator === undefined && !ids.has(instance.parentId ?? ""),
  );

  // The V4's .home-grid: as many columns as fit on desktop, one on a phone.
  const cardsClassName: string = embedded ? "grid grid-cols-[repeat(auto-fit,minmax(230px,1fr))] gap-[9px]" : "flex flex-col gap-[9px]";

  const card = (instance: Instance, subtitle?: string) => (
    <InstanceCard
      key={instance.id}
      instance={instance}
      subtitle={subtitle}
      agentState={agentStates[instance.id]}
      stalled={stalledIds?.has(instance.id)}
      prEventsPending={prEvents?.[instance.id]?.pending}
      prEventsProvider={prEvents?.[instance.id]?.provider}
      onOpen={() => onOpenInstance(instance.id)}
      onLongPress={() => setLongPressedInstance(instance)}
    />
  );

  // Only the empty home is one of the places that show a gradient theme.
  const isEmpty: boolean = instances.length === 0;

  return (
    <div className={`flex h-full flex-col ${isEmpty ? "gradient-surface" : ""}`}>
      {isEmpty && <GradientEffect />}
      {/* Not a header element: it sits inside main, where a banner landmark is not allowed. */}
      {!embedded && (
        <div className="flex min-h-[58px] shrink-0 items-center gap-[6px] border-b border-border bg-surface px-[12px] py-[8px]">
          <span className="min-w-0 flex-1 truncate text-[14px] font-[650] text-txt-bright">Workspace</span>
          <button type="button" onClick={onNeedsClick} aria-label={`Needs you, ${needCount} sessions`} className={topbarButton}>
            <LineIcon>
              <path d="M3 5h18v14H3zM3 13h5l2 3h4l2-3h5" />
            </LineIcon>
            {needCount}
          </button>
          <button type="button" onClick={onSettingsClick} title="Settings" aria-label="Settings" className={topbarButton}>
            ⚙
          </button>
        </div>
      )}

      <div
        className={`flex flex-1 flex-col overflow-y-auto ${isEmpty ? "gradient-frame" : ""} ${
          embedded
            ? "mx-auto w-full max-w-[1450px] gap-[25px] p-[28px_28px_36px] *:shrink-0 max-[1150px]:p-[24px_22px]"
            : "gap-[22px] px-[14px] pb-[28px] pt-[19px]"
        }`}
      >
        {/* No box of its own outside a gradient theme. */}
        <div className={`contents ${isEmpty ? "gradient-card *:shrink-0" : ""}`}>
        <div className={`flex flex-wrap gap-[14px] ${embedded ? "items-end" : "items-start"}`}>
          <div>
            <div className="text-[10px] font-bold uppercase leading-[normal] tracking-[.09em] text-txt-secondary">Local workspace</div>
            <h2 className="mt-[7px] text-[26px] font-[650] leading-[1.15] tracking-[-.045em] text-txt-bright">Your sessions</h2>
            <p className="mt-[7px] text-[12px] leading-[normal] text-txt-secondary">
              {instances.length} live {instances.length === 1 ? "instance" : "instances"} across your workspace.
            </p>
          </div>
          <span className="flex-1" />
          <button type="button" onClick={onNewInstance} title="New instance" className={btnPrimary}>
            ＋ New instance
          </button>
        </div>

        <Section
          title={
            <>
              Needs your attention <span className="text-[11px] tabular-nums tracking-normal text-txt-secondary">{needs.length}</span>
            </>
          }
          action={
            <button type="button" onClick={onNeedsClick} className={ghostButton}>
              All sessions →
            </button>
          }
        >
          {needs.length === 0 ? (
            <div className={emptyBox}>You’re all caught up. No sessions need attention.</div>
          ) : (
            <NeedList needs={needs} onOpen={onOpenInstance} />
          )}
        </Section>

        {orchestrators.length > 0 && (
          <Section title="Orchestrators">
            <div className={cardsClassName}>
              {sortByWaiting(orchestrators, agentStates).map((orchestrator) => {
                const childCount: number = instances.filter((instance) => instance.parentId === orchestrator.id).length;
                const needingCount: number = needs.filter((need) => need.instance.parentId === orchestrator.id).length;
                return card(orchestrator, `${childCount} child sessions · ${needingCount} need you`);
              })}
            </div>
          </Section>
        )}

        <Section title="Instances">
          <div className={cardsClassName}>
            {standalone.length === 0 ? (
              <div className={emptyBox}>No standalone instances.</div>
            ) : (
              sortByWaiting(standalone, agentStates).map((instance) => card(instance))
            )}
          </div>
        </Section>

        {/* At the end of the list: the header has no room for it at 375 px. */}
        {!embedded && (
          <button type="button" onClick={onHistoryClick} className="shrink-0 py-[10px] text-[13px] font-semibold text-txt-secondary">
            History
          </button>
        )}
        </div>
      </div>

      {longPressedInstance !== null && (
        <ActionSheet
          title={longPressedInstance.label}
          onClose={() => setLongPressedInstance(null)}
          actions={[
            {
              label: "Delete",
              danger: true,
              onSelect: () => onDeleteRequest(longPressedInstance),
            },
          ]}
        />
      )}
    </div>
  );
}
