# MI-123: commands from Conversation

Status: accepted. Claude Code 2.1.357 (2.1.347 or later to run any). No new setting: the Conversation
flags and the `slashCommands` capability decide who sees them.

## Where the list comes from

| Source | Gives | Lacks |
| --- | --- | --- |
| A list in MI (`slashCommands.ts`) | the CLI's built-ins and the two bundled reviews | built-ins of other CLI versions |
| `commands/**/*.md` and `skills/*/SKILL.md` of the profile, the project and each enabled plugin | the person's, the project's and the plugins' commands, also before the first turn | whether this process loaded them |
| The transcript's `skill_listing` record of this process | what the session loaded | written with the first turn; no commands with `disable-model-invocation`; not what the person can type |

It cannot be known: which bundled skills the person may type, the typable name of a synced skill, and
custom plugin paths, managed settings, `--plugin-dir` and added folders. Those show as Terminal only
once a listing names them, or not at all.

## Which run, and by which signal

The CLI completes a pasted prefix into another command on Enter (`/clea` ran `/clear`), so MI types
only an exact name it knows the session has. In this order:

1. `!` lines, `exit`, `quit`, `:q`, `:q!`, `:wq`, `:wq!`, `/exit` and `/quit`: refused.
2. Built-ins: `/clear`, `/compact` and `/context` run. `/model`, `/resume`, `/permissions` and
   `/config` open a panel in the tab ([MI-124](MI-124-dialog-commands.md)). Every other one is
   Terminal only. `/cost` is one of them: it opens a panel and writes nothing.
3. `/code-review`, `/security-review`, and a name with a command or skill file, not
   `user-invocable: false`, that the process has: its listing names it, or the file is older than the
   process (only while there is no listing, or for `disable-model-invocation: true`).
4. Anything else is Terminal only.

The server decides again on every send, after the identity and version checks and before the state.
`GET /instances/:id/conversation/commands` gives the list to the web.

## After typing one

A local command starts no turn. The next message waits for a newer idle, the command's output record
or 30 s. An open `/compact` is stricter: only its output, or 10 minutes, releases it. `/clear` ends the
held messages when it is typed and closes the old conversation until its session is seen again; its
receipt is confirmed when the pane moves to another conversation of the same process. The web carries
what was written meanwhile to the new conversation as a draft.

## Residual risks

- A restart of MI forgets the open `/compact`, the closed conversation and the last paste.
- A `/compact` that writes no output (cancelled) holds sends for 10 minutes. One longer than that lets
  the next message into Claude's own queue.
- Only the first 1 MiB and the last 256 KiB of the transcript are read for the listing. One in between
  (a long resumed session after a restart of MI) is not seen, and old files are then judged by age.
- A plugin turned off by managed settings or a launch flag can still count as loaded before the first
  listing, and after it for its `disable-model-invocation: true` commands.
- A held command whose name leaves the list ends the messages behind it.
- Child messages and PR events keep their own 30 s settle and can type during a `/compact`.
- A later CLI could make one of the three built-ins open a dialog: the input box hides, so nothing
  more is typed.
