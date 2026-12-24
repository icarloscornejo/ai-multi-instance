// Shared UI primitives for MI 2.0 (V4). Thin wrappers over the class strings in ../ui so the
// look has one source. No screen adopts them yet.
import { useContext, type ButtonHTMLAttributes, type ReactElement, type ReactNode } from "react";
import { AgentEntriesContext } from "../agentState";
import {
  btnDanger,
  btnGhost,
  btnPrimary,
  btnSecondary,
  iconBtnClassName,
  segmentedButtonClassName,
  segmentedClassName,
  statusTone,
  type StatusKind,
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

export interface SegmentedOption<Value extends string> {
  value: Value;
  label: string;
}

export function SegmentedControl<Value extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: SegmentedOption<Value>[];
  value: Value;
  onChange: (value: Value) => void;
}): ReactElement {
  return (
    <div role="group" aria-label={label} className={segmentedClassName}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={segmentedButtonClassName(option.value === value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

// Word plus optional dot, colored by statusTone.
export function StatusLabel({ kind, showDot = false, instanceId }: { kind: StatusKind; showDot?: boolean; instanceId?: string }): ReactElement {
  const boss: string | undefined = useContext(AgentEntriesContext)[instanceId ?? ""]?.reported?.orchestrator;
  let word: string = kind === "possible" ? "Possible wait" : kind.charAt(0).toUpperCase() + kind.slice(1).replace(/_/g, " ");
  if (boss !== undefined && kind === "orchestrator_turn") word = `${boss}'s turn`;
  if (boss !== undefined && kind === "orchestrator_silent") word = `${boss} not answering`;
  // V4: heavier for what asks for attention or finished; idle is a hollow dot.
  const heavy: string[] = ["waiting", "stalled", "failed", "completed", "delivered", "your_turn", "orchestrator_silent", "unattended", "attention"];
  const weight: string = heavy.includes(kind) ? "font-[750]" : "font-[650]";
  const dot: string = kind === "idle" || kind === "possible" ? "border border-current" : "bg-current";
  return (
    <span className={`inline-flex items-center gap-[6px] text-[11px] leading-[normal] ${weight} ${statusTone(kind)}`}>
      {showDot && <span data-dot="" aria-hidden="true" className={`h-[6px] w-[6px] rounded-full ${dot}`} />}
      {word}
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
