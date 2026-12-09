/**
 * Real-Postgres proof of the `network` column on History, Notification and
 * Task events: what its check accepts, what the migration tags, and that a
 * release which does not know the column still writes charged Task events.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/helpers/__tests__/network-column.postgres.test.ts
 *
 * Every test runs in one transaction that is always rolled back.
 */
import { randomUUID } from "node:crypto";
import {
  HistoryKind,
  NotificationKind,
  type Prisma,
  TaskStatus,
} from "@sokosumi/database";
import {
  createSqlTables,
  sqlTableLayoutFromEnv,
} from "@sokosumi/database/sql-tables";
import { describe, expect, it, vi } from "vitest";

await vi.hoisted(async () => {
  const { useHistoricalTaskEventDatabase } = await import(
    "@/test/historical-task-event-database"
  );
  await useHistoricalTaskEventDatabase();
});

import { onSplitLayout, rolledBack } from "@/test/split-layout";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const { netTable, netType, sharedTable } = createSqlTables(
  sqlTableLayoutFromEnv(process.env),
);

const TABLES = ["history", "notification", "taskEvent"] as const;
type Table = (typeof TABLES)[number];
type Tx = Prisma.TransactionClient;

/** A user, their workspace and a Task in it: the parents the rows need. */
async function seedParents(tx: Tx) {
  const userId = randomUUID();
  const workspaceId = randomUUID();
  await tx.user.create({
    data: {
      id: userId,
      name: "Network Column",
      email: `${userId}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  await tx.workspace.create({ data: { id: workspaceId, userId } });
  const task = await tx.task.create({
    data: { name: "Network column", workspaceId },
  });
  return { userId, workspaceId, taskId: task.id };
}

/** A spend of the given size on Mainnet; returns its id. */
async function seedCharge(tx: Tx, cents: bigint): Promise<string> {
  const id = randomUUID();
  await tx.$executeRaw`
    INSERT INTO ${netTable("mainnet", "Transaction")} ("id", "amount", "updatedAt")
    VALUES (${id}, ${-cents}, NOW())`;
  return id;
}

/** One row in the table with the given value; resolves to its id. */
async function write(
  tx: Tx,
  table: Table,
  parents: { userId: string; taskId: string },
  network: string | null,
): Promise<string> {
  if (table === "history") {
    const row = await tx.history.create({
      data: {
        kind: HistoryKind.TASK,
        entityId: randomUUID(),
        title: "Row",
        status: TaskStatus.READY,
        sortAt: new Date(),
        network,
      },
    });
    return row.id;
  }
  if (table === "notification") {
    const row = await tx.notification.create({
      data: {
        userId: parents.userId,
        kind: NotificationKind.SYSTEM,
        referenceId: randomUUID(),
        eventId: "event",
        messageKey: "key",
        messageParams: "{}",
        network,
      },
    });
    return row.id;
  }
  const row = await tx.taskEvent.create({
    data: { taskId: parents.taskId, network },
  });
  return row.id;
}

describe.skipIf(!enabled)("the network column", () => {
  it.each(TABLES)(
    "accepts mainnet, preprod and empty on %s, and nothing else",
    async (table) => {
      await rolledBack(async (tx) => {
        const parents = await seedParents(tx);
        for (const network of [null, "mainnet", "preprod"]) {
          await write(tx, table, parents, network);
        }
        for (const network of ["Mainnet", "", "testnet"]) {
          await tx.$executeRawUnsafe("SAVEPOINT refused");
          await expect(write(tx, table, parents, network)).rejects.toThrow(
            `${table}_network_check`,
          );
          await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT refused");
        }
      });
    },
  );

  it("has its three checks validated", async () => {
    await rolledBack(async (tx) => {
      const validated = await tx.$queryRaw<{ conname: string }[]>`
        SELECT conname FROM pg_constraint
        WHERE contype = 'c' AND convalidated
          AND conname = ANY(${TABLES.map((table) => `${table}_network_check`)})
        ORDER BY conname`;
      expect(validated.map((row) => row.conname)).toEqual([
        "history_network_check",
        "notification_network_check",
        "taskEvent_network_check",
      ]);
    });
  });

  it("keeps the tag of a Job's History row when the Job changes", async () => {
    await rolledBack(async (tx) => {
      const { userId, workspaceId } = await seedParents(tx);
      const [pricingId, agentId, jobId] = [1, 2, 3].map(() => randomUUID());
      await tx.$executeRaw`
        INSERT INTO ${netTable("mainnet", "AgentPricing")} ("id", "updatedAt", "pricingType")
        VALUES (${pricingId}, NOW(), 'FREE'::${netType("mainnet", "PricingType")})`;
      await tx.$executeRaw`
        INSERT INTO ${netTable("mainnet", "Agent")} (
          "id", "updatedAt", "blockchainIdentifier", "name", "apiBaseUrl",
          "lastUptimeCheck", "uptimeCount", "uptimeCheckCount", "pricingId", "isShown")
        VALUES (${agentId}, NOW(), ${agentId}, 'Agent', 'https://example.test',
          NOW(), 1, 1, ${pricingId}, true)`;
      await tx.$executeRaw`
        INSERT INTO ${netTable("mainnet", "Job")} (
          "id", "updatedAt", "ownerId", "agentId", "agentJobId", "jobType",
          "workspaceId", "name")
        VALUES (${jobId}, NOW(), ${userId}, ${agentId}, 'remote',
          'FREE'::${netType("mainnet", "JobType")}, ${workspaceId}::uuid, 'Before')`;
      const row = () =>
        tx.history.findUniqueOrThrow({
          where: { kind_entityId: { kind: HistoryKind.JOB, entityId: jobId } },
          select: { title: true, network: true },
        });
      // Today's bodies write no Network; the split layout's write it at once.
      expect(await row()).toEqual({
        title: "Before",
        network: onSplitLayout ? "mainnet" : null,
      });

      await tx.$executeRaw`
        UPDATE ${sharedTable("history")} SET "network" = 'mainnet'
        WHERE "kind" = 'JOB' AND "entityId" = ${jobId} AND "network" IS NULL`;
      await tx.$executeRaw`
        UPDATE ${netTable("mainnet", "Job")} SET "name" = 'After' WHERE "id" = ${jobId}`;

      expect(await row()).toEqual({ title: "After", network: "mainnet" });
    });
  });

  it("takes a charged Task event from a release that does not know the column", async () => {
    await rolledBack(async (tx) => {
      const old = await seedParents(tx);
      const current = await seedParents(tx);
      const oldCharge = await seedCharge(tx, 500n);
      const currentCharge = await seedCharge(tx, 500n);

      // The previous release names its columns; `network` is not among them.
      const oldEventId = randomUUID();
      await tx.$executeRaw`
        INSERT INTO ${sharedTable("taskEvent")} ("id", "updatedAt", "taskId", "cents", "transactionId")
        VALUES (${oldEventId}, NOW(), ${old.taskId}, 500, ${oldCharge})`;
      const currentEvent = await tx.taskEvent.create({
        data: {
          taskId: current.taskId,
          cents: 500n,
          network: "mainnet",
        },
      });

      await tx.$executeRaw`
        INSERT INTO ${netTable("mainnet", "task_event_charge")} ("taskEventId", "network", "transactionId")
        VALUES (${currentEvent.id}, 'mainnet', ${currentCharge})`;

      // History counts a charge through its link (ticket 54, slice 4). The
      // old release's event has no tag, so it cannot have a link, and counts
      // nothing: the rollback rule. No release that old may serve again.
      const spend = await tx.history.findMany({
        where: {
          kind: HistoryKind.TASK,
          entityId: { in: [old.taskId, current.taskId] },
        },
        select: { entityId: true, amount: true, network: true },
      });
      expect(spend).toHaveLength(2);
      expect(spend).toEqual(
        expect.arrayContaining([
          { entityId: old.taskId, amount: 0n, network: null },
          { entityId: current.taskId, amount: 500n, network: null },
        ]),
      );

      // Deleting a Transaction empties the pointer and leaves the Network.
      // The split test layout has no key from the event to Mainnet's
      // Transaction (ticket 29, slice 3; ticket 54 owns what replaces it):
      // there the pointer stays.
      await tx.$executeRaw`
        DELETE FROM ${netTable("mainnet", "Transaction")}
        WHERE "id" IN (${oldCharge}, ${currentCharge})`;
      const events =
        await tx.$queryRaw`SELECT id, "transactionId", network FROM ${sharedTable("taskEvent")}
        WHERE id IN (${oldEventId}, ${currentEvent.id})`;
      expect(events).toHaveLength(2);
      expect(events).toEqual(
        expect.arrayContaining([
          {
            id: oldEventId,
            transactionId: onSplitLayout ? oldCharge : null,
            network: null,
          },
          {
            id: currentEvent.id,
            transactionId: null,
            network: "mainnet",
          },
        ]),
      );
    });
  });
});
