import { PolarClientError } from "@polar-sh/sdk";
import {
  createPolar,
  errors,
  type models,
  webhooks,
} from "@polar-sh/sdk/2026-10";
import { err, ok, type Result } from "neverthrow";

import { getEnv } from "@/config/env";
import { serviceUnavailable } from "@/helpers/error";

/**
 * Core's one door to Polar (ADR 0068): nothing else imports `@polar-sh/sdk`,
 * and tests replace this module instead of the SDK.
 */

export type PolarProduct = models.Product;
export type PolarSubscription = models.Subscription;
export type PolarWebhookEvent = webhooks.WebhookPayload;
export type PolarWebhookError =
  | "not_configured"
  | "invalid_signature"
  | "unsupported_event";

interface PolarConfig {
  accessToken: string;
  environment: "sandbox" | "production";
  webhookSecret: string;
}

function getPolarConfig(): PolarConfig | null {
  const env = getEnv();
  if (
    !env.POLAR_ACCESS_TOKEN ||
    !env.POLAR_WEBHOOK_SECRET ||
    !env.POLAR_ENVIRONMENT
  ) {
    return null;
  }
  return {
    accessToken: env.POLAR_ACCESS_TOKEN,
    environment: env.POLAR_ENVIRONMENT,
    webhookSecret: env.POLAR_WEBHOOK_SECRET,
  };
}

/** The SDK client, or a 503 when this deployment has no Polar settings. */
function requirePolar() {
  const config = getPolarConfig();
  if (!config) throw serviceUnavailable("Polar is not configured");
  return createPolar({
    accessToken: config.accessToken,
    environment: config.environment,
  });
}

/** Every product of the Polar organization that is not archived. */
export async function listPolarProducts(): Promise<PolarProduct[]> {
  const products: PolarProduct[] = [];
  for await (const product of requirePolar().products.iterList({
    is_archived: false,
    limit: 100,
  })) {
    products.push(product);
  }
  return products;
}

/** The Polar customer with this external id, or null when Polar has none. */
async function findPolarCustomerId(
  polar: ReturnType<typeof requirePolar>,
  externalId: string,
): Promise<string | null> {
  try {
    return (await polar.customers.getExternal(externalId)).id;
  } catch (error) {
    if (error instanceof errors.ResourceNotFound) return null;
    throw error;
  }
}

/**
 * The organization's Polar customer: its external id is the organization's
 * id. The first checkout creates it as a team customer without an email
 * (Polar refuses two customers with one email, and organizations may share
 * one), an organization owner as its owner member. `resolveOwnerEmail` runs
 * only when Polar has no customer yet, right before the create, so an owner who
 * left during the lookup is not picked.
 *
 * shortcut: the owner is set once, so Polar's receipts keep going to them
 * after they leave the organization; move the owner when that bites.
 */
export async function ensurePolarOrganizationCustomer(input: {
  organizationId: string;
  name: string;
  resolveOwnerEmail: () => Promise<string>;
}): Promise<string> {
  const polar = requirePolar();
  const existing = await findPolarCustomerId(polar, input.organizationId);
  if (existing) return existing;
  const ownerEmail = await input.resolveOwnerEmail();
  try {
    const created = await polar.customers.create({
      type: "team",
      external_id: input.organizationId,
      name: input.name,
      owner: { email: ownerEmail },
    });
    return created.id;
  } catch (error) {
    // A concurrent first checkout created it: Polar keeps external ids unique.
    const raced = await findPolarCustomerId(polar, input.organizationId);
    if (raced) return raced;
    throw error;
  }
}

export type PolarBillingAddress = models.AddressInput;

/**
 * Sets a Polar customer's name and, when there are any, its billing address
 * and tax ID; a null leaves what Polar has. Polar's checkout opens on them.
 * The tax ID goes last on its own: Polar validates it and refuses the whole
 * request for an ID it does not accept, which would lose the address too.
 * A new address clears the old tax ID first when one replaces it: Polar checks
 * the stored ID against the new country and refuses a German VAT ID in the US.
 */
export async function updatePolarCustomerBilling(
  customerId: string,
  billing: {
    name: string;
    billingAddress: PolarBillingAddress | null;
    taxId: string | null;
  },
): Promise<void> {
  const polar = requirePolar();
  await polar.customers.update(customerId, {
    name: billing.name,
    ...(billing.billingAddress && {
      billing_address: billing.billingAddress,
      ...(billing.taxId && { tax_id: null }),
    }),
  });
  if (billing.taxId) {
    await polar.customers.update(customerId, { tax_id: billing.taxId });
  }
}

export interface PolarCheckoutInput {
  units?: number;
  /** Copied by Polar to the order (and the subscription) of this checkout. */
  metadata: Record<string, string>;
  /** The organization's Polar customer (`ensurePolarOrganizationCustomer`). */
  customerId: string;
  /** Prefilled in the checkout: the payer's own email. */
  customerEmail: string;
  /** The person picks one in the checkout; the first is preselected. */
  productIds: string[];
  /** Where the person lands after paying (Polar's `success_url`). */
  returnUrl: string;
  /** Where Polar's back link leads without paying (its `return_url`). */
  backUrl: string;
  /**
   * Whether the person may enter a Polar discount code. Each discount names
   * the products it applies to in Polar; only plan checkouts take codes.
   */
  allowDiscountCodes: boolean;
  /** Optional Polar discount ID pre-applied on checkout (e.g. VIP 1 month free). */
  discountId?: string | undefined;
  /** Optional free trial period on checkout (e.g. +1 free month on VIP yearly plans). */
  trialInterval?: "day" | "week" | "month" | "year" | undefined;
  trialIntervalCount?: number | undefined;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Starts a hosted checkout (trial off unless explicitly requested); returns its URL. */
export async function createPolarCheckout(
  input: PolarCheckoutInput,
): Promise<string> {
  return (await startHostedCheckout(input)).url;
}

/** One product, one server-set USD price. The receipt is bound to the returned checkout. */
export async function createPolarAdCheckout(input: {
  productId: string;
  amountCents: number;
  customerId: string;
  customerEmail: string;
  metadata: Record<string, string>;
  returnUrl: string;
  backUrl: string;
}) {
  const { productId, amountCents, ...checkout } = input;
  return startHostedCheckout(
    {
      ...checkout,
      productIds: [productId],
      allowDiscountCodes: false,
    },
    {
      [productId]: [
        {
          amount_type: "fixed",
          price_currency: "usd",
          price_amount: amountCents,
          tax_behavior: "exclusive",
        },
      ],
    },
  );
}

export async function getPolarCheckout(id: string) {
  return requirePolar().checkouts.get(id);
}

export async function getPolarProduct(id: string) {
  return requirePolar().products.get(id);
}

export async function getPolarSubscription(id: string) {
  return requirePolar().subscriptions.get(id);
}

export async function changePolarAdUnits(id: string, units: number) {
  return requirePolar().subscriptions.update(id, {
    units,
    proration_behavior: "next_period",
  });
}

/** Polar requires immediate conversion to a unit product. Its single initial unit costs exactly the unchanged plan price. */
export async function convertPolarAdPlan(id: string, productId: string) {
  return requirePolar().subscriptions.update(id, {
    product_id: productId,
    proration_behavior: "prorate",
  });
}

export async function getPolarOrder(id: string) {
  return requirePolar().orders.get(id);
}

/**
 * A dispute as it is now, or null when this deployment's token may not read
 * disputes: the caller then goes by its event and says so, so a missing scope
 * never stops a take-back.
 */
export async function getPolarDispute(id: string) {
  try {
    return await requirePolar().disputes.get(id);
  } catch (error) {
    if (error instanceof PolarClientError && error.statusCode === 403) {
      return null;
    }
    throw error;
  }
}

async function startHostedCheckout(
  input: PolarCheckoutInput,
  prices?: models.CheckoutCreate["prices"],
) {
  const polar = requirePolar();
  const discount = input.discountId?.trim();
  const isUuid = Boolean(discount && UUID_PATTERN.test(discount));
  const hasTrial = Boolean(
    input.trialInterval &&
      input.trialIntervalCount &&
      input.trialIntervalCount > 0,
  );
  const checkout = await polar.checkouts.create({
    products: input.productIds,
    ...(input.units && {
      units: input.units,
      min_units: input.units,
      max_units: input.units,
      currency: "usd" as const,
    }),
    ...(prices && { prices, currency: "usd" as const }),
    customer_id: input.customerId,
    customer_email: input.customerEmail,
    metadata: input.metadata,
    success_url: input.returnUrl,
    return_url: input.backUrl,
    allow_discount_codes: input.allowDiscountCodes,
    ...(isUuid && discount ? { discount_id: discount } : {}),
    allow_trial: hasTrial,
    ...(hasTrial
      ? {
          trial_interval: input.trialInterval,
          trial_interval_count: input.trialIntervalCount,
        }
      : {}),
  });
  if (discount && !isUuid && checkout.client_secret) {
    try {
      await polar.checkouts.clientUpdate(checkout.client_secret, {
        discount_code: discount,
      });
    } catch {
      // Keep checkout working if the coupon is capped, expired, or ineligible for this product.
    }
  }
  return checkout;
}

/**
 * Ends a subscription at Polar now: no further charge, no refund, and it
 * cannot be undone. One that Polar already ended counts as done.
 */
export async function revokePolarSubscription(
  polarSubscriptionId: string,
): Promise<void> {
  try {
    await requirePolar().subscriptions.revoke(polarSubscriptionId);
  } catch (error) {
    if (error instanceof errors.AlreadyCanceledSubscription) return;
    throw error;
  }
}

/** Why Polar left a subscription's plan as it was. */
export type PolarPlanChangeError = "payment_failed" | "not_changeable";

/**
 * Moves a subscription to another plan product. An upgrade (`upgradeFrom`
 * set) applies now and Polar invoices the prorated difference at once; the
 * old plan's monthly credits and prices and the new product go into the
 * subscription's metadata, where the paid `subscription_update` order's grant
 * reads them. It is refused when Polar holds another product than the old plan.
 * Without it the change waits for the next period as Polar's pending update.
 * Answers the subscription as Polar holds it now.
 */
export async function changePolarSubscriptionPlan(input: {
  polarSubscriptionId: string;
  productId: string;
  upgradeFrom?: { productId: string; credits: number };
}): Promise<Result<PolarSubscription, PolarPlanChangeError>> {
  const polar = requirePolar();
  try {
    if (!input.upgradeFrom) {
      return ok(
        await polar.subscriptions.update(input.polarSubscriptionId, {
          product_id: input.productId,
          proration_behavior: "next_period",
        }),
      );
    }
    // Polar replaces the metadata: keep what the checkout wrote.
    const { metadata, prices, product_id } = await polar.subscriptions.get(
      input.polarSubscriptionId,
    );
    if (product_id !== input.upgradeFrom.productId) {
      return err("not_changeable");
    }
    return ok(
      await polar.subscriptions.update(input.polarSubscriptionId, {
        product_id: input.productId,
        proration_behavior: "invoice",
        metadata: {
          ...metadata,
          upgradeFromCredits: input.upgradeFrom.credits,
          upgradeFromPriceIds: prices.map((price) => price.id).join(","),
          upgradeToProductId: input.productId,
        },
      }),
    );
  } catch (error) {
    return planChangeError(error);
  }
}

function planChangeError(error: unknown): Result<never, PolarPlanChangeError> {
  if (error instanceof errors.SubscriptionsUpdate402Error) {
    return err("payment_failed");
  }
  if (
    error instanceof errors.SubscriptionsUpdate403Error ||
    error instanceof errors.SubscriptionsUpdate409Error
  ) {
    return err("not_changeable");
  }
  throw error;
}

/**
 * Drops the subscription's scheduled change (a downgrade waiting for the next
 * period), so the current plan renews as it is. Answers the subscription
 * as Polar holds it now.
 */
export async function clearPolarPendingPlanChange(
  polarSubscriptionId: string,
): Promise<Result<PolarSubscription, PolarPlanChangeError>> {
  const polar = requirePolar();
  try {
    return ok(
      await polar.subscriptions.update(polarSubscriptionId, {
        pending_update: null,
      }),
    );
  } catch (error) {
    return planChangeError(error);
  }
}

/**
 * A customer portal link for the organization, Polar's customer: cancel,
 * payment method and invoices of every Cuso it pays for. Null when the
 * organization never paid at Polar.
 */
export async function createPolarCustomerPortalUrl(input: {
  organizationId: string;
  returnUrl: string;
}): Promise<string | null> {
  try {
    const session = await requirePolar().customerSessions.create({
      external_customer_id: input.organizationId,
      return_url: input.returnUrl,
    });
    return session.customer_portal_url;
  } catch (error) {
    // Polar does not know that external customer id (404 or 422).
    if (
      error instanceof PolarClientError &&
      (error.statusCode === 404 || error.statusCode === 422)
    ) {
      return null;
    }
    throw error;
  }
}

/**
 * Resolves a Polar discount UUID from either a UUID directly or a coupon code
 * string, then applies it to an active subscription so the next billing cycle
 * receives the free month discount. Returns false when Polar is not configured
 * or the discount cannot be resolved.
 */
export async function applyPolarSubscriptionFreeMonth(
  polarSubscriptionId: string,
  discountIdOrCode: string,
): Promise<boolean> {
  if (!getPolarConfig()) return false;
  // A free-month coupon would also discount a pending marketing refill.
  // Let the referral flow extend the period instead for combined products.
  const current = await getPolarSubscription(polarSubscriptionId);
  if (current.product.metadata.kind === "ad-plan") return false;
  const trimmed = discountIdOrCode.trim();
  if (!trimmed) return false;
  const polar = requirePolar();
  let resolvedId: string | null = UUID_PATTERN.test(trimmed) ? trimmed : null;
  if (!resolvedId) {
    for await (const candidate of polar.discounts.iterList({
      query: trimmed,
      limit: 20,
    })) {
      if (
        candidate.code &&
        candidate.code.toLowerCase() === trimmed.toLowerCase()
      ) {
        resolvedId = candidate.id;
        break;
      }
    }
  }
  if (!resolvedId) return false;
  await polar.subscriptions.update(polarSubscriptionId, {
    discount_id: resolvedId,
  });
  return true;
}

/**
 * Extends an active Polar subscription's current billing period end date so
 * the subscriber receives an extra free month before their next renewal.
 */
export async function extendPolarSubscriptionBillingPeriod(
  polarSubscriptionId: string,
  nextPeriodEnd: Date,
): Promise<boolean> {
  if (!getPolarConfig()) return false;
  await requirePolar().subscriptions.update(polarSubscriptionId, {
    current_billing_period_end: nextPeriodEnd.toISOString(),
  });
  return true;
}

/**
 * Checks a webhook's signature against the raw body and returns its event.
 * `unsupported_event` is a signed body this API version cannot read; it can
 * never succeed, so callers acknowledge it.
 */
export async function verifyPolarWebhook(
  rawBody: string,
  headers: Record<string, string>,
): Promise<Result<PolarWebhookEvent, PolarWebhookError>> {
  const config = getPolarConfig();
  if (!config) return err("not_configured");
  try {
    return ok(
      await webhooks.validateEvent(rawBody, headers, config.webhookSecret),
    );
  } catch (error) {
    if (error instanceof webhooks.PolarWebhookVerificationError) {
      return err("invalid_signature");
    }
    if (error instanceof webhooks.PolarWebhookError) {
      return err("unsupported_event");
    }
    throw error;
  }
}
