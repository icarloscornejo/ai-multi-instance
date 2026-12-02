import { Button } from "./primitives";

interface RetryScreenProps {
  mark: string;
  title: string;
  description: string;
}

// Full screen shown instead of the workspace while the initial load keeps failing. No card, no
// fill and no color: the page background carries it.
export function RetryScreen({ mark, title, description }: RetryScreenProps) {
  return (
    <main className="flex h-screen items-center justify-center p-[20px] leading-[normal]">
      <div className="flex max-w-[460px] flex-col items-center gap-[15px] text-center">
        <div
          aria-hidden="true"
          className="grid h-[52px] w-[52px] place-items-center rounded-full border border-line2 border-t-2 border-t-ink text-[24px] text-txt-primary"
        >
          {mark}
        </div>
        <h1 className="text-[22px] font-[650] leading-[1.15] tracking-[-.045em] text-txt-bright min-[768px]:text-[24px]">
          {title}
        </h1>
        <p className="text-[12px] leading-[1.6] text-txt-secondary">{description} Retrying automatically…</p>
        {/* The app retries at once on "online" (useWakeRetry), so the button only has to say so. */}
        <Button onClick={() => window.dispatchEvent(new Event("online"))}>Retry now</Button>
      </div>
    </main>
  );
}
