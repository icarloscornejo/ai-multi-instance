# Orchestrating with `mi`

You are an orchestrator: a session that splits work into child sessions and follows them. `mi` is the only tool you need for that. It talks to MI with the `MI_URL`, `MI_TOKEN` and `MI_INSTANCE_ID` already set in this terminal. It does not run any workflow for you: what to split, when a child is done and what to merge is your call.

This page is the `mi` reference. How to work as an orchestrator is [the playbook](../server/orchestrator-plugin/skills/orchestrator/SKILL.md): a Claude orchestrator has it loaded; any other agent reads it now.

## Rules

1. **One child per task, each in its own worktree.** Create it with `--branch <branch>`: if the branch already exists in the repo (local or on origin, as in a reland) MI checks it out, otherwise it makes the branch from `--base` (default `main`). Either way MI always gives the child its own worktree, even when nobody else is in the repo, so the main checkout never changes branch. Never point two children at the same branch.
2. **Look before you create.** Run `mi child list` first. If a child already covers the task, send it a message (or close it) instead of starting a second.
3. **Give every child a name that is unique in its repo.** `--branch` doubles as the name. Without a branch, pass `--name`. A repo that already has a session named like the folder (this orchestrator included) refuses a second one with the default name.
4. **Hand over the work in `--message`.** It is typed into the child's agent when the agent is idle. Say what to do, where the result goes and how to tell it is done. To say more later, use `mi child send <id> "<text>"`: messages queue and go in one at a time, in order, each when the child is idle. `mi child messages <id>` shows `queued`, `delivered` (submitted to the agent), `dropped`, `expired` (after 24 hours by default) or `unsubmitted` (typed in, but not confirmed as sent: look at the child before sending it again). Never type into a child's terminal yourself.
5. **Close every child with a result.** `mi child close <id> --status completed|failed|cancelled --text "<what happened, up to 500 characters>"`, plus `--link <url>` for a PR or ticket. Closing stops its session and removes it; the worktree goes too, but only if it is clean. Running the close again is safe: `mi` prints `already closed` with the recorded result and exits 0.
6. **Detach, do not close, a child a person wants to keep.** `mi child detach <id>` leaves the session and worktree as they are and makes it a normal instance.

## Commands

```
mi child create --repo <path> [--branch <name> | --name <text>] [--base <branch>]
                [--label <text>] [--link <url>] [--message <text>]
                [--command <executable>] [--provider claude|codex|gemini] [--model <name>] [--effort <level>] [--json]
mi child list [--json]
mi child close <id> [--status completed|failed|cancelled --text <text> [--link <url>]] [--json]
mi child detach <id> [--json]
mi child send <id> <text> [--json]
mi child messages <id> [--json]
mi location add <path> [--json]
```

The owner's command, not the orchestrator's (it needs `MI_PASSWORD`, see [Conductor token](#conductor-token)): `mi conductor token create|list|revoke`.

- `--repo` must be one of the folders MI has configured as a location.
- `location add` registers an existing folder that has a git repository as a location. It only adds: it cannot remove or edit locations, and adding one that is already there changes nothing.
- `--label` and `--link` put a tag on the child, usually the ticket key and its URL.
- `--command` is an executable path, not a flag string: for example a wrapper script that sets env vars and execs the agent. The flags MI adds (`--model`, `--effort`, ...) are passed through to it. `--model` and `--effort` pick the child's model and effort.
- `--provider` picks the agent: `claude` (the default), `codex` or `gemini` (the `agy` CLI; model names are the ids of `agy models`). With it, MI checks that the agent is installed and knows the model and effort, and refuses before anything is created (a custom `--command` is not checked). Codex must be enabled in Settings, and needs a version with `--no-daemon` (0.178.0 has it). All three take `--message` and `mi child send`, report the states below and resume their own conversation. Trust a repo once in `agy` too before creating Gemini children in it.
- **Trust a repo once** before creating Codex children in it: open `codex` there and accept. Until then a child reports `blocked_by_dialog` and its message waits; MI never answers that dialog. Trusting the repo covers its worktrees.
- With `--json`, stdout is only the JSON result (for `create`, the new instance; for `close`, the answer with its `warning` if any). Progress and warnings always go to stderr. Without `--json`, stdout is one short line.
- `list` shows `STATE` (see [Child states](#child-states)), `STALLED` (`yes` for a stalled child), `DELIVERED` (when it delivered) and `SESSION` (`absent` means tmux lost it; close it).

## Child states

A child is in the first of these that applies:

| State | Meaning |
|---|---|
| `waiting` | Asks for a permission or an answer. |
| `working` | In a turn. |
| `limited` | The last turn stopped on a usage limit; `resetsAt` when Claude said it. |
| `error` | The last turn stopped on another API error. |
| `blocked_by_dialog` | A dialog no hook reports is on screen (folder trust, onboarding); `dialog` has its first line. |
| `delivered` | The current turn left a delivery marker. It stays through a turn that a background command's notice starts. |
| `background` | Idle, with a subagent or background shell still running. The agent's footer is read only when the hooks count none. |
| `stalled` | Idle for longer than your idle threshold, counted from when background work was last seen. |
| `idle` | Idle, under the threshold. |

`ended` means the session exited (`endReason`). `unknown` means there is no report to go by; `agent` says whether one runs (`none|running|unknown`). `delivered` and `background` children are not in "Needs you".

The delivery marker is a whole line `DONE <KEY> <commit sha>` (for example `DONE MI-67 1a2b3c4`), either in the agent's last message or as the **last** line of `.doer/tickets/*/to-orchestrator.md` in the child's folder (the file is not read when two children share a folder). A new message clears it; a background command's notice does not. To change the line or the file, write `{"marker": "<regex>", "files": "<relative path, * allowed>"}` to `delivery.json` in `~/Library/Application Support/ai-multi-instance/`; the marker's last two words must still be the key and the sha.

## Conductor token

A program of yours that runs outside this terminal (a LaunchAgent) needs its own token. It can manage your children, read their state and add locations ([details](orchestrator-api.md#conductor-token)). Guard it like a password: creating a child takes a `command` and a first message, so whoever holds the token can run code as your user on this machine.

- It belongs to MI, not to this orchestrator: it keeps working if this session is closed or deleted, and its children show under its name. Only the person creates it, with the dashboard password in `MI_PASSWORD`, straight into a private file outside any repository so it never shows in a conversation: `(umask 077; mi conductor token create <name> > <file>.new && mv <file>.new <file>)`. A name that exists is refused; `mi conductor token revoke <name>` removes it first.
- That program runs `mi` (by its path, `server/scripts/shims/mi`) with `MI_CONDUCTOR_TOKEN` set from the file. Do not give it `MI_TOKEN`, which wins over it.
- `mi` calls `http://127.0.0.1:3001/api` unless `MI_URL` says otherwise: set it if MI runs on another host or port.

## Errors

Exit code 2 is a mistake in the command (nothing was sent), 1 is anything else, with a line starting `mi:`.

| Message | What to do |
|---|---|
| `conflict: ... its limit` | This orchestrator is at its child cap. Close or detach one, or wait. |
| `An instance named ... already running here` (with or without `conflict:` in front, or inside `Could not create the instance:`) | Pick another `--branch` or `--name`. |
| `conflict: Configure locations first.` or `Location ... is not configured` | `--repo` is not one of MI's configured folders. Run `mi location add <path>` (an existing folder with a git repo), then create again. |
| `not found: ... orchestrator no longer exists` | This orchestrator was deleted. Stop. |
| `conflict:` on `close` | The session could not be confirmed stopped. Run the close again. |
| `not authorized` | The token is wrong, revoked or replaced, this orchestrator was deleted, or a conductor token was used on a route it does not open. Do not retry; tell the person. |
| `kept worktree: ...` (after `closed`) | The child is closed but its worktree has uncommitted work and was left in place. Tell the person; do not delete it yourself. |
| `no confirmation from MI` | The connection dropped while creating. The child may exist: run `mi child list` before creating again. |
| `timed out` | The close or detach may have gone through; check `mi child list`. |

Never print or store `MI_TOKEN`.
