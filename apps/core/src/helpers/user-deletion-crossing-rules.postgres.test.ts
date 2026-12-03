import type { Prisma } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { netTable, sharedTable } from "@sokosumi/database/sql-tables";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

await vi.hoisted(async () => {
  const { useHistoricalTaskEventDatabase } = await import(
    "@/test/historical-task-event-database"
  );
  await useHistoricalTaskEventDatabase();
});

import {
  NETWORK_TO_SHARED_KEYS,
  SHARED_TO_NETWORK_KEYS,
} from "@/lib/db/crossing-keys";
import type { Network } from "@/lib/network";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";
import {
  type DeletionBlocker,
  type DeletionWorld,
  insertRow,
  networkRowsAfterDeletion,
  seedDeletionBlocker,
  seedDeletionWorld,
} from "@/test-fixtures/user-deletion-world";

const ON_POSTGRES =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

// The oracle is the database: with Core's own steps switched off, the foreign
// keys alone decide what an account deletion removes, clears or refuses, as
// they did before Core enforced them.
//
// Needs the database to itself, as CI's one database per worker gives it
// (`POSTGRES_TEST_DATABASE_PER_WORKER=true`), or run this file alone: it
// compares every table, and drops the keys inside its transaction, which
// locks their tables against every other session until it rolls back.
const core = vi.hoisted(() => ({
  appliesTheRules: true,
  counts: {} as Record<string, number>,
}));
vi.mock("./user-deletion-crossing-rules", async (importOriginal) => {
  const { recordedRules } = await import("@/test-fixtures/user-deletion-world");
  return recordedRules(
    await importOriginal<typeof import("./user-deletion-crossing-rules")>(),
    core,
  );
});
vi.mock("@sentry/node", () => ({ captureMessage: vi.fn() }));

type Tx = Prisma.TransactionClient;
type Digests = Record<string, string>;

const ownedByUser = (owners: readonly string[]) => owners.includes("user");

interface ReferencedParents {
  key: string;
  parentTable: PrismaRaw.Sql;
  ids: string[];
}

/**
 * For every key of this flow that deletes or clears, on every Network it
 * applies to: the parent rows that child rows point at now.
 */
async function referencedParents(
  tx: Tx,
  networks: readonly Network[],
): Promise<ReferencedParents[]> {
  const keys = networks.flatMap((network) => [
    ...NETWORK_TO_SHARED_KEYS.map(
      ([child, [column], parent, onDelete, , , owners]) => ({
        key: `${network} ${child}.${column}`,
        childTable: netTable(network, child),
        column,
        parentTable: sharedTable(parent),
        filter: PrismaRaw.empty,
        applies: onDelete !== "Restrict" && ownedByUser(owners),
      }),
    ),
    ...SHARED_TO_NETWORK_KEYS.map(
      ([child, [column], parent, , , , owners, routing]) => ({
        key: `${network} ${child}.${column}`,
        childTable: sharedTable(child),
        column,
        parentTable: netTable(network, parent),
        // A row with a Network belongs to it, one without to Mainnet.
        filter:
          routing === "tagged"
            ? PrismaRaw.sql`AND COALESCE(c.network, 'mainnet') = ${network}`
            : PrismaRaw.empty,
        applies:
          ownedByUser(owners) &&
          (routing === "tagged" || network === "mainnet"),
      }),
    ),
  ]);
  const parents: ReferencedParents[] = [];
  for (const {
    key,
    childTable,
    column,
    parentTable,
    filter,
    applies,
  } of keys) {
    if (!applies) continue;
    const reference = PrismaRaw.raw(`c."${column}"`);
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT DISTINCT ${reference}::text AS id
      FROM ${childTable} c
      WHERE ${reference} IS NOT NULL ${filter}
    `;
    parents.push({ key, parentTable, ids: rows.map(({ id }) => id) });
  }
  return parents;
}

/** The keys whose rows pointed at a parent that is gone now. */
async function keysWithAParentGone(
  tx: Tx,
  parents: readonly ReferencedParents[],
): Promise<string[]> {
  const gone: string[] = [];
  for (const { key, parentTable, ids } of parents) {
    const [{ left }] = await tx.$queryRaw<{ left: number }[]>`
      SELECT count(*)::int AS left FROM ${parentTable} WHERE id::text = ANY(${ids})
    `;
    if (left < ids.length) gone.push(key);
  }
  return gone;
}

// What PostgreSQL generates anew for a row in every run, so no two runs
// agree on it: an invalidation's id and its number from a sequence. Every
// other value of every table is compared.
const RUN_SPECIFIC: Record<string, string> = {
  taskEvent: "to_jsonb(t) - 'transactionId'",
  calendar_invalidation_outbox:
    "(to_jsonb(t) - 'id' - 'calendarRevision') #- '{payload,calendarRevision}'",
};

/** Row count and a digest of every row, for every table of this layout. */
async function tableDigests(tx: Tx): Promise<Digests> {
  const schemas = [...new Set(Object.values(testSchemaNames()))];
  const tables = await tx.$queryRaw<{ name: string; table: string }[]>`
    SELECT format('%I.%I', n.nspname, c.relname) AS name, c.relname AS table
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p') AND n.nspname = ANY(${schemas})
    ORDER BY 1
  `;
  const rows = await tx.$queryRawUnsafe<{ name: string; digest: string }[]>(
    tables
      .map(({ name, table }) => {
        const row = `md5((${RUN_SPECIFIC[table] ?? "t"})::text)`;
        return `
          SELECT '${name}' AS name, count(*) || ' rows ' || md5(COALESCE(
            string_agg(${row}, '' ORDER BY ${row}), '')) AS digest
          FROM ${name} t`;
      })
      .join(" UNION ALL "),
  );
  return Object.fromEntries(rows.map(({ name, digest }) => [name, digest]));
}

/** Core's refusal code, or "foreign key" for a key's own violation. */
function refusalCode(error: {
  code?: string;
  body?: { code?: string };
  meta?: { driverAdapterError?: { cause?: { originalCode?: string } } };
}): string | undefined {
  // 23503 is a key's violation, 23001 its RESTRICT form; Prisma reports a
  // model call's as P2003.
  const postgresCode = error.meta?.driverAdapterError?.cause?.originalCode;
  return error.code === "P2003" ||
    postgresCode === "23503" ||
    postgresCode === "23001"
    ? "foreign key"
    : (error.body?.code ?? error.code);
}

/** Drops every foreign key between a Network's schema and the shared one. */
async function dropCrossingKeys(tx: Tx): Promise<number> {
  const keys = [...NETWORK_TO_SHARED_KEYS, ...SHARED_TO_NETWORK_KEYS];
  const statements = await tx.$queryRaw<{ statement: string }[]>`
    SELECT format('ALTER TABLE %s DROP CONSTRAINT %I', con.conrelid::regclass, con.conname) AS statement
    FROM pg_constraint con
    JOIN pg_class child ON child.oid = con.conrelid
    JOIN pg_class parent ON parent.oid = con.confrelid
    JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = con.conkey[1]
    JOIN unnest(
      ${keys.map(([child]) => child)}::text[],
      ${keys.map(([, [column]]) => column)}::text[],
      ${keys.map(([, , parent]) => parent)}::text[]
    ) AS key(child, child_column, parent)
      ON key.child = child.relname AND key.child_column = att.attname AND key.parent = parent.relname
    WHERE con.contype = 'f'
  `;
  for (const { statement } of statements) {
    await tx.$executeRawUnsafe(statement);
  }
  return statements.length;
}

// S4 stays until 54-15 removes it (open question 4); inside the Network the
// database key does its work, so the statement changes no row.
const KEPT_SCHEDULE_RULE = "soko_bot_schedule.jobId";
describe.runIf(ON_POSTGRES)(
  "the account deletion and the crossing keys",
  () => {
    let prisma: typeof import("@/lib/db/prisma").default;
    let prepareTasksForUserDeletion: typeof import("./user-deletion-tasks").prepareTasksForUserDeletion;
    let countOrphans: typeof import("@/lib/db/crossing-key-orphans").countCrossingKeyOrphans;
    let pauseKey: string;
    const networks: Network[] = onSplitLayout
      ? ["mainnet", "preprod"]
      : ["mainnet"];

    beforeAll(async () => {
      vi.stubEnv("NETWORK_PREPROD_ENABLED", onSplitLayout ? "true" : "false");
      ({ default: prisma } = await import("@/lib/db/prisma"));
      ({ prepareTasksForUserDeletion } = await import("./user-deletion-tasks"));
      ({ countCrossingKeyOrphans: countOrphans } = await import(
        "@/lib/db/crossing-key-orphans"
      ));
      ({ PREPROD_PAUSE_KEY: pauseKey } = await import(
        "@/helpers/preprod-control"
      ));
      // Core stamps rows with its own clock; every run must stamp the same.
      vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-02-01") });
    }, 60_000);

    afterAll(() => {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    });

    /**
     * Seeds a world, runs `run` on it, and rolls everything back. Preprod is
     * paused unless `preprod` opens it: no pause row means paused.
     */
    async function inWorld(
      run: (tx: Tx, world: DeletionWorld) => Promise<void>,
      preprod: "off" | "paused" | "open" = "paused",
    ): Promise<void> {
      const rollback = new Error("Roll back the world");
      await expect(
        prisma.$transaction(
          async (tx) => {
            const world = await seedDeletionWorld(tx, networks, "pre-drop");
            if (preprod === "open") {
              await insertRow(tx, sharedTable("sync_metadata"), {
                id: world.id("pause"),
                key: pauseKey,
                cursorId: "open",
                lastSyncedAt: "2026-01-01T00:00:00",
                updatedAt: "2026-01-01T00:00:00",
              });
            }
            expect(
              await tx.$queryRaw`
                SELECT "cursorId" FROM ${sharedTable("sync_metadata")} WHERE "key" = ${pauseKey}`,
            ).toEqual(preprod === "open" ? [{ cursorId: "open" }] : []);
            await tx.$executeRaw`SAVEPOINT world`;
            await run(tx, world);
            throw rollback;
          },
          { timeout: 120_000 },
        ),
      ).rejects.toBe(rollback);
    }

    /** The deletion, inside the world's transaction so it rolls back with it. */
    function deleteAccount(
      tx: Tx,
      userId: string,
      options: { rules: boolean; beforeUserDelete?: () => Promise<void> },
    ): Promise<void> {
      core.appliesTheRules = options.rules;
      core.counts = {};
      // The chat rooms are read after the Jobs went and before the User does.
      const chatRoom = {
        ...tx.chatRoom,
        findMany: async (...args: Parameters<Tx["chatRoom"]["findMany"]>) => {
          await options.beforeUserDelete?.();
          return tx.chatRoom.findMany(...args);
        },
      };
      const client = new Proxy(tx, {
        get: (target, property, receiver) =>
          property === "chatRoom"
            ? chatRoom
            : Reflect.get(target, property, receiver),
      });
      return prepareTasksForUserDeletion(userId, {
        $transaction: (callback: (client: Tx) => Promise<unknown>) =>
          callback(client),
      } as never);
    }

    /**
     * The comparison's two sides share the deletion's statements on Jobs,
     * claims and payments, so equal digests cannot show that those select
     * the right rows. This does: the rows that must stay, and the ones that
     * must go, by id.
     */
    async function expectTheNamedRows(tx: Tx, { id }: DeletionWorld) {
      for (const network of networks) {
        const links = await tx.$queryRaw<{ jobId: string }[]>`
          SELECT "jobId" FROM ${netTable(network, "soko_bot_delegation_job")}
          WHERE "delegationId" = ANY(${[id(`delegation.${network}`), id("delegation.twin")]}::uuid[])`;
        expect(links).toEqual(
          network === "mainnet" ? [{ jobId: id("job.twin") }] : [],
        );
        for (const [table, { kept, gone }] of Object.entries(
          networkRowsAfterDeletion(network),
        ) as [
          keyof ReturnType<typeof networkRowsAfterDeletion>,
          { kept: readonly string[]; gone: readonly string[] },
        ][]) {
          const rows = await tx.$queryRaw<{ id: string }[]>`
            SELECT "id" FROM ${netTable(network, table)}
            WHERE "id" = ANY(${[...kept, ...gone].map(id)})`;
          expect(
            rows.map((row) => row.id).sort(),
            `${network} ${table}`,
          ).toEqual(kept.map(id).sort());
        }
      }
    }

    async function backToTheWorld(tx: Tx) {
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT world`;
    }

    // A pause stops Preprod's work, not its rows: a paused Preprod is swept
    // like an open one.
    it.each(onSplitLayout ? (["paused", "open"] as const) : (["off"] as const))(
      "leaves every table as the keys alone leave it, with the keys and without them, while Preprod is %s",
      async (preprod) => {
        let seeded: Digests = {};
        let byTheKeys: Digests = {};
        let byCoreBesideTheKeys: Digests = {};
        let byCoreAlone: Digests = {};
        let orphansByCoreAlone: Awaited<ReturnType<typeof countOrphans>> = [];
        let parents: ReferencedParents[] = [];
        let keysThatFired: string[] = [];
        let droppedKeys = 0;
        let changedBesideTheKeys: Record<string, number> = {};
        let changedAlone: Record<string, number> = {};

        await inWorld(async (tx, world) => {
          const { ada } = world;
          // The split test layout drops this key (ticket 29, slice 3);
          // production keeps it until ticket 54, so the rules are compared
          // with it, back in this rolled-back transaction after each reset.
          const withTheEventDebitKey = async () => {
            if (!onSplitLayout) return;
            const names = testSchemaNames();
            await tx.$executeRawUnsafe(
              `ALTER TABLE "${names.DATABASE_SCHEMA_SHARED}"."taskEvent" ADD CONSTRAINT "taskEvent_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "${names.DATABASE_SCHEMA_MAINNET}"."Transaction"(id) ON UPDATE CASCADE ON DELETE SET NULL NOT VALID`,
            );
          };
          const historicalColumns = () => tx.$queryRaw<
            { id: string; debit: string | null }[]
          >`
            SELECT id, "transactionId" AS debit FROM ${sharedTable("taskEvent")} ORDER BY id`;
          await withTheEventDebitKey();
          seeded = await tableDigests(tx);
          parents = await referencedParents(tx, networks);

          await deleteAccount(tx, ada, { rules: false });
          await expectTheNamedRows(tx, world);
          byTheKeys = await tableDigests(tx);
          const physical = await historicalColumns();
          keysThatFired = await keysWithAParentGone(tx, parents);
          await backToTheWorld(tx);
          await withTheEventDebitKey();

          await deleteAccount(tx, ada, { rules: true });
          changedBesideTheKeys = core.counts;
          await expectTheNamedRows(tx, world);
          byCoreBesideTheKeys = await tableDigests(tx);
          expect(await historicalColumns()).toEqual(physical);
          await backToTheWorld(tx);
          await withTheEventDebitKey();

          await tx.$executeRaw`ALTER TABLE ${sharedTable("taskEvent")} DROP CONSTRAINT "taskEvent_transactionId_fkey"`;
          droppedKeys = await dropCrossingKeys(tx);
          await deleteAccount(tx, ada, { rules: true });
          changedAlone = core.counts;
          await expectTheNamedRows(tx, world);
          byCoreAlone = await tableDigests(tx);
          const stale = new Set(
            networks.map((network) => world.id(`event.charged.${network}`)),
          );
          expect(await historicalColumns()).toEqual(
            physical.map((row) =>
              stale.has(row.id)
                ? { ...row, debit: world.id("transaction.adaSpend") }
                : row,
            ),
          );
          orphansByCoreAlone = await countOrphans(tx);
        }, preprod);

        // 30 keys from each Network into shared, 7 from shared into Mainnet.
        expect(droppedKeys).toBe(
          NETWORK_TO_SHARED_KEYS.length * networks.length +
            SHARED_TO_NETWORK_KEYS.length,
        );
        expect(byTheKeys).not.toEqual(seeded);
        expect(byCoreBesideTheKeys).toEqual(byTheKeys);
        expect(byCoreAlone).toEqual(byTheKeys);

        // While the keys exist they do the work where the parent is deleted,
        // and each of Core's statements after it changes no row. Any other
        // count is a row Core changed that the keys would not have.
        expect(
          Object.entries(changedBesideTheKeys).filter(([, rows]) => rows > 0),
        ).toEqual([]);
        // Without them every statement does its key's work.
        const keys = [
          ...new Set(parents.map(({ key }) => key.split(" ")[1])),
          KEPT_SCHEDULE_RULE,
        ].sort();
        expect(Object.keys(changedAlone).sort()).toEqual(keys);
        expect(
          Object.entries(changedAlone).filter(
            ([key, rows]) => rows === 0 && key !== KEPT_SCHEDULE_RULE,
          ),
        ).toEqual([]);
        // The schedule's key to its Job is inside each Network and is not
        // dropped: the database removed the schedules before the statement ran.
        expect(changedAlone[KEPT_SCHEDULE_RULE]).toBe(0);
        expect(orphansByCoreAlone.filter(({ count }) => count > 0n)).toEqual(
          [],
        );

        // The world holds a row behind every key that deletes or clears, on
        // every Network the key applies to: the deletion removed a row it
        // pointed at. A key added to the table without a row here fails this.
        expect(keysThatFired).toEqual(parents.map(({ key }) => key));
        // The retired delegation Job key no longer belongs to account deletion.
        expect(parents).toHaveLength(networks.length === 2 ? 31 : 18);
      },
      120_000,
    );

    const BLOCKERS: Record<
      DeletionBlocker,
      { key: string; code: string; late?: true }
    > = {
      "job hired by a Soko Bot": {
        key: "Job.creatorSokoBotId",
        code: "ACCOUNT_DELETION_SOKO_BOT_HIRED_JOB",
      },
      "job hired by the personal Project's Soko Bot, in the personal workspace":
        {
          key: "Job.creatorSokoBotId",
          code: "ACCOUNT_DELETION_SOKO_BOT_HIRED_JOB",
        },
      "payment on a subtask": {
        key: "task_x402_payment.taskId",
        code: "ACCOUNT_DELETION_SUBTASK_HAS_PAYMENT",
      },
      "job in the personal workspace": {
        key: "Job.workspaceId",
        code: "ACCOUNT_DELETION_WORKSPACE_HAS_JOB",
        late: true,
      },
    };

    it("has a refusal case for every key of this flow that restricts", () => {
      expect(
        [...new Set(Object.values(BLOCKERS).map(({ key }) => key))].sort(),
      ).toEqual(
        NETWORK_TO_SHARED_KEYS.filter(
          ([, , , onDelete, , , owners]) =>
            onDelete === "Restrict" && ownedByUser(owners),
        )
          .map(([child, [column]]) => `${child}.${column}`)
          .sort(),
      );
    });

    describe.each(networks)("a blocking row on %s", (network) => {
      it.each(
        Object.entries(BLOCKERS) as [
          DeletionBlocker,
          (typeof BLOCKERS)[DeletionBlocker],
        ][],
      )(
        "refuses on a %s, where the key refuses",
        async (blocker, { code, late }) => {
          await inWorld(async (tx, world) => {
            const add = () => seedDeletionBlocker(tx, network, world, blocker);
            const refused = async (rules: boolean) => {
              if (!late) await add();
              const outcome = await deleteAccount(tx, world.ada, {
                rules,
                beforeUserDelete: late ? add : undefined,
              }).then(() => "deleted", refusalCode);
              const transaction = await tx.$queryRaw`SELECT 1`.then(
                () => "open",
                () => "aborted",
              );
              await backToTheWorld(tx);
              return [outcome, transaction];
            };

            // The key's own error, which leaves the transaction aborted.
            expect(await refused(false)).toEqual(["foreign key", "aborted"]);
            expect(await refused(true)).toEqual([code, "open"]);
            await dropCrossingKeys(tx);
            await tx.$executeRaw`SAVEPOINT world`;
            expect(await refused(true)).toEqual([code, "open"]);
          });
        },
        120_000,
      );
    });
  },
);
