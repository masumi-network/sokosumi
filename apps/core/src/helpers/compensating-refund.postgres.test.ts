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
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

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
      const [prismaMod, scopeMod, refundMod] = await Promise.all([
        import("@/lib/db/prisma"),
        import("@/lib/db/network-scope"),
        import("@/helpers/compensating-refund"),
      ]);
      prisma = prismaMod.default;
      createNetworkScope = scopeMod.createNetworkScope;
      createCompensatingRefund = refundMod.createCompensatingRefund;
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
  },
);
