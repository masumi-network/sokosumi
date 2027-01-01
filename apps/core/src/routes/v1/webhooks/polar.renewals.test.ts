import { OpenAPIHono } from "@hono/zod-openapi";
import { ok } from "neverthrow";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import type { EnvVariables } from "@/lib/hono";

import router from "./index";

/**
 * A monthly CMO subscription after its first payment: renewals, a failed
 * renewal and its late collection, cancel, uncancel and revoke (ADR 0068).
 */

/** Credits are stored as cents, base 10^10 (docs/agents/core-credits.md#credit-conversion). */
const CENTS_PER_CREDIT = 10_000_000_000n;

const m = vi.hoisted(() => ({
  verifyPolarWebhook: vi.fn(),
  reconcile: vi.fn(),
  reward: vi.fn(),
  captureMessage: vi.fn(),
  prisma: {
    cmoAdPayment: { findFirst: vi.fn(), create: vi.fn() },
    cmoManagedAds: { upsert: vi.fn(), update: vi.fn(), findUnique: vi.fn() },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
    polarSubscription: {
      create: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    project: { findFirst: vi.fn() },
    sokoBot: { findFirst: vi.fn(), updateMany: vi.fn() },
    task: { findMany: vi.fn() },
    transaction: { create: vi.fn() },
  },
}));

vi.mock("@/helpers/cmo-waitlist", () => ({
  rewardCmoReferrerForPaidOrder: m.reward,
}));
vi.mock("@/services/cmo-ad-renewal.service", () => ({
  reconcileAdRefill: m.reconcile,
}));
vi.mock("@/services/cmo-ads.service", () => ({
  withAdLock: async (_: string, run: () => Promise<void>) => run(),
}));
vi.mock("@/clients/polar.client", () => ({
  verifyPolarWebhook: m.verifyPolarWebhook,
}));
vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: vi.fn(), verifyApiKey: vi.fn() } },
}));
vi.mock("@/lib/db/prisma", () => ({ default: m.prisma }));
vi.mock("@sentry/node", () => ({
  captureException: vi.fn(),
  captureMessage: m.captureMessage,
}));

const ORGANIZATION_ID = "org_1";
const PROJECT_ID = "0190a000-0000-7000-8000-000000000001";
/** The row the first order stored; a renewal carries no checkout metadata. */
const ROW = {
  id: "0190a000-0000-7000-8000-0000000000aa",
  projectId: PROJECT_ID,
  organizationId: ORGANIZATION_ID,
};
const PLAN_PRODUCT = {
  id: "prod_growth_month",
  name: "Growth",
  metadata: { kind: "plan", tier: "growth", credits: "25000" },
};
/** The second month, after Polar rolled the period over. */
const SUBSCRIPTION = {
  id: "sub_1",
  status: "active",
  product_id: PLAN_PRODUCT.id,
  recurring_interval: "month",
  current_period_start: "2026-12-13T10:00:00.000Z",
  current_period_end: "2027-01-13T10:00:00.000Z",
  cancel_at_period_end: false,
  ended_at: null,
};

function renewalPaid(
  timestamp = "2026-12-13T10:00:05.000Z",
  order: Record<string, unknown> = {},
) {
  return ok({
    type: "order.paid",
    timestamp,
    data: {
      id: "order_2",
      billing_reason: "subscription_cycle",
      metadata: {},
      customer: { id: "cus_1", external_id: ORGANIZATION_ID },
      product: PLAN_PRODUCT,
      subscription: SUBSCRIPTION,
      items: [],
      ...order,
    },
  });
}

function marketingOrder(refill: number, initial = false, dollar = false) {
  return renewalPaid(undefined, {
    ...(initial
      ? {
          billing_reason: "subscription_create",
          metadata: {
            userId: "owner",
            projectId: PROJECT_ID,
            organizationId: ORGANIZATION_ID,
          },
        }
      : {}),
    product: {
      ...PLAN_PRODUCT,
      id: "combo",
      metadata: {
        ...PLAN_PRODUCT.metadata,
        kind: "ad-plan",
        ...(!dollar && { refillUnitCents: "1" }),
        basePriceCents: "50000",
      },
    },
    product_id: "combo",
    units: 1 + refill / (dollar ? 100 : 1),
    subscription: {
      ...SUBSCRIPTION,
      customer_id: "cus_1",
      product_id: "combo",
      metadata: { userId: "owner", marketingRefill: "true" },
    },
    subscription_id: "sub_1",
    customer_id: "cus_1",
    status: "paid",
    paid: true,
    currency: "usd",
    subtotal_amount: 50000 + refill,
    net_amount: 50000 + refill,
    total_amount: 50000 + refill,
    discount_amount: 0,
    tax_amount: 0,
    refunded_amount: 0,
    refunded_tax_amount: 0,
  });
}

function subscriptionEvent(
  type: string,
  timestamp: string,
  subscription: Record<string, unknown> = {},
) {
  return ok({
    type,
    timestamp,
    data: {
      ...SUBSCRIPTION,
      metadata: {},
      customer: { id: "cus_1", external_id: ORGANIZATION_ID },
      product: PLAN_PRODUCT,
      pending_update: null,
      ...subscription,
    },
  });
}

/** The credit buckets the handler granted. */
function grants() {
  return m.prisma.transaction.create.mock.calls.map(
    ([args]) => args.data.sourceCreditBucket.create,
  );
}

/** The state the handler wrote to the stored subscription row. */
function storedState() {
  return m.prisma.polarSubscription.updateMany.mock.calls[0]?.[0];
}

function post() {
  const app = new OpenAPIHono<EnvVariables>();
  app.use("*", async (c, next) => {
    c.set("requestId", "polar_webhook_test");
    await next();
  });
  app.onError(errorHandler);
  app.route("/v1/webhooks", router);
  return app.request("http://localhost/v1/webhooks/polar", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "webhook-id": "msg_1",
      "webhook-timestamp": "1700000000",
      "webhook-signature": "v1,c2lnbmF0dXJl",
    },
    body: "{}",
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  m.prisma.$transaction.mockImplementation((run) => run(m.prisma));
  // The grant's locked subscription row, live, and its live Cuso.
  m.prisma.$queryRaw.mockResolvedValue([
    {
      projectId: PROJECT_ID,
      endedAt: null,
      lastPaidOrderId: null,
      lastPaidOrderRefundedAt: null,
    },
  ]);
  m.prisma.sokoBot.findFirst.mockResolvedValue({ id: "bot_1" });
  // The grant write-locks the live Cuso's row.
  m.prisma.sokoBot.updateMany.mockResolvedValue({ count: 1 });
  m.prisma.polarSubscription.updateMany.mockResolvedValue({ count: 1 });
  m.prisma.polarSubscription.findUnique.mockResolvedValue(ROW);
  m.prisma.task.findMany.mockResolvedValue([]);
  m.prisma.transaction.create.mockResolvedValue({ id: "tx_1" });
});

describe("POST /v1/webhooks/polar after the first payment", () => {
  describe("a paid renewal", () => {
    it("starts the first-order referral even when Polar cannot reset the next charge", async () => {
      m.prisma.cmoManagedAds.upsert.mockResolvedValue({
        monthlyCapCents: null,
      });
      m.verifyPolarWebhook.mockResolvedValue(marketingOrder(37500, true));
      m.reconcile.mockRejectedValueOnce(new Error("Polar unavailable"));
      await post();
      expect(m.reconcile).toHaveBeenCalledOnce();
      await vi.waitFor(() =>
        expect(m.reward).toHaveBeenCalledExactlyOnceWith({
          recipientUserId: "owner",
          polarOrderId: "order_2",
        }),
      );
    });
    it("runs the first-order referral again on a duplicate delivery", async () => {
      m.prisma.cmoManagedAds.upsert.mockResolvedValue({
        monthlyCapCents: null,
      });
      m.prisma.transaction.create.mockRejectedValue(
        Object.assign(new Error("Unique constraint failed"), {
          code: "P2002",
          meta: { target: ["referenceId", "referenceType"] },
        }),
      );
      m.verifyPolarWebhook.mockResolvedValue(marketingOrder(37500, true));
      await post();
      await vi.waitFor(() => expect(m.reward).toHaveBeenCalledOnce());
    });
    it.each([true, false])(
      "defaults to plan only if a cycle arrives before the first payment (dollar = %s)",
      async (dollar) => {
        m.prisma.cmoManagedAds.upsert.mockResolvedValue({
          monthlyCapCents: 5000,
          refillSubscriptionId: null,
        });
        m.verifyPolarWebhook.mockResolvedValue(
          marketingOrder(37500, false, dollar),
        );
        expect((await post()).status).toBe(200);
        const data = m.prisma.cmoManagedAds.update.mock.calls[0]?.[0].data;
        expect(data).toMatchObject({
          refillSubscriptionId: "sub_1",
          currentTargetCents: 0,
          nextTargetCents: 0,
        });
        expect(data.monthlyCapCents).toBeUndefined();
        expect(m.reconcile).toHaveBeenCalledOnce();
      },
    );
    it("credits a late first dollar payment without overriding a later $50 limit", async () => {
      m.prisma.cmoManagedAds.upsert.mockResolvedValue({
        monthlyCapCents: 5000,
        refillSubscriptionId: "sub_1",
        targetPeriodStart: new Date("2027-01-13"),
      });
      m.verifyPolarWebhook.mockResolvedValue(marketingOrder(37500, true, true));
      expect((await post()).status).toBe(200);
      expect(
        m.prisma.cmoAdPayment.create.mock.calls[0]?.[0].data.amountCents,
      ).toBe(37500);
      expect(m.prisma.cmoManagedAds.update).not.toHaveBeenCalled();
    });
    it("binds the whole-dollar initial purchase to its target", async () => {
      m.prisma.cmoManagedAds.upsert.mockResolvedValue({
        monthlyCapCents: null,
      });
      m.verifyPolarWebhook.mockResolvedValue(marketingOrder(37500, true, true));
      expect((await post()).status).toBe(200);
      expect(
        m.prisma.cmoManagedAds.update.mock.calls[0]?.[0].data,
      ).toMatchObject({
        refillSubscriptionId: "sub_1",
        currentTargetCents: 37500,
        nextTargetCents: 37500,
        monthlyCapCents: 37500,
      });
    });
    it.each([
      { refill: 10000, target: 37500 },
      { refill: 0, target: 37500 },
      { refill: 0, target: 15000 },
      { refill: 1234, target: 37500 },
      { refill: 10100, target: 37500, dollar: true },
      { refill: 100, target: 500, dollar: true },
      { refill: 0, target: 37500, dollar: true },
    ])(
      "credits only $refill cents while keeping the $target target",
      async ({ refill, target, dollar }) => {
        m.prisma.cmoManagedAds.upsert.mockResolvedValue({
          refillSubscriptionId: "sub_1",
          currentTargetCents: 37500,
          nextTargetCents: target,
          targetPeriodStart: new Date("2026-11-13"),
          monthlyCapCents: 37500,
        });
        m.verifyPolarWebhook.mockResolvedValue(
          marketingOrder(refill, false, dollar),
        );
        expect((await post()).status).toBe(200);
        expect(grants()).toHaveLength(1);
        expect(m.prisma.cmoAdPayment.create).toHaveBeenCalledTimes(
          refill ? 1 : 0,
        );
        if (refill)
          expect(
            m.prisma.cmoAdPayment.create.mock.calls[0]?.[0].data.amountCents,
          ).toBe(refill);
        expect(m.reconcile).toHaveBeenCalledTimes(refill ? 1 : 0);
        const data = m.prisma.cmoManagedAds.update.mock.calls[0]?.[0].data;
        expect(data).toMatchObject({
          currentTargetCents: target,
          nextTargetCents: target,
          refillSubscriptionId: "sub_1",
        });
        expect(data.monthlyCapCents ?? 37500).toBe(target);
      },
    );
    it.each([true, false])(
      "records the full ad purchase separately and protects newer caps (late = %s)",
      async (late) => {
        m.prisma.cmoManagedAds.upsert.mockResolvedValue({
          monthlyCapCents: 5000,
        });
        m.prisma.cmoAdPayment.findFirst.mockResolvedValue({
          periodStart: new Date(late ? "2027-01-13" : "2026-11-13"),
          amountCents: 5000,
        });
        m.verifyPolarWebhook.mockResolvedValue(
          renewalPaid(undefined, {
            product: {
              ...PLAN_PRODUCT,
              id: "combo",
              metadata: {
                ...PLAN_PRODUCT.metadata,
                kind: "ad-plan",
                basePriceCents: "50000",
              },
            },
            units: 101,
            product_id: "combo",
            subscription: {
              ...SUBSCRIPTION,
              customer_id: "cus_1",
              product_id: "combo",
              metadata: { userId: "owner" },
            },
            subscription_id: "sub_1",
            customer_id: "cus_1",
            status: "paid",
            paid: true,
            currency: "usd",
            subtotal_amount: 60000,
            net_amount: 60000,
            discount_amount: 0,
            total_amount: 72000,
            tax_amount: 12000,
            refunded_amount: 0,
            refunded_tax_amount: 0,
          }),
        );
        expect((await post()).status).toBe(200);
        expect(grants()[0].amount).toBe(25000n * CENTS_PER_CREDIT);
        expect(m.prisma.cmoAdPayment.create).toHaveBeenCalledExactlyOnceWith({
          data: {
            userId: "owner",
            projectId: PROJECT_ID,
            amountCents: 10000,
            polarOrderId: "order_2",
            periodStart: new Date(SUBSCRIPTION.current_period_start),
            paidAt: new Date("2026-12-13T10:00:05.000Z"),
          },
        });
        expect(m.prisma.cmoManagedAds.update).toHaveBeenCalledTimes(
          late ? 0 : 1,
        );
      },
    );
    it("grants the tier's monthly credits, keyed by that order, until its period ends", async () => {
      m.verifyPolarWebhook.mockResolvedValue(renewalPaid());

      const response = await post();

      expect(response.status).toBe(200);
      expect(grants()).toEqual([
        {
          amount: 25_000n * CENTS_PER_CREDIT,
          expiresAt: new Date("2027-01-13T10:00:00.000Z"),
          organizationId: ORGANIZATION_ID,
          projectId: PROJECT_ID,
          referenceId: "order_2:0",
          referenceNote: "Growth",
          referenceType: "POLAR_SUBSCRIPTION_MONTH",
          userId: null,
        },
      ]);
    });

    it("takes the month from the order's own line when the delivery is late", async () => {
      m.verifyPolarWebhook.mockResolvedValue(
        renewalPaid("2027-01-13T10:00:09.000Z", {
          items: [
            {
              proration: false,
              start_timestamp: "2026-12-13T10:00:00.000Z",
              end_timestamp: "2027-01-13T10:00:00.000Z",
            },
          ],
          subscription: {
            ...SUBSCRIPTION,
            current_period_start: "2027-01-13T10:00:00.000Z",
            current_period_end: "2027-02-13T10:00:00.000Z",
          },
        }),
      );

      await post();

      expect(grants()).toMatchObject([
        {
          expiresAt: new Date("2027-01-13T10:00:00.000Z"),
          referenceId: "order_2:0",
        },
      ]);
    });
  });

  describe("a renewal Polar could not collect", () => {
    it("grants nothing when the period rolls over without a paid order", async () => {
      m.verifyPolarWebhook.mockResolvedValue(
        subscriptionEvent("subscription.cycled", "2026-12-13T10:00:01.000Z"),
      );

      const response = await post();

      expect(response.status).toBe(202);
      expect(grants()).toEqual([]);
    });

    it("leaves the subscription past due, without a grant", async () => {
      m.verifyPolarWebhook.mockResolvedValue(
        subscriptionEvent("subscription.past_due", "2026-12-13T10:05:00.000Z", {
          status: "past_due",
        }),
      );

      const response = await post();

      expect(response.status).toBe(200);
      expect(storedState()).toEqual({
        where: {
          polarSubscriptionId: "sub_1",
          polarEventAt: { lte: new Date("2026-12-13T10:05:00.000Z") },
          revokeOwedAt: null,
        },
        data: {
          cancelAtPeriodEnd: false,
          currentPeriodEnd: new Date("2027-01-13T10:00:00.000Z"),
          currentPeriodStart: new Date("2026-12-13T10:00:00.000Z"),
          endedAt: null,
          interval: "month",
          pendingPolarProductId: null,
          polarEventAt: new Date("2026-12-13T10:05:00.000Z"),
          polarProductId: "prod_growth_month",
          status: "past_due",
          tier: "growth",
        },
      });
      expect(grants()).toEqual([]);
    });

    it("grants that month once when Polar collects later", async () => {
      m.verifyPolarWebhook.mockResolvedValue(
        renewalPaid("2026-12-15T08:00:00.000Z"),
      );

      const response = await post();

      expect(response.status).toBe(200);
      expect(grants()).toMatchObject([
        {
          amount: 25_000n * CENTS_PER_CREDIT,
          expiresAt: new Date("2027-01-13T10:00:00.000Z"),
          referenceId: "order_2:0",
        },
      ]);
      expect(storedState().data.status).toBe("active");
      expect(m.prisma.polarSubscription.updateMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: {
            lastPaidAt: new Date("2026-12-15T08:00:00.000Z"),
            lastPaidOrderRefundedAt: null,
            lastPaidOrderId: "order_2",
          },
        }),
      );
    });

    it("grants nothing more when the late payment is delivered again", async () => {
      m.prisma.transaction.create.mockRejectedValue(
        Object.assign(new Error("Unique constraint failed"), {
          code: "P2002",
          meta: { target: ["referenceId", "referenceType"] },
        }),
      );
      m.verifyPolarWebhook.mockResolvedValue(
        renewalPaid("2026-12-15T08:00:00.000Z"),
      );

      const response = await post();

      expect(response.status).toBe(200);
      expect(m.prisma.transaction.create.mock.calls[0]?.[0].data).toMatchObject(
        { sourceCreditBucket: { create: { referenceId: "order_2:0" } } },
      );
      expect(m.captureMessage).not.toHaveBeenCalled();
    });
  });

  describe("a cancel", () => {
    it("keeps the subscription active until the period ends", async () => {
      m.verifyPolarWebhook.mockResolvedValue(
        subscriptionEvent("subscription.canceled", "2026-12-20T09:00:00.000Z", {
          cancel_at_period_end: true,
        }),
      );

      const response = await post();

      expect(response.status).toBe(200);
      expect(storedState().data).toMatchObject({
        cancelAtPeriodEnd: true,
        currentPeriodEnd: new Date("2027-01-13T10:00:00.000Z"),
        endedAt: null,
        status: "active",
      });
    });

    it("is undone by an uncancel", async () => {
      m.verifyPolarWebhook.mockResolvedValue(
        subscriptionEvent(
          "subscription.uncanceled",
          "2026-12-21T09:00:00.000Z",
        ),
      );

      const response = await post();

      expect(response.status).toBe(200);
      expect(storedState()).toMatchObject({
        where: { polarEventAt: { lte: new Date("2026-12-21T09:00:00.000Z") } },
        data: { cancelAtPeriodEnd: false, endedAt: null, status: "active" },
      });
    });
  });

  describe("a revoke", () => {
    it.each([
      ["at the end of a canceled period", "canceled"],
      ["after every payment retry failed", "unpaid"],
    ])("ends the subscription %s", async (_name, status) => {
      m.verifyPolarWebhook.mockResolvedValue(
        subscriptionEvent("subscription.revoked", "2027-01-13T10:00:02.000Z", {
          status,
          ended_at: "2027-01-13T10:00:00.000Z",
        }),
      );

      const response = await post();

      expect(response.status).toBe(200);
      expect(storedState().data).toMatchObject({
        endedAt: new Date("2027-01-13T10:00:00.000Z"),
        status,
      });
      expect(grants()).toEqual([]);
    });

    it("ends the subscription when the payload names no end", async () => {
      m.verifyPolarWebhook.mockResolvedValue(
        subscriptionEvent("subscription.revoked", "2027-01-13T10:00:02.000Z", {
          status: "past_due",
        }),
      );

      await post();

      expect(storedState().data.endedAt).toEqual(
        new Date("2027-01-13T10:00:02.000Z"),
      );
    });

    it("leaves a row that ticket 08's revoke already ended as it is", async () => {
      // The ending path set polarEventAt to now, newer than Polar's event.
      m.prisma.polarSubscription.updateMany.mockResolvedValue({ count: 0 });
      m.verifyPolarWebhook.mockResolvedValue(
        subscriptionEvent("subscription.revoked", "2027-01-13T10:00:02.000Z", {
          status: "canceled",
          ended_at: "2027-01-13T10:00:00.000Z",
        }),
      );

      const response = await post();

      expect(response.status).toBe(200);
      expect(m.captureMessage).not.toHaveBeenCalled();
      expect(m.prisma.polarSubscription.create).not.toHaveBeenCalled();
      expect(grants()).toEqual([]);
    });
  });
});
