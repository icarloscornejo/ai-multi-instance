# Nightly dream

`scripts/dream.sh` reads one day of dashboard sessions, writes a short counts-only report, and proposes what to learn from the day on a branch named `dream/YYYY-MM-DD`. It never touches `main`, the checked-out branch, the index or the working tree: you accept the branch or drop it.

## What it reads

- `data/instances.json`: the folders of the dashboard's instances, its configured locations, and the worktree folders remembered in `sessionsByKey`.
- The Claude transcripts of those folders for the day, from `$CLAUDE_CONFIG_DIR/projects` (default `~/.claude/projects`). Point `CLAUDE_CONFIG_DIR` at the profile you want read and nothing else is opened.
- `data/server.log` and `data/server-dev.log`, only to count `ERROR` lines of the day.

The day is the local calendar day. A transcript that spans midnight counts on both nights.

## What it does

1. Builds a short digest per transcript on this machine: the lines the user typed, which tools returned errors, and whether a `git revert`, `reset --hard`, `checkout --`, `restore` or `stash drop` ran. Tool output and subagent turns are left out.
2. Runs one `claude -p` per transcript on a cheap model (default `haiku`, effort `low`), with no tools at all, so no shell and no network tool, from an empty temp folder with a minimal environment. The model can only answer with categories from a fixed list; the script ignores everything else.
3. Runs one organizer call (default `sonnet`) that sees only category counts and the previous table. It can mark a category `conflict` and pick which kind of proposal fits (a test, a mechanical check, or a REVIEW.md line). The script, not the model, adds the counts and decides who qualifies: a category seen in 2 or more sessions, or with any real revert.
4. Writes `data/dreams/YYYY-MM-DD.md` with counts only (what was read, replies kept and dropped, calls, cost). Rejected model output goes to `data/dreams/quarantine.txt`, which stays on this machine.
5. Creates the branch `dream/YYYY-MM-DD` from `main` (or `origin/main` when there is no local `main`) with one commit that adds or updates `dream/learnings.md`, `dream/proposals.md` and `dream/report-YYYY-MM-DD.md`. Nothing is deleted: a line whose counts changed moves under `## Superseded <date>`, and `CONFLICT` marks what the organizer could not decide.

Nothing a model wrote is ever copied into a file that could be committed: only fixed labels and numbers are rendered, and every line is checked against a strict template first. Lines in an existing table that do not match the templates are not republished; they go to the quarantine.

## Merging

Each night is built on `main`, not on the previous night's branch. Merge the latest `dream/*` branch (merge commit or fast-forward) or drop it before the next night; never merge two of them, they edit the same files. A night already merged into `main` is recognised by its `report-YYYY-MM-DD.md` and is not counted again; a night that was not merged is simply not carried over.

## Usage

```
scripts/dream.sh [--date YYYY-MM-DD] [--dry-run] [--max-calls N] [--analyzer-model M] [--organizer-model M] [--effort E]
```

The date defaults to yesterday. `--dry-run` prints how many transcripts it would read and makes no call and no write. `--max-calls` (default 12, at least 2) caps the model calls, the last one being the organizer; transcripts beyond the cap are counted as skipped. A date that already has a `dream/<date>` branch, or is already in `main`, exits without calling the model. A second run at the same time exits with an error: one lock per repository. Path flags (`--repo`, `--data-dir`, `--projects-dir`) are relative to the checkout root, so use absolute paths.

The report and quarantine live under `data/dreams/`, which must be ignored by git (the script refuses otherwise). That is the only thing it writes in the working tree.

## Limits

- The job refuses to run if Claude managed settings exist under `/Library/Application Support/ClaudeCode`, because managed hooks could see the digest. Other managed policy (profiles, remote settings) cannot be checked from a script: run it on a personal profile of a machine without managed policy.
- The CLI still talks to the inference service; "no network" means the model has no tool to use one.
- A folder name in the projects directory does not say which folder it came from (`/a/b-c` and `/a-b/c` encode alike), so two such locations share one folder. The digest only goes to the local model, never to git.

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
  </dict>
  <key>StartCalendarInterval</key>
  <dict><key>Hour</key><integer>2</integer><key>Minute</key><integer>0</integer></dict>
  <key>StandardOutPath</key><string>/absolute/path/to/checkout/data/dream.log</string>
  <key>StandardErrorPath</key><string>/absolute/path/to/checkout/data/dream.log</string>
</dict>
</plist>
```
