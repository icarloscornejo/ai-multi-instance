#!/bin/bash
# Second PermissionRequest hook (see server/src/providers.ts and shims/claude): publishes the
# request for MI and waits for the person's answer. Claude's own dialog stays usable meanwhile.
# Only a decision MI wrote for this very invocation is printed; anything else, silence and a
# timeout included, leaves the request to the terminal. Always exits 0.
exec 2>/dev/null
set -f
umask 077

input=$(cat)
[ -n "$input" ] || exit 0
command -v jq >/dev/null 2>&1 || exit 0

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# The same rules as conversationFlags: only a real `true` turns anything on. No `//`, which would
# read a stored `false` as missing.
jq -e '
  def unset_or_true($key): (has($key) | not) or .[$key] == true;
  .config.conversation
  | type == "object" and unset_or_true("enabled")
    and (.providers | type == "object")
    and (.providers.claude | type == "object" and .answer == true and unset_or_true("read"))
' "$script_dir/../../data/instances.json" >/dev/null || exit 0

source "$script_dir/lib/pane-identity.sh"
ai_resolve_pane_identity || exit 0
instance_id="$AI_INSTANCE_ID"
[[ "$instance_id" =~ ^[0-9a-f]{8}$ && "$AI_PANE_JOB_PID" =~ ^[0-9]+$ ]] || exit 0

directory="$HOME/Library/Application Support/ai-multi-instance/permissions"
mkdir -p "$directory" && chmod 700 "$directory" || exit 0
request_id=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
[[ "$request_id" =~ ^[0-9a-f]{32}$ ]] || exit 0
base="$directory/$instance_id.$request_id"
# The request can hold secrets: nothing of it outlives this process.
trap 'rm -f "$base.request.tmp" "$base.request.json" "$base.decision.json"' EXIT
trap 'exit 0' TERM INT HUP

created_at=$(date +%s)
expires_at=$((created_at + ${AI_MULTI_PERMISSION_WAIT_SECONDS:-300}))
printf '%s' "$input" | jq -c \
  --arg requestId "$request_id" \
  --arg instanceId "$instance_id" \
  --argjson paneJobPid "$AI_PANE_JOB_PID" \
  --argjson hookPid "$$" \
  --argjson createdAt "$created_at" \
  --argjson expiresAt "$expires_at" \
  '{requestId: $requestId, instanceId: $instanceId, sessionId: .session_id, paneJobPid: $paneJobPid,
    hookPid: $hookPid, createdAt: $createdAt, expiresAt: $expiresAt, cwd: .cwd, toolName: .tool_name,
    toolInput: .tool_input, suggestions: .permission_suggestions}' > "$base.request.tmp" \
  && mv "$base.request.tmp" "$base.request.json" || exit 0

while [ "$(date +%s)" -lt "$expires_at" ]; do
  if [ -f "$base.decision.json" ]; then
    jq -c 'select(type == "object" and (.behavior == "allow" or .behavior == "deny"))
      | {hookSpecificOutput: {hookEventName: "PermissionRequest", decision: .}}' "$base.decision.json"
    exit 0
  fi
  sleep 0.5
done
exit 0
