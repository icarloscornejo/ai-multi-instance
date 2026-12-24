# ADR-001: one execution, two views

Status: accepted for the MI 3.0 MVP (MI-75). Evidence: [transcript-inventory.md](transcript-inventory.md)
and [send-readiness.md](send-readiness.md) (MI-74, and MI-114 for how Claude draws its input box and
how it is cleared). Nothing here was measured beyond those trials.

## Context

A conversation view must show, and later drive, the agent already running in a tmux pane: same
process, same conversation. Switching views must not relaunch, resume, fork or duplicate it, and
the terminal stays first class.

## Options

| | A. Read transcripts, send through the guarded terminal | B. Native hooks | C. Claude Agent SDK, Codex `app-server`, ACP adapters, `-p` and `exec` modes |
|---|---|---|---|
| Acts on the live TUI process | yes, types into its pane | answers that process's own requests; sends nothing new | no: each drives a session of its own (ACP and SDK start the agent themselves) |
| Reads the live conversation | yes, per the CLI's own JSONL | only the events it is told about | only its own session, or by resuming one, which is a second consumer |
| Safety | no channel says the input is empty, so MI reads it off the screen; residual races (below) | bound to one invocation; an unanswered hook leaves the dialog to the person | no TUI races, but two agents can act on the same files |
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

The table is what was known when deciding. Since then B also answers Claude's approvals and questions
(MI-94, MI-119), so A and B are both built.

## Decision

A for reading and sending, B later for Claude approvals (built since). Claude is the first interactive provider.

Rejected for the MVP, with no exception:

- **A second agent** (SDK, app-server, ACP, print or exec mode beside the TUI): two processes on one
  folder and, at best, one history.
- **A duplicated turn or prompt replay**: nothing deduplicates; the same text twice is two turns.
- **A mandatory backend change**: the person keeps their CLI, profile, wrappers, login and tmux
  session. Terminal keeps working with the conversation view off or broken.

C stays a possible future execution mode, as a new kind of instance rather than a view of this one.

## Sending (Claude only)

All of these, or no send (a send with `queue` waits in MI until they hold, see
[the queue](../adr/MI-115-conversation-queue.md)):

- The `sessionId` is known and it, with the pane and process generation, is the one the person was
  looking at.
- State is a positive `idle`. None or unknown means do not send. The one exception: a turn whose
  Stop MI confirmed, while the screen still says it was interrupted (no hook reports it over).
- The target is the original pane, never the session's active one.
- Checked before the paste and again right before Enter. If the second check fails: no Enter, receipt
  `uncertain`, no retry.
- The input box, read right before typing (MI-114), is empty. The grey suggestion or placeholder
  Claude draws in it does not count.

What the box holds decides the answer:

- Nothing typed: the message is typed.
- A draft: `failed`, `terminal-draft`, with a revision that stands for that draft in that
  conversation. Nothing is typed, and the draft's text is in no answer and no log.
- A draft, and the send carries its revision (`replaceDraft`): MI clears the box, checks that it
  reads empty, then types and submits only the new message. A draft that changed answers
  `terminal-draft` with the new revision and is left as it is.
- A box that cannot be read or cleared for certain (a dialog, shell mode, a draft taller than the
  box or picked from the history, one starting like `1. ` or holding a line of ten or more `─`, copy
  mode): `needs-terminal`.

So a send needs no confirmation each time, only on a conflict: the draft that the confirmation warned
about is now seen. The web sends at once and shows a card only on `terminal-draft`, to replace that
revision or cancel. Continue, offered after a confirmed Stop, is confirmed by its own press: a draft
in the box refuses it like any send.

The web sends with `queue`, one message at a time per conversation, also with no view on screen. While
the connection is down it keeps the messages in the browser (gone on a reload) and sends them in order
when the same conversation is back, never into another one. A `terminal-active` or `not-ready`
refusal, which comes before anything is reserved, is tried again with the same id.

A command that opens no dialog runs from the box, with arguments on its own line, after the same checks
as a message. Which ones, and by which signal: [commands](../adr/MI-123-conversation-commands.md).
Of the commands that open a dialog, MI types only `/config model=<alias>` and `/resume <session id>`,
which open none, and after a `/resume` may press one Escape on the question it recognizes; its two
`failed` answers then come after typing: [MI-124](../adr/MI-124-dialog-commands.md).

Residual races that no check closes: `/clear` or a kill between the check and the keystroke, and
anyone typing in Terminal or an outside tmux client at the same time. Server locks do not reach them.
A key pressed between the last read and the paste is caught before Enter (no Enter, `uncertain`). One
pressed while a draft is being cleared can be erased with it.

The revision does not see trailing spaces, or tabs against spaces. An input of only blank lines
counts as empty. A resize that wraps a draft again gives a new revision: one more question, nothing
lost.

**Codex send is `unavailable`** until a signal rules out a stale id after `/new` (the old id reads
`idle` until the first turn of the new conversation). Whatever unblocks it must also never send
during startup, before the first turn or right after a slash command.

**Cursor is terminal only** until it is trialed.

## Receipts

- `queued`: held by MI, nothing typed; `withdrawn`: taken back, never typed
  ([the queue](../adr/MI-115-conversation-queue.md)). The window below counts from the typing.
- `pending`: accepted, nothing typed yet. `dispatched`: typed; a transport effect and no more.
- `confirmed`: a transcript record of that conversation, stamped at or after the start of the
  attempt, holds exactly the sent text (Claude: the `user` record with `<pasted_content>` unwrapped,
  or `queued_command.prompt`). It means **the text is in the conversation**. It does not prove who
  typed it, since Terminal and tmux can type the same text, and the UI must not claim more.
- One record confirms at most one attempt. No match, or another attempt with the same text on that
  conversation, started before the record and still unresolved or ended `uncertain` in the window,
  is `uncertain`.
- `pending` lasts only as long as the send call that owns it.
- A `dispatched` attempt not confirmed within the **10 minute window**, or whose pane moves to another
  conversation or loses its agent first, ends `uncertain` and stays so.
- An attempt that ends after the paste without Enter is `uncertain` with error code
  `pasted-not-submitted`. The text is still in the agent's input, so the next send is refused (first
  as `not-ready`, up to 30 s without a newer idle, then as `terminal-draft`) and the UI asks the person
  to check the terminal first.
- Never retry on its own.

## Concurrent clients

As built (MI-90, `server/src/conversationReceipts.ts` and `conversationSend.ts`):

- Every send carries an action id. The same id with the same instance, conversation and text types
  once and answers with that attempt's current receipt; with anything else it is refused. A send that
  was refused before typing leaves its id free (a held message that ends `failed` keeps it until its
  receipt expires). Receipts live in memory, hold hashes and no text, and
  are kept for 10 minutes after they end. 1000 at most: a full store refuses new sends rather than
  forget an id inside its window.
- **Exactly-once does not survive a restart of MI.** The server forgets every id and receipt: an old
  id sent again is a new send, with every check. The web never resends one, and a client that got no
  answer asks for its receipt before sending anything else; on a 404 it shows that the message may
  have been sent.
- Prompts are never joined by MI itself: every path that pastes a prompt holds the session lock and
  stands back while a restart owns the pane, a web send that follows a paste is refused until the agent reports idle after it (or 30 s), and the two
  unattended paths (child messages, PR events) type nothing while a text MI pasted without Enter is
  still in the input. That hold ends when the input reads empty or a later send is submitted; it is
  in memory, so a restart of MI loses it.
- A send is refused while a terminal client typed in the last 2 s, and no Enter is pressed if one
  types after the paste. A request waiting, copy mode, synchronized panes and another conversation
  refuse it the same way. A send with `queue` waits its turn instead of answering `busy` or, for a
  request or copy mode, `needs-terminal`; one without it never passes a held one
  ([the queue](../adr/MI-115-conversation-queue.md)).

**External tmux clients cannot be excluded.** MI's locks stop only MI. Anyone attached with tmux can
type between the last check and the keystroke, and a local menu or dialog that reports no `waiting`
state and leaves the input box on screen is not seen. A text already in the input is seen (see
"Sending").

So what that race would make unacceptable stays blocked: commands (`!`, `/` except those
[MI-123](../adr/MI-123-conversation-commands.md) allows, `exit`, `quit`), approvals and questions answered by keystrokes, interrupting
anything but a Claude turn that Stop has positively verified (one Escape, never twice for a turn),
attachments other than the pasted images, sending to Codex or Cursor, and resending an attempt on its own. The two
unattended paths (child messages, PR events) stay allowed, with the hold above. A capability leaves
this list only with a signal that closes its race, not with a lock.

## Approvals and questions

MI's `waiting` state can outlive the request (after the answer while the tool runs, and after
Escape), so on its own it only says that a request may be pending, with a link to Terminal. A Codex
approval cannot be told apart from a running tool, so nothing is shown for it. Answering from MI is
behind its own `answer` flag, off by default, for Claude only, through a held `PermissionRequest`
hook: the answer is bound to that hook invocation (it carries no `tool_use_id`, so it cannot be
matched to the transcript by id), expires after 300 s (inside the hook's 310 s timeout), and the
terminal dialog stays usable.

## Failing closed, fallback and versions

- Every capability not positively verified for that provider, version and process is `unavailable`
  or `unknown` with a reason. Only `supported` enables anything.
- When reading or parsing fails, the view says so and offers Terminal. It never invents messages
  from screen captures.
- Minimum versions for conversation with sending: **Claude Code 2.1.346**, **Codex 0.172.0** (read
  only until the gate above). Below them, or on an unreadable version, Terminal only. One version of
  each was trialed; a newer one is not proof that its format still parses.
