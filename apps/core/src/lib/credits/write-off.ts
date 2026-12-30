import type { Prisma } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { creditBucketSpendOrderSql } from "@sokosumi/database/helpers";
import { netTable, sharedTable } from "@sokosumi/database/sql-tables";
import { convertCentsToCredits } from "@sokosumi/utils";
import { v7 as uuidv7 } from "uuid";

import {
  assertMainnetScope,
  type MainnetScope,
  type NetworkDb,
  networkUsesSharedSchema,
} from "@/lib/db/network-scope";
import { requireChargingNetwork } from "./policy";

/**
 * Writes off what is left of credits that end before they are used: a
 * Project's when its live Cuso ends (ADR 0067), or the buckets a refunded or
 * disputed Polar order or Stripe invoice granted (ADR 0068, ADR 0019). One spend per bucket for its remaining
 * amount, the way a leftover member period is drained, so the bucket's
 * history stays intact. A bucket that is spent or expired has nothing left
 * and gets no row, so a second call writes nothing. Other buckets, the pool's
 * and other Projects' included, are untouched.
 *
 * Runs in the caller's transaction, at its isolation: the caller owns when
 * credits end, and the write that serializes it with a grant (the Cuso's or
 * the Polar order's row).
 */
export async function writeOff(input: {
  /**
   * The Network whose credits are written off. Mainnet's only: the buckets
   * are read from Mainnet's tables and the spends written through the
   * caller's legacy transaction, as a refund's are.
   */
  scope: MainnetScope;
  tx: Prisma.TransactionClient | NetworkDb;
  /** A Project's credits, or the given buckets. */
  of: { projectId: string } | { bucketIds: string[] };
}): Promise<void> {
  const { of, scope, tx } = input;
  // A scope that refuses its Network throws here, before anything is written;
  // so does a fabricated Preprod one, which has no credits to write off.
  requireChargingNetwork(scope.network, "A credit write-off");
  if ("projectId" in of) {
    await writeOffCreditBuckets(
      scope,
      PrismaRaw.sql`cb."projectId" = ${of.projectId}::uuid`,
      tx,
    );
    return;
  }
  if (of.bucketIds.length === 0) return;
  await writeOffCreditBuckets(
    scope,
    PrismaRaw.sql`cb.id IN (${PrismaRaw.join(of.bucketIds)})`,
    tx,
  );
}

/**
 * The tables that say what a spend paid for, each through its `transactionId`.
 * A new kind of charge adds its table here.
 */
const chargeTables = () => [
  netTable("mainnet", "Job"),
  netTable("mainnet", "task_event_charge"),
  netTable("mainnet", "task_payment_claim"),
  netTable("mainnet", "task_x402_payment"),
  netTable("mainnet", "coworker_usage"),
  netTable("mainnet", "soko_bot_usage"),
  sharedTable("seo_audit_chat_turn"),
  sharedTable("competitor_check"),
  sharedTable("contact_people_search"),
  sharedTable("project_image_job"),
];

/**
 * The most credits that were written off the given buckets since a moment,
 * whatever caused it. A write-off is a spend no charge links to. So is a spend
 * whose charge went with an erased bot or person, hence "the most".
 */
export async function sumWrittenOffCredits(input: {
  scope: MainnetScope;
  bucketIds: string[];
  since: Date;
}): Promise<number> {
  const { bucketIds, scope, since } = input;
  requireChargingNetwork(scope.network, "A credit write-off lookup");
  if (bucketIds.length === 0) return 0;
  const unlinked = chargeTables().map(
    (table) =>
      PrismaRaw.sql`NOT EXISTS (SELECT 1 FROM ${table} charge WHERE charge."transactionId" = cc."transactionId")`,
  );
  const [row] = await scope.sharedDb.$queryRaw<{ cents: bigint }[]>`
    SELECT COALESCE(SUM(cc.amount), 0)::bigint AS cents
    FROM ${netTable("mainnet", "credit_consumption")} cc
    WHERE cc."bucketId" IN (${PrismaRaw.join(bucketIds)})
      AND cc."createdAt" >= ${since}
      AND ${PrismaRaw.join(unlinked, " AND ")}
  `;
  return convertCentsToCredits(row?.cents ?? 0n);
}

async function writeOffCreditBuckets(
  scope: MainnetScope,
  where: PrismaRaw.Sql,
  tx: Prisma.TransactionClient | NetworkDb,
): Promise<void> {
  const now = new Date();
  const buckets = await tx.$queryRaw<
    Array<{
      id: string;
      organizationId: string | null;
      userId: string | null;
      remaining: bigint;
    }>
  >(PrismaRaw.sql`
    SELECT
      cb.id,
      cb."organizationId",
      cb."userId",
      (cb.amount - cb."consumedCents")::bigint AS remaining
    FROM ${netTable("mainnet", "credit_bucket")} cb
    WHERE ${where}
      AND (cb."expiresAt" IS NULL OR cb."expiresAt" > ${now})
      AND cb.amount - cb."consumedCents" > 0
    ${creditBucketSpendOrderSql(null)}
  `);
  const txNetworkDb = networkUsesSharedSchema()
    ? (assertMainnetScope(scope), tx)
    : null;
  // No note/type column on Transaction: a write-off reads as a plain spend.
  for (const bucket of buckets) {
    if (txNetworkDb) {
      await txNetworkDb.transaction.create({
        data: {
          amount: bucket.remaining * -1n,
          organizationId: bucket.organizationId,
          userId: bucket.userId,
          creditConsumptions: {
            create: { amount: bucket.remaining, bucketId: bucket.id },
          },
        },
      });
      continue;
    }
    const transactionId = uuidv7();
    const consumptionId = uuidv7();
    const writtenAt = new Date();
    await tx.$executeRaw`
      INSERT INTO ${netTable("mainnet", "Transaction")}
        (id, "createdAt", "updatedAt", amount, "userId", "organizationId")
      VALUES (
        ${transactionId},
        ${writtenAt},
        ${writtenAt},
        ${bucket.remaining * -1n},
        ${bucket.userId},
        ${bucket.organizationId}
      )
    `;
    await tx.$executeRaw`
      INSERT INTO ${netTable("mainnet", "credit_consumption")}
        (id, "createdAt", amount, "bucketId", "transactionId")
      VALUES (
        ${consumptionId},
        ${writtenAt},
        ${bucket.remaining},
        ${bucket.id},
        ${transactionId}
      )
    `;
  }
}
