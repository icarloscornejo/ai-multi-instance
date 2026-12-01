# Nightly dream

`scripts/dream.sh` reads one day of dashboard sessions and writes a short counts-only report. It is the first half of a job that will later turn repeated findings into proposals on a `dream/YYYY-MM-DD` branch; this half never touches git history.

## What it reads

- `data/instances.json`: the folders of the dashboard's instances, its configured locations, and the worktree folders remembered in `sessionsByKey`.
- The Claude transcripts of those folders for the day, from `$CLAUDE_CONFIG_DIR/projects` (default `~/.claude/projects`). Point `CLAUDE_CONFIG_DIR` at the profile you want read and nothing else is opened.
- `data/server.log` and `data/server-dev.log`, only to count `ERROR` lines of the day.

The day is the local calendar day. A transcript that spans midnight counts on both nights.

## What it does

1. Builds a short digest per transcript on this machine: the lines the user typed, which tools returned errors, and whether a `git revert`, `reset --hard`, `checkout --`, `restore` or `stash drop` ran. Tool output and subagent turns are left out.
2. Runs one `claude -p` per transcript on a cheap model (default `haiku`, effort `low`), with no tools at all, so no shell and no network tool, from an empty temp folder with a minimal environment. The model can only answer with categories from a fixed list; the script ignores everything else.
3. Writes `data/dreams/YYYY-MM-DD.md` with counts only (what was read, replies kept and dropped, calls, cost). Rejected model output goes to `data/dreams/quarantine.txt`, which stays on this machine.

Nothing a model wrote is ever copied into a file that could be committed: only fixed labels and numbers are rendered, and every line is checked against a strict template first.

## Usage

```
scripts/dream.sh [--date YYYY-MM-DD] [--dry-run] [--max-calls N] [--analyzer-model M] [--effort E]
```

The date defaults to yesterday. `--dry-run` prints how many transcripts it would read and makes no call and no write. `--max-calls` (default 12, at least 2) caps the model calls; transcripts beyond the cap are counted as skipped. A run for a date that already has a report exits without calling the model. Path flags (`--repo`, `--data-dir`, `--projects-dir`) are relative to the checkout root, so use absolute paths.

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
