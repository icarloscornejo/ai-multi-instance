import type { ReportedState } from "./types";

// Shared className constants for the AI Multi-Instance design system. Centralized
// here so every modal/screen picks
// up style changes from one place instead of redefining these strings per file.

export const cardClassName: string =
  "flex flex-col gap-[18px] rounded-lg border border-border bg-surface p-[24px] shadow-modal";

// The field border uses txt-dim: the line tokens do not reach the 3:1 a control boundary needs.
const inputShape: string =
  "w-full min-h-[34px] rounded-sm border px-[11px] py-[8px] text-[13px] leading-[normal] text-txt-primary outline-none disabled:opacity-50";

export const inputClassName: string = `${inputShape} border-txt-dim bg-surface focus:border-accent`;

// No border color but the red one, focused or not: the global focus ring marks focus.
export const inputErrorClassName: string = `${inputShape} border-diff-removed bg-diff-removed-dim`;

export const fieldLabelClassName: string =
  "mb-[6px] block text-[12px] font-semibold leading-[normal] text-txt-bright";

export const errorTextClassName: string = "flex items-center gap-[5px] text-[13px] text-diff-removed";

export const hintTextClassName: string = "mt-[5px] text-[11px] text-txt-secondary";

// Flex centers the label with its icon; an inline icon on the baseline pushed the text down.
const btnBase: string =
  "inline-flex items-center justify-center gap-[6px] min-h-[34px] rounded-sm border px-[11px] py-[8px] text-[13px] font-normal leading-[normal] transition-colors disabled:cursor-not-allowed disabled:opacity-55";

// V4 secondary: panel fill, soft border. The V4 draws Cancel and Close this way too (its ghost is
// for icon buttons only), so the older ghost and outline names are the same look.
export const btnSecondary: string = `${btnBase} border-border-strong bg-surface text-txt-primary hover:bg-soft`;

export const btnGhost: string = btnSecondary;

export const btnOutline: string = btnSecondary;

// Solid ink. The same color border keeps it as tall as the other buttons.
export const btnPrimary: string = `${btnBase} border-accent bg-accent text-on-accent hover:brightness-[1.08]`;

// V4 danger: the secondary button with red text, no red fill. Hover is the raised tone, not soft:
// red on soft is 4.48:1 in dark.
export const btnDanger: string = `${btnBase} border-border-strong bg-surface text-diff-removed hover:bg-raised`;

export const iconBtnClassName: string =
  "flex min-h-[34px] min-w-[34px] shrink-0 items-center justify-center rounded-sm border border-border-strong bg-surface px-[11px] py-[8px] text-[13px] leading-[normal] text-txt-primary transition-colors hover:bg-soft disabled:cursor-not-allowed disabled:opacity-55 disabled:hover:bg-surface";

// Control segmentado (Light / Dark / System, y variantes similares). segmentedClassName va en
// el contenedor; segmentedButtonClassName(selected) en cada boton.
export const segmentedClassName: string = "flex gap-[3px] rounded-[10px] bg-raised-2 p-[3px]";

export function segmentedButtonClassName(selected: boolean): string {
  const base = "min-h-[29px] rounded-sm px-[12px] py-[5px] text-[12px] leading-[normal] transition-colors";
  return selected
    ? `${base} bg-surface font-[650] text-txt-bright shadow-[0_1px_4px_rgba(0,0,0,.08)]`
    : `${base} bg-transparent font-normal text-txt-secondary hover:text-txt-bright`;
}

export type StatusKind =
  | ReportedState
  | "waiting"
  | "possible"
  | "stalled"
  | "failed"
  | "stopped"
  | "completed"
  | "delivered"
  | "working"
  | "background"
  | "idle"
  | "limited"
  | "error"
  | "blocked_by_dialog"
  | "ended"
  | "unknown";

// Waiting ambar, stalled/failed/stopped rojo, completed/delivered verde, working azul suave.
// Background (gris) e idle quedan neutros; el punto lleno o hueco los separa.
export function statusTone(kind: StatusKind): string {
  switch (kind) {
    case "waiting":
    case "limited":
    case "blocked_by_dialog":
    case "checking":
    case "fixing":
    case "waiting_answer":
      return "text-status-warn";
    case "error":
    case "stalled":
    case "failed":
    case "stopped":
    case "your_turn":
    case "orchestrator_silent":
    case "unattended":
    case "attention":
      return "text-diff-removed";
    case "completed":
    case "delivered":
    case "testing":
      return "text-diff-added";
    case "working":
    case "orchestrator_turn":
    case "closing":
      return "text-status-info";
    default:
      return "text-txt-secondary";
  }
}

export function formatCountdown(ms: number): string {
  const totalSeconds: number = Math.max(0, Math.ceil(ms / 1000));
  const minutes: number = Math.floor(totalSeconds / 60);
  const seconds: number = totalSeconds % 60;
  return `${minutes}:${seconds < 10 ? "0" : ""}${seconds}`;
}
