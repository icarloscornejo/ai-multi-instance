# Changelog

## Unreleased

- MI-139: Details is shorter: model and effort in one line, an orchestrator's drivers with their children, a child's ticket stage, limits, cost, folder and branch, and Advanced (provider, command, GitHub updates) closed. External data is no longer drawn; the pending question of a session without a parent keeps its buttons above the sections. The side panel of a child shows the same Details.
- MI-140: the menu and the phone home show each orchestrator with its drivers (their children inside) and then its own instances. An orchestrator of another computer appears with that computer's name and only says where it runs. The Needs you number counts only the sessions on Your turn; stalled, limited and failed ones stay in the list.
- MI-137: text size goes from 70 to 120% in steps of 10, with A−, the percent and A+ in the desktop bar for the open tab (Terminal and Conversation are kept apart, on each device). A saved terminal zoom becomes the nearest step, and sizes above 120% come down to it. On desktop the conversation and its message box are as wide as you drag either edge, from 360 px to the free space; a double click returns to 820 px.
- MI-136: on desktop one 48 px bar holds Terminal and Conversation, the session name with its state and the Details button; Details is only the right panel, and a shell or custom session shows only Terminal. Board is gone on desktop and phones. A stopped orchestrator is restarted from Details, which also has its History, the issue link and Detach for a child.
- MI-128: the nightly dream reads transcripts line by line, so one over 512 MB no longer ends the night. Unreadable ones are skipped and counted in the log, and an unexpected failure says its name and message, redacted. Codex state and usage read their rollout the same way.
- MI-127: Gemini (the `agy` CLI) is an agent like the others: New instance, Settings and `mi child create --provider gemini`, with messages, states, usage and resume. It is turned on once in an existing install and shows as not available when `agy` is missing. Close Gemini instances before going back to an older MI.
- MI-125: Conversation was tried against a real agent, row by row (docs/mi-3.0/acceptance.md, with what is still open). A message refused for a Terminal draft is no longer joined with what was typed since, opened rows stay open after visiting Settings or Terminal, and the composer, Stop, thumbnails and new conversation match the design.

- MI-127: `mi child create --provider claude|codex`, with the model and effort checked first. Codex children take messages, report the same states as Claude children and resume their own conversation; a child nobody opened in a browser now resumes too. `mi child list` and live-status say the provider, and a conductor token can read live-status of its own children.

- MI-124: /model and /resume are chosen from a list inside Conversation, with the present one marked, and the change is checked before it is claimed. /permissions and /config show their present state; changing them stays in Terminal.

- MI-123: Conversation commands. "/" lists the commands the session really has (built-ins, profile, project and plugins). Those that open no dialog, /clear, /compact and /context among them, run from the box and show their result in the thread; after /clear the tab follows the new conversation. The rest say to use the Terminal before sending.
- MI-122: Conversation messages can be written while the agent works or the connection is down. They wait above the box as Queued or Waiting for connection and go in order; Recover or Esc takes the last one back. One that failed says why on itself, with Retry, Edit and Delete. A message with a lost answer is never sent again on its own.

- MI-120: Conversation says what is going on. Working with the time since the turn started, a skeleton only when loading takes longer than 300 ms, a welcome on an empty conversation, Reconnecting with the thread still readable, and Interrupted with Continue once a Stop is confirmed. Open Terminal shows once at most.

- MI-119: Conversation requests. Permission and question cards sit right above the message box, say what each option covers, and lead to Terminal only when they cannot be answered there. An answered question or permission stays in the thread, read from Claude's transcript.

- MI-111: voice. The dev service now runs from a small MI app bundle with a microphone usage description, so macOS asks once and sessions started under a tmux server that starts after the switch can use Claude Code's /voice, also from the ai.local dashboard. Run `midev setup` once per Mac; see docs/services-and-remote.md, "Voice".

- MI-110: script API. Any script with MI's password can list sessions and type text (with or without Enter), Enter or Escape into one by id or name, on each Mac's own server. On by default; `PUT /api/config/script-api` turns it off. The list takes a `q` search (contains or close, case and accents ignored, best first) and shows each session's Mac; `raw: true` on send types like the keyboard even while the agent is busy. See the README.
