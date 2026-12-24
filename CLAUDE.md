## Editing existing files

Change existing files only with the Edit tool. Never write to them from Bash, including inline interpreters (`python -c`, `python - <<EOF`, `node -e`), heredocs, redirections or in-place flags such as `sed -i`. A PreToolUse hook ("Regla 7") blocks these writes. Do not retry with another shell variant; switch to Edit.
