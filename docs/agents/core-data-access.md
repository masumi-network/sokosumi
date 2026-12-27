# Core data access

Required when the matching pointer in [`apps/core/AGENTS.md`](../../apps/core/AGENTS.md) applies.
Paths are relative to `apps/core/` unless stated otherwise.

## Concurrency Tradeoffs

For low-frequency, user-triggered mutations that are easy to retry, last-write-wins behavior is acceptable. Prefer the simpler direct update path over extra conditional write guards when all of these are true:

- the operation is initiated manually by a user
- concurrent collisions are unlikely in practice
- retrying the action is cheap and safe

Examples include workspace move operations for tasks and jobs. Do not add `updateMany`-style stale-write guards there unless the product requirement explicitly needs conflict detection.

### Serializable Transactions

When a flow does need `Serializable` isolation (e.g. credit consumption, idempotency checks), use `serializableTransaction()` from `@/lib/db/transaction` instead of calling `prisma.$transaction` with `isolationLevel` directly. Postgres aborts serializable transactions with a serialization failure (Prisma `P2034`) under concurrent writes; the helper maps that to a retryable 409 conflict (`kind: "concurrency_conflict"`) instead of an unhandled 500. Routes using it must declare `409: jsonErrorResponse("Conflict")` in their OpenAPI responses.

The helper makes up to 8 attempts with exponential backoff (60 ms base, 1 s cap, plus jitter), so a route test that mocks a `P2034` rejection to assert the 409 waits seconds on real timers. Call `vi.useFakeTimers()`, start the request, `await vi.runAllTimersAsync()`, then await the response (`src/routes/v1/vendors/vendor-admin.test.ts`).

A read of the whole table before an `INSERT` inside `serializableTransaction()` makes a concurrent duplicate fail as a serialization failure (40001, retried as `P2034`), not as a unique violation (23505). This holds only while the read is a sequential scan: an index read takes finer predicate locks, and 23505 can then occur. Check the plan with `EXPLAIN` before you drop a `P2002` path.

### Interactive Transactions (avoid on read-only GETs)

**Default: do not wrap read-only GET handlers in interactive `prisma.$transaction(async (tx) => …)`.** Pass the default `prisma` client into helpers that accept a `tx` / client argument (access gate, then list/count/unread). Helpers already accept either shape.

Interactive transactions hold a pool connection for the whole callback. Web pages that fire several Core GETs in parallel (e.g. chat room: room + messages + org members + coworkers) multiply that hold time → Prisma **P2028** (`Unable to start a transaction in the given time` / `maxWait`). Prior incidents: SOKOSUMI-Q9 (room GET), SOKOSUMI-Q7 (org members GET), SOKOSUMI-CORE-2J (workspace middleware).

When a burst writes under one advisory lock, check `pg_locks` for waiters and distinguish `P2028` at transaction start from expiry after checkout. A PostgreSQL replay of the fal label-admission burst (SOKOSUMI-CORE-5N, 5P, 5S) showed the advisory wait occupying all ten pool connections and blocking later checkouts. Bound concurrent lock attempts per runtime, use `pg_try_advisory_xact_lock`, and back off after releasing the connection. Start each wait budget after the caller reaches the front of the local queue. Report exhausted lock waits separately from quota denials and rate-limit the warning per runtime. Keep the quota check and write under the same lock, in statements issued after acquisition at `READ COMMITTED` so they see the previous holder's commit.

Keep interactive transactions when the path needs a shared snapshot across writes, multi-step mutations, or true read-your-writes isolation. Access check + display read on a GET almost never do.

A GET may keep one when a later read needs an earlier read's result and both must see one snapshot, as `listAvailableAgents` (`apps/core/src/lib/agent-catalog/list.ts`) does: the page, then its relations in one SQL statement, at REPEATABLE READ. Do no work between the statements beyond deriving the next statement's input, so the connection waits on nothing else.

**Never `Promise.all` Prisma queries inside an interactive transaction** — Prisma does not support concurrent queries on the same interactive tx client (see #2559). Use sequential awaits inside the tx, or drop the interactive tx and parallelize on the default client / use batch `$transaction([...])`.

```typescript
// ❌ Read-only GET — holds a pool connection for the whole callback
const { room, unreadCounts } = await prisma.$transaction(async (tx) => {
  const room = await requireChatRoomUserAccess(id, userId, tx);
  const unreadCounts = await getChatRoomUnreadCounts([room.id], userId, tx);
  return { room, unreadCounts };
});

// ✅ Same reads on the default client — no interactive tx, no shared snapshot needed
const room = await requireChatRoomUserAccess(id, userId, prisma);
const unreadCounts = await getChatRoomUnreadCounts([room.id], userId, prisma);
```

Batch form `prisma.$transaction([...])` is fine for independent reads that need one round trip.

## Network scope

Mainnet and Preprod get one schema each beside `shared`; a Network model is one listed under `network` in `packages/database/prisma/network-tables.json` (Agent, Job, credits, payments). New code reaches a Network model only through a Network scope ([ADR 0081](../../docs/adr/0081-network-models-are-reached-through-a-network-scope.md)); code that touches only shared models keeps the default `prisma`.

- **Get the scope from the entry point.** In a handler on `OpenAPIHonoWithAuth`: `c.var.networkScope`, set by `networkScopeMiddleware` for the Network the request names in `X-Sokosumi-Network` (without it, an API key's own Network while Preprod is on, else Mainnet; a key the header contradicts gets the refusing scope with `api_key_network_mismatch`), after the Organization is known; for Preprod without access its Network side throws the 403 on first use and its shared side works.

  A Coworker's payment (a Task event's charge, an x402 payment, usage) asks `paymentScope(c, { payloadNetwork, billed, db })` from the same module before it charges: while Preprod is on, the Network its payload names, else the header's, 400 `network_mismatch` when they disagree, and Preprod only with the billed party's flag; while Preprod is off, the request's scope.

  A route on a public router calls `publicRequestNetworkScope(c)` from `@/middleware/network-scope` instead; a fixture that builds request variables by hand uses `testNetworkScope()` from `@/test-fixtures/network-scope`.

  A cron declares its Network where it is registered, as `network` in the options of `handleSyncRequest` (`src/routes/sync/handler.ts`), and reads `context.scope`; without the option the handler hands it no scope.

  Elsewhere the entry point creates it once with `createNetworkScope(network)` from `@/lib/db/network-scope`, naming the Network. Code below takes the scope, or one side of it, as an argument, with no default.
- **`scope.networkDb`** has the Network models and tagged raw SQL; **`scope.sharedDb`** has every other model. A call on the wrong side fails typecheck. Neither opens a transaction itself.
- **Network cron writes.** Use `context.lease.write` for Network rows and `context.lease.writeShared` for shared rows.
  Those helpers guard Preprod writes against pause and generation changes. Stamp an existing write transaction with `context.lease.stamp(tx)`.
  The Preprod stamp also checks that the cron still owns its unexpired lock. Classify refusals with `isNetworkSyncRefusal(error, network)`. Leave refused rows untouched, propagate the refusal to the handler, and give other worker failures priority.
  Use `context.lease.writeCursor(bareName, cursor)` to save progress under the current lease. Pass `null` for a replay reset.
- **A transaction comes from the scope:** `scope.netTransaction(callback, conflictMessage, isolationLevel?)` on the Network's client, `scope.sharedTransaction(…)` on the shared one, both with the retry and conflict rules of `retriedTransaction` (`src/lib/db/transaction.ts`), so the callback can run up to 8 times.

  A write on both sides opens on the side with more model writes and writes the other side in raw SQL: the Task charge (`src/helpers/task-credits.ts`) takes the scope and the open shared-side transaction, and the credit bucket repository writes its Network's rows.

  Inside a callback use `tx`, not `scope.networkDb` or `scope.sharedDb`: those run outside the transaction and take a second connection from the one pool while the first is held, which under load leaves every request waiting (`P2028`).

  Independent reads that need one snapshot, as on a read-only GET, use `scope.netBatch((db) => [query, …], isolationLevel?)`: Prisma's batch form on the Network's client, no callback, no retry (`GET /v1/admin/agents`). A later read that needs an earlier one's result takes an interactive transaction instead (`GET /v1/agents`, above).
- **A helper takes `NetworkDb` or `SharedDb` whole**, not a `Pick` of it: the Network side is branded in its type, and a `Pick` lets the default client in again.
- **Raw SQL in scoped code** names Network tables with `scope.networkTable("Job")` and shared ones with `sharedTable(…)`.
- **Unit tests** pass a plain object with the members the code uses, cast once to `NetworkScope`, `NetworkDb` or `SharedDb`; no module mock. `scope.networkDb` throws under a `@/lib/db/prisma` mock that has only a default export.
- **Prove a Network read on PostgreSQL**, where the split layout puts the Network's tables in another schema than the default client's: `src/routes/v1/credit-costs/get.postgres.test.ts` is the pattern.
- Old code still calls Network models on the default client; it moves cluster by cluster. `networkPrisma` in `src/lib/db/prisma.ts` is for the scope module only (Biome's `noRestrictedImports` in `biome.json`).

## Raw SQL

- Raw SQL names the schema of every table and enum type it uses: `sharedTable("task")`, `netTable(network, "Job")`, `sharedType("TaskStatus")` and `netType(network, "AgentStatus")` from `@sokosumi/database/sql-tables` ([database package rules](../../packages/database/database-reference.md#entry-points)). The clients share one pool and the tables leave `public`, so a bare name leans on the search path. New raw SQL uses the helpers.
- `src/lib/db/prisma.ts` configures the helpers from `DATABASE_SCHEMA_*` and `NETWORK_PREPROD_ENABLED` when it loads, so they name the schemas the clients name.
- The helpers' name arguments are typed from `packages/database/prisma/network-tables.json`, so a misspelled name, a name of the other side, or a table where an enum goes fails the caller's typecheck. A name held in a variable needs that type too (`SharedTableName`, `NetworkTableName`, `SharedEnumName`, `NetworkEnumName`).
- `src/lib/db/__tests__/unqualified-raw-sql.test.ts` reports bare table names. It is advisory: it fails nothing.
- The prepare step of CI's job `Test Core PostgreSQL` fails on a bare table or type name in a raw SQL statement under the paths in `SOURCE_PATHS` ([`scripts/prepare-raw-sql.ts`](../../apps/core/scripts/prepare-raw-sql.ts)) that it can resolve and prepare. It resolves a statement whose `${…}` holes are the helpers above or bound values. Add a path there when its raw SQL is qualified.
- That step skips commands PostgreSQL cannot prepare (for example `LOCK TABLE`) and statements with a fragment it cannot resolve. A bare name there fails only in a test that runs that SQL on the split layout.
- The job is a required check: a failure blocks the merge.

## Prisma 8

Prisma 8 drops some forms we can still write on Prisma 7, so their number only goes down. `scripts/ci/__tests__/repo-conventions.test.mjs` refuses a new one in Core, the database package and `scripts/` (tests and fixtures aside):

- `$extends`, `$use`, TypedSQL, `relationLoadStrategy`, `Prisma.skip`
- nested relation `upsert` or `set`
- `omit` (list the fields with `select`)
- `$queryRawUnsafe`, `$executeRawUnsafe` (use tagged `$queryRaw`)
- JSON path filters and list filters (`has`, `hasSome`, `hasEvery`; `isEmpty` is not checked, as ordinary objects use the name)
- parallel writes on one transaction client (`Promise.all` over `tx`); await them in a loop. The check sees writes spelled inside the `Promise` call, not ones inside a helper that receives the client
- `view` blocks and implicit many-to-many relations
- `upsert` whose `update` counts (`increment`, `decrement`, `multiply`, `divide`): 8 takes only plain values there. Write `INSERT … ON CONFLICT DO UPDATE` in raw SQL; `update: {}` is fine. The check follows local variables, spreads and shorthand, not a value from a parameter, a helper or a later assignment

Existing uses are counted per file in `prisma8` in `scripts/ci/convention-baseline.json`; lower the count when you remove one. If nothing else works, or a use only moves to another file, add it to `prisma8Exceptions` there as `"<form>": { "<file>": { "count": 1, "reason": "…" } }`.

### Translating a query

Rules for the move itself, checked against a trial of Prisma 8 unless a line says otherwise:

- Wrap every `update` and `delete` in `requireWrittenRow` (`src/helpers/prisma.ts`): 8 does not throw when no row matches.
- Write `null` to a JSON column as `Prisma.JsonNull` or `Prisma.DbNull` (`jsonInput`, `nullableJsonInput`), never bare: 7 stores a bare `null` as JSON null, 8 as SQL NULL.
- Turn a JSON or list filter into a raw predicate inside `where`, not into a raw query. Not tried inside a relation filter:

  ```ts
  C.where((c, { fns }) => fns.raw`${"openid"} = ANY(${c.scopes})`.returns("pg/bool@1"));
  C.where((c, { fns }) => fns.raw`${c.metadata} #>> '{k,n}' = ${"x"}`.returns("pg/bool@1"));
  ```

- Set the client's transaction `timeout` to 5 seconds, once. Prisma 7 has that default; 8 has none (Prisma's documentation, not tried).
- Turn `$transaction([…])` into `db.transaction`.
- Better Auth: set `advanced.database.validateSchema: false` and give the Prisma 8 adapter `supportsArrays: true`. Its list columns stay native arrays and its JSON columns stay a JSON _string_ of the value (`"{\"k\":1}"`, and `"null"` for an explicit `null`), as `src/lib/auth-stored-forms.postgres.test.ts` pins. Check that our `better-auth` version is inside the adapter's peer range before the move.
- 8 logs `CONTRACT.SIGNATURE_MISSING` on a database it has not signed, and `db sign` failed on ours. How to silence it is open.

## Optional reads

Paths in this section are relative to the repository root.

- **Optional reads.** Use a nullable, scoped lookup so missing optional data leaves the rest of the response available. Keep the required lookup for callers that require the resource. Cover absent, out-of-scope and inactive records.
