import * as Sentry from "@sentry/node";
import { CreditBucketReferenceType, type Prisma } from "@sokosumi/database";
import {
  getCreditExpiryDate,
  resolveOrganizationBillingPlan,
  resolvePurchasedSeats,
} from "@sokosumi/database/helpers";
import {
  organizationRepository,
  subscriptionRepository,
  userRepository,
} from "@sokosumi/database/repositories";
import { convertCreditsToCents } from "@sokosumi/utils";
import type Stripe from "stripe";
import { stripeClient } from "@/clients/stripe.client";
import { getEnv } from "@/config/env";
import { notifyInvoicePaid } from "@/helpers/billing-notifications";
import {
  isPrismaRecordNotFoundError,
  requireWrittenRow,
} from "@/helpers/prisma";
import { isStripeResourceMissing } from "@/helpers/stripe-error";
import {
  findStripeInvoiceBucketIds,
  findStripeInvoiceGrant,
  grant,
  type StripeInvoiceGrant,
} from "@/lib/credits/grant";
import { sumWrittenOffCredits, writeOff } from "@/lib/credits/write-off";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import { getSubscriptionCatalog } from "@/services/subscription-catalog.service";
import { markOutOfCreditsTasksAsToppedUp } from "@/services/task-topup.service";

/**
 * Unknown `cus_` is not a silent 200: retrieve the Stripe Customer and try
 * metadata / email write-back (same owner fields as `customer.created`).
 * Permanent misses (deleted customer, no metadata, no email match) ack after
 * Sentry so Stripe stops retrying. Transient Stripe/DB failures still throw.
 */

const SUBSCRIPTION_METADATA_CREDIT_BILLING_REASONS = new Set([
  "subscription_create",
  "subscription_cycle",
]);
const SUBSCRIPTION_UPDATE_BILLING_REASON = "subscription_update";

interface InvoiceCreditGrant
  extends Pick<StripeInvoiceGrant, "entry" | "expiresAt" | "referenceType"> {
  credits: number;
}

interface SubscriptionLine {
  lineItem: Stripe.InvoiceLineItem;
  productId: string;
}

interface CreditScope {
  resolveDefaultQuantity: () => Promise<number>;
}

interface SubscriptionCreditTotals {
  maxSubscriptionPeriodEndUnix: number | null;
  paidOrCycleSubscriptionCredits: number;
}

interface AppliedSubscriptionCredits {
  subscriptionCredits: number;
  subscriptionCreditsExpiry: Date | null;
}

interface BuildInvoiceCreditGrantsParams {
  oneTimeTopUpExpiresAt: Date | null;
  oneTimeTopUpCredits: number;
  oneTimeTopUpReferenceType: CreditBucketReferenceType;
  skipOrganizationSubscriptionSplit: boolean;
  subscriptionCredits: number;
  subscriptionCreditsExpiry: Date | null;
}

function getTopUpCreditsFromInvoiceMetadata(
  invoice: Stripe.Invoice,
): number | null {
  const metadataCredits = invoice.metadata?.credits;
  if (!metadataCredits) {
    return null;
  }

  const credits = Number(metadataCredits);
  if (!Number.isInteger(credits) || credits <= 0) {
    return null;
  }

  return credits;
}

/**
 * Reads `ttl_days` from invoice metadata for credit grants.
 * - Missing, empty, invalid, negative, or zero → no expiry (`expiresAt` null).
 * - Positive integer → expiry after that many days from the invoice time.
 */
function getTopUpExpiryDaysFromInvoiceMetadata(
  invoice: Stripe.Invoice,
): number | null {
  const ttlDaysRaw = invoice.metadata?.ttl_days;
  if (ttlDaysRaw === undefined) {
    return null;
  }

  const normalizedTtlDays = ttlDaysRaw.trim();
  if (!normalizedTtlDays) {
    return null;
  }

  const ttlDays = Number(normalizedTtlDays);
  if (!Number.isInteger(ttlDays) || ttlDays <= 0) {
    return null;
  }

  return ttlDays;
}

function resolveInvoiceCreatedAt(invoice: Stripe.Invoice): Date {
  if (typeof invoice.created === "number" && Number.isFinite(invoice.created)) {
    return new Date(invoice.created * 1000);
  }

  return new Date();
}

function resolveTopUpGrantPolicy(invoice: Stripe.Invoice): {
  expiresAt: Date | null;
  referenceType: CreditBucketReferenceType;
} {
  // Honor an explicit `ttl_days` expiry whenever it is present, regardless of
  // the paid amount. Standard paid top-ups never set `ttl_days`, so they keep
  // their non-expiring behavior; admin-granted credits can opt into an expiry
  // even on non-zero invoices.
  const invoiceCreatedAt = resolveInvoiceCreatedAt(invoice);
  const topUpExpiryDays = getTopUpExpiryDaysFromInvoiceMetadata(invoice);
  const expiresAt =
    topUpExpiryDays === null
      ? null
      : getCreditExpiryDate(invoiceCreatedAt, topUpExpiryDays);

  return {
    expiresAt,
    referenceType:
      invoice.amount_paid > 0
        ? CreditBucketReferenceType.STRIPE_TOPUP
        : CreditBucketReferenceType.STRIPE_FREE,
  };
}

function getSubscriptionCreditExpiry(params: {
  invoiceId: string;
  maxPeriodEndUnix: number | null;
}): Date {
  if (params.maxPeriodEndUnix === null) {
    throw new Error(
      `Missing subscription period end for invoice ${params.invoiceId}`,
    );
  }

  return new Date(params.maxPeriodEndUnix * 1000);
}

function calculateProratedSubscriptionCredits(params: {
  invoiceId: string;
  lineAmount: number;
  monthlyAmount: number;
  planCredits: number;
  productId: string;
}): number {
  if (params.lineAmount === 0) {
    return 0;
  }

  if (params.monthlyAmount <= 0) {
    throw new Error(
      `Invalid monthly amount for subscription product ${params.productId} on invoice ${params.invoiceId}`,
    );
  }

  return Math.trunc(
    (params.lineAmount * params.planCredits) / params.monthlyAmount,
  );
}

/** Part of a month, charged or returned when the plan or its seats changed. */
function isProrationLine(lineItem: Stripe.InvoiceLineItem): boolean {
  const { parent } = lineItem;
  return (
    parent?.invoice_item_details?.proration === true ||
    parent?.subscription_item_details?.proration === true
  );
}

function shouldGrantSubscriptionCreditsForLine(params: {
  billingReason: Stripe.Invoice.BillingReason | null;
  invoiceTotal: number;
  lineAmount: number;
}): boolean {
  const { billingReason } = params;
  if (billingReason === null) {
    return false;
  }

  if (SUBSCRIPTION_METADATA_CREDIT_BILLING_REASONS.has(billingReason)) {
    return true;
  }

  if (billingReason !== SUBSCRIPTION_UPDATE_BILLING_REASON) {
    return false;
  }

  // The total and not amount_paid: seats paid from the customer balance were
  // still paid for, and amount_paid only counts what the card covered.
  return params.invoiceTotal > 0 && params.lineAmount !== 0;
}

async function calculateSubscriptionCreditTotals(params: {
  invoiceId: string;
  isSubscriptionUpdate: boolean;
  resolveDefaultQuantity: () => Promise<number>;
  subscriptionLines: SubscriptionLine[];
}): Promise<SubscriptionCreditTotals> {
  let paidOrCycleSubscriptionCredits = 0;
  let maxSubscriptionPeriodEndUnix: number | null = null;

  if (params.subscriptionLines.length === 0) {
    return {
      maxSubscriptionPeriodEndUnix,
      paidOrCycleSubscriptionCredits,
    };
  }

  const subscriptionCatalog = await getSubscriptionCatalog();
  const catalogPlans = [
    subscriptionCatalog.free,
    subscriptionCatalog.starter,
    subscriptionCatalog.standard,
    subscriptionCatalog.pro,
  ];
  const catalogByProductId = new Map(
    catalogPlans.map((plan) => [
      plan.productId,
      {
        credits: plan.credits,
        monthlyAmount: plan.monthlyAmount,
      },
    ]),
  );

  for (const { lineItem, productId } of params.subscriptionLines) {
    const catalogPlan = catalogByProductId.get(productId);
    if (!catalogPlan) {
      throw new Error(
        `No credits found in subscription catalog for product ${productId}`,
      );
    }

    const lineAmount = lineItem.amount ?? 0;

    if (params.isSubscriptionUpdate || isProrationLine(lineItem)) {
      paidOrCycleSubscriptionCredits += calculateProratedSubscriptionCredits({
        invoiceId: params.invoiceId,
        lineAmount,
        monthlyAmount: catalogPlan.monthlyAmount,
        planCredits: catalogPlan.credits,
        productId,
      });
    } else {
      let quantity = lineItem.quantity ?? 0;
      if (quantity <= 0) {
        quantity = await params.resolveDefaultQuantity();
      }

      if (quantity <= 0) {
        continue;
      }

      paidOrCycleSubscriptionCredits += catalogPlan.credits * quantity;
    }

    const periodEnd = lineItem.period?.end;
    if (typeof periodEnd === "number" && periodEnd > 0) {
      maxSubscriptionPeriodEndUnix = Math.max(
        periodEnd,
        maxSubscriptionPeriodEndUnix ?? 0,
      );
    }
  }

  return {
    maxSubscriptionPeriodEndUnix,
    paidOrCycleSubscriptionCredits,
  };
}

async function finalizeAppliedSubscriptionCredits(params: {
  invoiceId: string;
  totals: SubscriptionCreditTotals;
}): Promise<AppliedSubscriptionCredits> {
  const subscriptionCredits = Math.max(
    0,
    params.totals.paidOrCycleSubscriptionCredits,
  );

  const subscriptionCreditsExpiry =
    subscriptionCredits > 0
      ? getSubscriptionCreditExpiry({
          invoiceId: params.invoiceId,
          maxPeriodEndUnix: params.totals.maxSubscriptionPeriodEndUnix,
        })
      : null;

  return {
    subscriptionCredits,
    subscriptionCreditsExpiry,
  };
}

function buildInvoiceCreditGrants(
  params: BuildInvoiceCreditGrantsParams,
): InvoiceCreditGrant[] {
  const creditGrants: InvoiceCreditGrant[] = [];

  if (params.oneTimeTopUpCredits > 0) {
    creditGrants.push({
      entry: "topup",
      credits: params.oneTimeTopUpCredits,
      expiresAt: params.oneTimeTopUpExpiresAt,
      referenceType: params.oneTimeTopUpReferenceType,
    });
  }
  if (
    params.subscriptionCredits <= 0 ||
    params.skipOrganizationSubscriptionSplit
  ) {
    return creditGrants;
  }
  creditGrants.push({
    entry: "subscription",
    credits: params.subscriptionCredits,
    expiresAt: params.subscriptionCreditsExpiry,
    referenceType: CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD,
  });
  return creditGrants;
}

interface InvoiceCreditOwner {
  organizationId: string | null;
  userId: string | null;
}

function invoiceCreditOwner(
  organizationId: string | null,
  userId: string | null,
  invoiceId: string,
): StripeInvoiceGrant["owner"] {
  if (organizationId) return { organizationId };
  if (userId === null)
    throw new Error(`Missing user for personal invoice ${invoiceId}`);
  // The personal reference is validated before opening the grant transaction.
  if (!userId) throw new Error("userId is required");
  return { userId };
}

type PermanentUnknownInvoiceCustomerReason =
  | "customer_deleted"
  | "resource_missing"
  | "no_owner"
  | "email_linked_other_customer"
  | "owner_gone_p2025";

type InvoiceCreditOwnerResolveResult =
  | { kind: "resolved"; owner: InvoiceCreditOwner }
  | {
      kind: "permanent_miss";
      reason: PermanentUnknownInvoiceCustomerReason;
    };

async function writeBackUserStripeCustomerId(
  userId: string,
  stripeCustomerId: string,
): Promise<boolean> {
  try {
    requireWrittenRow(
      await prisma.user.update({
        where: { id: userId },
        data: { stripeCustomerId },
      }),
    );
    return true;
  } catch (error) {
    if (isPrismaRecordNotFoundError(error)) {
      return false;
    }
    throw error;
  }
}

async function writeBackOrganizationStripeCustomerId(
  organizationId: string,
  stripeCustomerId: string,
): Promise<boolean> {
  try {
    requireWrittenRow(
      await prisma.organization.update({
        where: { id: organizationId },
        data: { stripeCustomerId },
      }),
    );
    return true;
  } catch (error) {
    if (isPrismaRecordNotFoundError(error)) {
      return false;
    }
    throw error;
  }
}

async function retrieveStripeCustomerForInvoice(
  stripeCustomerId: string,
): Promise<
  | { kind: "customer"; customer: Stripe.Customer }
  | {
      kind: "permanent_miss";
      reason: Extract<
        PermanentUnknownInvoiceCustomerReason,
        "customer_deleted" | "resource_missing"
      >;
    }
> {
  try {
    const customer = await stripeClient.retrieveCustomer(stripeCustomerId);
    if (customer.deleted) {
      return { kind: "permanent_miss", reason: "customer_deleted" };
    }
    return { kind: "customer", customer };
  } catch (error) {
    // Missing/deleted on Stripe is permanent. Timeouts, 5xx, and rate limits
    // stay thrown so Stripe retries.
    if (isStripeResourceMissing(error)) {
      return { kind: "permanent_miss", reason: "resource_missing" };
    }
    throw error;
  }
}

async function resolveOwnerFromStripeCustomer(
  customer: Stripe.Customer,
): Promise<InvoiceCreditOwnerResolveResult> {
  const metadata = customer.metadata;
  if (metadata?.customerType === "user" && metadata.userId) {
    const written = await writeBackUserStripeCustomerId(
      metadata.userId,
      customer.id,
    );
    return written
      ? {
          kind: "resolved",
          owner: { organizationId: null, userId: metadata.userId },
        }
      : { kind: "permanent_miss", reason: "owner_gone_p2025" };
  }

  if (metadata?.customerType === "organization" && metadata.organizationId) {
    const written = await writeBackOrganizationStripeCustomerId(
      metadata.organizationId,
      customer.id,
    );
    return written
      ? {
          kind: "resolved",
          owner: { organizationId: metadata.organizationId, userId: null },
        }
      : { kind: "permanent_miss", reason: "owner_gone_p2025" };
  }

  const email = customer.email?.trim();
  if (!email) {
    return { kind: "permanent_miss", reason: "no_owner" };
  }

  const user = await prisma.user.findFirst({
    where: { email: { equals: email, mode: "insensitive" } },
    select: { id: true, stripeCustomerId: true },
  });
  if (!user) {
    return { kind: "permanent_miss", reason: "no_owner" };
  }
  if (user.stripeCustomerId && user.stripeCustomerId !== customer.id) {
    return { kind: "permanent_miss", reason: "email_linked_other_customer" };
  }
  if (!user.stripeCustomerId) {
    const written = await writeBackUserStripeCustomerId(user.id, customer.id);
    return written
      ? { kind: "resolved", owner: { organizationId: null, userId: user.id } }
      : { kind: "permanent_miss", reason: "owner_gone_p2025" };
  }

  return { kind: "resolved", owner: { organizationId: null, userId: user.id } };
}

async function resolveInvoiceCreditOwner(
  stripeCustomerId: string,
): Promise<InvoiceCreditOwnerResolveResult> {
  const user = await userRepository.getUserByStripeCustomerId(
    stripeCustomerId,
    prisma,
  );
  if (user) {
    return {
      kind: "resolved",
      owner: { organizationId: null, userId: user.id },
    };
  }

  const organization =
    await organizationRepository.getOrganizationByStripeCustomerId(
      stripeCustomerId,
      prisma,
    );
  if (organization) {
    return {
      kind: "resolved",
      owner: { organizationId: organization.id, userId: null },
    };
  }

  const retrieved = await retrieveStripeCustomerForInvoice(stripeCustomerId);
  if (retrieved.kind === "permanent_miss") {
    return retrieved;
  }

  return await resolveOwnerFromStripeCustomer(retrieved.customer);
}

function capturePermanentUnknownInvoiceCustomer(params: {
  invoiceId: string;
  reason: PermanentUnknownInvoiceCustomerReason;
  stripeCustomerId: string;
}): void {
  Sentry.captureException(
    new Error(
      `Stripe customer ${params.stripeCustomerId} is not linked to a user or organization for invoice ${params.invoiceId}`,
    ),
    {
      extra: {
        invoiceId: params.invoiceId,
        reason: params.reason,
        stripeCustomerId: params.stripeCustomerId,
      },
      tags: {
        context: "invoice_paid_unknown_customer",
        reason: params.reason,
        stripeEventType: "invoice.paid",
      },
    },
  );
}

/**
 * Serializes an invoice's grant with the return of its payment, until the
 * transaction ends. The grant reads the payment's state at Stripe under the
 * lock, and Stripe sends a return event only after that state changed. So a
 * return that gets the lock first shows in the grant's read, and one that gets
 * it second finds the committed credits.
 */
async function lockInvoiceCredits(
  tx: Prisma.TransactionClient,
  invoiceId: string,
): Promise<void> {
  const key = `stripe_invoice_credits:${invoiceId}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}::TEXT, 0))`;
}

/** The lock can wait for, and the grant holds it during, a read from Stripe. */
const INVOICE_LOCK_TIMEOUT_MS = 20_000;

/** Writes off what is left of the credits an invoice granted, once. */
async function takeBackInvoiceCredits(invoiceId: string): Promise<void> {
  const scope = createNetworkScope("mainnet");
  const bucketIds = await findStripeInvoiceBucketIds(scope, invoiceId);
  if (bucketIds.length === 0) return;
  // Serializable: of two deliveries at the same time one fails, then runs
  // again and finds nothing left.
  await serializableTransaction(
    (tx) => writeOff({ scope, tx, of: { bucketIds } }),
    "The returned payment raced another write to the same credits",
  );
}

/** A charge that a refund or dispute event names. */
interface StripeChargeRef {
  chargeId: string;
  /** Null for a payment made by a direct charge. */
  paymentIntentId: string | null;
}

async function findInvoiceIdsOfPayment({
  chargeId,
  paymentIntentId,
}: StripeChargeRef): Promise<string[]> {
  return paymentIntentId
    ? await stripeClient.getInvoiceIdsOfPaymentIntent(paymentIntentId)
    : await stripeClient.getInvoiceIdsOfCharge(chargeId);
}

/** The most credits returns ever took from what an invoice granted. */
export async function getCreditsTakenFromInvoice(
  invoiceId: string,
): Promise<number> {
  const scope = createNetworkScope("mainnet");
  return await sumWrittenOffCredits({
    scope,
    bucketIds: await findStripeInvoiceBucketIds(scope, invoiceId),
    since: new Date(0),
  });
}

/** The most credits taken since a moment from what a payment's invoices granted. */
export async function getCreditsTakenForPayment(
  payment: StripeChargeRef,
  since: Date,
): Promise<number> {
  const scope = createNetworkScope("mainnet");
  const invoiceIds = await findInvoiceIdsOfPayment(payment);
  const bucketIds = await Promise.all(
    invoiceIds.map((invoiceId) => findStripeInvoiceBucketIds(scope, invoiceId)),
  );
  return await sumWrittenOffCredits({
    scope,
    bucketIds: bucketIds.flat(),
    since,
  });
}

/**
 * A payment was refunded, in part too, or its dispute opened: what is left of
 * the credits its invoice granted is written off, spent credits stay spent.
 * One that arrives before `invoice.paid` finds no credits; that event then
 * reads the payment's state itself and grants nothing.
 */
export async function handlePaymentReturned(
  payment: StripeChargeRef,
): Promise<void> {
  const invoiceIds = await findInvoiceIdsOfPayment(payment);
  for (const invoiceId of invoiceIds) {
    // Only waits for a grant in flight. The write-off cannot run in here: its
    // Serializable snapshot would be older than what that grant commits.
    await prisma.$transaction((tx) => lockInvoiceCredits(tx, invoiceId), {
      timeout: INVOICE_LOCK_TIMEOUT_MS,
    });
    await takeBackInvoiceCredits(invoiceId);
  }
}

export async function isPaymentReturned(invoice: {
  id: string;
  amount_paid: number;
}): Promise<boolean> {
  return (
    invoice.amount_paid > 0 &&
    (await stripeClient.isInvoicePaymentReturned(invoice.id))
  );
}

export async function handleInvoicePaidEvent(
  invoice: Stripe.Invoice,
): Promise<void> {
  if (!invoice.id) {
    return;
  }
  const invoiceId = invoice.id;

  if (!invoice.customer) {
    return;
  }

  if (invoice.amount_paid === null) {
    return;
  }

  const stripeCustomerId =
    typeof invoice.customer === "string"
      ? invoice.customer
      : invoice.customer.id;

  const resolved = await resolveInvoiceCreditOwner(stripeCustomerId);
  if (resolved.kind === "permanent_miss") {
    capturePermanentUnknownInvoiceCustomer({
      invoiceId,
      reason: resolved.reason,
      stripeCustomerId,
    });
    return;
  }

  const userId = resolved.owner.userId;
  const organizationId = resolved.owner.organizationId;
  let purchasedSeats = 1;

  if (organizationId) {
    const subscription =
      await subscriptionRepository.resolveActiveSubscriptionByReferenceId(
        organizationId,
        prisma,
      );

    purchasedSeats = resolvePurchasedSeats(subscription?.seats);
  }

  const creditScope: CreditScope = organizationId
    ? {
        resolveDefaultQuantity: async () => purchasedSeats,
      }
    : {
        resolveDefaultQuantity: async () => 1,
      };

  const env = getEnv();
  const creditProductId = env.STRIPE_CREDIT_PRODUCT_ID;
  const subscriptionProductIds = new Set([
    env.STRIPE_STARTER_SUBSCRIPTION_PRODUCT_ID,
    env.STRIPE_STANDARD_SUBSCRIPTION_PRODUCT_ID,
    env.STRIPE_PRO_SUBSCRIPTION_PRODUCT_ID,
  ]);

  const lineItems = invoice.lines?.has_more
    ? await stripeClient.listInvoiceLines(invoiceId)
    : invoice.lines?.data;
  if (!lineItems || lineItems.length === 0) {
    return;
  }

  const billingReason = invoice.billing_reason;
  const topUpCreditsFromMetadata = getTopUpCreditsFromInvoiceMetadata(invoice);
  let oneTimeTopUpCredits = topUpCreditsFromMetadata ?? 0;
  const oneTimeTopUpGrantPolicy = resolveTopUpGrantPolicy(invoice);
  const subscriptionLines: SubscriptionLine[] = [];

  for (const lineItem of lineItems) {
    if (lineItem.pricing && typeof lineItem.pricing === "object") {
      const productId = lineItem.pricing.price_details?.product;
      if (!productId || typeof productId !== "string") {
        continue;
      }

      if (productId === creditProductId) {
        if (topUpCreditsFromMetadata === null) {
          oneTimeTopUpCredits += lineItem.quantity ?? 0;
        }
        continue;
      }

      const lineAmount = lineItem.amount ?? 0;
      if (
        !shouldGrantSubscriptionCreditsForLine({
          billingReason,
          invoiceTotal: invoice.total,
          lineAmount,
        })
      ) {
        continue;
      }

      if (subscriptionProductIds.has(productId)) {
        subscriptionLines.push({ lineItem, productId });
      }
    }
  }

  const isSubscriptionUpdate =
    billingReason === SUBSCRIPTION_UPDATE_BILLING_REASON;
  const subscriptionCreditTotals = await calculateSubscriptionCreditTotals({
    invoiceId,
    isSubscriptionUpdate,
    resolveDefaultQuantity: creditScope.resolveDefaultQuantity,
    subscriptionLines,
  });
  const { subscriptionCredits, subscriptionCreditsExpiry } =
    await finalizeAppliedSubscriptionCredits({
      invoiceId,
      totals: subscriptionCreditTotals,
    });

  let skipOrganizationSubscriptionSplit = false;
  // True once any grant for this invoice is known to exist, from this attempt
  // or an earlier one: a retry after a crash between the commit and the
  // notification must still settle the warnings the credits answer.
  let creditsLanded = false;
  if (subscriptionCredits > 0 && organizationId) {
    const billingPlan = await resolveOrganizationBillingPlan(
      organizationId,
      prisma,
    );
    if (
      billingPlan.mode === "enterprise_contract" &&
      billingPlan.isConsumable
    ) {
      skipOrganizationSubscriptionSplit = true;
    }
  }
  if (
    subscriptionCredits > 0 &&
    organizationId &&
    !skipOrganizationSubscriptionSplit
  ) {
    const existingOrganizationInvoiceSubscriptionBucket =
      await findStripeInvoiceGrant(
        createNetworkScope("mainnet"),
        { owner: { organizationId }, invoiceId, entry: "subscription" },
        CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD,
      );

    if (existingOrganizationInvoiceSubscriptionBucket) {
      skipOrganizationSubscriptionSplit = true;
      creditsLanded = true;
    }
  }

  const creditGrants = buildInvoiceCreditGrants({
    oneTimeTopUpExpiresAt: oneTimeTopUpGrantPolicy.expiresAt,
    oneTimeTopUpCredits,
    oneTimeTopUpReferenceType: oneTimeTopUpGrantPolicy.referenceType,
    skipOrganizationSubscriptionSplit,
    subscriptionCredits,
    subscriptionCreditsExpiry,
  });

  const wallet = { userId, organizationId };

  const paid = { id: invoiceId, amount_paid: invoice.amount_paid };

  if (creditGrants.length === 0) {
    if (creditsLanded && (await isPaymentReturned(paid))) {
      await takeBackInvoiceCredits(invoiceId);
      creditsLanded = false;
    }
    // Nothing to grant now, but a paid invoice still answers a failed payment.
    await notifyInvoicePaid(wallet, {
      invoiceId,
      topUpCredits: 0,
      creditsGranted: creditsLanded,
    });
    return;
  }

  const owner = invoiceCreditOwner(organizationId, userId, invoiceId);
  // Set on admin invoices when they are made (`createAdminInvoice`).
  const grantedByUserId = invoice.metadata?.granted_by_user_id;
  const scope = createNetworkScope("mainnet");
  let creditsGranted = false;

  let returned = false;

  await prisma.$transaction(
    async (tx) => {
      await lockInvoiceCredits(tx, invoiceId);
      // Before the grant: a returned payment never has credits to spend, and a
      // failed read grants nothing until Stripe delivers the event again.
      returned = await isPaymentReturned(paid);
      if (returned) return;

      for (const item of creditGrants) {
        const receipt = await grant({
          kind: "stripe_invoice",
          scope,
          tx,
          owner,
          invoiceId,
          entry: item.entry,
          expiresAt: item.expiresAt,
          referenceType: item.referenceType,
          ...(item.entry === "topup" && { grantedByUserId }),
          // A replay reads its existing reference without converting the amount.
          get cents() {
            return convertCreditsToCents(item.credits);
          },
          wakeTasks: false,
        });
        if (receipt.outcome === "granted") creditsGranted = true;
        creditsLanded = true;
      }

      if (creditsGranted) {
        await markOutOfCreditsTasksAsToppedUp({
          userId,
          organizationId,
          tx,
        });
      }
    },
    { timeout: INVOICE_LOCK_TIMEOUT_MS },
  );

  // An earlier delivery can have granted before the payment was returned.
  if (returned) await takeBackInvoiceCredits(invoiceId);

  // After the commit, because the receipt publishes over realtime and a
  // grant that rolled back must not be announced.
  await notifyInvoicePaid(wallet, {
    invoiceId,
    topUpCredits: returned ? 0 : oneTimeTopUpCredits,
    creditsGranted: creditsLanded && !returned,
  });
}
