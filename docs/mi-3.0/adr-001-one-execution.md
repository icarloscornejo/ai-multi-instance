# ADR-001: one execution, two views

Status: accepted for the MI 3.0 MVP (MI-75). Evidence: [transcript-inventory.md](transcript-inventory.md)
and [send-readiness.md](send-readiness.md) (MI-74). Nothing here was measured beyond those trials.

## Context

A conversation view must show, and later drive, the agent already running in a tmux pane: same
process, same conversation. Switching views must not relaunch, resume, fork or duplicate it, and
the terminal stays first class.

## Options

| | A. Read transcripts, send through the guarded terminal | B. Native hooks | C. Claude Agent SDK, Codex `app-server`, ACP adapters, `-p` and `exec` modes |
|---|---|---|---|
| Acts on the live TUI process | yes, types into its pane | answers that process's own requests; sends nothing new | no: each drives a session of its own (ACP and SDK start the agent themselves) |
| Reads the live conversation | yes, per the CLI's own JSONL | only the events it is told about | only its own session, or by resuming one, which is a second consumer |
| Safety | no channel says the input is empty; residual races (below) | bound to one invocation; an unanswered hook leaves the dialog to the person | no TUI races, but two agents can act on the same files |
| Permissions and questions | cannot answer them; typing at a dialog can approve it (Codex) or answer it (Claude) | Claude: can allow or deny that exact request (trialed). Codex: hooks not trialed | rich, but only for turns it started |
| Latency | records appear whole, no token streaming | immediate, per event | streaming |
| tmux | unchanged | unchanged | bypasses it |
| Auth and profiles | untouched: whatever the pane already uses | per profile settings; MI registers them today | needs its own auth and profile wiring |
| Licences | none added: MI reads files the CLI writes | none added | npm `@anthropic-ai/claude-agent-sdk`: own terms ("SEE LICENSE IN README.md"); `@openai/codex`, `@agentclientprotocol/sdk`, `@zed-industries/claude-agent-acp`: Apache-2.0 |
| Maintenance | parses internal formats that change between versions | documented surface, per CLI | protocols of their own; `app-server` is marked experimental |
| When it fails | the view says so; no send without a positive `idle` | no answer, a crash or a timeout leaves the terminal dialog to the person (trialed) | not trialed |
| Fallback | Terminal | Terminal dialog | Terminal, once its own session is closed |
| Versions | trialed: Claude 2.1.346, Codex 0.172.0 | trialed: Claude 2.1.346; Codex hooks not trialed | not trialed |

Reading exactly the same session: A, and B for the events hooks report. Acting on exactly the same
session: A (typing into the pane) and B (answering a request that session is making). C does neither
for a TUI already running, going by how those modes are designed; MI-74 did not trial them.

## Decision

A for reading and sending, B later for Claude approvals. Claude is the first interactive provider.

Rejected for the MVP, with no exception:

- **A second agent** (SDK, app-server, ACP, print or exec mode beside the TUI): two processes on one
  folder and, at best, one history.
- **A duplicated turn or prompt replay**: nothing deduplicates; the same text twice is two turns.
- **A mandatory backend change**: the person keeps their CLI, profile, wrappers, login and tmux
  session. Terminal keeps working with the conversation view off or broken.

C stays a possible future execution mode, as a new kind of instance rather than a view of this one.

## Sending (Claude only)

All of these, or no send:

- The `sessionId` is known and it, with the pane and process generation, is the one the person was
  looking at.
- State is a positive `idle`. None or unknown means do not send.
- The target is the original pane, never the session's active one.
- Checked before the paste and again right before Enter. If the second check fails: no Enter, receipt
  `uncertain`, no retry.
- The person confirms each send, warned that a draft in the input cannot be detected, is sent along
  and can change what the text does.

Residual races that no check closes: `/clear` or a kill between the check and the keystroke, and
anyone typing in Terminal or an outside tmux client at the same time. Server locks do not reach them.

**Codex send is `unavailable`** until a signal rules out a stale id after `/new` (the old id reads
`idle` until the first turn of the new conversation). Whatever unblocks it must also never send
during startup, before the first turn or right after a slash command.

**Cursor is terminal only** until it is trialed.

## Receipts

- `pending`: accepted, nothing typed yet. `dispatched`: typed; a transport effect and no more.
- `confirmed`: a transcript record of that conversation, written after the position noted before the
  attempt, holds exactly the sent text (Claude: the `user` record with `<pasted_content>` unwrapped,
  or `queued_command.prompt`). It means **the text is in the conversation**. It does not prove who
  typed it, since Terminal and tmux can type the same text, and the UI must not claim more.
- One record confirms at most one attempt. No match, or another attempt with the same text on that
  conversation still unresolved or ended `uncertain` in the window, is `uncertain`.
- An attempt that expires while `pending` cancels whatever it can still cancel (no paste, no Enter):
  `failed` only if the paste never started, else `uncertain`.
- An attempt that ends after the paste without Enter is `uncertain` with error code
  `pasted-not-submitted`. The text is still in the agent's input and the next send would submit both,
  so the UI asks the person to check the terminal first.
- Never retry on its own.

## Approvals and questions

For Claude the MVP shows that a request may be pending and links to Terminal: MI's `waiting` state
can outlive the request (after the answer while the tool runs, and after Escape). A Codex approval
cannot be told apart from a running tool, so nothing is shown for it. Answering from MI ships behind
its own gate, for Claude only, through `PermissionRequest`: the answer is bound to that hook invocation
(it carries no `tool_use_id`, so it cannot be matched to the transcript by id), expires, and the
terminal dialog stays usable. MI's current 5 s hook timeout is too short for a person.

## Failing closed, fallback and versions

- Every capability not positively verified for that provider, version and process is `unavailable`
  or `unknown` with a reason. Only `supported` enables anything.
- When reading or parsing fails, the view says so and offers Terminal. It never invents messages
  from screen captures.
- Minimum versions for conversation with sending: **Claude Code 2.1.346**, **Codex 0.172.0** (read
  only until the gate above). Below them, or on an unreadable version, Terminal only. One version of
  each was trialed; a newer one is not proof that its format still parses.
