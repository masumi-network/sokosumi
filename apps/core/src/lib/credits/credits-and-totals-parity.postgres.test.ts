import { randomUUID } from "node:crypto";
import {
  CreditBucketReferenceType,
  EnterpriseContractStatus,
} from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import {
  buildOrganizationCreditBucketScopeContext,
  resolveOrganizationBillingPlan,
} from "@sokosumi/database/helpers";
import {
  memberRepository,
  subscriptionRepository,
} from "@sokosumi/database/repositories";
import { convertCentsToCredits } from "@sokosumi/utils";
import { describe, expect, it } from "vitest";
import { getEnterpriseContractBillingSummary } from "@/helpers/enterprise-contract-summary";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { getCredits } from "./balance";
import {
  buildCreditsPayload,
  type CreditsApiPayload,
  getCreditSummary,
  getCurrentSubscriptionCredits,
  mapSubscription,
} from "./funding";
import {
  type BuildTransactionHistoryParams,
  findTransactionHistoryPage,
  sumTransactionHistory,
  type TransactionHistoryPrismaClient,
} from "./history";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");
const CREDIT = 10n ** 10n;
const TIMEOUT = 60_000;

type ReferenceBucketRow = {
  id: string;
  totalCents: bigint;
  remainingCents: bigint;
  expiresAt: Date | null;
  createdAt: Date;
  projectId: string | null;
  projectName: string | null;
  referenceType: CreditBucketReferenceType | null;
  userId: string | null;
};

function compareSpendOrder(
  a: ReferenceBucketRow,
  b: ReferenceBucketRow,
  projectId: string | null | undefined,
): number {
  if (projectId) {
    const aNull = a.projectId === null ? 1 : 0;
    const bNull = b.projectId === null ? 1 : 0;
    if (aNull !== bNull) return aNull - bNull;
  }
  const aExp = a.expiresAt?.getTime() ?? Number.POSITIVE_INFINITY;
  const bExp = b.expiresAt?.getTime() ?? Number.POSITIVE_INFINITY;
  if (aExp !== bExp) return aExp - bExp;
  if (a.totalCents !== b.totalCents) {
    return a.totalCents < b.totalCents ? -1 : 1;
  }
  const createdDiff = a.createdAt.getTime() - b.createdAt.getTime();
  if (createdDiff !== 0) return createdDiff;
  return a.id.localeCompare(b.id);
}

/**
 * Independent ground-truth oracle for `buildCreditsPayload`: uses live
 * `getCredits` (spend-authorization SQL) for spendable balance,
 * `getCurrentSubscriptionCredits` for current-period usage, and plain Prisma
 * reads for bucket lists so it shares no SQL with
 * `readWalletBucketsForCreditsView`.
 */
async function referenceCreditsPayload(params: {
  userId: string | null;
  organizationId: string | null;
  referenceId: string;
  projectId?: string | null;
}): Promise<CreditsApiPayload> {
  const scope = createNetworkScope("mainnet");
  const now = new Date();
  const projectScope = { projectId: params.projectId };
  const totalCredits = await getCredits(
    scope,
    params.userId,
    params.organizationId,
    scope.sharedDb,
    projectScope,
  );
  const latestSubscription =
    (await subscriptionRepository.resolveActiveSubscriptionByReferenceId(
      params.referenceId,
      scope.sharedDb,
    )) ??
    (await subscriptionRepository.getLatestSubscriptionByReferenceId(
      params.referenceId,
      scope.sharedDb,
    ));
  const subscriptionCredits = await getCurrentSubscriptionCredits({
    subscription: latestSubscription,
    userId: params.userId,
    organizationId: params.organizationId,
    scope,
    now,
  });
  const subscription = mapSubscription(
    latestSubscription
      ? { ...latestSubscription, credits: subscriptionCredits }
      : null,
  );

  const rawBuckets = await scope.networkDb.creditBucket.findMany({
    where: params.organizationId
      ? { organizationId: params.organizationId }
      : { userId: params.userId, organizationId: null },
    include: { consumptions: { select: { amount: true } } },
  });
  const projectIds = [
    ...new Set(
      rawBuckets
        .map((b) => b.projectId)
        .filter((id): id is string => id !== null),
    ),
  ];
  const projects =
    projectIds.length > 0
      ? await scope.sharedDb.project.findMany({
          where: { id: { in: projectIds } },
          select: { id: true, name: true },
        })
      : [];
  const projectNameById = new Map(projects.map((p) => [p.id, p.name]));

  const activePositiveBuckets: ReferenceBucketRow[] = rawBuckets
    .filter(
      (b) =>
        (b.expiresAt === null || b.expiresAt > now) &&
        (b.activatesAt === null || b.activatesAt <= now),
    )
    .map((b) => {
      const used = b.consumptions.reduce((sum, c) => sum + c.amount, 0n);
      return {
        id: b.id,
        totalCents: b.amount,
        remainingCents: b.amount - used,
        expiresAt: b.expiresAt,
        createdAt: b.createdAt,
        projectId: b.projectId,
        projectName: b.projectId
          ? (projectNameById.get(b.projectId) ?? null)
          : null,
        referenceType: b.referenceType,
        userId: b.userId,
      };
    })
    .filter((b) => b.remainingCents > 0n);

  const isNonSubNonEnterprise = (
    refType: CreditBucketReferenceType | null,
  ): boolean =>
    refType !== CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD &&
    refType !== CreditBucketReferenceType.ENTERPRISE_PERIOD &&
    refType !== CreditBucketReferenceType.ENTERPRISE_TOP_UP;

  const isEnterprise = (refType: CreditBucketReferenceType | null): boolean =>
    refType === CreditBucketReferenceType.ENTERPRISE_PERIOD ||
    refType === CreditBucketReferenceType.ENTERPRISE_TOP_UP;

  let poolAccess: "personal" | "none" | "shared" | "enterprise" = "personal";
  let billingPlan: Awaited<
    ReturnType<typeof resolveOrganizationBillingPlan>
  > | null = null;
  if (params.organizationId) {
    billingPlan = await resolveOrganizationBillingPlan(
      params.organizationId,
      scope.sharedDb,
      now,
    );
    const member =
      params.userId === null
        ? null
        : await memberRepository.getMemberByUserIdAndOrganizationId(
            params.userId,
            params.organizationId,
            scope.sharedDb,
          );
    const scopeCtx = buildOrganizationCreditBucketScopeContext({
      userId: params.userId,
      organizationId: params.organizationId,
      billingPlan,
      member,
    });
    poolAccess = scopeCtx.poolAccess;
  }

  const bucketRows = activePositiveBuckets
    .filter((b) => {
      if (!isNonSubNonEnterprise(b.referenceType)) return false;
      if (poolAccess === "personal") return true;
      if (poolAccess === "none") return false;
      return params.projectId
        ? b.projectId === null || b.projectId === params.projectId
        : b.projectId === null;
    })
    .sort((a, b) => compareSpendOrder(a, b, params.projectId));

  const projectBucketRows =
    params.organizationId && !params.projectId && poolAccess !== "none"
      ? activePositiveBuckets
          .filter(
            (b) =>
              b.projectId !== null && isNonSubNonEnterprise(b.referenceType),
          )
          .sort((a, b) => compareSpendOrder(a, b, undefined))
      : [];

  const enterpriseBucketRows =
    params.organizationId && poolAccess === "enterprise"
      ? activePositiveBuckets
          .filter((b) => isEnterprise(b.referenceType))
          .sort((a, b) => compareSpendOrder(a, b, undefined))
      : [];

  const nonSubAggregates = bucketRows.reduce(
    (acc, row) => ({
      totalCents: acc.totalCents + row.totalCents,
      remainingCents: acc.remainingCents + row.remainingCents,
    }),
    { totalCents: 0n, remainingCents: 0n },
  );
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
  const enterprise =
    enterpriseBucketRows.length > 0
      ? {
          credits: {
            total: convertCentsToCredits(enterpriseAggregates.totalCents),
            remaining: convertCentsToCredits(
              enterpriseAggregates.remainingCents,
            ),
            used: convertCentsToCredits(
              enterpriseAggregates.totalCents -
                enterpriseAggregates.remainingCents,
            ),
          },
          buckets: enterpriseBucketRows.map((row) => ({
            total: convertCentsToCredits(row.totalCents),
            remaining: convertCentsToCredits(row.remainingCents),
            expiresAt: row.expiresAt,
          })),
        }
      : null;

  const { buffer: bufferIncludingEnterprise, total } = getCreditSummary({
    totalCredits,
    subscriptionCredits,
  });
  const buffer = Math.max(
    0,
    bufferIncludingEnterprise - (enterprise?.credits.remaining ?? 0),
  );

  let enterpriseWallet: CreditsApiPayload["enterprise"] = null;
  if (params.organizationId && billingPlan?.mode === "enterprise_contract") {
    const summary = await getEnterpriseContractBillingSummary(
      scope,
      billingPlan,
      params.organizationId,
      scope.sharedDb,
      now,
    );
    enterpriseWallet = {
      activatedAt: summary.activatedAt,
      buckets: enterprise?.buckets ?? [],
      credits: enterprise?.credits ?? { remaining: 0, total: 0, used: 0 },
      currentPeriodEnd: summary.currentPeriodEnd,
      endsAt: summary.endsAt,
      isConsumable: summary.isConsumable,
      monthlyCredits: summary.monthlyCredits,
      nextActivationAt: summary.nextActivationAt,
      purchasedSeats: summary.purchasedSeats,
    };
  }

  return {
    scope: params.organizationId ? "organization" : "personal",
    spendable: total,
    subscription,
    extra: {
      credits: {
        total: convertCentsToCredits(nonSubAggregates.totalCents),
        remaining: convertCentsToCredits(nonSubAggregates.remainingCents),
        used: convertCentsToCredits(
          nonSubAggregates.totalCents - nonSubAggregates.remainingCents,
        ),
      },
      buckets,
      enterprise,
    },
    enterprise: enterpriseWallet,
    credits: { subscription, buffer, total },
  };
}

async function sumLedgerPages(
  params: BuildTransactionHistoryParams,
): Promise<{ credits: number; count: number }> {
  let cursor: string | undefined;
  let count = 0;
  let net = 0n;
  while (true) {
    const page = await findTransactionHistoryPage(params, {
      cursor,
      take: 100,
    });
    for (const row of page.rows) {
      count++;
      net += -row.amount;
    }
    if (!page.hasMore) break;
    cursor = page.rows.at(-1)?.id;
  }
  return { credits: convertCentsToCredits(net), count };
}

describe.runIf(enabled)(
  "Credits view and ledger total parity (PostgreSQL)",
  () => {
    it(
      "matches independent credit readers across personal, self-serve org, seat-level sub, next-period sub, project, active enterprise, and post-term enterprise wallets",
      async () => {
        const scope = createNetworkScope("mainnet");
        const db = scope.networkDb;
        const now = new Date();
        const periodStart = new Date(now.getTime() - 10 * 86_400_000);
        const periodEnd = new Date(now.getTime() + 20 * 86_400_000);
        const nextPeriodStart = new Date(now.getTime() + 20 * 86_400_000);
        const nextPeriodEnd = new Date(now.getTime() + 50 * 86_400_000);
        const postTermActivatedAt = new Date(now.getTime() - 400 * 86_400_000);
        const bucketCreated = new Date(now.getTime() - 5 * 86_400_000);
        const expirySoon = new Date(now.getTime() + 15 * 86_400_000);

        const userId = randomUUID();
        const unseatedUserId = randomUUID();
        const personalWorkspaceId = randomUUID();
        const orgId = randomUUID();
        const orgWorkspaceId = randomUUID();
        const projectId = randomUUID();
        const enterpriseOrgId = randomUUID();
        const enterpriseWorkspaceId = randomUUID();
        const postTermEnterpriseOrgId = randomUUID();
        const postTermEnterpriseWorkspaceId = randomUUID();
        const contractId = randomUUID();
        const postTermContractId = randomUUID();
        const subIds = [randomUUID(), randomUUID(), randomUUID()];
        const txIds = Array.from({ length: 17 }, () => randomUUID());
        const bucketIds = Array.from({ length: 15 }, () => randomUUID());

        try {
          await prisma.user.createMany({
            data: [
              {
                id: userId,
                name: "Parity Seated",
                email: `${userId}@example.test`,
                emailVerified: true,
                createdAt: periodStart,
                updatedAt: periodStart,
              },
              {
                id: unseatedUserId,
                name: "Parity Unseated",
                email: `${unseatedUserId}@example.test`,
                emailVerified: true,
                createdAt: periodStart,
                updatedAt: periodStart,
              },
            ],
          });
          await prisma.workspace.create({
            data: { id: personalWorkspaceId, userId },
          });
          await prisma.organization.createMany({
            data: [
              { id: orgId, name: "Parity SelfServe", slug: orgId },
              {
                id: enterpriseOrgId,
                name: "Parity Enterprise",
                slug: enterpriseOrgId,
              },
              {
                id: postTermEnterpriseOrgId,
                name: "Parity PostTerm Enterprise",
                slug: postTermEnterpriseOrgId,
              },
            ],
          });
          await prisma.workspace.createMany({
            data: [
              { id: orgWorkspaceId, organizationId: orgId },
              { id: enterpriseWorkspaceId, organizationId: enterpriseOrgId },
              {
                id: postTermEnterpriseWorkspaceId,
                organizationId: postTermEnterpriseOrgId,
              },
            ],
          });
          await prisma.project.create({
            data: {
              id: projectId,
              workspaceId: orgWorkspaceId,
              name: "Parity Project",
            },
          });
          await prisma.member.createMany({
            data: [
              {
                id: randomUUID(),
                organizationId: orgId,
                userId,
                role: "owner",
                seatAssignedAt: periodStart,
                createdAt: periodStart,
              },
              {
                id: randomUUID(),
                organizationId: orgId,
                userId: unseatedUserId,
                role: "member",
                seatAssignedAt: null,
                createdAt: periodStart,
              },
              {
                id: randomUUID(),
                organizationId: enterpriseOrgId,
                userId,
                role: "owner",
                seatAssignedAt: periodStart,
                createdAt: periodStart,
              },
              {
                id: randomUUID(),
                organizationId: postTermEnterpriseOrgId,
                userId,
                role: "owner",
                seatAssignedAt: periodStart,
                createdAt: periodStart,
              },
            ],
          });
          await prisma.subscription.createMany({
            data: [
              {
                id: subIds[0],
                plan: "starter",
                referenceId: userId,
                status: "active",
                periodStart,
                periodEnd,
                cancelAtPeriodEnd: false,
              },
              {
                id: subIds[1],
                plan: "pro",
                referenceId: orgId,
                status: "active",
                seats: 2,
                periodStart,
                periodEnd,
                cancelAtPeriodEnd: false,
              },
              {
                id: subIds[2],
                plan: "free",
                referenceId: enterpriseOrgId,
                status: "canceled",
                periodStart,
                periodEnd,
                cancelAtPeriodEnd: true,
              },
            ],
          });
          await prisma.enterpriseContract.create({
            data: {
              id: contractId,
              organizationId: enterpriseOrgId,
              status: EnterpriseContractStatus.active,
              activatedAt: periodStart,
              centsPerMonth: 500n * CREDIT,
              periodCount: 12,
              seats: 5,
              periods: {
                create: [
                  {
                    id: randomUUID(),
                    periodStart,
                    periodEnd,
                    centsToGrant: 500n * CREDIT,
                    purchasedSeats: 5,
                  },
                  {
                    id: randomUUID(),
                    periodStart: nextPeriodStart,
                    periodEnd: nextPeriodEnd,
                    centsToGrant: 500n * CREDIT,
                    purchasedSeats: 5,
                  },
                ],
              },
            },
          });
          await prisma.enterpriseContract.create({
            data: {
              id: postTermContractId,
              organizationId: postTermEnterpriseOrgId,
              status: EnterpriseContractStatus.active,
              activatedAt: postTermActivatedAt,
              centsPerMonth: 300n * CREDIT,
              periodCount: 12,
              seats: 3,
            },
          });

          await db.transaction.createMany({
            data: [
              {
                id: txIds[0],
                userId,
                amount: 10n * CREDIT,
                createdAt: bucketCreated,
              },
              {
                id: txIds[1],
                userId,
                amount: 25n * CREDIT,
                createdAt: bucketCreated,
              },
              {
                id: txIds[2],
                userId,
                amount: 5n * CREDIT,
                createdAt: bucketCreated,
              },
              {
                id: txIds[3],
                userId,
                amount: -9n * CREDIT,
                createdAt: bucketCreated,
              },
              {
                id: txIds[4],
                organizationId: orgId,
                amount: 40n * CREDIT,
                createdAt: bucketCreated,
              },
              {
                id: txIds[5],
                organizationId: orgId,
                amount: 15n * CREDIT,
                createdAt: bucketCreated,
              },
              {
                id: txIds[6],
                organizationId: orgId,
                amount: 30n * CREDIT,
                createdAt: bucketCreated,
              },
              {
                id: txIds[7],
                organizationId: enterpriseOrgId,
                amount: 100n * CREDIT,
                createdAt: bucketCreated,
              },
              {
                id: txIds[8],
                organizationId: enterpriseOrgId,
                amount: 20n * CREDIT,
                createdAt: bucketCreated,
              },
              {
                id: txIds[9],
                organizationId: enterpriseOrgId,
                amount: -35n * CREDIT,
                createdAt: bucketCreated,
              },
              // Next-period personal subscription grants (active + future-activated).
              {
                id: txIds[10],
                userId,
                amount: 13n * CREDIT,
                createdAt: bucketCreated,
              },
              {
                id: txIds[11],
                userId,
                amount: 17n * CREDIT,
                createdAt: bucketCreated,
              },
              // Enterprise top-up bucket on self-serve org (shared access must exclude it).
              {
                id: txIds[12],
                organizationId: orgId,
                amount: 22n * CREDIT,
                createdAt: bucketCreated,
              },
              // Org next-period subscription bucket (spendable, not current-period subscription credits).
              {
                id: txIds[13],
                organizationId: orgId,
                amount: 11n * CREDIT,
                createdAt: bucketCreated,
              },
              // Post-term enterprise org: unexpired enterprise bucket + extra top-up under shared access.
              {
                id: txIds[14],
                organizationId: postTermEnterpriseOrgId,
                amount: 50n * CREDIT,
                createdAt: bucketCreated,
              },
              {
                id: txIds[15],
                organizationId: postTermEnterpriseOrgId,
                amount: 18n * CREDIT,
                createdAt: bucketCreated,
              },
              // Overdrawn personal bucket (remaining -3 credits: must reduce spendable and stay out of extra.buckets).
              {
                id: txIds[16],
                userId,
                amount: 4n * CREDIT,
                createdAt: bucketCreated,
              },
            ],
          });

          await db.creditBucket.createMany({
            data: [
              {
                id: bucketIds[0],
                userId,
                sourceTransactionId: txIds[0],
                amount: 10n * CREDIT,
                referenceType:
                  CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD,
                createdAt: bucketCreated,
                expiresAt: periodEnd,
              },
              {
                id: bucketIds[1],
                userId,
                sourceTransactionId: txIds[1],
                amount: 25n * CREDIT,
                referenceType: CreditBucketReferenceType.STRIPE_TOPUP,
                createdAt: bucketCreated,
                expiresAt: expirySoon,
              },
              {
                id: bucketIds[2],
                userId,
                sourceTransactionId: txIds[2],
                amount: 5n * CREDIT,
                referenceType: CreditBucketReferenceType.STRIPE_TOPUP,
                createdAt: bucketCreated,
                expiresAt: null,
              },
              {
                id: bucketIds[3],
                organizationId: orgId,
                sourceTransactionId: txIds[4],
                amount: 40n * CREDIT,
                referenceType:
                  CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD,
                createdAt: bucketCreated,
                expiresAt: periodEnd,
              },
              {
                id: bucketIds[4],
                organizationId: orgId,
                sourceTransactionId: txIds[5],
                amount: 15n * CREDIT,
                referenceType: CreditBucketReferenceType.STRIPE_TOPUP,
                createdAt: bucketCreated,
                expiresAt: null,
              },
              {
                id: bucketIds[5],
                organizationId: orgId,
                projectId,
                sourceTransactionId: txIds[6],
                amount: 30n * CREDIT,
                referenceType: CreditBucketReferenceType.STRIPE_TOPUP,
                createdAt: bucketCreated,
                expiresAt: expirySoon,
              },
              {
                id: bucketIds[6],
                organizationId: enterpriseOrgId,
                sourceTransactionId: txIds[7],
                amount: 100n * CREDIT,
                referenceType: CreditBucketReferenceType.ENTERPRISE_PERIOD,
                createdAt: bucketCreated,
                expiresAt: periodEnd,
              },
              {
                id: bucketIds[7],
                organizationId: enterpriseOrgId,
                sourceTransactionId: txIds[8],
                amount: 20n * CREDIT,
                referenceType: CreditBucketReferenceType.STRIPE_TOPUP,
                createdAt: bucketCreated,
                expiresAt: null,
              },
              // Next-period personal subscription bucket already active: counts in spendable/buffer, not current subscription.credits.
              {
                id: bucketIds[8],
                userId,
                sourceTransactionId: txIds[10],
                amount: 13n * CREDIT,
                referenceType:
                  CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD,
                createdAt: bucketCreated,
                activatesAt: null,
                expiresAt: nextPeriodEnd,
              },
              // Next-period personal subscription bucket not yet activated: excluded from spendable and subscription.credits.
              {
                id: bucketIds[9],
                userId,
                sourceTransactionId: txIds[11],
                amount: 17n * CREDIT,
                referenceType:
                  CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD,
                createdAt: bucketCreated,
                activatesAt: nextPeriodStart,
                expiresAt: nextPeriodEnd,
              },
              // Enterprise bucket on self-serve org (shared access): excluded from spendable and extra.enterprise.
              // (Note: credit_bucket_owner_xor_check forbids rows with both organizationId and userId in Postgres;
              // defensive seat-level userId !== null filtering on org rows is pinned in subscription.test.ts.)
              {
                id: bucketIds[10],
                organizationId: orgId,
                sourceTransactionId: txIds[12],
                amount: 22n * CREDIT,
                referenceType: CreditBucketReferenceType.ENTERPRISE_TOP_UP,
                createdAt: bucketCreated,
                expiresAt: expirySoon,
              },
              // Org next-period subscription bucket: spendable in org pool, excluded from current subscription.credits.
              {
                id: bucketIds[11],
                organizationId: orgId,
                sourceTransactionId: txIds[13],
                amount: 11n * CREDIT,
                referenceType:
                  CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD,
                createdAt: bucketCreated,
                expiresAt: nextPeriodEnd,
              },
              // Post-term enterprise org buckets: enterprise bucket excluded under shared access, top-up remains spendable.
              {
                id: bucketIds[12],
                organizationId: postTermEnterpriseOrgId,
                sourceTransactionId: txIds[14],
                amount: 50n * CREDIT,
                referenceType: CreditBucketReferenceType.ENTERPRISE_PERIOD,
                createdAt: bucketCreated,
                expiresAt: periodEnd,
              },
              {
                id: bucketIds[13],
                organizationId: postTermEnterpriseOrgId,
                sourceTransactionId: txIds[15],
                amount: 18n * CREDIT,
                referenceType: CreditBucketReferenceType.STRIPE_TOPUP,
                createdAt: bucketCreated,
                expiresAt: null,
              },
              // Overdrawn personal bucket (4 credits granted, 7 consumed => -3 remaining).
              {
                id: bucketIds[14],
                userId,
                sourceTransactionId: txIds[16],
                amount: 4n * CREDIT,
                referenceType: CreditBucketReferenceType.STRIPE_TOPUP,
                createdAt: bucketCreated,
                expiresAt: null,
              },
            ],
          });

          await db.creditConsumption.createMany({
            data: [
              {
                id: randomUUID(),
                bucketId: bucketIds[0],
                transactionId: txIds[3],
                amount: 4n * CREDIT,
                createdAt: bucketCreated,
              },
              {
                // Fully depletes bucketIds[2] so it must be omitted from extra.buckets.
                id: randomUUID(),
                bucketId: bucketIds[2],
                transactionId: txIds[3],
                amount: 5n * CREDIT,
                createdAt: bucketCreated,
              },
              {
                // Overdraws bucketIds[14] by 3 credits (4 granted - 7 consumed = -3).
                id: randomUUID(),
                bucketId: bucketIds[14],
                transactionId: txIds[3],
                amount: 7n * CREDIT,
                createdAt: bucketCreated,
              },
              {
                id: randomUUID(),
                bucketId: bucketIds[6],
                transactionId: txIds[9],
                amount: 35n * CREDIT,
                createdAt: bucketCreated,
              },
            ],
          });

          const scenarios = [
            { userId, organizationId: null, referenceId: userId },
            { userId, organizationId: orgId, referenceId: orgId },
            {
              userId: unseatedUserId,
              organizationId: orgId,
              referenceId: orgId,
            },
            { userId: null, organizationId: orgId, referenceId: orgId },
            {
              userId: null,
              organizationId: orgId,
              referenceId: orgId,
              projectId,
            },
            {
              userId,
              organizationId: enterpriseOrgId,
              referenceId: enterpriseOrgId,
            },
            {
              userId,
              organizationId: postTermEnterpriseOrgId,
              referenceId: postTermEnterpriseOrgId,
            },
          ];

          const actualByIndex: CreditsApiPayload[] = [];
          for (const scenario of scenarios) {
            const [expected, actual] = await Promise.all([
              referenceCreditsPayload(scenario),
              buildCreditsPayload({ ...scenario, scope }),
            ]);
            expect(actual).toEqual(expected);
            actualByIndex.push(actual);
          }

          // Pin key money invariants explicitly:
          // Personal: current sub remaining 6 + top-up 25 + active next-period sub 13 - overdrawn 3 = 41 (future-activated 17 excluded; sub.credits stays 10/4/6).
          expect(actualByIndex[0]?.spendable).toBe(41);
          expect(actualByIndex[0]?.subscription?.credits).toEqual({
            total: 10,
            used: 4,
            remaining: 6,
          });
          // Self-serve org (seated): current sub 40 + top-up 15 + next-period sub 11 = 66 (seat-level sub 12 and enterprise 22 excluded).
          expect(actualByIndex[1]?.spendable).toBe(66);
          expect(actualByIndex[1]?.subscription?.credits).toEqual({
            total: 40,
            used: 0,
            remaining: 40,
          });
          expect(actualByIndex[1]?.extra.enterprise).toBeNull();
          // Post-term enterprise org (shared access): only top-up 18 is spendable; enterprise 50 excluded.
          expect(actualByIndex[6]?.spendable).toBe(18);
          expect(actualByIndex[6]?.extra.enterprise).toBeNull();
          expect(actualByIndex[6]?.enterprise?.isConsumable).toBe(false);
          expect(actualByIndex[6]?.enterprise?.buckets).toEqual([]);
          expect(actualByIndex[6]?.enterprise?.credits).toEqual({
            total: 0,
            used: 0,
            remaining: 0,
          });
        } finally {
          await db.creditConsumption.deleteMany({
            where: { bucketId: { in: bucketIds } },
          });
          await db.creditBucket.deleteMany({
            where: { id: { in: bucketIds } },
          });
          await db.transaction.deleteMany({ where: { id: { in: txIds } } });
          await prisma.enterpriseContract.deleteMany({
            where: { id: { in: [contractId, postTermContractId] } },
          });
          await prisma.subscription.deleteMany({
            where: { id: { in: subIds } },
          });
          await prisma.project.deleteMany({ where: { id: projectId } });
          await prisma.organization.deleteMany({
            where: {
              id: { in: [orgId, enterpriseOrgId, postTermEnterpriseOrgId] },
            },
          });
          await prisma.user.deleteMany({
            where: { id: { in: [userId, unseatedUserId] } },
          });
        }
      },
      TIMEOUT,
    );

    it(
      "matches ledger page sums across unfiltered, taskId (job/claim/x402 refunds + split refunds), projectId (project-bucket spends + SEO chat UUID), kinds, and search filters",
      async () => {
        const scope = createNetworkScope("mainnet");
        const db = scope.networkDb;
        const t0 = new Date("2026-10-10T10:00:00.000Z");
        const t1 = new Date("2026-10-11T10:00:00.000Z");
        const t2 = new Date("2026-10-12T10:00:00.000Z");

        const userId = randomUUID();
        const orgId = randomUUID();
        const workspaceId = randomUUID();
        const foreignUserId = randomUUID();
        const foreignOrgId = randomUUID();
        const foreignWorkspaceId = randomUUID();
        const foreignSeoAuditId = randomUUID();
        const foreignSeoTurnId = randomUUID();
        const txForeignSeo = randomUUID();
        const projectId = randomUUID();
        const otherProjectId = randomUUID();
        const taskId = randomUUID();
        const taskEventId = randomUUID();
        const claimTaskEventId = randomUUID();
        const x402TaskEventId = randomUUID();
        const claimId = randomUUID();
        const x402Id = randomUUID();
        const seoAuditId = randomUUID();
        const seoTurnId = randomUUID();
        const agentId = randomUUID();
        const pricingId = randomUUID();
        const jobId = randomUUID();
        const projectBucketId = randomUUID();
        const projectBucketConsumptionId = randomUUID();
        const refundBaseRef = `refund-${randomUUID()}`;
        const claimRefundBaseRef = `claim-refund-${randomUUID()}`;
        const txTopUp = randomUUID();
        const txTaskCharge = randomUUID();
        const txJobCharge = randomUUID();
        const txJobRefund = randomUUID();
        const txJobRefundSplit = randomUUID();
        const txClaimCharge = randomUUID();
        const txClaimRefund = randomUUID();
        const txClaimRefundSplit = randomUUID();
        const txX402Charge = randomUUID();
        const txX402Refund = randomUUID();
        const txProjectBucketTopUp = randomUUID();
        const txProjectBucketSpend = randomUUID();
        const txSeoChatSpend = randomUUID();
        const txUnattributed = randomUUID();
        const allTxIds = [
          txTopUp,
          txTaskCharge,
          txJobCharge,
          txJobRefund,
          txJobRefundSplit,
          txClaimCharge,
          txClaimRefund,
          txClaimRefundSplit,
          txX402Charge,
          txX402Refund,
          txProjectBucketTopUp,
          txProjectBucketSpend,
          txSeoChatSpend,
          txForeignSeo,
          txUnattributed,
        ];

        try {
          await prisma.user.createMany({
            data: [
              {
                id: userId,
                name: "Ledger Parity",
                email: `${userId}@example.test`,
                emailVerified: true,
                createdAt: t0,
                updatedAt: t0,
              },
              {
                id: foreignUserId,
                name: "Foreign Ledger User",
                email: `${foreignUserId}@example.test`,
                emailVerified: true,
                createdAt: t0,
                updatedAt: t0,
              },
            ],
          });
          await prisma.organization.create({
            data: {
              id: orgId,
              name: "Ledger Parity Org",
              slug: orgId,
              workspace: { create: { id: workspaceId } },
            },
          });
          await prisma.organization.create({
            data: {
              id: foreignOrgId,
              name: "Foreign Ledger Org",
              slug: foreignOrgId,
              workspace: { create: { id: foreignWorkspaceId } },
            },
          });
          await prisma.project.createMany({
            data: [
              { id: projectId, workspaceId, name: "Parity Project A" },
              { id: otherProjectId, workspaceId, name: "Parity Project B" },
            ],
          });
          await prisma.task.create({
            data: {
              id: taskId,
              workspaceId,
              organizationId: orgId,
              ownerId: userId,
              projectId,
              name: "Parity needle task",
            },
          });
          await prisma.taskEvent.createMany({
            data: [
              {
                id: taskEventId,
                taskId,
                comment: "Parity charge comment",
                network: "mainnet",
                createdAt: t1,
              },
              {
                id: claimTaskEventId,
                taskId,
                comment: "Parity claim charge",
                network: "mainnet",
                createdAt: t1,
              },
              {
                id: x402TaskEventId,
                taskId,
                comment: "Parity x402 charge",
                network: "mainnet",
                createdAt: t1,
              },
            ],
          });
          await prisma.seoAudit.createMany({
            data: [
              {
                id: seoAuditId,
                workspaceId,
                projectId: null,
                name: "Parity SEO Audit",
                createdById: userId,
              },
              {
                id: foreignSeoAuditId,
                workspaceId: foreignWorkspaceId,
                projectId: null,
                name: "Foreign SEO Audit",
                createdById: foreignUserId,
              },
            ],
          });
          await db.agent.create({
            data: {
              id: agentId,
              name: "Parity Agent",
              blockchainIdentifier: agentId,
              isShown: true,
              lastUptimeCheck: t0,
              uptimeCount: 0,
              uptimeCheckCount: 0,
              pricing: { create: { id: pricingId, pricingType: "FREE" } },
            },
          });
          await db.transaction.createMany({
            data: [
              {
                id: txTopUp,
                organizationId: orgId,
                amount: 100n * CREDIT,
                createdAt: t0,
                updatedAt: t0,
              },
              {
                id: txTaskCharge,
                organizationId: orgId,
                userId,
                amount: -4n * CREDIT,
                createdAt: t1,
                updatedAt: t1,
              },
              {
                id: txJobCharge,
                organizationId: orgId,
                userId,
                amount: -6n * CREDIT,
                createdAt: t1,
                updatedAt: t1,
              },
              {
                id: txJobRefund,
                organizationId: orgId,
                userId,
                amount: 2n * CREDIT,
                createdAt: t2,
                updatedAt: t2,
              },
              {
                id: txJobRefundSplit,
                organizationId: orgId,
                userId,
                amount: 1n * CREDIT,
                createdAt: t2,
                updatedAt: t2,
              },
              {
                id: txClaimCharge,
                organizationId: orgId,
                userId,
                amount: -8n * CREDIT,
                createdAt: t1,
                updatedAt: t1,
              },
              {
                id: txClaimRefund,
                organizationId: orgId,
                userId,
                amount: 5n * CREDIT,
                createdAt: t2,
                updatedAt: t2,
              },
              {
                id: txClaimRefundSplit,
                organizationId: orgId,
                userId,
                amount: 1n * CREDIT,
                createdAt: t2,
                updatedAt: t2,
              },
              {
                id: txX402Charge,
                organizationId: orgId,
                userId,
                amount: -7n * CREDIT,
                createdAt: t1,
                updatedAt: t1,
              },
              {
                id: txX402Refund,
                organizationId: orgId,
                userId,
                amount: 3n * CREDIT,
                createdAt: t2,
                updatedAt: t2,
              },
              {
                id: txProjectBucketTopUp,
                organizationId: orgId,
                amount: 20n * CREDIT,
                createdAt: t0,
                updatedAt: t0,
              },
              // Unattributed spend that draws from a Project-scoped bucket (attributed to projectId only via credit_consumption).
              {
                id: txProjectBucketSpend,
                organizationId: orgId,
                userId,
                amount: -5n * CREDIT,
                createdAt: t1,
                updatedAt: t1,
              },
              // SEO chat spend whose usage.billing.projectId uses non-hyphenated uppercase UUID.
              {
                id: txSeoChatSpend,
                organizationId: orgId,
                userId,
                amount: -2n * CREDIT,
                createdAt: t1,
                updatedAt: t1,
              },
              // Unrelated foreign wallet SEO spend with malformed non-UUID projectId (must never break caller's totals).
              {
                id: txForeignSeo,
                organizationId: foreignOrgId,
                userId: foreignUserId,
                amount: -1n * CREDIT,
                createdAt: t1,
                updatedAt: t1,
              },
              {
                id: txUnattributed,
                organizationId: orgId,
                userId,
                amount: -3n * CREDIT,
                createdAt: t2,
                updatedAt: t2,
              },
            ],
          });
          await db.taskEventCharge.createMany({
            data: [
              {
                taskEventId,
                network: "mainnet",
                transactionId: txTaskCharge,
              },
              {
                taskEventId: claimTaskEventId,
                network: "mainnet",
                transactionId: txClaimCharge,
              },
              {
                taskEventId: x402TaskEventId,
                network: "mainnet",
                transactionId: txX402Charge,
              },
            ],
          });
          await db.job.create({
            data: {
              id: jobId,
              agentId,
              agentJobId: jobId,
              name: "Parity Job",
              jobType: "PAID",
              blockchainIdentifier: jobId,
              payByTime: t1,
              submitResultTime: t1,
              unlockTime: t1,
              externalDisputeUnlockTime: t1,
              sellerVkey: "parity-vkey",
              identifierFromPurchaser: "parity-purchaser",
              workspaceId,
              organizationId: orgId,
              ownerId: userId,
              projectId,
              taskId,
              transactionId: txJobCharge,
              refundedTransactionId: txJobRefund,
            },
          });
          await db.taskPaymentClaim.create({
            data: {
              id: claimId,
              network: "Mainnet",
              blockchainIdentifier: claimId,
              purchasePayload: { fixture: true },
              taskEventId: claimTaskEventId,
              transactionId: txClaimCharge,
              refundTransactionId: txClaimRefund,
              status: "REFUNDED",
              nextAttemptAt: t1,
            },
          });
          await db.taskX402Payment.create({
            data: {
              id: x402Id,
              idempotencyKey: x402Id,
              caip2Network: "eip155:8453",
              asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
              amount: "3000000",
              payTo: "0x1111111111111111111111111111111111111111",
              taskId,
              agentId,
              taskEventId: x402TaskEventId,
              transactionId: txX402Charge,
              refundTransactionId: txX402Refund,
              status: "REFUNDED",
              refundKind: "OPERATOR_GOODWILL",
              signAttemptCount: 1,
            },
          });
          await prisma.seoAuditChatTurn.createMany({
            data: [
              {
                id: seoTurnId,
                auditId: seoAuditId,
                userId,
                idempotencyKey: seoTurnId,
                requestHash: "parity-seo-chat",
                question: "Parity SEO question",
                scopeSnapshot: {},
                model: "test",
                leaseExpiresAt: t2,
                usage: {
                  billing: {
                    projectId: projectId.replaceAll("-", "").toUpperCase(),
                  },
                },
                transactionId: txSeoChatSpend,
              },
              {
                id: foreignSeoTurnId,
                auditId: foreignSeoAuditId,
                userId: foreignUserId,
                idempotencyKey: foreignSeoTurnId,
                requestHash: "foreign-seo-chat",
                question: "Foreign SEO question",
                scopeSnapshot: {},
                model: "test",
                leaseExpiresAt: t2,
                usage: { billing: { projectId: "legacy-project-slug" } },
                transactionId: txForeignSeo,
              },
            ],
          });
          await db.creditBucket.createMany({
            data: [
              {
                id: randomUUID(),
                organizationId: orgId,
                sourceTransactionId: txJobRefund,
                amount: 2n * CREDIT,
                referenceType: CreditBucketReferenceType.REFUND,
                referenceId: refundBaseRef,
              },
              {
                id: randomUUID(),
                organizationId: orgId,
                sourceTransactionId: txJobRefundSplit,
                amount: 1n * CREDIT,
                referenceType: CreditBucketReferenceType.REFUND,
                referenceId: `${refundBaseRef}#pool`,
              },
              {
                id: randomUUID(),
                organizationId: orgId,
                sourceTransactionId: txClaimRefund,
                amount: 5n * CREDIT,
                referenceType: CreditBucketReferenceType.REFUND,
                referenceId: claimRefundBaseRef,
              },
              {
                id: randomUUID(),
                organizationId: orgId,
                sourceTransactionId: txClaimRefundSplit,
                amount: 1n * CREDIT,
                referenceType: CreditBucketReferenceType.REFUND,
                referenceId: `${claimRefundBaseRef}#pool`,
              },
              {
                id: projectBucketId,
                organizationId: orgId,
                projectId,
                sourceTransactionId: txProjectBucketTopUp,
                amount: 20n * CREDIT,
                referenceType: CreditBucketReferenceType.STRIPE_TOPUP,
              },
            ],
          });
          await db.creditConsumption.create({
            data: {
              id: projectBucketConsumptionId,
              bucketId: projectBucketId,
              transactionId: txProjectBucketSpend,
              amount: 5n * CREDIT,
              createdAt: t1,
            },
          });

          const base: BuildTransactionHistoryParams = {
            billingScope: scope,
            scope: "workspace",
            userContext: {
              source: "context",
              userId,
              organizationId: orgId,
            },
            workspaceContext: {
              workspaceId,
              userId: null,
              organizationId: orgId,
            },
          };

          const filters: BuildTransactionHistoryParams[] = [
            base,
            { ...base, scope: "owned" },
            { ...base, taskId },
            { ...base, taskId: randomUUID() },
            { ...base, taskId, kinds: ["task", "job"] },
            { ...base, projectId },
            { ...base, projectId: otherProjectId },
            { ...base, projectId: null },
            { ...base, projectId, kinds: ["topUp"] },
            { ...base, projectId, kinds: ["unattributed"] },
            { ...base, projectId, kinds: ["seoChat"] },
            { ...base, kinds: ["topUp"] },
            { ...base, kinds: ["task", "job"] },
            { ...base, kinds: ["unattributed"] },
            { ...base, q: "needle" },
            { ...base, from: t1, to: t2 },
          ];

          for (const filter of filters) {
            const [expected, actual] = await Promise.all([
              sumLedgerPages(filter),
              sumTransactionHistory(filter),
            ]);
            expect(actual).toEqual(expected);
          }

          // Task total: -4 (task) -6 (job) +2 (job refund) +1 (job split) -8 (claim) +5 (claim refund) +1 (claim split) -7 (x402) +3 (x402 refund) = -13 => 13 credits, 9 rows.
          expect(await sumTransactionHistory({ ...base, taskId })).toEqual({
            credits: 13,
            count: 9,
          });
          // Project total: 13 (task rows) - 20 (project bucket top-up) + 5 (project bucket spend) + 2 (seo chat) = 0 credits, 12 rows.
          expect(await sumTransactionHistory({ ...base, projectId })).toEqual({
            credits: 0,
            count: 12,
          });

          // Pin PostgreSQL execution plans (EXPLAIN FORMAT JSON) for the optimized total paths.
          const explainSumPlan = async (
            filter: BuildTransactionHistoryParams,
          ): Promise<string> => {
            let capturedPlan = "";
            const explainingClient: TransactionHistoryPrismaClient = {
              $queryRaw: (async (
                query: TemplateStringsArray | PrismaRaw.Sql,
                ...values: unknown[]
              ) => {
                const sql = Array.isArray(query)
                  ? PrismaRaw.sql(
                      query as unknown as TemplateStringsArray,
                      ...values,
                    )
                  : (query as PrismaRaw.Sql);
                const explained = await db.$queryRaw<
                  Array<{ "QUERY PLAN": unknown }>
                >`EXPLAIN (FORMAT JSON) ${sql}`;
                capturedPlan = JSON.stringify(explained);
                return [{ count: 0n, net: 0n }];
              }) as TransactionHistoryPrismaClient["$queryRaw"],
            };
            await sumTransactionHistory(filter, explainingClient);
            return capturedPlan;
          };

          const unfilteredPlan = await explainSumPlan(base);
          expect(unfilteredPlan).toContain('"Relation Name":"Transaction"');
          expect(unfilteredPlan).not.toContain('"Relation Name":"Job"');
          expect(unfilteredPlan).not.toContain('"Relation Name":"taskEvent"');
          expect(unfilteredPlan).not.toContain(
            '"Relation Name":"credit_consumption"',
          );

          const taskPlan = await explainSumPlan({ ...base, taskId });
          expect(taskPlan).toContain('"CTE Name":"candidate_txs"');
          expect(taskPlan).not.toContain(
            '"Relation Name":"credit_consumption"',
          );
          expect(taskPlan).not.toContain('"Relation Name":"soko_bot_usage"');
          expect(taskPlan).not.toContain('"Relation Name":"contact_list"');

          const projectPlan = await explainSumPlan({ ...base, projectId });
          expect(projectPlan).toContain('"CTE Name":"candidate_txs"');
          expect(projectPlan).not.toContain(
            '"Relation Name":"soko_bot_schedule"',
          );
          expect(projectPlan).not.toContain('"Relation Name":"contact_list"');
          expect(projectPlan).not.toContain('"Relation Name":"coworker"');
        } finally {
          await db.creditConsumption.deleteMany({
            where: { id: projectBucketConsumptionId },
          });
          await db.creditBucket.deleteMany({
            where: { sourceTransactionId: { in: allTxIds } },
          });
          await prisma.seoAuditChatTurn.deleteMany({
            where: { id: { in: [seoTurnId, foreignSeoTurnId] } },
          });
          await prisma.seoAudit.deleteMany({
            where: { id: { in: [seoAuditId, foreignSeoAuditId] } },
          });
          await db.taskPaymentClaim.deleteMany({ where: { id: claimId } });
          await db.taskX402Payment.deleteMany({ where: { id: x402Id } });
          await db.job.deleteMany({ where: { id: jobId } });
          await db.taskEventCharge.deleteMany({
            where: {
              taskEventId: {
                in: [taskEventId, claimTaskEventId, x402TaskEventId],
              },
            },
          });
          await db.transaction.deleteMany({ where: { id: { in: allTxIds } } });
          await db.agent.deleteMany({ where: { id: agentId } });
          await db.agentPricing.deleteMany({ where: { id: pricingId } });
          await prisma.task.deleteMany({ where: { id: taskId } });
          await prisma.project.deleteMany({
            where: { id: { in: [projectId, otherProjectId] } },
          });
          await prisma.organization.deleteMany({
            where: { id: { in: [orgId, foreignOrgId] } },
          });
          await prisma.user.deleteMany({
            where: { id: { in: [userId, foreignUserId] } },
          });
        }
      },
      TIMEOUT,
    );

    it(
      "pins exact boundary cutoffs, large overdrawn bigint buckets, and tied overlapping active subscriptions on PostgreSQL",
      async () => {
        const scope = createNetworkScope("mainnet");
        const db = scope.networkDb;
        const fixedNow = new Date("2026-10-15T12:00:00.000Z");
        const created = new Date("2026-10-01T00:00:00.000Z");
        const periodStart = new Date("2026-10-01T00:00:00.000Z");
        const starterPeriodEnd = new Date("2026-10-16T12:00:00.000Z");
        const proPeriodEnd = new Date("2026-10-17T12:00:00.000Z");
        const tiedUpdatedAt = new Date("2026-10-14T12:00:00.000Z");

        const boundaryUserId = randomUUID();
        const overdrawnUserId = randomUUID();
        const overdrawnSubUserId = randomUUID();
        const tiedSubUserId = randomUUID();
        const tiedCanceledUserId = randomUUID();
        const subStarterId = randomUUID();
        const subProId = randomUUID();
        const overdrawnSubId = randomUUID();
        const [canceledLowId, canceledHighId] = [
          randomUUID(),
          randomUUID(),
        ].sort();
        const txIds = Array.from({ length: 10 }, () => randomUUID());
        const bucketIds = Array.from({ length: 6 }, () => randomUUID());

        try {
          await prisma.user.createMany({
            data: [
              {
                id: boundaryUserId,
                name: "Boundary User",
                email: `${boundaryUserId}@example.test`,
                emailVerified: true,
                createdAt: created,
                updatedAt: created,
              },
              {
                id: overdrawnUserId,
                name: "Overdrawn Bigint User",
                email: `${overdrawnUserId}@example.test`,
                emailVerified: true,
                createdAt: created,
                updatedAt: created,
              },
              {
                id: overdrawnSubUserId,
                name: "Overdrawn Sub Bigint User",
                email: `${overdrawnSubUserId}@example.test`,
                emailVerified: true,
                createdAt: created,
                updatedAt: created,
              },
              {
                id: tiedSubUserId,
                name: "Tied Sub User",
                email: `${tiedSubUserId}@example.test`,
                emailVerified: true,
                createdAt: created,
                updatedAt: created,
              },
              {
                id: tiedCanceledUserId,
                name: "Tied Canceled Sub User",
                email: `${tiedCanceledUserId}@example.test`,
                emailVerified: true,
                createdAt: created,
                updatedAt: created,
              },
            ],
          });
          await prisma.subscription.createMany({
            data: [
              {
                id: subStarterId,
                plan: "starter",
                referenceId: tiedSubUserId,
                stripeSubscriptionId: `sub_starter_${subStarterId}`,
                status: "active",
                periodStart,
                periodEnd: starterPeriodEnd,
                updatedAt: tiedUpdatedAt,
              },
              {
                id: subProId,
                plan: "pro",
                referenceId: tiedSubUserId,
                stripeSubscriptionId: `sub_pro_${subProId}`,
                status: "active",
                periodStart,
                periodEnd: proPeriodEnd,
                updatedAt: tiedUpdatedAt,
              },
              {
                id: overdrawnSubId,
                plan: "pro",
                referenceId: overdrawnSubUserId,
                stripeSubscriptionId: `sub_overdrawn_${overdrawnSubId}`,
                status: "active",
                periodStart,
                periodEnd: proPeriodEnd,
                updatedAt: tiedUpdatedAt,
              },
              {
                id: canceledLowId,
                plan: "starter",
                referenceId: tiedCanceledUserId,
                status: "canceled",
                periodStart,
                periodEnd: starterPeriodEnd,
                updatedAt: tiedUpdatedAt,
              },
              {
                id: canceledHighId,
                plan: "pro",
                referenceId: tiedCanceledUserId,
                status: "canceled",
                periodStart,
                periodEnd: starterPeriodEnd,
                updatedAt: tiedUpdatedAt,
              },
            ],
          });

          await db.transaction.createMany({
            data: [
              {
                id: txIds[0],
                userId: boundaryUserId,
                amount: 10n * CREDIT,
                createdAt: created,
              },
              {
                id: txIds[1],
                userId: boundaryUserId,
                amount: 15n * CREDIT,
                createdAt: created,
              },
              {
                id: txIds[2],
                userId: boundaryUserId,
                amount: 20n * CREDIT,
                createdAt: created,
              },
              {
                id: txIds[3],
                userId: overdrawnUserId,
                amount: 8_000_000_000_000_000_000n,
                createdAt: created,
              },
              {
                id: txIds[4],
                userId: overdrawnUserId,
                amount: -5_000_000_000_000_000_000n,
                createdAt: created,
              },
              {
                id: txIds[5],
                userId: overdrawnUserId,
                amount: -5_000_000_000_000_000_000n,
                createdAt: created,
              },
              {
                id: txIds[6],
                userId: tiedSubUserId,
                amount: 20n * CREDIT,
                createdAt: created,
              },
              {
                id: txIds[7],
                userId: overdrawnSubUserId,
                amount: 8_000_000_000_000_000_000n,
                createdAt: created,
              },
              {
                id: txIds[8],
                userId: overdrawnSubUserId,
                amount: -5_000_000_000_000_000_000n,
                createdAt: created,
              },
              {
                id: txIds[9],
                userId: overdrawnSubUserId,
                amount: -5_000_000_000_000_000_000n,
                createdAt: created,
              },
            ],
          });

          await db.creditBucket.createMany({
            data: [
              // Expires at exact `fixedNow`: strictly excluded (`expiresAt > now`).
              {
                id: bucketIds[0],
                userId: boundaryUserId,
                sourceTransactionId: txIds[0],
                amount: 10n * CREDIT,
                referenceType: CreditBucketReferenceType.STRIPE_TOPUP,
                createdAt: created,
                expiresAt: fixedNow,
              },
              // Activates at exact `fixedNow`: inclusively included (`activatesAt <= now`).
              {
                id: bucketIds[1],
                userId: boundaryUserId,
                sourceTransactionId: txIds[1],
                amount: 15n * CREDIT,
                referenceType: CreditBucketReferenceType.STRIPE_TOPUP,
                createdAt: created,
                activatesAt: fixedNow,
                expiresAt: null,
              },
              // Activates 1ms after `fixedNow`: excluded.
              {
                id: bucketIds[2],
                userId: boundaryUserId,
                sourceTransactionId: txIds[2],
                amount: 20n * CREDIT,
                referenceType: CreditBucketReferenceType.STRIPE_TOPUP,
                createdAt: created,
                activatesAt: new Date(fixedNow.getTime() + 1),
                expiresAt: null,
              },
              // Huge non-subscription bucket overdrawn by 2e18 (3e18 - 5e18). A total spent
              // past int64 max (the 8e18 - 10e18 case this used) cannot be written now: the
              // migration refuses it before any change and an insert fails with 22003
              // (consumed-cents.postgres.test.ts). Mainnet's largest total is 1.4e16.
              {
                id: bucketIds[3],
                userId: overdrawnUserId,
                sourceTransactionId: txIds[3],
                amount: 3_000_000_000_000_000_000n,
                referenceType: CreditBucketReferenceType.STRIPE_TOPUP,
                createdAt: created,
                expiresAt: null,
              },
              // Subscription grant expiring at the Pro period end for tied active subscriptions.
              {
                id: bucketIds[4],
                userId: tiedSubUserId,
                sourceTransactionId: txIds[6],
                amount: 20n * CREDIT,
                referenceType:
                  CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD,
                createdAt: created,
                expiresAt: proPeriodEnd,
              },
              // Huge current-period subscription bucket overdrawn by 2e18 for both the lifetime
              // and the period sums (see the bucket above).
              {
                id: bucketIds[5],
                userId: overdrawnSubUserId,
                sourceTransactionId: txIds[7],
                amount: 3_000_000_000_000_000_000n,
                referenceType:
                  CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD,
                createdAt: created,
                expiresAt: proPeriodEnd,
              },
            ],
          });

          await db.creditConsumption.createMany({
            data: [
              {
                id: randomUUID(),
                bucketId: bucketIds[3],
                transactionId: txIds[4],
                amount: 2_500_000_000_000_000_000n,
                createdAt: created,
              },
              {
                id: randomUUID(),
                bucketId: bucketIds[3],
                transactionId: txIds[5],
                amount: 2_500_000_000_000_000_000n,
                createdAt: created,
              },
              {
                id: randomUUID(),
                bucketId: bucketIds[5],
                transactionId: txIds[8],
                amount: 2_500_000_000_000_000_000n,
                createdAt: created,
              },
              {
                id: randomUUID(),
                bucketId: bucketIds[5],
                transactionId: txIds[9],
                amount: 2_500_000_000_000_000_000n,
                createdAt: created,
              },
            ],
          });

          const boundaryPayload = await buildCreditsPayload({
            userId: boundaryUserId,
            organizationId: null,
            referenceId: boundaryUserId,
            scope,
            now: fixedNow,
          });
          expect(boundaryPayload.spendable).toBe(15);
          expect(boundaryPayload.extra.credits).toEqual({
            total: 15,
            remaining: 15,
            used: 0,
          });
          expect(boundaryPayload.extra.buckets).toHaveLength(1);

          const overdrawnPayload = await buildCreditsPayload({
            userId: overdrawnUserId,
            organizationId: null,
            referenceId: overdrawnUserId,
            scope,
            now: fixedNow,
          });
          expect(overdrawnPayload.spendable).toBe(0);
          expect(overdrawnPayload.extra.buckets).toEqual([]);

          const [legacyOverdrawnSubCredits, overdrawnSubPayload] =
            await Promise.all([
              getCurrentSubscriptionCredits({
                subscription: { periodStart, periodEnd: proPeriodEnd },
                userId: overdrawnSubUserId,
                organizationId: null,
                scope,
                now: fixedNow,
              }),
              buildCreditsPayload({
                userId: overdrawnSubUserId,
                organizationId: null,
                referenceId: overdrawnSubUserId,
                scope,
                now: fixedNow,
              }),
            ]);
          expect(overdrawnSubPayload.spendable).toBe(0);
          expect(overdrawnSubPayload.subscription?.credits).toEqual(
            legacyOverdrawnSubCredits,
          );

          const [legacyActive, combinedSubs] = await Promise.all([
            subscriptionRepository.resolveActiveSubscriptionByReferenceId(
              tiedSubUserId,
              scope.sharedDb,
              fixedNow,
            ),
            subscriptionRepository.resolveActiveAndLatestSubscriptionByReferenceId(
              tiedSubUserId,
              scope.sharedDb,
              fixedNow,
            ),
          ]);
          expect(legacyActive?.id).toBe(subProId);
          expect(combinedSubs.active?.id).toBe(subProId);

          const [legacyCanceledLatest, combinedCanceledSubs] =
            await Promise.all([
              subscriptionRepository.getLatestSubscriptionByReferenceId(
                tiedCanceledUserId,
                scope.sharedDb,
              ),
              subscriptionRepository.resolveActiveAndLatestSubscriptionByReferenceId(
                tiedCanceledUserId,
                scope.sharedDb,
                fixedNow,
              ),
            ]);
          expect(legacyCanceledLatest?.id).toBe(canceledHighId);
          expect(combinedCanceledSubs.active).toBeNull();
          expect(combinedCanceledSubs.latest?.id).toBe(canceledHighId);

          const tiedPayload = await buildCreditsPayload({
            userId: tiedSubUserId,
            organizationId: null,
            referenceId: tiedSubUserId,
            scope,
            now: fixedNow,
          });
          expect(tiedPayload.subscription?.plan).toBe("pro");
          expect(tiedPayload.subscription?.credits).toEqual({
            total: 20,
            used: 0,
            remaining: 20,
          });
        } finally {
          await db.creditConsumption.deleteMany({
            where: { bucketId: { in: bucketIds } },
          });
          await db.creditBucket.deleteMany({
            where: { id: { in: bucketIds } },
          });
          await db.transaction.deleteMany({ where: { id: { in: txIds } } });
          await prisma.subscription.deleteMany({
            where: {
              id: {
                in: [
                  subStarterId,
                  subProId,
                  overdrawnSubId,
                  canceledLowId,
                  canceledHighId,
                ],
              },
            },
          });
          await prisma.user.deleteMany({
            where: {
              id: {
                in: [
                  boundaryUserId,
                  overdrawnUserId,
                  overdrawnSubUserId,
                  tiedSubUserId,
                  tiedCanceledUserId,
                ],
              },
            },
          });
        }
      },
      TIMEOUT,
    );
  },
);
