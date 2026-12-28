import { beforeEach, expect, it, vi } from "vitest";
import {
  createAdCheckout,
  disputeAdOrder,
  grantAdPurchase,
  isAdPurchase,
  monthlyAdGrant,
  reverseAdOrder,
} from "./cmo-ad-payment.service";

type Row = {
  id: string;
  projectId: string;
  userId: string;
  amountCents: number;
  checkoutId: string | null;
  polarOrderId: string | null;
  paidAt: Date | null;
  reversedAt: Date | null;
};
const m = vi.hoisted(() => ({
  rows: new Map<string, Row>(),
  account: vi.fn(),
  reconcile: vi.fn(),
  stop: vi.fn(),
  create: vi.fn(),
  checkout: vi.fn(),
  order: vi.fn(),
  report: vi.fn(),
  project: vi.fn(),
  payer: vi.fn(),
}));
vi.mock("@sentry/node", () => ({ captureMessage: m.report }));
vi.mock("@/config/env", () => ({
  getEnv: () => ({ CMO_AD_POLAR_PRODUCT_ID: "extra" }),
}));
vi.mock("@/config/cors-allow-origin", () => ({
  isFirstPartyAppUrl: (url: string) =>
    url.startsWith("https://cmo.example.com/"),
}));
vi.mock("@/clients/polar.client", () => ({
  getPolarProduct: async () => ({
    id: "extra",
    is_archived: false,
    is_recurring: false,
    metadata: { kind: "ad-credits" },
  }),
  createPolarAdCheckout: m.create,
  getPolarCheckout: m.checkout,
  getPolarOrder: m.order,
}));
vi.mock("./cmo-checkout.service", () => ({
  polarCustomerFor: async () => ({
    customerId: "customer",
    customerEmail: "owner@example.com",
  }),
}));
vi.mock("./cmo-ad-renewal.service", () => ({ reconcileAdRefill: m.reconcile }));
vi.mock("./cmo-managed-spend.service", () => ({ stopManagedSpend: m.stop }));
vi.mock("./cmo-managed-campaign.service", () => ({}));
vi.mock("@/lib/db/prisma", () => {
  function find(where: Partial<Row>) {
    return [...m.rows.values()].find((row) =>
      Object.entries(where).every(([key, v]) => row[key as keyof Row] === v),
    );
  }
  return {
    default: {
      project: {
        findUnique: m.payer,
        findFirst: m.project,
      },
      cmoManagedAds: { findUnique: m.account },
      polarSubscription: { findFirst: async () => ({ id: "sub" }) },
      cmoAdPayment: {
        upsert: async ({ create }: { create: Row }) => {
          if (!m.rows.has(create.id))
            m.rows.set(create.id, {
              ...create,
              paidAt: null,
              checkoutId: null,
              polarOrderId: null,
              reversedAt: null,
            });
          return m.rows.get(create.id);
        },
        findUnique: async ({ where }: { where: Partial<Row> }) => find(where),
        updateMany: async ({
          where,
          data,
        }: {
          where: Partial<Row>;
          data: Partial<Row>;
        }) => {
          const row = find(where);
          if (row) Object.assign(row, data);
          return { count: row ? 1 : 0 };
        },
      },
    },
  };
});
const request = {
  projectId: "project",
  userId: "owner",
  requestId: "11111111-1111-4111-8111-111111111111",
  amountCents: 5000,
  returnUrl: "https://cmo.example.com/budget",
};
const metadata = {
  projectId: "project",
  userId: "owner",
  organizationId: "org",
  kind: "ad-credits",
  adPaymentId: request.requestId,
};
const session = {
  id: "checkout",
  status: "open",
  currency: "usd",
  customer_id: "customer",
  product_id: "extra",
  amount: 5000,
  discount_amount: 0,
  metadata,
  url: "https://checkout.example.com/session",
};
const at = new Date("2026-12-01T10:00:00Z");
function order(changes: Record<string, unknown> = {}) {
  return {
    id: "order",
    checkout_id: "checkout",
    customer: { id: "customer", external_id: "org" },
    customer_id: "customer",
    product_id: "extra",
    product: { id: "extra", metadata: { kind: "ad-credits" } },
    metadata,
    billing_reason: "purchase",
    subscription_id: null,
    status: "paid",
    paid: true,
    currency: "usd",
    subtotal_amount: 5000,
    discount_id: null,
    discount_amount: 0,
    net_amount: 5000,
    total_amount: 6000,
    tax_amount: 1000,
    refunded_amount: 0,
    refunded_tax_amount: 0,
    ...changes,
  } as unknown as Parameters<typeof grantAdPurchase>[0];
}
function payment() {
  return m.rows.get(request.requestId);
}
beforeEach(() => {
  vi.resetAllMocks();
  m.rows.clear();
  m.payer.mockResolvedValue({
    workspace: { organizationId: "org" },
    polarSubscriptions: [],
  });
  m.create.mockResolvedValue(session);
  m.checkout.mockResolvedValue(session);
  m.project.mockResolvedValue({ id: "project" });
  m.order.mockResolvedValue(order());
});
it("binds a single hosted checkout, blocks changed retries and waits for payment", async () => {
  expect(await createAdCheckout(request)).toBe(session.url);
  expect(await createAdCheckout(request)).toBe(session.url);
  expect(payment()?.paidAt).toBeNull();
  expect(m.create).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ amountCents: 5000, metadata }),
  );
  await expect(
    createAdCheckout({ ...request, amountCents: 10000 }),
  ).rejects.toThrow();
  await expect(
    createAdCheckout({ ...request, projectId: "other" }),
  ).rejects.toThrow();
});
it("rejects a mismatched checkout before exposing a payment link", async () => {
  m.create.mockResolvedValue({ ...session, amount: 6000 });
  await expect(createAdCheckout(request)).rejects.toThrow();
  expect(payment()?.checkoutId).toBeNull();
});
it("credits the pre-tax amount once and leaves ordinary work packs alone", async () => {
  await createAdCheckout(request);
  expect(isAdPurchase(order())).toBe(true);
  expect(
    isAdPurchase(
      order({
        product_id: "top",
        metadata: { kind: "top-up" },
        product: { metadata: { kind: "top-up" } },
      }),
    ),
  ).toBe(false);
  await grantAdPurchase(order(), at);
  await grantAdPurchase(order(), new Date(at.getTime() + 1000));
  expect(payment()).toMatchObject({
    paidAt: at,
    amountCents: 5000,
    polarOrderId: "order",
  });
});
it.each([
  { currency: "eur" },
  { checkout_id: "other" },
  { product_id: "wrong" },
  { net_amount: 4999 },
  { paid: false },
  { total_amount: 5000 },
  { discount_amount: 10 },
  { refunded_amount: 1 },
  { metadata: { ...metadata, userId: "other" } },
  { metadata: { ...metadata, projectId: "other" } },
  { customer: { id: "customer", external_id: "other" } },
  { subscription_id: "sub" },
])("rejects %o", async (changes) => {
  await createAdCheckout(request);
  await grantAdPurchase(order(changes), at);
  expect(payment()?.paidAt).toBeNull();
  expect(m.report).toHaveBeenCalled();
});
it("refuses a project moved to a different organization", async () => {
  await createAdCheckout(request);
  m.project.mockResolvedValue(null);
  await grantAdPurchase(order(), at);
  expect(payment()?.paidAt).toBeNull();
});
it("fences an early dispute even if the paid event arrives later", async () => {
  await createAdCheckout(request);
  await disputeAdOrder("order", at);
  await grantAdPurchase(order(), at);
  expect(payment()).toMatchObject({ paidAt: null, reversedAt: at });
});
it("retries a failed stop on partial refund without reviving the payment", async () => {
  await createAdCheckout(request);
  await grantAdPurchase(order(), at);
  m.stop.mockRejectedValueOnce(new Error("timeout"));
  const refund = order({ refunded_amount: 100 });
  await expect(reverseAdOrder(refund, at)).rejects.toThrow("timeout");
  expect(payment()?.reversedAt).toEqual(at);
  await reverseAdOrder(refund, at);
  expect(m.stop).toHaveBeenCalledTimes(2);
});

it("accepts a discount against the plan share only when the ad share is fully paid", () => {
  const invoice = order({
    units: 51,
    product_id: "archived",
    product: {
      id: "archived",
      metadata: {
        kind: "ad-plan",
        tier: "starter",
        credits: 1000,
        basePriceCents: 20000,
      },
    },
    subscription_id: "sub",
    subscription: {
      id: "sub",
      customer_id: "customer",
      recurring_interval: "month",
      metadata: { userId: "owner" },
    },
    billing_reason: "subscription_cycle",
    subtotal_amount: 25000,
    discount_amount: 20000,
  });
  expect(
    monthlyAdGrant(
      {
        ...invoice,
        units: 1,
        subtotal_amount: 20000,
        discount_amount: 0,
        net_amount: 20000,
        total_amount: 21000,
      },
      "org",
    ),
  ).toMatchObject({ amountCents: 0, refillSubscriptionId: "sub" });
  for (const units of [null, 0, 50, 2502])
    expect(() => monthlyAdGrant({ ...invoice, units }, "org")).toThrow(
      "paid monthly",
    );
  expect(monthlyAdGrant(invoice, "org")).toMatchObject({ amountCents: 5000 });
  const prorated = order({
    ...invoice,
    items: [
      { proration: true, amount: -1000 },
      { proration: true, amount: 1001 },
      { proration: false, amount: 25000 },
    ],
    subtotal_amount: 25001,
    net_amount: 5001,
    total_amount: 6001,
  });
  expect(monthlyAdGrant(prorated, "org")).toMatchObject({ amountCents: 5000 });
  expect(() =>
    monthlyAdGrant(
      {
        ...invoice,
        discount_amount: 20001,
        net_amount: 4999,
        total_amount: 5999,
      },
      "org",
    ),
  ).toThrow("paid monthly");
});

it("uses the paid renewal line when Polar returns null units and a later subscription", () => {
  const line = {
    amount: 60100,
    proration: false,
    product_price_id: "growth-price",
    start_timestamp: "2026-11-21T00:00:00Z",
    end_timestamp: "2026-12-21T00:00:00Z",
  };
  const invoice = order({
    billing_reason: "subscription_cycle",
    units: null,
    product_id: "growth",
    product: {
      id: "growth",
      metadata: {
        kind: "ad-plan",
        tier: "growth",
        credits: "25000",
        basePriceCents: "50000",
      },
    },
    subscription_id: "sub",
    subscription: {
      id: "sub",
      units: 1,
      customer_id: "customer",
      recurring_interval: "month",
      metadata: { userId: "owner", marketingRefill: "true" },
    },
    subtotal_amount: 60100,
    net_amount: 60100,
    total_amount: 61100,
    items: [
      { proration: true, amount: -50000 },
      { proration: true, amount: 50000 },
      line,
    ],
  });
  expect(monthlyAdGrant(invoice, "org")?.amountCents).toBe(10100);
  expect(
    monthlyAdGrant(
      order({
        ...invoice,
        items: [{ ...line, amount: 50000 }],
        subtotal_amount: 50000,
        net_amount: 50000,
        total_amount: 51000,
      }),
      "org",
    )?.amountCents,
  ).toBe(0);
  for (const changes of [
    { billing_reason: "subscription_create" },
    { items: [line, { ...line, amount: 0 }] },
    { items: [{ ...line, start_timestamp: null }] },
    { items: [{ ...line, amount: 60000 }] },
    {
      items: [{ ...line, amount: 60001 }],
      subtotal_amount: 60001,
      net_amount: 60001,
      total_amount: 61001,
    },
  ]) {
    expect(() =>
      monthlyAdGrant(order({ ...invoice, ...changes }), "org"),
    ).toThrow("paid monthly");
  }
});

it("recomputes a pending refill after a one-time payment even on a webhook retry", async () => {
  await createAdCheckout(request);
  m.account.mockResolvedValue({ refillSubscriptionId: "sub" });
  m.reconcile.mockRejectedValueOnce(new Error("Polar timeout"));
  await expect(grantAdPurchase(order(), at)).rejects.toThrow("Polar timeout");
  await grantAdPurchase(order(), at);
  expect(m.reconcile).toHaveBeenCalledTimes(2);
  expect(m.reconcile).toHaveBeenCalledWith("project", expect.any(Date));
  expect(m.rows.size).toBe(1);
});

it("does not start an extra checkout while Polar can retry an issued invoice", async () => {
  m.payer.mockResolvedValue({
    workspace: { organizationId: "org" },
    managedAds: { refillSubscriptionId: "past-due" },
    polarSubscriptions: [{ polarSubscriptionId: "past-due" }],
  });
  await expect(createAdCheckout(request)).rejects.toThrow("overdue");
  expect(m.create).not.toHaveBeenCalled();
  expect(m.rows.size).toBe(0);
});
