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
  maxAdBudgetCents,
} from "./cmo-catalog.service";
import { CmoConflictError } from "./cmo-cuso.service";
import { withPlanChangeClaim } from "./polar-plan-change.service";
import { recordPolarSubscriptionChange } from "./polar-subscription.service";

function amounts(live: PolarSubscription, planCents: number) {
  const currentCents = adBudgetForUnits(live.units);
  const nextCents = adBudgetForUnits(live.pending_update?.units ?? live.units);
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

/** The amount Polar will collect, independent of this month's spend and carryover. */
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
  if (
    !sub ||
    sub.cancelAtPeriodEnd ||
    sub.status !== "active" ||
    sub.pendingPolarProductId
  )
    return;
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
    live.pending_update?.product_id ||
    live.recurring_interval !== "month" ||
    live.currency !== "usd"
  )
    return;
  // Existing subscriptions can still be billed after a variant leaves the catalog.
  const meta = cmoProductMetadataSchema.safeParse(live.product.metadata);
  if (!meta.success || meta.data.kind === "top-up") return;
  const ordinary = meta.data.kind === "plan";
  if (
    ordinary &&
    (!base ||
      !combined ||
      live.amount !== base.priceAmount ||
      live.units != null)
  )
    return;
  const planCents =
    meta.data.kind === "ad-plan" ? meta.data.basePriceCents : live.amount;
  return {
    live,
    convertTo: ordinary ? combined?.productId : undefined,
    view: {
      ...(ordinary
        ? { currentCents: 0, nextCents: 0 }
        : amounts(live, planCents)),
      planCents,
      renewsAt: live.current_period_end,
      maxAdBudgetCents,
    },
  };
}

/** Runs after owner authorization. A scheduled charge never funds an ad. */
export async function scheduleAdRenewal(
  projectId: string,
  amountCents: number,
) {
  if (
    !Number.isInteger(amountCents) ||
    amountCents < 0 ||
    amountCents > maxAdBudgetCents ||
    amountCents % 100 !== 0
  )
    throw new CmoConflictError(
      "Choose a whole dollar amount from $0 to $2,500.",
    );
  return withPlanChangeClaim(projectId, async () => {
    const info = await adRenewal(projectId);
    if (!info)
      throw new CmoConflictError(
        "Check your monthly plan and any pending plan change first.",
      );
    const { live, convertTo, view } = info;
    if (view.nextCents === amountCents) return view;
    if (live.discount_id && amountCents > view.currentCents)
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
        converted.currency !== "usd" ||
        converted.amount !== view.planCents ||
        converted.discount_id !== live.discount_id ||
        converted.current_period_end !== live.current_period_end ||
        converted.pending_update
      )
        throw conflict();
      await recordPolarSubscriptionChange(converted);
    }
    const result = await changePolarAdUnits(live.id, 1 + amountCents / 100);
    if (
      result.id !== live.id ||
      result.discount_id !== live.discount_id ||
      result.product_id !== (convertTo ?? live.product_id) ||
      result.pending_update?.product_id ||
      result.current_period_end !== live.current_period_end ||
      result.status !== "active" ||
      result.cancel_at_period_end
    )
      throw conflict();
    const actual = amounts(result, view.planCents);
    if (
      actual.currentCents !== view.currentCents ||
      actual.nextCents !== amountCents
    )
      throw conflict();
    await recordPolarSubscriptionChange(result);
    return {
      ...view,
      ...actual,
      renewsAt: result.pending_update?.applies_at ?? view.renewsAt,
    };
  });
}
