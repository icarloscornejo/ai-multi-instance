# Conversation view: performance budget, real smoke and regression gate (MI-95)

## Performance budget

The limits are the "Benchmarks" table of [ADR-002](adr-002-transport-and-resources.md). Opt-in, about
4 minutes, over 400 MB of synthetic transcripts and a private tmux server:

```sh
cd server
RUN_CONVERSATION_BENCH=1 npx vitest run src/conversationBench.manual.test.ts
```

It runs the real hub, history, transcript readers and terminal bridge in their own process. Only the
identity of each instance is given, so no agent is involved.

Apple M2 Max, 12 cores, 32 GB, Node v22.8.0:

| Scenario | Measured | Limit |
|---|---|---|
| First snapshot, 10 MB | p95 7 ms, cold 26 ms | p95 500 ms |
| First snapshot, 100 MB with 10,000 events | p95 7 ms, cold 14 ms | p95 500 ms |
| First snapshot, 300 MB | p95 6 ms, cold 14 ms | p95 500 ms |
| History page, 300 MB | p95 7 ms | p95 500 ms |
| Live append, 4 clients, 10 events/s, on 100 MB | p95 444 ms | p95 1 s |
| 20 instances, 2 clients: PTYs without and with conversations | 40 and 40 | no PTY per viewer |
| 20 instances, 2 clients: terminal echo p95 | 2.7 and 4.4 ms | added p95 10 ms |
| 20 instances, 2 clients: RSS increase with conversations | 22 MiB | 150 MiB |
| At the caps (16 identities, 64 sockets): RSS increase | 88 MiB | 150 MiB |
| Terminal echo p95, idle and at the caps | 4.3 and 2.8 ms | added p95 10 ms |
| A 65th socket; a 9th client of one identity | 503; 4008 | 503; 4008 |
| Slow consumer | closed 4009; others p95 472 ms | close 4009; 1 s (the 4 MiB queue size is checked in `conversationStream.test.ts`, not here) |
| Release, 35 s after the last client | 0 watchers, 0 transcript descriptors | 0 and 0 |

No miss.

## Real smoke

`scripts/smoke-conversation.mjs` starts this checkout's server on its own port, data folder and tmux
socket, and drives a real Claude Code (Haiku) and one Codex turn on a throwaway repository. Run it from
a worktree with no `data/` folder:

```sh
npm run build && node scripts/smoke-conversation.mjs
```

It shares two things with a dashboard in use: the per-user folder of status snapshots and permission
requests (`~/Library/Application Support/ai-multi-instance`, files keyed by instance id), and the
trust each CLI saves for the throwaway folder in its own configuration. The CLIs also keep the smoke's
transcripts under `~/.claude` and `~/.codex`, and Codex may leave its background daemon running.

Run on 2026-12-14, Claude Code 2.1.347, Codex 0.177.4:

| Row | Proves | Result | Evidence |
|---|---|---|---|
| Send from the terminal, see it in Conversation | protocol | PASS | session and pid noted |
| Send from Conversation, see it in the terminal | protocol | PASS | receipt confirmed, same session and pid |
| Refresh | protocol and UI, desktop | PASS | same conversation key, both turns after reload |
| Dashboard restart | protocol | PASS | agent pid and session survived |
| Mobile reconnect | UI, 390x844, socket dropped | PASS | the page reconnected and showed the turn sent meanwhile |
| Multiline | protocol | PASS | one user message with its newline |
| Interrupt | protocol | PASS | stop confirmed, same process |
| Permission modal | UI, desktop | PASS | card shown, allowed once, the command ran |
| Resume | protocol | PASS | new pid, same session, history kept |
| Shell in the foreground | protocol | PASS | read unavailable, send refused (`not-ready`) |
| Codex, a terminal turn read in Conversation | protocol, read only | FAIL | "MI cannot tell which transcript belongs to this session" |

## Browser gate

`web/e2e/MI-95.e2e.ts`: the thread and unavailable states at the eight sizes, light and dark, with no
axe violation; paste, IME, resize, scrollback, OSC 52 copy and the phone keys in the terminal. The
other Conversation states already run at every size: send confirm (MI-89), stop (MI-91), unconfirmed
message (MI-92), permission request (MI-94). No snapshot of another screen changed.

## Found while running it

- **Codex 0.177.4 cannot be read in Conversation** (ticket). Its session file is now held by a detached
  `app-server` daemon, not by the pane's process group, and is marked `"source": "vsc"`, not `"cli"`.
  `openRollouts` and the claim check in `conversationIdentity.ts` need both, so the instance stays
  `ambiguous`.
- **A stop pressed before the first output reports `uncertain`** (ticket). Claude Code then gives the
  prompt back to the input box and never says "interrupted", so MI answers "The agent did not say it
  stopped" though it did. The restored text also stays in the input, where the next send would add to it
  from the Terminal's side.
- **Sending right after typing in the Terminal is refused** (`terminal-active`). Expected, the guard
  works; the smoke waits and sends again.

- `web/e2e/states.e2e.ts`, "the required update counts down and installs exactly once at zero", failed
  in two full runs (it read 4:41 where 5:00 was expected) and passed 3 of 3 alone: it depends on how
  loaded the machine is. Worth a ticket.

## Terminal contracts and where they are tested

| Contract | Tests |
|---|---|
| Copy and paste | `web/e2e/MI-95.e2e.ts`, `web/src/osc52.test.ts`, `web/src/pastedImage.test.ts`, `server/src/tmux.test.ts` |
| Scrollback, resize, IME, mobile keys | `web/e2e/MI-95.e2e.ts`, `web/src/keyBar.test.ts`, `server/src/terminal.test.ts` |
| Restart | `server/src/sessionRestart.test.ts`, `server/src/restartCommand.test.ts`, `web/e2e/MI-9.e2e.ts` |
| Child delivery, `mi child send` | `server/src/childDelivery.test.ts`, `server/src/childMessage.test.ts`, `server/src/miCommand.test.ts` |
| Needs you | `web/src/needsYou.test.ts`, `web/e2e/MI-93.e2e.ts` |
| Tunnels | `server/src/tunnel.test.ts`, `server/src/namedTunnel.test.ts` |
| History | `server/src/history.test.ts`, `server/src/historyRoutes.test.ts`, `web/e2e/MI-55.e2e.ts` |

The support matrix per provider and version is in the README, "What works with each agent".
