# Core tests (Vitest)

Required when the matching pointer in [`apps/core/AGENTS.md`](../../apps/core/AGENTS.md) applies.
Paths are relative to `apps/core/` unless stated otherwise.

## Placement and isolation

Place `foo.test.ts` next to `foo.ts` (route handlers: `post.test.ts` beside `post.ts`). Use `__tests__/` only for tests that do not map 1:1 to a source file.

Environment variables required by Vitest (or by code under test) must be set in **`src/test/setup.ts`**. Add new keys to the `envDefaults` object there so tests run with predictable values and without relying on `.env`. Do not add test-only env vars to `.env.example`; keep them in the test setup.

The `unit` Vitest project runs with `isolate: false` and files in random order (`vitest.config.ts`); the `integration` project (`*.integration.test.ts`, real databases when their env is set) keeps per-file isolation. A unit worker runs many files in one process: `src/test/reset-per-file.ts` re-evaluates Core's modules and mock factories for each file, and at the end of each file restores real timers, unstubs globals and env, and puts evlog's `initLogger` config back to a fresh process's. Vitest restores `vi.spyOn` mocks. What it cannot undo is yours to clean up:

- **Await background work.** Code that hands a promise to `waitUntil` or starts it without `await` keeps running after the test. If it imports a module, that import can finish inside the next file, without that file's mocks, and a random later file fails.

  A test that mocks `waitUntil` mocks it with `vi.fn(…)`, any implementation. After each test, `src/test/wait-until.ts` (installed by `setup.ts`) awaits the promises that mock recorded, even when it threw, in rounds until a round records no new ones (100 rounds at most), so work that background work hands on to `waitUntil` is awaited too.

  A rejected promise fails the test unless the test declares it with `expectBackgroundRejection(start, times = 1)` from `@/test/wait-until`.

  The drain does not see a mock written as a plain function or work started without `waitUntil`, and work that never settles makes the hook time out: settle it in `finally`. Work started without `await` and without `waitUntil` is yours to await, or mock the background service.
- **Load route graphs during collection.** Use a static import or a top-level `await import()` after mock setup. Vitest lets an import keep running after an `it` or `beforeAll` timeout. If the import resumes after the next file resets modules and before it registers mocks, it can cache the real middleware in that worker. That produced 137 schedule permission failures after the Trends test timed out importing the Projects router. [CI run 48041362607](https://github.com/masumi-network/sokosumi/actions/runs/48041362607/job/147402919909)

  Biome flags literal `index` imports inside functions in Core route unit tests. Leave the import inside the test when the assertion depends on fresh module initialization under per-test state, and document why at the import.
- **Restore process-wide state yourself** when a later test in the same file depends on it: `process.env` written directly, `globalThis` properties set without `vi.stubGlobal`, listeners on `process`, fake timers.
- **No state in an external package.** Packages under `node_modules` load once per worker and keep their state across files (a client cached by an SDK, a global registry). Reset what you configure; evlog is already handled.

## No unexpected console output

`src/test/setup.ts` fails a test that writes a `console.error` or `console.warn` it did not declare, and a test that gives either a mock implementation (`vi.spyOn(console, "warn").mockImplementation(…)`), even one restored before the test ends. `console.log` stays allowed.

Such output means the test ran something other than production, so fix its cause: a Prisma mock missing a model or method, a fixture production would reject (a row without a required column, bytes that are not an image), a client reaching a real service, a mock with the wrong signature.

Only a test whose subject is that error path declares it, with `expectConsole(method, start, times = 1)` from `@sokosumi/utils/test-console`: the message must start with `start` and come exactly `times` times, and the return value holds the matched calls' arguments, so assert the reason or error on them. A library logger that prints a timestamp first takes a `^`-anchored RegExp, matched without terminal colors.

## No undeclared warning or error logs

Production code on a normal path does not warn: detail of a request belongs on its wide event (`tryUseLogger()?.set(…)`), and work in `waitUntil` runs after that event is emitted, so it records its detail on its own standalone event ([where logs go](./core-logging.md#where-core-logs-go)).

In tests evlog is silent and every event lands in a test drain (`src/test/core-log.ts`, installed by `setup.ts`, reset per test). Like the console guard, it fails a test that logs a warning or error it did not declare: `log.error`, `log.warn`, `log.fatal`, `logCoreWarning`, or a `setLevel` to warn or error.

A test whose subject is that path declares it with `expectCoreLog(level, start, times = 1)` from `@/test/core-log`: every entry whose message starts with `start` counts, the total must be exactly `times` (0 included), and the return value holds the matched entries (`why`, `fix`, `link`, and the drained `event`), so assert on them.

`coreLogEvents()` returns every event drained in the test, info events included, for assertions on fields such as a run's counts. A file that calls `initCoreLogger` with its own drain replaces the test drain for its tests. The drain sees events after redaction, as Sentry does.

A migrated `console` call swaps its `expectConsole` declaration for `expectCoreLog`; do not mock `@/lib/evlog` to check a log.

## A new required response field breaks distant fixtures

Many routes `.parse()` their result through the response schema, so a fixture without the new field makes the route answer 500 while typecheck stays clean. The failing test can be in an unrelated file that calls the route as a control case. Grep Core tests for a sibling field of the same schema and update every fixture before you run the suite.

## Keep heavy imports out of every-request modules

A module that every route loads (middleware that `OpenAPIHonoWithAuth` mounts, shared `@/helpers`) must not import `@/lib/auth` or a route helper at top level. That import pulls Stripe into every suite, and unrelated files fail with `Neither apiKey nor config.authenticator provided` or hook timeouts. Load it with `await import()` inside the branch that needs it, with a comment that says why (`src/middleware/organization.ts`).

## PostgreSQL suites run on the split layout

Both PostgreSQL jobs build their database from the two Network baselines (`prisma:apply-baselines`: tables in `shared`, `mainnet` and `preprod`, Core given those names) and run every `*.postgres.test.ts` that is not in `src/test/split-layout-pending.txt`; a new file must pass there. A listed file waits for the ticket on its line; `Test Core PostgreSQL split layout` also runs the listed files and fails when one passes, so delete its line then. The list can grow: a new test that fails on the split layout only, and that you cannot make pass there, gets a line with the ticket it waits for, where review sees it. Trigger and function bodies are no reason any more: each has its body for the split layout (`packages/database/prisma/network-layout/`). A file whose tests all skip counts as passing. A test of Preprod behaviour wraps its `describe` in `describe.runIf(onSplitLayout)` (`src/test/split-layout.ts`), which is true only with `RUN_DATABASE_INTEGRATION_TESTS=true`, a PostgreSQL `DATABASE_URL` and three different `DATABASE_SCHEMA_*` names, none `public`. A local run can lack these: with the three names unset they are all `public`, so Preprod's schema is Mainnet's and the block skips. Which model belongs to a Network is `packages/database/prisma/network-tables.json`.

## Opt-in Soko Bot reliability suites

`src/services/soko-bot-*.integration.test.ts` skip unless `LOCAL_RELIABILITY_DATABASE_URL` names a disposable PostgreSQL at `127.0.0.1:55439` with a database name the file allows (`soko_reliability_verified`); the native-table suites are in [docs/native-tables.md](../../docs/native-tables.md). CI runs neither, so they can already fail on `main`: compare failing test names with a `main` run before you blame your diff.

## Order-dependent failures

For an order-dependent failure, look for `Running tests with seed "<seed>"` in the log. Replay it with `pnpm --filter @sokosumi/core test --sequence.seed=<seed>`. Prefix the command with `VITEST_MAX_WORKERS=1` to run files in that order on one worker. A `VITEST_MAX_WORKERS` value overrides `--maxWorkers` in Vitest 5.1.2. Mini-dev sets it to `4`. `--detectAsyncLeaks` names files that leave work running. A run that selects an opt-in PostgreSQL or integration file keeps per-file isolation and its file order.
