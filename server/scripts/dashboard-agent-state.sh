#!/bin/bash
# Claude Code hook injected through the per-launch --settings (see server/src/providers.ts and
# shims/claude). Records whether the agent is waiting, working or idle in a small state file
# keyed by the dashboard instance id, which the server reads to badge the instance.
#
# stdout is closed first: for some events it becomes agent context and for PermissionRequest
# it is read as a decision. The script always exits 0 so it can never block or break the agent.
exec 1>/dev/null 2>/dev/null
set -f
umask 077

cache_dir="$HOME/Library/Application Support/ai-multi-instance"
log_file="$cache_dir/agent-state.log"
tmp_file=""
trap '[ -n "$tmp_file" ] && rm -f "$tmp_file"' EXIT

# Never records payload text: only a timestamp, the event name and the reason.
log_failure() {
  [ -d "$cache_dir" ] && printf '%s %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$2" >> "$log_file"
}

input=$(cat)
[ -z "$input" ] && exit 0

if ! command -v jq >/dev/null 2>&1; then
  log_failure "unknown" "jq not found"
  exit 0
fi

# The mapping lives in jq so the event name is only ever echoed back from the known list.
decision=$(printf '%s' "$input" | jq -r '
  if type != "object" then "skip"
  else
    (.hook_event_name // "") as $event
    | (.notification_type // "") as $notification
    | (if $event == "PermissionRequest" then "waiting"
       elif $event == "Notification" then
         (if ($notification == "permission_prompt" or $notification == "elicitation_dialog" or $notification == "agent_needs_input") then "waiting"
          elif $notification == "idle_prompt" then "idle" else "skip" end)
       elif $event == "PreToolUse" then (if .tool_name == "AskUserQuestion" then "waiting" else "skip" end)
       elif ($event == "UserPromptSubmit" or $event == "PostToolUse" or $event == "PostToolUseFailure") then "working"
       elif ($event == "Stop" or $event == "StopFailure") then "idle"
       elif $event == "SessionStart" then (if (.source == "startup" or .source == "resume" or .source == "clear") then "idle" else "skip" end)
       elif $event == "SessionEnd" then "remove"
       else "skip" end) as $action
    # Kept for a wait only, and only from the three values matched above.
    | (if $event == "Notification" and $action == "waiting" then $notification else "" end) as $asked
    | if $action == "skip" then "skip" else "\($action) \($event) \($asked)" end
  end' 2>/dev/null)
read -r action event_name notification <<< "$decision"
if [ -z "$decision" ] || [ "$action" = "skip" ]; then
  exit 0
fi

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$script_dir/lib/pane-identity.sh"
ai_resolve_pane_identity || exit 0

instance_id="$AI_INSTANCE_ID"
if [[ ! "$instance_id" =~ ^[0-9a-f]{8}$ ]]; then
  log_failure "$event_name" "invalid instance id"
  exit 0
fi

# chmod even when the directory already existed: older versions created it with the default mode.
if ! mkdir -p "$cache_dir" || ! chmod 700 "$cache_dir"; then
  exit 0
fi
state_file="$cache_dir/${instance_id}.state.json"

if [ "$action" = "remove" ]; then
  rm -f "$state_file"
  exit 0
fi

session_id=$(printf '%s' "$input" | jq -r '(.session_id // "") | if type == "string" then . else "" end' 2>/dev/null)
tmp_file=$(mktemp "$cache_dir/.state.XXXXXX") || { log_failure "$event_name" "mktemp failed"; tmp_file=""; exit 0; }

# What the same session wrote last, or null.
previous=$(jq -c \
  --arg sessionId "$session_id" \
  --arg paneJobPid "$AI_PANE_JOB_PID" \
  'if .sessionId == $sessionId and .paneJobPid == ($paneJobPid | tonumber? // null) then . else null end' \
  "$state_file" 2>/dev/null)
[ -n "$previous" ] || previous=null
updated_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)

# Delivery marker: a whole line of the last message. Only its last two words (key and sha) leave
# this block. Same default and delivery.json as server/src/childDelivery.ts.
default_marker='^DONE [A-Z][A-Z0-9]+-[0-9]+ [0-9a-f]{7,40}$'
delivered_key=""
delivered_sha=""
find_marker() {
  printf '%s' "$input" | jq -r --arg marker "$1" \
    '(.last_assistant_message // "") | if type != "string" then "" else
       ([split("\n")[] | sub("\\s+$"; "") | select(test($marker))] | last // "") end' 2>/dev/null
}
if [ "$event_name" = "Stop" ]; then
  marker=$(jq -r '.marker | strings' "$cache_dir/delivery.json" 2>/dev/null)
  # A broken configured marker makes jq fail: fall back to the default.
  line=$(find_marker "${marker:-$default_marker}") || line=$(find_marker "$default_marker")
  read -r -a words <<< "$line"
  count=${#words[@]}
  if [ "$count" -ge 2 ] && [[ "${words[count-2]}" =~ ^[A-Z][A-Z0-9]+-[0-9]+$ ]] && [[ "${words[count-1]}" =~ ^[0-9a-f]{7,40}$ ]]; then
    delivered_key="${words[count-2]}"
    delivered_sha="${words[count-1]}"
  fi
fi

# updatedAt moves on every event; since stays while the same session repeats the same state, so
# it dates when a wait or an idle stretch began. A turn starts on a prompt or when work begins
# from idle, never on the answer to a permission; a new turn drops the delivery.
if jq -n \
  --arg state "$action" \
  --arg sessionId "$session_id" \
  --arg paneJobPid "$AI_PANE_JOB_PID" \
  --arg event "$event_name" \
  --arg notification "$notification" \
  --arg updatedAt "$updated_at" \
  --arg key "$delivered_key" \
  --arg sha "$delivered_sha" \
  --argjson previous "$previous" \
  '($event == "UserPromptSubmit" or ($state == "working" and ($previous.state // "idle") == "idle")) as $newTurn
   | (if $newTurn then $updatedAt else $previous.turnStartedAt end) as $turnStartedAt
   | (if $key != "" then {key: $key, sha: $sha, deliveredAt: $updatedAt}
      elif $state == "working" or $event == "SessionStart" then null
      else $previous.delivery end) as $delivery
   | {state: $state, sessionId: $sessionId, paneJobPid: ($paneJobPid | tonumber? // null), event: $event, updatedAt: $updatedAt,
      since: (if $previous.state == $state then $previous.since // $updatedAt else $updatedAt end)}
     + (if $notification != "" then {notification: $notification} else {} end)
     + (if $turnStartedAt then {turnStartedAt: $turnStartedAt} else {} end)
     + (if $delivery then {delivery: $delivery} else {} end)' > "$tmp_file" \
  && mv "$tmp_file" "$state_file"; then
  tmp_file=""
else
  log_failure "$event_name" "write failed"
fi
exit 0
