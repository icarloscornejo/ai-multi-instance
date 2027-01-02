<h1 align="center">AI Multi-Instance</h1>

<p align="center"><b>All your agents. One tab.</b></p>

<p align="center">
  Run Claude Code, Codex, Cursor and plain shells side by side, from your desk or your phone.
</p>

<p align="center">
  <img alt="Version" src="https://img.shields.io/badge/version-2.0.1-0071e3">
  <img alt="macOS" src="https://img.shields.io/badge/macOS-tmux-1d1d1f?logo=apple&logoColor=white">
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-20.11%2B-5FA04E?logo=nodedotjs&logoColor=white">
  <img alt="Agents" src="https://img.shields.io/badge/agents-Claude%20%7C%20Codex%20%7C%20Cursor-D97757">
  <img alt="Local-first" src="https://img.shields.io/badge/local--first-runs%20on%20your%20Mac-1d1d1f">
</p>

AI Multi-Instance is a local dashboard for running many AI coding agents at
once. Every instance is a real terminal backed by tmux, so closing the browser,
or even restarting the dashboard, never kills a session. Open it at
`http://ai.local`, or from your phone, and pick up right where you left off.

## Many agents, zero juggling.

**Any agent, any folder.** Claude Code, Codex CLI, Cursor Agent, a custom
command, or just a shell. Open as many instances as you want, even several in
the same folder.

**Sessions that don't die.** Every instance lives in tmux. Close the tab, close
the browser, restart the dashboard: when you come back, each terminal
reconnects with all its output intact.

**See what each one is doing.** The sidebar shows the model, context, cost and
rate limits of whatever agent is running in each pane right now, even one you
started by hand.

**Restart and resume.** Restart an instance and its agent picks up the same
conversation: Claude by session ID, Codex by its session UUID, Cursor by chat
ID.

**From your phone, too.** On a phone the dashboard becomes its own app: instance
cards, full-screen terminals, bottom sheets, and a row of helper keys above
the keyboard that you can reorder.

**Keyboard.** Tab belongs to the agent, so **Ctrl+Shift+.** is how you leave a
terminal. In the sidebar, F2 renames the focused row and Alt+Up / Alt+Down move
an instance. Settings lists every shortcut.

**Reach it from anywhere.** A Cloudflare tunnel gives you a public URL, behind
a password, with no port forwarding. Quick and temporary, or on your own
domain.

## Get started

```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/icarloscornejo/claude-multi-instance/main/setup.sh || curl -fsSL -H 'Accept: application/vnd.github.raw' https://api.github.com/repos/icarloscornejo/claude-multi-instance/contents/setup.sh || curl -fsSL https://cdn.jsdelivr.net/gh/icarloscornejo/claude-multi-instance@main/setup.sh)"
```

The script installs everything, sets the dashboard up as a service that starts
at login, and ends with a checklist of anything left to do by hand. Then open
<http://ai.local>.

1. **Add your folders** in Settings: the places where terminals will open.
2. **Press `+`** to create an instance: pick a folder, a name and an agent.
3. **That's it.** Close the browser whenever you want; nothing stops.

To restart it, type `midev`. To update, press Update in the tab bar.

## Requirements

macOS with tmux, jq, Node 20.11+ and Caddy. AI CLIs are optional: shell and
custom-command instances work without one. Install and sign in to each agent
you want to use with its own instructions first:

| Agent | Command |
|---|---|
| Claude Code | `claude` |
| Codex CLI | `codex` |
| Cursor Agent | `agent` |
| Gemini | `agy` |

`cloudflared` is only needed for remote access.

## Your machine, your sessions.

Everything runs on your Mac. Each agent uses its own login, unchanged. The
dashboard password is optional on your desk; set one before you turn on
remote access. It is stored hashed, it guards both the page and the live
terminal connection, and the named tunnel refuses public requests if the
password ever goes away.

## Conversation view (beta)

The Conversation tab shows the chat of a Claude Code or Codex instance next to
its terminal, on the same running agent. It is read only unless you turn
sending on (below). It reads the transcript the agent already writes and keeps no
copy of it. Whoever can open the terminal can open it, under the same password
and network rules; requests carrying an orchestrator or conductor token are
refused. What was tried against a real agent, and what is still open, is in
[acceptance.md](docs/mi-3.0/acceptance.md).

While the session works, a green light goes around the message box. It stops
when the agent ends, asks something or fails, or when the connection drops. With
reduced motion the border stays still.

It is on by default. To turn it off, on the Mac (no restart, no agent is
touched):

```sh
curl -X PUT http://localhost:3001/api/config/conversation \
  -H 'content-type: application/json' -d '{"enabled":false}'
```

Send `{"enabled":true}` to turn it back on (reload an open page to get the tab
back), or
`{"providers":{"codex":{"read":false}}}` for one provider only. With a password
set, log in first and reuse the cookie:

```sh
read -rs PASSWORD
printf '{"password":"%s"}' "$PASSWORD" |
  curl -c mi.cookies -H 'content-type: application/json' -d @- http://localhost:3001/api/auth/login
```

then add `-b mi.cookies` to the command above, and delete `mi.cookies` after.

### What works with each agent

What counts is the agent running in the pane, so a custom command that starts
Claude Code gets its column, and a plain shell shows "no agent".

| In the Conversation tab | Claude Code | Codex | Cursor Agent and others |
|---|---|---|---|
| Read the conversation | yes | yes, but not with 0.177.4 (below) | no, use the Terminal |
| Send a message and stop the turn | 2.1.346 or later, off by default | no | no |
| Attach images and run slash commands | 2.1.347 or later, needs sending on | no | no |
| Answer permissions and questions | 2.1.346 or later, off by default, sessions started after MI had it | no | no |

Reading has no version check. The versions it was tried on are in the
[transcript inventory](docs/mi-3.0/transcript-inventory.md). Codex 0.177.4
writes its session from a background daemon, and the tab says MI cannot tell
which transcript belongs to the session: use the Terminal.

### Answering permissions and questions from the Conversation tab

Off by default. Turn it on with the same command and
`{"providers":{"claude":{"answer":true}}}`. Claude Code 2.1.346 or later, in
sessions started (or restarted) after MI had this. While Claude waits, the tab
shows the request the terminal is showing: allow once or deny, the "allow for
this session" options Claude itself suggests (with a confirmation), or the
answers to its questions. A request answered elsewhere, or out of time, stays
on screen as closed until you dismiss it. What was answered then stays in the
thread, taken from Claude's transcript. The terminal dialog stays usable all along, and
nothing is ever approved by a timeout or a disconnect: after 5 minutes only the
terminal can answer.

Options that write a settings file ("don't ask again") or switch the permission
mode stay in the terminal. So does a command too long for the dialog to show in
full, and a request MI cannot tie to the dialog on screen: the tab then just
says the agent is waiting.

### Sending from the Conversation tab

Off by default. Turn it on with the same command and
`{"providers":{"claude":{"write":true}}}`. It works for Claude Code 2.1.346 or
later; Codex stays read only.

MI types the message into the agent's own pane, only once the agent is idle.
You can write while it works or while the connection is down: the message waits
(Queued, or Waiting for connection) and Recover or Esc takes the last one back.
One that failed offers Retry, Edit and Delete. Messages that have not been typed
are kept only until the page is reloaded. If the terminal input holds a draft,
nothing is typed and MI asks before replacing it; the grey suggestion Claude
draws is not a draft. An open menu
that leaves the input box on screen is not seen. It refuses messages that
start with `!`, are just `exit` or `quit`, end in `;` or `\`, hold control
characters or exceed 4000 bytes. Typing `/` lists the session's commands:
those that open no dialog (`/clear`, `/compact`, `/context` and the session's
skills and commands) run from the tab, the rest say to use the Terminal
([which and why](docs/adr/MI-123-conversation-commands.md)). `/model` and
`/resume` open a list in the tab, `/permissions` and `/config` show their present
state there ([how](docs/adr/MI-124-dialog-commands.md)).
It never types the same message twice on its own. A session that has not had a first prompt yet has no
transcript, so type that one in the Terminal. A `/clear` or a kill in the split
second before Enter cannot be caught.

## Script API: type into a session from any script

On by default, with the password you already use for MI (there is no user
name: send any one). It needs that password to be set. Turn it off with
`curl -X PUT -H 'content-type: application/json' -d '{"enabled":false}' http://localhost:3001/api/config/script-api`
(`true` turns it back on). Every POST takes JSON only.

Each MI server answers for its own sessions, so a script picks the Mac by the
address it calls: `http://localhost:3001` on the Mac it runs on, and for the
other one its LAN name and port (for example `http://macbook.local:3001` or
`http://mac-studio.local:3001`). The target is a session id or its name
(case does not matter); a name that matches none or several is refused with the
list, and the work instance (the `.claude-in` profile) is never a target.

```sh
MI=http://localhost:3001/api   # or http://macbook.local:3001/api
AUTH='-u any:YOUR_MI_PASSWORD'  # basic auth on each call

# the sessions: id, name, mac and state. With q, only the names that contain the
# text or are close to it (case and accents ignored), best match first
curl $AUTH $MI/script/instances
curl $AUTH -G --data-urlencode 'q=Future M4' $MI/script/instances

# "raw": true types like your own keyboard, even while the agent is busy or
# waits on a dialog; without it the checks below apply
curl $AUTH -H 'content-type: application/json' -d '{"target":"Future","text":"sigue","raw":true}' $MI/script/send

# text plus Enter (enter defaults to true; "enter": false types it and stops)
curl $AUTH -H 'content-type: application/json' -d '{"target":"Future","text":"hola","enter":true}' $MI/script/send

# Enter alone, and Escape
curl $AUTH -H 'content-type: application/json' -d '{"target":"Future"}' $MI/script/enter
curl $AUTH -H 'content-type: application/json' -d '{"target":"Future"}' $MI/script/escape

# or log in once and reuse the cookie instead of basic auth
echo '{"password":"YOUR_MI_PASSWORD"}' | curl -c mi.cookies -H 'content-type: application/json' -d @- $MI/auth/login
curl -b mi.cookies $MI/script/instances
```

The answer says what happened: `{"ok":true,"action":"send","typed":{"chars":4,"enter":true}}`,
or `{"ok":false,"error":"busy"|"needs-terminal"|"not-ready"|"invalid-payload"|...,"message":"..."}`.
Text and Enter are refused while the agent is working or waits on a dialog,
unless `raw` is true (the text rules and the session lock still apply);
Escape goes through while it works. Text is one line, up to 4000 bytes, with no
control characters and no trailing `;`. It is never logged or echoed back. Five
wrong passwords from one address lock that address out for 15 minutes. 100 wrong
passwords from all public addresses in that time, counted with the login, stop
every public address except a device that logged in before.

## Screen tests

Playwright renders the real web app against a mocked API and a stub terminal
socket (no server, no tmux). The suite is small on purpose: only the critical
flows (open the dashboard and create an instance, an orchestrator child from Needs
you to close, notification settings, the history view, the full view of an
action, answering a permission or a question in Conversation, the
Conversation states, the phone layout).
Everything else is covered by the fast unit tests (`npm test`). It starts its
own Vite on port 5199 (`E2E_PORT` to change it) and never touches your running
dashboard.

```sh
cd web
npx playwright install chromium   # once, downloads the headless browser
npm run e2e                       # run the suite
```

## Learn more

- [Services and remote access](docs/services-and-remote.md): the `midev`
  service, running it by hand, updates, Quick and Named tunnels.
- [How it works](docs/how-it-works.md): tmux bridge, providers, resume, live
  data, the password gate and the tunnels inside.
- [Orchestrators](docs/orchestrator-api.md): make an agent split work into
  child sessions with the `mi` command, the playbook it loads, and the token
  API behind it.
- [Nightly dream](docs/nightly-dream.md): a nightly report of what the day's
  sessions struggled with and exact changes that would prevent it, with a
  launchd example.
