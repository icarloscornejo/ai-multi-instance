# Nightly dream

`scripts/dream.sh` reads one day of dashboard sessions, lists the concrete snags it saw, proposes exact changes that would prevent them, and hands them to `drvr intake`, which files the tickets. It creates no branch and never touches the checked-out branch, the index or the working tree.

## What it reads

- `data/instances.json`: the folders of the dashboard's instances, its configured locations, and the worktree folders remembered in `sessionsByKey`.
- The Claude transcripts of those folders for the day, from `$CLAUDE_CONFIG_DIR/projects` (default `~/.claude/projects`). Point `CLAUDE_CONFIG_DIR` at the profile you want read and nothing else is opened.
- `data/server.log` and `data/server-dev.log`, only to count `ERROR` lines of the day.

The day is the local calendar day. A transcript that spans midnight counts on both nights.

Transcripts are read line by line, so their size does not matter. One that cannot be read (deleted meanwhile, no permission) is skipped, and the log says how many were.

## What it does

1. Builds a short digest per transcript on this machine: the lines typed to the agent, each failed tool call with a short piece of its error, and whether a `git revert`, `reset --hard`, `checkout --`, `restore` or `stash drop` ran. Successful tool output and subagent turns are left out, and tokens, passwords, emails and home folder names are redacted.
2. Runs one `claude -p` per transcript on a cheap model (default `haiku`, effort `low`), with no tools at all, so no shell and no network tool, from an empty temp folder with a minimal environment. It answers with up to 3 snags: category, what happened and a short quote. A snag is kept only if the quote really is in that session.
3. Runs one organizer call (default `sonnet`) with the snags of this repository's sessions and the repository's file list. It answers with up to 5 proposals: a file and the exact text to add. The script keeps only what applies as is: text to append to a Markdown file, or a complete new test file, in a folder that exists, never twice.
4. Writes `data/dreams/YYYY-MM-DD.md`: the counts, the proposed texts as written, every snag of the night, and `No applicable finding tonight: nothing sent to intake.` when that is the case. Rejected model output goes to `data/dreams/quarantine.txt`.
5. Only when at least one proposal survives, writes `data/dreams/YYYY-MM-DD.jsonl`, one finding per line, and runs `drvr intake` on it. Proposals are not applied for you: each one becomes a ticket.

## Findings

Each line carries `project` (`MI`), `repo` (`claude-multi-instance`), `kind` (`tooling`), `title`, `context`, `evidence`, `source`, `acceptance_criteria` and `fingerprint`. The fingerprint comes from the category, the file and the proposed text, so the same change found another night comments on its ticket instead of opening a second one. Whether a ticket waits for approval is decided by drvr's own config, from the kind.

A night whose intake succeeded is marked by `data/dreams/YYYY-MM-DD.sent`. When intake fails, the `.jsonl` stays and the script exits with an error. The next night's run, or a run of that date, sends the file again with no model call. drvr's own output goes to the log.

## What can reach a ticket

Quotes and proposals are sent only for sessions of the repository the dream runs on: the checkout, its worktrees, and folders named `<main checkout>-<something>`. Snags from every other project stay in the local report. Redaction is a list of patterns, not a guarantee.

The transcripts come from one Claude profile. If this repository is worked on under another one, point `CLAUDE_CONFIG_DIR` at that profile or no finding will ever appear.

## Usage

```
scripts/dream.sh [--date YYYY-MM-DD] [--dry-run] [--max-calls N] [--analyzer-model M] [--organizer-model M] [--effort E] [--drvr-bin PATH]
```

`drvr` must be on `PATH`, or named by `--drvr-bin` or `DRVR_BIN`. It reads its own config and ticket credentials from the environment of the dream, so a scheduled job has to carry them.

The date defaults to yesterday. `--dry-run` prints how many transcripts it would read and makes no call and no write. `--max-calls` (default 12, at least 2) caps the model calls, the last one being the organizer; transcripts beyond the cap are counted as skipped. A date already sent exits without calling the model. A second run at the same time exits with an error: one lock per repository. Path flags (`--repo`, `--data-dir`, `--projects-dir`) are relative to the checkout root, so use absolute paths.

The report, the findings and the quarantine live under `data/dreams/`, which must be ignored by git (the script refuses otherwise). That is the only thing it writes in the working tree.

## Limits

- The job refuses to run if Claude managed settings exist under `/Library/Application Support/ClaudeCode`, because managed hooks could see the digest. Other managed policy (profiles, remote settings) cannot be checked from a script: run it on a personal profile of a machine without managed policy.
- The CLI still talks to the inference service; "no network" means the model has no tool to use one.
- A folder name in the projects directory does not say which folder it came from (`/a/b-c` and `/a-b/c` encode alike), so two such locations share one folder. Such a folder counts as this repository only if every location that encodes to it does.

## Scheduling (not installed)

Example launchd job for 02:00 each night. Adjust the paths, then `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.example.dream.plist`.

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.example.dream</string>
  <key>ProgramArguments</key>
  <array>
    <string>/absolute/path/to/checkout/scripts/dream.sh</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/Users/you/.local/bin</string>
    <key>CLAUDE_CONFIG_DIR</key><string>/Users/you/.claude</string>
    <key>DRVR_BIN</key><string>/absolute/path/to/drvr/bin/drvr</string>
    <!-- the drvr config that knows project MI -->
    <key>DRVR_CONFIG</key><string>/Users/you/.config/drvr/your-instance.json</string>
  </dict>
  <key>StartCalendarInterval</key>
  <dict><key>Hour</key><integer>2</integer><key>Minute</key><integer>0</integer></dict>
  <key>StandardOutPath</key><string>/absolute/path/to/checkout/data/dream.log</string>
  <key>StandardErrorPath</key><string>/absolute/path/to/checkout/data/dream.log</string>
</dict>
</plist>
```
