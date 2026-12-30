import {
  BASE_CREDIT_TOPUP_LOOKUP_KEY,
  type CreditTopUpLookupKey,
  getCreditTopUpLookupKeyByCredits,
  getCreditTopUpTotalMinorUnits,
} from "@sokosumi/utils";
import Stripe from "stripe";
import { getEnv, getWebAppBaseUrl } from "@/config/env";
import { isStripeDisputeWon } from "@/helpers/dispute-won-alert";
import { recordCoreError } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  emptyStripeCustomerBillingDetails,
  type StripeCustomerBillingAddress,
  type StripeCustomerBillingDetails,
  type StripeCustomerBillingTaxId,
} from "@/schemas/stripe.schema";

interface CreateOrganizationCustomerInput {
  name: string;
  organizationId: string;
  slug: string;
}

interface CreateUserCustomerInput {
  email: string;
  name: string;
  userId: string;
}

export interface CreditPrice {
  id: string;
  amountPerCredit: number;
  currency: string;
}

/**
 * Core's one Stripe SDK client, also handed to Better Auth's Stripe plugin.
 * It makes no automatic network retries.
 */
export const stripe = new Stripe(getEnv().STRIPE_SECRET_KEY, {
  maxNetworkRetries: 0,
});

let cachedStripeAccountId: string | null = null;
const SUPPORTED_CREDIT_PRICE_CURRENCIES = ["eur", "usd"] as const;
const SUPPORTED_CREDIT_PRICE_CURRENCY_SET = new Set<string>(
  SUPPORTED_CREDIT_PRICE_CURRENCIES,
);

function isSupportedCreditPriceCurrency(currency: string): boolean {
  return SUPPORTED_CREDIT_PRICE_CURRENCY_SET.has(currency);
}

function getStripeUnitAmount(price: Stripe.Price): number | null {
  if (price.unit_amount_decimal !== null) {
    const decimalAmount = Number(price.unit_amount_decimal);
    return Number.isFinite(decimalAmount) ? decimalAmount : null;
  }

  if (price.unit_amount !== null) {
    return price.unit_amount;
  }

  return null;
}

function isValidCreditPrice(price: Stripe.Price): boolean {
  const amountPerCredit = getStripeUnitAmount(price);
  return (
    isSupportedCreditPriceCurrency(price.currency) &&
    amountPerCredit !== null &&
    amountPerCredit > 0
  );
}

function selectPreferredCreditPrice(
  prices: Stripe.Price[],
): Stripe.Price | null {
  for (const currency of SUPPORTED_CREDIT_PRICE_CURRENCIES) {
    const matchedPrice = prices.find(
      (price) => price.currency === currency && isValidCreditPrice(price),
    );
    if (matchedPrice) {
      return matchedPrice;
    }
  }

  return null;
}

function normalizeCheckoutReturnPath(returnPath: string | undefined): string {
  if (!returnPath) {
    return "/billing?tab=credits";
  }

  if (!returnPath.startsWith("/") || returnPath.startsWith("//")) {
    return "/billing?tab=credits";
  }

  // Guaranteed to start with a single "/" by the guard above.
  return returnPath;
}

function buildCheckoutReturnUrl(
  checkoutBaseUrl: string,
  returnPath: string | undefined,
  searchParams: Record<string, string>,
): string {
  const normalizedReturnPath = normalizeCheckoutReturnPath(returnPath);
  const querySuffix = Object.entries(searchParams)
    .map(([key, value]) => {
      const encodedKey = encodeURIComponent(key);
      const encodedValue =
        value === "{CHECKOUT_SESSION_ID}" ? value : encodeURIComponent(value);
      return `${encodedKey}=${encodedValue}`;
    })
    .join("&");
  const querySeparator = normalizedReturnPath.includes("?") ? "&" : "?";

  return `${checkoutBaseUrl}${normalizedReturnPath}${querySeparator}${querySuffix}`;
}

function validatePrice(price: Stripe.Price): CreditPrice {
  const amountPerCredit = getStripeUnitAmount(price);

  if (!isSupportedCreditPriceCurrency(price.currency)) {
    throw new Error(`Unsupported credit price currency: ${price.currency}`);
  }
  if (amountPerCredit === null) {
    throw new Error("Price unit_amount and unit_amount_decimal are invalid");
  }
  if (amountPerCredit <= 0) {
    throw new Error(
      "Price unit_amount is 0 (free product) – cannot use for credit purchase",
    );
  }
  return {
    id: price.id,
    amountPerCredit,
    currency: price.currency,
  };
}

function mapStripeCustomerAddress(
  address: Stripe.Address | null | undefined,
): StripeCustomerBillingAddress | null {
  if (!address) {
    return null;
  }

  const line1 = address.line1?.trim() ?? "";
  const line2 = address.line2?.trim() ?? null;
  const city = address.city?.trim() ?? "";
  const state = address.state?.trim() ?? null;
  const postalCode = address.postal_code?.trim() ?? "";
  const country = address.country?.trim().toUpperCase() ?? "";
  const hasAnyField =
    line1.length > 0 ||
    (line2?.length ?? 0) > 0 ||
    city.length > 0 ||
    (state?.length ?? 0) > 0 ||
    postalCode.length > 0 ||
    country.length > 0;

  if (!hasAnyField) {
    return null;
  }

  return {
    line1,
    line2,
    city,
    state,
    postalCode,
    country,
  };
}

function mapStripeCustomerTaxIds(
  taxIds: Stripe.ApiList<Stripe.TaxId> | undefined,
): StripeCustomerBillingTaxId[] {
  return (taxIds?.data ?? []).map((taxId) => ({
    id: taxId.id,
    type: taxId.type,
    value: taxId.value,
    country: taxId.country ?? null,
    verificationStatus: taxId.verification?.status ?? null,
  }));
}

function mapStripeCustomerBillingDetails(
  customer: Stripe.Customer,
): StripeCustomerBillingDetails {
  return {
    stripeCustomerId: customer.id,
    email: customer.email ?? null,
    address: mapStripeCustomerAddress(customer.address),
    taxIds: mapStripeCustomerTaxIds(customer.tax_ids),
  };
}

/** The charge behind a paid invoice payment, read when Stripe left it out. */
async function chargeOfInvoicePayment(
  payment: Stripe.InvoicePayment.Payment,
): Promise<Stripe.Charge> {
  let { charge } = payment;
  if (payment.payment_intent) {
    const intent =
      typeof payment.payment_intent === "string"
        ? await stripe.paymentIntents.retrieve(payment.payment_intent, {
            expand: ["latest_charge"],
          })
        : payment.payment_intent;
    charge = intent.latest_charge ?? undefined;
  }
  if (!charge) {
    throw new Error(`Stripe shows no charge for a paid ${payment.type}`);
  }
  return typeof charge === "string"
    ? await stripe.charges.retrieve(charge)
    : charge;
}

/** `charge.disputed` stays true after a win, so the disputes decide. */
async function hasDisputeNotWon(charge: Stripe.Charge): Promise<boolean> {
  if (!charge.disputed) return false;
  const { data } = await stripe.disputes.list({
    charge: charge.id,
    limit: 100,
  });
  return (
    data.length === 0 || data.some(({ status }) => !isStripeDisputeWon(status))
  );
}

export const stripeClient = {
  async createUserCustomer(
    user: CreateUserCustomerInput,
    requestOptions?: Stripe.RequestOptions,
  ): Promise<Stripe.Customer> {
    return await stripe.customers.create(
      {
        email: user.email,
        metadata: {
          customerType: "user",
          userId: user.userId,
        },
        name: user.name,
      },
      { ...requestOptions, idempotencyKey: `user-${user.userId}` },
    );
  },

  async createOrganizationCustomer(
    organization: CreateOrganizationCustomerInput,
    requestOptions?: Stripe.RequestOptions,
  ): Promise<Stripe.Customer> {
    return await stripe.customers.create(
      {
        metadata: {
          customerType: "organization",
          organizationId: organization.organizationId,
          organizationSlug: organization.slug,
        },
        name: organization.name,
      },
      {
        ...requestOptions,
        idempotencyKey: `organization-${organization.organizationId}`,
      },
    );
  },

  async updateCustomerEmail(
    customerId: string,
    email: string | null,
    requestOptions?: Stripe.RequestOptions,
  ): Promise<Stripe.Customer> {
    return await stripe.customers.update(
      customerId,
      {
        email: email ?? undefined,
      },
      // No fixed idempotency key: email updates are naturally last-write-wins,
      // and a stable `${customerId}-${email}` key would make Stripe replay the
      // cached response when an email is reused (e.g. A→B→A within the 24h
      // idempotency window), silently skipping the real update.
      requestOptions,
    );
  },

  async deleteCustomer(
    customerId: string,
    requestOptions?: Stripe.RequestOptions,
  ): Promise<Stripe.DeletedCustomer> {
    return await stripe.customers.del(customerId, undefined, requestOptions);
  },

  async retrieveCustomer(
    customerId: string,
    requestOptions?: Stripe.RequestOptions,
  ): Promise<Stripe.Customer | Stripe.DeletedCustomer> {
    return await stripe.customers.retrieve(customerId, {}, requestOptions);
  },

  async retrieveCustomerBillingDetails(
    customerId: string,
    requestOptions?: Stripe.RequestOptions,
  ): Promise<StripeCustomerBillingDetails> {
    const customer = await stripe.customers.retrieve(
      customerId,
      { expand: ["tax_ids"] },
      requestOptions,
    );

    if (customer.deleted) {
      return emptyStripeCustomerBillingDetails;
    }

    return mapStripeCustomerBillingDetails(customer);
  },

  async retrieveProductWithDefaultPrice(
    productId: string,
    requestOptions?: Stripe.RequestOptions,
  ): Promise<Stripe.Product> {
    return await stripe.products.retrieve(
      productId,
      { expand: ["default_price"] },
      requestOptions,
    );
  },

  async retrieveSubscriptionWithItems(
    subscriptionId: string,
    requestOptions?: Stripe.RequestOptions,
  ): Promise<Stripe.Subscription> {
    return await stripe.subscriptions.retrieve(
      subscriptionId,
      { expand: ["items"] },
      requestOptions,
    );
  },

  /** Stripe's invoice for `updateSubscriptionItemQuantity`, without applying it. */
  async previewSubscriptionItemQuantity(
    subscriptionId: string,
    itemId: string,
    quantity: number,
    requestOptions?: Stripe.RequestOptions,
  ): Promise<Stripe.Invoice> {
    return await stripe.invoices.createPreview(
      {
        automatic_tax: { enabled: true },
        subscription: subscriptionId,
        subscription_details: {
          items: [
            {
              id: itemId,
              quantity,
            },
          ],
          proration_behavior: "always_invoice",
        },
      },
      requestOptions,
    );
  },

  /**
   * Stripe's next regular invoice at `quantity`, with tax and discounts. A
   * scheduled cancellation leaves no next invoice (Stripe answers 404), so this
   * preview clears it. Stripe rejects that on a subscription a schedule
   * manages and ignores `quantity` there: use
   * `previewSubscriptionScheduleRenewal` for those. Nothing is applied.
   */
  async previewSubscriptionRenewalAtQuantity(
    subscriptionId: string,
    itemId: string,
    quantity: number,
    requestOptions?: Stripe.RequestOptions,
  ): Promise<Stripe.Invoice> {
    return await stripe.invoices.createPreview(
      {
        automatic_tax: { enabled: true },
        subscription: subscriptionId,
        subscription_details: {
          cancel_at: "",
          items: [
            {
              id: itemId,
              quantity,
            },
          ],
          proration_behavior: "none",
        },
      },
      requestOptions,
    );
  },

  /**
   * Stripe's next regular invoice if a schedule had these phases, with tax and
   * discounts. Nothing is applied. Automatic tax comes from the phases: Stripe
   * refuses it beside `schedule_details`.
   */
  async previewSubscriptionScheduleRenewal(
    scheduleId: string,
    phases: Stripe.InvoiceCreatePreviewParams.ScheduleDetails.Phase[],
    requestOptions?: Stripe.RequestOptions,
  ): Promise<Stripe.Invoice> {
    return await stripe.invoices.createPreview(
      {
        schedule: scheduleId,
        schedule_details: {
          end_behavior: "release",
          phases,
          proration_behavior: "none",
        },
      },
      requestOptions,
    );
  },

  async updateSubscriptionItemQuantity(
    subscriptionId: string,
    itemId: string,
    quantity: number,
    requestOptions?: Stripe.RequestOptions,
  ): Promise<Stripe.Subscription> {
    return await stripe.subscriptions.update(
      subscriptionId,
      {
        automatic_tax: { enabled: true },
        items: [
          {
            id: itemId,
            quantity,
          },
        ],
        payment_behavior: "error_if_incomplete",
        proration_behavior: "always_invoice",
      },
      requestOptions,
    );
  },

  async createSubscriptionScheduleFromSubscription(
    subscriptionId: string,
    requestOptions?: Stripe.RequestOptions,
  ): Promise<Stripe.SubscriptionSchedule> {
    return await stripe.subscriptionSchedules.create(
      { from_subscription: subscriptionId },
      requestOptions,
    );
  },

  async retrieveSubscriptionSchedule(
    scheduleId: string,
    requestOptions?: Stripe.RequestOptions,
  ): Promise<Stripe.SubscriptionSchedule> {
    return await stripe.subscriptionSchedules.retrieve(
      scheduleId,
      undefined,
      requestOptions,
    );
  },

  /** A customer's schedules, the released ones too. */
  async listSubscriptionSchedules(
    customerId: string,
  ): Promise<Stripe.SubscriptionSchedule[]> {
    const schedules: Stripe.SubscriptionSchedule[] = [];
    for await (const schedule of stripe.subscriptionSchedules.list({
      customer: customerId,
      limit: 100,
    })) {
      schedules.push(schedule);
    }
    return schedules;
  },

  async updateSubscriptionSchedule(
    scheduleId: string,
    params: Stripe.SubscriptionScheduleUpdateParams,
    requestOptions?: Stripe.RequestOptions,
  ): Promise<Stripe.SubscriptionSchedule> {
    return await stripe.subscriptionSchedules.update(
      scheduleId,
      params,
      requestOptions,
    );
  },

  async releaseSubscriptionSchedule(
    scheduleId: string,
    requestOptions?: Stripe.RequestOptions,
  ): Promise<Stripe.SubscriptionSchedule> {
    return await stripe.subscriptionSchedules.release(
      scheduleId,
      undefined,
      requestOptions,
    );
  },

  async getCouponById(couponId: string): Promise<Stripe.Coupon | null> {
    try {
      return await stripe.coupons.retrieve(couponId);
    } catch {
      return null;
    }
  },

  async getPriceByLookupKey(
    lookupKey: CreditTopUpLookupKey,
  ): Promise<CreditPrice> {
    try {
      const matchingPrices = await stripe.prices.list({
        lookup_keys: [lookupKey],
        product: getEnv().STRIPE_CREDIT_PRODUCT_ID,
        active: true,
        limit: 100,
      });
      const matchedPrice = selectPreferredCreditPrice(matchingPrices.data);
      if (!matchedPrice) {
        throw new Error(
          `No valid credit price found for lookup key ${lookupKey}. Expected currencies: ${SUPPORTED_CREDIT_PRICE_CURRENCIES.join(", ")}`,
        );
      }

      return validatePrice(matchedPrice);
    } catch (error) {
      // Stripe's answer is untrusted text: content-free fields only.
      recordCoreError(
        { operation: "stripe_get_credit_price_by_lookup_key" },
        {
          message: "Stripe did not return a credit price for a lookup key",
          why: "Reading the credit price for a lookup key from Stripe failed",
          fix: "Check that an active price of the credit product carries the lookup key; the caller reports the error.",
        },
        {
          provider: "stripe",
          lookupKey,
          failure: messageSafeErrorFields(error),
        },
      );
      throw error;
    }
  },

  /**
   * Resolves several lookup keys in a single `prices.list` call (all credit
   * top-up prices live on one product), returning a key→price map. Avoids one
   * round-trip per tier on the hot catalog endpoint.
   */
  async getPricesByLookupKeys(
    lookupKeys: CreditTopUpLookupKey[],
  ): Promise<Map<CreditTopUpLookupKey, CreditPrice>> {
    const matchingPrices = await stripe.prices.list({
      lookup_keys: lookupKeys,
      product: getEnv().STRIPE_CREDIT_PRODUCT_ID,
      active: true,
      limit: 100,
    });

    const pricesByKey = new Map<CreditTopUpLookupKey, CreditPrice>();
    for (const lookupKey of lookupKeys) {
      const matchedPrice = selectPreferredCreditPrice(
        matchingPrices.data.filter((price) => price.lookup_key === lookupKey),
      );
      if (!matchedPrice) {
        throw new Error(
          `No valid credit price found for lookup key ${lookupKey}. Expected currencies: ${SUPPORTED_CREDIT_PRICE_CURRENCIES.join(", ")}`,
        );
      }
      pricesByKey.set(lookupKey, validatePrice(matchedPrice));
    }

    return pricesByKey;
  },

  async getBaseCreditTopUpPrice(): Promise<CreditPrice> {
    return await this.getPriceByLookupKey(BASE_CREDIT_TOPUP_LOOKUP_KEY);
  },

  async getCreditTopUpPriceByCredits(
    credits: number,
    lookupKeyOverride?: CreditTopUpLookupKey,
  ): Promise<CreditPrice> {
    const lookupKey = getCreditTopUpLookupKeyByCredits(
      credits,
      lookupKeyOverride,
    );
    return await this.getPriceByLookupKey(lookupKey);
  },

  async getPromotionCode(
    customerId: string,
    couponId: string,
  ): Promise<Stripe.PromotionCode | null> {
    const promotionCodes = await stripe.promotionCodes.list({
      coupon: couponId,
      customer: customerId,
      limit: 1,
    });

    if (promotionCodes.data.length === 0) {
      return null;
    }

    return promotionCodes.data[0];
  },

  async createPromotionCode(
    customerId: string,
    couponId: string,
    maxRedemptions: number = 1,
    metadata?: Record<string, string>,
  ): Promise<Stripe.PromotionCode | null> {
    const promotionCode = await stripe.promotionCodes.create(
      {
        customer: customerId,
        promotion: {
          coupon: couponId,
          type: "coupon",
        },
        max_redemptions: maxRedemptions,
        metadata,
      },
      {
        idempotencyKey: `${customerId}-${couponId}`,
      },
    );
    return promotionCode;
  },

  async getPromotionCodeById(
    promotionCodeId: string,
  ): Promise<Stripe.PromotionCode | null> {
    try {
      return await stripe.promotionCodes.retrieve(promotionCodeId, {
        expand: ["promotion.coupon"],
      });
    } catch {
      return null;
    }
  },

  async getCheckoutSession(
    sessionId: string,
  ): Promise<Stripe.Checkout.Session> {
    return await stripe.checkout.sessions.retrieve(sessionId, {
      expand: [
        "line_items",
        "line_items.data.price.product",
        "discounts.coupon",
      ],
    });
  },

  async createCreditCheckoutSession(params: {
    stripeCustomerId: string;
    userId: string;
    organizationId: string | null;
    credits: number;
    price: CreditPrice;
    promotionCodeId?: string | null;
    returnPath?: string;
    couponTtlDays?: string;
  }): Promise<Stripe.Checkout.Session> {
    if (params.price.amountPerCredit === 0) {
      throw new Error(
        "Price amountPerCredit is 0 – cannot create checkout session for free product",
      );
    }

    const checkoutUnitAmount = getCreditTopUpTotalMinorUnits(
      params.credits,
      params.price.amountPerCredit,
    );
    const creditsLabel = params.credits.toLocaleString("en-US");
    const checkoutBaseUrl = getWebAppBaseUrl().replace(/\/$/, "");
    const checkoutCreditsMessage = `${creditsLabel} credits will be added to your account after checkout.`;
    const sessionMetadata = {
      credits: params.credits,
      userId: params.userId,
      ...(params.organizationId && { organizationId: params.organizationId }),
      ...(params.couponTtlDays ? { ttl_days: params.couponTtlDays } : {}),
    };
    const sessionParams: Stripe.Checkout.SessionCreateParams = {
      mode: "payment",
      line_items: [
        {
          price_data: {
            currency: params.price.currency,
            product: getEnv().STRIPE_CREDIT_PRODUCT_ID,
            unit_amount: checkoutUnitAmount,
          },
          quantity: 1,
        },
      ],
      customer: params.stripeCustomerId,
      customer_update: {
        address: "auto",
        name: "auto",
      },
      automatic_tax: { enabled: true },
      metadata: sessionMetadata,
      invoice_creation: {
        enabled: true,
        invoice_data: {
          metadata: sessionMetadata,
        },
      },
      billing_address_collection: "required",
      tax_id_collection: { enabled: true },
      custom_text: {
        submit: {
          message: checkoutCreditsMessage,
        },
      },
      success_url: buildCheckoutReturnUrl(checkoutBaseUrl, params.returnPath, {
        session_id: "{CHECKOUT_SESSION_ID}",
      }),
      cancel_url: buildCheckoutReturnUrl(checkoutBaseUrl, params.returnPath, {
        cancel: "true",
      }),
    };

    if (params.promotionCodeId) {
      sessionParams.discounts = [{ promotion_code: params.promotionCodeId }];
    } else {
      sessionParams.allow_promotion_codes = false;
    }

    return await stripe.checkout.sessions.create(sessionParams);
  },

  /**
   * Returns the Stripe account id the configured API key belongs to (the
   * sandbox account id when running against a sandbox key). Cached for the
   * lifetime of the process. Used to build account-scoped dashboard links
   * that resolve to the correct sandbox/live account.
   */
  async getAccountId(): Promise<string> {
    if (cachedStripeAccountId) {
      return cachedStripeAccountId;
    }
    // GET /v1/account — the account the configured API key belongs to.
    const account = await stripe.accounts.retrieveCurrent();
    cachedStripeAccountId = account.id;
    return cachedStripeAccountId;
  },

  /**
   * Lists all active one-time prices configured on the credit product, for
   * admin selection. Invalid prices (unsupported currency, zero amount,
   * recurring) are skipped. Sorted by currency, then amount per credit.
   */
  async listCreditTopUpPrices(): Promise<
    Array<CreditPrice & { nickname: string | null }>
  > {
    const productId = getEnv().STRIPE_CREDIT_PRODUCT_ID;
    const prices = await stripe.prices.list({
      product: productId,
      active: true,
      limit: 100,
    });

    return prices.data
      .filter((price) => price.recurring === null && isValidCreditPrice(price))
      .map((price) => ({
        ...validatePrice(price),
        nickname: price.nickname ?? null,
      }))
      .sort((a, b) =>
        a.currency === b.currency
          ? a.amountPerCredit - b.amountPerCredit
          : a.currency.localeCompare(b.currency),
      );
  },

  /**
   * Retrieves a single price by id and verifies it belongs to the credit
   * product before validating it. Throws otherwise.
   */
  async getCreditTopUpPriceById(priceId: string): Promise<CreditPrice> {
    const price = await stripe.prices.retrieve(priceId);
    const productId =
      typeof price.product === "string" ? price.product : price.product?.id;
    if (productId !== getEnv().STRIPE_CREDIT_PRODUCT_ID) {
      throw new Error("Price does not belong to the credit product");
    }
    return validatePrice(price);
  },

  async getInvoice(invoiceId: string): Promise<Stripe.Invoice> {
    return await stripe.invoices.retrieve(invoiceId, {
      expand: ["lines.data.price.product"],
    });
  },

  /** Every line of an invoice: the invoice itself carries only the first page. */
  async listInvoiceLines(invoiceId: string): Promise<Stripe.InvoiceLineItem[]> {
    const lines: Stripe.InvoiceLineItem[] = [];
    for await (const line of stripe.invoices.listLineItems(invoiceId, {
      limit: 100,
    })) {
      lines.push(line);
    }
    return lines;
  },

  /** The invoices a payment intent paid: none for a payment without one. */
  async getInvoiceIdsOfPaymentIntent(
    paymentIntentId: string,
  ): Promise<string[]> {
    const payments = stripe.invoicePayments.list({
      payment: { type: "payment_intent", payment_intent: paymentIntentId },
      status: "paid",
      limit: 100,
    });
    const invoiceIds: string[] = [];
    for await (const { amount_paid, invoice } of payments) {
      if (!amount_paid) continue;
      invoiceIds.push(typeof invoice === "string" ? invoice : invoice.id);
    }
    return invoiceIds;
  },

  /**
   * The invoices a charge paid. Stripe finds invoice payments by payment
   * intent only, so for a charge without one this reads the customer's paid
   * invoices.
   */
  async getInvoiceIdsOfCharge(chargeId: string): Promise<string[]> {
    const { created, customer, payment_intent } =
      await stripe.charges.retrieve(chargeId);
    if (payment_intent) {
      return await stripeClient.getInvoiceIdsOfPaymentIntent(
        typeof payment_intent === "string" ? payment_intent : payment_intent.id,
      );
    }
    if (!customer) return [];
    const invoices = stripe.invoices.list({
      customer: typeof customer === "string" ? customer : customer.id,
      status: "paid",
      created: { lte: created },
      limit: 100,
      expand: ["data.payments"],
    });
    const invoiceIds: string[] = [];
    for await (const { id, payments } of invoices) {
      const all =
        payments && !payments.has_more
          ? payments.data
          : stripe.invoicePayments.list({ invoice: id, limit: 100 });
      for await (const { amount_paid, payment } of all) {
        const charge = payment.charge;
        if (
          amount_paid &&
          (typeof charge === "string" ? charge : charge?.id) === chargeId
        ) {
          invoiceIds.push(id);
          break;
        }
      }
    }
    return invoiceIds;
  },

  /** Whether a dispute has ended in our favour by now. */
  async isDisputeWon(disputeId: string): Promise<boolean> {
    const { status } = await stripe.disputes.retrieve(disputeId);
    return isStripeDisputeWon(status);
  },

  /**
   * Whether any of an invoice's payments was refunded, in part too, or has a
   * dispute that is not won. Throws when Stripe shows no charge to read.
   */
  async isInvoicePaymentReturned(invoiceId: string): Promise<boolean> {
    const payments = stripe.invoicePayments.list({
      invoice: invoiceId,
      status: "paid",
      limit: 100,
      expand: [
        "data.payment.payment_intent.latest_charge",
        "data.payment.charge",
      ],
    });
    for await (const { amount_paid, payment } of payments) {
      // A payment record is money received outside Stripe, without a charge.
      if (!amount_paid || payment.type === "payment_record") continue;
      const charge = await chargeOfInvoicePayment(payment);
      if (charge.amount_refunded > 0 || (await hasDisputeNotWon(charge))) {
        return true;
      }
    }
    return false;
  },

  /**
   * Searches invoices with the customer expanded, using Stripe's invoice
   * search query language. Paginates through all matches up to `maxResults`
   * because Stripe's search API does not guarantee an ordering — callers that
   * need "most recent first" must gather every match and sort themselves.
   * Note: Stripe's search index is eventually consistent, so an invoice
   * created moments ago may take a short while to appear.
   */
  async searchInvoices(params: {
    query: string;
    maxResults?: number;
  }): Promise<Stripe.Invoice[]> {
    const maxResults = params.maxResults ?? 100;
    const invoices: Stripe.Invoice[] = [];
    let page: string | undefined;

    do {
      const result = await stripe.invoices.search({
        query: params.query,
        limit: 100,
        expand: ["data.customer"],
        ...(page ? { page } : {}),
      });
      invoices.push(...result.data);
      page = result.has_more ? (result.next_page ?? undefined) : undefined;
    } while (page && invoices.length < maxResults);

    return invoices;
  },

  /**
   * Creates and finalizes a one-time admin invoice for a customer.
   *
   * The invoice is tagged with the `credits` (and optional `ttl_days`)
   * metadata that the invoice-paid automation reads to grant credits. It is
   * created with `collection_method: "send_invoice"` so that finalizing it
   * does not attempt to auto-charge a payment method; the invoice can then
   * either be marked paid directly (see {@link payInvoiceOutOfBand}) or paid
   * through the normal Stripe flow.
   */
  async createAdminInvoice(params: {
    customerId: string;
    credits: number;
    /** Credit-product price the line item is billed against. Tying the item to
     * the product (rather than a raw amount) lets a product-scoped coupon
     * apply. */
    priceId: string;
    currency: string;
    ttlDays?: number;
    /** The admin who makes the invoice; the grant records them. */
    grantedByUserId?: string;
    daysUntilDue?: number;
    description?: string;
    /** When set, applies this coupon as a discount on the credit line
     * item. A 100%-off coupon makes the grant free ($0 due). */
    couponId?: string;
  }): Promise<Stripe.Invoice> {
    const metadata: Record<string, string> = {
      credits: String(params.credits),
      grant_source: "admin_one_time_credit",
      ...(params.ttlDays ? { ttl_days: String(params.ttlDays) } : {}),
      ...(params.grantedByUserId
        ? { granted_by_user_id: params.grantedByUserId }
        : {}),
    };

    // Create the (empty) invoice first, then attach the line item to *this*
    // invoice rather than leaving a pending customer item. That way a failure
    // before finalize can't orphan a pending item that later rolls into the
    // next grant invoice for the same customer.
    const invoice = await stripe.invoices.create({
      customer: params.customerId,
      currency: params.currency,
      collection_method: "send_invoice",
      days_until_due: params.daysUntilDue ?? 30,
      auto_advance: false,
      automatic_tax: { enabled: true },
      metadata,
    });

    if (!invoice.id) {
      throw new Error("Failed to create admin invoice");
    }

    // Bill the line item against the credit product's price (not a raw
    // amount) and discount the item itself. A product-scoped coupon only
    // applies to a line tied to that product; an invoice-level discount or a
    // raw-amount line leaves a 100%-off coupon with a €0 effect.
    await stripe.invoiceItems.create({
      customer: params.customerId,
      invoice: invoice.id,
      pricing: { price: params.priceId },
      currency: params.currency,
      quantity: params.credits,
      description:
        params.description ??
        `One-time credit invoice (${params.credits.toLocaleString("en-US")} credits)`,
      ...(params.couponId ? { discounts: [{ coupon: params.couponId }] } : {}),
      metadata,
    });

    return await stripe.invoices.finalizeInvoice(invoice.id, {
      expand: ["lines.data.price.product"],
    });
  },

  /**
   * Marks an invoice as paid out of band (i.e. payment recorded outside of
   * Stripe). Returns the updated invoice with line items expanded so callers
   * can run the invoice-paid automation directly.
   */
  async payInvoiceOutOfBand(invoiceId: string): Promise<Stripe.Invoice> {
    return await stripe.invoices.pay(invoiceId, {
      paid_out_of_band: true,
      expand: ["lines.data.price.product"],
    });
  },

  /** Permanently deletes a draft invoice in Stripe. */
  async deleteDraftInvoice(invoiceId: string): Promise<void> {
    await stripe.invoices.del(invoiceId);
  },

  /** Voids an open invoice so it can no longer be paid. */
  async voidInvoice(invoiceId: string): Promise<Stripe.Invoice> {
    return await stripe.invoices.voidInvoice(invoiceId, {
      expand: ["lines.data.price.product"],
    });
  },
};
