import { formatCountdown } from "../ui";
import { Button } from "./primitives";

interface RequiredUpdateBannerProps {
  countdownMs: number;
  blockedReason: string | null;
  applying: boolean;
  onUpdateNow: () => void;
  onOpenUpdateScreen: () => void;
}

export function RequiredUpdateBanner({
  countdownMs,
  blockedReason,
  applying,
  onUpdateNow,
  onOpenUpdateScreen,
}: RequiredUpdateBannerProps) {
  return (
    // V4's .notice: the error color stays on the left bar and the action. It wraps so a long
    // blocked reason never pushes the page wider than a phone.
    <div className="m-[8px] flex shrink-0 flex-wrap items-center gap-[12px] rounded-[10px] border border-border-strong border-l-[3px] border-l-diff-removed bg-surface p-[14px] text-[12px] text-txt-body max-md:items-start">
      {blockedReason !== null ? (
        <span className="min-w-0 flex-1 basis-[200px]">Required update is blocked: {blockedReason}</span>
      ) : (
        <span className="min-w-0 flex-1 basis-[200px]">
          Required update installs automatically in{" "}
          <b className="font-mono tabular-nums">{formatCountdown(countdownMs)}</b>, save your work.
        </span>
      )}
      <Button
        variant="danger"
        onClick={blockedReason !== null ? onOpenUpdateScreen : onUpdateNow}
        disabled={applying}
        className="ml-auto"
      >
        {blockedReason !== null ? "Open update screen" : applying ? "Updating..." : "Update now"}
      </Button>
    </div>
  );
}
