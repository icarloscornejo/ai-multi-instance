# Conversation acceptance, against a real agent

Run on 2026-12-23 with Claude Code 2.1.357 and, after it updated itself during the day, 2.1.358, model Haiku,
on a second MI: a copy of the checkout without `.git`, port 3195, its own tmux socket and a scratch folder,
with a `claude` that keeps the login and loads no user settings. Each full run cost a few cents. The live
dashboard and its sessions were not used.

Repeat it with `npm run build && node scripts/smoke-conversation.mjs --matrix[=ids]`. Each row writes a
screenshot and a JSON (receipts and the end of the terminal) to `.doer/tickets/MI-125/evidence/`, which is
not in the repository. Sizes are 1440x900 and the theme Snow country unless a row says otherwise.

## Matrix

| Row | Result | Theme, size | Steps | Expected | Obtained | Evidence |
|---|---|---|---|---|---|---|
| 01 | Fail | 1440 and 1200 | Open a long thread | No side column, box and thread aligned, plan in the thread | Aligned (820 px and 626 px), no side column. No plan block: the server emits no plan event | row-01 |
| 02 | Pass | Every theme | Open a group, write a draft, hold a message, step through the themes | Draft, held message and fold unchanged | Unchanged in all four | row-02 |
| 03 | Pass | 1440x600 | Scroll to the top during a turn, then Latest | The place stays, Latest returns to the end | As expected | row-03 |
| 04 | Pass | | Read three files, search, run a command, end the turn | Active action named, earlier ones folded, narration visible | As expected | row-04 |
| 05 | Pass | | Failing command and long output, open the full view, copy, Esc | Error first, bounded preview, turn keeps running | Preview 140 px, copy worked, still working | row-05 |
| 06 | Fail | | Ask for one subagent | A block with its own name and state | An ordinary tool row: the server emits no subagent event | row-06 |
| 07 | Fail | | Stop a turn, then Continue | Interrupted with the real plan count, history kept, a new turn | Interrupted, history kept, one new turn. No count: there is no plan event | row-07 |
| 08 | Pass | | Pick, paste, drop, remove, a sixth image, an image alone | Text intact, five kept, the sixth refused | As expected, and the image-only turn reached the transcript | row-08 |
| 09 | Pass | | `/`, arrows, Tab, click, Shift+Enter, `/context` | Completes without running, Enter sends | As expected | row-09 |
| 10 | Pass | | Three messages and a fourth during a turn, Esc, Recover | FIFO, the recovered ones are never typed | First two typed once in order, the others never | row-10 |
| 11 | Pass | | Hold Esc during a turn | One interruption | Interrupted once. MI still reported `working` 10 s later, see below | row-11 |
| 12 | Pass | | A draft in Terminal: Cancel, Replace, a draft that grew | Cancel keeps both, Replace never joins, a changed draft asks again | As expected | row-12 |
| 13 | Pass | 1440x600 | Permission and a two-part question while reading above | Card over the box, no jump, one answer | As expected. Expiry of a request was not tried | row-13 |
| 14 | Pass | | Offline with two messages, closed socket and silent socket | Waiting, then both once in order | As expected. The browser also reported offline in the silent case | row-14 |
| 15 | Pass | | Three held messages, Stop, then Retry, Edit, Delete | A retry types once, the others stay | As expected | row-15 |
| 16 | Fail | | `/clear`, then delay the socket 100 ms and 1 s | Welcome with a box, no skeleton at 100 ms | Skeleton right. After `/clear` the thread shows `/clear` as a message, not the welcome | row-16 |
| 17 | Pass | | IME composition with Enter, reduced motion, live regions, focus | Nothing sent while composing, no per-word announcement | As expected, one polite status region | row-17 |
| 18 | Pass | 390x844, 844x390, 360x800, touch emulation | A held message during a turn | 44 px targets, box, Recover and Stop reachable | As expected. A physical phone is listed below | row-18 |
| 19 | Pass | | Rows H2 to H5 | No blind resend, duplicate, crossed conversation or late stop | All four held | row-19 |
| 20 | Pass | 1440x600 | 120 tool calls, read above, 40 more | No motion for history, the place is kept | 366 events, no running animation at open, place kept | row-20 |
| 21 | Pass | Snow country, Light, Dark, Default | Terminal tab, session list, a custom shell | As before | As before. Plain smoke: 11 of 11 rows | row-21 |

Settings flags (no new setting): with writing off the tab has no box, with Conversation off there is no tab.

## The hard cases

| Case | How it was provoked | Result |
|---|---|---|
| H1 draft typed while replacing | The Terminal draft grew after the card showed; text typed in the box while a send was in flight | Asked again, nothing typed. The second part failed first (the two texts were joined) and passes since the fix |
| H2 withdraw against dispatch | The dispatch held before and after its claim | Before: withdrawn, nothing typed. After: typed once |
| H3 lost answer | The reply lost, then the request lost | Forwarded: one record, settles alone. Not forwarded: "Not confirmed", never sent again |
| H4 changed session | `/clear` while offline, and while the send was held before and after the paste | Never submitted to the new conversation. The pasted text stays in its input box |
| H5 late stop | The Stop request held until the next turn had started | Refused (`stop-turn-changed`), the new turn ran to its end |
| H6 cut connection, two waiting | Row 14 | Both typed once, in order |

H4 passed in four of six runs. In the other two the send never reached the held tmux call, so nothing was
tested; the cause was not found, and no submission was recorded.

## Fixed here

- A message refused for a Terminal draft was joined to what had been typed since, so "Replace and send" sent
  both. It now stays a failed row of its own (`web/src/conversationOutbox.ts`).
- Opened and closed rows were forgotten after visiting Settings or the Terminal tab
  (`web/src/components/ConversationThread.tsx`).
- Against the design: the composer text is 15 px, Stop is filled, thumbnails are smaller and the new
  conversation shows the agent's mark.

Kept as they are: the gap between action rows and the skeleton shapes, both shared with the rest of MI.

## Open, for later tickets

| Defect | File and cause |
|---|---|
| No plan and no subagent blocks with a real agent (rows 01, 06, 07) | `server/src/claudeTranscript.ts` emits neither event and skips side chains. `claude -p` 2.1.357 also lists no `TodoWrite` or `TaskCreate` tool |
| MI keeps saying `working` after a turn is stopped, until the next one | The CLI fires no hook for an interrupted turn, and MI's agent state comes from the hooks (`server/scripts/dashboard-agent-state.sh`) |
| After `/clear` the thread shows `/clear` instead of the welcome (row 16) | Seen in the tab; probably the command record read as a user message in `server/src/claudeTranscript.ts` |
| Every conversation says "This CLI version is not verified" | `server/src/claudeAdapter.ts` `verifiedVersions` stops before the installed CLI |
| A session change between the paste and Enter leaves the text in the new conversation's box (H4) | `server/src/tmux.ts` checks the identity again only before Enter |
| By reading, not run: a held message stopped at a Terminal draft offers no Replace | `web/src/conversationOutbox.ts` `settle` |
| By reading, not run: a tunnel that stalls without closing is noticed only when the browser goes offline | `web/src/conversationStore.ts` and `web/src/api.ts` have no timeout of their own |

## Listed apart, not run

| What | Steps | Expected |
|---|---|---|
| A physical phone, portrait and landscape | Open a session, type with the keyboard open, answer a permission, Recover, Stop | Targets of 44 px, the box above the keyboard |
| VoiceOver and TalkBack | Send a message and let the agent answer | Status announced once, not word by word |
| The real tunnel | On the phone, switch Wi-Fi to cellular with two messages waiting | Waiting for connection, then both once in order |
| Laptop sleep and wake | Sleep during a turn with a held message | The message goes once after waking, or stays visible |
| A real Codex turn | `node scripts/smoke-conversation.mjs --codex`, with a Codex profile you accept using | The turn is read, Send is not offered |
| Cursor signed in | Run one turn in a Cursor session and open it | It behaves as before |

No real Codex turn was run: the wrapper does not isolate its profile. Codex and Cursor are covered here only by
their existing unit tests, which pass.
