# Code conventions and testing

Required when the matching trigger in [AGENTS.md](../../AGENTS.md) applies.
Commands and backticked paths are relative to the repository root unless stated otherwise.

### TypeScript Usage

- **Mandatory**: Use TypeScript for all code
- **Interfaces**: Prefer interfaces over types. One exception: a shape written
  verbatim into a Prisma `Json` column must be an object type alias — see
  [Prisma JSON columns](../../.cursor/rules/prisma-json-columns.mdc)
- **Enums**: Avoid enums; use maps instead
- **Components**: Use functional components with TypeScript interfaces
- **Inference**: Leverage Prisma type inference when possible
- **Nested Prisma keys**: `tsc` does not flag a removed or misspelled key inside `select`, `include`, `omit` or `data` while a valid key sits beside it, because the literal becomes the method's type argument and skips the excess-property check. Add `satisfies Prisma.<Model>FindManyArgs` (or the matching `…Args`) where it matters, and after dropping or renaming a column `git grep` its name across `apps/core`, test mocks included; mocked-Prisma tests never run Prisma's runtime validation either.
- **Type assertions**: Avoid `as unknown as X` double casts and `as any`; they discard type safety and hide bugs. Prefer typed APIs, type guards, or schema validation. Reach for a single `as` only to narrow a known-safe type (e.g. auth context).
- **Exhaustive switches.** Validate external values before switching on the supported union so unsupported input still gets the boundary's existing response.
- **One list per set of names.** When a union, an interface's keys and a runtime `Set` name the same things (CLI option names), keep one `as const` array and derive the rest from it (`(typeof NAMES)[number]`, a mapped type, `new Set(NAMES)`). Hand-written copies drift, and an index signature on the interface hides the drift from `tsc`.

### Naming & Patterns

- **Components**: PascalCase (e.g., `UserProfile`)
- **Types/Interfaces**: PascalCase (e.g., `UserData`)
- **Functions**: camelCase (e.g., `getUserData`)
- **Constants**: SCREAMING_SNAKE_CASE (e.g., `API_BASE_URL`)
- **Directories**: kebab-case (e.g., `user-profile`)
- **Prisma Models**: Singular (e.g., `User`, not `Users`)
- **Event Handlers**: Prefix with `handle` (e.g., `handleSubmit`)
- **Exports**: Prefer named exports
- **Functions**: Use `function` keyword for pure functions

### Code Style

- **Indentation**: Two spaces, semicolons enforced by Biome
- **Formatting**: Run `pnpm format` after substantial edits
- **Imports**: Relative within features, use aliases (`@/lib/*`) otherwise
- **Components**: Default to Server Components; add `'use client'` only for browser APIs
- **Keep shared renderers server-safe.** A module Server Components import (`components/markdown.tsx`) may use only server-safe hooks (`useMemo`, `useCallback`, `use`). A piece that needs `useState`, `useEffect`, or a browser API moves into its own `'use client'` file (`markdown-bare-image-link.tsx`); `next build` fails otherwise, while Vitest and typecheck still pass.
- **React effects**: Follow the [Effects coding standard](./web-ui.md#effects).
- **Docs state the present.** A guide states current behaviour and status once; replace a stale line instead of appending a dated observation or correction, since git keeps the history. The change that finishes a `.scratch/` spec or ticket deletes it, after moving any decision recorded nowhere else.
- **Comments**: Write only facts the code cannot state. Do not narrate what the next line does or how the code got here. The repo runs comment-deletion sweeps across `packages/` and `apps/`, so narration comes back as rebase conflicts and gets deleted again.
- **Dead exports.** Check runtime callers before removing an export, including dynamic imports and package entry points that can escape a symbol search. Keep test-only aliases in tests and preserve assertions on production behavior. An export whose only caller is its own test is dead: delete both, plus whatever only it called, and move any assertion on a shared path to a live caller.
- **Test-only props are dead.** A component prop that only tests pass keeps an unreachable branch looking covered. When a change removes the last production caller that passes one, delete the prop and its branch (unless an open PR's caller relies on it), and run any test that used it to set up other behaviour the way production renders. A prop no caller passes, or that every caller sets to the same value, is dead the same way: hard-code the value.
- **Old-shape fallbacks end with the old shape.** `tsc` does not flag a `??` or `if` that can no longer run. A field marked required in the generated client only describes the current contract: delete a compatibility fallback and its tests once you have evidence that no supported producer still emits the old shape, including older deployed releases, stored rows, cached responses and payloads the client builds itself.
- **A mode every caller hardcodes is dead.** When each production caller passes the same literal for a mode or option, the other branches are unreachable however well they are tested. Delete the option, its branches, and what only they used: factory config, caches keyed on that config, parsers and tests.
- **Replacements delete what they replace.** The change that swaps out a page, flow or caller also removes the stylesheet, script, route handler, prop and dependency only the old one used. Search the whole repository for a file's name before deleting it: docs and build recipes in other workspaces can use it as input.
- **A split moves the imports.** When code moves out of a module into its own file, point every importer and `vi.mock` at the new file in the same change. No `export … from` stays behind in the old module for old callers ([Avoid re-exports](../../.cursor/rules/avoid-re-exports.mdc)).
- **A router wrapper is not a pass-through.** Each `OpenAPIHonoWithAuth` instance runs auth again, and each pass spends a slot of a user API key's rate limit, so removing a router that only mounts others changes when the caller gets a 429. Routes and OpenAPI output staying equal does not show that.
- **Promise ownership.** Return or await promises so the caller can handle failures. Handle background rejections where the work starts, clear failed cached initializations so callers can retry, and deliver upstream read failures to the stream consumer.

### Linting & Formatting

#### Biome Configuration

The monorepo uses a shared Biome configuration at the repo root (`biome.jsonc`). Each app and package that Biome should cover also has a `biome.json` with `"extends": "//"` so nested projects inherit that root config (see [Biome: big projects / monorepos](https://biomejs.dev/guides/big-projects/)). `apps/apple` is excluded there (`!apps/apple/**`); do not add a nested Biome config for Swift.

`@biomejs/biome` is a **root-only** `devDependency`. Root-level and workspace scripts all invoke `biome …` the same way; `pnpm run` puts `node_modules/.bin` on `PATH`, so the hoisted `@biomejs/biome` binary is used for full-repo commands (`pnpm check`, `pnpm lint`, `pnpm format`, …) and for per-package scripts without duplicating the dependency in each workspace package.

- **Workspace overrides.** Use paths relative to the owning `biome.json` so overrides match the intended files. Verify that the normal check catches a deliberate violation in scope.
- **Rules on for every workspace.** Turn a rule on in the root `biome.jsonc`, not in workspace or per-file switches. `useExhaustiveDependencies` is an error there; fix each finding as [Web UI conventions](web-ui.md#effects) describes rather than scoping the rule off.

**Import Organization**:

- `pnpm check` runs a repo-wide `biome check`, which enforces linting, formatting, and import organization
- `pnpm lint` runs a repo-wide `biome lint`, which checks lint rules only
- Unused imports are reported and can be auto-fixed by Biome

**TypeScript Rules**:

- Unused variables/arguments should be prefixed with `_` when intentionally unused
- Applies to variables, function arguments, caught errors, and destructured arrays

**Example of valid unused variable patterns**:

```typescript
function handler(_req, res) {
  // unused req parameter
  const [first, _second] = array; // unused destructured value
  try {
    doSomething();
  } catch (_error) {
    // unused error
    return fallback;
  }
}
```

## Data and Concurrency

- **Omit undefined Prisma arguments.** Omit absent keys or use `PrismaRaw.skip` from `@sokosumi/database/client` (Prisma’s `Prisma.skip`). This applies to nested filters, data and Json column values. Zod output can retain explicit `undefined` from `.optional()` or `.catch(undefined)`. Use `jsonInput()` in `apps/core/src/helpers/prisma-json.ts` for Json writes from those schemas or built objects with optional keys.
- **Migrations run under the previous release.** For a PR that adds a migration, check its timing against Migrations in [`packages/database/AGENTS.md`](../../packages/database/AGENTS.md).
- **Lock what you checked.** A write that depends on another row's state (a grant only while a Soko Bot is live, a refund only while its Project has one) checks and writes in one transaction that locks that row first. Name the writers it races (archive, delete, version change) and show both orderings: the check wins, or the other writer wins and the write sees it. When the other writer is `serializableTransaction`, write the row (a no-op `UPDATE … SET "updatedAt" = "updatedAt"`) rather than only `SELECT … FOR UPDATE`, so a writer holding an older snapshot fails and retries.
- **Lock a parent row `FOR NO KEY UPDATE`.** A row other tables reference (Workspace, Project) is locked `FOR NO KEY UPDATE` by a writer that keeps the row and its key. `FOR UPDATE` also makes every insert of a child row wait, because its foreign key takes `KEY SHARE` on the parent, and closes a deadlock (`40P01`) when the lock order differs from the order the child's keys fire in (the byte order of their `pg_trigger` names: an image job checks its Project before its Workspace). Keep `FOR UPDATE` for the transaction that deletes the row. A statement that must wait for the lock takes `FOR SHARE`; `KEY SHARE` does not wait. Prove a lock change with the old statement as the control, on separate connections (`apps/core/src/helpers/calendar-locks.postgres.test.ts`).
- **Prove money races on PostgreSQL.** For a credit or billing race, add a `*.postgres.test.ts` in `apps/core` beside the mocked route test, running both orderings on separate connections; Test Core PostgreSQL runs these against a real PostgreSQL. PGlite takes one connection and cannot run the race.
- **Order reads that drive writes.** Specify the business order with a unique tie-breaker so row storage order cannot change later writes or recorded output. Test tied keys and insert rows out of the expected read order.
- **Guard retry state.** Re-read current state under the active lease and persist the attempt before sending an external request that must run at most once. Keep the first failure timestamp so retries cannot reset the deadline. When the work can kill its own process (out of memory, timeout), a `catch` never runs: persist the attempt's start before the work under the lease (and stop when that write matches no row), keep that start in every later write, never copy it into rows derived from the job, and decide the give-up before running it again, not after it fails (`editRetriesSpent` in `apps/core/src/services/image-studio-jobs.service.ts`; SOKOSUMI-CORE-5Z, where one talking video's edit killed every shared sync instance for hours).
- **Bound resource-heavy work.** Set concurrency from measured peak usage under overlap to stay within the worker's resource budget. At capacity, use the caller's retryable outcome and test that retry settles the work once.
- **One background pass per subject.** When many events start the same background work for one subject (a production pass per settled image), run one pass per subject at a time on an instance and join a start to the waiting pass of its kind, so the queue stays as short as there are kinds (`kickCmoProduction` in `apps/core/src/services/cmo-production.service.ts`). Let the next pass start only when the one before it has exited or is older than any invocation (`maxDuration`): a shorter timeout starts every waiting pass at once. Keep work that only a queued start does until a pass with it finishes, and retry it from the sync through the same per-subject serialization. When API and sync run in separate functions, persist the scope before returning and acknowledge only the generations that pass processed. A second kick can target the same entry while the first is running. Bound work that holds one pool connection while it takes another (`pLimit`, as `onlyOnce` there does). Side by side, the passes of one burst each hold a pool connection while they wait for the same row lock, and user requests get `database_pool_checkout_timeout`.
- **Start a wait budget when the caller arrives.** Behind an in-process queue (`pLimit(1)`) or a lock retry loop, take the deadline before entering the queue and give each caller at least one attempt once it reaches the front. A deadline taken at the front lets a burst of N wait N times the budget in series (`apps/core/src/lib/files/jev-admission.ts`). Test the slowest caller's total wait with the lock held.
- **Optional reads.** Use a nullable, scoped lookup so missing optional data leaves the rest of the response available. Keep the required lookup for callers that require the resource. Cover absent, out-of-scope and inactive records.
- **`null` means not given.** Store a missing value as `null`, and keep `""` out of use as a second marker beside it (new row vs legacy row): any writer that trims empty input to `null` silently moves a row between the two. When rows need different treatment, derive it from real data or add an explicit field.
- **`skipDuplicates` is idempotent, not free.** PostgreSQL runs BEFORE INSERT row triggers for every proposed row, including the ones `ON CONFLICT DO NOTHING` (`createMany({ skipDuplicates: true })`) then skips. On a table with row triggers (`task_schedule_run` enqueues a calendar invalidation per row), send only the rows that are not there yet (for example, continue after the last planned row) instead of the whole set, and keep `skipDuplicates`, since a concurrent writer can still insert the same row.

## Bug fixes

- **Fix the caller that causes it.** When a fix would guard an error that is already guarded once, find the caller that produces it and fix it there. Choose the narrowest place that removes the cause; central logic stays as it is, and every other caller keeps its current behaviour.

## Read performance

- **Preserve access when cutting round trips.** Keep live authorization, rate limits and single-use guarantees when joining reads or reusing matching request context. Test the applicable denial, revocation or concurrent-use case to catch weakened checks.
- **Parallelize independent work.** Keep validation and prerequisite reads ahead of the work they gate, and test that skipped paths issue no downstream reads. Await Prisma queries sequentially inside an interactive transaction because its single connection serializes queries even with `Promise.all`. [Core data access](./core-data-access.md#interactive-transactions-avoid-on-read-only-gets)
- **Never advance `@updatedAt` on a read whose cache keys on it.** Prisma `.update()` always bumps `@updatedAt`; stamping read telemetry (such as `lastIngestAt` in `fetchCalendarEvents`) with `.update()` silently gives an `updatedAt`-keyed cache a 0% hit rate, hidden when unit tests mock the fetcher. Stamp read-only telemetry with raw SQL that leaves `"updatedAt"` untouched and test cache-key stability against real PostgreSQL.
- **Collapse Prisma relation fan-out on multi-layer reads.** Without `relationJoins`, every nested `select`/`include` issues a separate `WHERE id IN ($1, …)` query — even for zero parent rows (`IN (NULL)`) and with un-deduplicated foreign keys across thousands of rows. On multi-layer GETs sharing Core's 10-connection pool (such as `GET /v1/workspaces/calendar`), replace multi-relation fan-out with a single schema-qualified SQL join and bound per-request layer concurrency (`pLimit`).
- **Keep whole-document validation and explicit cache timeouts on hot paths.** When SQL pre-filters JSONB rows to avoid transferring large payloads, still validate surviving documents through the shared Zod parser instead of cherry-picking fields. Bound best-effort Redis cache reads/writes on request hot paths with a short timeout, because the shared `getRedisClient()` has no `commandTimeout`.
- **A SQL pre-filter only drops what the JS reader would drop.** When SQL narrows JSONB rows before a JS reader decides, every SQL condition must be at least as wide as the reader's: a lexical `entry->>'date'` bound drops `2026-02-31`, which `plannedAt` rolls to March 3. Leave a bound out when the reader can move a value across it, and prove an edge value in a `*.postgres.test.ts`.
- **Carry one expiry through every cache tier.** A value copied from a shared cache (Redis) into a local one keeps the expiry of the source fetch; store the expiry with the value and never restart a window on a hit, or each tier adds its own TTL to the staleness. Prove it with fake timers across a simulated second instance.
- **Keep polled overview endpoints lightweight and never serialize stripped or unused large payloads.** When an app polls Core every few seconds, serve a lightweight shell endpoint with cheap server-computed revision tokens (indexed `COUNT`/`MAX(updatedAt)` aggregates) and split heavy or unbounded collections (`/calendar`, `/updates`, `/brand-media`) into windowed, on-demand endpoints fetched only when their revision changes or the owning tab is active. Never rely on a Server Action to strip or deduplicate large payloads after Core already queried, Zod-validated, and serialized them; deduplicate identical objects in Core, omit onboarding-only blobs post-onboarding, and return booleans (such as `hasDraft`) instead of full document/article bodies when the caller only checks presence.

## Security

- **Verify bundled native dependencies.** For a security bump, check the native component version in the parent package’s release metadata and verify that the affected bundle is gone from the lockfile across platforms. Exercise the application path that uses the native library.
- **Redirect targets keep the host.** Never build a redirect as `new URL(requestPath, base)`: a path like `//evil.example/x` is protocol-relative, so only the scheme survives and the target leaves the site. Strip leading `/` and `\` from the path, assign it to `target.pathname`, and assert `new URL(location).host` in the test.
- **Embedding a bare link is opt-in.** Shared renderers (`Markdown`) never turn a bare link into a fetched embed by default (an explicit `![]()` image still loads); the caller turns it on only for settled content, never for a streaming reply whose URL may be partial. Decide link kind from the parsed source syntax, not by comparing label and href. An inline embed and the unfurl card must share one predicate (`isInlineImageUrl` builds on `isFileLikeUrl`), so one URL never shows twice.
- **Redact a caught error without assigning to a read-only `message`.** A `DOMException`'s `message` is a getter, so assigning to it throws a `TypeError` that replaces the original error. When the error has no writable own `message`, throw a new `Error` with the redacted text and the same `name` (`apps/cmo-cli/src/mcp/client.ts`).
- **Store active user uploads as `text/plain` and send `x-content-type`.** User uploads that land on a public Vercel Blob URL (chat attachments, Files/Drive, task and user files) serve their stored `Content-Type` directly. Keep `PLAIN_SOURCE_EXTENSIONS` (HTML, XHTML, XML, JS, CSS, and source files) mapped to `text/plain` in `resolveUserUploadContentType`, demote active types (including `image/svg+xml`) on public chat URLs, and always send `x-content-type` on presigned Blob PUTs so Blob does not re-infer `text/html` from the extension. Never serve uploaded active types inline on a Sokosumi origin: keep `isInlineRenderable` a positive allowlist backed by `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: sandbox; default-src 'none'`.

## Testing Guidelines

- **Framework**: Vitest with Testing Library and workspace-specific environments (for example `happy-dom` in `apps/web` and Node in packages and `apps/core`)
- **Test Files**: Name as `*.test.ts(x)` and place next to the source they cover (`foo.test.ts` beside `foo.ts`). Use `__tests__/` only for tests that do not map 1:1 to a single source file (cross-module contracts, harnesses, fixtures).
- **Coverage**: Cover both success and failure paths when touching `src/lib`
- **Mocking**: Colocate `vi.mock` (and Prisma factories in Core / `@sokosumi/database`) next to the test. Web has no `__mocks__/` directory.
- **Mocked hook callbacks**: When a test invokes a callback captured from a mocked hook (such as `useCoworkerDirectRoomStream`'s `onStreamSettled`), use a fixture that enables that hook in production and assert `enabled: true`. Invoking a callback from an `enabled: false` call exercises an unreachable state.
- **Unit test dependencies**: Use fake timers or an injected clock. Mock network calls, worker threads or child processes (such as `verifyArtifact`'s Prisma config workers when testing downstream supervisor behavior), dynamically imported dependencies, and environment configuration to avoid I/O, worker startup, and environment reloads.
- **Isolation**: Create fresh mutable state for each test. Set mock implementations inside the test or in `beforeEach`. Never set them in `beforeAll` or at module level, and never rely on `vi.clearAllMocks()` to undo an implementation. Restore any globals, environment stubs, mocks, or timers the test changes. Await every asynchronous effect the test starts, including background work and cleanup.
- **Flake fixes**: Remove the cause and name it in the commit or PR. Raising a timeout is never a flake fix.
- **Linear-time / ReDoS tests**: Never assert a tight wall-clock (`performance.now()`) ceiling: OS preemption under full-suite load adds hundreds of milliseconds to a ~1 ms linear scan. Measure `process.threadCpuUsage()` instead, and size each input so linear work takes single-digit milliseconds while a quadratic parser burns seconds of thread CPU.
- **Terminal output assertions**: Strip ANSI escape sequences with `stripVTControlCharacters` from `node:util` before matching Ink or CLI `stdout`. When `FORCE_COLOR` is set (Turbo passes it through to tasks), Ink inserts SGR codes between styled spans that break substring waits and let `.not.toContain(...)` checks pass vacuously.
- **Size limits**: To push input over a byte limit, use few large nodes (one code block, one text node), not many elements. Rendering cost follows the element count, and a test that takes under 1s alone can pass 5s on a busy runner.
- **Execution**: Where and when to run which tests is the root [AGENTS.md](../../AGENTS.md#always-apply) policy. `pnpm test:quick` uses `vitest run --since-last-run` with local dependency records and compares file modification times; keep Vitest's cache enabled for this and `--last-failed`. The forced full run catches what that misses: unrecorded files such as new `.env` or `__mocks__` files, fixtures read directly from disk, and edits with older timestamps. [Vitest affected tests](https://vitest.dev/guide/recipes/affected-tests)
- **Targeted reruns**: Use `pnpm --filter <workspace> test path/to/file.test.ts`. Do not insert an extra `--` before the file path for Vitest reruns.
- **Checks on SQL**: Let PostgreSQL or the type checker enforce rules on SQL and PL/pgSQL. Prepare or run the statement against the target schema, compare a digest of a function definition to detect changes, or type-check table and enum names. A pattern over SQL text always has one more corner (comments, string literals, quoted aliases, dollar quotes). When neither PostgreSQL nor the type checker can decide a rule, name it as a review step in the PR instead of building a text detector. This still allows checks on migration filenames, a narrow literal tripwire, or a phrase check on a migration file with a written opt-out.

### Code References

- Use backticks for file, directory, function, and class names
- Use `@/lib/*` aliases for imports

## Additional Rules

- [Color tokens](../../.cursor/rules/color-tokens.mdc) – semantic tokens only; no raw palette, hex literals, or opacity modifiers
- [Whole pixels](../../.cursor/rules/whole-pixels.mdc) – no fractional `px` on a layout or border length
- [Pinned dependencies](../../.cursor/rules/pinned-dependencies.mdc) – exact versions in `package.json`, no semver ranges on registry packages
- [Result Type with neverthrow](../../.cursor/rules/neverthrow.mdc)
- [Shared packages and deduplication](../../.cursor/rules/shared-packages.mdc) – when moving logic to `packages/utils` or refactoring duplicated code
- [Avoid re-exports](../../.cursor/rules/avoid-re-exports.mdc) – import from the canonical owner; no passthrough barrels between packages or apps
- [Utils vs database helpers](../../.cursor/rules/utils-vs-database.mdc) – client-safe shared code in `@sokosumi/utils`; Prisma-backed logic in `@sokosumi/database`
- [Prisma JSON columns](../../.cursor/rules/prisma-json-columns.mdc) – `Prisma.InputJsonObject` / `InputJsonValue` at the producing helper, not a cast at the call site
