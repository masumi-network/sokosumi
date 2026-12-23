# Proving a migration

Linked from Migrations in [database rules](../../packages/database/database-reference.md#migrations).
How to write a migration (naming, timestamps, drift, release timing) is in Migrations in [database rules](../../packages/database/database-reference.md#migrations); this page is how to show it works before merge.
Commands run from `packages/database` unless stated otherwise.

## Add a migration

Use local PostgreSQL 17 with `vector`, `pg_trgm`, `unaccent` and a role allowed to create databases and extensions. Run from `packages/database`. Substitute `network` for `shared` throughout for a Network table.

1. Set `export MIGRATION_DATABASE_URL=postgresql://dev@127.0.0.1:5432/postgres` with your local credentials. Specify a user, loopback host and database `postgres` without query options. The port defaults to 5432. The scripts ignore app URLs and `PG*` variables.
2. Edit `prisma/*.prisma` and update `prisma/network-tables.json` for placement changes. After placement changes run `pnpm generate:sql-table-names`. Update the [cross-schema inventories](#cross-schema-foreign-keys) for new or changed relations. Run `pnpm exec tsx scripts/derive-client-schemas.ts` and `pnpm prisma:generate`. Commit the updated subsets and SQL names.
3. Run `pnpm prisma:migrate:dev shared --name add_example`. This creates a folder for review only. Check `network-migrations/shared/migrations/<stamp>_add_example/migration.sql`, add [lock timeouts](#lock-timeouts) and supply any SQL-only objects. The migration search path contains only the target schema. Qualify extension types, operator classes and functions in the SQL as `public.vector(768)`, `public.gin_trgm_ops` and `public.unaccent(...)` or PostgreSQL can fail with `42704`. A name with no schema diff creates a custom SQL stub.
4. Run `pnpm prisma:migrate:dev shared` to apply pending SQL to `sokosumi_dev_shared`. The network command builds `sokosumi_dev_network` with shared first, then Mainnet and Preprod. To discard a managed local database and replay after editing SQL, use `pnpm prisma:migrate:reset shared --force`. This deletes all data in that set’s development database.
5. Run `pnpm prisma:check-drift shared` and `pnpm -w migration:order`. For a change spanning both histories, repeat for each and prove the upgrade from the previous release as well as an empty build.

Generation and drift replay into a new disposable database per set. Prisma compares the replay with the current source subset. Exit 2 means drift. Network diffs must agree on both schemas. Prisma rejects cross-schema foreign keys during introspection, so the comparison removes those keys only in the shadow. It also excludes the two client-only global History and Notification selectors superseded at cutover. Test Packages runs both drift checks and separately verifies cross-schema keys on PostgreSQL. Check triggers, CHECKs, data and live database drift separately.

### Upgrade order and table identity

Test Packages compares a fresh build with a guarded upgrade from the base revision. A fresh build applies all shared migrations before either Network. An upgrade already has both Networks when new shared SQL runs.

- Keep existing table names and identities. Renaming a table or dropping and recreating it under the same name in one deploy prevents placement resealing after SQL commits. Add a new table under a new name, migrate callers and data, then retire the old table in a later release.
- Remove incoming Network foreign keys in an earlier release before changing their shared targets. Keep tables and columns required by the frozen Network baseline even after removing a key. Fresh builds still need them when they replay that baseline.
- The Network move only meets databases built before the switch. Its tooling (`scripts/network-rehearsal/catalog.ts` and everything reading placement through it) reads `network-migrations/switch-placement.json`, never `prisma/network-tables.json`. Never edit the frozen copy: a test pins its hash to `source.json`.

### Cross-schema foreign keys

Prisma omits these keys from generated SQL. Add them by hand in the network history after both tables exist. Update the [Core inventory](../../apps/core/src/lib/db/crossing-keys.ts) and [crossing-key manifest](../../packages/database/scripts/network-rehearsal/crossing-keys.ts) with the relation. Keep the [Prisma foreign-key fixture](../../packages/database/src/helpers/__fixtures__/prisma-subsets/real-crossing-fks.json) in sync with the metadata inventory in `src/helpers/prisma-subsets.test.ts`.

- **Network to shared** — Leave the child table unqualified and reference `shared."parent"` so both Networks get the key.
- **Shared to Network** — Guard the statement as in the [Network baseline](../../packages/database/network-migrations/network/migrations/20261209055118_baseline/migration.sql). Otherwise Preprod can add a second constraint or collide with the one Mainnet installed.

```sql
SET lock_timeout = '5s';
DO $cross$ BEGIN IF current_schema() = 'mainnet' THEN
  ALTER TABLE shared."child" ADD CONSTRAINT "child_jobId_fkey"
    FOREIGN KEY ("jobId") REFERENCES mainnet."Job"(id) ON UPDATE CASCADE ON DELETE CASCADE;
END IF; END $cross$;
RESET lock_timeout;
```

## Network triggers

A SQL-only `pnpm prisma:migrate:dev network --name update_trigger` supplies this wrapper. For mixed changes append it after the table DDL. Keep schema names in the stored function body explicit. Test the trigger on each Network.

```sql
DO $network_bodies$ BEGIN EXECUTE replace($network_template$
CREATE OR REPLACE FUNCTION @network@.example() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."network" := '@network@';
  RETURN NEW;
END $$;
CREATE TRIGGER example BEFORE INSERT ON @network@."example_table"
FOR EACH ROW EXECUTE FUNCTION @network@.example();
$network_template$, '@network@', current_schema()); END $network_bodies$;
```

## Throwaway PostgreSQL

For a complete application database including reference data, use [a local database without Neon](../../packages/database/database-reference.md#migrations). `prisma:apply-baselines` requires an empty database and applies both complete histories.

Deploy to a Neon database over its direct URL (`DATABASE_URL_UNPOOLED`, the host without `-pooler`). Through the pooler, Prisma's migration advisory lock can outlive the run and block every later deploy on that database.

GitHub preview provisioning verifies both URLs against the preview branch's read-write endpoint before writing them to Vercel, and Prisma's Preview preflight checks that they name the same endpoint, database and role.

The same server runs a Core `*.postgres.test.ts` locally: from `apps/core`, `RUN_DATABASE_INTEGRATION_TESTS=true pnpm exec vitest run <file>` with the URL exported. A race test needs several connections and proves itself only in CI's real PostgreSQL.

## On production data

`pnpm db:up` forks a Neon branch from production and applies the branch's pending migrations ([agent-database.md](./agent-database.md)); use it to time the migration and check invariants before and after. A green Core Preview deployment also ran `migrate deploy` on a production fork, but it is weak evidence, not a dry run.

SQL invariants are not enough: also read back what the app will parse. Any id a migration mints in SQL must pass Core's zod `uuid()` check (RFC 9562: version 1–8, variant `8`–`b`). `md5(…)::uuid` fails it most of the time; set the version and variant nibbles (for example to version 8) and validate every minted id with Core's own zod before merge.

A data script that runs beside live writers, the Drive folder backfill (`drive-folder-backfill.service.ts`) for example:

- Read every source once, Blob or another service first, before the first write. A failed or cut-short page (more pages and no cursor) throws, so an incomplete listing never passes for a complete one. Do not rescan a table for each batch.
- Insert in the live writers' lock order (the same comparator, not the database collation), so a batch and a live write cannot deadlock.
- Keep external I/O outside lock-holding transactions. For Blob-only Drive folders, read the workspace row version (`xmin`), run bounded `head` calls, then acquire the store locks and check the version inside the insert. Delete and move take the store lock, then advance the workspace version in a separate statement before any `drive_folder` write, even when no folder rows exist. This matches the workspace-first lock order of cascading deletes. A data-modifying CTE does not guarantee that order. A changed version skips that workspace’s Blob-only candidates for this batch. Rerun to fill gaps. Check file and room evidence inside the insert.
- A re-check in the insert sees the statement's snapshot. If a live writer removes the sources and then the rows while that statement runs, the insert can still restore a row. Take one transaction lock in both paths (`lockDriveFolderStores`): the remover deletes the rows under it, and the inserter checks and inserts under it. The remover deletes or moves rooms and files before the rows. A Blob 404 leaves those sources live, so keep the rows too.
- Reserve a two-integer advisory lock namespace per feature. Deduplicate and sort the actual hashed keys before locking. Sorting store names can invert lock order when hashes collide. Test the interleaving by observing blocked writers in `pg_locks` before releasing the holder.
- A row belongs to its owner's tenant. When the owner has none, skip the row and count it. Never borrow the tenant of whatever record pointed at it.
- Print ids, counts and hashes, never folder or file names. On failure print the error's kind and code, not its message. A Core script loads Core's full environment through `@/lib/db/prisma`; to run one against a local database, add `--env-file=.env.example` and export `DATABASE_URL` and the three `DATABASE_SCHEMA_*` variables, which win over the file.

Do not propose an index or a query rewrite from `schema.prisma` alone. The schema shows which indexes exist, not which the planner uses: PostgreSQL can use a non-leading index column, and a small table makes any plan fast. Read row counts from `pg_stat_user_tables` first, then run `EXPLAIN (ANALYZE, BUFFERS)` for each claim.

Judge an index by the `Buffers` line, not by the scan node. When the rows an index finds are spread over the whole table, the bitmap heap scan still reads almost every page: on soko_bot_tool_call an index on `(capability, status, turnId)` replaced the sequential scan yet cut a big Cuso's report-attachment read only from 4,983 to 4,366 buffers. An index-only scan skips the table only for pages the visibility map marks all-visible, and every update clears that mark until the next vacuum. Read `Heap Fetches` after updating rows the way production does, not only on a freshly vacuumed copy: the same read through an index carrying every selected column used 204 buffers just after `VACUUM`, and 7,244 buffers with 8,658 heap fetches once 5% of rows had a new `updatedAt`, more than the sequential scan. Count the write cost too. An update that changes any column an index holds, its key, trailing columns or predicate, cannot be a HOT update, so indexing `updatedAt` or a status that changes on completion costs every such write a new index entry; take `n_tup_hot_upd` against `n_tup_upd` from `pg_stat_user_tables` before adding one. Prisma cannot declare `INCLUDE`, and trailing key columns carry the same write cost.

## A failed migration stays half-applied

A migration file is not one transaction. When a statement fails, the statements before it stay applied and `_prisma_migrations` records a failed row (`P3018`), so a retry does nothing until someone runs `prisma migrate resolve`. Order statements so that no later one can fail on data an earlier one changed. For example, add a CHECK constraint as `NOT VALID` first, convert the data, then `VALIDATE CONSTRAINT` last.

With Prisma 7.10.1, a `DO` block can commit between batches when it is the only statement in its migration file. Adding another statement makes the runner submit both in one transaction, so the first internal `COMMIT` fails with `2D000` and the file rolls back.

## Lock timeouts

Set a 5-second lock timeout before statements that take `ACCESS EXCLUSIVE`. A waiting exclusive lock queues later reads and writes on the table.

```sql
SET lock_timeout = '5s';
-- Statements that take ACCESS EXCLUSIVE go here.
RESET lock_timeout;
```

Reset the timeout before backfills and `VALIDATE CONSTRAINT`. Use plain `SET lock_timeout` because `SET LOCAL` has no effect outside an explicit transaction block.
Keep the timeout during a backfill that rewrites rows a live lease writes so a blocked backfill releases the rows it already locked.

After generating SQL, add both lines by hand, even if `ALTER TABLE` only adds a foreign key to a table created in the same migration, because the foreign key also locks the referenced table. For pull requests, Test Packages runs this check only when the PR is ready for review, so add the lines before marking it ready.

Test Packages checks new migrations for `SET lock_timeout` whenever the file contains `ALTER TABLE`. For a migration that can safely omit the timeout, add a line in the SQL file in the form `-- lock-timeout: not needed, <reason>`.

A lock timeout fails the statement with PostgreSQL error `55P03`. Check which statements took effect and make sure the migration can safely run again. A plain redeploy stops at `P3009`.

For an open checkpoint, inspect the ledger with `pnpm prisma:deploy:network reconcile` using the same release and direct database URL. After verifying the database state, append one of these options to that command before retrying deployment.

- `--rolled-back <name>` for an unfinished migration whose partial effects have been undone.
- `--applied <name>` for an unfinished migration whose SQL has been completed and verified.
- `--close` for a completed or unchanged step with no unfinished migration. This cannot repair a table identity change.

### Concurrent index builds

Prisma 7.10.1 fails with `25001` when a migration file contains `DROP INDEX CONCURRENTLY` alongside another statement. A concurrent build therefore cannot carry its own leading drop. Give the build its own migration file so it can be retried independently. [Prisma engines pull request #5847](https://github.com/prisma/prisma-engines/pull/5847)

For a concurrent build, omit `lock_timeout` because it can cancel the build and leave an invalid index, and omit `IF NOT EXISTS` because it hides an invalid index. A failed build blocks every later production deploy with `P3009` until a human recovers it. Check `pg_stat_activity` first for a still-running `CREATE INDEX` targeting the index. Once the build has stopped and the cause is fixed, run `DROP INDEX CONCURRENTLY IF EXISTS "<index>"` on the affected schema and follow the [reconcile steps](#lock-timeouts) before deploying again.

## CI checks on migration text

`src/helpers/migration-utc-timestamp.test.ts` fails a new migration that writes `now()`, `CURRENT_TIMESTAMP` or `clock_timestamp()` without `AT TIME ZONE 'UTC'`: a `timestamp` column would get the session's local time. It skips `CREATE TABLE` defaults, which Prisma writes, and lines naming `timestamptz`. For another `timestamptz` target, add `-- utc: not needed, <reason>` on its own line.

`src/types/__tests__/partial-unique-schema-coverage.test.ts` replays migration SQL with a regex, so it misses an index renamed inside a `DO` block or loop. Add a literal `ALTER INDEX "<old>" RENAME TO "<new>"` for each such rename.
