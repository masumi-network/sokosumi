# Markdown files open as Documents

- Status: Accepted
- Date: 2026-12-02

Patrick asked for `.md` files to open in a real, clean editor that loads very fast. A file in Files that ends in `.md`, `.markdown` or `.txt` now opens at `/documents/[id]`.

## Decisions

- **The file is the document.** The editor edits the Drive file's text and saves the same file back. No second format, no sidecar. Opening and saving an unedited file changes no byte (`markdown-roundtrip.test.ts`: 60 repo files and ten edge cases, including CRLF).
- **CodeMirror 6 with live-preview decorations, not a rich-text tree.** The Markdown text stays the editor's document, so round trip is exact by construction; headings, emphasis, quotes, code and task boxes are styled in place and their markers hide away from the caret. Source mode is the same view without the decorations. A ProseMirror tree would need a Markdown parser and serializer that is lossless on HTML blocks, footnotes and odd spacing.
- **One read, no waterfall.** The page calls Core for the file's details and its text together in one private-cached read. It paints the Markdown read view from that text; the editor is a separate lazy chunk that takes the same place after first paint. A viewer who cannot write never gets a save, and the read view is all they ever load.
- **Saves are guarded by the revision.** `PUT /v1/drive/resources/{id}/content` takes the `ETag` the reader had in `If-Match` and answers 409 when the file moved. The write is a new version of the same resource, as a re-upload is, so tags, shares and the link survive. The page keeps unsaved text in IndexedDB per file and revision, and shows a non-blocking bar (Reload, Keep mine, Compare) on 409.
- **No new surface for agents.** The route takes a raw text body, which the JSON-only CLI and MCP runners cannot send. Soko Bot already replaces a file's text with `upload_file` and `overwrite`.
- **Files, not a tab.** New document and a click on a `.md` row are in Files. No new top-level tab.

## Considered options

- **A custom file format or a block database (Notion style).** Rejected: the file must stay plain Markdown that every other tool reads.
- **CRDT collaboration.** Rejected for now: last-writer conflicts are caught by the revision and shown; a CRDT is a larger bet than this page needs.
- **Rich text first (Tiptap).** Rejected: heavier chunk and a lossy round trip.
- **A `/documents` tab.** Rejected: Files already lists them; Cmd+K reaches the rest.

## Consequences

- Presence, comments, a Documents filter in Files, and "Open as document" from job outputs and chat are follow-ups; the page leaves room for them.
- Check-then-write in Core can let two saves in the same few milliseconds both pass `If-Match`; a row lock closes it if that ever shows up.
