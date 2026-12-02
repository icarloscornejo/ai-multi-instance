# AI Multi-Instance design export

The frontend has one browser route (`/`). The files below capture the major mutually exclusive UI states selected by `App.tsx`. Mock instance, terminal, Git, status, and update data is visual-only. HTML files embed the Inter and JetBrains Mono fonts and all CSS; they make no network requests.

## 01-login.html

Route:
- / (shown after any API 401 when the dashboard password gate is enabled)

Main sources:
- web/src/App.tsx
- web/src/components/GateScreen.tsx
- web/src/index.css

Important behavior:
- The page is intentionally only a password input and Go button; there is no card or logo.
- Errors appear between the input and button. The button is disabled for an empty password or while submitting.

## 02-setup.html

Route:
- / (first run when config.configured is false)

Main sources:
- web/src/App.tsx
- web/src/components/SetupScreen.tsx
- web/src/providerOptions.ts
- web/src/ui.ts
- web/src/index.css

Important behavior:
- Desktop becomes two columns at 900px; narrower layouts stack. Mobile omits LAN/tunnel controls.
- Locations are sortable, validated after a debounce, and require at least one valid path. At least one agent must remain enabled.
- LAN and remote-access controls render only on the ai.local desktop hostname. Tunnel states include stopped, password-required, starting phases, running QR/URL, warning/error, and logs.

## 03-main.html

Route:
- / (configured app)

Main sources:
- web/src/App.tsx
- web/src/components/TabBar.tsx
- web/src/components/TerminalView.tsx
- web/src/components/Sidebar.tsx
- web/src/components/MobileHome.tsx
- web/src/components/InstanceCard.tsx
- web/src/index.css

Important behavior:
- At the mobile breakpoint (767px), desktop tabs/terminal/sidebar are replaced by a dedicated card-based home screen.
- Desktop tabs can be selected, reordered, renamed by double-click, and closed; the plus button opens New instance.
- The sidebar polls provider/Git status. Which metrics appear depends on provider availability. Terminal zoom persists per instance.
- Mobile cards open a terminal and expose delete through a long press. The floating plus button is hidden when there are no instances.

## 12-mobile-terminal.html

Route:
- / (mobile terminal navigation state; represented with browser history, not a distinct URL)

Main sources:
- web/src/App.tsx
- web/src/components/MobileTerminalChrome.tsx
- web/src/components/MobileKeyBar.tsx
- web/src/components/TerminalView.tsx
- web/src/keyBar.ts

Important behavior:
- Back returns to mobile home. The stacked-rectangles control opens the instance switcher; the overflow control opens instance actions/settings.
- The helper-key bar is configurable and sits above the on-screen keyboard. The viewport follows iOS visualViewport height while the keyboard is open.

## 04-new-instance.html

Route:
- / (modal state over the configured app)

Main sources:
- web/src/components/NewInstanceModal.tsx
- web/src/components/Modal.tsx
- web/src/components/BranchSearchModal.tsx
- web/src/components/ResumeSessionModal.tsx
- web/src/providerOptions.ts
- web/src/ui.ts

Important behavior:
- Source opens a searchable location/branch picker and supports checkout or new-branch actions.
- Agent-specific model/effort fields change with the selected provider. Shell-only hides advanced agent fields.
- A duplicate name blocks launch. Existing resumable sessions trigger a resume-or-start-fresh confirmation.

## 05-settings.html

Route:
- / (full-screen settings state)

Main sources:
- web/src/App.tsx
- web/src/components/SetupScreen.tsx
- web/src/keyBar.ts
- web/src/theme.ts
- web/src/ui.ts
- web/src/index.css

Important behavior:
- Reuses SetupScreen with existing locations plus Cancel. Desktop can show LAN/tunnel sections on ai.local.
- Mobile adds Light/Dark/System and sortable helper-key preferences, and omits LAN/tunnel controls.

## 06-update.html

Route:
- / (full-screen update state)

Main sources:
- web/src/App.tsx
- web/src/components/UpdateScreen.tsx
- web/src/components/UpdatePopover.tsx
- web/src/components/RequiredUpdateBanner.tsx
- web/src/components/ResetConfirmModal.tsx
- web/src/ui.ts

Important behavior:
- On open it checks current versus remote commits. The comparison becomes vertical on mobile.
- States include checking skeletons, no connection, up to date, update available, applying, pending restart, blocked/diverged, and reset confirmation for local-only commits.
- Required updates can display a countdown banner and auto-apply unless blocked.

## 07-connection-lost.html

Route:
- / (initial-load failure state after a 1.5 second display delay)

Main sources:
- web/src/App.tsx
- web/src/components/ConnectionLostScreen.tsx
- web/src/components/RetryRing.tsx

Important behavior:
- Retries automatically with backoff and retries immediately when the app wakes or network returns.

## 08-server-error.html

Route:
- / (initial-load HTTP/server failure state after a 1.5 second display delay)

Main sources:
- web/src/App.tsx
- web/src/components/ServerErrorScreen.tsx
- web/src/components/RetryRing.tsx

Important behavior:
- Uses the danger-toned retry ring and retries automatically.

## Dedicated mobile snapshots

- 09-login-mobile.html mirrors 01-login.html at phone width.
- 10-setup-mobile.html mirrors first-run SetupScreen. LAN/tunnel controls are intentionally absent on mobile.
- 11-main-mobile.html mirrors MobileHome.
- 13-new-instance-mobile.html mirrors NewInstanceModal over MobileHome.
- 14-settings-mobile.html includes Appearance and Helper keys; LAN/tunnel controls are intentionally absent.
- 15-update-mobile.html uses the vertical commit comparison.
- 16-connection-lost-mobile.html and 17-server-error-mobile.html mirror the retry screens.

Desktop Setup and Settings embed scannable QR codes for mock LAN and active Cloudflare tunnel URLs, plus the running-tunnel warning and controls shown by the current UI.
