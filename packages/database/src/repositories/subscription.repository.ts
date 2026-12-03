import type { Prisma, Subscription } from "../generated/prisma/client.js";
import { ACTIVE_SUBSCRIPTION_STATUSES } from "../helpers/subscription.js";
import type { SharedDb } from "../types/shared-db.js";

function activeSubscriptionStatusWhere(): Prisma.SubscriptionWhereInput {
  return {
    status: {
      in: [...ACTIVE_SUBSCRIPTION_STATUSES],
    },
  };
}

/** `periodStart` unset or on/before `now` (excludes pre-created future periods). */
function subscriptionPeriodStartedAtOrBefore(
  now: Date,
): Prisma.SubscriptionWhereInput {
  return {
    OR: [{ periodStart: null }, { periodStart: { lte: now } }],
  };
}

function compareInPeriodActiveSubscriptions(
  left: Pick<Subscription, "id" | "periodEnd" | "updatedAt">,
  right: Pick<Subscription, "id" | "periodEnd" | "updatedAt">,
): number {
  const updatedDiff = right.updatedAt.getTime() - left.updatedAt.getTime();
  if (updatedDiff !== 0) {
    return updatedDiff;
  }
  const leftEnd = left.periodEnd?.getTime() ?? Number.NEGATIVE_INFINITY;
  const rightEnd = right.periodEnd?.getTime() ?? Number.NEGATIVE_INFINITY;
  if (rightEnd !== leftEnd) {
    return rightEnd - leftEnd;
  }
  if (left.id === right.id) {
    return 0;
  }
  return left.id < right.id ? 1 : -1;
}

/**
 * Active subscription whose billing period contains `now`
 * (`periodStart <= now < periodEnd`). Use when credits/UI must reflect the
 * period the customer is in, not a pre-created successor row. A Stripe-backed
 * row wins over a local free row in the same period.
 */
async function getCurrentInPeriodActiveSubscriptionByReferenceId(
  referenceId: string,
  tx: SharedDb,
  now: Date,
): Promise<Subscription | null> {
  const rows = await tx.subscription.findMany({
    where: {
      referenceId,
      ...activeSubscriptionStatusWhere(),
      periodStart: {
        lte: now,
      },
      periodEnd: {
        gt: now,
      },
    },
    orderBy: [
      { updatedAt: "desc" },
      { periodEnd: { sort: "desc", nulls: "last" } },
      { id: "desc" },
    ],
  });

  return rows.find((row) => row.stripeSubscriptionId) ?? rows[0] ?? null;
}

/**
 * Active subscription with the latest `periodEnd` among rows whose period has
 * started (`periodStart` null or `<= now`). Excludes pre-created successors
 * whose `periodStart` is still in the future.
 */
async function getLatestStartedActiveSubscriptionByReferenceId(
  referenceId: string,
  tx: SharedDb,
  now: Date,
): Promise<Subscription | null> {
  return await tx.subscription.findFirst({
    where: {
      referenceId,
      ...activeSubscriptionStatusWhere(),
      ...subscriptionPeriodStartedAtOrBefore(now),
    },
    orderBy: [
      { periodEnd: { sort: "desc", nulls: "last" } },
      { updatedAt: "desc" },
      { id: "desc" },
    ],
  });
}

function selectActiveAndLatestSubscription(
  rows: readonly Subscription[],
  now: Date,
): { active: Subscription | null; latest: Subscription | null } {
  const latest = rows[0] ?? null;
  const activeStatuses = new Set<string>(ACTIVE_SUBSCRIPTION_STATUSES);

  const inPeriodActive = rows
    .filter(
      (row) =>
        activeStatuses.has(row.status) &&
        row.periodStart !== null &&
        row.periodStart <= now &&
        row.periodEnd !== null &&
        row.periodEnd > now,
    )
    .toSorted(compareInPeriodActiveSubscriptions);

  const currentInPeriod =
    inPeriodActive.find((row) => row.stripeSubscriptionId) ??
    inPeriodActive[0] ??
    null;

  const latestStartedActive =
    rows.find(
      (row) =>
        activeStatuses.has(row.status) &&
        (row.periodStart === null || row.periodStart <= now),
    ) ?? null;

  return {
    active: currentInPeriod ?? latestStartedActive,
    latest,
  };
}

export const subscriptionRepository = {
  async getSubscriptionByStripeSubscriptionId(
    stripeSubscriptionId: string,
    tx: Prisma.TransactionClient,
  ): Promise<Subscription | null> {
    return await tx.subscription.findFirst({
      where: {
        stripeSubscriptionId,
      },
      orderBy: [{ updatedAt: "desc" }],
    });
  },

  async getLatestSubscriptionByReferenceId(
    referenceId: string,
    tx: SharedDb,
  ): Promise<Subscription | null> {
    return await tx.subscription.findFirst({
      where: {
        referenceId,
      },
      orderBy: [
        { periodEnd: { sort: "desc", nulls: "last" } },
        { updatedAt: "desc" },
      ],
    });
  },

  /**
   * Billing/credits resolution: current in-period row when one exists, otherwise
   * the latest started active row by `periodEnd` (ended periods, missing dates).
   */
  async resolveActiveSubscriptionByReferenceId(
    referenceId: string,
    tx: SharedDb,
    now: Date = new Date(),
  ): Promise<Subscription | null> {
    return (
      (await getCurrentInPeriodActiveSubscriptionByReferenceId(
        referenceId,
        tx,
        now,
      )) ??
      (await getLatestStartedActiveSubscriptionByReferenceId(
        referenceId,
        tx,
        now,
      ))
    );
  },

  async resolveActiveAndLatestSubscriptionByReferenceId(
    referenceId: string,
    tx: SharedDb,
    now: Date = new Date(),
  ): Promise<{ active: Subscription | null; latest: Subscription | null }> {
    const rows = await tx.subscription.findMany({
      where: {
        referenceId,
      },
      orderBy: [
        { periodEnd: { sort: "desc", nulls: "last" } },
        { updatedAt: "desc" },
        { id: "desc" },
      ],
    });

    return selectActiveAndLatestSubscription(rows, now);
  },
};
