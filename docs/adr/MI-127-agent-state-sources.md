# MI-127: where the state of a Codex child comes from

## Context

Claude reports its state through hooks MI installs at launch. Codex has no hook MI can install without the person's trust, and writes its rollout only at the first turn.

## Decision

1. The rollout the session watcher claimed comes first: an open turn, a finished one, and why it failed (`usage_limit_exceeded` is `limited`).
2. The screen answers what the rollout cannot: before the first turn, an approval, a dialog, a limit. One order, the first match wins: limit notice, approval or question, other dialog, working, empty input, unknown. Only for orchestrator children, read with escape sequences (the only way to tell the placeholder from a draft). Shapes recorded from codex-cli 0.178.0 in `server/src/fixtures/screens`.
3. Nothing is pasted unless the empty input is positively recognised. A Codex that is still starting draws that input before it takes Enter, so Enter alone is pressed again while the text is still there and no turn started.
4. Children start with `--no-daemon`, so their own process writes the rollout, and their watcher claims only a rollout the pane holds open. That mark is what makes it safe to resume from the snapshot. Sessions that are not children are unchanged.
5. Folder trust is the person's decision: MI never answers it.

## Gemini (`agy` 1.6)

6. `agy` runs a status-line script passed in `--settings`. It writes the same state file and snapshot Claude's hook and statusline write, so the readers are shared and no user file changes.
7. The file says working or idle, and waiting on a permission. It does not say that a question or the quota dialog is open, so the screen does, for children only.
8. Usage comes from the quota of the model's group. An absent or disabled bucket is left out: unknown, never 0.
9. Gemini is turned on once in an existing install through `knownProviders`, without a schema version change.

## Consequences

A new Codex version can change these screens; the result is `unknown` and no paste, never a wrong one. The approval dialog and the limit notice could not be reproduced on a real account, so their patterns are written after the other dialogs and after the rollout record in the repo.
