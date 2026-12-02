# Tables are a sheet, in a tab of their own; Contacts wear the same chrome

- Status: Accepted
- Date: 2026-12-01

Patrick asked for Tables to be at least as usable as Google Sheets, and more minimal. The first cut kept the old surface (a card, a five-button toolbar, a checkbox gutter, per-cell focus) and added behaviour; he was right that it still read as the old table. This record fixes the model the rebuilt surface stands on.

## Decisions

- **The grid root holds focus, cells do not.** `SheetGrid` is one `role="grid"` scroll box with `aria-activedescendant`. A cell is never a tab stop, so rows can be virtualised (`@tanstack/react-virtual`, rows only) without losing the cursor. Editing is an input laid over the cursor cell; Enter, Tab and Escape end it and hand focus back.
- **Selection is one range.** `Selection` is an anchor and a focus (`sheet-selection.ts`). Click, shift-click, drag, shift+arrows, Ctrl/Cmd+arrows to a data edge, a header click (column) and a gutter click (row) all produce it. The status bar reads the range, never the DOM.
- **Writes are batches, and the page shows them first.** Every edit, paste, fill, clear, delete and move is one `POST /rows` call (at most 100 changes, so larger pastes go as several, `sheet-batch.ts`), shown at once in the cached pages and confirmed by the response. A failure drops the preview and the next read puts the saved rows back. Rows keep Core's idempotent key and version check, so a conflict is an error, never a lost value.
- **Undo is the session's, kept in the browser.** `sheet-undo.ts` keeps steps of `{rowId, columnId, before, after}`; a null column is the archived flag, which is how a delete and an undone insert work. Undo sends the opposite patch with the rows' current versions. It does not outlive the page and does not undo column changes.
- **Delete a row is archive.** Rows leave the grid and come back with Undo or "Show archived rows". Nothing is destroyed.
- **Rows load by cursor, 100 at a time, on scroll.** Only a short list is polled (every 3 seconds); a long one refreshes after its own writes. Core still caps a page at 100 rows, a CSV import at 10,000 rows and a batch at 100 changes.
- **Quiet per-table preferences stay in the browser.** Row height (compact 24, comfortable 32, tall 48) and the number of frozen columns are saved per table in `localStorage`. They are not part of a saved view; Core's view model has filters, a sort and hidden columns only.
- **Filters gain operators in Core.** `tableFilterSchema` adds `not_equals`, `starts_with`, `gt` and `lt`. Numbers compare as numbers, dates (YYYY-MM-DD) as text; a greater-than and a less-than on one column make a range.
- **A paste wider than the table adds columns.** Their ids are chosen on the page and their types are read from the pasted values (`sheet-columns.ts`); the column update goes first, then the values.

- **Tables are a tab, not a Files view.** Records now reads Contacts, Tables, Files. `/tables` lists them (one toolbar, a quiet three-column list, New table, Paste from a spreadsheet) and `/tables/[id]` is the sheet. `/drive/tables/:id` and `/drive?view=tables` redirect (308) in `next.config.ts`; Core, Soko Bot and web links now write `/tables/...`. Files keeps "Open as table" on a file and no longer lists tables. The code stays under `app/(app)/drive/tables/` so the many `@/app/drive/tables/...` imports do not move.
- **Contacts take the chrome, not a rewrite.** The Contacts page was already a grid with inline editing, and carries lists, companies, the map, Find people, imports, merge and a detail panel. It keeps all of that and takes the sheet's look: full-bleed under the app bar, 32 px rows and header, no hover tint, quiet ghost controls, the status line as the grid's footer. The feature inventory is `contacts-feature-inventory.md`. Group by, a column menu and fill on Contacts need the data model the Tables work did not touch and are not here.
- **A paste can start a table.** `planPastedTable` reads TSV from the clipboard into typed columns (number, date, checkbox, link, email, a select when a few short labels repeat) and creates the table through the same batch path as an import. CSV import uses the same detection.

## Considered options

- **Keep per-cell focus and the old `TableCell`.** Rejected: it cannot virtualise, and a range across cells that come and go has no focus to hold.
- **A grid library (AG Grid, Handsontable, glide-data-grid).** Rejected: the brief is the app's own minimal look and its own write path; a library would bring its own selection, clipboard and styling to undo.
- **Server-side undo (`POST /undo` by batch).** Kept for History. The session undo needs no round trip and covers paste, fill and delete as one step.

## Consequences

- Deleting a column, changing the type of a populated column, group by, a multi-column sort, per-column number and date formats, freezing as part of a saved view and presence (other people's cursors) need Core work and are not here.
- The old row drag handles are gone. Rows move with the context menu or Alt+Arrow, and only while no sort or filter is set.
- The dense old editor tests (`table-review`, `table-cell`) asserted the replaced chrome and were removed; the logic modules and the hook have their own tests.
