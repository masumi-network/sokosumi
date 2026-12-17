# MCP UI Package Agent Guidelines

The MCP Apps views for Sokosumi's MCP server ([ADR 0083](../../docs/adr/0083-mcp-ui-is-an-optional-rendering-of-a-tool-result.md)). Each view renders one tool result inside a host (Claude, ChatGPT) in a sandboxed iframe.

## Contract

- `src/views/<id>/` holds one view: `index.html`, `main.tsx` (calls `mountView`) and its components. Add a view together with its show tool in Core's `ui-tools.ts`; `ui-tools.test.ts` fails on a view no tool shows.
- `pnpm --filter @sokosumi/mcp-ui build` (`scripts/build.ts`) builds each view into one self-contained HTML file, `dist/views/<id>.html`: inline JS and CSS, nothing fetched at render time. It writes the registry Core imports:

  ```ts
  import { MCP_UI, type UiId } from "@sokosumi/mcp-ui";
  MCP_UI["tasks-board"].uri; // "ui://sokosumi/tasks-board.<hash8>.html", hashed from the HTML
  MCP_UI["tasks-board"].html;
  ```

- Every runtime dependency is bundled into the HTML, so the package has only dev dependencies. Core gets strings.

## The shell (`src/shell/`)

- `mountView(id, { schema, isEmpty, empty, refreshTool, refreshArgs, displayModes, children })` connects to the host (`ui/initialize`), validates the tool result's `structuredContent` with `schema`, and shows a skeleton, the error state (error result, cancelled call, or a result the schema rejects), the empty state (`empty` names its text), or the view.
- `context.refresh()` re-runs `refreshTool` (the data twin) with the call's arguments, and `refreshArgs` over them, through the host (`tools/call`) and shows the new result; a failure keeps the last one. It is absent when the host offers no `serverTools` or never sent the arguments. When the server answers "Unknown tool" (the twin's toolset is off), `context.missingTool` names it, and the view says which toolset to add (SOKD-419). `context.refreshStatus` is the HTTP status on the last refresh's error result, until one succeeds.
- `refreshArgs` repeats the twin arguments the show tool always sends (`args` in Core's `ui-tools.ts`), such as the board's `includeDescription: "false"` (SOKD-496), so a refresh returns the same light result.
- `displayModes` declares the modes a view supports, such as `fullscreen`; `context.displayMode` and `context.availableDisplayModes` come from the host.
- A theme-only host-context change flips the view between light and dark. Check it with the harness's `&retheme`.
- `context.input` holds the tool call's arguments, such as the agent id the hire form calls tools with.
- `SchemaForm` (`src/shell/SchemaForm.tsx`) renders an agent's input schema (`input_data` or `input_groups`) as fields with inline errors, and returns Core's `inputData` (options as indices, as on Web). File fields send people to Sokosumi. Hosts sandbox views without `allow-forms`, so a `<form>` never submits: the button and Enter run the check instead.
- Theme: views use Sokosumi's own style, as on Web, in every host (ADR 0083 amendment, SOKD-475). Only light or dark follows the host's `theme`; its style variables and fonts are ignored. `tokens.css` holds Sokosumi's tokens, copied from `apps/web/src/app/globals.css`, and `tokens.test.ts` fails when they drift. Change a value in Web first, then here. Use Web's utility names (`bg-card-background`, `text-muted-foreground`, `bg-status-working`, ...).
- Font: `font.ts` loads the embedded Inter subset (`fonts/`) from bytes with `FontFace`; the spec's default CSP blocks `data:` fonts. The harness applies that CSP, and a screenshot fails when Inter did not load.
- Primitives: `ui.tsx` has Web's buttons (`PrimaryButton` for the one Iris action; `Button` with `outline`, `ghost` and `destructive`), `Badge`, `StateMessage` (Web's EmptyState) and a `Skeleton` per layout (`mountView`'s `skeleton`: `cards`, `detail` or `form`). `status.tsx` has Web's status marker and chip; `views/task.tsx` maps Task statuses onto it and adds the priority glyph, avatar and due badge. Glyphs come from `lucide-react`, as on Web; Social's brand marks are inline SVG copied from Web.
- Markdown: `Markdown.tsx` renders record Markdown (descriptions, comments, Job results and questions) as React elements: raw HTML stays text, images show their alt text, links open only under `webBaseUrl`.
- Size: the App reports its height to the host (`autoResize`).
- Text: every string goes through `t()` from `messages/en.json`. Dates go through `formatDateTime`, which uses the host's locale and time zone.
- Links: open only URLs that pass `isUnderBase(url, context.webBaseUrl)`, through `context.app.openLink`.
- A step only a person takes: an error result with `kind: "person_approval_required"` shows the shell's `approval` state, with "Review in Sokosumi" for its `details.webUrl` when that is under `webBaseUrl` (ADR 0077). No view has an approve control.
- Job input (SOKD-423): while a Job is `input_required`, the job-status view loads the question with `jobs_input_request`, renders it with `SchemaForm`, and answers with `jobs_input` and the request's `eventId`. Answering spends nothing, so the submit is its only confirm. Polling holds only while the answer is in flight, so an answer given elsewhere still shows.
- Selection: the board tells the model which Task the person selected with `ui/update-model-context`, a fixed sentence and the Task's reference. ChatGPT did not pass that to the model in the SOKD-465 check, so where `window.openai.setWidgetState` exists the board writes the same sentence as `modelContent` too (SOKD-497). If a host shows neither to the model, the person names the Task.
- Hire from Browse agents: a host may answer `ui/message` before the person allows the message (Claude.ai does), so the view says it was sent to the conversation and keeps Hire ready; after a decline the person clicks it again.
- `SchemaForm` labels a field the agent named only by its key (`name` equal to `id`, such as `mediaType`) in words (`Media type`).
- Task views share `src/views/task.tsx`: the assignee, initials, status words (`task.status.*`) and the Task's Web URL.

## CMO.xyz's views (`src/cmo/`, `src/views/cmo-<name>/`)

- A `cmo-<name>` view is CMO.xyz's, for its own MCP server (ADR 0083's 2026-12-17 amendment). The build puts it in `CMO_MCP_UI` under `ui://cmo/<name>.<hash8>.html`; `MCP_UI` holds only Sokosumi's. Core's `apps/core/src/lib/cmo-mcp/views.ts` serves them, and each needs its show tool in `cmo-mcp/server.ts`.
- `mountCmoView` (`src/cmo/shell.tsx`) is `mountView` in CMO's look: `cmo.css` over CMO's tokens (`src/cmo/tokens.css`, copied from `apps/cmo/src/app/globals.css`; `tokens.test.ts` fails on drift), Inter plus Dela Gothic One for the one headline (`src/cmo/font.ts`), and CMO's own error, empty and person states. Both brands share `BrandedShell`.
- Follow `apps/cmo/design-system.md` and `apps/cmo/DESIGN.md`: `CmoButton` stands on the Iris shadow (`cmo-button`) and the one that answers the view is `primary`; a 1px `border-line` on every box; Iris, green and yellow only as fills; network tiles on `bg-net-*` under a black mark; "strategy", never "plan", for the month.
- Nothing names Sokosumi: words come from `messages/cmo.en.json` through `ct()`, and links open only under `_meta.cmo.webBaseUrl` (app.cmo.xyz). Never import `shell/text.ts`'s `t` or `Shell.tsx` into a CMO view; the build test fails when the HTML contains "sokosumi".

## Rules

- No `innerHTML`, `outerHTML`, `insertAdjacentHTML` or `dangerouslySetInnerHTML`. Biome fails on them here (`biome-plugins/no-raw-html.grit`). Record text renders as React text.
- No fetches, remote images, fonts or CSP domains. Data arrives only as tool results.
- No approve, publish, send or resume control (ADR 0077). A view that spends credits has its own two-step confirm.
- One Iris `PrimaryButton` per view; everything else is a neutral `Button`, and an irreversible confirm is `destructive`. Targets are at least 44px (`min-h-11`), focus is visible, and a view works from 320px.

## Harness

`pnpm --filter @sokosumi/mcp-ui harness` serves the host harness at `http://localhost:5173/?view=tasks-board&fixture=default&theme=dark`; `pnpm --filter @sokosumi/mcp-ui screenshots` writes Playwright screenshots, light and dark, 320/402/768px and a theme switch, into `screenshots/`. Use Playwright's own Chromium (`pnpm exec playwright install chromium`): the system Chrome (159, December 2026) shoots the sandboxed iframe at half scale, so only the view's top-left quarter shows. Both read `dist/`, so build first. Fixtures live in `harness/fixtures.ts`; add one per state a view has. A fixture's `host` sets host context such as `displayMode`; the `default` and `fullscreen` fixtures, and any with `allWidths`, are shot at every width. `calls` answers the view's `tools/call` by tool name (a result, `"pending"` or `"fail"`; `false` offers no `serverTools`), and `play` fills fields and clicks buttons before the shot, for states such as confirm and submitting. Set `PLAYWRIGHT_CHANNEL=chrome` only when Playwright's own browser cannot be downloaded, and expect that cropping.
