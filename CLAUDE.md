## Editing existing files

Change existing files only with the Edit tool. Never write to them from Bash, including inline interpreters (`python -c`, `python - <<EOF`, `node -e`), heredocs, redirections or in-place flags such as `sed -i`. A PreToolUse hook ("Regla 7") blocks these writes. Do not retry with another shell variant; switch to Edit.

## Pushing

Always name the remote and branch explicitly: `git push <remote> <branch>`. A PreToolUse hook denies a push whose destination it cannot read, such as a bare `git push`.

## Punctuation in published text

Do not use the em-dash character (U+2014) in code, commit messages, PR text or any published content. Use a comma, colon, parentheses or a plain hyphen instead. Check the commit message before running `git commit`, because a hook blocks it otherwise.

## Before asking a question

Read the notes already provided for the task (earlier notes, handoffs and related docs under `docs/`) and check whether they answer it. Ask only if they do not.

## Gate runs killed for low memory

A gate run can be killed for low memory and show exit code 1 before it finishes. This is not a test failure. Check the output to confirm the cause was memory, then wait 5 minutes before running the gate again. Do not change code or tests in response to a run that was killed this way.
