import { RetryScreen } from "./RetryScreen";

export function ServerErrorScreen() {
  return (
    <RetryScreen mark="!" title="Something went wrong on the server" description="The local server could not load your instances." />
  );
}
