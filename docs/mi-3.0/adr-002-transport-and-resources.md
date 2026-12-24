# ADR-002: conversation transport, ownership and resource budget

Status: accepted for the MI 3.0 MVP (MI-75). Contract:
[`server/src/conversationContract.ts`](../../server/src/conversationContract.ts). No engine exists
yet; every number below is a budget chosen for it, not a measurement.

## Decision: a second WebSocket

Not SSE: Cloudflare Quick Tunnels, MI's default remote access,
[do not support Server-Sent Events](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/).
Not the terminal socket: its frames stay exactly as they are.

`/ws/conversation/:instanceId` is a second branch of the one `upgrade` handler in `index.ts`:

- The named tunnel fail closed check and the cookie check run before branching on the path.
- Its own `WebSocketServer`: `noServer`, `maxPayload` 64 KiB (clients send nothing large), a server
  `error` listener, a per socket `error` listener inside `handleUpgrade`, `startHeartbeat` once,
  `registerHeartbeat` per connection.
- `setSecretRotatedListener` holds a single callback: that one callback must revoke the clients of
  **both** servers. A second call would silently drop the terminal revocation.

The socket only carries server to client messages. Over REST:

- `GET` older pages with the history cursor:
  `/api/instances/:instanceId/conversation?before=<cursor>`, answered with a `page` message.
- `POST` a send, with its own body limit of 512 KiB (the global `express.json()` default of 100 kB
  is too small for 64 KiB characters).

## Messages and recovery

`snapshot`, `event`, `page`, `receipt`, `error`, each with `schemaVersion`. The version changes only
on a breaking change; a field or event kind added within it is optional for readers. A new
`provider`, `source`, `role` or `phase` is a breaking change: validators reject it.

- On connect the server sends a `snapshot`, or, when the client passes its cursor as the `after`
  query parameter (the cursor's JSON), the `event` messages after `seq`.
- `seq` restarts at 1 in each epoch and counts published changes: events and capability snapshots.
- A snapshot is sent instead of replay for: an `after` that does not parse (never an error or a
  close), another conversation or epoch, a `seq` ahead of the last published one, older than the
  ring holds (with first retained `N`, `N - 1` still replays) or older than the last capability
  snapshot. The snapshot's cut and the fan out start at the same `seq`.
- The epoch is one life of a watcher's ring. It changes when the watcher reopens, the server
  restarts, the session changes (`/clear`, `/new`), the agent is relaunched or resumed on a new
  process, or truncation is detected. Connected clients get the new snapshot before its first event,
  and drop `event` messages of any other epoch.
- Clients deduplicate by `eventId`; a `final` message replaces the partial ones of its `agentId` and
  `itemId`.
- After every snapshot and reconnect the server sends again the latest `receipt` of each unresolved
  or recently ended attempt (idempotent by `actionId`).

As built (MI-80, `server/src/conversationStream.ts`):

- There is no `after` replay and no ring yet: every connect gets a snapshot, which is always correct,
  and no client sends `after`.
- Receipts (MI-90) follow every snapshot, and each change of state goes to the views open then. The
  watcher confirms them from the events and snapshots it reads.
- A rewind and a change of why a conversation cannot be read are new epochs too, and so is a capability
  change: there are no capability snapshots inside an epoch. The snapshot comes from the history, which
  reads record by record, so after a rewind it still shows the discarded turns, as a page reload does.
- A snapshot that cannot be read sends the `error` and closes the socket (1011 when retryable, 4004 when
  not), so a client never shows old content as current. `history-busy` waits instead.
- The pane is asked again every 2 s and the transcript read every 500 ms.
- The web resyncs when the page returns after 15 s or more hidden, or the network comes back.

## Tool events

A `tool_call` may say what it does (`tool`: `read`, `search`, `edit`, `command`, `unknown`), so the
client never reads a provider's tool names. A `tool_result` may carry `exitCode` and `changes` (up to
50 files: `path`, `change`, and `diff` or `binary` when the source says so). The producer sets only
what the source recorded: never a diff read from the worktree, never an assumed exit code. Fifty
diffs of 64 KiB do not fit in one message, so the producer cuts them to stay under it and sets
`truncated`, which makes the client drop the added and removed counts.

The two limits (`MAX_TEXT`, 64 KiB per text field, and `MAX_TOOL_RESULT_BYTES`, 512 KiB per tool
result) live in the contract. A field cut at `MAX_TEXT` is exactly that long, so the client names
the limit from the length. Claude's exit code comes from the `Exit code N` line it writes first in
the result of a failed command.

## Plans and subagents

A `plan` event is the whole plan or todo list, in order, named by its `itemId`: the client replaces
the list and never merges, so a page of history needs no older one. A producer whose provider writes
changes folds them first. A step has a `state` and an `id` only if the provider gives one.

Any event may carry `agentId`, the provider's own id of the subagent it belongs to, and a `subagent`
event gives that subagent's label and status. `callId` and `itemId` are only unique inside one agent.
A producer puts a subagent's task, messages, tools and report only under its `agentId`: the
completion notice is never a main thread user message, and the call that started it carries at most a
short summary, no task text or report. A subagent's `status` event never changes the conversation's.

No producer emits `plan` or `subagent` yet (`claudeTranscript.ts` emits neither): the contract and the
web are ready for them.

## History

The history cursor is opaque, at most 256 characters, and holds only server side references
(conversation, source generation, byte offset), never a path. The server rejects one of another
instance or of a truncated source; a malformed one is `invalid-payload`.

`before` is the start of the oldest record consumed, returned or filtered out; an eligible record
deferred by size or count is not consumed. `events` may be empty when everything was filtered.
`before` moves strictly backward on every request, inside an oversized record if no line start is
found in the bytes read. `null` is the start of history.

A `snapshot` or `page` may add `incomplete: true`: history older than its `before` cannot be read (lost
or unavailable source). The client keeps the flag that came with the cursor it holds and says so.

## History API

`server/src/conversationHistory.ts`. `GET /api/instances/:instanceId/conversation` answers a
`snapshot` of the last page; with `?before=` it answers a `page`. It only reads, needs the dashboard
session and is closed to conductor tokens.

- **Parsers.** A provider adapter adds one entry to `HISTORY_PARSERS`: a transcript record in,
  contract events out. A live watcher turns its records into events with `eventsOfRecord` and
  `fileKeyOf`, so both give the same ids. A provider without an entry reads as unsupported. Cursor
  also needs its identity to name a transcript and a root for it.
- **States** come in `capabilities.read`: `supported` (available), `unknown` with a reason (starting,
  no report, no transcript, ambiguous) or `unavailable` (no agent, unsupported). `send` is always
  unavailable, which is what read-only means. `status` comes from the hook or Codex state of the
  running process, never from the transcript; without evidence it is `unknown`. A transcript's
  `interrupted` is the only status event sent from it: it marks that turn and never changes the
  conversation's `status`.
- **Cursor:** conversation, epoch, byte offset and a check of the bytes before it. A page copies the
  epoch of its cursor, so it belongs to whoever made the snapshot (at most 64 characters).
  `cursor-stale` cannot be retried: recovery is a new snapshot.
- **Errors:** `invalid-payload`, `cursor-stale`, `session-stale` (the pane could not be checked, keep
  what is held), `history-busy`, `transcript-unreadable`, `instance-not-found`, `internal`.
- **Counters.** `GET /api/conversation/counters`, local network only, since the last restart, by
  `resolver`, `parser`, `stream`, `auth` and `capability`. The server log names a category and code at
  most once a minute, never content.

## Ownership

- One watcher per conversation identity, fanned out to its clients.
- It opens on the first subscriber and is released 30 s after the last one leaves. No watcher is held
  for an attempt: a view that connects again inside the window confirms it from the snapshot.
- An attempt is `pending` while its send call runs; a `dispatched` one ends `uncertain` 10 minutes
  after it started (the window of ADR-001), or at once if the pane moves to another conversation.
- With no browser attached there is no watcher once those 30 s have passed. Hooks and session state
  keep working as today.

## Limits

| Limit | Value | When it is reached |
|---|---|---|
| Transcript reads | tail only: last 2 MiB first, then chunks of 256 KiB; no descriptor held | transcripts reach 290 MB here, so a whole file is never read |
| One line | 1 MiB (live and history) | becomes `unsupported` without being buffered; local lines reach 16 MB |
| Ring per identity | 1000 events or 2 MiB | oldest evicted; a cursor behind it gets a snapshot |
| Snapshot and page | 200 events and 512 KiB serialized, the first event always included | the rest goes behind `before` |
| One message | 1 MiB (field limits are in the contract) | the client rejects it, so the producer cuts long text and sets `truncated` |
| Client queue | 4 MiB, `bufferedAmount` plus the next message | close 4009; the client reconnects with backoff |
| Clients per identity | 8 | accept, send `error`, close 4008; no automatic reconnect |
| Watched identities | 16 (an idle watcher is released first) | same as above |
| Conversation sockets | 64, closing ones included, checked before `handleUpgrade` | HTTP 503 |
| History reads | 8 MiB per request, 4 at once | HTTP 429 |
| Receipts | 1000 in all, each kept 10 minutes after it ends, with hashes and no text | the send is refused: forgetting an id inside its window would let it type twice |

4004 to 4007 are the terminal's close codes; 4008 and 4009 are new.

Worst case memory: rings 32 MiB, client queues 256 MiB, history reads 32 MiB, watcher read buffers
32 MiB: about 353 MiB, reached only with every client stalled. Terminal is in
the same process, which is why each part is bounded.

## Benchmarks (for the performance ticket, MI 3.0 story 22)

| Scenario | Load | Metric | Threshold |
|---|---|---|---|
| First snapshot, normal | one client, 10 MB transcript | time to snapshot, p95 | 500 ms |
| First snapshot, huge | one client, 300 MB transcript | time to snapshot, p95 | 500 ms |
| Live append | one identity, 4 clients, 10 events/s | line written to client receipt, p95 | 1 s |
| At the caps | 16 identities, 64 sockets (1 with 8 clients, 13 with 4, 2 with 2), 1 event/s each | server RSS increase | 150 MiB |
| Over the caps | a 65th socket; with sockets free, a 9th client of one identity | answer | 503; 4008 |
| Slow consumer | 4 clients, one not reading | its queue; the others' append p95 | closed 4009 before 4 MiB; 1 s |
| History page | 300 MB transcript, one page at a time | time to page, p95 | 500 ms |
| Release | last client leaves | watchers and transcript descriptors left after 35 s | 0 |
| Terminal unaffected | keystroke echo, without and with the load of "At the caps" | added latency, p95 | 10 ms |
