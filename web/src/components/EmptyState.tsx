import { Button } from "./primitives";

interface EmptyStateProps {
  onNewInstance: () => void;
}

export function EmptyState({ onNewInstance }: EmptyStateProps) {
  return (
    <div className="flex flex-1 items-center justify-center p-[28px]">
      <div className="flex max-w-[420px] flex-col items-center gap-[6px] rounded-[13px] border border-dashed border-line2 px-[18px] py-[35px] text-center">
        <h2 className="text-[16px] font-semibold text-txt-bright">No active instances</h2>
        <p className="text-[13px] leading-[1.6] text-txt-secondary">Start an instance to open a terminal session.</p>
        <Button variant="primary" onClick={onNewInstance} className="mt-[12px]">
          New instance
        </Button>
      </div>
    </div>
  );
}
