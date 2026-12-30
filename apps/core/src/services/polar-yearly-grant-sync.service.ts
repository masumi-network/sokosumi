import * as Sentry from "@sentry/node";
import { CreditBucketReferenceType } from "@sokosumi/database";
import { getNextMonthlyPeriodEnd } from "@sokosumi/database/helpers";
import { convertCreditsToCents } from "@sokosumi/utils";

import { listPaidPolarSubscriptionOrders } from "@/clients/polar.client";
import {
  createNetworkScope,
  type MainnetScope,
  sharedTxAsNetworkDb,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { emitCoreError } from "@/lib/evlog";
import {
  cmoProductMetadataSchema,
  getCmoCatalog,
} from "@/services/cmo-catalog.service";
import { grantPolarCredits } from "@/services/polar-credit-grant.service";

/**
 * A yearly CMO plan is paid once a year and granted month by month (ADR 0068).
 * The paid order grants month 0; this job grants months 1 to 11.
 */

/** The last month a yearly order pays for. */
const LAST_MONTH_INDEX = 11;

export interface PolarYearlyGrantSyncResult {
  errors: number;
  granted: number;
  stoppedEarly: boolean;
}

/** The month of the paid year that `now` falls in, when it starts and ends. */
export function monthOfPaidYear(
  periodStart: Date,
  now: Date,
): { expiresAt: Date; index: number; startsAt: Date } {
  let index = 0;
  let startsAt = periodStart;
  let expiresAt = getNextMonthlyPeriodEnd(periodStart, periodStart);
  while (expiresAt <= now && index < LAST_MONTH_INDEX) {
    index += 1;
    startsAt = expiresAt;
    expiresAt = getNextMonthlyPeriodEnd(expiresAt, periodStart);
  }
  return { expiresAt, index, startsAt };
}

/**
 * The started months of a paid year after month 0 (which came with the paid
 * order), each with its bucket key and expiry. A missed month is granted
 * late, never already expired.
 */
function startedMonths(
  periodStart: Date,
  paidOrderId: string,
  now: Date,
): { expiresAt: Date; referenceId: string }[] {
  const lateExpiry = getNextMonthlyPeriodEnd(now, now);
  const current = monthOfPaidYear(periodStart, now);
  const months = [];
  let expiresAt = getNextMonthlyPeriodEnd(periodStart, periodStart);
  for (let index = 1; index <= current.index; index += 1) {
    expiresAt = getNextMonthlyPeriodEnd(expiresAt, periodStart);
    months.push({
      expiresAt: expiresAt > now ? expiresAt : lateExpiry,
      referenceId: `${paidOrderId}:${index}`,
    });
  }
  return months;
}

/**
 * The monthly credits the paid year still pays for, and the upgrade orders
 * they count; null when the paid order itself was returned. Polar keeps a
 * subscription on the upgraded product after it returned the upgrade's
 * payment, so only the year's orders tell: the paid order's credits, plus what
 * each upgrade not returned added, never more than the tier then in place.
 * Throws when the orders do not reach the plan's tier: the next run retries.
 */
async function paidMonthlyCredits(
  subscription: { polarSubscriptionId: string; paidOrderId: string },
  planCredits: number,
): Promise<{ credits: number; upgradeOrderIds: string[] } | null> {
  const orders = await listPaidPolarSubscriptionOrders(
    subscription.polarSubscriptionId,
  );
  const paidIndex = orders.findIndex(
    (order) => order.id === subscription.paidOrderId,
  );
  const [paidOrder, ...later] = paidIndex < 0 ? [] : orders.slice(paidIndex);
  if (!paidOrder) {
    throw new Error("Polar's orders for the paid year are incomplete");
  }
  const renewal = later.findIndex(
    (order) => order.billing_reason === "subscription_cycle",
  );
  const upgrades = later
    .slice(0, renewal < 0 ? undefined : renewal)
    .filter((order) => order.billing_reason === "subscription_update");
  // Core's record holds disputes, Polar's status a refund not delivered yet.
  const recorded = await prisma.polarOrder.findMany({
    where: {
      polarOrderId: { in: [paidOrder, ...upgrades].map((order) => order.id) },
      refundedAt: { not: null },
    },
    select: { polarOrderId: true },
  });
  const returned = new Set(recorded.map((order) => order.polarOrderId));
  for (const order of [paidOrder, ...upgrades]) {
    if (order.status !== "paid") returned.add(order.id);
  }
  if (returned.has(paidOrder.id)) return null;

  let tierCredits = creditsOfOrder(paidOrder);
  let paidCredits = tierCredits;
  for (const upgrade of upgrades) {
    const credits = creditsOfOrder(upgrade);
    if (!returned.has(upgrade.id)) {
      paidCredits += Math.max(0, credits - tierCredits);
    }
    // A downgrade at once ends what was paid above its tier.
    paidCredits = Math.min(paidCredits, credits);
    tierCredits = credits;
  }
  if (tierCredits < planCredits) {
    throw new Error("Polar's orders for the paid year are incomplete");
  }
  return {
    credits: Math.min(planCredits, paidCredits),
    upgradeOrderIds: upgrades
      .map((order) => order.id)
      .filter((id) => !returned.has(id)),
  };
}

function creditsOfOrder(order: {
  product: { metadata: Record<string, unknown> } | null;
}): number {
  return cmoProductMetadataSchema.parse(order.product?.metadata).credits;
}

/** Those of the months that no bucket holds yet. */
async function withoutBucket<Month extends { referenceId: string }>(
  scope: MainnetScope,
  months: Month[],
): Promise<Month[]> {
  if (months.length === 0) return [];
  const creditBucketDb =
    sharedTxAsNetworkDb(scope, scope.sharedDb) ?? scope.networkDb;
  const buckets = await creditBucketDb.creditBucket.findMany({
    where: {
      referenceType: CreditBucketReferenceType.POLAR_SUBSCRIPTION_MONTH,
      referenceId: { in: months.map((month) => month.referenceId) },
    },
    select: { referenceId: true },
  });
  const granted = new Set(buckets.map((bucket) => bucket.referenceId));
  return months.filter((month) => !granted.has(month.referenceId));
}

/**
 * Grants a yearly subscription's started months it lacks, at the tier it is
 * on now, less what a returned upgrade added. An upgrade calls it before it
 * changes the tier: a month that began on the old tier gets the old tier's
 * credits and the upgrade's order adds the prorated rest, where this job
 * would grant the whole month at the new tier. A month granted already ends
 * on the bucket's unique key.
 */
export async function grantStartedPolarYearlyMonths(
  subscription: {
    id: string;
    projectId: string;
    organizationId: string;
    polarSubscriptionId: string;
    currentPeriodStart: Date;
    lastPaidOrderId: string;
  },
  plan: { credits: number; name: string },
): Promise<void> {
  const paidOrderId = subscription.lastPaidOrderId;
  const scope = createNetworkScope("mainnet");
  const months = await withoutBucket(
    scope,
    startedMonths(subscription.currentPeriodStart, paidOrderId, new Date()),
  );
  if (months.length === 0) return;
  const paid = await paidMonthlyCredits(
    { polarSubscriptionId: subscription.polarSubscriptionId, paidOrderId },
    plan.credits,
  );
  if (!paid) return;
  for (const month of months) {
    const outcome = await grantPolarCredits({
      scope,
      amount: convertCreditsToCents(paid.credits),
      expiresAt: month.expiresAt,
      organizationId: subscription.organizationId,
      projectId: subscription.projectId,
      referenceId: month.referenceId,
      referenceNote: plan.name,
      referenceType: CreditBucketReferenceType.POLAR_SUBSCRIPTION_MONTH,
      subscription: {
        subscriptionRowId: subscription.id,
        paidOrderId,
        upgradeOrderIds: paid.upgradeOrderIds,
      },
    });
    // Before the upgrade is charged: once the tier changed, the job would
    // grant this month at the new one.
    if (outcome === "refunded") {
      throw new Error("A payment of the year was returned while it was read");
    }
  }
}

/**
 * Grants each active yearly CMO subscription every started month of its paid
 * year it does not have yet, so a month a run missed is granted by the next
 * (a subscriber never loses a paid month). A month whose own end has passed
 * expires one month from its grant instead. The grant rides on the bucket's
 * unique key (last paid order id and month index), so a repeated or raced
 * run ends there.
 */
export async function syncPolarYearlyGrants(
  shouldContinue: () => boolean,
): Promise<PolarYearlyGrantSyncResult> {
  const now = new Date();
  // Past due and ended subscriptions are not `active`; one with a scheduled
  // cancel is, until its paid year ends.
  const subscriptions = await prisma.polarSubscription.findMany({
    where: {
      interval: "year",
      status: "active",
      endedAt: null,
      lastPaidOrderId: { not: null },
      lastPaidOrderRefundedAt: null,
      currentPeriodEnd: { gt: now },
    },
    select: {
      id: true,
      projectId: true,
      organizationId: true,
      polarSubscriptionId: true,
      polarProductId: true,
      currentPeriodStart: true,
      lastPaidOrderId: true,
    },
  });
  const scope = createNetworkScope("mainnet");
  const missing = await withoutBucket(
    scope,
    subscriptions.flatMap((subscription) => {
      const { lastPaidOrderId: paidOrderId, projectId } = subscription;
      if (!paidOrderId || !projectId) return [];
      return startedMonths(
        subscription.currentPeriodStart,
        paidOrderId,
        now,
      ).map((month) => ({ ...subscription, ...month, paidOrderId, projectId }));
    }),
  );
  const result = { errors: 0, granted: 0, stoppedEarly: false };
  if (missing.length === 0) return result;

  const { plans } = await getCmoCatalog();
  const bySubscription = [
    ...Map.groupBy(missing, (grant) => grant.id).values(),
  ];
  // Each run starts at another subscription, so slow or failing ones do not
  // use up every run before the rest get their months.
  const start = Math.floor(Math.random() * bySubscription.length);
  for (const grants of [
    ...bySubscription.slice(start),
    ...bySubscription.slice(0, start),
  ]) {
    // Polar is asked once per subscription, whatever the months it lacks.
    let paid: Awaited<ReturnType<typeof paidMonthlyCredits>> | undefined;
    for (const grant of grants) {
      if (!shouldContinue()) {
        result.stoppedEarly = true;
        return result;
      }
      // The tier the subscription is on now: an upgrade leaves the paid order.
      const plan = plans.find(
        (plan) => plan.productId === grant.polarProductId,
      );
      if (!plan) {
        Sentry.captureMessage(
          "CMO yearly grant skipped: unknown plan product",
          {
            level: "error",
            tags: { error_type: "polar_yearly_grant_skipped" },
            extra: {
              subscriptionRowId: grant.id,
              polarProductId: grant.polarProductId,
            },
          },
        );
        result.errors += 1;
        break;
      }
      try {
        paid ??= await paidMonthlyCredits(grant, plan.credits);
        // The year's own payment was returned: its webhook ends the months.
        if (!paid) break;
        const granted = await grantPolarCredits({
          scope,
          amount: convertCreditsToCents(paid.credits),
          expiresAt: grant.expiresAt,
          organizationId: grant.organizationId,
          projectId: grant.projectId,
          referenceId: grant.referenceId,
          referenceNote: plan.name,
          referenceType: CreditBucketReferenceType.POLAR_SUBSCRIPTION_MONTH,
          subscription: {
            subscriptionRowId: grant.id,
            paidOrderId: grant.paidOrderId,
            upgradeOrderIds: paid.upgradeOrderIds,
          },
        });
        // Otherwise granted by a concurrent run, or the subscription ended
        // or a payment it counts was returned since it was read.
        if (granted === "granted") result.granted += 1;
      } catch (error) {
        result.errors += 1;
        // The polar-yearly-grants cron, after its response.
        emitCoreError(
          {
            operation: "polar_yearly_grant_sync",
            polarSubscription: { subscriptionRowId: grant.id },
            creditGrant: {
              referenceId: grant.referenceId,
              paidOrderId: grant.paidOrderId,
              projectId: grant.projectId,
              credits: plan.credits,
            },
          },
          {
            message:
              "Could not grant a CMO yearly subscription its month of credits",
            why: "Reading the year's orders at Polar failed, they do not add up to the plan, or writing the month's credit bucket failed",
            fix: "The next polar-yearly-grants sync grants the month again; a subscriber loses no paid month.",
            cause: error,
          },
        );
        // Without the orders no month of this subscription can be granted.
        if (!paid) break;
      }
    }
  }
  return result;
}
