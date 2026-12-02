import { RetryScreen } from "./RetryScreen";

export function ConnectionLostScreen() {
  return (
    <RetryScreen
      mark={
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className="h-[22px] w-[22px]"
        >
          <path d="M1 9a16 16 0 0 1 22 0M5 13a10.5 10.5 0 0 1 14 0M8.5 17a5.5 5.5 0 0 1 7 0" />
          <line x1="12" y1="21" x2="12.01" y2="21" />
        </svg>
      }
      title="Reconnecting to the local server"
      description="The connection to the app's local server was lost, likely because it briefly restarted during a self-update. Your instances are unaffected, and this will resolve on its own."
    />
  );
}
