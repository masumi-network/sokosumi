import { CreditBucketReferenceType, type Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { REFUND_PART_SEPARATOR } from "@/helpers/compensating-refund";
import type { NetworkScope } from "@/lib/db/network-scope";

/**
 * Tester credits (all Projects, or one): what a Cuso works on without a CMO
 * subscription, found by their type. The gate, free hiring, the unpaid-Cuso
 * rule and the hiring steps all read them through this.
 */
export function testerCreditsWhere(
  projectId?: string,
): Prisma.CreditBucketWhereInput {
  return {
    referenceType: CreditBucketReferenceType.CMO_TESTER_CREDITS,
    ...(projectId && { projectId }),
  };
}

export function testerFundingQuery(projectId: string, now: Date) {
  return {
    where: {
      AND: [
        testerCreditsWhere(projectId),
        { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      ],
    },
    select: { amount: true, consumptions: { select: { amount: true } } },
  } satisfies Prisma.CreditBucketFindManyArgs;
}

export function testerFunding(
  scope: NetworkScope,
  projectId: string,
  now: Date,
) {
  return scope.networkDb.creditBucket.findMany(
    testerFundingQuery(projectId, now),
  );
}

export function findTesterGrant(scope: NetworkScope, projectId: string) {
  return scope.networkDb.creditBucket.findFirst({
    where: testerCreditsWhere(projectId),
    select: { id: true },
  });
}

export function refundParts(scope: NetworkScope, refundedJobIds: string[]) {
  return scope.networkDb.creditBucket.findMany({
    where: {
      referenceType: "REFUND",
      OR: refundedJobIds.map((id) => ({
        referenceId: { startsWith: `${id}${REFUND_PART_SEPARATOR}` },
      })),
    },
    select: { referenceId: true, amount: true },
  });
}

export function turnCharges(scope: NetworkScope, sokoBotId: string) {
  return scope.networkDb.sokoBotUsage.aggregate({
    where: { sokoBotId },
    _sum: { cents: true },
  });
}

// A quote only counts once it was charged, in the period it was charged.
export function projectMediaCharges(
  scope: NetworkScope,
  projects: string[],
  since: Date,
) {
  return scope.sharedDb.$queryRaw<
    {
      projectId: string;
      picturesCents: bigint;
      shortVideosCents: bigint;
      talkingVideosCents: bigint;
    }[]
  >`
      SELECT
        j."projectId",
        COALESCE(SUM(
          CASE WHEN j.kind IN ('GENERATE', 'EDIT')
            THEN COALESCE(j."chargedCents", 0)
            ELSE 0
          END
        ), 0)::bigint AS "picturesCents",
        COALESCE(SUM(
          CASE
            WHEN j.kind IN ('TEXT_TO_VIDEO', 'IMAGE_TO_VIDEO')
              OR (
                j.kind = 'TALKING_VIDEO'
                AND NULLIF(BTRIM(COALESCE(j.settings->>'format', '')), '') IS NOT NULL
              )
              THEN COALESCE(j."chargedCents", 0)
            ELSE 0
          END
        ), 0)::bigint AS "shortVideosCents",
        COALESCE(SUM(
          CASE
            WHEN j.kind = 'TALKING_VIDEO'
              AND NULLIF(BTRIM(COALESCE(j.settings->>'format', '')), '') IS NULL
              THEN COALESCE(j."chargedCents", 0)
            ELSE 0
          END
        ), 0)::bigint AS "talkingVideosCents"
      FROM ${sharedTable("project_image_job")} j
      JOIN ${scope.networkTable("Transaction")} t ON t.id = j."transactionId"
      WHERE j."projectId" = ANY(${projects}::uuid[]) AND t."createdAt" >= ${since}
      GROUP BY j."projectId"`;
}

export function turnChargesSince(
  scope: NetworkScope,
  bots: string[],
  lab: string[],
  since: Date,
) {
  return scope.sharedDb.$queryRaw<
    { sokoBotId: string; cents: bigint | null }[]
  >`
      SELECT "sokoBotId", SUM(cents) AS cents
      FROM ${scope.networkTable("soko_bot_usage")}
      WHERE "sokoBotId" = ANY(${bots}::uuid[]) AND "createdAt" >= ${since}
        -- A lab turn's charge names the turn; other charges name no turn.
        AND NOT (COALESCE("referenceId", '') = ANY(${lab}::text[]))
      GROUP BY "sokoBotId"`;
}

/**
 * Charged media credits and distinct item counts for one Project since `since`.
 * Picture picker alternatives share the `cmo-media:<version>:<piece>:<slot>:image:<visual>`
 * prefix and differ only in their trailing `:<attempt>`, so they count as one picture.
 */
export function projectMediaUsageSince(
  scope: NetworkScope,
  projectId: string,
  since: Date,
) {
  return scope.sharedDb.$queryRaw<
    {
      picturesCents: bigint;
      picturesCount: bigint;
      shortVideosCents: bigint;
      shortVideosCount: bigint;
      talkingVideosCents: bigint;
      talkingVideosCount: bigint;
    }[]
  >`
      SELECT
        COALESCE(SUM(
          CASE WHEN j.kind IN ('GENERATE', 'EDIT')
            THEN COALESCE(j."chargedCents", 0)
            ELSE 0
          END
        ), 0)::bigint AS "picturesCents",
        COUNT(DISTINCT
          CASE WHEN j.kind IN ('GENERATE', 'EDIT')
            AND COALESCE(j."chargedCents", 0) > 0
            THEN CASE
              WHEN j."idempotencyKey" LIKE 'cmo-media:%'
                THEN REGEXP_REPLACE(j."idempotencyKey", ':[^:]+$', '')
              ELSE j.id::text
            END
          END
        )::bigint AS "picturesCount",
        COALESCE(SUM(
          CASE
            WHEN j.kind IN ('TEXT_TO_VIDEO', 'IMAGE_TO_VIDEO')
              OR (
                j.kind = 'TALKING_VIDEO'
                AND NULLIF(BTRIM(COALESCE(j.settings->>'format', '')), '') IS NOT NULL
              )
              THEN COALESCE(j."chargedCents", 0)
            ELSE 0
          END
        ), 0)::bigint AS "shortVideosCents",
        COUNT(DISTINCT
          CASE WHEN (
            j.kind IN ('TEXT_TO_VIDEO', 'IMAGE_TO_VIDEO')
            OR (
              j.kind = 'TALKING_VIDEO'
              AND NULLIF(BTRIM(COALESCE(j.settings->>'format', '')), '') IS NOT NULL
            )
          )
            AND COALESCE(j."chargedCents", 0) > 0
            THEN CASE
              WHEN j."idempotencyKey" LIKE 'cmo-media:%'
                THEN REGEXP_REPLACE(j."idempotencyKey", ':[^:]+$', '')
              ELSE j.id::text
            END
          END
        )::bigint AS "shortVideosCount",
        COALESCE(SUM(
          CASE
            WHEN j.kind = 'TALKING_VIDEO'
              AND NULLIF(BTRIM(COALESCE(j.settings->>'format', '')), '') IS NULL
              THEN COALESCE(j."chargedCents", 0)
            ELSE 0
          END
        ), 0)::bigint AS "talkingVideosCents",
        COUNT(DISTINCT
          CASE WHEN j.kind = 'TALKING_VIDEO'
            AND NULLIF(BTRIM(COALESCE(j.settings->>'format', '')), '') IS NULL
            AND COALESCE(j."chargedCents", 0) > 0
            THEN CASE
              WHEN j."idempotencyKey" LIKE 'cmo-media:%'
                THEN REGEXP_REPLACE(j."idempotencyKey", ':[^:]+$', '')
              ELSE j.id::text
            END
          END
        )::bigint AS "talkingVideosCount"
      FROM ${sharedTable("project_image_job")} j
      WHERE j."projectId" = ${projectId}::uuid
        AND j."refundTransactionId" IS NULL
        -- A per-row key lookup: a JOIN let the planner hash-join a scan of
        -- every Transaction in the period (73 ms vs 8 ms on a busy Project).
        AND (
          SELECT t."createdAt" FROM ${scope.networkTable("Transaction")} t
          WHERE t.id = j."transactionId"
        ) >= ${since}`;
}

/**
 * Credits charged on Tasks belonging to one Project since `since`, split into
 * SEO analyses (weekly audits and search checks) and other helper tasks.
 */
export function projectTaskChargesSince(
  scope: NetworkScope,
  projectId: string,
  since: Date,
) {
  return scope.networkDb.$queryRaw<
    {
      seoCents: bigint;
      seoCount: bigint;
      otherCents: bigint;
    }[]
  >`
      SELECT
        COALESCE(SUM(
          CASE WHEN seo."taskId" IS NOT NULL THEN -debit.amount ELSE 0 END
        ), 0)::bigint AS "seoCents",
        COUNT(DISTINCT
          CASE WHEN seo."taskId" IS NOT NULL THEN tk.id END
        )::bigint AS "seoCount",
        COALESCE(SUM(
          CASE WHEN seo."taskId" IS NULL THEN -debit.amount ELSE 0 END
        ), 0)::bigint AS "otherCents"
      FROM ${sharedTable("task")} tk
      JOIN ${sharedTable("taskEvent")} ev ON ev."taskId" = tk.id
      JOIN ${scope.networkTable("task_event_charge")} link ON link."taskEventId" = ev.id
      JOIN ${scope.networkTable("Transaction")} debit ON debit.id = link."transactionId"
      LEFT JOIN ${sharedTable("project_seo_analysis")} seo ON seo."taskId" = tk.id
      WHERE tk."projectId" = ${projectId}::uuid
        AND (ev.network IS NULL OR ev.network = 'mainnet')
        AND debit.amount < 0
        AND debit."createdAt" >= ${since}`;
}

/** Credits charged on non-refunded Agent Jobs belonging to one Project since `since`. */
export function projectJobChargesSince(
  scope: NetworkScope,
  projectId: string,
  since: Date,
) {
  return scope.networkDb.$queryRaw<{ cents: bigint }[]>`
      SELECT COALESCE(SUM(-debit.amount), 0)::bigint AS cents
      FROM ${scope.networkTable("Job")} j
      JOIN ${scope.networkTable("Transaction")} debit ON debit.id = j."transactionId"
      WHERE j."projectId" = ${projectId}::uuid
        AND j."refundedTransactionId" IS NULL
        AND debit.amount < 0
        AND debit."createdAt" >= ${since}`;
}
