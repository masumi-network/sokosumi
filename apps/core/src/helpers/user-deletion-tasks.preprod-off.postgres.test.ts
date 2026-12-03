import type { Prisma } from "@sokosumi/database";
import {
  createSqlTables,
  netTable,
  sharedTable,
} from "@sokosumi/database/sql-tables";
import { v7 } from "uuid";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { expectCoreLog } from "@/test/core-log";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";
import {
  insertRow,
  seedDeletionWorld,
} from "@/test-fixtures/user-deletion-world";

vi.mock("@sentry/node", () => ({ captureMessage: vi.fn() }));

const paymentChecks = vi.hoisted(() => vi.fn());
vi.mock("./user-deletion-network", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./user-deletion-network")>();
  return {
    ...actual,
    findPendingClaim: async (
      ...args: Parameters<typeof actual.findPendingClaim>
    ) => {
      paymentChecks();
      return actual.findPendingClaim(...args);
    },
  };
});

// Only the split layout has a Preprod schema to stay away from. PostgreSQL
// decides: with that schema renamed away, a statement that names it fails.
describe.runIf(onSplitLayout)(
  "the account deletion while Preprod is off",
  () => {
    let prisma: typeof import("@/lib/db/prisma").default;
    let prepareTasksForUserDeletion: typeof import("./user-deletion-tasks").prepareTasksForUserDeletion;

    beforeAll(async () => {
      vi.stubEnv("NETWORK_PREPROD_ENABLED", "false");
      ({ default: prisma } = await import("@/lib/db/prisma"));
      ({ prepareTasksForUserDeletion } = await import("./user-deletion-tasks"));
    }, 60_000);

    afterAll(() => vi.unstubAllEnvs());

    it("deletes the account on Mainnet without a statement on Preprod", async () => {
      const rollback = new Error("Roll back the world");
      let users: unknown[] | undefined;
      await expect(
        prisma.$transaction(
          async (tx) => {
            const { ada } = await seedDeletionWorld(tx, ["mainnet"]);
            await tx.$executeRaw`ALTER SCHEMA "preprod" RENAME TO "preprod_renamed_away"`;

            await prepareTasksForUserDeletion(ada, {
              $transaction: (
                callback: (
                  client: Prisma.TransactionClient,
                ) => Promise<unknown>,
              ) => callback(tx),
            } as never);

            users = await tx.user.findMany({ where: { id: ada } });
            throw rollback;
          },
          { timeout: 60_000 },
        ),
      ).rejects.toBe(rollback);
      expect(users).toEqual([]);
    }, 60_000);
    describe("a committed claim while Preprod is off", () => {
      let ada: string;
      let bob: string;
      let organizationId: string;
      let debit: string;
      let claim: string;
      let tables: ReturnType<typeof createSqlTables>;

      beforeEach(async () => {
        ada = v7();
        bob = v7();
        organizationId = v7();
        debit = v7();
        claim = v7();
        const schemas = testSchemaNames();
        tables = createSqlTables({
          shared: schemas.DATABASE_SCHEMA_SHARED,
          mainnet: schemas.DATABASE_SCHEMA_MAINNET,
          preprod: schemas.DATABASE_SCHEMA_PREPROD,
          preprodOn: true,
        });
        for (const id of [ada, bob]) {
          await prisma.user.create({
            data: {
              id,
              name: "Fixture",
              email: `${id}@example.test`,
              emailVerified: true,
              createdAt: new Date(),
              updatedAt: new Date(),
              workspace: { create: {} },
            },
          });
        }
        await insertRow(prisma, sharedTable("organization"), {
          id: organizationId,
          name: "Fixture",
          slug: organizationId,
        });
        await insertRow(prisma, sharedTable("member"), {
          id: v7(),
          organizationId,
          userId: ada,
          role: "owner",
        });
        await insertRow(prisma, tables.netTable("preprod", "Transaction"), {
          id: debit,
          userId: ada,
          organizationId,
          amount: -1,
          updatedAt: new Date(),
        });
        await insertRow(prisma, netTable("mainnet", "Transaction"), {
          id: debit,
          userId: bob,
          amount: -1,
          updatedAt: new Date(),
        });
        await insertRow(
          prisma,
          tables.netTable("preprod", "task_payment_claim"),
          {
            id: claim,
            transactionId: debit,
            network: "preprod",
            blockchainIdentifier: claim,
            purchasePayload: {},
            status: "PURCHASED",
            updatedAt: new Date(),
          },
        );
      });

      afterEach(async () => {
        await prisma.$executeRaw`DELETE FROM ${tables.netTable("preprod", "task_payment_claim")} WHERE id = ${claim}`;
        await prisma.$executeRaw`DELETE FROM ${tables.netTable("preprod", "Transaction")} WHERE id = ${debit}`;
        await prisma.organization.deleteMany({ where: { id: organizationId } });
        await prisma.user.deleteMany({ where: { id: { in: [ada, bob] } } });
      });

      it("deletes the other account despite an equal-ID Preprod claim debit", async () => {
        await prepareTasksForUserDeletion(bob, prisma);
        expect(await prisma.user.findUnique({ where: { id: bob } })).toBeNull();
        expect(
          await prisma.$queryRaw`SELECT id FROM ${tables.netTable("preprod", "task_payment_claim")} WHERE id = ${claim}`,
        ).toHaveLength(1);
        expect(
          await prisma.$queryRaw`SELECT "userId" FROM ${tables.netTable("preprod", "Transaction")} WHERE id = ${debit}`,
        ).toEqual([{ userId: ada }]);
      });

      it("allows Organization deletion and preserves its claim and debit", async () => {
        const { prepareOrganizationForDeletion } = await import(
          "./organization-deletion"
        );
        await prepareOrganizationForDeletion(organizationId, ada, prisma);
        expect(
          await prisma.organization.findUnique({
            where: { id: organizationId },
          }),
        ).toBeNull();
        expect(
          await prisma.$queryRaw`SELECT "organizationId", "userId" FROM ${tables.netTable("preprod", "Transaction")} WHERE id = ${debit}`,
        ).toEqual([{ organizationId: null, userId: ada }]);
        expect(
          await prisma.$queryRaw`SELECT id FROM ${tables.netTable("preprod", "task_payment_claim")} WHERE id = ${claim}`,
        ).toHaveLength(1);
      });

      it("waits for the user lock, rolls back the refusal, and leaves another account usable", async () => {
        paymentChecks.mockClear();
        const locked = Promise.withResolvers<number>();
        const release = Promise.withResolvers<void>();
        const holding = prisma.$transaction(
          async (tx) => {
            await tx.$queryRaw`SELECT id FROM ${sharedTable("user")} WHERE id = ${ada} FOR UPDATE`;
            const [{ pid }] = await tx.$queryRaw<
              { pid: number }[]
            >`SELECT pg_backend_pid() AS pid`;
            locked.resolve(pid);
            await release.promise;
          },
          { timeout: 15_000 },
        );
        const pid = await Promise.race([
          locked.promise,
          holding.then(() => {
            throw new Error("Lock holder ended before its signal");
          }),
        ]);
        expectCoreLog(
          "warn",
          "Account deletion refused by a task payment claim",
        );
        const deleting = prepareTasksForUserDeletion(ada, prisma).then(
          () => undefined,
          (error: unknown) => error,
        );
        try {
          await vi.waitFor(
            async () => {
              const [{ waiting }] = await prisma.$queryRaw<
                { waiting: boolean }[]
              >`
              SELECT EXISTS (SELECT FROM pg_stat_activity WHERE datname = current_database() AND ${pid}::int = ANY(pg_blocking_pids(pid))) AS waiting
            `;
              expect(waiting).toBe(true);
            },
            { timeout: 3_000, interval: 10 },
          );
          expect(paymentChecks).not.toHaveBeenCalled();
        } finally {
          release.resolve();
          await holding;
          await deleting;
        }
        expect(await deleting).toMatchObject({
          body: { code: "ACCOUNT_DELETION_TASK_PAYMENT_CLAIM" },
        });
        expect(
          await prisma.user.findUnique({ where: { id: ada } }),
        ).not.toBeNull();
        await prepareTasksForUserDeletion(bob, prisma);
        expect(await prisma.user.findUnique({ where: { id: bob } })).toBeNull();
      });
    });
  },
);
