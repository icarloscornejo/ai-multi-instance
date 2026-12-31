# MI 3.0 Conversation View: UX reference (Editorial Workspace)

`conversation-view.html` is the first design and is not updated; the sections from Composer to States describe the product.

Open `conversation-view.html` from this folder in a browser (`open docs/mi-3.0/ux/conversation-view.html`). It needs no server, no network and no credentials. Everything it shows is fixture data.

The bar on top switches theme, viewport (wide 1440x900, narrow 1024x768, phone portrait 390x844, phone landscape 844x390), view and state. `?bare=1` draws only the app at the window size, for a real phone; it also takes `layout`, `theme`, `view` and `state`. In bare mode the window width, not `layout`, picks the phone or desktop shell. Rotating the phone needs a reload. Picking a state also shows the conversation.

Colors, radii and fonts are the tokens of `web/src/index.css` (the prototype draws Light and Dark only; the product follows every theme). Terminal is the default view. The tabs are Terminal and Conversation, plus Details on phones (on desktop Details is the right panel).

## Composer

- A textarea that grows up to 160 px, in one box with Attach, Stop and Send. Empty, it is one line with the three in the same row, phones included.
- With a keyboard Enter sends and Shift+Enter adds a line. On a touch screen Enter adds a line and Send sends.
- Enter never sends during an IME composition.
- Sending clears the box. The message shows in the thread, or above the box while it waits (MI holds it while the agent works).
- Recover, or Esc, takes the last held message back.
- Images are picked, pasted or dropped. "/" lists the commands; picking one only completes it.
- A draft found in the Terminal input raises a card: Replace and send, or Cancel.
- When sending is off a line above the box says why. The text is 15 px; on touch screens it is never drawn under 16 px, at any text size, so iOS does not zoom on focus.
- The draft lives in memory only: it survives view, tab, theme and session changes and is gone on reload. There is one per conversation.

## Tool rows

- One line per action: icon, what it did, result, chevron. Every action is closed, the one at work too, which stays on screen outside its group; it opens only when you open it and stays as you left it. A question waiting for its answer is the exception: it shows whole.
- Adjacent actions of a kind fold into a group. The plan and each subagent have their own block, and an answered question reads as an answer.
- A native `<details>`, so click, Enter and Space toggle it. At least 44 px tall on phones, at any text size.
- The detail is mounted only when the row is opened: a preview at most 140 px tall that scrolls inside without dragging the thread, then "View full output" (or diff, or input).
- The full view is a dialog up to 940 px or 94% of the window wide, with everything MI received and a copy button per field. Esc closes it and nothing else. Without clipboard access the text is left selected.
- A failed action shows the error line first. A cut by the server or the agent is stated, with its limit when it is known.

## Spacing

- Thread column and message box share one width, centered: 820 px by default, dragged by either edge on desktop from 360 px to the free space. Text size 70 to 120% scales the whole view; on a phone each step is one smaller (100% draws as 90% on desktop). 20 px side padding, 14 px on phones.
- Text 15 px with line height 1.55; 24 px between turns, 10 px between the rows of an agent's turn.
- Your messages are a bubble at the right of the column, at most 84% of its width, with "You" for screen readers only. The agent's text has no box and hangs on a timeline under its name.
- A phone has one row of 49 px: Back, the session name with the icon of its state, the icon tabs and the menu. In Conversation it lies over the thread and leaves while you read down; a small move up, reaching the start, the menu or a dialog, or focus on the row brings it back. In Terminal and Details it stays.
- Small text uses the secondary text color; the dim one misses AA contrast in light.

## Focus

- The app's ring: 2 px of ink, 3 px away; inside the tabs and the session list it is drawn inward.
- A pressed Stop leaves focus on the panel, and Retry of a failed message on the thread. Open Terminal moves it to the Terminal tab, or into the terminal when something is to be typed there.
- Phone dialogs take focus on their close button, keep Tab inside and give focus back to the button that opened them.

## Keyboard

- Tabs: only the selected one is in the Tab order; arrows, Home and End move and select.
- Tab order in Conversation: session rows, Inspector, the selected tab, tool rows, the state's buttons, composer, Attach, Stop, Send. On the phone it starts with Back, the session name (which opens Switch session), the selected tab and Menu, with no session rows.
- Escape closes a phone dialog. The desktop inspector is a toggled panel, as today: no Escape.
- Escape in the composer goes one step per press: close the command list, then take back the last held message, then stop the turn.
- With the on-screen keyboard open the app follows `visualViewport.height`, up to 767 px wide and on touch screens.

## States

| State | Composer | Buttons | Says |
|---|---|---|---|
| loading | none | none | a skeleton, after 300 ms |
| new conversation | on | none | the agent's mark, New conversation |
| idle | on | none | the thread |
| working | on, MI holds the message | Stop | Working, and for how long; a light goes around the box |
| waiting for conversation | none | Open Terminal | Waiting for conversation |
| read-only | none | Open Terminal | Conversation is read-only for this session, and why |
| needs-input | editable, Send off | Open Terminal; the request card's answers when answering is on | the pending request |
| stale | on, messages wait in the browser | Retry and Open Terminal when closed or failing | Updating, Reconnecting or Disconnected; showing the last content received |
| partial | on | Retry | Older history is missing |
| unsupported | none | Open Terminal | Conversation is not available for this session, and why |
| error | none | Retry, Open Terminal | Could not load the conversation |

A message not yet in the transcript says where it is: Waiting for connection or Queued above the box, Failed (Retry, Edit, Delete) or Not confirmed in the thread. After a Stop the agent confirmed, the composer says Interrupted and offers Continue.

Open Terminal only switches the view; it does not answer the request.

## Motion and reading

- A live answer fades in word by word, in under a second; lists, tables and code come in whole. A live action slides in over 180 ms. More than five rows waiting, or one waiting 500 ms, shows them all at once.
- History, older pages, a return to the tab and a reconnect never animate. A click or a key completes what is pending. With reduced motion nothing moves.
- Less than 35 px from the end the thread follows. From there on what is on screen keeps its place and Latest shows. Scrolling up while a row grows stops the following.

## Drawn only

Shown so the navigation reads as today's, but inert in the prototype: Needs you, Workspace, the orchestrator row, New instance, Appearance, History, Settings, the phone's Back, Needs you, Settings and Session actions buttons, and the phone key bar. The switcher's "+ New instance" row and the orchestrator's row are left out. The product keeps what they do; on phones Needs you, Settings and the session's actions are in the menu of the one row.

## Open questions

Asked with the prototype, kept as written then.

1. Tab order: the prototype puts Terminal first (it stays the default in the beta). Should Conversation move first once it is the default?
2. Phone landscape: today 844x390 is wider than the 767 px breakpoint, so it gets the desktop shell with the inspector closed, and only the first rows of the session list fit (it scrolls). Keep that, or use the phone header there too?
3. A child opened from Needs you or from a Board card shows in the side panel, with its own tabs. The proposal is that it gets the same Conversation tab and thread. Agreed?
4. Orchestrators have a Terminal/Board switch above the session tabs. Should Conversation stay a tab under "Terminal" there, or become a third option of that switch?
