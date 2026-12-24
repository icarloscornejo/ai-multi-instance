# Orchestrators

An orchestrator is an agent session that splits work into child sessions and follows them, with no workflow engine in between. This page is for people: how to make one and what it can do. The sections after "The token" are the API behind it.

## Make one and use it

1. Create the instance as an orchestrator: check Orchestrator in New instance, or send `{"orchestrator": {"config": {...}}}` in the `POST /api/instances` body. Set max children if you want a cap. The values can be edited later in the instance's settings.
2. In its terminal, the agent already has `MI_URL`, `MI_TOKEN` and `MI_INSTANCE_ID`, the `mi` command and `MI_GUIDE`, the path of [the guide](orchestrator-guide.md) written for agents. A Claude orchestrator also starts with [the playbook](#the-playbook) loaded: ask it for work and it drafts tickets, launches children, verifies and merges. Tell a Codex or Cursor orchestrator to read the guide.
3. You can type `mi child list` yourself in that terminal at any time.

What it can do, and nothing more: create children (each with its own branch and worktree when needed, a tag and a first message), list them with their state, close them with a result (`completed`, `failed` or `cancelled`, a short text and a link), detach one so it becomes a normal instance, and add an existing git repository to MI's locations. It cannot touch instances it did not create, its token opens nothing beyond that, and the token only works from this machine. A child with uncommitted work keeps its worktree when closed, and `mi` says so.

`mi` lives in `server/scripts/shims`, which MI puts first on PATH in every dashboard pane: there it wins over any other `mi` you have installed. It needs `MI_TOKEN` or `MI_CONDUCTOR_TOKEN`, so with neither it only prints what is missing. `mi --help` lists the options.

## The playbook

How an orchestrator works (talking to the person, tickets, parallel children, verify, merge, learn) is one file, [SKILL.md](../server/orchestrator-plugin/skills/orchestrator/SKILL.md), versioned with MI. MI starts a Claude orchestrator with `--plugin-dir server/orchestrator-plugin`, whose `SessionStart` hook puts that file in context. Nothing is written to your `CLAUDE.md`, settings or projects. With [drvr](#conductor-token) configured and running, the playbook hands launching, watching and merging to it; without it the agent uses `mi child`.

An orchestrator that already runs gets it from its next start: create, resume or reattach.

An orchestrator vault points to the playbook, it never copies it. In an MI orchestrator it is already loaded, and the vault's `CLAUDE.md` keeps only its own facts. A session outside MI imports it from a checkout of MI with `@<checkout>/server/orchestrator-plugin/skills/orchestrator/SKILL.md`.

# Orchestrator token

An instance created with an `orchestrator` object (`POST /api/instances`, body `{"orchestrator": {"config": {...}}}`) is an orchestrator. It is marked only at creation and never later. The config keys are `maxChildren` (1 to 100, optional), `idleThresholdMinutes` (1 to 1440, default 10), `historyRetentionDays` (1 to 365, default 30); missing keys take the defaults. A shell-only instance cannot be an orchestrator.

## The token

- 32 random bytes, hex encoded. Only its sha256 is stored, in the instance record as `tokenHash`. The hash is never returned by `GET /api/instances`, `PATCH /api/instances/:id`, `PUT /api/instances/order` or the creation stream.
- The token reaches the orchestrator's agent as three environment variables of its terminal: `MI_URL` (the API base, `http://127.0.0.1:<port>/api`), `MI_TOKEN` and `MI_INSTANCE_ID`. The launch script exports them in the pane shell and removes them from the tmux environment. They are never logged and never written to a repository.
- The token is only available in the session that was launched with it. If tmux loses that session and an attach recreates it, the new session has no token (only the hash is kept). Create the orchestrator again in that case.
- Deleting the orchestrator removes its record, so the token stops working. Its children are detached by default (`DELETE /api/instances/:id`, or `?children=detach`): they stay as normal instances with their session and worktree untouched. `?children=close` closes them first, recorded as cancelled by the user. The web dialog asks which one. `PATCH /api/instances/:id` with a complete `orchestrator.config` replaces the config.

## Authentication

`Authorization: Bearer <MI_TOKEN>` is accepted only on `/api/orchestrator/children*` and `/api/orchestrator/locations`, and only from local requests (a request that came through the public tunnel gets 403). Every other route still needs the password session, and the orchestrator token never opens them. A missing or wrong token on those paths gets 401, even when the request also carries a password session.

## Conductor token

For a process of the orchestrator that runs outside its terminal (a LaunchAgent, for example), which has no `MI_TOKEN`.

A conductor token is its own entry in MI (`name`, sha256 `hash`, `createdAt`), not part of any instance, so closing or deleting any instance never revokes it. Only the person manages them, with the password session and from a local request:

- `POST /conductor-tokens` with `{"name": "drvr"}` (letters, digits, dot, dash, underscore, up to 40) answers 201 `{name, token}`. The token is shown only there; MI stores its sha256 and never serves it. An existing name answers 409: revoke it first.
- `GET /conductor-tokens` lists `{name, createdAt}`, never a hash.
- `DELETE /conductor-tokens/:name` removes it (404 if unknown) and answers `{revoked}`. A hash an orchestrator instance still holds for it goes too. Children it created keep their link to the name, so a new token with the same name takes them over.
- `mi conductor token create|list|revoke` does the same from a terminal, logging in with `MI_PASSWORD` (not needed on a dashboard with no password).
- Children created with it have `parentId` `conductor:<name>`: no instance has that id. They show in the rail inside the conductor's group, and have no maxChildren limit. The group goes under the orchestrator the conductor reports: with `sameComputer: true`, `orchestrator.name` must be exactly the name of its session in MI, else the group stands on its own.
- On upgrade MI copies the token hash an orchestrator instance holds (`tokenHash`) to a conductor entry with the same hash, named after the instance, so configs holding those tokens keep working. While that orchestrator still exists the entry acts as it (same children); after it is deleted the entry acts as a conductor of that name.
- Local requests only; through the tunnel it gets 403.
- It acts on exactly these routes (the list is `CONDUCTOR_ROUTES` in `server/src/orchestrator.ts`):
  - everything under `/orchestrator/children`
  - `POST /orchestrator/locations`
  - `PUT /orchestrator/report` ([Conductor report](#conductor-report))
  - `GET /instances/agent-states` (only its children)
  - `GET /instances/:id/session-data`, `GET /instances/:id/terminal-tail` and `GET /instances/:id/live-status` (its children; any other id is 404). `live-status` is where an account's usage is; every answer says its `provider`
- Every other route answers 401 to it, also with a password session in the same request and on a dashboard with no password. It cannot create or revoke tokens.
- On a dashboard with no password, a revoked or unknown token counts as no token: the request gets what any anonymous request gets.

## Conductor report

A conductor tells MI who it is and what its children are doing: `mi conductor report` with the report as JSON on stdin, which is `PUT /api/orchestrator/report` with the conductor token (`MI_CONDUCTOR_TOKEN`, else `MI_TOKEN`). Each report replaces the last one.

```bash
mi conductor report <<'JSON'
{
  "name": "conductor-a",
  "orchestrator": { "name": "Atlas", "computer": "Studio Laptop", "sameComputer": true },
  "children": {
    "1a2b3c4d": { "state": "testing", "text": "Running the checks" },
    "5e6f7a8b": { "state": "orchestrator_turn" }
  }
}
JSON
```

- `name` is the conductor's own token name. `orchestrator` needs all three keys; `name` and `computer` are 1 to 200 characters. `children` is keyed by child id and may be `{}` (a free conductor). `text` is optional, up to 200 characters.
- States:
  - `your_turn`: it waits for the person
  - `orchestrator_silent`: the orchestrator does not answer
  - `unattended`: nobody is looking after it
  - `attention`: something is wrong and needs a look
  - `orchestrator_turn`: it waits for the orchestrator
  - `checking`: its work is being checked
  - `fixing`: it is fixing what a check found
  - `waiting_answer`: it waits for an answer
  - `paused`: paused
  - `closing`: it is being closed
  - `merge_train`: it waits in line to be merged
  - `testing`: its tests run
  - `delivered`: its work is delivered
  - `working`: it works
- A stored report answers 200 `{"receivedAt": "<ISO time>"}`.
- Refusals, in the order of the checks: 400 (not JSON) or 413 (over 64 KB) before the token is looked at; 403 for a conductor token from outside this machine; 401 without a live conductor token; 400 with the reason for an unknown key or state, a missing key or a long text; 404 for another conductor's name or a child that is not its own. A refused report changes nothing: for a 404 on a child, drop that child and send again.
- While a report is at most 5 minutes old, the browser shows the reported state of each child in it; after that, or for a child that is not in it, MI's own reading. A permission or question MI sees on the screen wins over a reported `working`. A reported state that does not need the person also clears MI's `stalled` guess. `orchestrator_turn` and `orchestrator_silent` show as "<name>'s turn" and "<name> not answering", with the reported orchestrator name.
- Only the browser sees it: `GET /instances/agent-states` adds `reported: {state, text, orchestrator}` to those children and a `conductors` list of `{name, orchestrator, children, reportAgeMs}`, one per conductor with a report, also an old one or one with no children. A conductor that reads the route, and `mi child list`, still get MI's own reading.
- The last report of each conductor is kept in `data/conductor-reports.json`, so it survives a restart. Revoking the token removes it.

## Locations

`POST /orchestrator/locations` with `{"path": "<folder>"}` appends an existing folder to the configured locations. The path is resolved as in `PUT /api/config` (trimmed, `~` expanded, made absolute) and must be a directory with a `.git` (folder or file), otherwise 400. The answer is `{location, added}`; `added: false` means it was already there. It only appends: no other location or setting can be read or changed through it.

## Child routes

All under `/api/orchestrator/children`, all with the bearer token. Only the caller's own children are visible; anything else answers 404.

- `POST /orchestrator/children` creates a child with the same flow as `POST /api/instances` (NDJSON progress stream). Accepted body keys: `locationPath`, `label`, `branchAction` (a child with one always gets its own worktree), `provider`, `model`, `effort`, `command` (the agent's executable path, one line of text), `tag` (`{label, link?}`) and `message`. The server sets `parentId` and never resumes an old conversation; `shellOnly`, `orchestrator` and `parentId` in the body are ignored. If the orchestrator has `maxChildren` and is full, it answers 409 before anything is started.
- When `provider` is sent (`claude`, `codex` or `gemini`), its CLI must be installed (409 with how to install it) and must know `model` and `effort` (400 with the valid ones). If that cannot be told, or `command` is custom, the child is created and the stream carries a `step-warning`. Without `provider` nothing is checked.
- `message` is the child's first [queued message](#messages) (for the `claude`, `codex` and `gemini` providers). If it cannot be queued, the stream carries a `step-warning` and the child is still created.
- `GET /orchestrator/children` lists `{id, label, provider, locationPath, branch, tag, createdAt, session, state, agent, needSince, stalled, deliveredAt, resetsAt, dialog, endReason}`. `state` is `waiting|working|limited|error|blocked_by_dialog|delivered|background|stalled|idle|ended|unknown` ([how it is decided](orchestrator-guide.md#child-states)). `agent` is `none|running|unknown`, from the process probe (`unknown`: the probe failed). `resetsAt`, `dialog` and `endReason` are `null` unless the state is `limited`, `blocked_by_dialog` or `ended`. `needSince` is an ISO time or `null`: since when the child waits or is blocked, or when a stalled child crossed the orchestrator's `idleThresholdMinutes`; `stalled` is `true` only in that last case. `deliveredAt` is an ISO time for a `delivered` child, else `null`. A child whose tmux session is gone is still listed, with `session: "absent"`, so it can be closed.
- `POST /orchestrator/children/:id/close` with optional `{result: {status: completed|failed|cancelled, text: 1..500 chars, link?: http(s) url}}` stops the session and removes the instance, and the worktree only when it is clean (never forced; otherwise the answer carries a `warning`). 409 when the stop cannot be confirmed. The first valid result wins. A concurrent close gets the first answer; a later one answers 200 with `alreadyClosed: true` and the recorded `result` (absent when none was recorded), also after an MI restart, and for a child the person closed (`cancelled`, "Cancelled by user"). After a restart the answer comes from the history, without `warning`: the newest retained record of that child id under this orchestrator. It is 404 if that history has none (expired, deleted or never written), and for an id that was never this orchestrator's child.
- `POST /orchestrator/children/:id/detach` clears `parentId`; the instance and its session stay untouched.
- `POST /orchestrator/children/:id/messages` and `GET /orchestrator/children/:id/messages`: see [Messages](#messages).
- `GET /orchestrator/children/history` lists this orchestrator's closed children, newest first, with the same optional `from`, `to` (local days of the Mac running MI, `YYYY-MM-DD`, `today` or `yesterday`), `repo` and `result` (`completed|failed|cancelled|closed`) filters. A child the person cancelled shows `result: {status: "cancelled", text: "Cancelled by user"}`. Records are kept for `historyRetentionDays`, and are best effort: a failed write or a crash right after a close can lose one.

### Messages

- `POST /orchestrator/children/:id/messages` with `{"text": "..."}` queues a message and answers 201 `{id, status, createdAt, deliveredAt}`. 400 for a text that is empty, not a string, over 4000 bytes, ends in `;`, or holds an escape or NUL character; 409 for a child that is not a `claude`, `codex` or `gemini` agent, or that already has 50 queued. A Codex or Gemini message is `delivered` when a turn starts after the paste.
- Messages are typed into the child's agent one at a time, oldest first, each when the agent is idle. After one, the next waits for the agent to report idle again, or 30 seconds if it reports nothing new.
- `status` is `queued`, `delivered` (the agent reported the prompt after the paste; `deliveredAt` is when), `dropped` (the child was closed or detached, or tmux failed while pasting: check the child, then send it again), `expired` (not delivered within 24 hours; set `MI_CHILD_MESSAGE_EXPIRY_HOURS` on the server to change it, it applies to messages queued afterwards) or `unsubmitted` (typed into the agent, but it reported no prompt within 30 seconds of Enter, which is also what a built-in command such as `/clear` does: check the child before sending it again). MI pastes only while the agent's empty input box is on screen.
- If the text goes in but Enter does not, the message stays `queued`, holds the ones behind it, and later passes send Enter alone, never the text again. It ends `unsubmitted` when the input no longer holds just that text (cleared, sent by hand, or typed or pasted over; opening or closing the child's terminal counts too), when the child is closed or detached, or when the message expires. After an MI restart it waits for the input to read empty, or for the expiry.
- The queue survives an MI restart. A crash in the instant between a paste and its record repeats that message.
- `GET /orchestrator/children/:id/messages` lists `{id, status, createdAt, deliveredAt}`, oldest first, never the text. It also answers for a closed or detached child that has records; finished records are kept 7 days.
- The text is stored in `data/child-messages.json` (readable by your user only) until it is typed into the child or leaves `queued`, and is never logged.

For the person (dashboard session, no orchestrator token): `GET /api/history` (same filters, all records), `GET /api/activity` (created, closed, detached, restarted, cleanup-kept and stalled entries, newest first, bounded), `DELETE /api/history/:recordId?confirm=yes` and `DELETE /api/history?confirm=all`. Deleting only touches the history file, never a live session, and the history of an orchestrator's children keeps its name. `POST /api/instances/:id/detach` detaches any child, the same way the orchestrator's detach does (404 if the instance is not a child).

If MI listens on an address that is not local (`HOST` set to a public address), creating an orchestrator answers 409, because its token routes could not be reached.
