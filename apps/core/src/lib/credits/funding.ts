import {
  CreditBucketReferenceType,
  EnterpriseContractStatus,
} from "@sokosumi/database";
import {
  buildOrganizationBillingPlanFromRecords,
  buildOrganizationCreditBucketScopeContext,
  type CreditBucketScopeContext,
  creditBucketActivatesAtOrBefore,
} from "@sokosumi/database/helpers";
import {
  type CreditsViewBucketRow,
  creditBucketRepository,
  memberRepository,
  subscriptionRepository,
} from "@sokosumi/database/repositories";
import { convertCentsToCredits } from "@sokosumi/utils";
import {
  resolveEnterprisePeriodEndForDisplay,
  resolveNextEnterpriseActivationAt,
} from "@/helpers/enterprise-contract-summary";
import type { NetworkScope } from "@/lib/db/network-scope";
import { chargesCredits, requireChargingNetwork } from "./policy";

interface SubscriptionPeriodRecord {
  periodStart: Date | null;
  periodEnd: Date | null;
}

interface SubscriptionCredits {
  remaining: number;
  total: number;
  used: number;
}

interface CreditSummary {
  buffer: number;
  total: number;
}

interface SubscriptionRecord extends SubscriptionPeriodRecord {
  plan: string;
  status: string;
  cancelAtPeriodEnd: boolean | null;
  credits?: SubscriptionCredits | null;
}

interface CurrentSubscriptionPeriod {
  periodEnd: Date;
  periodStart: Date;
}

interface NormalizedSubscriptionCents {
  remainingCents: bigint;
  totalCents: bigint;
  usedCents: bigint;
}

function normalizeSubscriptionCents(
  totalCentsRaw: bigint,
  usedCentsRaw: bigint,
): NormalizedSubscriptionCents {
  const totalCents = totalCentsRaw > 0n ? totalCentsRaw : 0n;
  const usedCentsNonNegative = usedCentsRaw > 0n ? usedCentsRaw : 0n;
  const usedCents =
    usedCentsNonNegative > totalCents ? totalCents : usedCentsNonNegative;
  const remainingCents = totalCents - usedCents;

  return { totalCents, usedCents, remainingCents };
}

function getCurrentSubscriptionPeriod(
  subscription: SubscriptionPeriodRecord | null,
  now: Date,
): CurrentSubscriptionPeriod | null {
  if (!subscription) {
    return null;
  }

  const { periodStart, periodEnd } = subscription;
  if (!periodStart || !periodEnd || periodEnd <= periodStart) {
    return null;
  }

  if (periodStart > now || periodEnd <= now) {
    return null;
  }

  return { periodStart, periodEnd };
}

export async function getCurrentSubscriptionCredits(params: {
  subscription: SubscriptionPeriodRecord | null;
  userId: string | null;
  organizationId: string | null;
  scope: NetworkScope;
  now?: Date;
}): Promise<SubscriptionCredits | null> {
  // A plan's credits are Mainnet's only: no other Network has a balance.
  requireChargingNetwork(params.scope.network, "A plan's credits");
  const now = params.now ?? new Date();
  const period = getCurrentSubscriptionPeriod(params.subscription, now);
  if (!period) {
    return null;
  }

  const currentPeriodBucketScope = params.organizationId
    ? {
        referenceType: CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD,
        organizationId: params.organizationId,
        userId: null,
        expiresAt: {
          gt: period.periodStart,
          lte: period.periodEnd,
        },
        createdAt: {
          lt: now,
        },
      }
    : {
        referenceType: CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD,
        userId: params.userId,
        organizationId: null,
        expiresAt: {
          gt: period.periodStart,
          lte: period.periodEnd,
        },
        createdAt: {
          lt: now,
        },
      };

  const currentPeriodBucketWhere = {
    AND: [
      creditBucketActivatesAtOrBefore(now),
      currentPeriodBucketScope,
      // Period scope already requires expiresAt in (periodStart, periodEnd].
      { expiresAt: { gt: now } },
    ],
  };

  const buckets = await params.scope.networkDb.creditBucket.findMany({
    select: {
      amount: true,
      id: true,
    },
    where: currentPeriodBucketWhere,
  });

  if (buckets.length === 0) {
    return {
      remaining: 0,
      total: 0,
      used: 0,
    };
  }

  const bucketIds = buckets.map((bucket) => bucket.id);
  const [lifetimeUsedRows, periodUsedRows] = await Promise.all([
    params.scope.networkDb.creditConsumption.groupBy({
      by: ["bucketId"],
      where: {
        bucketId: { in: bucketIds },
      },
      _sum: {
        amount: true,
      },
    }),
    params.scope.networkDb.creditConsumption.groupBy({
      by: ["bucketId"],
      where: {
        bucketId: { in: bucketIds },
        createdAt: {
          gte: period.periodStart,
          lt: now,
        },
      },
      _sum: {
        amount: true,
      },
    }),
  ]);

  const lifetimeUsedByBucketId = new Map(
    lifetimeUsedRows.map((row) => [row.bucketId, row._sum.amount ?? 0n]),
  );
  const periodUsedByBucketId = new Map(
    periodUsedRows.map((row) => [row.bucketId, row._sum.amount ?? 0n]),
  );

  const normalizedCents = summarizeCurrentPeriodSubscriptionBuckets(
    buckets.map((bucket) =>
      currentPeriodBucketContribution(
        bucket.amount,
        lifetimeUsedByBucketId.get(bucket.id) ?? 0n,
        periodUsedByBucketId.get(bucket.id) ?? 0n,
      ),
    ),
  );

  return {
    total: convertCentsToCredits(normalizedCents.totalCents),
    used: convertCentsToCredits(normalizedCents.usedCents),
    remaining: convertCentsToCredits(normalizedCents.remainingCents),
  };
}

function currentPeriodBucketContribution(
  amountCents: bigint,
  lifetimeUsedCents: bigint,
  periodUsedCents: bigint,
): { remainingCents: bigint; usedThisPeriodCents: bigint } {
  const amount = amountCents > 0n ? amountCents : 0n;
  const lifetimeUsed = lifetimeUsedCents > 0n ? lifetimeUsedCents : 0n;
  const periodUsed = periodUsedCents > 0n ? periodUsedCents : 0n;
  const lifetimeCapped = lifetimeUsed > amount ? amount : lifetimeUsed;
  const remainingCents = amount - lifetimeCapped;
  const usedThisPeriodCents =
    periodUsed > lifetimeCapped ? lifetimeCapped : periodUsed;

  return { remainingCents, usedThisPeriodCents };
}

function summarizeCurrentPeriodSubscriptionBuckets(
  buckets: Array<{ remainingCents: bigint; usedThisPeriodCents: bigint }>,
): NormalizedSubscriptionCents {
  let remainingCents = 0n;
  let usedCents = 0n;
  for (const bucket of buckets) {
    remainingCents += bucket.remainingCents;
    usedCents += bucket.usedThisPeriodCents;
  }

  return normalizeSubscriptionCents(remainingCents + usedCents, usedCents);
}

export function getCreditSummary(params: {
  totalCredits: number;
  subscriptionCredits: Pick<SubscriptionCredits, "remaining"> | null;
}): CreditSummary {
  const totalCredits = Number.isFinite(params.totalCredits)
    ? Math.max(params.totalCredits, 0)
    : 0;
  const subscriptionRemaining = Number.isFinite(
    params.subscriptionCredits?.remaining,
  )
    ? Math.max(params.subscriptionCredits?.remaining ?? 0, 0)
    : 0;
  const buffer = totalCredits - subscriptionRemaining;
  const normalizedBuffer = buffer > 0 ? buffer : 0;
  const total = Math.min(
    normalizedBuffer + subscriptionRemaining,
    totalCredits,
  );

  return {
    buffer: normalizedBuffer,
    total,
  };
}

export function mapSubscription(subscription: SubscriptionRecord | null) {
  if (!subscription) {
    return null;
  }

  return {
    plan: subscription.plan,
    status: subscription.status,
    periodStart: subscription.periodStart,
    periodEnd: subscription.periodEnd,
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
    credits: subscription.credits ?? null,
  };
}

export interface CreditsPayload {
  subscription: ReturnType<typeof mapSubscription>;
  buffer: number;
  total: number;
}

interface CreditAmountPayload {
  remaining: number;
  total: number;
  used: number;
}

interface CreditBucketPayload {
  expiresAt: Date | null;
  remaining: number;
  total: number;
  /** Set on Project credits (ADR 0067). */
  project?: { id: string; name: string | null };
}

export interface CreditsApiPayload {
  scope: "organization" | "personal";
  spendable: number;
  subscription: ReturnType<typeof mapSubscription>;
  extra: {
    credits: CreditAmountPayload;
    buckets: CreditBucketPayload[];
    enterprise: {
      credits: CreditAmountPayload;
      buckets: CreditBucketPayload[];
    } | null;
  };
  enterprise: {
    activatedAt: Date;
    buckets: CreditBucketPayload[];
    credits: CreditAmountPayload;
    currentPeriodEnd: Date | null;
    endsAt: Date;
    isConsumable: boolean;
    monthlyCredits: number | null;
    nextActivationAt: Date | null;
    purchasedSeats: number;
  } | null;
  credits: CreditsPayload;
}

function isEnterpriseBucketType(
  referenceType: CreditBucketReferenceType | null,
): boolean {
  return (
    referenceType === CreditBucketReferenceType.ENTERPRISE_PERIOD ||
    referenceType === CreditBucketReferenceType.ENTERPRISE_TOP_UP
  );
}

function isNonExtraBucketType(
  referenceType: CreditBucketReferenceType | null,
): boolean {
  return (
    referenceType === CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD ||
    isEnterpriseBucketType(referenceType)
  );
}

function matchesSpendableScope(
  row: CreditsViewBucketRow,
  scopeContext: CreditBucketScopeContext,
  projectId: string | null | undefined,
): boolean {
  if (scopeContext.workspace === "personal") {
    return true;
  }

  if (scopeContext.poolAccess === "none") {
    return false;
  }

  const projectMatches = projectId
    ? row.projectId === null || row.projectId === projectId
    : row.projectId === null;
  if (!projectMatches) {
    return false;
  }

  if (row.referenceType === null) {
    return true;
  }
  if (
    row.referenceType === CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD
  ) {
    return row.userId === null;
  }
  if (!isEnterpriseBucketType(row.referenceType)) {
    return true;
  }
  return scopeContext.poolAccess === "enterprise";
}

function summarizeSubscriptionPeriodBuckets(
  rows: readonly CreditsViewBucketRow[],
  period: CurrentSubscriptionPeriod | null,
  organizationId: string | null,
  now: Date,
): SubscriptionCredits | null {
  if (!period) {
    return null;
  }

  const periodBuckets = rows.filter(
    (row) =>
      row.referenceType ===
        CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD &&
      (organizationId ? row.userId === null : true) &&
      row.expiresAt !== null &&
      row.expiresAt > period.periodStart &&
      row.expiresAt <= period.periodEnd &&
      row.createdAt < now,
  );

  if (periodBuckets.length === 0) {
    return {
      remaining: 0,
      total: 0,
      used: 0,
    };
  }

  const normalizedCents = summarizeCurrentPeriodSubscriptionBuckets(
    periodBuckets.map((bucket) =>
      currentPeriodBucketContribution(
        bucket.totalCents,
        bucket.lifetimeUsedCents,
        bucket.periodUsedCents,
      ),
    ),
  );

  return {
    total: convertCentsToCredits(normalizedCents.totalCents),
    used: convertCentsToCredits(normalizedCents.usedCents),
    remaining: convertCentsToCredits(normalizedCents.remainingCents),
  };
}

export async function buildCreditsPayload(params: {
  /** Null reads the Organization pool alone, for a Soko Bot acting on its own. */
  userId: string | null;
  organizationId: string | null;
  referenceId: string;
  /** Cuso's Project: its Project credits count with the pool (ADR 0067). */
  projectId?: string | null;
  scope: NetworkScope;
  /** Request-start snapshot timestamp; defaults to `new Date()`. */
  now?: Date;
}): Promise<CreditsApiPayload> {
  // A Network that charges no credits has no balance and no plan: nothing is read.
  if (!chargesCredits(params.scope.network)) {
    return withoutCredits(params.organizationId);
  }

  // Evaluate spendable balance, subscription period, and bucket lists at one
  // consistent request-start timestamp rather than re-reading `new Date()` per query.
  const now = params.now ?? new Date();
  const sharedDb = params.scope.sharedDb;

  let scopeContext: CreditBucketScopeContext;
  let latestSubscription: Awaited<
    ReturnType<
      typeof subscriptionRepository.resolveActiveAndLatestSubscriptionByReferenceId
    >
  >["active"];
  let enterpriseContractInfo: {
    billingPlan: Extract<
      ReturnType<typeof buildOrganizationBillingPlanFromRecords>,
      { mode: "enterprise_contract" }
    >;
    centsPerMonth: bigint;
    contractId: string;
  } | null = null;

  if (!params.organizationId) {
    if (params.userId === null) {
      throw new Error("A personal credit balance needs a user");
    }
    const subscriptions =
      await subscriptionRepository.resolveActiveAndLatestSubscriptionByReferenceId(
        params.referenceId,
        sharedDb,
        now,
      );
    latestSubscription = subscriptions.active ?? subscriptions.latest;
    scopeContext = {
      workspace: "personal",
      userId: params.userId,
    };
  } else {
    const [activeContract, orgSubscriptions, refSubscriptions, member] =
      await Promise.all([
        sharedDb.enterpriseContract.findFirst({
          where: {
            organizationId: params.organizationId,
            status: EnterpriseContractStatus.active,
            activatedAt: {
              not: null,
            },
          },
          orderBy: [{ updatedAt: "desc" }],
        }),
        subscriptionRepository.resolveActiveAndLatestSubscriptionByReferenceId(
          params.organizationId,
          sharedDb,
          now,
        ),
        params.referenceId === params.organizationId
          ? Promise.resolve(null)
          : subscriptionRepository.resolveActiveAndLatestSubscriptionByReferenceId(
              params.referenceId,
              sharedDb,
              now,
            ),
        params.userId === null
          ? Promise.resolve(null)
          : memberRepository.getMemberByUserIdAndOrganizationId(
              params.userId,
              params.organizationId,
              sharedDb,
            ),
      ]);

    const billingPlan = buildOrganizationBillingPlanFromRecords(
      activeContract,
      orgSubscriptions.active,
      now,
    );
    scopeContext = buildOrganizationCreditBucketScopeContext({
      userId: params.userId,
      organizationId: params.organizationId,
      billingPlan,
      member,
    });
    const resolvedSubscriptions = refSubscriptions ?? orgSubscriptions;
    latestSubscription =
      resolvedSubscriptions.active ?? resolvedSubscriptions.latest;

    if (billingPlan.mode === "enterprise_contract" && activeContract) {
      enterpriseContractInfo = {
        billingPlan,
        centsPerMonth: activeContract.centsPerMonth,
        contractId: activeContract.id,
      };
    }
  }

  const subscriptionPeriod = getCurrentSubscriptionPeriod(
    latestSubscription,
    now,
  );
  const [walletBuckets, enterprisePeriods] = await Promise.all([
    creditBucketRepository.readWalletBucketsForCreditsView(
      params.scope.network,
      scopeContext,
      {
        now,
        subscriptionPeriod,
      },
      sharedDb,
    ),
    enterpriseContractInfo
      ? sharedDb.enterpriseContractPeriod.findMany({
          where: { contractId: enterpriseContractInfo.contractId },
          orderBy: { periodStart: "asc" },
          select: { periodEnd: true, periodStart: true },
        })
      : Promise.resolve(null),
  ]);

  const enterpriseWalletBase = enterpriseContractInfo
    ? {
        activatedAt: enterpriseContractInfo.billingPlan.activatedAt,
        currentPeriodEnd: resolveEnterprisePeriodEndForDisplay(
          enterprisePeriods ?? [],
          now,
          enterpriseContractInfo.billingPlan.isConsumable,
        ),
        endsAt: enterpriseContractInfo.billingPlan.endsAt,
        isConsumable: enterpriseContractInfo.billingPlan.isConsumable,
        monthlyCredits: convertCentsToCredits(
          enterpriseContractInfo.centsPerMonth,
        ),
        nextActivationAt: resolveNextEnterpriseActivationAt(
          enterprisePeriods ?? [],
          now,
        ),
        purchasedSeats: enterpriseContractInfo.billingPlan.purchasedSeats,
      }
    : null;

  // Sum per-bucket signed 64-bit remainders in arbitrary-precision JS bigint
  // so multi-bucket totals beyond int64 max (~922.3M credits) do not throw 22003.
  let totalCents = 0n;
  const spendableExtraProjectRows: CreditsViewBucketRow[] = [];
  const spendableExtraPoolRows: CreditsViewBucketRow[] = [];
  const projectBucketRows: CreditsViewBucketRow[] = [];
  const enterpriseBucketRows: CreditsViewBucketRow[] = [];

  const listSeparateProjectBuckets =
    Boolean(params.organizationId) &&
    !params.projectId &&
    scopeContext.workspace === "organization" &&
    scopeContext.poolAccess !== "none";
  const listEnterpriseBuckets =
    Boolean(params.organizationId) &&
    scopeContext.workspace === "organization" &&
    scopeContext.poolAccess === "enterprise";

  for (const row of walletBuckets) {
    const inSpendableScope = matchesSpendableScope(
      row,
      scopeContext,
      params.projectId,
    );
    if (inSpendableScope) {
      totalCents += row.remainingCents;
      if (row.remainingCents > 0n && !isNonExtraBucketType(row.referenceType)) {
        if (params.projectId && row.projectId !== null) {
          spendableExtraProjectRows.push(row);
        } else {
          spendableExtraPoolRows.push(row);
        }
      }
    }

    if (
      listSeparateProjectBuckets &&
      row.projectId !== null &&
      row.remainingCents > 0n &&
      !isNonExtraBucketType(row.referenceType)
    ) {
      projectBucketRows.push(row);
    }

    if (
      listEnterpriseBuckets &&
      row.remainingCents > 0n &&
      isEnterpriseBucketType(row.referenceType)
    ) {
      enterpriseBucketRows.push(row);
    }
  }

  const totalCredits = convertCentsToCredits(totalCents);
  const subscriptionCredits = summarizeSubscriptionPeriodBuckets(
    walletBuckets,
    subscriptionPeriod,
    params.organizationId,
    now,
  );
  const subscription = mapSubscription(
    latestSubscription
      ? {
          ...latestSubscription,
          credits: subscriptionCredits,
        }
      : null,
  );
  const bucketRows = [...spendableExtraProjectRows, ...spendableExtraPoolRows];

  const nonSubAggregates = bucketRows.reduce(
    (acc, row) => ({
      totalCents: acc.totalCents + row.totalCents,
      remainingCents: acc.remainingCents + row.remainingCents,
    }),
    { totalCents: 0n, remainingCents: 0n },
  );
  const nonSubUsedCents =
    nonSubAggregates.totalCents - nonSubAggregates.remainingCents;

  const buckets = [...bucketRows, ...projectBucketRows].map((row) => ({
    total: convertCentsToCredits(row.totalCents),
    remaining: convertCentsToCredits(row.remainingCents),
    expiresAt: row.expiresAt,
    ...(row.projectId && {
      project: { id: row.projectId, name: row.projectName },
    }),
  }));

  const enterpriseAggregates = enterpriseBucketRows.reduce(
    (acc, row) => ({
      totalCents: acc.totalCents + row.totalCents,
      remainingCents: acc.remainingCents + row.remainingCents,
    }),
    { totalCents: 0n, remainingCents: 0n },
  );
  const enterpriseUsedCents =
    enterpriseAggregates.totalCents - enterpriseAggregates.remainingCents;
  const enterprise =
    enterpriseBucketRows.length > 0
      ? {
          credits: {
            total: convertCentsToCredits(enterpriseAggregates.totalCents),
            remaining: convertCentsToCredits(
              enterpriseAggregates.remainingCents,
            ),
            used: convertCentsToCredits(enterpriseUsedCents),
          },
          buckets: enterpriseBucketRows.map((row) => ({
            total: convertCentsToCredits(row.totalCents),
            remaining: convertCentsToCredits(row.remainingCents),
            expiresAt: row.expiresAt,
          })),
        }
      : null;

  const enterpriseRemainingCredits = enterprise?.credits.remaining ?? 0;
  const { buffer: bufferIncludingEnterprise, total } = getCreditSummary({
    totalCredits,
    subscriptionCredits,
  });
  const buffer = Math.max(
    0,
    bufferIncludingEnterprise - enterpriseRemainingCredits,
  );

  const credits = {
    subscription,
    buffer,
    total,
  };
  const emptyCredits = { remaining: 0, total: 0, used: 0 };

  return {
    scope: params.organizationId ? "organization" : "personal",
    spendable: total,
    subscription,
    extra: {
      credits: {
        total: convertCentsToCredits(nonSubAggregates.totalCents),
        remaining: convertCentsToCredits(nonSubAggregates.remainingCents),
        used: convertCentsToCredits(nonSubUsedCents),
      },
      buckets,
      enterprise,
    },
    enterprise: enterpriseWalletBase
      ? {
          ...enterpriseWalletBase,
          buckets: enterprise?.buckets ?? [],
          credits: enterprise?.credits ?? emptyCredits,
        }
      : null,
    credits,
  };
}

/** The payload of a Network that charges no credits: no balance, plan or enterprise data. */
function withoutCredits(organizationId: string | null): CreditsApiPayload {
  const none = { total: 0, remaining: 0, used: 0 };
  return {
    scope: organizationId ? "organization" : "personal",
    spendable: 0,
    subscription: null,
    extra: { credits: none, buckets: [], enterprise: null },
    enterprise: null,
    credits: { subscription: null, buffer: 0, total: 0 },
  };
}
