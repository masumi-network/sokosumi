import { randomUUID } from "node:crypto";
import {
  CreditBucketReferenceType,
  EnterpriseContractStatus,
} from "@sokosumi/database";
import { resolveOrganizationBillingPlan } from "@sokosumi/database/helpers";
import {
  creditBucketRepository,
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
} from "./history";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");
const CREDIT = 10n ** 10n;
const TIMEOUT = 60_000;

async function referenceCreditsPayload(params: {
  userId: string | null;
  organizationId: string | null;
  referenceId: string;
  projectId?: string | null;
}): Promise<CreditsApiPayload> {
  const scope = createNetworkScope("mainnet");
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
  });
  const subscription = mapSubscription(
    latestSubscription
      ? { ...latestSubscription, credits: subscriptionCredits }
      : null,
  );
  const bucketRows =
    await creditBucketRepository.listAvailableBucketsWithBalances(
      scope.network,
      params.userId,
      params.organizationId,
      scope.sharedDb,
      projectScope,
    );
  const projectBucketRows =
    params.organizationId && !params.projectId
      ? await creditBucketRepository.listProjectBucketsWithBalances(
          scope.network,
          params.userId,
          params.organizationId,
          scope.sharedDb,
        )
      : [];
  const enterpriseBucketRows = params.organizationId
    ? await creditBucketRepository.listEnterprisePoolBucketsWithBalances(
        scope.network,
        params.userId,
        params.organizationId,
        scope.sharedDb,
      )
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
  if (params.organizationId) {
    const billingPlan = await resolveOrganizationBillingPlan(
      params.organizationId,
      scope.sharedDb,
    );
    if (billingPlan.mode === "enterprise_contract") {
      const summary = await getEnterpriseContractBillingSummary(
        scope,
        billingPlan,
        params.organizationId,
        scope.sharedDb,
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
      "matches legacy multi-query credit readers across personal, self-serve org, project, and enterprise wallets",
      async () => {
        const scope = createNetworkScope("mainnet");
        const db = scope.networkDb;
        const now = new Date();
        const periodStart = new Date(now.getTime() - 10 * 86_400_000);
        const periodEnd = new Date(now.getTime() + 20 * 86_400_000);
        const nextPeriodStart = new Date(now.getTime() + 20 * 86_400_000);
        const nextPeriodEnd = new Date(now.getTime() + 50 * 86_400_000);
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
        const contractId = randomUUID();
        const subIds = [randomUUID(), randomUUID(), randomUUID()];
        const txIds = Array.from({ length: 10 }, () => randomUUID());
        const bucketIds = Array.from({ length: 8 }, () => randomUUID());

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
            ],
          });
          await prisma.workspace.createMany({
            data: [
              { id: orgWorkspaceId, organizationId: orgId },
              { id: enterpriseWorkspaceId, organizationId: enterpriseOrgId },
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
          ];

          for (const scenario of scenarios) {
            const [expected, actual] = await Promise.all([
              referenceCreditsPayload(scenario),
              buildCreditsPayload({ ...scenario, scope }),
            ]);
            expect(actual).toEqual(expected);
          }
        } finally {
          await db.creditConsumption.deleteMany({
            where: { bucketId: { in: bucketIds } },
          });
          await db.creditBucket.deleteMany({
            where: { id: { in: bucketIds } },
          });
          await db.transaction.deleteMany({ where: { id: { in: txIds } } });
          await prisma.enterpriseContract.deleteMany({
            where: { id: contractId },
          });
          await prisma.subscription.deleteMany({
            where: { id: { in: subIds } },
          });
          await prisma.project.deleteMany({ where: { id: projectId } });
          await prisma.organization.deleteMany({
            where: { id: { in: [orgId, enterpriseOrgId] } },
          });
          await prisma.user.deleteMany({
            where: { id: { in: [userId, unseatedUserId] } },
          });
        }
      },
      TIMEOUT,
    );

    it(
      "matches ledger page sums across unfiltered, taskId (with split refunds), projectId, kinds, and search filters",
      async () => {
        const scope = createNetworkScope("mainnet");
        const db = scope.networkDb;
        const t0 = new Date("2026-10-10T10:00:00.000Z");
        const t1 = new Date("2026-10-11T10:00:00.000Z");
        const t2 = new Date("2026-10-12T10:00:00.000Z");

        const userId = randomUUID();
        const orgId = randomUUID();
        const workspaceId = randomUUID();
        const projectId = randomUUID();
        const otherProjectId = randomUUID();
        const taskId = randomUUID();
        const taskEventId = randomUUID();
        const agentId = randomUUID();
        const pricingId = randomUUID();
        const jobId = randomUUID();
        const refundBaseRef = `refund-${randomUUID()}`;
        const txTopUp = randomUUID();
        const txTaskCharge = randomUUID();
        const txJobCharge = randomUUID();
        const txJobRefund = randomUUID();
        const txJobRefundSplit = randomUUID();
        const txUnattributed = randomUUID();
        const allTxIds = [
          txTopUp,
          txTaskCharge,
          txJobCharge,
          txJobRefund,
          txJobRefundSplit,
          txUnattributed,
        ];

        try {
          await prisma.user.create({
            data: {
              id: userId,
              name: "Ledger Parity",
              email: `${userId}@example.test`,
              emailVerified: true,
              createdAt: t0,
              updatedAt: t0,
            },
          });
          await prisma.organization.create({
            data: {
              id: orgId,
              name: "Ledger Parity Org",
              slug: orgId,
              workspace: { create: { id: workspaceId } },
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
          await prisma.taskEvent.create({
            data: {
              id: taskEventId,
              taskId,
              comment: "Parity charge comment",
              network: "mainnet",
              createdAt: t1,
            },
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
                id: txUnattributed,
                organizationId: orgId,
                userId,
                amount: -3n * CREDIT,
                createdAt: t2,
                updatedAt: t2,
              },
            ],
          });
          await db.taskEventCharge.create({
            data: {
              taskEventId,
              network: "mainnet",
              transactionId: txTaskCharge,
            },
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
            ],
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

          // Verify split refund is included in taskId total: -4 -6 +2 +1 = -7 => 7 credits, 4 rows.
          expect(await sumTransactionHistory({ ...base, taskId })).toEqual({
            credits: 7,
            count: 4,
          });
        } finally {
          await db.creditBucket.deleteMany({
            where: { sourceTransactionId: { in: allTxIds } },
          });
          await db.job.deleteMany({ where: { id: jobId } });
          await db.taskEventCharge.deleteMany({ where: { taskEventId } });
          await db.transaction.deleteMany({ where: { id: { in: allTxIds } } });
          await db.agent.deleteMany({ where: { id: agentId } });
          await db.agentPricing.deleteMany({ where: { id: pricingId } });
          await prisma.task.deleteMany({ where: { id: taskId } });
          await prisma.project.deleteMany({
            where: { id: { in: [projectId, otherProjectId] } },
          });
          await prisma.organization.deleteMany({ where: { id: orgId } });
          await prisma.user.deleteMany({ where: { id: userId } });
        }
      },
      TIMEOUT,
    );
  },
);
