/**
 * `credit_bucket."consumedCents"` is the sum of the bucket's consumptions,
 * kept by the trigger `credit_consumption_consumed_cents` in the writer's
 * own transaction (migration 20261221061310). After every writer, refund and
 * reversal it equals that sum, the credits view reads the same rows as the
 * sum-based statement it replaced, and the migration's backfill rebuilds a
 * wrong column.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { CreditBucketReferenceType } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import type { CreditBucketScopeContext } from "@sokosumi/database/helpers";
import { creditBucketRepository } from "@sokosumi/database/repositories";
import { netTable, sharedTable } from "@sokosumi/database/sql-tables";
import { Client } from "pg";
import { afterAll, describe, expect, it } from "vitest";

import { COMPENSATED_SPEND_CONSUMPTIONS_SELECT } from "@/helpers/compensating-refund";
import { refund } from "@/lib/credits/refund";
import { spend } from "@/lib/credits/spend";
import { writeOff } from "@/lib/credits/write-off";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const CREDIT = 10n ** 10n;
const DAY = 86_400_000;
const MIGRATION = new URL(
  "../../../../../packages/database/network-migrations/network/migrations/20261221061310_credit_bucket_consumed_cents/migration.sql",
  import.meta.url,
);

const scope = createNetworkScope("mainnet");
const userIds: string[] = [];
const organizationIds: string[] = [];
const workspaceIds: string[] = [];

/** The production drift check of the PR, limited to this file's owners. */
async function drift(): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ drifted: bigint }>>`
    SELECT count(*)::bigint AS drifted
    FROM ${netTable("mainnet", "credit_bucket")} cb
    LEFT JOIN (
      SELECT "bucketId", SUM(amount) AS used
      FROM ${netTable("mainnet", "credit_consumption")}
      GROUP BY "bucketId"
    ) s ON s."bucketId" = cb.id
    WHERE cb."consumedCents" <> COALESCE(s.used, 0)
      AND (cb."userId" = ANY(${userIds}) OR cb."organizationId" = ANY(${organizationIds}))
  `;
  return Number(rows[0]?.drifted ?? 0n);
}

/** The credits view's statement before the column, kept as the reference. */
async function viewBySum(
  scopeContext: CreditBucketScopeContext,
  options: {
    now: Date;
    subscriptionPeriod: { periodStart: Date; periodEnd: Date } | null;
  },
) {
  const { now, subscriptionPeriod } = options;
  const currentSubPeriodSql = subscriptionPeriod
    ? scopeContext.workspace === "organization"
      ? PrismaRaw.sql`
          cb."referenceType" = ${CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD}
          AND cb."userId" IS NULL
          AND cb."expiresAt" > ${subscriptionPeriod.periodStart}
          AND cb."expiresAt" <= ${subscriptionPeriod.periodEnd}
          AND cb."createdAt" < ${now}
        `
      : PrismaRaw.sql`
          cb."referenceType" = ${CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD}
          AND cb."expiresAt" > ${subscriptionPeriod.periodStart}
          AND cb."expiresAt" <= ${subscriptionPeriod.periodEnd}
          AND cb."createdAt" < ${now}
        `
    : PrismaRaw.sql`FALSE`;
  const ownerWhereSql =
    scopeContext.workspace === "personal"
      ? PrismaRaw.sql`cb."userId" = ${scopeContext.userId} AND cb."organizationId" IS NULL`
      : PrismaRaw.sql`cb."organizationId" = ${scopeContext.organizationId}`;
  const lifetimeUsedSql = subscriptionPeriod
    ? PrismaRaw.sql`CASE WHEN (${currentSubPeriodSql}) THEN COALESCE(SUM(cc.amount), 0)::text ELSE '0' END`
    : PrismaRaw.sql`'0'`;
  const periodUsedSql = subscriptionPeriod
    ? PrismaRaw.sql`
        CASE
          WHEN (${currentSubPeriodSql}) THEN COALESCE(
            SUM(cc.amount) FILTER (
              WHERE cc."createdAt" >= ${subscriptionPeriod.periodStart}
                AND cc."createdAt" < ${now}
            ),
            0
          )::text
          ELSE '0'
        END
      `
    : PrismaRaw.sql`'0'`;
  const rows = await prisma.$queryRaw<
    Array<
      Record<string, unknown> & {
        lifetimeUsedCents: string;
        periodUsedCents: string;
      }
    >
  >`
    WITH bucket_avail AS (
      SELECT
        cb.id,
        cb.amount,
        ${lifetimeUsedSql} AS "lifetimeUsedCents",
        (cb.amount - COALESCE(SUM(cc.amount), 0))::bigint AS "remainingCents",
        ${periodUsedSql} AS "periodUsedCents",
        cb."expiresAt",
        cb."createdAt",
        cb."projectId",
        cb."referenceType",
        cb."userId"
      FROM ${netTable("mainnet", "credit_bucket")} cb
      LEFT JOIN ${netTable("mainnet", "credit_consumption")} cc ON cc."bucketId" = cb.id
      WHERE ${ownerWhereSql}
        AND (cb."expiresAt" IS NULL OR cb."expiresAt" > ${now})
        AND (cb."activatesAt" IS NULL OR cb."activatesAt" <= ${now})
      GROUP BY cb.id, cb.amount, cb."expiresAt", cb."createdAt", cb."projectId", cb."referenceType", cb."userId"
      HAVING (cb.amount - COALESCE(SUM(cc.amount), 0)) <> 0
        OR (${currentSubPeriodSql})
    )
    SELECT
      b.id,
      b.amount AS "totalCents",
      b."lifetimeUsedCents",
      b."remainingCents",
      b."periodUsedCents",
      b."expiresAt",
      b."createdAt",
      b."projectId",
      p.name AS "projectName",
      b."referenceType"::text AS "referenceType",
      b."userId"
    FROM bucket_avail b
    LEFT JOIN ${sharedTable("project")} p ON p.id = b."projectId"
    ORDER BY b."expiresAt" ASC NULLS LAST, b.amount ASC, b."createdAt" ASC, b.id ASC
  `;
  return rows.map((row) => ({
    ...row,
    lifetimeUsedCents: BigInt(row.lifetimeUsedCents),
    periodUsedCents: BigInt(row.periodUsedCents),
  }));
}

async function seed() {
  const userId = randomUUID();
  await prisma.user.create({
    data: {
      id: userId,
      name: "Consumed cents fixture",
      email: `${userId}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  userIds.push(userId);
  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  await prisma.organization.create({
    data: {
      id: organizationId,
      name: "Consumed cents fixture",
      slug: organizationId,
      workspace: { create: { id: workspaceId } },
    },
  });
  organizationIds.push(organizationId);
  workspaceIds.push(workspaceId);
  const { id: projectId } = await prisma.project.create({
    data: { workspaceId, name: "Consumed cents Project" },
    select: { id: true },
  });

  const now = Date.now();
  const period = {
    periodStart: new Date(now - 10 * DAY),
    periodEnd: new Date(now + 20 * DAY),
  };
  const buckets: Array<{
    cents: bigint;
    expiresAt: Date | null;
    owner: { userId: string } | { organizationId: string };
    projectId?: string;
    referenceType?: CreditBucketReferenceType;
    createdAt?: Date;
  }> = [
    {
      cents: 30n * CREDIT,
      expiresAt: period.periodEnd,
      owner: { userId },
      referenceType: CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD,
      createdAt: new Date(now - 5 * DAY),
    },
    { cents: 20n * CREDIT, expiresAt: null, owner: { userId } },
    {
      cents: 10n * CREDIT,
      expiresAt: new Date(now + 40 * DAY),
      owner: { userId },
    },
    { cents: 25n * CREDIT, expiresAt: null, owner: { organizationId } },
    {
      cents: 15n * CREDIT,
      expiresAt: new Date(now + 40 * DAY),
      owner: { organizationId },
    },
    {
      cents: 12n * CREDIT,
      expiresAt: null,
      owner: { organizationId },
      projectId,
    },
  ];
  const db = scope.networkDb;
  const grants = buckets.map((bucket) => ({
    id: randomUUID(),
    amount: bucket.cents,
    ...bucket.owner,
  }));
  await db.transaction.createMany({ data: grants });
  await db.creditBucket.createMany({
    data: buckets.map((bucket, index) => ({
      id: randomUUID(),
      amount: bucket.cents,
      expiresAt: bucket.expiresAt,
      sourceTransactionId: grants[index]?.id ?? "",
      ...bucket.owner,
      ...(bucket.projectId && { projectId: bucket.projectId }),
      ...(bucket.referenceType && {
        referenceType: bucket.referenceType,
        referenceId: randomUUID(),
      }),
      ...(bucket.createdAt && { createdAt: bucket.createdAt }),
    })),
  });
  return { userId, organizationId, projectId, period };
}

function charge(
  payer: {
    userId: string | null;
    organizationId: string | null;
    projectId: string | null;
  },
  cents: bigint,
  mode: "in_full" | "up_to_balance" = "in_full",
) {
  return scope.sharedTransaction(
    (tx) =>
      spend({
        scope,
        tx,
        kind: "competitor_check",
        payer,
        quotedCents: cents,
        mode,
      } as Parameters<typeof spend>[0]),
    "Consumed cents fixture conflict",
  );
}

describe.skipIf(!enabled)("credit_bucket.consumedCents (PostgreSQL)", () => {
  afterAll(async () => {
    const db = scope.networkDb;
    const billedTo = {
      OR: [
        { userId: { in: userIds } },
        { organizationId: { in: organizationIds } },
      ],
    };
    await db.creditConsumption.deleteMany({ where: { transaction: billedTo } });
    await db.creditBucket.deleteMany({ where: billedTo });
    await db.transaction.deleteMany({ where: billedTo });
    await prisma.project.deleteMany({
      where: { workspaceId: { in: workspaceIds } },
    });
    await prisma.workspace.deleteMany({ where: { id: { in: workspaceIds } } });
    await prisma.organization.deleteMany({
      where: { id: { in: organizationIds } },
    });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  });

  it("equals the sum of the consumptions after every writer, and the view reads what the sum read", async () => {
    const { userId, organizationId, projectId, period } = await seed();
    const person = { workspace: "personal", userId } as const;
    const pool = {
      workspace: "organization",
      userId: null,
      organizationId,
      poolAccess: "shared",
    } as const;
    const expectParity = async (step: string) => {
      expect({ step, drifted: await drift() }).toEqual({ step, drifted: 0 });
      const now = new Date();
      for (const [context, subscriptionPeriod] of [
        [person, period],
        [person, null],
        [pool, null],
        [pool, period],
      ] as const) {
        const options = { now, subscriptionPeriod };
        expect({
          step,
          rows: await creditBucketRepository.readWalletBucketsForCreditsView(
            "mainnet",
            context,
            options,
            prisma,
          ),
        }).toEqual({ step, rows: await viewBySum(context, options) });
      }
    };

    await expectParity("granted");

    // A spend across two buckets.
    const personal = await charge(
      { userId, organizationId: null, projectId: null },
      35n * CREDIT,
    );
    await expectParity("personal spend");

    // The pool, drained past its balance, then the Project's credits.
    await charge(
      { userId: null, organizationId, projectId: null },
      100n * CREDIT,
      "up_to_balance",
    );
    await charge({ userId: null, organizationId, projectId }, 5n * CREDIT);
    await expectParity("organization spends");

    // A refund writes a new bucket and leaves the charge's consumptions.
    await scope.netTransaction(async (tx) => {
      const refunded = await tx.transaction.findUniqueOrThrow({
        where: { id: personal.transactionId ?? "" },
        select: {
          amount: true,
          userId: true,
          organizationId: true,
          ...COMPENSATED_SPEND_CONSUMPTIONS_SELECT,
        },
      });
      await refund({ scope, tx, charge: refunded, referenceId: randomUUID() });
    }, "refund conflict");
    await expectParity("refund");

    // A write-off spends what is left of the Project's credits.
    await scope.netTransaction(
      (tx) => writeOff({ scope, tx, of: { projectId } }),
      "write-off conflict",
    );
    await expectParity("write-off");

    // A corrected consumption: a new amount on another bucket.
    await prisma.$executeRaw`
      UPDATE ${netTable("mainnet", "credit_consumption")}
      SET amount = amount - 1, "bucketId" = (
        SELECT id FROM ${netTable("mainnet", "credit_bucket")}
        WHERE "userId" = ${userId} AND "expiresAt" IS NULL
        LIMIT 1
      )
      WHERE id = (
        SELECT id FROM ${netTable("mainnet", "credit_consumption")}
        WHERE "transactionId" = ${personal.transactionId}
        ORDER BY id
        LIMIT 1
      )
    `;
    await expectParity("reversed consumption");

    // The charge deleted, its consumptions with it (as a user deletion does).
    await prisma.$executeRaw`
      DELETE FROM ${netTable("mainnet", "Transaction")} WHERE id = ${personal.transactionId}
    `;
    await expectParity("deleted charge");
  });

  it("is rebuilt by the migration's backfill, beside live spends", async () => {
    const { userId, organizationId, projectId } = await seed();
    await charge(
      { userId, organizationId: null, projectId: null },
      33n * CREDIT,
    );
    await charge({ userId: null, organizationId, projectId }, 7n * CREDIT);
    // Wrong on purpose: the backfill must set it from the rows.
    await prisma.$executeRaw`
      UPDATE ${netTable("mainnet", "credit_bucket")} SET "consumedCents" = 999
      WHERE "userId" = ${userId} OR "organizationId" = ${organizationId}
    `;
    expect(await drift()).toBeGreaterThan(0);

    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
      // As `migrate deploy` runs it: one Network schema on the search path.
      await client.query(
        `SET search_path TO "${process.env.DATABASE_SCHEMA_MAINNET || "public"}"`,
      );
      // Spends land while the backfill runs, as on a live deploy.
      await Promise.all([
        client.query(readFileSync(MIGRATION, "utf8")),
        ...Array.from({ length: 8 }, () =>
          charge({ userId, organizationId: null, projectId: null }, CREDIT),
        ),
      ]);
    } finally {
      await client.end();
    }

    expect(await drift()).toBe(0);
    // The trigger survives the rerun and still counts a new spend.
    await charge(
      { userId, organizationId: null, projectId: null },
      1n * CREDIT,
    );
    expect(await drift()).toBe(0);
  });
});
