import { RetryScreen } from "./RetryScreen";

export function ConnectionLostScreen() {
  return (
    <RetryScreen
      mark="↻"
      title="Reconnecting to the local server"
      description="The connection to the local server was lost. Your sessions are unaffected."
    />
  );
}
