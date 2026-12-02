# MI against the approved V4: audit of 2026-12-02

Five auditors measured every element of the approved design (`docs/mi-2.0/design/mi-v4.html` and the per-screen `*-v4.html`) and of the app rendered from the e2e fixtures, at 1280, 1440 and 390, light and dark: box sizes, padding, gap, font, color, border, radius, icons, labels and order. 1663 elements: 581 match, 1060 differences, 22 owner decisions.

- `A-orquestador-board-list.md`, `B-panel-needs-history.md`, `C-main-movil.md`, `D-formularios.md`, `E-estados-dialogos.md`: the full reports (Spanish), one row per element with its V4 and app values.
- `audit.json`: every row that is not a match, each assigned to one bug ticket (`ticket` slug) by the file it touches, so no two tickets edit the same file. `tickets[]` lists each ticket with its owned files, its row IDs and the open decisions it must leave alone.
- `tools/`: the auditors' measuring scripts (Playwright specs and helpers), as a reference for the comparison spec. Their paths point at the auditors' scratch folders.

Known render trap: the V4 page keeps its own theme in localStorage `mi-v4-prefs`; to render it dark set `{"appearance":"dark"}` there too (or call `setAppearance('dark')`), not only `ami-theme`.

How a bug ticket uses this: read the rows of its slug in `audit.json`, open the V4 screen named in each row's section, and make the app match the V4 value. A row of an open decision stays as it is.
