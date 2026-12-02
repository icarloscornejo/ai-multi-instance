# MI 2.0 final validation (MI-27)

Specs: `web/e2e/MI-27.e2e.ts` plus the existing suite (headless Chromium, mocked API). Live checks: a disposable copy of the server on its own port and tmux socket, headless Chromium.

## Results

| Area | Result | How it was checked |
|---|---|---|
| Accessibility | Partly met, see open items | axe on the screens and states of the suite, plus Board, Needs you and History in light, dark and system (system emulated as dark) and the branch creation row in light and dark. Those added scans leave out `color-contrast` (the branch row also `region`). Keyboard open of a rail row, one `main` and one `h1`, Needs you announcements, reduced motion |
| Sizes | Met in emulation | 5, 15 and 30 children, two orchestrators, long labels, 15 manual instances and closed results at all 8 viewports |
| Scale and edge data | Met | The cases above. For invalid or missing session data MI-27 only checks that the session stays usable with no page errors. Stopped parent, stale, empty, loading and error states are covered by the MI-20, MI-25, MI-29 and states specs |
| Terminal, live | Met for a shell session | Input, Ctrl+C, helper ^C, Up and Enter, zoom after reload, resize, image paste, text paste, reconnect after a server restart, desktop and phone typing at once, `/dom` |
| Needs you with a real Claude dialog | Not verified | Claude stops at the folder trust prompt in a new folder; accepting it is a decision for the owner of the account |
| Real phone keyboard | Not verified | Needs a physical device |
| Screen reader speech | Not verified | Only the live region content was checked |

Of the helper keys, Esc, Tab, Shift+Tab and Down were pressed with no page errors, but their effect was not asserted.

## Fixed here

- A session that closes just before midnight is notified: notifications read history from yesterday.
- Rail rows open from the keyboard and mark the current one.
- Landmarks, one `main` and `h1` per screen, names for the New instance fields and the base branch selector.
- Changes in who needs you are announced, also when the count stays the same.
- Placeholder text uses the secondary text color.
- Small text in the dim color (`text3`, 3.2 to 3.6:1 in light) uses `text2`. SVG icons, dots and borders keep `text3`, and no token value changed.
- Flaky tests: breakpoint banner width, New instance focus ring, MI-9 scroll. `typecheck:e2e` passes again.

## Open items (ticket candidates)

- No keyboard way out of the terminal: Tab belongs to the agent.
- Rail rows cannot be renamed or reordered from the keyboard.
- Focus in the session panel does not cycle: xterm cuts it, and no focus trap was added.
- Form field borders are about 1.4:1.
- Light amber `#9a6818` as text: 4.81:1 on white, 4.42 on `#f5f5f7`, 4.26 on `#f1f1f1`, 4.24 on `#f5f0e8` (AA is 4.5). Unchanged, pending a design decision.
- axe still reports `region` on the required update banner and the reset confirmation.
- `web/e2e/axe-baseline.json` has stale entries; the specs ignore them.
- The gate that runs outside the repo should add `npm run typecheck:e2e -w web`.
- Starting the server with a different `TMUX_TMPDIR` sweeps `ccdash-*` sessions on older tmux sockets. Do not start a second server from a checkout on a machine with live sessions.
