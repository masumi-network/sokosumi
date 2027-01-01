# Code conventions

Required when the matching trigger in [AGENTS.md](../../AGENTS.md) applies.
Commands and backticked paths are relative to the repository root unless stated otherwise.

This file holds what every change needs. Whether you write or review a change, also read each topic file it touches.

## Topic files

- [testing.md](./testing.md): writing, reviewing, converting, moving or fixing a test.
- [read-performance.md](./read-performance.md): writing or changing a `/v1` or `/auth` endpoint or its queries (warm p95 under 300 ms).
- [polled-reads.md](./polled-reads.md): a polled endpoint, a read that calls a provider or Blob, a stored copy, or a read cache.
- [concurrency.md](./concurrency.md): credits, row locks, writes that depend on another row, retried side effects, migrations, Prisma writes, Network defaults, self-service records, PostgreSQL tests.
- [background-work.md](./background-work.md): crons, syncs, queues, webhook settlement, fan-out, resumable jobs, paid or resource-heavy work, time budgets, prompt or context size fitters.
- [drive.md](./drive.md): anything that writes, lists, moves or deletes Drive files or folders.
- [security.md](./security.md): uploads, redirects, path checks, agent sandboxes, error redaction, native dependencies, attribution.
- [dependencies-and-builds.md](./dependencies-and-builds.md): dependency updates, `pnpm-workspace.yaml`, `turbo.json`, Vercel installs and `scripts/ci/vercel-install.mjs`, build or runtime variables.
- [core-route-patterns.md](./core-route-patterns.md): Core routes, including which writes to refuse and router wrappers.
- [core-data-access.md](./core-data-access.md): Core transactions, Network models, raw SQL, optional lookups.
- [web-ui.md](./web-ui.md): Web UI, effects, shared renderers, streaming fallbacks.
- [agent-surface.md](./agent-surface.md): CLI commands and MCP tools, including CLI writes.

## TypeScript Usage

- **TypeScript for product code.** Web and CMO set `allowJs`, so nothing rejects a new `.js` module; write product code in TypeScript. Existing build and tooling scripts (`*.mjs` configs, `scripts/`) stay JavaScript.
- **Enums**: use an `as const` map. Biome `noEnum` rejects a plain `enum`; review catches `const enum` and `declare enum`.
- **Interfaces**: Prefer interfaces over types. One exception: a shape written
  verbatim into a Prisma `Json` column must be an object type alias — see
  [Prisma JSON columns](../../.cursor/rules/prisma-json-columns.mdc)
- **Components**: Use functional components with TypeScript interfaces
- **Inference**: Leverage Prisma type inference when possible
- **Nested Prisma keys**: `tsc` does not flag a removed or misspelled key inside `select`, `include`, `omit` or `data` while a valid key sits beside it, because the literal becomes the method's type argument and skips the excess-property check. Add `satisfies Prisma.<Model>FindManyArgs` (or the matching `…Args`) where it matters, and after dropping or renaming a column `git grep` its name across `apps/core`, test mocks included; mocked-Prisma tests never run Prisma's runtime validation either.
- **Type assertions**: Reach for a single `as` only to narrow a known-safe type (e.g. auth context); otherwise use a typed API, a type guard, or schema validation. `biome-plugins/no-double-cast.grit` rejects `as unknown as` (and `<unknown>`, parenthesized forms) in Biome-included, non-test, non-declaration TypeScript under workspace `src/` (the override in `biome.jsonc`); review covers the rest.
- **Exhaustive switches.** Validate external values before switching on the supported union so unsupported input still gets the boundary's existing response.
- **One list per set of names.** When a union, an interface's keys and a runtime `Set` name the same things (CLI option names), keep one `as const` array and derive the rest from it (`(typeof NAMES)[number]`, a mapped type, `new Set(NAMES)`). Hand-written copies drift, and an index signature on the interface hides the drift from `tsc`.

## Naming & Patterns

- **Components**: PascalCase (e.g., `UserProfile`)
- **Types/Interfaces**: PascalCase (e.g., `UserData`)
- **Functions**: camelCase (e.g., `getUserData`)
- **Constants**: SCREAMING_SNAKE_CASE (e.g., `API_BASE_URL`)
- **Directories**: kebab-case (e.g., `user-profile`)
- **Prisma Models**: Singular (e.g., `User`, not `Users`)
- **Event Handlers**: Prefix with `handle` (e.g., `handleSubmit`)
- **Exports**: Prefer named exports
- **Functions**: Use `function` keyword for pure functions
- **Path-param schemas**: identical path-param schemas are shared from a `params.ts` (`apps/core/src/routes/v1/tasks/params.ts`); reviewers check it.

## Code Style

- **Imports**: Relative within features, use aliases (`@/lib/*`) otherwise
- **Components**: Default to Server Components; add `'use client'` only for browser APIs
- **React effects**: Follow the [Effects coding standard](./web-ui.md#effects).
- **Docs state the present.** A guide states current behaviour and status once; replace a stale line instead of appending a dated observation or correction, since git keeps the history. The change that finishes a `.scratch/` spec or ticket deletes it, after moving any decision recorded nowhere else.
- **Comments**: Write only facts the code cannot state. Do not narrate what the next line does or how the code got here. The repo runs comment-deletion sweeps across `packages/` and `apps/`, so narration comes back as rebase conflicts and gets deleted again.
- **Doc blocks**: A `/** */` block documents the declaration right below it. Move or delete it with that symbol, and leave a blank line between a module header and the first symbol's block.
- **Dead exports.** Check runtime callers before removing an export, including dynamic imports and package entry points that can escape a symbol search. Keep test-only aliases in tests and preserve assertions on production behavior. An export whose only caller is its own test is dead: delete both, plus whatever only it called, and move any assertion on a shared path to a live caller. A component or asset that only a design-system preview renders is dead too: delete it with its preview entry, its styles and the design doc's words for it.
- **Test-only props are dead.** A component prop that only tests pass keeps an unreachable branch looking covered. When a change removes the last production caller that passes one, delete the prop and its branch (unless an open PR's caller relies on it), and run any test that used it to set up other behaviour the way production renders. A prop no caller passes, or that every caller sets to the same value, is dead the same way: hard-code the value.
- **Old-shape fallbacks end with the old shape.** `tsc` does not flag a `??` or `if` that can no longer run. A field marked required in the generated client only describes the current contract: delete a compatibility fallback and its tests once you have evidence that no supported producer still emits the old shape, including older deployed releases, stored rows, cached responses and payloads the client builds itself.
- **A mode every caller hardcodes is dead.** When each production caller passes the same literal for a mode or option, the other branches are unreachable however well they are tested. Delete the option, its branches, and what only they used: factory config, caches keyed on that config, parsers and tests.
- **Replacements delete what they replace.** The change that swaps out a page, flow or caller also removes the stylesheet, script, route handler, prop and dependency only the old one used. Search the whole repository for a file's name before deleting it: docs and build recipes in other workspaces can use it as input.
- **A split moves the imports.** When code moves out of a module into its own file, point every importer and `vi.mock` at the new file in the same change. No `export … from` stays behind in the old module for old callers ([Avoid re-exports](../../.cursor/rules/avoid-re-exports.mdc)).
- **Promise ownership.** Return or await promises so the caller can handle failures. Handle background rejections where the work starts, clear failed cached initializations so callers can retry, and deliver upstream read failures to the stream consumer.

## Linting & Formatting

- **Workspace overrides.** Use paths relative to the owning `biome.json` so overrides match the intended files. Verify that the normal check catches a deliberate violation in scope.
- **Unused parameters.** `noUnusedVariables` is on, `noUnusedFunctionParameters` is not: prefix an intentionally unused parameter with `_` (`(_req, res) =>`, `catch (_error)`).
- **Rules on for every workspace.** Turn a rule on in the root `biome.jsonc`, not in workspace or per-file switches. `useExhaustiveDependencies` is an error there; fix each finding as [Web UI conventions](web-ui.md#effects) describes rather than scoping the rule off.

## Bug fixes

- **A shared behavior covers every peer.** When a change gives a group of peers (rail icons, tabs, rows) a new behavior, apply it to every peer or name the exception in a test. `global-rail.client.test.tsx` checks that Chats reopens the last chat after another section and a reload.
- **Authorize where you use the answer.** Decide access in the same statement, or under lock in the same transaction, as the read or write it allows. Around an external call, recheck at dispatch and document the window that remains, as `closeMailbox` does.
- **Fix the caller that causes it.** When a fix would guard an error that is already guarded once, find the caller that produces it and fix it there. Choose the narrowest place that removes the cause; central logic stays as it is, and every other caller keeps its current behaviour.

## Additional Rules

- [Color tokens](../../.cursor/rules/color-tokens.mdc) – semantic tokens only; no raw palette, hex literals, or opacity modifiers
- [Whole pixels](../../.cursor/rules/whole-pixels.mdc) – no fractional `px` on a layout or border length
- [Result Type with neverthrow](../../.cursor/rules/neverthrow.mdc)
- [Shared packages and deduplication](../../.cursor/rules/shared-packages.mdc) – when moving logic to `packages/utils` or refactoring duplicated code
- [Avoid re-exports](../../.cursor/rules/avoid-re-exports.mdc) – import from the canonical owner; no passthrough barrels between packages or apps
- [Utils vs database helpers](../../.cursor/rules/utils-vs-database.mdc) – client-safe shared code in `@sokosumi/utils`; Prisma-backed logic in `@sokosumi/database`
- [Prisma JSON columns](../../.cursor/rules/prisma-json-columns.mdc) – `Prisma.InputJsonObject` / `InputJsonValue` at the producing helper, not a cast at the call site
