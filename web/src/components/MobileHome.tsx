import { useState, type ReactNode } from "react";
import type { ChildState, Instance, PrEventsResponse } from "../types";
import { sortByWaiting } from "../agentState";
import type { Need } from "../needsYou";
import { groupInstances } from "../railGroups";
import { btnGhost, btnPrimary } from "../ui";
import { ActionSheet } from "./ActionSheet";
import { GradientEffect } from "./GradientEffect";
import { InstanceCard, LineIcon, NETWORK_ICON } from "./InstanceCard";
import { NeedList } from "./NeedsYou";

interface MobileHomeProps {
  instances: Instance[];
  agentStates: Record<string, ChildState>;
  prEvents?: PrEventsResponse;
  onOpenInstance: (instanceId: string) => void;
  // A conductor's child opens in the side panel, like an orchestrator's from its Board.
  onOpenChild: (instanceId: string) => void;
  onNewInstance: () => void;
  onSettingsClick: () => void;
  onDeleteRequest: (instance: Instance) => void;
  needs: Need[];
  needCount: number;
  onNeedsClick: () => void;
  onHistoryClick: () => void;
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
  onOpenChild,
  onNewInstance,
  onSettingsClick,
  onDeleteRequest,
  needs,
  needCount,
  onNeedsClick,
  onHistoryClick,
  embedded = false,
}: MobileHomeProps) {
  const [longPressedInstance, setLongPressedInstance] = useState<Instance | null>(null);

  // The same grouping as the rail.
  const { groups, conductors, normal } = groupInstances(instances);
  const childrenOf: Map<string, Instance[]> = new Map(groups.map((group) => [group.orchestrator.id, group.children]));
  const summary = (children: Instance[]): string =>
    `${children.length} child sessions · ${needs.filter((need) => children.includes(need.instance)).length} need you`;

  // The V4's .home-grid: as many columns as fit on desktop, one on a phone.
  const cardsClassName: string = embedded ? "grid grid-cols-[repeat(auto-fit,minmax(230px,1fr))] gap-[9px]" : "flex flex-col gap-[9px]";

  const card = (instance: Instance, subtitle?: string, open: (instanceId: string) => void = onOpenInstance) => (
    <InstanceCard
      key={instance.id}
      instance={instance}
      subtitle={subtitle}
      agentState={agentStates[instance.id]}
      prEventsPending={prEvents?.[instance.id]?.pending}
      prEventsProvider={prEvents?.[instance.id]?.provider}
      onOpen={() => open(instance.id)}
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

        {(groups.length > 0 || conductors.length > 0) && (
          <Section title="Orchestrators">
            <div className={cardsClassName}>
              {sortByWaiting(groups.map((group) => group.orchestrator), agentStates).map((orchestrator) =>
                card(orchestrator, summary(childrenOf.get(orchestrator.id) ?? [])),
              )}
              {/* A conductor has no session or Board to go to: its group opens in place. */}
              {conductors.map(({ name, children }) => (
                <details key={`conductor:${name}`} className="group open:col-span-full">
                  <summary className="flex min-h-[74px] cursor-pointer list-none items-center gap-[12px] rounded-[13px] border border-border bg-surface px-[13px] py-[16px] leading-[normal] text-txt-primary active:bg-raised [&::-webkit-details-marker]:hidden">
                    <LineIcon>{NETWORK_ICON}</LineIcon>
                    <span className="min-w-0 flex-1">
                      <strong className="block text-[15px] font-bold [overflow-wrap:anywhere]">{name}</strong>
                      <small className="mt-[5px] block text-[12px] text-txt-secondary">{summary(children)}</small>
                    </span>
                    <span className="group-open:rotate-90">
                      <LineIcon>
                        <path d="m9 6 6 6-6 6" />
                      </LineIcon>
                    </span>
                  </summary>
                  <div className={`mt-[9px] pl-[16px] ${cardsClassName}`}>
                    {sortByWaiting(children, agentStates).map((child) => card(child, undefined, onOpenChild))}
                  </div>
                </details>
              ))}
            </div>
          </Section>
        )}

        <Section title="Instances">
          <div className={cardsClassName}>
            {normal.length === 0 ? (
              <div className={emptyBox}>No standalone instances.</div>
            ) : (
              sortByWaiting(normal, agentStates).map((instance) => card(instance))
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
