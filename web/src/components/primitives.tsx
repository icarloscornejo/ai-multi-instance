// Shared UI primitives for MI 2.0 (V4). Thin wrappers over the class strings in ../ui so the
// look has one source. No screen adopts them yet.
import { useContext, type ButtonHTMLAttributes, type ReactElement, type ReactNode } from "react";
import { AgentEntriesContext, STATES, StatesStaleContext, type StatusKind } from "../agentState";
import {
  btnDanger,
  btnGhost,
  btnPrimary,
  btnSecondary,
  iconBtnClassName,
} from "../ui";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

const VARIANT_CLASS_NAMES: Record<ButtonVariant, string> = {
  primary: btnPrimary,
  secondary: btnSecondary,
  ghost: btnGhost,
  danger: btnDanger,
};

export function Button({
  variant = "secondary",
  className = "",
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }): ReactElement {
  return <button type={type} className={`${VARIANT_CLASS_NAMES[variant]} ${className}`.trim()} {...rest} />;
}

export function IconButton({
  label,
  className = "",
  type = "button",
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label"> & { label: string }): ReactElement {
  return <button type={type} aria-label={label} title={label} className={`${iconBtnClassName} ${className}`.trim()} {...rest} />;
}

export function StateIcon({ kind, className = "h-[14px] w-[14px]" }: { kind: StatusKind; className?: string }): ReactElement {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 ${className}`}
    >
      <path d={STATES[kind].icon} />
    </svg>
  );
}

// A closed result is a fact that does not go stale.
const SETTLED: readonly StatusKind[] = ["completed", "failed", "cancelled", "closed"];

// Icon and name, so color is never the only sign.
export function StatusLabel({ kind, instanceId, iconOnly = false }: { kind: StatusKind; instanceId?: string; iconOnly?: boolean }): ReactElement {
  const stale: boolean = useContext(StatesStaleContext) && !SETTLED.includes(kind);
  const boss: string | undefined = useContext(AgentEntriesContext)[instanceId ?? ""]?.reported?.orchestrator;
  const { tone } = STATES[kind];
  let { name } = STATES[kind];
  if (boss !== undefined && kind === "orchestrator_turn") name = `${boss}'s turn`;
  if (boss !== undefined && kind === "orchestrator_silent") name = `${boss} not answering`;
  return (
    <span
      title={stale ? "Last known state: MI is not connected" : undefined}
      className={`inline-flex items-center gap-[5px] whitespace-nowrap text-[11px] font-[650] leading-[normal] ${stale ? "text-txt-secondary" : tone}`}
    >
      <StateIcon kind={kind} />
      {iconOnly ? (
        <>
          <span className="sr-only">{name}</span>
          {stale && <span aria-hidden="true">?</span>}
          {stale && <span className="sr-only">, last known state: MI is not connected</span>}
        </>
      ) : stale ? (
        <>
          <span>{name}?</span>
          <span className="sr-only">, last known state: MI is not connected</span>
        </>
      ) : (
        name
      )}
    </span>
  );
}

export function SectionHeader({ children }: { children: ReactNode }): ReactElement {
  return <h3 className="text-[10px] font-bold uppercase leading-[12px] tracking-[.09em] text-txt-secondary">{children}</h3>;
}

// meterFraction only drives the bar (clamped to 0..1, 0 is valid); `value` is what is displayed.
export function MetricRow({
  label,
  value,
  meterFraction,
}: {
  label: string;
  value: string;
  meterFraction?: number;
}): ReactElement {
  const widthPercent: number | null =
    meterFraction === undefined ? null : Math.round(Math.min(1, Math.max(0, meterFraction)) * 100);
  return (
    <div className="flex flex-col gap-[5px]">
      <div className="flex items-baseline justify-between gap-[8px] text-[12px] leading-[15px]">
        <span className="text-txt-secondary">{label}</span>
        <span className="font-bold text-txt-bright">{value}</span>
      </div>
      {widthPercent !== null && (
        <div data-meter="" className="h-[5px] overflow-hidden rounded-[6px] bg-panel3">
          <div className="h-full rounded-[6px] bg-text2" style={{ width: `${widthPercent}%` }} />
        </div>
      )}
    </div>
  );
}
