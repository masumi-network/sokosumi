import { CreditBucketReferenceType, type Prisma } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { netTable, netType, sharedTable } from "@sokosumi/database/sql-tables";
import { cmoMayExecute, getSokoBotVersion } from "@sokosumi/soko-bot";
import {
  CMO_PLAN_CREDITS,
  type CmoVolumeLevel,
  cmoVolumeLevelForTier,
} from "@sokosumi/utils";
import { waitUntil } from "@vercel/functions";
import { getEnv } from "@/config/env";
import { isOnEmailAllowlist } from "@/helpers/email-allowlist";
import {
  findTesterGrant,
  testerCreditsWhere,
  testerFunding,
  testerFundingQuery,
} from "@/lib/credits/commercial-funding";
import { requireChargingNetwork } from "@/lib/credits/policy";
import {
  createNetworkScope,
  type MainnetScope,
  type NetworkScope,
  networkUsesSharedSchema,
  type SharedDb,
  sharedTxAsNetworkDb,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import { isEvalCusoProject } from "@/lib/evals/eval-guard";
import { recordCoreWarning, runAsBackgroundWork } from "@/lib/evlog";
import { getCmoCatalog } from "@/services/cmo-catalog.service";
import {
  CmoConflictError,
  CmoForbiddenError,
  CmoNotFoundError,
  type Cuso,
  type CusoTarget,
  cmoBusinessNameFromUrl,
  cmoPayer,
  findCusoForBot,
  LIVE_CUSO_WHERE,
  requireCuso,
} from "@/services/cmo-cuso.service";
import { approvedMarketingStrategy } from "@/services/marketing-strategy.service";

/**
 * A Cuso's Project that never had a CMO subscription (any status, ended or
 * not) and never got Tester credits: nobody paid for him yet.
 */
const UNPAID_CUSO_PROJECT_WHERE = {
  polarSubscriptions: { none: {} },
  creditBuckets: { none: testerCreditsWhere() },
} satisfies Prisma.ProjectWhereInput;

/**
 * Whether a Cuso's Project never paid: no CMO subscription and no Tester
 * credits. Its approved strategy only led to Subscribe; nothing was made.
 */
export async function isCmoProjectUnpaid(
  projectId: string,
  db: Pick<Prisma.TransactionClient, "project" | "$queryRaw"> = prisma,
): Promise<boolean> {
  if (networkUsesSharedSchema()) {
    const project = await db.project.findFirst({
      where: { id: projectId, ...UNPAID_CUSO_PROJECT_WHERE },
      select: { id: true },
    });
    return project !== null;
  }
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    SELECT p."id"
    FROM ${sharedTable("project")} AS p
    WHERE p."id" = ${projectId}::uuid
      AND NOT EXISTS (
        SELECT 1
        FROM ${sharedTable("polar_subscription")} AS ps
        WHERE ps."projectId" = p."id"
      )
      AND NOT EXISTS (
        SELECT 1
        FROM ${netTable("mainnet", "credit_bucket")} AS cb
        WHERE cb."referenceType" = CAST(${CreditBucketReferenceType.CMO_TESTER_CREDITS}::text AS ${netType("mainnet", "CreditBucketReferenceType")})
          AND cb."projectId" = p."id"
      )
    LIMIT 1
  `;
  return rows.length > 0;
}

/** An unpaid Cuso's Project whose strategy is not approved yet (Launch). */
// Keep the public-layout query and its binds identical to the original relation filter.
function freeHiringProject(
  scope: MainnetScope,
  project: PrismaRaw.Sql,
  aliases: readonly [PrismaRaw.Sql, PrismaRaw.Sql, PrismaRaw.Sql],
) {
  const [subscription, bucket, strategy] = aliases;
  return PrismaRaw.join(
    [
      PrismaRaw.sql`NOT EXISTS(SELECT ${subscription}."projectId" FROM ${sharedTable("polar_subscription")} AS ${subscription} WHERE (1=1 AND (${project}."id") = (${subscription}."projectId") AND ${subscription}."projectId" IS NOT NULL))`,
      PrismaRaw.sql`NOT EXISTS(SELECT ${bucket}."projectId" FROM ${scope.networkTable("credit_bucket")} AS ${bucket} WHERE (${bucket}."referenceType" = CAST(${CreditBucketReferenceType.CMO_TESTER_CREDITS}::text AS ${netType(scope.network, "CreditBucketReferenceType")}) AND (${project}."id") = (${bucket}."projectId") AND ${bucket}."projectId" IS NOT NULL))`,
      PrismaRaw.sql`NOT EXISTS(SELECT ${strategy}."projectId" FROM ${sharedTable("marketing_strategy")} AS ${strategy} WHERE (${strategy}."approvedAt" IS NOT NULL AND (${project}."id") = (${strategy}."projectId") AND ${strategy}."projectId" IS NOT NULL))`,
    ],
    " AND ",
  );
}

/**
 * Free hiring (ADR 0068): an unpaid live Cuso whose strategy is not approved
 * yet. His turns are not charged and may start without credits; from
 * approval (Launch) he is paused until a plan is paid.
 */
export async function isCusoInFreeHiring(
  scope: MainnetScope,
  sokoBotId: string,
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
): Promise<boolean> {
  const bot = sharedTable("soko_bot");
  const project = PrismaRaw.raw('"j0"');
  const unpaid = freeHiringProject(scope, project, [
    PrismaRaw.raw('"t1"'),
    PrismaRaw.raw('"t2"'),
    PrismaRaw.raw('"t3"'),
  ]);
  const rows = await db.$queryRaw<
    { id: string }[]
  >`SELECT ${bot}."id" FROM ${bot} LEFT JOIN ${sharedTable("project")} AS ${project} ON (${project}."id") = (${bot}."projectId") WHERE (${bot}."id" = ${sokoBotId} AND ${bot}."versionId" IN (${PrismaRaw.join(LIVE_CUSO_WHERE.versionId.in)}) AND ${bot}."userId" IS NULL AND ${bot}."projectId" IS NOT NULL AND ${bot}."deletedAt" IS NULL AND ${bot}."archivedAt" IS NULL AND (${unpaid} AND (${project}."id" IS NOT NULL))) LIMIT ${1n} OFFSET ${0n}`;
  return rows.length > 0;
}

/**
 * The CMO subscription gate (ADR 0068): Cuso works while his Project has an
 * active CMO subscription (a scheduled cancel counts until the period
 * ends; past due and ended do not), while he is in free hiring, or while
 * he holds Tester credits that are not used up. Otherwise he is paused,
 * even when the Organization credit pool has credits. An eval lane's Cuso
 * stands in for a paying customer.
 */
export async function isCmoSubscribed(
  cuso: Pick<Cuso, "projectId">,
  now: Date = new Date(),
): Promise<boolean> {
  return cmoSubscriptionAllowsWork(
    createNetworkScope("mainnet"),
    cuso.projectId,
    now,
  );
}

export async function isCmoFreeHiring(
  scope: MainnetScope,
  projectId: string,
): Promise<boolean> {
  const project = sharedTable("project");
  const unpaid = freeHiringProject(scope, project, [
    PrismaRaw.raw('"t0"'),
    PrismaRaw.raw('"t1"'),
    PrismaRaw.raw('"t2"'),
  ]);
  const rows = await scope.sharedDb.$queryRaw<
    { id: string }[]
  >`SELECT ${project}."id" FROM ${project} WHERE (${project}."id" = ${projectId} AND ${unpaid}) LIMIT ${1n} OFFSET ${0n}`;
  return rows.length > 0;
}

/**
 * Hiring's checkout step (`cmoOnboardingStep`): a strategy is approved and
 * the Project never had a CMO subscription nor Tester credits. Cuso is
 * paused here; only his recovery email turn and his answer to a reply on
 * email D run past it (docs/features/cmo-recovery-emails.md, decisions 6
 * and 9).
 */
export async function isCmoAtCheckout(
  scope: MainnetScope,
  projectId: string,
  db: Pick<
    Prisma.TransactionClient,
    "marketingStrategy" | "polarSubscription" | "$queryRaw"
  > = scope.sharedDb,
): Promise<boolean> {
  const approved = await db.marketingStrategy.findFirst({
    where: { projectId, approvedAt: { not: null } },
    select: { id: true },
  });
  if (!approved) return false;
  // Any subscription, ended too: a churned or failed-payment Cuso is no
  // checkout (decision 8).
  const subscription = await db.polarSubscription.findFirst({
    where: { projectId },
    select: { id: true },
  });
  if (subscription) return false;
  // Through `db`, so a settling turn reads it in its own transaction: a
  // second connection inside it waited on itself on a one-connection pool.
  const tester = await db.$queryRaw<{ id: string }[]>`
    SELECT cb."id" FROM ${scope.networkTable("credit_bucket")} AS cb
    WHERE cb."projectId" = ${projectId}::uuid
      AND cb."referenceType" = CAST(${CreditBucketReferenceType.CMO_TESTER_CREDITS}::text AS ${netType(scope.network, "CreditBucketReferenceType")})
    LIMIT 1
  `;
  return tester.length === 0;
}

export async function cmoSubscriptionAllowsWork(
  scope: MainnetScope,
  projectId: string,
  now: Date,
): Promise<boolean> {
  if (await isEvalCusoProject(projectId)) return true;
  const [paid, freeHiring] = await Promise.all([
    cmoPaidFor(projectId, now, scope),
    isCmoFreeHiring(scope, projectId),
  ]);
  return paid.subscribed || paid.testerCreditsLeft || freeHiring;
}

/** Polar subscription statuses that keep Cuso running (active or 1-month free trial). */
const LIVE_SUBSCRIPTION_STATUSES = ["active", "trialing"];

export function liveCmoSubscriptionWhere(projectId: string, now: Date) {
  return {
    projectId,
    endedAt: null,
    status: { in: LIVE_SUBSCRIPTION_STATUSES },
    OR: [{ cancelAtPeriodEnd: false }, { currentPeriodEnd: { gt: now } }],
  } satisfies Prisma.PolarSubscriptionWhereInput;
}

/**
 * Checks whether a Project has remaining unspent CMO Tester credits without
 * running concurrent queries on an open interactive transaction.
 */
export async function hasCmoTesterCreditsLeft(
  projectId: string,
  now: Date,
  scope: NetworkScope,
  tx?: SharedDb,
): Promise<boolean> {
  requireChargingNetwork(scope.network, "CMO billing");
  if (tx) {
    const txNetworkDb = sharedTxAsNetworkDb(scope, tx);
    if (txNetworkDb) {
      const testerBuckets = await txNetworkDb.creditBucket.findMany(
        testerFundingQuery(projectId, now),
      );
      return testerBuckets.some(
        (bucket) =>
          bucket.consumptions.reduce((spent, c) => spent + c.amount, 0n) <
          bucket.amount,
      );
    }
    const remaining = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT cb."id"
      FROM ${netTable("mainnet", "credit_bucket")} AS cb
      LEFT JOIN ${netTable("mainnet", "credit_consumption")} AS cc ON cc."bucketId" = cb."id"
      WHERE cb."referenceType" = CAST(${CreditBucketReferenceType.CMO_TESTER_CREDITS}::text AS ${netType("mainnet", "CreditBucketReferenceType")})
        AND cb."projectId" = ${projectId}::uuid
        AND (cb."expiresAt" IS NULL OR cb."expiresAt" > ${now})
      GROUP BY cb."id", cb."amount"
      HAVING cb."amount" > COALESCE(SUM(cc."amount"), 0)
      LIMIT 1
    `;
    return remaining.length > 0;
  }
  const testerBuckets = await testerFunding(scope, projectId, now);
  return testerBuckets.some(
    (bucket) =>
      bucket.consumptions.reduce((spent, c) => spent + c.amount, 0n) <
      bucket.amount,
  );
}

/**
 * What pays for the Cuso: an active CMO subscription (a scheduled cancel
 * counts until the period ends; past due and ended do not), and Tester
 * credits not used up.
 */
export async function cmoPaidFor(
  projectId: string,
  now: Date,
  scope: NetworkScope,
  tx?: SharedDb,
): Promise<{
  subscribed: boolean;
  tier: string | null;
  testerCreditsLeft: boolean;
}> {
  requireChargingNetwork(scope.network, "CMO billing");
  if (tx) {
    const subscription = await tx.polarSubscription.findFirst({
      where: liveCmoSubscriptionWhere(projectId, now),
      select: { tier: true },
    });
    const testerCreditsLeft = await hasCmoTesterCreditsLeft(
      projectId,
      now,
      scope,
      tx,
    );
    return {
      subscribed: subscription !== null,
      tier: subscription?.tier ?? null,
      testerCreditsLeft,
    };
  }
  const [subscription, testerCreditsLeft] = await Promise.all([
    scope.sharedDb.polarSubscription.findFirst({
      where: liveCmoSubscriptionWhere(projectId, now),
      select: { tier: true },
    }),
    hasCmoTesterCreditsLeft(projectId, now, scope),
  ]);
  return {
    subscribed: subscription !== null,
    tier: subscription?.tier ?? null,
    testerCreditsLeft,
  };
}

/**
 * How much of the month a Cuso's plan makes: an active plan's tier. Tester
 * credits, and a Cuso nobody pays for yet (hiring, before Subscribe), make
 * all of it, whatever plan is pending or lapsed beside them.
 */
export async function cmoPlanLevel(
  projectId: string,
  now: Date,
): Promise<CmoVolumeLevel> {
  const paid = await cmoPaidFor(projectId, now, createNetworkScope("mainnet"));
  return cmoVolumeLevelForTier(paid.testerCreditsLeft ? null : paid.tier);
}

/**
 * What a tester's skip gives a Cuso: Scale (`all_in`) monthly credits, because
 * `cmoPlanLevel` runs a Cuso on Tester credits at Scale volume.
 */
export const CMO_TESTER_CREDITS = CMO_PLAN_CREDITS.all_in;

/**
 * Whether this person may continue the Cuso without a subscription: on
 * `CMO_SUBSCRIPTION_SKIP_ALLOWLIST`, while nothing pays for him (no active
 * subscription, no Tester credits left).
 */
export async function maySkipCmoSubscription(
  userId: string,
  projectId: string,
  now: Date = new Date(),
  preloadedPaid?: { subscribed: boolean; testerCreditsLeft: boolean },
): Promise<boolean> {
  if (
    !(await isOnEmailAllowlist(
      userId,
      getEnv().CMO_SUBSCRIPTION_SKIP_ALLOWLIST,
      // The grant is free credits again and again: a verified address only.
      { requireVerifiedEmail: true },
    ))
  ) {
    return false;
  }
  const paid =
    preloadedPaid ??
    (await cmoPaidFor(projectId, now, createNetworkScope("mainnet")));
  return !paid.subscribed && !paid.testerCreditsLeft;
}

/**
 * A tester continues the Cuso without a subscription: his Project gets
 * Tester credits, which open the gate, end free hiring and his checkout, and
 * go with the ending's write-off. Repeatable once they are used up; refused
 * while a subscription or such credits pay for him.
 */
export async function skipCmoSubscription(input: CusoTarget): Promise<void> {
  const cuso = await requireCuso(input);
  if (
    !(await isOnEmailAllowlist(
      input.userId,
      getEnv().CMO_SUBSCRIPTION_SKIP_ALLOWLIST,
      { requireVerifiedEmail: true },
    ))
  ) {
    throw new CmoForbiddenError(
      "Only testers with a verified email may continue without a subscription",
    );
  }
  const { organizationId } = await cmoPayer(cuso);
  const granted = await grantCmoTesterCredits({
    projectId: cuso.projectId,
    organizationId,
  });
  if (granted === "not_live") {
    throw new CmoNotFoundError("Cuso is not hired yet");
  }
  if (granted === "paid") {
    throw new CmoConflictError(
      "This Cuso can work already: a subscription or credits pay for him",
    );
  }
  waitUntil(
    runAsBackgroundWork(() =>
      import("@/services/cmo-hiring.service")
        .then(({ startDeferredCmoResearchForProject }) =>
          startDeferredCmoResearchForProject(cuso.projectId),
        )
        .catch(() => undefined),
    ),
  );
}

/**
 * Gives a Cuso's Project Tester credits, while he is live and nothing pays
 * for him yet: the grant hires made before CMO plans, now with its own type
 * and a fresh reference per grant, so it repeats once they are used up. They are Project
 * credits that never expire and end with the Cuso (ADR 0067).
 *
 * Like `writeOffUnlessLiveCuso`, the liveness check is a write to Cuso's
 * row, inside a Serializable transaction: Start over's archive and a second
 * grant (a double click) both write it, so whichever comes second fails on
 * the row and runs again, then sees the Cuso ended or the credits granted.
 */
export async function grantCmoTesterCredits(input: {
  projectId: string;
  organizationId: string;
}): Promise<"granted" | "not_live" | "paid"> {
  const { freeCreditAdminService } = await import(
    "@/services/free-credit-admin.service"
  );
  return await serializableTransaction(async (tx) => {
    const { count } = await tx.sokoBot.updateMany({
      where: { ...LIVE_CUSO_WHERE, projectId: input.projectId },
      data: { updatedAt: new Date() },
    });
    if (count === 0) return "not_live";
    const paid = await cmoPaidFor(
      input.projectId,
      new Date(),
      createNetworkScope("mainnet"),
      tx,
    );
    if (paid.subscribed || paid.testerCreditsLeft) return "paid";
    await freeCreditAdminService.grantFreeCredits({
      target: { targetType: "organization", targetId: input.organizationId },
      projectId: input.projectId,
      credits: CMO_TESTER_CREDITS,
      ttlDays: null,
      referenceNote: "CMO tester credits",
      referenceType: CreditBucketReferenceType.CMO_TESTER_CREDITS,
      tx,
    });
    return "granted";
  }, "The credits raced another write to this Cuso");
}

/**
 * The live Cuso this person hired that nobody paid for yet, approved or not:
 * a person may have one at a time (ADR 0068).
 */
export async function findUnpaidCusoHiredBy(
  userId: string,
  db: Pick<Prisma.TransactionClient, "sokoBot" | "$queryRaw"> = prisma,
): Promise<{ projectId: string; businessName: string } | null> {
  if (networkUsesSharedSchema()) {
    const bot = await db.sokoBot.findFirst({
      where: {
        ...LIVE_CUSO_WHERE,
        createdByUserId: userId,
        project: UNPAID_CUSO_PROJECT_WHERE,
      },
      select: { project: { select: { id: true, websiteUrl: true } } },
      orderBy: { createdAt: "desc" },
    });
    if (!bot?.project) return null;
    return {
      projectId: bot.project.id,
      businessName: cmoBusinessNameFromUrl(bot.project.websiteUrl ?? ""),
    };
  }
  const versionIds = [...LIVE_CUSO_WHERE.versionId.in];
  const rows = await db.$queryRaw<
    Array<{ id: string; websiteUrl: string | null }>
  >`
    SELECT p."id", p."websiteUrl"
    FROM ${sharedTable("soko_bot")} AS sb
    INNER JOIN ${sharedTable("project")} AS p ON p."id" = sb."projectId"
    WHERE sb."versionId" = ANY(${versionIds}::text[])
      AND sb."userId" IS NULL
      AND sb."projectId" IS NOT NULL
      AND sb."deletedAt" IS NULL
      AND sb."archivedAt" IS NULL
      AND sb."createdByUserId" = ${userId}
      AND NOT EXISTS (
        SELECT 1
        FROM ${sharedTable("polar_subscription")} AS ps
        WHERE ps."projectId" = p."id"
      )
      AND NOT EXISTS (
        SELECT 1
        FROM ${netTable("mainnet", "credit_bucket")} AS cb
        WHERE cb."referenceType" = CAST(${CreditBucketReferenceType.CMO_TESTER_CREDITS}::text AS ${netType("mainnet", "CreditBucketReferenceType")})
          AND cb."projectId" = p."id"
      )
    ORDER BY sb."createdAt" DESC
    LIMIT 1
  `;
  const project = rows[0];
  if (!project) return null;
  return {
    projectId: project.id,
    businessName: cmoBusinessNameFromUrl(project.websiteUrl ?? ""),
  };
}

/** A Cuso's CMO plan, as his Project's subscription that has not ended says. */
export interface CmoBilling {
  tier: string | null;
  interval: "month" | "year" | null;
  /** Polar's subscription status, as sent. */
  status: string | null;
  periodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  /** The tier a scheduled downgrade moves to at the next period. */
  pendingTier: string | null;
  /**
   * His Project was granted Tester credits (a tester's skip, or a hire
   * before CMO plans), spent or not, so his hiring ends without a checkout
   * (ADR 0068).
   */
  hasTesterCredits: boolean;
}

/** The tier of a plan product; null when Polar's catalog does not answer. */
async function pendingPlanTier(
  productId: string,
  currentTier: string | null,
): Promise<string | null> {
  const catalog = await getCmoCatalog().catch((error) => {
    recordCoreWarning(
      { operation: "cmo_plan_tier" },
      {
        message: "Could not read the CMO plan catalog",
        why: "Polar's product catalog did not answer",
        fix: "The scheduled plan change shows no tier until the catalog answers again. If it keeps failing, read the error under warnings[].cause.",
        cause: error,
      },
      { polarProduct: { id: productId } },
    );
    return null;
  });
  const tier =
    catalog?.plans.find((plan) => plan.productId === productId)?.tier ??
    catalog?.adPlans?.find((plan) => plan.productId === productId)?.tier ??
    null;
  return tier === currentTier ? null : tier;
}

export interface CmoBillingOverviewRead {
  billing: CmoBilling;
  /** Start of the active subscription's current billing period, when known. */
  periodStart: Date | null;
  paid: {
    subscribed: boolean;
    tier: string | null;
    testerCreditsLeft: boolean;
  };
  level: CmoVolumeLevel;
  hasLiveSubscriptionRow: boolean;
}

/**
 * Reads a Cuso's Polar subscription and aggregated Tester credits once for the
 * CMO overview, deriving billing display, paid gate, and volume level together.
 */
export async function readCmoBillingAndPaid(
  projectId: string,
  now: Date,
  scope: MainnetScope = createNetworkScope("mainnet"),
): Promise<CmoBillingOverviewRead> {
  requireChargingNetwork(scope.network, "CMO billing");
  const [subscription, testerRows] = await Promise.all([
    scope.sharedDb.polarSubscription.findFirst({
      where: { projectId, endedAt: null },
      select: {
        tier: true,
        interval: true,
        status: true,
        currentPeriodStart: true,
        currentPeriodEnd: true,
        cancelAtPeriodEnd: true,
        pendingPolarProductId: true,
      },
    }),
    scope.networkDb.$queryRaw<
      Array<{ hasTesterCredits: boolean; testerCreditsLeft: boolean }>
    >`
      SELECT
        COUNT(*) > 0 AS "hasTesterCredits",
        COALESCE(
          BOOL_OR(
            (b."expiresAt" IS NULL OR b."expiresAt" > ${now})
            AND b."spent" < b."amount"
          ),
          false
        ) AS "testerCreditsLeft"
      FROM (
        SELECT
          cb."amount",
          cb."expiresAt",
          COALESCE(SUM(cc."amount"), 0) AS "spent"
        FROM ${scope.networkTable("credit_bucket")} AS cb
        LEFT JOIN ${scope.networkTable("credit_consumption")} AS cc
          ON cc."bucketId" = cb."id"
        WHERE cb."referenceType" = CAST(${CreditBucketReferenceType.CMO_TESTER_CREDITS}::text AS ${netType(scope.network, "CreditBucketReferenceType")})
          AND cb."projectId" = ${projectId}::uuid
        GROUP BY cb."id", cb."amount", cb."expiresAt"
      ) AS b
    `,
  ]);
  const hasTesterCredits = testerRows[0]?.hasTesterCredits === true;
  const testerCreditsLeft = testerRows[0]?.testerCreditsLeft === true;
  const activeSubscription =
    subscription !== null &&
    LIVE_SUBSCRIPTION_STATUSES.includes(subscription.status) &&
    (!subscription.cancelAtPeriodEnd ||
      (subscription.currentPeriodEnd !== null &&
        subscription.currentPeriodEnd > now));
  const paid = {
    subscribed: activeSubscription,
    tier: activeSubscription ? subscription.tier : null,
    testerCreditsLeft,
  };
  const billing: CmoBilling = {
    tier: subscription?.tier ?? null,
    interval: subscription
      ? subscription.interval === "year"
        ? "year"
        : "month"
      : null,
    status: subscription?.status ?? null,
    periodEnd: subscription?.currentPeriodEnd ?? null,
    cancelAtPeriodEnd: subscription?.cancelAtPeriodEnd ?? false,
    pendingTier: subscription?.pendingPolarProductId
      ? await pendingPlanTier(
          subscription.pendingPolarProductId,
          subscription.tier,
        )
      : null,
    hasTesterCredits,
  };
  return {
    billing,
    periodStart: activeSubscription
      ? (subscription.currentPeriodStart ?? null)
      : null,
    paid,
    level: cmoVolumeLevelForTier(paid.testerCreditsLeft ? null : paid.tier),
    hasLiveSubscriptionRow: subscription !== null,
  };
}

export async function readCmoBilling(projectId: string): Promise<CmoBilling> {
  const [subscription, tester] = await Promise.all([
    prisma.polarSubscription.findFirst({
      where: { projectId, endedAt: null },
      select: {
        tier: true,
        interval: true,
        status: true,
        currentPeriodEnd: true,
        cancelAtPeriodEnd: true,
        pendingPolarProductId: true,
      },
    }),
    findTesterGrant(createNetworkScope("mainnet"), projectId),
  ]);
  return {
    tier: subscription?.tier ?? null,
    interval: subscription
      ? subscription.interval === "year"
        ? "year"
        : "month"
      : null,
    status: subscription?.status ?? null,
    periodEnd: subscription?.currentPeriodEnd ?? null,
    cancelAtPeriodEnd: subscription?.cancelAtPeriodEnd ?? false,
    pendingTier: subscription?.pendingPolarProductId
      ? await pendingPlanTier(
          subscription.pendingPolarProductId,
          subscription.tier,
        )
      : null,
    hasTesterCredits: tester !== null,
  };
}

/**
 * Whether a CMO bot may schedule or publish. Null for bots that are not CMO
 * bots (no CMO rules apply) and when allowed: the owner approved the
 * strategy and the CMO subscription is active.
 */
export async function cmoExecutionRefusal(input: {
  sokoBotId: string;
  versionId: string | null;
}): Promise<string | null> {
  if (getSokoBotVersion(input.versionId).profile !== "cmo") return null;
  const cuso = await findCusoForBot(input.sokoBotId);
  if (!cuso) return null;
  const verdict = cmoMayExecute({
    approved: (await approvedMarketingStrategy(cuso.projectId)) !== null,
    subscribed: await isCmoSubscribed(cuso),
  });
  return verdict.ok ? null : verdict.reason;
}
