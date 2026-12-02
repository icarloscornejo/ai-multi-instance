import type { ReactNode } from "react";
import { RetryRing } from "./RetryRing";

interface RetryScreenProps {
  mark: ReactNode;
  title: string;
  description: string;
}

// Full screen shown instead of the workspace while the initial load keeps failing. No card and
// no fill: the page background carries it, so the only color on screen is whatever `mark` adds.
export function RetryScreen({ mark, title, description }: RetryScreenProps) {
  return (
    <main className="flex h-screen items-center justify-center p-[20px]">
      <div className="flex max-w-[460px] flex-col items-center gap-[15px] text-center">
        <RetryRing size={52} tone="accent">
          {mark}
        </RetryRing>
        <h1 className="text-[22px] font-semibold text-txt-bright min-[768px]:text-[24px]">{title}</h1>
        <p className="text-[13px] leading-[1.6] text-txt-secondary">{description}</p>
      </div>
    </main>
  );
}
