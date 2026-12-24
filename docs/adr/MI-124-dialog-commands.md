# MI-124: /model, /resume, /permissions and /config inside Conversation

Status: accepted. Claude Code 2.1.357. No new setting: the Conversation flags and the `slashCommands`
capability decide who sees it (`claudePanels.ts`).

MI never opens the four menus. Typing one of the names alone opens a panel filled from what Claude
wrote. A row sends one exact line: `/config model=<alias>` or `/resume <session id>`. `/permissions`
and `/config` are read only, with one way to Terminal.

## What was compared

A throwaway `claude` 2.1.357 on a private tmux server, with its own profile, a made-up key and a local
stand-in for the API. Nothing of a person was used and nothing was billed. Docs: code.claude.com,
2026-12-23.

| Command | Choice as an argument | Documented setting | Reading the menu | Taken |
| --- | --- | --- | --- | --- |
| `/model` | `/model sonnet` works, but with a warm prompt cache it opens "Switch model?" | `/config model=sonnet` changes the running session with no dialog, also with a `--model` flag; it saves the default for new sessions | by wording and position, which change by account and version | the setting; checked against the model the status line reports |
| `/resume` | `/resume <id>` opens it with no picker; an unknown id says so and stays | none | rows show a title and an age, no id, and titles repeat | the argument; checked against the session the pane runs |
| `/permissions` | none | rules in settings files, merged over several | tabs that need arrow keys | settings files and the mode on screen, read only |
| `/config` | `/config key=value` for some keys | the same keys, in three different files | 44 rows, search box, one to three Escapes to close | settings files, read only |

## Keys

The only key outside a send is one Escape after a `/resume`, on the question Claude asks before
resuming a long conversation, and only when the panel on screen has exactly one of the known option
sets. Any other screen gets no key and the send ends as not confirmed. `resume-asked` and
`resume-refused` are the only `failed` receipts that come after typing: nothing changed.

Only the watch settles a `/resume` receipt: Claude also writes a refused line in the old transcript.

## Not verified on the real CLI

- The question before resuming needs a subscription to appear. Its option labels come from the docs
  and the binary; its full screen is not known. If it differs, MI presses nothing and it stays open.
- That Escape there leaves everything as it was.

## Residual risks

- A model chosen here is the default for new sessions of that profile, as Claude's own Enter does.
  "This session only" exists only as a key inside the menu.
- Permission rules and settings leave out managed settings, launch flags, rules allowed for a session
  and `.claude.json`. The panels say so.
- Rules are redacted by pattern: a secret of an unknown shape can still show to someone logged in.
- `sessions/*.json` and the title records are internal to the CLI. Without them a row is missing, or a
  conversation open outside MI is listed.
- The resume watch holds the session lock up to about 10 s when nothing is recognized.
- Someone at the terminal can type between the last look and the Escape, as with Stop.
