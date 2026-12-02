// Shared UI primitives for MI 2.0 (V4). Thin wrappers over the class strings in ../ui so the
// look has one source. No screen adopts them yet.
import type { ButtonHTMLAttributes, ReactElement, ReactNode } from "react";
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

// Word plus optional dot. Color only for waiting, stalled/failed/stopped and completed.
export function StatusLabel({ kind, showDot = false }: { kind: StatusKind; showDot?: boolean }): ReactElement {
  return (
    <span className={`inline-flex items-center gap-[6px] text-[11px] font-semibold ${statusTone(kind)}`}>
      {showDot && <span data-dot="" aria-hidden="true" className="h-[6px] w-[6px] rounded-full bg-current" />}
      {kind}
    </span>
  );
}

export function SectionHeader({ children }: { children: ReactNode }): ReactElement {
  return <h3 className="text-[10px] font-semibold uppercase tracking-[.08em] text-txt-secondary">{children}</h3>;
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
      <div className="flex items-baseline justify-between text-[12px]">
        <span className="text-txt-secondary">{label}</span>
        <span className="font-mono text-txt-bright">{value}</span>
      </div>
      {widthPercent !== null && (
        <div data-meter="" className="h-[3px] overflow-hidden rounded-full bg-soft">
          <div className="h-full bg-accent" style={{ width: `${widthPercent}%` }} />
        </div>
      )}
    </div>
  );
}
