import { RetryScreen } from "./RetryScreen";

// The screen is monochrome except for this small mark: the "danger" tone stays reserved for
// in-terminal disconnect states, and the error is otherwise carried by copy.
export function ServerErrorScreen() {
  return (
    <RetryScreen
      mark={
        <span
          data-error-mark=""
          aria-hidden="true"
          className="flex h-[26px] w-[26px] items-center justify-center rounded-full border border-diff-removed-border text-[15px] font-bold text-diff-removed"
        >
          !
        </span>
      }
      title="Something went wrong on the server"
      description="The local server ran into an unexpected error while loading your instances. Retrying automatically..."
    />
  );
}
