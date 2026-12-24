# MI 3.0: send readiness and hooks (MI-74, AC3, AC4)

Can MI type into a pane without sending to a shell, approving something by accident, truncating, or
sending twice? **Not with what it read at MI-74.** Versions and method are in
[transcript-inventory.md](transcript-inventory.md). The trials below describe MI as it was then; what
changed since is marked.

## How it was tried

Each case called MI's own `pasteToSession` (paste with bracketed paste, 200 ms, Enter) against a
private tmux server. "Signal" is what MI's `resolveAgentStates` and `probePaneAgent` returned just
before the send. The harness did not reproduce `isSettled`, the restart flag or the session locks, so
timing protections in `childMessage.ts` are not exercised. Shells were `bash` 3.2 and `zsh -f`.

## Results

| Case | Claude: what happened | Claude signal | Codex: what happened | Codex signal |
|---|---|---|---|---|
| Empty prompt | one turn, exact text | `idle` | one turn, exact text | `idle` only if the rollout was claimed |
| Existing draft | **appended to the draft**, sent together | `idle` (cannot tell) | **appended**, sent together | `idle` (cannot tell) |
| Slash command left as draft | not trialed | - | **`/new ` swallowed the text** as the new conversation's title; nothing sent, `submitted: true` | `idle` |
| Permission prompt | text queued, prompt stayed open, not approved | `waiting` (`working` for a moment) | **Enter approved the command** and the text was discarded | unknown |
| Question dialog | **the pasted text answered the question** | `waiting` | not trialed | - |
| Folder trust dialog | text lost, Enter chose "No, exit" | none | not trialed | - |
| Startup update dialog | not seen | - | default is "Update now" (`brew upgrade`); not pasted into | none |
| Running turn | queued, delivered after the turn | `working` | injected into the running turn | `working`, unknown while a tool call is pending |
| CLI finished, shell in front | **shell ran the line** | none | not pasted; MI's send code is the same | none |
| Shell, never an agent | multiline held by bracketed paste, one Enter runs every line | none | same code | none |
| CLI killed between paste and Enter | Enter reached the shell; state file still `idle` | none afterwards | Enter reached the shell | none afterwards |
| Killed, then paste | bash 3.2 ran the bytes | none | same code | none |
| Dead pane | error, nothing sent | none | not trialed | - |
| Generation change before send | `/clear`: **landed in the new conversation**, same pid | stays `idle` | `/new`: same | stays `idle` on the old id until the first turn, then unknown |
| 4000 bytes, multiline | one turn, byte exact inside `<pasted_content>` | `idle` | not trialed | - |
| Same text twice | two turns, no dedup | - | not trialed | - |

"None" means no state: MI's queued send refuses. "Unknown" means `readCodexState` returns nothing.

## Which states can be detected reliably

| State | Claude | Codex |
|---|---|---|
| No agent in the pane | yes, by process probe | yes, by process probe |
| Turn running | yes, while hooks fire | partly: with approvals on, unknown while a tool call is pending (with `approval_policy: never` it reads `working`; a pending `request_user_input` reads `waiting` after 2 s) |
| Waiting for approval or question | `waiting`, but it stays after the answer while the tool runs, and after Escape | approval: no. It cannot be told apart from a running tool |
| Idle and empty input | idle yes, **empty no** (since MI-114 yes, off the screen) | idle yes if claimed and no other Codex rollout in the same folder was written since this process started, **empty no** |
| Which conversation receives the text | no: `/clear` can happen after the check | no |

Also seen on Claude: Escape before any output fires no hook, so the state file stays `working` until
the next event. That fails closed. Since MI-134 the status shown reads it off the screen and says
Idle (an `Interrupted` line, or a conversation that did not move for 10 s with the input box back).
Claude does have an `Interrupt` hook; MI does not use it.

Two known limits of sending (MI-134):

- After an Escape in Terminal the view says Idle, but a message sent from it stays "Queued" with no
  reason until a new hook event ends the turn. The sender goes by the hook; its only exception is a
  turn stopped with MI's own Stop.
- A denied permission leaves the file `waiting` until `Stop`, so Stop and sends from the
  Conversation view answer `needs-terminal` until then. Nothing is typed. A grey prompt suggestion in an empty input looks like a draft on
screen, so screen scraping cannot decide "empty" either. (MI-114: with the capture's attributes it
can, see "Claude's input box".)

## Gaps found in MI at MI-74

Checked 2026-12-23: 1 and 3 still hold, 4 is closed for Conversation sends.

1. **Queued child messages never reach Codex.** `childMessage.ts` calls `resolveAgentStates` without
   `readCodexSnapshot`, so a Codex child has no state and the message expires. This is deliberate
   (callers that type only see Claude's state, see `agentState.ts`), as is PR event paste being Claude
   only (`canDeliver`). MI 3.0 has to lift that limit to send to Codex.
2. **A Codex session can be left untracked.** The rollout is created at the first turn, and
   `codex-session-watcher.mjs` stops after 120 polls of 250 ms plus scan time. A first prompt 32 s
   after launch left no snapshot for the life of the process. Only the shim starts the watcher.
3. **PR event paste targets the session's active pane** (`prEventsPoller.ts`), while
   `childMessage.ts` targets the agent's original pane. Read in code, not trialed: a focused split
   shell would receive the text.
4. **No send checks the conversation id.** The gate compares only the pane job pid. (Closed:
   `conversationSend.ts` checks it before the paste and again before Enter.)

## Rules for MI 3.0 sending

Built for Claude as in [ADR-001](adr-001-one-execution.md), "Sending" and "Receipts". The rules about
Codex are not built: Codex send is `unavailable`.

- Send only on a positive `idle`; treat none and unknown as "do not send".
- Probe the pane again right before Enter. This narrows the kill window; it does not close it.
- Target the original pane, never the session.
- Compare `sessionId` with the one the person was looking at; refuse on a change. On Claude it will
  not catch a change between the check and the paste. On Codex it cannot catch `/new` at all until the
  first turn of the new conversation: the old id stays `idle` for as long as that takes.
- Never report "delivered" from `submitted: true`. Confirm in the transcript with a matching user
  record (unwrapping `<pasted_content>`) or, on Claude, a `queued_command` attachment with the same
  `prompt`, which is all a message absorbed mid-turn leaves. If neither appears, say so and do not
  retry on your own.
- Do not add an automatic retry: nothing deduplicates. (The one exception as built: a `not-ready` or
  `terminal-active` refusal, which typed nothing, is tried again with the same id.)
- Read the input box before typing and leave a draft alone (MI-114,
  [ADR-001](adr-001-one-execution.md), "Sending"; findings below).
- On Codex, sending on a positive `idle` is allowed: an approval prompt only exists inside an open
  turn, which never reads `idle`. Never send on unknown: an approval prompt and a running tool look
  identical there, and a send would approve the command.
- Do not send during a Codex startup, before the first turn, or right after a slash command.

## Claude's input box (MI-114, 2.1.357)

Read with `capture-pane -p -e` on a private tmux server.

- The suggestion after a turn and the hint after a command are grey, not dim, by theme (`38;5;240`
  light, `38;5;248` dark, `38;2;95;95;95` and `38;2;168;168;168` in truecolor, `90` light-ansi, dim
  and `37` dark-ansi). The new session placeholder is `ESC[0;2m` in one sequence. The first cell is in
  reverse video when the cursor sits on it.
- Typed text had the default colour in the light and dark themes with 256 colours. Truecolor and the
  ansi themes were not captured for typed text.
- The prompt is at column 0 and the other rows of a draft are indented two spaces.
- A draft taller than the box says so in its rule (`↑ 21 more`, `↓ 11 more`), a prompt picked from
  the history too (`History 2/2`). Such a rule does not start with ten dashes.
- C-u then C-k, repeated, empties the box from any cursor position, and does nothing on an empty one.
  A burst of 80 or more control keys was dropped whole; 60 got through. C-c quits on a second press
  and Escape twice opens the rewind on an empty input, so neither is used.

## Claude hooks (AC4)

Trial hooks with a 5 s timeout on 2.1.346. MI already registers both events.

| Hook answer | `PermissionRequest` (Bash) | `PreToolUse` (`AskUserQuestion`) |
|---|---|---|
| allow | no dialog, the command runs | with `updatedInput.answers`: answered, no dialog |
| deny | not run, the hook's message is shown | blocked, the question is never shown |
| empty output | dialog stays for the person | dialog shown; `PermissionRequest` fires too |
| exit 1 | dialog stays | dialog shown |
| exit 2 | dialog stays (not a decision) | blocked with stderr, never shown |
| answer after 3 s | dialog is visible meanwhile and closes on the answer | not trialed |
| no answer before the timeout | hook stopped at 5 s, dialog stays, nothing runs | dialog appears after 5 s, then `PermissionRequest` fires |

- **A hook can decide that exact request.** Each invocation is answered on its own stdout.
  `PreToolUse` carries `tool_use_id`; `PermissionRequest` does not (only `session_id`, `prompt_id`,
  `tool_name`, `tool_input`), so MI cannot match it to a transcript `tool_use` by id.
- `PermissionRequest` with `allow` and `updatedInput` also answers a question.
- A person who pressed Escape while an allow hook was pending won: nothing ran.
- Two requests from one message were handled one after the other. Two requests pending at once were
  not observed: unverified.
- A held hook must answer before its timeout or the person decides in the terminal. The 5 s timeout MI
  had then was too short for a person to answer from the web. A longer one delays the question dialog by
  that long for `PreToolUse`, so hold `PermissionRequest` instead, where the dialog stays usable. (As
  built: `PermissionRequest` is held for 300 s inside a 310 s timeout.)

### Held hooks (MI-94, 2.1.347)

- `permission_suggestions` held `addDirectories` or `setMode` for the session, or was null. The
  terminal's "don't ask again for curl *" was not in it.
- `allow` with that suggestion as `updatedPermissions` was accepted.
- `updatedInput.answers` keyed by question text works, with free text, and several choices joined
  with a comma.
- Answering in the terminal does **not** stop a held hook. Its later `allow` does nothing. So a
  waiting hook alone does not prove its request is still open: MI also reads the dialog.

## Effects on the user's machine

No settings, `CLAUDE.md`, rules, hooks or `config.toml` changed (compared by hash before and after).
Left behind by the trials:

- `~/.claude-me/.claude.json`: a trusted-folder entry for the throwaway path, plus the CLI's own
  startup bookkeeping.
- Trial transcripts under `~/.claude-me/projects/-private-tmp-mi74-*`, and trial rollouts and history
  lines under `~/.codex`.
- State files of the live dashboard changed during the window; the dashboard was running, so they are
  not attributed to the trials.
