# MI 3.0 Conversation View: UX reference (Editorial Workspace)

Open `conversation-view.html` from this folder in a browser (`open docs/mi-3.0/ux/conversation-view.html`). It needs no server, no network and no credentials. Everything it shows is fixture data.

The bar on top switches theme, viewport (wide 1440x900, narrow 1024x768, phone portrait 390x844, phone landscape 844x390), view and state. `?bare=1` draws only the app at the window size, for a real phone; it also takes `layout`, `theme`, `view` and `state`. In bare mode the window width, not `layout`, picks the phone or desktop shell. Rotating the phone needs a reload. Picking a state also shows the conversation.

Colors, radii and fonts are the tokens of `web/src/index.css` (Light and Dark only, not the gradient themes). Terminal is the default view. The tabs are Terminal, Conversation, Details.

## Composer

- A textarea that grows up to 160 px (less on short screens, so Send stays in view), with Send beside it.
- Desktop: Enter sends, Shift+Enter adds a line. Phone, portrait or landscape: Enter adds a line, Send sends.
- Enter never sends during an IME composition.
- Sending appends the message to the thread and clears the box.
- When it is off it says so, on a tonal surface. On phones the text is 16 px, so iOS does not zoom on focus.
- The draft lives in memory only: it survives view, tab, theme and session changes and is gone on reload. The prototype keeps one draft; the product keeps one per conversation.

## Tool rows

- One line per action: chevron, what it did, result. Collapsed by default; output only when expanded.
- A native `<details>`, so click, Enter and Space toggle it. 44 px tall on phones.
- The detail is mounted only when the row is opened: a preview at most 140 px tall that scrolls inside without dragging the thread, then "View full".
- The full view is a dialog up to 940 px or 94% of the window wide, with everything MI received and a copy button per field. Esc closes it and nothing else. Without clipboard access the text is left selected.
- A failed action shows the error line first. A cut by the server or the agent is stated, with its limit when it is known.

## Spacing

- Thread column up to 820 px, centered; 20 px side padding, 14 px on phones.
- Text 15 px with line height 1.55; 24 px between turns, 8 px inside a turn.
- Your messages sit on the right on a tonal surface (up to 85% wide). The agent's text has no box.
- Small text uses the secondary text color; the dim one misses AA contrast in light.

## Focus

- The app's ring: 2 px of ink, 3 px away; inside the tabs and the session list it is drawn inward.
- Stop and Retry move focus to the composer. Open Terminal moves it to the Terminal tab.
- Phone dialogs take focus on their close button, keep Tab inside and give focus back to the button that opened them.

## Keyboard

- Tabs: only the selected one is in the Tab order; arrows, Home and End move and select.
- Tab order in Conversation: session rows, Inspector, the selected tab, tool rows, the state's buttons, composer, Send. On the phone it starts with Inspector and Switch instance, with no session rows.
- Escape closes a phone dialog. The desktop inspector is a toggled panel, as today: no Escape.
- With the phone keyboard open the app follows `visualViewport.height`. The product does that only up to 767 px wide today, so landscape needs it extended.

## States

| State | Composer | Buttons | Says |
|---|---|---|---|
| idle | on | none | the thread |
| working | editable, Send off | Stop | Working |
| waiting | none | Open Terminal | Waiting for conversation |
| read-only | none | Open Terminal | Conversation is read-only for this session, and why |
| needs-input | off | Open Terminal | the pending request; no Approve or Deny |
| stale | off | none | Disconnected. Showing the last content received. |
| partial | on | none | Older history is missing |
| unsupported | none | Open Terminal | Conversation is not available for this session, and why |
| error | none | Retry, Open Terminal | Could not load the conversation |

Open Terminal only switches the view; it does not answer the request.

## Motion and reading

- A live answer fades in word by word, in under a second; lists, tables and code come in whole. A live action slides in over 180 ms. More than five rows waiting, or one waiting 500 ms, shows them all at once.
- History, older pages, a return to the tab and a reconnect never animate. A click or a key completes what is pending. With reduced motion nothing moves.
- Less than 35 px from the end the thread follows. From there on what is on screen keeps its place and Latest shows. Scrolling up while a row grows stops the following.

## Drawn only

Shown so the navigation reads as today's, but inert in the prototype: Needs you, Workspace, the orchestrator row, New instance, Appearance, History, Settings, the phone's Back, Needs you, Settings and Session actions buttons, and the phone key bar. The switcher's "+ New instance" row and the orchestrator's row are left out. The product keeps all of them as they are.

## Open questions

1. Tab order: the prototype puts Terminal first (it stays the default in the beta). Should Conversation move first once it is the default?
2. Phone landscape: today 844x390 is wider than the 767 px breakpoint, so it gets the desktop shell with the inspector closed, and only the first rows of the session list fit (it scrolls). Keep that, or use the phone header there too?
3. A child opened from Needs you or from a Board card shows in the side panel, with its own tabs. The proposal is that it gets the same Conversation tab and thread. Agreed?
4. Orchestrators have a Terminal/Board switch above the session tabs. Should Conversation stay a tab under "Terminal" there, or become a third option of that switch?
