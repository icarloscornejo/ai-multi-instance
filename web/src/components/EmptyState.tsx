import { GradientEffect } from "./GradientEffect";
import { Button, MetricRow, SectionHeader } from "./primitives";

interface EmptyStateProps {
  onNewInstance: () => void;
}

const SECTIONS: { title: string; count?: number; empty: string }[] = [
  { title: "Needs your attention", count: 0, empty: "You’re all caught up. No sessions need attention." },
  { title: "Instances", empty: "No standalone instances." },
];

// Desktop home with nothing running: the V4 keeps the workspace and its inspector, all at zero.
export function EmptyState({ onNewInstance }: EmptyStateProps) {
  return (
    <div className="gradient-surface flex min-h-0 min-w-0 flex-1 leading-[normal]">
      <GradientEffect />
      <div className="gradient-frame min-w-0 flex-1 overflow-y-auto">
        <div className="gradient-card mx-auto flex max-w-[1450px] flex-col gap-[25px] px-[22px] py-[24px] min-[1151px]:px-[28px] min-[1151px]:pb-[36px] min-[1151px]:pt-[28px]">
          <div className="flex flex-wrap items-end gap-[14px]">
            <div>
              <div className="text-[10px] font-bold uppercase tracking-[.09em] text-txt-secondary">Local workspace</div>
              {/* An h2: the app already has its one h1. */}
              <h2 className="mt-[7px] text-[29px] font-[650] leading-[1.15] tracking-[-.045em] text-txt-bright">
                Your sessions
              </h2>
              <p className="mt-[7px] text-[12px] text-txt-secondary">0 live instances across your workspace.</p>
            </div>
            <Button variant="primary" onClick={onNewInstance} className="ml-auto">
              ＋ New instance
            </Button>
          </div>
          {SECTIONS.map((section) => (
            <section key={section.title}>
              <h3 className="mb-[11px] text-[16px] font-[650] tracking-[-.02em] text-txt-bright">
                {section.title}
                {section.count !== undefined && (
                  <span className="text-[11px] tracking-normal text-txt-secondary"> {section.count}</span>
                )}
              </h3>
              <div className="rounded-[13px] border border-dashed border-line2 px-[18px] py-[35px] text-center text-[13px] leading-[1.6] text-txt-secondary">
                {section.empty}
              </div>
            </section>
          ))}
        </div>
      </div>
      <aside
        aria-label="Inspector"
        className="hidden w-[286px] flex-none overflow-y-auto border-l border-border bg-raised px-[18px] py-[22px] min-[1151px]:block"
      >
        <h2 className="mb-[18px] text-[14px] font-[650] tracking-[-.02em] text-txt-bright">Workspace</h2>
        <section className="flex flex-col gap-[9px] border-t border-border py-[15px]">
          <SectionHeader>Sessions</SectionHeader>
          <MetricRow label="Active" value="0" />
          <MetricRow label="Needs you" value="0" />
          <MetricRow label="Orchestrators" value="0" />
        </section>
      </aside>
    </div>
  );
}
