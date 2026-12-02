# AI Multi-Instance - Final redesign implementation guide for Claude Code

## Purpose

Implement the approved visual redesign in the existing application codebase using the HTML files in this folder as the visual source of truth.

This is an **implementation task, not a redesign task**. The visual direction has already been selected. Claude Code should reproduce the approved HTMLs in the existing React/component architecture while preserving the application's current behavior, state management, API usage, terminal integration, routing/history behavior, validation, polling, update logic, keyboard handling, and error handling.

Do **not** replace the application with the static HTML files. Use them as reference snapshots and translate the design into the existing components.

---

## Approved design direction

### Visual identity

- Primary theme: **Light mode**.
- Secondary theme: **Dark mode**.
- Brand language: **monochromatic** - white, black, and neutral grays.
- Do not restore the previous orange Claude-oriented branding.
- Do not replace orange with a new global brand color.
- Semantic colors may be used only where they communicate state, such as success, warning, destructive/error, connection, or provider-specific status when the existing product requires it.
- Typography should remain system-first and SF Pro-like (`system-ui`, `-apple-system`, etc.), with monospace for terminal and technical content.
- Avoid decorative gradients, neon, heavy glassmorphism, oversized SaaS cards, and generic dashboard styling.

### Chosen layout families

- **Desktop main experience:** Sidebar Workbench.
- **Mobile home:** Sidebar Workbench adapted for mobile.
- **Mobile terminal:** Editorial Split.
- The terminal remains the primary working surface.

---

## Files in this handoff

The 17 HTML files correspond to the major UI states already represented by the application:

| Reference | App state | Main implementation sources |
|---|---|---|
| `01-login.html` | Password gate | `App.tsx`, `GateScreen.tsx` |
| `02-setup.html` | First-run setup | `SetupScreen.tsx`, `providerOptions.ts`, `ui.ts` |
| `03-main.html` | Desktop configured app | `App.tsx`, `TabBar.tsx`, `TerminalView.tsx`, `Sidebar.tsx` |
| `04-new-instance.html` | New instance modal, desktop | `NewInstanceModal.tsx`, `Modal.tsx`, `BranchSearchModal.tsx`, `ResumeSessionModal.tsx` |
| `05-settings.html` | Desktop settings | `SetupScreen.tsx`, `theme.ts`, `keyBar.ts`, `ui.ts` |
| `06-update.html` | Update modal over app/terminal | `UpdateScreen.tsx`, `UpdatePopover.tsx`, `RequiredUpdateBanner.tsx`, `ResetConfirmModal.tsx` |
| `07-connection-lost.html` | Initial-load connection loss | `ConnectionLostScreen.tsx`, `RetryRing.tsx` |
| `08-server-error.html` | Initial-load server error | `ServerErrorScreen.tsx`, `RetryRing.tsx` |
| `09-login-mobile.html` | Mobile password gate | same behavior as login |
| `10-setup-mobile.html` | Mobile first-run setup | same setup logic, mobile omissions preserved |
| `11-main-mobile.html` | Mobile home | `MobileHome.tsx`, `InstanceCard.tsx` |
| `12-mobile-terminal.html` | Mobile terminal | `MobileTerminalChrome.tsx`, `MobileKeyBar.tsx`, `TerminalView.tsx` |
| `13-new-instance-mobile.html` | New instance modal over Mobile Home | same New Instance component family |
| `14-settings-mobile.html` | Mobile settings | `SetupScreen.tsx`, `theme.ts`, `keyBar.ts` |
| `15-update-mobile.html` | Update modal over mobile terminal | same Update component family |
| `16-connection-lost-mobile.html` | Mobile initial-load connection loss | retry screen family |
| `17-server-error-mobile.html` | Mobile initial-load server error | retry screen family |

`index.html` is only a visual review index and is not part of the production application.

`context.md` contains the original screen/state mapping and important behavioral constraints. Where this implementation guide records a later approved correction, **this guide wins for the redesign implementation**.

---

## Important approved corrections to preserve

### Update is an overlay/modal

For this redesign, **Update must appear as a modal/overlay above the current app context**, with the terminal/application still visible behind it.

This applies to:

- `06-update.html` on desktop.
- `15-update-mobile.html` on mobile.

Do not implement the approved redesign as a standalone full-screen Update page. Preserve all existing update logic and states; only the presentation changes to the approved modal treatment.

### Mobile New Instance is a modal over Mobile Home

`13-new-instance-mobile.html` must preserve the Mobile Home behind the New Instance modal. Do not convert it into a separate full-screen form.

### Mobile Settings remains its own screen

`14-settings-mobile.html` is a dedicated settings state/screen. Preserve:

- Appearance options: Light / Dark / System.
- Configurable/sortable helper keys.
- Mobile omission of LAN/tunnel controls.

### Connection lost and server error are initial-load states

`16-connection-lost-mobile.html` and `17-server-error-mobile.html` are not overlays over the dashboard. They represent initial-load failure states.

The same principle applies to desktop `07` and `08`.

### Server Error is monochromatic

The approved Server Error treatment is neutral black/white/gray. Do not reintroduce orange or a warm brand accent. Error meaning can be communicated with copy, iconography, retry state, and restrained semantics without making the screen look Claude-branded.

---

## Functional invariants - do not change

The redesign must not alter the following behavior.

### App and responsive model

- There is one browser route (`/`) and `App.tsx` selects mutually exclusive UI states.
- The mobile breakpoint remains at the existing application breakpoint (currently represented as 767px in the design context).
- Desktop and mobile are **not** the same layout simply resized.
- Desktop uses desktop tabs/terminal/sidebar behavior.
- Mobile uses a dedicated Mobile Home and a separate Mobile Terminal navigation state.

### Desktop instances/tabs

Preserve:

- Selecting instances.
- Reordering tabs/instances.
- Renaming by double-click where currently supported.
- Closing instances.
- Plus/New Instance action.
- Existing instance state and persistence behavior.

The approved Sidebar Workbench design may change how these controls are visually arranged, but not what they do.

### Terminal

Preserve:

- Existing terminal implementation and lifecycle.
- Per-instance zoom persistence.
- Terminal focus behavior.
- Resize behavior.
- Mobile `visualViewport` handling while the iOS keyboard is open.
- Configurable helper-key bar above the mobile keyboard.

Do not replace the real terminal with a custom faux terminal component.

### Mobile terminal navigation

Preserve:

- Back returns to Mobile Home.
- Instance switcher control.
- Overflow/actions/settings control.
- Helper keys.
- Existing browser-history behavior.

### Mobile Home

Preserve:

- Instance cards open their terminal.
- Long press exposes delete where currently implemented.
- Floating plus/new-instance behavior, including its existing hidden state when there are no instances.

### Sidebar/status data

Preserve:

- Provider status polling.
- Git status polling.
- Conditional metrics based on provider availability.
- Current data sources and refresh behavior.

The HTML contains mock data; never hardcode those values into production.

### New Instance

Preserve:

- Searchable source/location/branch picker.
- Checkout and new-branch actions.
- Agent/provider-specific model and effort controls.
- Shell-only behavior that hides advanced agent controls.
- Duplicate-name validation.
- Existing resumable-session flow and resume/start-fresh confirmation.

### Setup

Preserve:

- Sortable locations.
- Debounced path validation.
- Requirement for at least one valid path.
- Requirement that at least one agent remains enabled.
- Desktop two-column behavior at the existing breakpoint.
- LAN and remote-access controls only where the current application allows them.
- All Cloudflare tunnel states, QR/URL display, warning/error states, controls, and logs.
- Mobile omission of LAN/tunnel controls.

### Settings

Preserve:

- Reuse of existing setup/settings logic where the current architecture does so.
- Existing locations.
- Cancel/save behavior.
- Desktop LAN/tunnel visibility rules.
- Mobile Appearance and helper-key configuration.
- Theme persistence and System behavior.

### Update

Preserve every existing update state and action, including:

- Checking.
- No connection.
- Up to date.
- Update available.
- Applying.
- Pending restart.
- Blocked/diverged.
- Reset confirmation for local-only commits.
- Required-update countdown/banner behavior.
- Auto-apply behavior where currently supported.
- Desktop commit comparison layout and mobile vertical comparison behavior.

Again: preserve the logic; change only the approved presentation to a modal over the current app context.

### Connection/retry screens

Preserve:

- Initial display delay.
- Automatic retries/backoff.
- Immediate retry when the app wakes or the network returns.
- Existing distinction between connection loss and server/HTTP failure.

---

## Recommended implementation order

### 1. Audit before editing

Before touching code, inspect the actual current implementation of all files referenced in `context.md` and any CSS/theme modules they depend on.

Do not infer component APIs from the HTML snapshots.

Document internally:

- Existing component boundaries.
- Theme/token ownership.
- Responsive breakpoints.
- Shared modal/button/input primitives.
- Terminal sizing/layout dependencies.
- Which states are controlled by `App.tsx` versus local components.

### 2. Introduce/refine the design tokens first

Create or consolidate neutral design tokens in the project's existing styling system rather than scattering literal colors throughout components.

The token system should cover at minimum:

- App background.
- Primary and secondary surfaces.
- Elevated surface.
- Primary/secondary/tertiary text.
- Separator/border.
- Hover/pressed/selected states.
- Focus ring.
- Primary contrast action.
- Semantic success/warning/error states.
- Terminal background/text/secondary text.
- Modal scrim and shadow.
- Radius scale.
- Spacing scale where useful.

Implement Light first, then the equivalent Dark values. Preserve the application's existing `Light / Dark / System` preference behavior instead of inventing a new theme mechanism.

### 3. Implement the main shell

Start with:

1. `03-main.html` desktop.
2. `11-main-mobile.html` Mobile Home.
3. `12-mobile-terminal.html` Mobile Terminal.

These three establish the design language used by every other state.

For desktop, reproduce the approved Sidebar Workbench composition using the existing instance/tab behavior. If the current `TabBar` abstraction assumes a horizontal tab strip, refactor presentation carefully while retaining reorder/rename/close semantics.

For mobile terminal, reproduce the approved Editorial Split treatment without breaking `visualViewport`, helper keys, browser history, or terminal sizing.

### 4. Implement shared overlays and forms

Then implement:

- `04-new-instance.html` and `13-new-instance-mobile.html`.
- `06-update.html` and `15-update-mobile.html`.

Prefer existing `Modal` infrastructure. Extend styling/composition rather than introducing duplicate modal systems unless the current architecture makes that impossible.

### 5. Implement setup/settings pair

Implement:

- `02-setup.html` / `10-setup-mobile.html`.
- `05-settings.html` / `14-settings-mobile.html`.

Avoid duplicating SetupScreen logic between desktop and mobile. Use responsive composition and existing conditional sections.

### 6. Implement login and retry states

Finish with:

- `01` / `09` login.
- `07` / `16` connection lost.
- `08` / `17` server error.

These should share the same typography, spacing, controls, and neutral visual system as the main app.

---

## Component strategy

Prefer adapting the existing component graph over creating page-specific copies.

Good targets for shared visual primitives, when compatible with the existing codebase:

- Buttons / icon buttons.
- Inputs / selects / segmented controls.
- Status chips.
- Modal shell and scrim.
- Section headers.
- List rows.
- Instance navigation rows/cards.
- Metric rows.
- Retry indicator.
- Theme-aware surface tokens.

Avoid over-componentizing tiny one-off decorative fragments. The goal is consistency without turning the redesign into a framework rewrite.

---

## HTML fidelity rules

Treat the HTMLs as the visual source of truth for:

- Layout proportions.
- Spacing rhythm.
- Typography hierarchy.
- Surface treatment.
- Border/radius treatment.
- Control placement.
- Desktop/mobile composition.
- Modal size and placement.
- Information density.

Do not treat the HTML mock values as production data.

Where an HTML is static but the production UI has multiple runtime states, preserve every real runtime state and apply the new visual system to each one.

If implementation reality conflicts with a snapshot in a way that affects functionality, preserve functionality first and adapt the visual treatment without deleting behavior.

---

## Dark mode

Dark mode is secondary but must be fully supported.

Requirements:

- Do not merely invert colors.
- Keep hierarchy through subtle surface separation and borders.
- Avoid pure-white large surfaces in Dark.
- Avoid glowing borders or neon accents.
- Keep the terminal visually integrated with the application but still clearly the main technical surface.
- Ensure selected/active states remain obvious without relying on a brand color.
- Maintain WCAG-appropriate contrast for text and interactive controls.

---

## Responsive expectations

Reference viewport targets used during design review:

- Desktop: **1440 × 900**.
- Mobile: **390 × 844**.

Do not hardcode the application to these exact dimensions. Use the existing responsive model so intermediate widths remain usable.

Test at minimum:

- 1440 × 900.
- 1280 × 800.
- 1024 × 768.
- Around the desktop/mobile breakpoint on both sides.
- 390 × 844.
- 375 × 812.
- A mobile viewport with the software keyboard open.

---

## Validation checklist

Before considering the implementation complete, verify all of the following.

### Visual

- [ ] Light mode matches the approved HTML direction.
- [ ] Dark mode is complete and consistent.
- [ ] No legacy orange branding remains.
- [ ] No arbitrary replacement brand accent was introduced.
- [ ] Desktop uses Sidebar Workbench composition.
- [ ] Mobile Home follows the approved Workbench direction.
- [ ] Mobile Terminal follows Editorial Split.
- [ ] Terminal remains the dominant work surface.
- [ ] Update appears as a modal over the current app/terminal context.
- [ ] Mobile New Instance appears over Mobile Home.
- [ ] Server Error is monochromatic.

### Functional regression

- [ ] Password gate still behaves identically.
- [ ] Setup validation/sorting/agent requirements still work.
- [ ] Tabs/instances can still select/reorder/rename/close as before.
- [ ] New Instance logic and validation still work.
- [ ] Terminal renders/resizes/focuses correctly.
- [ ] Per-instance terminal zoom still persists.
- [ ] Mobile back/switcher/overflow still work.
- [ ] Helper keys still work and remain configurable.
- [ ] Mobile keyboard/`visualViewport` behavior still works.
- [ ] Provider/Git polling still works.
- [ ] Settings persistence still works.
- [ ] Light/Dark/System still work.
- [ ] Update states/actions/countdown/reset flow still work.
- [ ] Connection retry/backoff/wake/network handling still works.
- [ ] No API contract or backend behavior changed as part of the redesign.

### Code quality

- [ ] No mock HTML data was hardcoded into app logic.
- [ ] No external font/network dependency was copied from the snapshots.
- [ ] Styling uses the project's design-token/theme system.
- [ ] Shared components remain shared where appropriate.
- [ ] No duplicate desktop/mobile business logic was introduced unnecessarily.
- [ ] Existing tests pass.
- [ ] Add/update targeted tests only where a structural refactor changed component behavior or presentation contracts.

---

## Explicit non-goals

Do not use this redesign task to:

- Change backend endpoints.
- Change provider logic.
- Change session semantics.
- Change Git behavior.
- Change update mechanics.
- Redesign the data model.
- Replace the terminal library.
- Rewrite routing.
- Introduce a new state-management library.
- Add animations that alter perceived responsiveness.
- Add a new design framework unless the project already uses it and doing so is necessary.
- Rebrand the application around Claude, Codex, or any other individual provider.

---

## Suggested Claude Code execution approach

1. Read `context.md` and all 17 HTML references.
2. Inspect the corresponding current React/TypeScript/CSS source files before proposing edits.
3. Make an implementation plan grouped by shared foundations and screen families.
4. Implement the token/theme foundation first.
5. Implement `03`, `11`, and `12` and compare them against the reference HTMLs.
6. Propagate the system to modals, setup/settings, and retry states.
7. Run the existing test/typecheck/lint/build commands from the repository.
8. Manually verify the key responsive states and modal layering.
9. Search the edited frontend for legacy orange/Claude-brand color values and remove any that are purely visual branding rather than meaningful provider-specific content.
10. Finish with a concise summary of changed components, any structural refactors, test results, and any visual differences that were required to preserve real application behavior.

The target is a **visual-system migration with zero intentional functional change**.
