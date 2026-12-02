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
    // The error color stays on the left bar and the action; the strip itself is neutral. It wraps
    // so a long blocked reason never pushes the page wider than a phone.
    <div className="flex shrink-0 flex-wrap items-center gap-x-[10px] gap-y-[6px] border-b border-border border-l-[3px] border-l-diff-removed bg-surface px-[14px] py-[8px] text-[12px] text-txt-body">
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
        className="ml-auto px-[12px] py-[5px] text-[11px]"
      >
        {blockedReason !== null ? "Open update screen" : applying ? "Updating..." : "Update now"}
      </Button>
    </div>
  );
}
