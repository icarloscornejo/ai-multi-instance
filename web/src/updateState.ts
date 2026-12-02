import type { UpdateStatus } from "./types";

export type UpdatePhase = "checking" | "applying" | "idle";

export type UpdateViewState =
  | "checking"
  | "applying"
  | "offline"
  | "diverged"
  | "blocked"
  | "restart"
  | "available"
  | "current";

// Picks the one label the Update modal's status line shows. Only the label: Apply, the reset
// row, lastError and the publish notice keep their own conditions, because a status can be
// "blocked" and still have an update to apply, or "restart" with more commits waiting.
// errorMessage counts for any failed request (check, apply or reset), as it always has.
export function deriveUpdateState(
  phase: UpdatePhase,
  errorMessage: string | null,
  status: UpdateStatus | null,
): UpdateViewState {
  if (phase === "checking") {
    return "checking";
  }
  if (phase === "applying") {
    return "applying";
  }
  if (errorMessage !== null || status === null) {
    return "offline";
  }
  if (status.diverged) {
    return "diverged";
  }
  if (status.blockedReason !== null) {
    return "blocked";
  }
  if (status.pendingRestart) {
    return "restart";
  }
  return status.updateAvailable ? "available" : "current";
}
