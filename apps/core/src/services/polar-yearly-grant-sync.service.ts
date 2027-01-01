import { CreditBucketReferenceType } from "@sokosumi/database";
import { getNextMonthlyPeriodEnd } from "@sokosumi/database/helpers";
import { convertCreditsToCents } from "@sokosumi/utils";

import {
  createNetworkScope,
  sharedTxAsNetworkDb,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { emitCoreError } from "@/lib/evlog";
import { grantPolarCredits } from "@/services/polar-credit-grant.service";

/**
 * A yearly CMO plan is paid once a year and granted month by month (ADR 0068).
 * Each paid order grants its own credits: the year's order the plan's, an
 * upgrade's order what it adds. The payment grants the month it falls in; this
 * job grants the later ones, and reads neither the current tier nor another
 * order, so the order Polar delivers its events in does not matter.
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

/** One year earlier. */
export function yearBefore(date: Date): Date {
  const before = new Date(date);
  before.setUTCFullYear(before.getUTCFullYear() - 1);
  return before;
}

/**
 * The started months of a paid year that begin after the order was paid (its
 * payment granted the month it fell in), each with its bucket key and expiry.
 * A missed month is granted late, never already expired.
 */
export function startedMonths(
  order: { paidFrom: Date; polarOrderId: string; yearStartsAt: Date },
  now: Date,
): { expiresAt: Date; referenceId: string }[] {
  const { paidFrom, polarOrderId, yearStartsAt } = order;
  const lateExpiry = getNextMonthlyPeriodEnd(now, now);
  const current = monthOfPaidYear(yearStartsAt, now);
  const months = [];
  let startsAt = yearStartsAt;
  for (let index = 1; index <= current.index; index += 1) {
    startsAt = getNextMonthlyPeriodEnd(startsAt, yearStartsAt);
    if (startsAt <= paidFrom) continue;
    const expiresAt = getNextMonthlyPeriodEnd(startsAt, yearStartsAt);
    months.push({
      expiresAt: expiresAt > now ? expiresAt : lateExpiry,
      referenceId: `${polarOrderId}:${index}`,
    });
  }
  return months;
}

/**
 * Grants each paid yearly order of an active subscription every started month
 * it does not have yet, so a month a run missed is granted by the next (a
 * subscriber never loses a paid month). A month whose own end has passed
 * expires one month from its grant instead. The grant rides on the bucket's
 * unique key (order id and month index), so a repeated or raced run ends
 * there.
 */
export async function syncPolarYearlyGrants(
  shouldContinue: () => boolean,
): Promise<PolarYearlyGrantSyncResult> {
  const now = new Date();
  const result = { errors: 0, granted: 0, stoppedEarly: false };
  // Past due and ended subscriptions are not `active`; one with a scheduled
  // cancel is, until its paid year ends.
  const subscriptions = await prisma.polarSubscription.findMany({
    where: {
      interval: "year",
      status: "active",
      endedAt: null,
      currentPeriodEnd: { gt: now },
    },
    select: {
      id: true,
      projectId: true,
      organizationId: true,
      polarSubscriptionId: true,
    },
  });
  if (subscriptions.length === 0) return result;
  const bySubscription = new Map(
    subscriptions.map((row) => [row.polarSubscriptionId, row]),
  );
  const orders = await prisma.polarOrder.findMany({
    where: {
      polarSubscriptionId: { in: [...bySubscription.keys()] },
      refundedAt: null,
      monthlyCredits: { gt: 0 },
      // The year before too: its renewal can arrive before its last months
      // are granted.
      yearStartsAt: { gt: yearBefore(yearBefore(now)) },
    },
    orderBy: { polarOrderId: "asc" },
  });
  const due = orders.flatMap((order) => {
    const { monthlyCredits, paidFrom, polarOrderId, yearStartsAt } = order;
    const subscription = bySubscription.get(order.polarSubscriptionId ?? "");
    const projectId = subscription?.projectId;
    if (!projectId || !monthlyCredits || !paidFrom || !yearStartsAt) return [];
    return startedMonths({ paidFrom, polarOrderId, yearStartsAt }, now).map(
      (month) => ({
        ...month,
        credits: monthlyCredits,
        note: order.productName ?? "",
        organizationId: subscription.organizationId,
        polarOrderId,
        projectId,
        subscriptionRowId: subscription.id,
      }),
    );
  });
  if (due.length === 0) return result;

  const referenceType = CreditBucketReferenceType.POLAR_SUBSCRIPTION_MONTH;
  const scope = createNetworkScope("mainnet");
  const creditBucketDb =
    sharedTxAsNetworkDb(scope, scope.sharedDb) ?? scope.networkDb;
  const granted = new Set(
    (
      await creditBucketDb.creditBucket.findMany({
        where: {
          referenceType,
          referenceId: { in: due.map((grant) => grant.referenceId) },
        },
        select: { referenceId: true },
      })
    ).map((bucket) => bucket.referenceId),
  );

  for (const grant of due) {
    if (granted.has(grant.referenceId)) continue;
    if (!shouldContinue()) {
      result.stoppedEarly = true;
      break;
    }
    try {
      const outcome = await grantPolarCredits({
        scope,
        amount: convertCreditsToCents(grant.credits),
        expiresAt: grant.expiresAt,
        organizationId: grant.organizationId,
        projectId: grant.projectId,
        referenceId: grant.referenceId,
        referenceNote: grant.note,
        referenceType,
        subscription: { subscriptionRowId: grant.subscriptionRowId },
      });
      // Otherwise granted by a concurrent run, or the subscription ended
      // or the order was refunded since it was read.
      if (outcome === "granted") result.granted += 1;
    } catch (error) {
      result.errors += 1;
      // The polar-yearly-grants cron, after its response.
      emitCoreError(
        {
          operation: "polar_yearly_grant_sync",
          polarSubscription: { subscriptionRowId: grant.subscriptionRowId },
          creditGrant: {
            referenceId: grant.referenceId,
            paidOrderId: grant.polarOrderId,
            projectId: grant.projectId,
            credits: grant.credits,
          },
        },
        {
          message:
            "Could not grant a CMO yearly subscription its month of credits",
          why: "Writing the month's credit bucket failed",
          fix: "The next polar-yearly-grants sync grants the month again; a subscriber loses no paid month.",
          cause: error,
        },
      );
    }
  }
  return result;
}
