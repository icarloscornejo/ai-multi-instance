# MI 3.0: transcript inventory (MI-74, AC1, AC2, AC5)

What each agent CLI writes to disk, when it writes it, and how much of it MI can rely on. Send
readiness and hooks are in [send-readiness.md](send-readiness.md).

## Method and limits

- Live trials: Claude Code 2.1.346 (model haiku, one profile, `~/.claude-me`), Codex CLI 0.172.0
  (`gpt-6-luna`, `~/.codex`), on a private tmux server in throwaway folders. Codex ran with
  `--disable hooks --disable plugins`; Claude with only the trial's own hooks.
- Cursor Agent 2026.07.16-899851b could not be trialed: every prompt answers `Authentication
  required`, inside and outside the isolation, although `cursor-agent status` reports a login.
  Logging in would have changed the user's config. Its rows come from the structure of files already
  on disk and are marked "files only".
- Other Claude profiles (`.claude`, `.claude-in`, `.claude-seccondo`) and older Codex rollouts were
  scanned for record types, key names and versions only, never message content.
- "Not trialed" means nothing is claimed.

## Local versions

| Provider | Trialed | Versions found in local transcripts |
|---|---|---|
| Claude | 2.1.346 | `.claude` 2.1.322 to 2.1.336, `.claude-in` 2.1.284 to 2.1.341, `.claude-me` 2.1.302 to 2.1.346, `.claude-seccondo` 2.1.337 to 2.1.340 |
| Codex | 0.172.0 | 0.42.0 to 0.172.0 |
| Cursor | 2026.07.16-899851b (not logged in) | the files carry no version |

## Matrix

| | Claude Code | Codex CLI | Cursor Agent (files only) |
|---|---|---|---|
| Location | `<config dir>/projects/<cwd slug>/<sessionId>.jsonl`; the config dir is the profile | `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl` | `~/.cursor/chats/<hash>/<chatId>/` (`meta.json`, `prompt_history.json`, SQLite `store.db`) and `~/.cursor/projects/<slug>/agent-transcripts/<id>/<id>.jsonl` |
| Format | JSONL, one record per line, `type` plus `message` | JSONL, `{timestamp, type, payload}`; `history_mode` is `legacy` or `paginated` | JSONL with `role`, `message`, and a `turn_ended` record with `status`; `store.db` has `blobs` and `meta` tables |
| File appears | at the first message | at the first turn, not at launch | unknown |
| Session id | `sessionId`; hooks and MI's state file carry it | `session_meta.payload.id` | folder name (chat id) |
| Record ids | `uuid`, `parentUuid`, `promptId`, `requestId`, `message.id`, `tool_use.id` | `turn_id`, `call_id`, message and item ids | none seen in the JSONL keys |
| User message | `user` record with string content; a long paste is wrapped in `<pasted_content id="..">` | `response_item` message `role:user` and `event_msg` `item_completed` `UserMessage` (paginated); injected instructions are also `role:user` | `role: user` |
| Assistant message | `assistant` records, one per content block, sharing `message.id` | `response_item` message with `phase` `commentary` or `final_answer` | `role: assistant` |
| Tool call and result | `tool_use` block; `tool_result` in a `user` record, `is_error` on failure | `custom_tool_call` / `function_call` and their `_output`; `item_completed` `CommandExecution` with `status` | `tool_use` blocks (`name`, `input`, no id); no results seen in 8 JSONL files, `store.db` not examined ([MI-99](cursor-transcripts.md)) |
| Turn status | `system` `stop_hook_summary` and `turn_duration` at the end | `task_started`, then `task_complete` or `turn_aborted` | `turn_ended` |
| Interrupt | before any output: no marker at all. At a permission prompt: `toolDenialKind: user-rejected` and a `[Request interrupted by user for tool use]` text | `turn_aborted` with `reason: interrupted` | unknown |
| Approvals | no record for the prompt itself; only the outcome: `permissionDecision` on the `tool_result` record (terminal) or a `hook_permission_decision` attachment (hook, allow or deny with no scope) | no record; a pending call may be running or waiting | unknown |
| Questions | `AskUserQuestion` `tool_use`, answer in its `tool_result` (`toolUseResult.questions` and `.answers`) | `request_user_input` call (read by MI's code, not trialed) | unknown |
| Attachments | `attachment` record (`type: file`) for `@file` | not trialed | not trialed |
| Messages sent mid-turn | `queue-operation` enqueue, then `dequeue` (new `user` record after the turn) or `remove` plus a `queued_command` attachment (no `user` record) | injected into the running turn | unknown |
| Resume | same id, same file, appended | same id, same file, appended | unknown |
| New conversation | `/clear`: new id and file, first record `derived-from` names the old id | `/new`: new id and file, nothing links it to the old one | unknown |
| Same folder, two processes | two files; each process knows its id through its hook | two files; nothing in them says which process wrote which | unknown |
| Subagents | `<sessionId>/subagents/agent-<id>.jsonl` and `.meta.json`; the main file has the `Agent` call and a `<task-notification>` user record | not trialed | not trialed |

## Live while a turn runs, or only at its end

- **Claude:** the user record lands when the turn starts. Assistant records appear whole, with no
  token streaming. A tool call was visible while its command ran (seen in one trial, 3 s before its
  result). In the approval trial the pending `tool_use` was **not** on disk while the prompt was open
  (seen once). `turn_duration` marks the end.
- **Not observed, either CLI:** when question, attachment and subagent records are written relative
  to the turn.
- **Codex:** `task_started` and the user message open the turn; commentary, tool calls and outputs are
  appended as records with their own times; `task_complete` or `turn_aborted` close it. This reading
  comes from record order and MI's `codexState.ts`; live polling of the rollout was not run.
- **Cursor:** unknown.

A conversation view cannot show partial assistant text from either trialed transcript.

## Stable and unstable formats, and fallbacks

None of the three on-disk formats was found published as a contract. Treat all of them as internal.

| Provider | Documented surface | Internal | Fallback when parsing fails |
|---|---|---|---|
| Claude | hooks (payload gives `session_id`, `transcript_path`, `tool_name`, `tool_input`); `--output-format stream-json` in print mode | the JSONL records | show the terminal; keep state from hooks |
| Codex | `app-server` (marked experimental by `codex --help`) and `exec --json` | the rollout, which already changed shape (`legacy` and `paginated`) | show the terminal; report state as unknown |
| Cursor | `--output-format stream-json` in print mode | JSONL and `store.db` | terminal only |

The print-mode and app-server surfaces drive their own sessions; they do not observe a TUI already
running in a pane. That was not trialed.

Parser rules that follow from the trials:

- Ignore unknown record types and keys. Claude profiles add types over time (`api-request*`,
  `atis-latch`, `session-owner`, and others).
- Drop `api-request*` records, injected instructions and system prompts before showing or storing
  anything: they hold far more than the conversation.
- Never treat "no record" as "not running".
- Claude records written after `/clear` carry `sessionId` (the new id) and `session_id` (still the old
  one). Use `sessionId`.

## Minimum versions proposed (AC5)

Only one version per CLI was trialed, so anything below it rests on file structure alone.

| Capability | Claude | Codex | Cursor |
|---|---|---|---|
| Read a conversation | 2.1.284 (oldest local; `user`, `assistant`, `attachment` present; shapes not checked per version) | 0.147.0 (oldest local with `item_completed`) | undetermined |
| Session state | 2.1.346 (hooks trialed) | 0.120.0 (oldest local with `task_started` and `task_complete`; 0.98.0 lacks them) | undetermined |
| Send into the pane | 2.1.346 | 0.172.0 | undetermined, keep off |
| Answer approvals and questions by hook | 2.1.346 | not trialed (hooks were disabled) | undetermined |

Recommendation for owner question 3: require **Claude Code 2.1.346** and **Codex 0.172.0** for the
conversation view with sending, and ship Cursor as terminal only until it is trialed. Codex offered
0.177.3 during the trials; it was not installed or tested.

## Fixtures (AC2)

`server/src/fixtures/conversation/<provider>/<scenario>.jsonl`, listed in `manifest.json`, guarded by
`server/src/conversationFixtures.test.ts`: only known keys, protocol words, the trial's own `mi74`
text, fake ids and one synthetic day. Everything else is `<redacted>`.

- Claude and Codex: normal, multiline, tools, error, interrupt, resume, clear, same-cwd (two files).
- Cursor: all scenarios are `notProduced: "cli is not logged in"`.
- They are trimmed excerpts: bookkeeping records and injected context are removed, so they are not
  complete transcripts.
- The Codex `error` fixture is the turn with one succeeding and one failing command; `tools` is the
  approval trial.
- The Codex rollout records no resume marker: `codex/resume.jsonl` holds the turn before a quit and
  the first turn after `codex resume`, known to be so from the trial, not from the file.
- No fixture holds the `<pasted_content>` wrapper.
