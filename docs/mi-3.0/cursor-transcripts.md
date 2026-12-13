# MI 3.0: Cursor Agent transcripts (MI-99)

Follows [transcript-inventory.md](transcript-inventory.md). Cursor Agent 2026.07.16-899851b.

## Decision

**Terminal only. No Cursor adapter.**

This rests on unverified behaviour, not on a proven limit of Cursor's format: the interactive CLI
could not be used at all, so nothing about a running session could be checked.

In the code nothing changes: MI resolves a Cursor instance with a session id and no transcript, and
there is no Cursor adapter, so the conversation registry (not wired into the server yet) answers
`unsupported` for it. The launcher and the statusline stay as they are.

## The blocker

The interactive CLI shows `Press any key to log in...`, while `cursor-agent status` prints
`Login successful!` followed by `Logged in (unable to fetch user details)`. So `status` does not show
that a session can start. A likely cause is a stale token; that was not confirmed. Seen on 2026-12-13.
MI-74, on the same version, got `Authentication required` as the answer to a prompt; here the CLI
stops at the login screen before a prompt can be typed. The fixtures manifest's reason "cli is not logged in" means this:
the interactive session is not authenticated.

To reproduce, without logging in (do not press a key on the login screen):

```sh
cursor-agent status
chat_id=$(cd <cwd> && cursor-agent create-chat)   # creates a new chat
cd <cwd> && cursor-agent --resume "$chat_id"      # shows the login screen
```

No `--print` agent was used to stand in for a live process.

## From instance to transcript

**The live one to one mapping is unproven.** What is and is not known:

| Step | Evidence |
|---|---|
| `cursor-session-launcher.mjs` gets a chat id from `create-chat` and writes it as `sessionId` to `~/Library/Application Support/ai-multi-instance/<instanceId>.json` before opening the CLI | seen live |
| The CLI is then opened with `--resume <chat-id>` | code, and the login screen seen live |
| `dashboard-cursor-statusline.mjs` overwrites `sessionId` with the `session_id` of the CLI's payload | code only. The statusline never reported, so whether that value equals the launcher's chat id is **not observed** |
| A chat's transcript is `~/.cursor/projects/<slug>/agent-transcripts/<chat-id>/<chat-id>.jsonl` | files only: all 8 transcripts on disk are in a folder named after their file, and each id also has a folder under `~/.cursor/chats/` |
| A chat's store is `~/.cursor/chats/<md5 of cwd>/<chat-id>/` | files only: true for the 4 chats whose `meta.json` records a `cwd` |

- `<slug>` looks like the working directory with separators turned into `-`; long ones are shortened
  and end in a hash. The exact rule is unknown, so look the chat id up across all slugs.
- A chat id in the snapshot does not mean a transcript exists: the chats created in the trial left no
  chat or transcript file under `~/.cursor`.

To look for a transcript, with the chat id from the instance's snapshot:

```sh
ls ~/.cursor/projects/*/agent-transcripts/<chat-id>/<chat-id>.jsonl
```

## What the existing files hold

From the 8 JSONL files on disk (216 records). `store.db` was not examined. Whether these files came
from interactive or print sessions, and from which version, is unknown.

- A message record is `{role, message: {content: [...]}}`, with `role` `user` or `assistant`.
- Content blocks are `text` (`{type, text}`) and, from the assistant, `tool_use`
  (`{type, name, input}`). The `tool_use` blocks carry no id.
- A `{type: "turn_ended", status}` record closes each file. The only `status` seen is `success`.
- The user's text comes wrapped in `<timestamp>` and `<user_query>` tags.
- Not seen in these files: tool results, record ids, a time field on a record, errors.

The conversation contract needs a `timestamp` and a stable `eventId` on every event, and a `callId`
on every tool call. If the above holds for live sessions, an adapter would have to derive them.

## Fixtures not produced

| Scenario | Why |
|---|---|
| Messages, tools, errors, turn completion, resume, interrupt, clear, two chats in one folder, in interactive mode | no interactive session could be started |

The files already on disk are the owner's real conversations, so none of their content was copied into
the repository. The manifest entries stay `notProduced`.

## How to reopen

1. With the owner's approval, since it changes the stored Cursor credentials: `cursor-agent login`.
2. Start a Cursor instance from MI. Take the launcher's chat id from the CLI process's
   `--resume <chat-id>` argument (`ps`), not from the snapshot: the statusline overwrites the snapshot,
   so reading it there would compare the statusline's value with itself. Send a first message.
3. Capture the statusline payload and check that it carries a `session_id` equal to that argument. The
   snapshot alone does not show it: without a `session_id` in the payload the statusline keeps the
   launcher's value. Then check that the id matches exactly one `agent-transcripts/<chat-id>/` folder.
4. Run two Cursor instances in one folder and check each id finds only its own file.
5. Record the fixtures above, then look for tool results (JSONL or `store.db`) and decide between
   read only and read and write.
