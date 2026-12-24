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
       elif $event == "SessionEnd" then "ended"
       # Only counts background work; the main session is not touched.
       elif ($event == "SubagentStart" or $event == "SubagentStop") then (if (.agent_id | type) == "string" then "track" else "skip" end)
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

# Parallel subagents report at once, and each write builds on the last one.
lock_dir="$state_file.lock"
locked=""
trap '[ -n "$tmp_file" ] && rm -f "$tmp_file"; [ -n "$locked" ] && rmdir "$lock_dir"' EXIT
for _ in {1..40}; do
  if mkdir "$lock_dir"; then
    locked=1
    break
  fi
  # A killed hook leaves its lock behind.
  locked_at=$(stat -c %Y "$lock_dir" || stat -f %m "$lock_dir")
  [[ "$locked_at" =~ ^[0-9]+$ ]] && [ $(($(date +%s) - locked_at)) -gt 10 ] && rmdir "$lock_dir"
  sleep 0.05
done
# Written anyway: a lost id is healed by the next Stop, a lost Stop would leave "working" for good.
[ -n "$locked" ] || log_failure "$event_name" "lock timeout"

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

# Which command an event is about, as a checksum: only digits leave the payload. PermissionRequest
# has no tool_use_id, so name and input are what tie it to its PostToolUse. A question's input
# gains the answers, so its name is all that counts.
tool=$(printf '%s' "$input" | jq -cS \
  'if (.tool_name | type) == "string" and (.hook_event_name | IN("PermissionRequest", "PreToolUse", "PostToolUse", "PostToolUseFailure"))
   then [.tool_name, (if .tool_name == "AskUserQuestion" then null else .tool_input end)] else empty end' 2>/dev/null)
[ -n "$tool" ] && tool=$(printf '%s' "$tool" | cksum | tr -d ' ')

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

# updatedAt moves on every main event; since stays while the same session repeats the same state,
# so it dates when a wait or an idle stretch began. A turn starts on a prompt or when work begins
# from idle, never on the answer to a permission; a new turn drops the delivery.
# background: ids of live subagents and shells. Only ids and closed values leave the payload.
if printf '%s' "$input" | jq \
  --arg state "$action" \
  --arg sessionId "$session_id" \
  --arg paneJobPid "$AI_PANE_JOB_PID" \
  --arg event "$event_name" \
  --arg notification "$notification" \
  --arg updatedAt "$updated_at" \
  --arg key "$delivered_key" \
  --arg sha "$delivered_sha" \
  --arg tool "$tool" \
  --argjson previous "$previous" \
  'def id: strings | select(test("^[A-Za-z0-9_-]{1,64}$"));
   def word: if type == "string" and test("^[a-z_]{1,40}$") then . else "other" end;
   . as $in
   | (.prompt | if type == "string" then . else "" end) as $prompt
   # The harness reports finished background work as a prompt of its own.
   | ($prompt | test("^\\s*<(task-notification|agent-message)")) as $notice
   | ($previous.background // []) as $running
   | (if $event == "SubagentStart" then $running + [$in.agent_id | id]
      elif $event == "SubagentStop" then $running - [$in.agent_id]
      elif $event == "PostToolUse" and $in.tool_name == "Bash" then $running + [$in.tool_response | objects | .backgroundTaskId | id]
      elif $event == "PostToolUse" and ($in.tool_name == "TaskStop" or $in.tool_name == "KillShell") then
        $running - [$in.tool_input.task_id // $in.tool_input.shell_id]
      elif $event == "UserPromptSubmit" and $notice then $running - [$prompt | scan("<task-id>([^<]*)</task-id>") | .[0]]
      elif $event == "Stop" and ($in.background_tasks | type) == "array" then
        [$in.background_tasks[] | select(.status == "running") | .id | id]
      else $running end | unique) as $background
   | ($in.agent_id != null and ($event == "PostToolUse" or $event == "PostToolUseFailure")) as $subagentTool
   # Another command ending says nothing about the one that asked.
   | (($event == "PostToolUse" or $event == "PostToolUseFailure") and $previous.state == "waiting"
       and $tool != "" and $previous.asked != null and $previous.asked != $tool) as $otherTool
   | if $state == "track" or $otherTool or ($subagentTool and $previous.state != "waiting") then
       ($previous // {state: "working", sessionId: $sessionId, paneJobPid: ($paneJobPid | tonumber? // null), event: $event,
          updatedAt: $updatedAt, since: $updatedAt})
       # A stall counts from the end of the last background work, not from the start of the turn.
       | (if .state == "idle" and .failure == null and (.background // []) != [] and $background == []
          then .since = $updatedAt else . end)
       | del(.background) + (if $background != [] then {background: $background} else {} end)
     else
       (if $subagentTool then $previous.beforeWait // "idle" else $state end) as $state
       | ($event == "UserPromptSubmit" or ($state == "working" and ($previous.state // "idle") == "idle" and ($subagentTool | not))) as $newTurn
       | (if $newTurn then $updatedAt else $previous.turnStartedAt end) as $turnStartedAt
       # A notice is finished background work of the turn that delivered, not a new message.
       | (if $key != "" then {key: $key, sha: $sha, deliveredAt: $updatedAt}
          elif ($newTurn and ($notice | not)) or $event == "SessionStart" then null
          else $previous.delivery end) as $delivery
       | (if $state != "waiting" then null elif $tool != "" then $tool else $previous.asked end) as $asked
       | (if $event == "StopFailure" then
            {type: ($in.error | word)}
            + (($in.resets_at // $in.reset_at) as $at
               | if ($at | type) == "number" or ($at | type == "string" and test("^[0-9T:.+Z-]{10,35}$")) then {resetsAt: $at} else {} end)
          elif $state == "working" or $event == "SessionStart" then null
          else $previous.failure end) as $failure
       # Milliseconds, to be compared with the moment MI pasted.
       | (if $event == "UserPromptSubmit" and ($notice | not) then now * 1000 | floor else $previous.promptedAt end) as $promptedAt
       | (if $state != "waiting" then null
          elif $previous.state == "waiting" then $previous.beforeWait
          elif $previous.state == "working" then "working"
          else null end) as $beforeWait
       | {state: $state, sessionId: $sessionId, paneJobPid: ($paneJobPid | tonumber? // null), event: $event, updatedAt: $updatedAt,
          since: (if $previous.state == $state then $previous.since // $updatedAt else $updatedAt end)}
         + (if $notification != "" then {notification: $notification} else {} end)
         + (if $turnStartedAt then {turnStartedAt: $turnStartedAt} else {} end)
         + (if $delivery then {delivery: $delivery} else {} end)
         + (if $background != [] then {background: $background} else {} end)
         + (if $failure then {failure: $failure} else {} end)
         + (if $promptedAt then {promptedAt: $promptedAt} else {} end)
         + (if $beforeWait then {beforeWait: $beforeWait} else {} end)
         + (if $asked then {asked: $asked} else {} end)
         + (if $state == "ended" then {endReason: ($in.reason | word)} else {} end)
     end' > "$tmp_file" \
  && mv "$tmp_file" "$state_file"; then
  tmp_file=""
else
  log_failure "$event_name" "write failed"
fi
exit 0
