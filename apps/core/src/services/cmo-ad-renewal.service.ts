import {
  changePolarAdUnits,
  convertPolarAdPlan,
  getPolarSubscription,
  type PolarSubscription,
} from "@/clients/polar.client";
import prisma from "@/lib/db/prisma";
import {
  adBudgetForUnits,
  cmoProductMetadataSchema,
  getCmoCatalog,
  isRefillPrice,
  maxAdBudgetCents,
  monthlyAdBudgetSchema,
} from "./cmo-catalog.service";
import { CmoConflictError } from "./cmo-cuso.service";
import { readAdFunds } from "./cmo-managed-spend.service";
import { withPlanChangeClaim } from "./polar-plan-change.service";
import { recordPolarSubscriptionChange } from "./polar-subscription.service";

function amounts(
  live: PolarSubscription,
  planCents: number,
  unitCents: number,
) {
  const currentCents = adBudgetForUnits(live.units, unitCents);
  const nextCents = adBudgetForUnits(
    live.pending_update?.units ?? live.units,
    unitCents,
  );
  if (
    currentCents === null ||
    nextCents === null ||
    live.currency !== "usd" ||
    live.amount !== planCents + currentCents
  )
    throw new CmoConflictError(
      "Check your subscription amount with support before changing your marketing budget.",
    );
  return { currentCents, nextCents };
}

/** The authorized limits are independent of the amounts Polar collects after carryover. */
export async function adRenewal(projectId: string) {
  const sub = await prisma.polarSubscription.findFirst({
    where: { projectId, endedAt: null, interval: "month" },
    select: {
      polarProductId: true,
      pendingPolarProductId: true,
      status: true,
      cancelAtPeriodEnd: true,
      polarSubscriptionId: true,
      organizationId: true,
    },
  });
  if (!sub || sub.cancelAtPeriodEnd || sub.status !== "active") return;
  const { plans, adPlans = [] } = await getCmoCatalog();
  const base = plans.find(
    (p) =>
      p.productId === sub.polarProductId &&
      p.interval === "month" &&
      p.currency === "usd",
  );
  const combined = adPlans.find((p) =>
    base ? p.tier === base.tier : p.productId === sub.polarProductId,
  );
  if (base && !combined) return;
  const live = await getPolarSubscription(sub.polarSubscriptionId);
  if (
    live.id !== sub.polarSubscriptionId ||
    live.customer.external_id !== sub.organizationId ||
    live.product_id !== sub.polarProductId ||
    live.status !== "active" ||
    live.cancel_at_period_end ||
    (live.pending_update?.product_id ?? null) !== sub.pendingPolarProductId ||
    (sub.pendingPolarProductId &&
      (!combined ||
        base ||
        !adPlans.some(
          (plan) =>
            plan.productId === sub.pendingPolarProductId &&
            plan.refillUnitCents === combined.refillUnitCents,
        ))) ||
    live.recurring_interval !== "month" ||
    live.currency !== "usd"
  )
    return;
  // Existing subscriptions can still be billed after a variant leaves the catalog.
  const meta = cmoProductMetadataSchema.safeParse(live.product.metadata);
  if (!meta.success || meta.data.kind === "top-up") return;
  const ordinary = meta.data.kind === "plan";
  const unitCents =
    meta.data.kind === "ad-plan"
      ? (meta.data.refillUnitCents ?? 100)
      : combined?.refillUnitCents;
  if (!unitCents || (combined && combined.refillUnitCents !== unitCents))
    return;
  if (
    ordinary &&
    (!base ||
      !combined ||
      live.amount !== base.priceAmount ||
      live.units != null)
  )
    return;
  if (
    meta.data.kind === "ad-plan" &&
    (live.prices.length !== 1 ||
      !isRefillPrice(live.prices[0], meta.data.basePriceCents, unitCents))
  )
    return;
  const planCents =
    meta.data.kind === "ad-plan" ? meta.data.basePriceCents : live.amount;
  const account = await prisma.cmoManagedAds.findUnique({
    where: { projectId },
  });
  const tracked = !ordinary && account?.refillSubscriptionId === live.id;
  const invoice = ordinary
    ? { currentCents: 0, nextCents: 0 }
    : amounts(live, planCents, unitCents);
  // A fixed purchase or an unprocessed first invoice must never look plan-only.
  if (!tracked && (invoice.currentCents > 0 || invoice.nextCents > 0)) return;
  return {
    account,
    tracked,
    unitCents,
    invoice,
    live,
    convertTo: ordinary ? combined?.productId : undefined,
    view: {
      currentCents: tracked ? (account.currentTargetCents ?? 0) : 0,
      nextCents: tracked ? (account.nextTargetCents ?? 0) : 0,
      planCents,
      renewsAt: live.current_period_end,
      maxAdBudgetCents,
      roundsUpToDollar: unitCents === 100,
    },
  };
}

/** Runs after owner authorization. A scheduled charge never funds an ad. */
export async function scheduleAdRenewal(
  projectId: string,
  amountCents: number,
) {
  if (!monthlyAdBudgetSchema.safeParse(amountCents).success)
    throw new CmoConflictError(
      "Choose $0 or a whole dollar amount from $5 to $2,500.",
    );
  return withPlanChangeClaim(projectId, async () => {
    const info = await adRenewal(projectId);
    if (!info)
      throw new CmoConflictError(
        "Check your monthly plan and any pending plan change first.",
      );
    const { live, convertTo, view, account, tracked } = info;
    if (
      !account ||
      (tracked && !samePaidPeriod(info)) ||
      !Number.isFinite(Date.parse(view.renewsAt)) ||
      Date.parse(view.renewsAt) <= Date.now() + 120000
    )
      throw new CmoConflictError(
        "Your renewal is processing. Check again after payment.",
      );
    const finalHour = Date.parse(view.renewsAt) - Date.now() <= hour;
    if (view.nextCents === amountCents) {
      if (tracked && finalHour) await reconcileClaimedRefill(info, new Date());
      return view;
    }
    if (live.discount_id && amountCents > 0)
      throw new CmoConflictError(
        "Wait for your plan discount to end before increasing your monthly ad budget.",
      );
    const conflict = () =>
      new CmoConflictError(
        "Polar could not confirm the next budget. Refresh before trying again.",
      );
    // A fixed subscription must first change to its identical-price, zero-ad equivalent.
    // A failed second call leaves only the original plan fee on the subscription.
    if (convertTo) {
      const converted = await convertPolarAdPlan(live.id, convertTo);
      if (
        converted.id !== live.id ||
        converted.product_id !== convertTo ||
        converted.units !== 1 ||
        converted.prices.length !== 1 ||
        !isRefillPrice(converted.prices[0], view.planCents, info.unitCents) ||
        converted.currency !== "usd" ||
        converted.amount !== view.planCents ||
        converted.discount_id !== live.discount_id ||
        converted.current_period_end !== live.current_period_end ||
        converted.pending_update
      )
        throw conflict();
      await recordPolarSubscriptionChange(converted);
      info.live = converted;
    }
    // Clear the previous scheduled refill before replacing the authorization.
    // The sync calculates the exact amount near renewal, never the gross limit.
    if (!convertTo && info.invoice.nextCents > 0) {
      await setRefill(info, 0);
      info.invoice.nextCents = 0;
    }
    const saved = await prisma.cmoManagedAds.update({
      where: { projectId },
      data: {
        refillSubscriptionId: live.id,
        currentTargetCents: view.currentCents,
        targetPeriodStart: new Date(live.current_period_start),
        nextTargetCents: amountCents,
        refillCheckAt: new Date(),
      },
    });
    // A change made minutes before renewal cannot wait for the next cron tick.
    // Save the authorization first. A failed provider write remains due for retry.
    if (finalHour && amountCents > 0) {
      await reconcileClaimedRefill(
        { ...info, account: saved, view: { ...view, nextCents: amountCents } },
        new Date(),
      );
    }
    return { ...view, nextCents: amountCents };
  });
}

type Renewal = NonNullable<Awaited<ReturnType<typeof adRenewal>>>;

function samePaidPeriod({ account, live }: Renewal) {
  return (
    account?.targetPeriodStart?.getTime() ===
    Date.parse(live.current_period_start)
  );
}

async function setRefill(
  { live, view, invoice, unitCents }: Renewal,
  shortfall: number,
) {
  // Round the net shortfall only. The entire paid amount stays in the ledger.
  const units = Math.ceil(shortfall / unitCents);
  const cents = units * unitCents;
  if (invoice.nextCents === cents) return;
  const result = await changePolarAdUnits(live.id, 1 + units);
  const actual = amounts(result, view.planCents, unitCents);
  if (
    result.id !== live.id ||
    result.discount_id !== live.discount_id ||
    result.product_id !== live.product_id ||
    (result.pending_update?.product_id ?? null) !==
      (live.pending_update?.product_id ?? null) ||
    result.current_period_end !== live.current_period_end ||
    result.status !== "active" ||
    result.cancel_at_period_end ||
    actual.currentCents !== invoice.currentCents ||
    actual.nextCents !== cents
  )
    throw new CmoConflictError(
      "Polar could not confirm the next budget. Refresh before trying again.",
    );
  await recordPolarSubscriptionChange(result);
}

async function refillAmount(
  account: NonNullable<Renewal["account"]>,
  target: number,
) {
  if (target === 0) return 0;
  if (
    !Number.isSafeInteger(target) ||
    target < 0 ||
    target > maxAdBudgetCents ||
    target % 100 !== 0
  )
    throw new CmoConflictError(
      "Check the saved marketing budget before renewal.",
    );
  if (account.platformAdAccountId) {
    const { funding, paymentReversed } = await readAdFunds(account);
    // Holds and pending reservations are not purchases. Use the full remaining balance.
    return paymentReversed ? 0 : Math.max(0, target - funding.balanceCents);
  }
  // An owner can subscribe before enrollment. An unlinked project has no spend.
  const receipts = await prisma.cmoAdPayment.findMany({
    where: { projectId: account.projectId },
    select: { amountCents: true, paidAt: true, reversedAt: true },
  });
  if (receipts.some((p) => p.reversedAt)) return 0;
  const paid = receipts.reduce(
    (sum, p) => sum + (p.paidAt ? p.amountCents : 0),
    0,
  );
  return Math.max(0, target - paid);
}

const hour = 3600000;
export async function reconcileAdRefill(projectId: string, now: Date) {
  return withPlanChangeClaim(projectId, async () => {
    const info = await adRenewal(projectId);
    if (!info?.tracked) return false;
    return reconcileClaimedRefill(info, now);
  });
}

async function reconcileClaimedRefill(info: Renewal, now: Date) {
  const { account, view, live } = info;
  if (!account) return false;
  const end = Date.parse(view.renewsAt);
  const remaining = end - now.getTime();
  if (!Number.isFinite(remaining) || remaining <= 60000) return false;
  const due = remaining <= hour && samePaidPeriod(info) && !live.discount_id;
  let cents = 0;
  if (due) {
    try {
      cents = await refillAmount(account, view.nextCents);
    } catch (error) {
      await setRefill(info, 0);
      throw error;
    }
  }
  await setRefill(info, cents);
  // Check early that Polar won't repeat this invoice. Refresh the actual refill
  // in the last hour, including any one-time funding or late spend reported then.
  const check = due
    ? now.getTime() + 4 * 60000
    : Math.min(end - hour, now.getTime() + 24 * hour);
  await prisma.cmoManagedAds.updateMany({
    where: {
      projectId: account.projectId,
      refillSubscriptionId: live.id,
      targetPeriodStart: account.targetPeriodStart,
      nextTargetCents: view.nextCents,
      refillCheckAt: account.refillCheckAt,
    },
    data: { refillCheckAt: new Date(check) },
  });
  return true;
}
