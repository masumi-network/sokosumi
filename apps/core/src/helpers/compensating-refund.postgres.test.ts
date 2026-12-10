/**
 * Real-PostgreSQL ordering test for `createCompensatingRefund` paired with
 * `writeOffUnlessLiveCuso` on an archived Cuso Project (1,000 pairs under both
 * real and fixed same-ms clocks).
 *
 * The Job refund opens a Mainnet-side transaction on the split layout.
 * The test exercises that connection as well as today's layout, where every
 * model is in public and the default client uses the same delegates.
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { CMO_SOKO_BOT_VERSION_IDS } from "@sokosumi/soko-bot";
import type { Pool } from "pg";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { MainnetScope } from "@/lib/db/network-scope";
import { copyPostgresTestDatabase } from "@/test/postgres-database-copy";
import { onSplitLayout } from "@/test/split-layout";

const CREDIT = 10_000_000_000n;

const hoisted = vi.hoisted(() => ({
  pools: [] as Pool[],
}));

vi.unmock("@/lib/db/prisma");
vi.mock("@vercel/functions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vercel/functions")>();
  return {
    ...actual,
    attachDatabasePool: (pool: Pool) => {
      hoisted.pools.push(pool);
      actual.attachDatabasePool(pool);
    },
  };
});

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

function uuidV7Ms(id: string): number {
  const hex = id.replace(/-/g, "").slice(0, 12);
  return Number.parseInt(hex, 16);
}

describe.runIf(enabled)(
  "createCompensatingRefund + writeOffUnlessLiveCuso ordering (PostgreSQL)",
  () => {
    let copy: Awaited<ReturnType<typeof copyPostgresTestDatabase>>;
    let prisma: typeof import("@/lib/db/prisma").default;
    let createNetworkScope: typeof import("@/lib/db/network-scope").createNetworkScope;
    let createCompensatingRefund: typeof import("@/helpers/compensating-refund").createCompensatingRefund;
    let refundJob: typeof import("@/services/job-refund").refundJob;
    let refundFailedTaskPaymentClaim: typeof import("@/services/task-payment-claim.service").refundFailedTaskPaymentClaim;
    let refundRefusedTaskX402Payment: typeof import("@/services/task-x402-payment.refund").refundRefusedTaskX402Payment;
    let taskX402FailureReasons: typeof import("@/services/task-x402-payment.refund").TASK_X402_FAILURE_REASONS;

    beforeAll(async () => {
      const source =
        process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL;
      if (!source) throw new Error("Missing DATABASE_URL");
      copy = await copyPostgresTestDatabase(source, "credit_refund_test");
      vi.stubEnv("TZ", "UTC");
      vi.stubEnv("DATABASE_URL", copy.url);
      vi.stubEnv("DATABASE_URL_UNPOOLED", copy.url);
      delete (globalThis as { coreDatabase?: unknown }).coreDatabase;
      vi.resetModules();
      const [
        prismaMod,
        scopeMod,
        refundMod,
        jobRefundMod,
        claimServiceMod,
        x402RefundMod,
      ] = await Promise.all([
        import("@/lib/db/prisma"),
        import("@/lib/db/network-scope"),
        import("@/helpers/compensating-refund"),
        import("@/services/job-refund"),
        import("@/services/task-payment-claim.service"),
        import("@/services/task-x402-payment.refund"),
      ]);
      prisma = prismaMod.default;
      createNetworkScope = scopeMod.createNetworkScope;
      createCompensatingRefund = refundMod.createCompensatingRefund;
      refundJob = jobRefundMod.refundJob;
      refundFailedTaskPaymentClaim =
        claimServiceMod.refundFailedTaskPaymentClaim;
      refundRefusedTaskX402Payment = x402RefundMod.refundRefusedTaskX402Payment;
      taskX402FailureReasons = x402RefundMod.TASK_X402_FAILURE_REASONS;
    }, 120_000);

    afterAll(async () => {
      try {
        await Promise.all(hoisted.pools.map((pool) => pool.end()));
      } finally {
        vi.unstubAllEnvs();
        await copy?.drop();
      }
    }, 60_000);

    it("proves 1,000 createCompensatingRefund + writeOffUnlessLiveCuso pairs under real and fixed same-ms clocks always order refund before write-off", async () => {
      const mainnet = createNetworkScope("mainnet");
      for (const mode of ["real", "fixed"] as const) {
        const userId = randomUUID();
        const orgId = `org-rw-${mode}-${randomUUID().slice(0, 8)}`;
        await prisma.user.create({
          data: {
            id: userId,
            name: `rw-${mode}`,
            email: `${userId}@example.test`,
            emailVerified: true,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        });
        await prisma.organization.create({
          data: {
            id: orgId,
            name: `rw-${mode}`,
            slug: orgId,
            members: { create: { userId, role: "owner" } },
          },
        });
        const workspace = await prisma.workspace.create({
          data: { organizationId: orgId },
          select: { id: true },
        });
        const project = await prisma.project.create({
          data: { workspaceId: workspace.id, name: `rw-${mode}` },
          select: { id: true },
        });
        await prisma.sokoBot.create({
          data: {
            workspaceId: workspace.id,
            projectId: project.id,
            userId: null,
            createdByUserId: userId,
            versionId: CMO_SOKO_BOT_VERSION_IDS[0],
            name: "Cuso",
            archivedAt: new Date(),
          },
        });

        const fixedNow = Date.now();
        if (mode === "fixed") {
          vi.useFakeTimers({ toFake: ["Date"], now: fixedNow });
        }
        try {
          for (let i = 0; i < 1000; i++) {
            const refund = (tx: Prisma.TransactionClient) =>
              createCompensatingRefund(tx, {
                amount: CREDIT,
                actorUserId: userId,
                organizationId: orgId,
                referenceId: `rw-${mode}-${i}`,
                consumptions: [
                  { amount: CREDIT, bucket: { projectId: project.id } },
                ],
              });
            const refundId = onSplitLayout
              ? await mainnet.netTransactionOnce(
                  (tx) => refund(tx as unknown as Prisma.TransactionClient),
                  { timeout: 5_000 },
                )
              : await prisma.$transaction(refund);
            expect(refundId[14]).toBe("7");
          }
        } finally {
          if (mode === "fixed") vi.useRealTimers();
        }

        const allTx = await mainnet.networkDb.transaction.findMany({
          where: { organizationId: orgId },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        });
        const buckets = await mainnet.networkDb.creditBucket.findMany({
          where: { projectId: project.id, referenceType: "REFUND" },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        });
        expect(allTx).toHaveLength(2000);
        expect(buckets).toHaveLength(1000);
        for (let i = 0; i < 1000; i++) {
          const refundTx = allTx[i * 2]!;
          const writeOffTx = allTx[i * 2 + 1]!;
          expect(refundTx.amount).toBe(CREDIT);
          expect(writeOffTx.amount).toBe(-CREDIT);
          expect(refundTx.id < writeOffTx.id).toBe(true);
          expect(uuidV7Ms(refundTx.id)).toBeLessThanOrEqual(
            refundTx.createdAt.getTime(),
          );
          expect(uuidV7Ms(writeOffTx.id)).toBeLessThanOrEqual(
            writeOffTx.createdAt.getTime(),
          );
          const bucket = buckets[i]!;
          expect(bucket.sourceTransactionId).toBe(refundTx.id);
          expect(bucket.createdAt).toEqual(refundTx.createdAt);
          // Prisma on public may allocate the nested ID after stamping both rows.
          if (onSplitLayout) {
            expect(refundTx.id < bucket.id && bucket.id < writeOffTx.id).toBe(
              true,
            );
            expect(uuidV7Ms(bucket.id)).toBeLessThanOrEqual(
              bucket.createdAt.getTime(),
            );
            if (mode === "fixed") expect(uuidV7Ms(bucket.id)).toBe(fixedNow);
          }
        }

        if (mode === "fixed") {
          const refund = allTx[0]!;
          const writeOff = allTx[1]!;
          expect(refund.createdAt.getTime()).toBe(fixedNow);
          expect(writeOff.createdAt).toEqual(refund.createdAt);
          const next = await mainnet.networkDb.transaction.findMany({
            where: { organizationId: orgId },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            cursor: { id: refund.id },
            skip: 1,
            take: 1,
          });
          expect(next).toEqual([writeOff]);
        }
      }
    }, 120_000);

    async function seedTwoProjectCharge(
      mainnet: MainnetScope,
      options: {
        createdAtA: Date;
        createdAtB: Date;
        consumptionIdA: string;
        consumptionIdB: string;
      },
    ) {
      const amountA = 2n * CREDIT;
      const amountB = 3n * CREDIT;
      const suffix = randomUUID().slice(0, 8);
      const userId = randomUUID();
      const organizationId = `org-order-${suffix}`;

      await prisma.user.create({
        data: {
          id: userId,
          name: `order-${suffix}`,
          email: `${userId}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      await prisma.organization.create({
        data: {
          id: organizationId,
          name: `order-${suffix}`,
          slug: organizationId,
          members: { create: { userId, role: "owner" } },
        },
      });
      const workspace = await prisma.workspace.create({
        data: { organizationId },
        select: { id: true },
      });
      const projectA = await prisma.project.create({
        data: { workspaceId: workspace.id, name: `project-a-${suffix}` },
        select: { id: true },
      });
      const projectB = await prisma.project.create({
        data: { workspaceId: workspace.id, name: `project-b-${suffix}` },
        select: { id: true },
      });
      for (const projectId of [projectA.id, projectB.id]) {
        await prisma.sokoBot.create({
          data: {
            workspaceId: workspace.id,
            projectId,
            userId: null,
            createdByUserId: userId,
            versionId: CMO_SOKO_BOT_VERSION_IDS[0],
            name: "Cuso",
          },
        });
      }

      const [bucketBId, bucketAId] = [uuidv7(), uuidv7()].sort();
      const db = mainnet.networkDb;
      const grantB = await db.transaction.create({
        data: {
          amount: amountB,
          organizationId,
          sourceCreditBucket: {
            create: {
              id: bucketBId,
              amount: amountB,
              organizationId,
              projectId: projectB.id,
            },
          },
        },
        select: { sourceCreditBucket: { select: { id: true } } },
      });
      const grantA = await db.transaction.create({
        data: {
          amount: amountA,
          organizationId,
          sourceCreditBucket: {
            create: {
              id: bucketAId,
              amount: amountA,
              organizationId,
              projectId: projectA.id,
            },
          },
        },
        select: { sourceCreditBucket: { select: { id: true } } },
      });
      const bucketIdB = grantB.sourceCreditBucket!.id;
      const bucketIdA = grantA.sourceCreditBucket!.id;
      expect(bucketIdB < bucketIdA).toBe(true);

      const debit = await db.transaction.create({
        data: {
          amount: -(amountA + amountB),
          userId,
          organizationId,
        },
        select: { id: true },
      });

      await db.creditConsumption.create({
        data: {
          id: options.consumptionIdB,
          createdAt: options.createdAtB,
          amount: amountB,
          bucketId: bucketIdB,
          transactionId: debit.id,
        },
      });
      await db.creditConsumption.create({
        data: {
          id: options.consumptionIdA,
          createdAt: options.createdAtA,
          amount: amountA,
          bucketId: bucketIdA,
          transactionId: debit.id,
        },
      });

      return {
        userId,
        organizationId,
        workspaceId: workspace.id,
        projectAId: projectA.id,
        projectBId: projectB.id,
        debitId: debit.id,
        amountA,
        amountB,
      };
    }

    async function createAgent(mainnet: MainnetScope): Promise<string> {
      const agentId = randomUUID();
      await mainnet.networkDb.agent.create({
        data: {
          id: agentId,
          blockchainIdentifier: randomUUID(),
          name: "Refund order fixture",
          isShown: true,
          lastUptimeCheck: new Date(),
          uptimeCount: 1,
          uptimeCheckCount: 1,
          pricing: { create: { id: randomUUID(), pricingType: "UNKNOWN" } },
        },
      });
      return agentId;
    }

    async function expectOrderedRefundBuckets(
      mainnet: MainnetScope,
      expected: {
        organizationId: string;
        linkedTransactionId: string | null;
        referenceId: string;
        projectAId: string;
        projectBId: string;
        amountA: bigint;
        amountB: bigint;
      },
    ) {
      expect(expected.linkedTransactionId).not.toBeNull();
      const buckets = await mainnet.networkDb.creditBucket.findMany({
        where: {
          organizationId: expected.organizationId,
          referenceType: "REFUND",
        },
        select: {
          projectId: true,
          referenceId: true,
          amount: true,
          sourceTransactionId: true,
        },
      });
      expect(buckets).toHaveLength(2);
      const bucketA = buckets.find((b) => b.projectId === expected.projectAId);
      const bucketB = buckets.find((b) => b.projectId === expected.projectBId);
      expect(bucketA).toEqual({
        projectId: expected.projectAId,
        referenceId: expected.referenceId,
        amount: expected.amountA,
        sourceTransactionId: expected.linkedTransactionId,
      });
      expect(bucketB).toEqual({
        projectId: expected.projectBId,
        referenceId: `${expected.referenceId}#${expected.projectBId}`,
        amount: expected.amountB,
        sourceTransactionId: expect.any(String),
      });
      expect(bucketB?.sourceTransactionId).not.toBe(
        expected.linkedTransactionId,
      );
    }

    it("reads a Job refund's consumptions in (createdAt, id) order when createdAt matches", async () => {
      const mainnet = createNetworkScope("mainnet");
      const [idA, idB] = [uuidv7(), uuidv7()].sort();
      const createdAt = new Date("2026-06-01T12:00:00.000Z");
      const seeded = await seedTwoProjectCharge(mainnet, {
        createdAtA: createdAt,
        createdAtB: createdAt,
        consumptionIdA: idA!,
        consumptionIdB: idB!,
      });
      const agentId = await createAgent(mainnet);
      const job = await mainnet.networkDb.job.create({
        data: {
          agentId,
          agentJobId: randomUUID(),
          jobType: "PAID",
          blockchainIdentifier: randomUUID(),
          identifierFromPurchaser: "aabbccddeeff00",
          sellerVkey: "cd".repeat(28),
          payByTime: new Date("2026-01-01T00:00:00.000Z"),
          submitResultTime: new Date("2026-01-01T01:00:00.000Z"),
          unlockTime: new Date("2026-01-01T02:00:00.000Z"),
          externalDisputeUnlockTime: new Date("2026-01-01T03:00:00.000Z"),
          workspaceId: seeded.workspaceId,
          ownerId: seeded.userId,
          organizationId: seeded.organizationId,
          projectId: seeded.projectAId,
          transactionId: seeded.debitId,
        },
        select: { id: true },
      });

      await mainnet.netTransactionOnce((tx) => refundJob(mainnet, job.id, tx), {
        timeout: 5_000,
      });

      const updatedJob = await mainnet.networkDb.job.findUniqueOrThrow({
        where: { id: job.id },
        select: { refundedTransactionId: true },
      });
      await expectOrderedRefundBuckets(mainnet, {
        organizationId: seeded.organizationId,
        linkedTransactionId: updatedJob.refundedTransactionId,
        referenceId: job.id,
        projectAId: seeded.projectAId,
        projectBId: seeded.projectBId,
        amountA: seeded.amountA,
        amountB: seeded.amountB,
      });
    }, 120_000);

    it("reads a Task payment claim refund's consumptions by createdAt ahead of id", async () => {
      const mainnet = createNetworkScope("mainnet");
      const [lowerId, higherId] = [uuidv7(), uuidv7()].sort();
      const earlier = new Date("2026-06-01T12:00:00.000Z");
      const later = new Date("2026-06-01T12:00:01.000Z");
      const seeded = await seedTwoProjectCharge(mainnet, {
        createdAtA: earlier,
        createdAtB: later,
        consumptionIdA: higherId!,
        consumptionIdB: lowerId!,
      });
      const claim = await mainnet.networkDb.taskPaymentClaim.create({
        data: {
          network: "Mainnet",
          blockchainIdentifier: randomUUID(),
          purchasePayload: { fixture: true },
          transactionId: seeded.debitId,
          status: "PENDING",
          nextAttemptAt: new Date(0),
        },
        select: { id: true },
      });

      const refunded = await refundFailedTaskPaymentClaim(
        mainnet,
        claim.id,
        "permanent failure",
      );
      expect(refunded).toBe(true);

      const updatedClaim =
        await mainnet.networkDb.taskPaymentClaim.findUniqueOrThrow({
          where: { id: claim.id },
          select: { refundTransactionId: true },
        });
      await expectOrderedRefundBuckets(mainnet, {
        organizationId: seeded.organizationId,
        linkedTransactionId: updatedClaim.refundTransactionId,
        referenceId: `task-payment:${claim.id}`,
        projectAId: seeded.projectAId,
        projectBId: seeded.projectBId,
        amountA: seeded.amountA,
        amountB: seeded.amountB,
      });
    }, 120_000);

    it("reads a refused Task x402 payment refund's consumptions in (createdAt, id) order", async () => {
      const mainnet = createNetworkScope("mainnet");
      const [idA, idB] = [uuidv7(), uuidv7()].sort();
      const createdAt = new Date("2026-06-01T12:00:00.000Z");
      const seeded = await seedTwoProjectCharge(mainnet, {
        createdAtA: createdAt,
        createdAtB: createdAt,
        consumptionIdA: idA!,
        consumptionIdB: idB!,
      });
      const agentId = await createAgent(mainnet);
      const task = await prisma.task.create({
        data: {
          ownerId: seeded.userId,
          creatorUserId: seeded.userId,
          organizationId: seeded.organizationId,
          workspaceId: seeded.workspaceId,
          projectId: seeded.projectAId,
          name: "Refund order x402 fixture",
          status: "RUNNING",
        },
        select: { id: true },
      });
      const payment = await mainnet.networkDb.taskX402Payment.create({
        data: {
          idempotencyKey: randomUUID(),
          caip2Network: "eip155:8453",
          asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          amount: "2000000",
          payTo: "0x1111111111111111111111111111111111111111",
          taskId: task.id,
          agentId,
          transactionId: seeded.debitId,
          status: "PENDING",
          signAttemptCount: 1,
        },
        select: { id: true },
      });

      const refunded = await refundRefusedTaskX402Payment(
        mainnet,
        payment.id,
        taskX402FailureReasons.NODE_REFUSED_OPERATIONAL,
      );
      expect(refunded).toBe(true);

      const updatedPayment =
        await mainnet.networkDb.taskX402Payment.findUniqueOrThrow({
          where: { id: payment.id },
          select: { refundTransactionId: true },
        });
      await expectOrderedRefundBuckets(mainnet, {
        organizationId: seeded.organizationId,
        linkedTransactionId: updatedPayment.refundTransactionId,
        referenceId: `task-x402-payment:${payment.id}`,
        projectAId: seeded.projectAId,
        projectBId: seeded.projectBId,
        amountA: seeded.amountA,
        amountB: seeded.amountB,
      });
    }, 120_000);
  },
);
