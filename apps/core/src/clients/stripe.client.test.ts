import { beforeEach, describe, expect, it, vi } from "vitest";
import { coreLogEvents, expectCoreLogWhys } from "@/test/core-log";

const {
  stripeConstructorMock,
  stripeChargesRetrieveMock,
  stripeCheckoutSessionsCreateMock,
  stripeCheckoutSessionsRetrieveMock,
  stripeCouponsRetrieveMock,
  stripeCustomersCreateMock,
  stripeCustomersDelMock,
  stripeCustomersRetrieveMock,
  stripeDisputesListMock,
  stripeDisputesRetrieveMock,
  stripeInvoiceItemsCreateMock,
  stripeInvoicePaymentsListMock,
  stripeInvoicesCreateMock,
  stripeInvoicesCreatePreviewMock,
  stripeInvoicesFinalizeMock,
  stripeInvoicesListLineItemsMock,
  stripeInvoicesListMock,
  stripePaymentIntentsRetrieveMock,
  stripePricesListMock,
  stripeSubscriptionsUpdateMock,
} = vi.hoisted(() => ({
  stripeConstructorMock: vi.fn(),
  stripeChargesRetrieveMock: vi.fn(),
  stripeCheckoutSessionsCreateMock: vi.fn(),
  stripeCheckoutSessionsRetrieveMock: vi.fn(),
  stripeCouponsRetrieveMock: vi.fn(),
  stripeCustomersCreateMock: vi.fn(),
  stripeCustomersDelMock: vi.fn(),
  stripeCustomersRetrieveMock: vi.fn(),
  stripeDisputesListMock: vi.fn(),
  stripeDisputesRetrieveMock: vi.fn(),
  stripeInvoiceItemsCreateMock: vi.fn(),
  stripeInvoicePaymentsListMock: vi.fn(),
  stripeInvoicesCreateMock: vi.fn(),
  stripeInvoicesCreatePreviewMock: vi.fn(),
  stripeInvoicesFinalizeMock: vi.fn(),
  stripeInvoicesListLineItemsMock: vi.fn(),
  stripeInvoicesListMock: vi.fn(),
  stripePaymentIntentsRetrieveMock: vi.fn(),
  stripePricesListMock: vi.fn(),
  stripeSubscriptionsUpdateMock: vi.fn(),
}));

vi.mock("stripe", () => ({
  default: class StripeMock {
    customers = {
      create: (...args: unknown[]) => stripeCustomersCreateMock(...args),
      del: (...args: unknown[]) => stripeCustomersDelMock(...args),
      retrieve: (...args: unknown[]) => stripeCustomersRetrieveMock(...args),
    };

    charges = {
      retrieve: (...args: unknown[]) => stripeChargesRetrieveMock(...args),
    };

    disputes = {
      list: (...args: unknown[]) => stripeDisputesListMock(...args),
      retrieve: (...args: unknown[]) => stripeDisputesRetrieveMock(...args),
    };

    paymentIntents = {
      retrieve: (...args: unknown[]) =>
        stripePaymentIntentsRetrieveMock(...args),
    };

    coupons = {
      retrieve: (...args: unknown[]) => stripeCouponsRetrieveMock(...args),
    };

    checkout = {
      sessions: {
        create: (...args: unknown[]) =>
          stripeCheckoutSessionsCreateMock(...args),
        retrieve: (...args: unknown[]) =>
          stripeCheckoutSessionsRetrieveMock(...args),
      },
    };

    prices = {
      list: (...args: unknown[]) => stripePricesListMock(...args),
    };

    invoiceItems = {
      create: (...args: unknown[]) => stripeInvoiceItemsCreateMock(...args),
    };

    invoicePayments = {
      list: (...args: unknown[]) => stripeInvoicePaymentsListMock(...args),
    };

    invoices = {
      create: (...args: unknown[]) => stripeInvoicesCreateMock(...args),
      createPreview: (...args: unknown[]) =>
        stripeInvoicesCreatePreviewMock(...args),
      finalizeInvoice: (...args: unknown[]) =>
        stripeInvoicesFinalizeMock(...args),
      list: (...args: unknown[]) => stripeInvoicesListMock(...args),
      listLineItems: (...args: unknown[]) =>
        stripeInvoicesListLineItemsMock(...args),
    };

    subscriptions = {
      update: (...args: unknown[]) => stripeSubscriptionsUpdateMock(...args),
    };

    constructor(secretKey: string, options?: unknown) {
      stripeConstructorMock(secretKey, options);
    }
  },
}));

vi.mock("@/config/env", () => ({
  getEnv: () => ({
    STRIPE_CREDIT_PRODUCT_ID: "prod_credit",
    STRIPE_SECRET_KEY: "sk_test_core",
  }),
  getWebAppBaseUrl: () => "https://app.sokosumi.test",
}));

describe("stripeClient", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    stripeCustomersCreateMock.mockResolvedValue({ id: "cus_123" });
  });

  it("creates a Stripe client with the configured secret key", async () => {
    await import("./stripe.client");

    expect(stripeConstructorMock).toHaveBeenCalledWith("sk_test_core", {
      maxNetworkRetries: 0,
    });
  });

  /** The SDK's list answer: its iterator reads every page, `data` the first. */
  function stripePages(...pages: unknown[][]) {
    return {
      data: pages[0],
      async *[Symbol.asyncIterator]() {
        for (const page of pages) yield* page;
      },
    };
  }

  it("finds the invoices a payment intent paid, on every page", async () => {
    stripeInvoicePaymentsListMock.mockReturnValue(
      stripePages(
        [
          { amount_paid: 500, invoice: "in_1" },
          { amount_paid: 0, invoice: "in_nothing_paid" },
          { amount_paid: null, invoice: "in_not_paid" },
        ],
        [{ amount_paid: 1, invoice: { id: "in_2" } }],
      ),
    );
    const { stripeClient } = await import("./stripe.client");

    expect(await stripeClient.getInvoiceIdsOfPaymentIntent("pi_1")).toEqual([
      "in_1",
      "in_2",
    ]);
    expect(stripeInvoicePaymentsListMock).toHaveBeenCalledWith({
      payment: { type: "payment_intent", payment_intent: "pi_1" },
      status: "paid",
      limit: 100,
    });
  });

  it.each([
    ["untouched", 1000, { amount_refunded: 0, disputed: false }, false],
    ["partly refunded", 1000, { amount_refunded: 1, disputed: false }, true],
    ["for nothing", 0, { amount_refunded: 1, disputed: true }, false],
    ["not paid", null, { amount_refunded: 1, disputed: true }, false],
  ])(
    "reads a payment on the second page that is %s",
    async (_name, amount_paid, charge, returned) => {
      stripeInvoicePaymentsListMock.mockReturnValue(
        stripePages(
          [
            {
              amount_paid: 1000,
              payment: { type: "payment_record", payment_record: "pr_1" },
            },
          ],
          [
            {
              amount_paid,
              payment: {
                type: "payment_intent",
                payment_intent: { latest_charge: charge },
              },
            },
          ],
        ),
      );
      const { stripeClient } = await import("./stripe.client");

      expect(await stripeClient.isInvoicePaymentReturned("in_1")).toBe(
        returned,
      );
      expect(stripeInvoicePaymentsListMock).toHaveBeenCalledWith({
        invoice: "in_1",
        status: "paid",
        limit: 100,
        expand: [
          "data.payment.payment_intent.latest_charge",
          "data.payment.charge",
        ],
      });
    },
  );

  const REFUNDED = { id: "ch_1", amount_refunded: 1, disputed: false };

  it.each([
    [
      "an unexpanded payment intent",
      { type: "payment_intent", payment_intent: "pi_1" },
    ],
    [
      "an unexpanded charge of its payment intent",
      { type: "payment_intent", payment_intent: { latest_charge: "ch_1" } },
    ],
    ["a direct charge", { type: "charge", charge: REFUNDED }],
    ["an unexpanded direct charge", { type: "charge", charge: "ch_1" }],
  ])("reads the return of a payment with %s", async (_name, payment) => {
    stripeInvoicePaymentsListMock.mockReturnValue(
      stripePages([{ amount_paid: 1000, payment }]),
    );
    stripePaymentIntentsRetrieveMock.mockResolvedValue({
      latest_charge: REFUNDED,
    });
    stripeChargesRetrieveMock.mockResolvedValue(REFUNDED);
    const { stripeClient } = await import("./stripe.client");

    expect(await stripeClient.isInvoicePaymentReturned("in_1")).toBe(true);
  });

  it.each([
    { type: "payment_intent", payment_intent: null },
    { type: "payment_intent", payment_intent: { latest_charge: null } },
    { type: "charge" },
  ])("throws when it cannot read the charge of %o", async (payment) => {
    stripeInvoicePaymentsListMock.mockReturnValue(
      stripePages([{ amount_paid: 1000, payment }]),
    );
    const { stripeClient } = await import("./stripe.client");

    await expect(stripeClient.isInvoicePaymentReturned("in_1")).rejects.toThrow(
      "Stripe shows no charge",
    );
  });

  it.each([
    [["needs_response"], true],
    [["lost"], true],
    [["won"], false],
    [["warning_closed"], false],
    [["won", "under_review"], true],
    [[], true],
  ])(
    "reads a payment with disputes %j as returned: %s",
    async (statuses, returned) => {
      stripeInvoicePaymentsListMock.mockReturnValue(
        stripePages([
          {
            amount_paid: 1000,
            payment: {
              type: "charge",
              charge: { id: "ch_1", amount_refunded: 0, disputed: true },
            },
          },
        ]),
      );
      stripeDisputesListMock.mockResolvedValue({
        data: statuses.map((status) => ({ status })),
      });
      const { stripeClient } = await import("./stripe.client");

      expect(await stripeClient.isInvoicePaymentReturned("in_1")).toBe(
        returned,
      );
      expect(stripeDisputesListMock).toHaveBeenCalledWith({
        charge: "ch_1",
        limit: 100,
      });
    },
  );

  it("reads whether a dispute is won by now", async () => {
    stripeDisputesRetrieveMock
      .mockResolvedValueOnce({ status: "won" })
      .mockResolvedValueOnce({ status: "needs_response" });
    const { stripeClient } = await import("./stripe.client");

    expect(await stripeClient.isDisputeWon("dp_1")).toBe(true);
    expect(await stripeClient.isDisputeWon("dp_1")).toBe(false);
  });

  it("finds the invoice a direct charge paid among the customer's paid ones", async () => {
    const paidBy = (charge: string | { id: string }, amount_paid = 500) => ({
      amount_paid,
      payment: { type: "charge", charge },
    });
    stripeChargesRetrieveMock.mockResolvedValue({
      created: 1_800_000_000,
      customer: "cus_1",
      payment_intent: null,
    });
    stripeInvoicesListMock.mockReturnValue(
      stripePages(
        [
          {
            id: "in_other",
            payments: { data: [paidBy("ch_2")], has_more: false },
          },
          {
            id: "in_unpaid_part",
            payments: { data: [paidBy("ch_1", 0)], has_more: false },
          },
        ],
        [
          {
            id: "in_1",
            payments: { data: [paidBy({ id: "ch_1" })], has_more: false },
          },
          {
            id: "in_many",
            payments: { data: [paidBy("ch_2")], has_more: true },
          },
        ],
      ),
    );
    stripeInvoicePaymentsListMock.mockReturnValue(
      stripePages([paidBy("ch_2")], [paidBy("ch_1")]),
    );
    const { stripeClient } = await import("./stripe.client");

    expect(await stripeClient.getInvoiceIdsOfCharge("ch_1")).toEqual([
      "in_1",
      "in_many",
    ]);
    expect(stripeInvoicesListMock).toHaveBeenCalledWith({
      customer: "cus_1",
      status: "paid",
      created: { lte: 1_800_000_000 },
      limit: 100,
      expand: ["data.payments"],
    });
  });

  it("reads every page of an invoice's lines", async () => {
    stripeInvoicesListLineItemsMock.mockReturnValue(
      stripePages([{ id: "il_1" }], [{ id: "il_2" }]),
    );
    const { stripeClient } = await import("./stripe.client");

    expect(await stripeClient.listInvoiceLines("in_1")).toEqual([
      { id: "il_1" },
      { id: "il_2" },
    ]);
  });

  it("creates a user customer with user metadata and idempotency", async () => {
    const { stripeClient } = await import("./stripe.client");

    await stripeClient.createUserCustomer({
      email: "andreas@example.com",
      name: "Andreas",
      userId: "user_123",
    });

    expect(stripeCustomersCreateMock).toHaveBeenCalledWith(
      {
        email: "andreas@example.com",
        metadata: {
          customerType: "user",
          userId: "user_123",
        },
        name: "Andreas",
      },
      {
        idempotencyKey: "user-user_123",
      },
    );
  });

  it("creates an organization customer with optional request options", async () => {
    const { stripeClient } = await import("./stripe.client");

    await stripeClient.createOrganizationCustomer(
      {
        name: "Sokosumi Org",
        organizationId: "org_123",
        slug: "sokosumi-org",
      },
      {
        timeout: 2500,
      },
    );

    expect(stripeCustomersCreateMock).toHaveBeenCalledWith(
      {
        metadata: {
          customerType: "organization",
          organizationId: "org_123",
          organizationSlug: "sokosumi-org",
        },
        name: "Sokosumi Org",
      },
      {
        idempotencyKey: "organization-org_123",
        timeout: 2500,
      },
    );
  });

  it("deletes a Stripe customer", async () => {
    stripeCustomersDelMock.mockResolvedValue({
      id: "cus_123",
      deleted: true,
      object: "customer",
    });
    const { stripeClient } = await import("./stripe.client");

    await stripeClient.deleteCustomer("cus_123");

    expect(stripeCustomersDelMock).toHaveBeenCalledWith(
      "cus_123",
      undefined,
      undefined,
    );
  });

  it("forwards request options as Stripe customers.del options", async () => {
    stripeCustomersDelMock.mockResolvedValue({
      id: "cus_123",
      deleted: true,
      object: "customer",
    });
    const { stripeClient } = await import("./stripe.client");

    await stripeClient.deleteCustomer("cus_123", { timeout: 2500 });

    expect(stripeCustomersDelMock).toHaveBeenCalledWith("cus_123", undefined, {
      timeout: 2500,
    });
  });

  it("returns null when a coupon lookup fails", async () => {
    stripeCouponsRetrieveMock.mockRejectedValue(new Error("missing"));
    const { stripeClient } = await import("./stripe.client");

    await expect(stripeClient.getCouponById("coupon_gone")).resolves.toBeNull();
  });

  it("previews a quantity change with the same tax and proration as applying it", async () => {
    stripeInvoicesCreatePreviewMock.mockResolvedValue({ amount_due: 1234 });
    const { stripeClient } = await import("./stripe.client");

    await expect(
      stripeClient.previewSubscriptionItemQuantity("sub_1", "si_1", 3),
    ).resolves.toEqual({ amount_due: 1234 });

    expect(stripeInvoicesCreatePreviewMock).toHaveBeenCalledWith(
      {
        automatic_tax: { enabled: true },
        subscription: "sub_1",
        subscription_details: {
          items: [{ id: "si_1", quantity: 3 }],
          proration_behavior: "always_invoice",
        },
      },
      undefined,
    );
  });

  it("previews the next invoice at a quantity even when a cancellation is scheduled", async () => {
    stripeInvoicesCreatePreviewMock.mockResolvedValue({ total: 14875 });
    const { stripeClient } = await import("./stripe.client");

    await expect(
      stripeClient.previewSubscriptionRenewalAtQuantity("sub_1", "si_1", 5),
    ).resolves.toEqual({ total: 14875 });

    expect(stripeInvoicesCreatePreviewMock).toHaveBeenCalledWith(
      {
        automatic_tax: { enabled: true },
        subscription: "sub_1",
        subscription_details: {
          cancel_at: "",
          items: [{ id: "si_1", quantity: 5 }],
          proration_behavior: "none",
        },
      },
      undefined,
    );
  });

  it("previews a renewal through a schedule without a top-level tax setting", async () => {
    stripeInvoicesCreatePreviewMock.mockResolvedValue({ total: 8925 });
    const { stripeClient } = await import("./stripe.client");
    const phases = [{ items: [{ price: "price_1", quantity: 3 }] }];

    await stripeClient.previewSubscriptionScheduleRenewal(
      "sub_sched_1",
      phases,
    );

    expect(stripeInvoicesCreatePreviewMock).toHaveBeenCalledWith(
      {
        schedule: "sub_sched_1",
        schedule_details: {
          end_behavior: "release",
          phases,
          proration_behavior: "none",
        },
      },
      undefined,
    );
  });

  it("enables automatic tax when updating subscription item quantity", async () => {
    stripeSubscriptionsUpdateMock.mockResolvedValue({ id: "sub_1" });
    const { stripeClient } = await import("./stripe.client");

    await stripeClient.updateSubscriptionItemQuantity("sub_1", "si_1", 3);

    expect(stripeSubscriptionsUpdateMock).toHaveBeenCalledWith(
      "sub_1",
      expect.objectContaining({
        automatic_tax: { enabled: true },
        items: [
          {
            id: "si_1",
            quantity: 3,
          },
        ],
        payment_behavior: "error_if_incomplete",
        proration_behavior: "always_invoice",
      }),
      undefined,
    );
  });

  it("prefers a eur credit price over usd regardless of list order", async () => {
    stripePricesListMock.mockResolvedValue({
      data: [
        {
          id: "price_usd",
          currency: "usd",
          unit_amount: 100,
          unit_amount_decimal: "100",
        },
        {
          id: "price_eur",
          currency: "eur",
          unit_amount: 120,
          unit_amount_decimal: "120",
        },
      ],
    });
    const { stripeClient } = await import("./stripe.client");

    const price = await stripeClient.getPriceByLookupKey(
      "credits_100" as never,
    );

    expect(price).toEqual({
      id: "price_eur",
      amountPerCredit: 120,
      currency: "eur",
    });
  });

  it("keeps Stripe's answer out of the log for a price by lookup key", async () => {
    const errors = expectCoreLogWhys(
      "error",
      "Stripe did not return a credit price for a lookup key",
      ["Reading the credit price for a lookup key from Stripe failed"],
    );
    const stripeError = Object.assign(
      new Error("No such price: 'Ada private pricing note'"),
      { statusCode: 404 },
    );
    stripePricesListMock.mockRejectedValue(stripeError);
    const { stripeClient } = await import("./stripe.client");

    await expect(
      stripeClient.getPriceByLookupKey("credits_100" as never),
    ).rejects.toBe(stripeError);

    expect(errors[0]?.cause).toBeUndefined();
    expect(errors[0]?.event).toMatchObject({
      provider: "stripe",
      failure: { errorName: "Error", status: 404 },
    });
    expect(JSON.stringify(coreLogEvents())).not.toContain("Ada private");
  });

  it("creates credit checkout sessions with the configured web origin only", async () => {
    stripeCheckoutSessionsCreateMock.mockResolvedValue({
      id: "cs_123",
      url: "https://checkout.stripe.com/c/pay/cs_123",
    });
    const { stripeClient } = await import("./stripe.client");

    await stripeClient.createCreditCheckoutSession({
      stripeCustomerId: "cus_1",
      userId: "user_1",
      organizationId: null,
      credits: 1000,
      price: {
        id: "price_credits",
        amountPerCredit: 120,
        currency: "eur",
      },
      returnPath: "/billing?tab=credits",
    });

    expect(stripeCheckoutSessionsCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        automatic_tax: { enabled: true },
        success_url:
          "https://app.sokosumi.test/billing?tab=credits&session_id={CHECKOUT_SESSION_ID}",
        cancel_url: "https://app.sokosumi.test/billing?tab=credits&cancel=true",
      }),
    );
  });

  it("does not put ttl_days metadata on paid credit checkout sessions", async () => {
    stripeCheckoutSessionsCreateMock.mockResolvedValue({
      id: "cs_123",
      url: "https://checkout.stripe.com/c/pay/cs_123",
    });
    const { stripeClient } = await import("./stripe.client");

    await stripeClient.createCreditCheckoutSession({
      stripeCustomerId: "cus_1",
      userId: "user_1",
      organizationId: "org_1",
      credits: 1000,
      price: {
        id: "price_credits",
        amountPerCredit: 120,
        currency: "eur",
      },
    });

    expect(stripeCheckoutSessionsCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        invoice_creation: {
          enabled: true,
          invoice_data: {
            metadata: expect.not.objectContaining({
              ttl_days: expect.anything(),
            }),
          },
        },
        metadata: expect.not.objectContaining({ ttl_days: expect.anything() }),
      }),
    );
  });
});

describe("stripeClient.createAdminInvoice", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    stripeInvoicesCreateMock.mockResolvedValue({ id: "in_1" });
    stripeInvoiceItemsCreateMock.mockResolvedValue({ id: "ii_1" });
    stripeInvoicesFinalizeMock.mockResolvedValue({
      id: "in_1",
      status: "open",
    });
  });

  it("bills the line item against the product price and discounts the item", async () => {
    const { stripeClient } = await import("./stripe.client");

    await stripeClient.createAdminInvoice({
      customerId: "cus_1",
      credits: 1000,
      priceId: "price_credit",
      currency: "eur",
      couponId: "coupon_support",
    });

    // The invoice is created empty, so the discount must NOT sit on the invoice
    // (it would compute against €0); it belongs on the product-priced line item
    // so a product-scoped coupon applies.
    expect(stripeInvoicesCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        automatic_tax: { enabled: true },
      }),
    );
    expect(stripeInvoicesCreateMock).toHaveBeenCalledWith(
      expect.not.objectContaining({
        discounts: expect.anything(),
      }),
    );
    expect(stripeInvoiceItemsCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        invoice: "in_1",
        pricing: { price: "price_credit" },
        quantity: 1000,
        discounts: [{ coupon: "coupon_support" }],
      }),
    );
  });

  it("omits the discount when no coupon is provided", async () => {
    const { stripeClient } = await import("./stripe.client");

    await stripeClient.createAdminInvoice({
      customerId: "cus_1",
      credits: 1000,
      priceId: "price_credit",
      currency: "eur",
    });

    expect(stripeInvoiceItemsCreateMock.mock.calls[0]?.[0]).not.toHaveProperty(
      "discounts",
    );
  });

  it("retrieves a Stripe customer by id", async () => {
    stripeCustomersRetrieveMock.mockResolvedValue({
      deleted: false,
      id: "cus_1",
      metadata: { customerType: "user", userId: "user_1" },
    });
    const { stripeClient } = await import("./stripe.client");

    await expect(stripeClient.retrieveCustomer("cus_1")).resolves.toEqual({
      deleted: false,
      id: "cus_1",
      metadata: { customerType: "user", userId: "user_1" },
    });
    expect(stripeCustomersRetrieveMock).toHaveBeenCalledWith(
      "cus_1",
      {},
      undefined,
    );
  });

  it("retrieves billing details with expanded tax ids", async () => {
    stripeCustomersRetrieveMock.mockResolvedValue({
      id: "cus_1",
      email: "billing@example.com",
      deleted: false,
      address: {
        line1: "123 Main St",
        line2: null,
        city: "Berlin",
        state: null,
        postal_code: "10115",
        country: "DE",
      },
      tax_ids: {
        data: [
          {
            id: "txi_1",
            type: "eu_vat",
            value: "DE123456789",
            country: "DE",
            verification: { status: "verified" },
          },
        ],
      },
    });
    const { stripeClient } = await import("./stripe.client");

    await expect(
      stripeClient.retrieveCustomerBillingDetails("cus_1"),
    ).resolves.toEqual({
      stripeCustomerId: "cus_1",
      email: "billing@example.com",
      address: {
        line1: "123 Main St",
        line2: null,
        city: "Berlin",
        state: null,
        postalCode: "10115",
        country: "DE",
      },
      taxIds: [
        {
          id: "txi_1",
          type: "eu_vat",
          value: "DE123456789",
          country: "DE",
          verificationStatus: "verified",
        },
      ],
    });
    expect(stripeCustomersRetrieveMock).toHaveBeenCalledWith(
      "cus_1",
      { expand: ["tax_ids"] },
      undefined,
    );
  });

  it("returns partial billing address when stripe address is incomplete", async () => {
    stripeCustomersRetrieveMock.mockResolvedValue({
      id: "cus_1",
      email: null,
      deleted: false,
      address: {
        line1: "123 Main St",
        line2: null,
        city: null,
        state: null,
        postal_code: null,
        country: null,
      },
      tax_ids: { data: [] },
    });
    const { stripeClient } = await import("./stripe.client");

    await expect(
      stripeClient.retrieveCustomerBillingDetails("cus_1"),
    ).resolves.toEqual({
      stripeCustomerId: "cus_1",
      email: null,
      address: {
        line1: "123 Main St",
        line2: null,
        city: "",
        state: null,
        postalCode: "",
        country: "",
      },
      taxIds: [],
    });
  });

  it("returns empty billing details when stripe customer was deleted", async () => {
    stripeCustomersRetrieveMock.mockResolvedValue({
      id: "cus_1",
      deleted: true,
    });
    const { stripeClient } = await import("./stripe.client");

    await expect(
      stripeClient.retrieveCustomerBillingDetails("cus_1"),
    ).resolves.toEqual({
      stripeCustomerId: null,
      email: null,
      address: null,
      taxIds: [],
    });
  });
});
