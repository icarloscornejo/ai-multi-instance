# Orchestrator token

An instance created with an `orchestrator` object (`POST /api/instances`, body `{"orchestrator": {"config": {...}}}`) is an orchestrator. It is marked only at creation and never later. The config keys are `maxChildren` (1 to 100, optional), `idleThresholdMinutes` (1 to 1440, default 10), `historyRetentionDays` (1 to 365, default 30) and `jiraProjects` (optional); missing keys take the defaults. A shell-only instance cannot be an orchestrator.

## The token

- 32 random bytes, hex encoded. Only its sha256 is stored, in the instance record as `tokenHash`. The hash is never returned by `GET /api/instances`, `PATCH /api/instances/:id`, `PUT /api/instances/order` or the creation stream.
- The token reaches the orchestrator's agent as three environment variables of its terminal: `MI_URL` (the API base, `http://127.0.0.1:<port>/api`), `MI_TOKEN` and `MI_INSTANCE_ID`. The launch script exports them in the pane shell and removes them from the tmux environment. They are never logged and never written to a repository.
- The token is only available in the session that was launched with it. If tmux loses that session and an attach recreates it, the new session has no token (only the hash is kept). Create the orchestrator again in that case.
- Deleting the orchestrator removes its record, so the token stops working. Its children are detached: they stay as normal instances with their session and worktree untouched.

## Authentication

`Authorization: Bearer <MI_TOKEN>` is accepted only on `/api/orchestrator/children*`, and only from local requests (a request that came through the public tunnel gets 403). Every other route still needs the password session, and a token never opens them. A missing or wrong token on those paths gets 401, even when the request also carries a password session.

## Child routes

All under `/api/orchestrator/children`, all with the bearer token.

- `POST /orchestrator/children` creates a child with the same flow as `POST /api/instances` (NDJSON progress stream). Accepted body keys: `locationPath`, `label`, `branchAction`, `provider`, `model`, `effort`, `tag` (`{label, link?}`) and `message`. The server sets `parentId` and never resumes an old conversation; `shellOnly`, `command`, `orchestrator` and `parentId` in the body are ignored. If the orchestrator has `maxChildren` and is full, it answers 409 before anything is started.
- `message` is typed into the child's agent once, when the agent is idle (only for the `claude` provider, the only one that reports an idle state). If it is not idle within 90 seconds the message is dropped.

If MI listens on an address that is not local (`HOST` set to a public address), creating an orchestrator answers 409, because its token routes could not be reached.
