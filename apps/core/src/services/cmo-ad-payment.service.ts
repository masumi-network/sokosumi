import * as Sentry from "@sentry/node";
import type { Prisma } from "@sokosumi/database";
import { z } from "zod";
import {
  createPolarAdCheckout,
  getPolarCheckout,
  getPolarOrder,
  getPolarProduct,
  type PolarWebhookEvent,
} from "@/clients/polar.client";
import { isFirstPartyAppUrl } from "@/config/cors-allow-origin";
import { getEnv } from "@/config/env";
import { badRequest, conflict, serviceUnavailable } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import {
  adBudgetForUnits,
  cmoProductMetadataSchema,
  maxAdBudgetCents,
} from "./cmo-catalog.service";
import { setManagedMonthlyCap } from "./cmo-managed-campaign.service";
import { readBudget, stopManagedSpend } from "./cmo-managed-spend.service";

type Order = Extract<PolarWebhookEvent, { type: "order.paid" }>["data"];
const kind = "ad-credits";

function returnUrlWith(value: string, outcome: string) {
  const url = new URL(value);
  url.searchParams.set("adPayment", outcome);
  return url.toString();
}

/** The owner and managed account have been checked under the project lock. */
export async function createAdCheckout(input: {
  projectId: string;
  userId: string;
  requestId: string;
  amountCents: number;
  returnUrl: string;
}) {
  const productId = getEnv().CMO_AD_POLAR_PRODUCT_ID;
  if (!productId)
    throw serviceUnavailable("One-time marketing payments are not set up.");
  const { amountCents, projectId, userId, requestId: id } = input;
  if (
    !isFirstPartyAppUrl(input.returnUrl) ||
    !z.uuid().safeParse(id).success ||
    !Number.isSafeInteger(amountCents) ||
    amountCents < 100 ||
    amountCents > 99_999_999
  )
    throw badRequest("Check the amount and checkout details.");
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: {
      workspace: { select: { organizationId: true } },
      managedAds: { select: { refillSubscriptionId: true } },
      polarSubscriptions: {
        where: { endedAt: null, status: "past_due", interval: "month" },
        select: { polarSubscriptionId: true },
        take: 1,
      },
    },
  });
  const organizationId = project?.workspace.organizationId;
  if (!organizationId)
    throw conflict("The project's billing organization is missing.");
  if (
    project?.managedAds?.refillSubscriptionId &&
    project.polarSubscriptions[0]?.polarSubscriptionId ===
      project.managedAds.refillSubscriptionId
  )
    throw conflict("Resolve your overdue monthly invoice before adding money.");
  const row = await prisma.cmoAdPayment.upsert({
    where: { id },
    create: { id, projectId, userId, amountCents },
    update: {},
  });
  if (
    row.projectId !== projectId ||
    row.userId !== userId ||
    row.amountCents !== amountCents ||
    row.paidAt ||
    row.reversedAt ||
    row.polarOrderId
  )
    throw conflict("This payment request has already been used.");
  const product = await getPolarProduct(productId);
  if (
    product.id !== productId ||
    product.is_archived ||
    product.is_recurring ||
    product.metadata.kind !== kind
  )
    throw serviceUnavailable(
      "Check the Polar product for one-time marketing payments.",
    );
  // Only checkout needs the billing address lookup and its Stripe client.
  const { polarCustomerFor } = await import("./cmo-checkout.service");
  const customer = await polarCustomerFor(organizationId, userId);
  const session = row.checkoutId
    ? await getPolarCheckout(row.checkoutId)
    : await createPolarAdCheckout({
        productId,
        amountCents,
        ...customer,
        metadata: { kind, projectId, organizationId, userId, adPaymentId: id },
        returnUrl: returnUrlWith(input.returnUrl, "success"),
        backUrl: returnUrlWith(input.returnUrl, "cancelled"),
      });
  if (
    session.status !== "open" ||
    !session.url.startsWith("https://") ||
    session.currency !== "usd" ||
    session.amount !== amountCents ||
    session.discount_amount !== 0 ||
    session.customer_id !== customer.customerId ||
    session.product_id !== productId ||
    session.metadata.adPaymentId !== id ||
    !session.id ||
    (row.checkoutId && session.id !== row.checkoutId)
  )
    throw conflict(
      "This checkout is unavailable. Check your marketing balance before trying again.",
    );
  if (!row.checkoutId) {
    const bound = await prisma.cmoAdPayment.updateMany({
      where: { id, checkoutId: null, paidAt: null, reversedAt: null },
      data: { checkoutId: session.id },
    });
    // Never expose an unbound second checkout if the project lock expired.
    if (!bound.count) throw conflict("Checkout changed. Try again.");
  }
  return session.url;
}

export function isAdPurchase(order: Order) {
  return (
    order.metadata?.kind === kind ||
    order.product?.metadata?.kind === kind ||
    Boolean(
      order.billing_reason === "purchase" &&
        order.product_id &&
        order.product_id === getEnv().CMO_AD_POLAR_PRODUCT_ID,
    )
  );
}

function settled(order: Order) {
  return (
    order.status === "paid" &&
    order.paid === true &&
    order.currency === "usd" &&
    order.subtotal_amount === order.net_amount + order.discount_amount &&
    order.discount_amount >= 0 &&
    order.total_amount === order.net_amount + order.tax_amount &&
    order.refunded_amount === 0 &&
    order.refunded_tax_amount === 0 &&
    order.product?.id === order.product_id &&
    order.customer_id === order.customer.id
  );
}

function rejected(order: Order) {
  Sentry.captureMessage("Polar ad payment needs manual review", {
    level: "error",
    extra: { polarOrderId: order.id },
  });
}

/** Only an authenticated Polar order can release extra ad credits. */
export async function grantAdPurchase(order: Order, at: Date) {
  if (
    !order.checkout_id ||
    !order.product_id ||
    order.product_id !== getEnv().CMO_AD_POLAR_PRODUCT_ID ||
    order.product?.metadata.kind !== kind ||
    order.billing_reason !== "purchase" ||
    order.subscription_id !== null ||
    order.metadata.kind !== kind ||
    order.discount_id
  )
    return rejected(order);
  const row = await prisma.cmoAdPayment.findUnique({
    where: { checkoutId: order.checkout_id },
  });
  const org = order.customer.external_id;
  if (
    !row ||
    !org ||
    row.id !== order.metadata.adPaymentId ||
    row.projectId !== order.metadata.projectId ||
    row.userId !== order.metadata.userId ||
    org !== order.metadata.organizationId ||
    !settled(order) ||
    order.net_amount !== row.amountCents ||
    order.discount_amount !== 0 ||
    (row.polarOrderId && row.polarOrderId !== order.id) ||
    !(await prisma.project.findFirst({
      where: { id: row.projectId, workspace: { organizationId: org } },
      select: { id: true },
    }))
  )
    return rejected(order);
  await prisma.cmoAdPayment.updateMany({
    where: {
      id: row.id,
      checkoutId: order.checkout_id,
      paidAt: null,
      reversedAt: null,
      polarOrderId: null,
    },
    data: { paidAt: at, polarOrderId: order.id },
  });
  await refreshPendingRefill(row.projectId);
}

// A one-time payment or reversal can arrive between the last sync and renewal.
// Retry on redelivery even when the ledger mutation already succeeded.
async function refreshPendingRefill(projectId: string) {
  const account = await prisma.cmoManagedAds.findUnique({
    where: { projectId },
    select: { refillSubscriptionId: true },
  });
  if (!account?.refillSubscriptionId) return;
  const active = await prisma.polarSubscription.findFirst({
    where: {
      projectId,
      polarSubscriptionId: account.refillSubscriptionId,
      endedAt: null,
      status: "active",
      cancelAtPeriodEnd: false,
    },
    select: { id: true },
  });
  if (!active) return;
  const { reconcileAdRefill } = await import("./cmo-ad-renewal.service");
  await reconcileAdRefill(projectId, new Date());
}

/** Read the product actually invoiced. A pending plan change is never a payment. */
export function monthlyAdGrant(order: Order, organizationId: string) {
  if (order.product?.metadata?.kind !== "ad-plan") return null;
  // Never reinterpret an older dollar-unit receipt as a cent-priced refill.
  const unitCents = Number(order.product.metadata.refillUnitCents ?? 100);
  // The signed invoice remains authoritative after a product leaves the sales catalog.
  const product = cmoProductMetadataSchema.parse(order.product.metadata);
  if (product.kind !== "ad-plan") return null;
  // Polar sends null units on cycle orders. A late invoice can include a
  // subscription already in a different period, so use only its billed line.
  let units = order.units;
  if (units === null && order.billing_reason === "subscription_cycle") {
    const lines = order.items?.filter((item) => !item.proration);
    const line = lines?.length === 1 ? lines[0] : undefined;
    if (
      line?.product_price_id &&
      line.start_timestamp &&
      line.end_timestamp &&
      Date.parse(line.start_timestamp) < Date.parse(line.end_timestamp)
    ) {
      units = 1 + (line.amount - product.basePriceCents) / unitCents;
    }
  }
  const amountCents = adBudgetForUnits(units, unitCents);
  // A fixed-to-unit conversion can also settle a prior period's proration lines.
  const proration = (order.items ?? []).reduce(
    (sum, item) => sum + (item.proration ? item.amount : 0),
    0,
  );
  const userId = order.subscription?.metadata?.userId ?? order.metadata.userId;
  if (
    amountCents === null ||
    amountCents > maxAdBudgetCents ||
    !order.subscription ||
    order.subscription.id !== order.subscription_id ||
    order.subscription.customer_id !== order.customer_id ||
    order.subscription.recurring_interval !== "month" ||
    typeof userId !== "string" ||
    !userId ||
    order.customer.external_id !== organizationId ||
    !settled(order) ||
    order.net_amount < amountCents ||
    order.subtotal_amount - proration !== product.basePriceCents + amountCents
  ) {
    rejected(order);
    // Never commit only the plan half. A corrected delivery must be able to grant both.
    throw new Error("Polar could not confirm the paid monthly ad budget");
  }
  return {
    amountCents,
    polarOrderId: order.id,
    userId,
    // Checkout metadata follows the subscription even when a cycle arrives first.
    legacyDollar:
      unitCents === 100 &&
      order.product.metadata.refillUnitCents == null &&
      order.subscription.metadata?.marketingRefill !== "true" &&
      order.metadata.marketingRefill !== "true",
    refillSubscriptionId: order.subscription.id,
    initial: order.billing_reason === "subscription_create",
  };
}

/** Runs in the plan grant transaction, after Polar's refund fence and subscription lock. */
export async function recordMonthlyAdGrant(
  tx: Prisma.TransactionClient,
  grant: NonNullable<Awaited<ReturnType<typeof monthlyAdGrant>>>,
  projectId: string,
  periodStart: Date,
  paidAt: Date,
) {
  const { refillSubscriptionId, initial, legacyDollar, ...receipt } = grant;
  const where = { projectId };
  const account = await tx.cmoManagedAds.upsert({
    where,
    create: { projectId, monthlyCapCents: grant.amountCents },
    update: {},
  });
  if (receipt.amountCents > 0) {
    await tx.cmoAdPayment.create({
      data: { ...receipt, projectId, periodStart, paidAt },
    });
  }
  // A late renewal still pays for credits, but cannot undo a later budget choice.
  if (account.targetPeriodStart && account.targetPeriodStart >= periodStart)
    return;
  const same = account.refillSubscriptionId === refillSubscriptionId;
  // A legacy subscription with no saved refill authorization still buys a fixed budget.
  if (legacyDollar && !same) {
    if (!receipt.amountCents) return;
    const latest = await tx.cmoAdPayment.findFirst({
      where: {
        projectId,
        periodStart: { not: null },
        polarOrderId: { not: receipt.polarOrderId },
      },
      orderBy: { periodStart: "desc" },
    });
    if (
      !account.refillSubscriptionId &&
      (!latest?.periodStart || latest.periodStart < periodStart) &&
      latest?.amountCents !== receipt.amountCents &&
      account.monthlyCapCents !== receipt.amountCents
    )
      await tx.cmoManagedAds.update({
        where,
        data: { monthlyCapCents: receipt.amountCents },
      });
    return;
  }
  // Only the first purchase authorizes a target. A later invoice is just a refill,
  // including when the existing balance covers the entire target.
  const target = initial
    ? receipt.amountCents
    : same
      ? (account.nextTargetCents ?? 0)
      : 0;
  await tx.cmoManagedAds.update({
    where,
    data: {
      refillSubscriptionId,
      currentTargetCents: target,
      nextTargetCents: target,
      targetPeriodStart: periodStart,
      refillCheckAt: new Date(),
      ...(target && (initial || target !== account.currentTargetCents)
        ? { monthlyCapCents: target }
        : {}),
    },
  });
}

/** A lower funded limit must reach running campaigns too. Redelivery retries provider failures. */
export async function enforceMonthlyAdLimit(projectId: string) {
  const { withAdLock } = await import("./cmo-ads.service");
  await withAdLock(projectId, async () => {
    const account = await prisma.cmoManagedAds.findUnique({
      where: { projectId },
    });
    if (!account?.platformAdAccountId || !account.monthlyCapCents) return;
    const { remote } = await readBudget(account);
    if (
      remote.monthlyCapCents === null ||
      remote.monthlyCapCents > account.monthlyCapCents
    ) {
      await stopManagedSpend(projectId);
      await setManagedMonthlyCap(
        account.platformAdAccountId,
        account.monthlyCapCents,
      );
    }
  });
}

/** Reversals can arrive first. Retry the stop on every delivery, including after a timeout. */
export async function reverseAdOrder(order: Order, at: Date) {
  const extra = isAdPurchase(order);
  if (extra && order.checkout_id) {
    await prisma.cmoAdPayment.updateMany({
      where: { checkoutId: order.checkout_id, polarOrderId: null },
      data: { polarOrderId: order.id, reversedAt: at },
    });
  }
  const row = await prisma.cmoAdPayment.findUnique({
    where: { polarOrderId: order.id },
  });
  if (!row) return;
  await prisma.cmoAdPayment.updateMany({
    where: { id: row.id, reversedAt: null },
    data: { reversedAt: at },
  });
  await Promise.all([
    stopManagedSpend(row.projectId),
    refreshPendingRefill(row.projectId),
  ]);
}

export async function disputeAdOrder(orderId: string, at: Date) {
  const linked = await prisma.cmoAdPayment.findUnique({
    where: { polarOrderId: orderId },
  });
  if (linked) {
    await prisma.cmoAdPayment.updateMany({
      where: { id: linked.id, reversedAt: null },
      data: { reversedAt: at },
    });
    await Promise.all([
      stopManagedSpend(linked.projectId),
      refreshPendingRefill(linked.projectId),
    ]);
    return;
  }
  const order = await getPolarOrder(orderId);
  if (order.id !== orderId) throw new Error("Polar dispute order mismatch");
  if (!isAdPurchase(order) && order.product?.metadata?.kind !== "ad-plan")
    return;
  if (!isAdPurchase(order)) {
    await prisma.polarOrder.upsert({
      where: { polarOrderId: order.id },
      create: { polarOrderId: order.id, refundedAt: at },
      update: { refundedAt: at },
    });
  }
  await reverseAdOrder(order, at);
}
