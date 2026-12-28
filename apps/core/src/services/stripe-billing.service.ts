import { resolveOrganizationBillingPlan } from "@sokosumi/database/helpers";
import { subscriptionRepository } from "@sokosumi/database/repositories";
import {
  type CreditTopUpLookupKey,
  STANDARD_CREDIT_TOPUP_TIERS,
} from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";
import type Stripe from "stripe";

import { stripeClient } from "@/clients/stripe.client";
import { badRequest, forbidden, notFound } from "@/helpers/error";
import { isStripeResourceMissing } from "@/helpers/stripe-error";
import prisma from "@/lib/db/prisma";
import { recordCoreError, recordCoreWarning } from "@/lib/evlog";
import { resolveZeroMarginTopUpLookupKey } from "@/lib/zero-margin-top-up";
import type { CreditTopUpPricing } from "@/schemas/billing.schema";
import {
  provisionOrganizationStripeCustomer,
  provisionUserStripeCustomer,
} from "@/services/stripe-customer-provision.service";

export class CouponNotFoundError extends Error {
  constructor(couponId: string) {
    super(`Coupon not found: ${couponId}`);
    this.name = "CouponNotFoundError";
  }
}

export class CouponTypeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CouponTypeError";
  }
}

interface PromotionCodeWithExpandedCoupon
  extends Omit<Stripe.PromotionCode, "promotion"> {
  promotion?: {
    coupon?: string | Stripe.Coupon;
  };
}

/**
 * Parses the credit grant encoded on a coupon for the client-facing
 * checkout/claim flows, throwing typed `CouponTypeError`s that the routes map
 * to 400/404. A sibling `getCreditsForCoupon` in `stripe.client.ts` throws
 * plain `Error`s for the internal webhook-replay invoice path — keep the two
 * validation rules in sync.
 */
function getCreditsForCoupon(coupon: Stripe.Coupon): number {
  if (!coupon.percent_off) {
    throw new CouponTypeError("Coupon must have percent_off");
  }

  const creditsRaw = coupon.metadata?.credits;
  if (!creditsRaw) {
    throw new CouponTypeError(
      "Coupon metadata must include credits as a positive integer",
    );
  }

  const credits = Number(creditsRaw);
  if (!Number.isFinite(credits) || !Number.isInteger(credits) || credits <= 0) {
    throw new CouponTypeError(
      "Coupon metadata credits must be a positive integer",
    );
  }
  return credits;
}

/**
 * Stripe's non-two-decimal currencies. Amounts arrive in the smallest unit:
 * zero-decimal ones are already whole units, three-decimal ones are thousandths.
 * https://docs.stripe.com/currencies#zero-decimal
 *
 * Special cases (https://docs.stripe.com/currencies#special-cases): UGX and ISK
 * are zero-decimal in practice but the API keeps them two-decimal (always
 * `00`), so they are divided by 100 and UGX is left out of this list despite
 * appearing on Stripe's zero-decimal list. HUF and TWD are zero-decimal only
 * for payouts; charges are two-decimal.
 */
const STRIPE_ZERO_DECIMAL_CURRENCIES = new Set([
  "bif",
  "clp",
  "djf",
  "gnf",
  "jpy",
  "kmf",
  "krw",
  "mga",
  "pyg",
  "rwf",
  "vnd",
  "vuv",
  "xaf",
  "xof",
  "xpf",
]);
const STRIPE_THREE_DECIMAL_CURRENCIES = new Set([
  "bhd",
  "jod",
  "kwd",
  "omr",
  "tnd",
]);

export function stripeAmountToMajorUnits(
  amount: number,
  currency: string,
): number {
  const code = currency.toLowerCase();
  if (STRIPE_ZERO_DECIMAL_CURRENCIES.has(code)) return amount;
  const exponent = STRIPE_THREE_DECIMAL_CURRENCIES.has(code) ? 3 : 2;
  return amount / 10 ** exponent;
}

/**
 * Revenue for analytics, in major units: total after discounts, excluding
 * tax and shipping. Null when Stripe did not report an amount or currency.
 */
function getCheckoutSessionNetValue(
  session: Stripe.Checkout.Session,
): number | null {
  if (session.amount_total === null || !session.currency) {
    return null;
  }
  const tax = session.total_details?.amount_tax ?? 0;
  const shipping = session.shipping_cost
    ? session.shipping_cost.amount_total - session.shipping_cost.amount_tax
    : 0;
  // Subtotal still includes inclusive tax. Total already accounts for discounts;
  // subtract all tax and only net shipping so shipping tax is not removed twice.
  return stripeAmountToMajorUnits(
    session.amount_total - tax - shipping,
    session.currency,
  );
}

function mapCheckoutSessionAnalytics(session: Stripe.Checkout.Session): {
  sessionId: string;
  currency: string | null;
  value: number | null;
  items: Array<{
    itemId: string;
    itemName: string;
    quantity: number | null;
  }>;
} {
  const lineItems = session.line_items?.data ?? [];
  const items = lineItems.flatMap((item) => {
    const product = item.price?.product;
    if (
      product &&
      typeof product === "object" &&
      "id" in product &&
      "name" in product &&
      typeof product.id === "string" &&
      typeof product.name === "string"
    ) {
      return [
        {
          itemId: product.id,
          itemName: product.name,
          quantity: item.quantity,
        },
      ];
    }

    return [];
  });

  return {
    sessionId: session.id,
    currency: session.currency,
    value: getCheckoutSessionNetValue(session),
    items,
  };
}

function getCheckoutSessionCustomerId(
  session: Stripe.Checkout.Session,
): string | null {
  const { customer } = session;

  if (!customer) {
    return null;
  }

  if (typeof customer === "string") {
    return customer;
  }

  return customer.id;
}

function getPromotionCodeCustomerId(
  promotionCode: Stripe.PromotionCode,
): string | null {
  const { customer } = promotionCode;

  if (!customer) {
    return null;
  }

  if (typeof customer === "string") {
    return customer;
  }

  return customer.id;
}

function getPromotionCodeCoupon(
  promotionCode: Stripe.PromotionCode,
): Stripe.Coupon | null {
  const coupon = (promotionCode as PromotionCodeWithExpandedCoupon).promotion
    ?.coupon;

  if (typeof coupon !== "object" || coupon === null) {
    return null;
  }

  return coupon;
}

function getPromotionCodeCouponTtlDays(
  promotionCode: Stripe.PromotionCode,
): string | undefined {
  return getPromotionCodeCoupon(promotionCode)?.metadata?.ttl_days;
}

async function isCheckoutSessionOwnedByUser(
  session: Stripe.Checkout.Session,
  userId: string,
): Promise<boolean> {
  if (session.metadata?.userId === userId) {
    return true;
  }

  const sessionCustomerId = getCheckoutSessionCustomerId(session);
  if (!sessionCustomerId) {
    return false;
  }

  const [user, memberOrganizations] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { stripeCustomerId: true },
    }),
    prisma.organization.findMany({
      where: {
        members: {
          some: { userId },
        },
      },
      select: { stripeCustomerId: true },
    }),
  ]);

  if (user?.stripeCustomerId === sessionCustomerId) {
    return true;
  }

  return memberOrganizations.some(
    (organization) => organization.stripeCustomerId === sessionCustomerId,
  );
}

async function ensureStripeCustomerId(
  userId: string,
  organizationId: string | null,
): Promise<string> {
  if (organizationId) {
    const organization = await prisma.organization.findUnique({
      where: { id: organizationId },
      select: {
        id: true,
        name: true,
        slug: true,
        stripeCustomerId: true,
      },
    });

    if (!organization) {
      throw notFound("Organization not found");
    }

    if (organization.stripeCustomerId) {
      return organization.stripeCustomerId;
    }

    return await provisionOrganizationStripeCustomer({
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
    });
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, name: true, email: true, stripeCustomerId: true },
  });

  if (!user) {
    throw notFound("User not found");
  }

  if (user.stripeCustomerId) {
    return user.stripeCustomerId;
  }

  return await provisionUserStripeCustomer({
    id: user.id,
    name: user.name,
    email: user.email,
  });
}

async function resolveZeroMarginLookupKeyForUser(
  userId: string,
): Promise<CreditTopUpLookupKey | undefined> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true },
  });
  return resolveZeroMarginTopUpLookupKey(user?.email);
}

/**
 * Whether the billing account behind a credit purchase is on the free plan.
 * Org-scoped purchases resolve the organization's billing plan; personal
 * purchases resolve the user's active personal subscription (none == free).
 */
async function isAccountOnFreePlan(
  userId: string,
  organizationId: string | null,
): Promise<boolean> {
  if (organizationId) {
    const billingPlan = await resolveOrganizationBillingPlan(
      organizationId,
      prisma,
    );
    return billingPlan.plan === "free";
  }

  const subscription =
    await subscriptionRepository.resolveActiveSubscriptionByReferenceId(
      userId,
      prisma,
    );
  return (subscription?.plan ?? "free") === "free";
}

export const stripeBillingService = {
  async getCreditTopUpPricing(userId: string): Promise<CreditTopUpPricing> {
    const zeroMarginLookupKey = await resolveZeroMarginLookupKeyForUser(userId);

    if (zeroMarginLookupKey) {
      const price = await stripeClient.getPriceByLookupKey(zeroMarginLookupKey);
      return {
        currency: price.currency,
        tiers: [{ minCredits: 1, amountPerCredit: price.amountPerCredit }],
        referenceAmountPerCredit: price.amountPerCredit,
        canPurchaseOnFreePlan: true,
      };
    }

    const pricesByKey = await stripeClient.getPricesByLookupKeys(
      STANDARD_CREDIT_TOPUP_TIERS.map((tier) => tier.lookupKey),
    );
    const pricedTiers = STANDARD_CREDIT_TOPUP_TIERS.map((tier) => {
      const price = pricesByKey.get(tier.lookupKey);
      if (!price) {
        throw badRequest(`Missing credit price for tier ${tier.lookupKey}`);
      }
      return {
        minCredits: tier.minCredits,
        amountPerCredit: price.amountPerCredit,
        currency: price.currency,
      };
    });

    const [baseTier] = pricedTiers;
    if (!baseTier) {
      throw badRequest("No credit top-up tiers configured");
    }

    return {
      currency: baseTier.currency,
      tiers: pricedTiers.map(({ minCredits, amountPerCredit }) => ({
        minCredits,
        amountPerCredit,
      })),
      // Base (smallest-volume) tier is the most expensive per credit; it is the
      // reference against which higher-volume savings are displayed.
      referenceAmountPerCredit: baseTier.amountPerCredit,
      canPurchaseOnFreePlan: false,
    };
  },

  async getCouponDetails(couponId: string): Promise<{
    id: string;
    percentOff: number;
    credits: number;
    ttlDays: string | null;
  }> {
    const coupon = await stripeClient.getCouponById(couponId);
    if (!coupon) {
      throw new CouponNotFoundError(couponId);
    }

    return {
      id: coupon.id,
      percentOff: coupon.percent_off ?? 0,
      credits: getCreditsForCoupon(coupon),
      ttlDays: coupon.metadata?.ttl_days ?? null,
    };
  },

  async claimCoupon(params: {
    userId: string;
    organizationId: string | null;
    couponId: string;
    maxRedemptions?: number;
    metadata?: Record<string, string>;
  }): Promise<{ promotionCodeId: string; active: boolean }> {
    // Only credit-grant coupons (percent_off + credits metadata) may be
    // claimed. Validate before minting a customer-scoped promotion code so a
    // direct API caller cannot claim an arbitrary or non-credit coupon.
    const coupon = await stripeClient.getCouponById(params.couponId);
    if (!coupon) {
      throw new CouponNotFoundError(params.couponId);
    }
    getCreditsForCoupon(coupon);

    const stripeCustomerId = await ensureStripeCustomerId(
      params.userId,
      params.organizationId,
    );

    const existingPromotionCode = await stripeClient.getPromotionCode(
      stripeCustomerId,
      params.couponId,
    );
    if (existingPromotionCode) {
      return {
        promotionCodeId: existingPromotionCode.id,
        active: existingPromotionCode.active,
      };
    }

    try {
      const promotionCode = await stripeClient.createPromotionCode(
        stripeCustomerId,
        params.couponId,
        params.maxRedemptions ?? 1,
        params.metadata,
      );

      if (!promotionCode) {
        throw badRequest("Failed to claim coupon");
      }

      return {
        promotionCodeId: promotionCode.id,
        active: promotionCode.active,
      };
    } catch (error) {
      // createPromotionCode is idempotent (`${customerId}-${couponId}`), so a
      // failure here is most likely a code created by a concurrent request
      // between the check above and this create. Re-fetch and reuse it; if
      // there is still none, the create genuinely failed — surface the
      // original error rather than masking it with a generic message.
      const context = { operation: "coupon_claim" };
      const claim = {
        coupon: { id: params.couponId },
        stripeCustomer: { id: stripeCustomerId },
      };
      let fallbackPromotionCode: Awaited<
        ReturnType<typeof stripeClient.getPromotionCode>
      >;
      try {
        fallbackPromotionCode = await stripeClient.getPromotionCode(
          stripeCustomerId,
          params.couponId,
        );
      } catch (lookupError) {
        // A warning: the request's error handler records the lookup error,
        // and one event holds one error.
        recordCoreWarning(
          context,
          {
            message: "Could not create a coupon's promotion code at Stripe",
            why: "Creating the promotion code failed, and looking up an existing one failed too",
            cause: error,
          },
          claim,
        );
        throw lookupError;
      }
      if (!fallbackPromotionCode) {
        // Our own 400 is an expected client error the handler does not
        // record; any other error it records as the request's error.
        if (error instanceof HTTPException) {
          recordCoreError(
            context,
            {
              message:
                "Could not claim a coupon, because Stripe created no promotion code",
              why: "Stripe answered the create without a promotion code, and none exists for this customer",
              fix: "The user can claim again. If it repeats, check the coupon in the Stripe dashboard.",
            },
            claim,
          );
        }
        throw error;
      }
      recordCoreWarning(
        context,
        {
          message:
            "Reused an existing promotion code after creating one at Stripe failed",
          why: "Creating the promotion code at Stripe failed",
          fix: "Most often a concurrent claim created the code first. If it repeats, the cause says why Stripe refused.",
          cause: error,
        },
        {
          ...claim,
          promotionCode: {
            id: fallbackPromotionCode.id,
            active: fallbackPromotionCode.active,
          },
        },
      );

      return {
        promotionCodeId: fallbackPromotionCode.id,
        active: fallbackPromotionCode.active,
      };
    }
  },

  async createCreditCheckoutSession(params: {
    userId: string;
    organizationId: string | null;
    credits: number;
    returnPath?: string;
    promotionCodeId?: string | null;
  }): Promise<{ url: string }> {
    const stripeCustomerId = await ensureStripeCustomerId(
      params.userId,
      params.organizationId,
    );
    // Pricing curve is resolved server-side from the authenticated user — the
    // client cannot supply a lookup-key override.
    const zeroMarginLookupKey = await resolveZeroMarginLookupKeyForUser(
      params.userId,
    );

    // Paid credit purchases require an active (non-free) plan. Zero-margin
    // accounts are the only group allowed to buy on the free plan, mirroring
    // the catalog's `canPurchaseOnFreePlan`. Enforced here (not just in the web
    // UI) so Core remains the sole authority. Coupon redemptions
    // (`promotionCodeId` present) are exempt — they grant coupon-defined credits
    // and are allowed on any plan.
    if (
      !params.promotionCodeId &&
      !zeroMarginLookupKey &&
      (await isAccountOnFreePlan(params.userId, params.organizationId))
    ) {
      throw forbidden("Credit purchases require an active subscription");
    }

    // Credits default to the client-requested amount, but a coupon checkout
    // MUST grant exactly the coupon's credits. The discount is fully
    // server-applied, so without this a caller could pair a 100%-off promotion
    // code with an inflated `credits` value and mint free credits. When a
    // promotion code is supplied we re-derive credits from its coupon and
    // ignore the client value.
    let effectiveCredits = params.credits;
    let couponTtlDays: string | undefined;

    if (params.promotionCodeId) {
      const promotionCode = await stripeClient.getPromotionCodeById(
        params.promotionCodeId,
      );
      if (!promotionCode) {
        throw badRequest("Invalid promotion code");
      }

      const promotionCodeCustomerId = getPromotionCodeCustomerId(promotionCode);
      if (promotionCodeCustomerId !== stripeCustomerId) {
        throw badRequest("Invalid promotion code");
      }

      const coupon = getPromotionCodeCoupon(promotionCode);
      if (!coupon) {
        throw badRequest("Invalid promotion code");
      }

      try {
        effectiveCredits = getCreditsForCoupon(coupon);
      } catch (error) {
        if (error instanceof CouponTypeError) {
          throw badRequest("Invalid promotion code");
        }
        throw error;
      }

      couponTtlDays = getPromotionCodeCouponTtlDays(promotionCode);
    }

    const price = await stripeClient.getCreditTopUpPriceByCredits(
      effectiveCredits,
      zeroMarginLookupKey,
    );

    const session = await stripeClient.createCreditCheckoutSession({
      stripeCustomerId,
      userId: params.userId,
      organizationId: params.organizationId,
      credits: effectiveCredits,
      price,
      promotionCodeId: params.promotionCodeId,
      returnPath: params.returnPath,
      couponTtlDays,
    });

    if (!session.url) {
      throw badRequest("Failed to create checkout session");
    }

    return { url: session.url };
  },

  async getCheckoutSessionAnalytics(sessionId: string, userId: string) {
    const session = await stripeClient
      .getCheckoutSession(sessionId)
      .catch((error: unknown) => {
        // An unknown id, or one from Stripe's other (test or live) mode.
        if (isStripeResourceMissing(error)) {
          throw notFound("Checkout session not found");
        }
        throw error;
      });
    const isOwnedByUser = await isCheckoutSessionOwnedByUser(session, userId);
    if (!isOwnedByUser) {
      throw notFound("Checkout session not found");
    }

    // Incomplete/open/expired sessions must not unlock success UI or purchase
    // analytics. `unpaid` is a completed session whose async payment has not
    // cleared yet (for a subscription: not active). Coupons and subscription
    // trials complete with payment_status=no_payment_required and amount_total 0.
    if (session.status !== "complete" || session.payment_status === "unpaid") {
      throw notFound("Checkout session not found");
    }

    return mapCheckoutSessionAnalytics(session);
  },
};
