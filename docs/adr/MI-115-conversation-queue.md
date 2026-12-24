# A queue per conversation, held by MI

## Context

A person wants to write several instructions while the agent works, and take the last one back while
it has not been read. A message put in Claude's own queue cannot be taken back with certainty.

## Decision

MI holds the messages itself, in memory, one queue per `conversationKey`, and types one only when the
agent is idle. Claude only, under the existing Conversation flags and capabilities; no new setting.

- `POST /instances/:id/conversation/send` with `queue: true` answers a receipt `queued` when the
  agent is working, a request or copy mode needs the terminal, or older messages are held. Without
  `queue` nothing changes, and a new message never passes a held one (`busy`).
- Every 2 s, while something is held, the head of each queue gets the same checks as a plain send,
  under the session lock. No browser needs to be open. One head per pass, and the next one only after
  an idle newer than the last paste (or 30 s), so one turn at a time.
- `POST /instances/:id/conversation/withdraw` with `{ actionId, conversationKey }` removes a held
  message (`withdrawn`). Claiming a message for typing and withdrawing it are each one synchronous
  step, so exactly one wins; a typed one answers its current receipt. Withdraw after `queued` was
  seen: an id whose send still waits for the session lock answers `uncertain`.
- At most 20 held messages per conversation (`queue-full`). Texts live in memory and are never logged.
- The live stream carries `queued` and `withdrawn`, again when the reason changes, and a view that
  joins gets every receipt. A client that does not know the two states reads `uncertain`.

| The head | What happens |
| --- | --- |
| can be typed | typed once. Unless it ends `dispatched` or `confirmed`, those behind fail `queue-stopped` |
| cannot be typed yet (draft, waiting request, restart, copy mode, not ready) | stays `queued` with that `error` (and `draft`), goes on by itself once cleared |
| can never be typed (conversation changed, no agent left, sending turned off, image gone) | `failed` with that code, those behind `failed` / `queue-stopped` |
| Stop pressed from MI | the whole queue `failed` / `turn-stopped`; there is no resume |

A held head stopped at a draft is answered like any draft: the same id and body again with
`replaceDraft`. The web offers no Replace for a held head: it waits until the draft is gone, or the
person takes it back with Recover. A `failed` held message keeps its id until the receipt expires, so sending it again
takes a new action id.

A `/clear` typed by MI ends the held messages `identity-changed` at once
([commands](MI-123-conversation-commands.md)). One typed in Terminal leaves the new session without a
transcript for a moment: the head waits as `not-ready` until the new conversation is known, then fails
`identity-changed`. `/clear` followed by `/resume` to the same session in the same process gives the
same key, and the held messages are typed there.

## What a restart of MI forgets, and how a client finds out

Every held text and every receipt. Nothing held is typed later. The client's socket drops; the
receipts after the new snapshot no longer hold the id and `GET .../receipts/:actionId` answers `404`.
A 404 does not prove it was never typed (receipts also expire 10 minutes after they end), so the
client looks for the message in the transcript, otherwise shows it as not confirmed, and never sends
it again on its own.

## Rejected

- Claude's own queue: no certain way to take a message back.
- A file on disk: texts would be stored, and a queue that survives a restart could type into a
  session the person has since changed.
- A paused state with a resume endpoint after Stop: the browser has its copy.

## Residual risks

- After an Escape pressed in Terminal, which MI does not see as a stop, Claude may report nothing:
  the state can stay `working` or `waiting` until its next event, so a held message waits (in the
  second case as `needs-terminal`). It can be withdrawn.
- The script API, child messages and PR events type without consulting the queue. A script send does
  not count as a paste, so a drain right after it can still read the old idle.
- The race between the last check and the paste is the one of
  [ADR-001](../mi-3.0/adr-001-one-execution.md); the queue does not widen it.
