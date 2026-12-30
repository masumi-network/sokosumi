import { OpenAPIHono } from "@hono/zod-openapi";
import { PrismaRaw } from "@sokosumi/database/client";
import { ok } from "neverthrow";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import type { EnvVariables } from "@/lib/hono";
import router from "./index";

/** Credits are stored as cents, base 10^10 (docs/agents/core-credits.md#credit-conversion). */
const CENTS_PER_CREDIT = 10_000_000_000n;

const m = vi.hoisted(() => ({
  getPolarDispute: vi.fn(),
  getPolarOrder: vi.fn(),
  verifyPolarWebhook: vi.fn(),
  captureMessage: vi.fn(),
  prisma: {
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
    cmoAdPayment: { count: vi.fn(), findUnique: vi.fn() },
    polarOrder: { findUnique: vi.fn() },
    polarSubscription: { count: vi.fn(), updateMany: vi.fn() },
    creditBucket: { findMany: vi.fn() },
    transaction: { create: vi.fn() },
  },
}));

vi.mock("@/clients/polar.client", () => ({
  getPolarDispute: m.getPolarDispute,
  getPolarOrder: m.getPolarOrder,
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

function orderRefunded() {
  return ok({
    type: "order.refunded",
    timestamp: "2026-11-20T09:00:00.000Z",
    data: { id: "order_1", refunded_amount: 9900, metadata: {} },
  });
}

/** What the write-off query answers: a granted bucket and what is left of it. */
function left(id: string, credits: bigint) {
  return {
    id,
    organizationId: ORGANIZATION_ID,
    userId: null,
    remaining: credits * CENTS_PER_CREDIT,
  };
}

function writeOff(bucketId: string, credits: bigint) {
  return {
    data: {
      amount: -credits * CENTS_PER_CREDIT,
      organizationId: ORGANIZATION_ID,
      userId: null,
      creditConsumptions: {
        create: { amount: credits * CENTS_PER_CREDIT, bucketId },
      },
    },
  };
}

function writeOffs() {
  return m.prisma.transaction.create.mock.calls.map(([args]) => args);
}

function post() {
  const app = new OpenAPIHono<EnvVariables>();
  app.use("*", async (c, next) => {
    c.set("requestId", "polar_refund_test");
    await next();
  });
  app.onError(errorHandler);
  app.route("/v1/webhooks", router);
  return app.request("http://localhost/v1/webhooks/polar", {
    method: "POST",
    body: "{}",
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  m.verifyPolarWebhook.mockResolvedValue(orderRefunded());
  m.prisma.$transaction.mockImplementation((run) => run(m.prisma));
  m.prisma.creditBucket.findMany.mockResolvedValue([{ id: "bucket_0" }]);
  m.prisma.$queryRaw.mockResolvedValue([]);
  m.prisma.transaction.create.mockResolvedValue({ id: "tx_1" });
});

describe("POST /v1/webhooks/polar on order.refunded", () => {
  it("writes off what is left of a partly spent grant", async () => {
    m.prisma.$queryRaw.mockResolvedValue([left("bucket_0", 18_000n)]);

    const response = await post();

    expect(response.status).toBe(200);
    expect(writeOffs()).toEqual([writeOff("bucket_0", 18_000n)]);
    expect(m.captureMessage).not.toHaveBeenCalled();
  });

  it("looks for every bucket the order granted, whatever its month", async () => {
    await post();

    expect(m.prisma.creditBucket.findMany).toHaveBeenCalledExactlyOnceWith({
      where: {
        // The underscore is escaped, so it matches only itself.
        referenceId: { startsWith: "order\\_1:" },
        referenceType: { in: ["POLAR_SUBSCRIPTION_MONTH", "PROJECT_TOP_UP"] },
      },
      orderBy: { id: "asc" },
      select: { id: true },
    });
  });

  it("leaves a fully spent grant alone", async () => {
    // The write-off query answers only buckets with something left.
    m.prisma.$queryRaw.mockResolvedValue([]);

    const response = await post();

    expect(response.status).toBe(200);
    expect(writeOffs()).toEqual([]);
    expect(m.captureMessage).not.toHaveBeenCalled();
  });

  it("writes off each monthly grant of a yearly order that has something left", async () => {
    m.prisma.creditBucket.findMany.mockResolvedValue([
      { id: "bucket_0" },
      { id: "bucket_1" },
      { id: "bucket_2" },
    ]);
    // Month 0 is spent; months 1 and 2 are not.
    m.prisma.$queryRaw.mockResolvedValue([
      left("bucket_1", 4_000n),
      left("bucket_2", 25_000n),
    ]);

    const response = await post();

    expect(response.status).toBe(200);
    expect(m.prisma.$queryRaw.mock.calls[0]?.[0].values).toEqual(
      expect.arrayContaining(["bucket_0", "bucket_1", "bucket_2"]),
    );
    expect(writeOffs()).toEqual([
      writeOff("bucket_1", 4_000n),
      writeOff("bucket_2", 25_000n),
    ]);
  });

  it("writes off nothing more when the refund is delivered again", async () => {
    m.prisma.$queryRaw
      .mockResolvedValueOnce([left("bucket_0", 18_000n)])
      .mockResolvedValue([]);

    const first = await post();
    const again = await post();

    expect([first.status, again.status]).toEqual([200, 200]);
    expect(writeOffs()).toEqual([writeOff("bucket_0", 18_000n)]);
    expect(m.captureMessage).not.toHaveBeenCalled();
  });

  it("records a refund that arrives before its order's payment, so the payment grants nothing", async () => {
    m.prisma.creditBucket.findMany.mockResolvedValue([]);

    const response = await post();

    expect(response.status).toBe(200);
    const [strings, ...values] = m.prisma.$executeRaw.mock.calls[0];
    const query = PrismaRaw.sql(strings, ...values);
    expect(query.sql).toContain('INSERT INTO "public"."polar_order"');
    expect(query.values).toEqual([
      "order_1",
      new Date("2026-11-20T09:00:00.000Z"),
    ]);
    expect(m.prisma.$queryRaw).not.toHaveBeenCalled();
    expect(writeOffs()).toEqual([]);
    expect(m.captureMessage).not.toHaveBeenCalled();
  });

  const TOOK_NONE =
    "it took none of the credits granted. If the ledger shows no grant for the payment, it may have held one back: check before granting it by hand";

  function deliverDispute(status: string) {
    m.verifyPolarWebhook.mockResolvedValue(
      ok({
        type: "dispute.updated",
        timestamp: "2026-11-20T09:00:00.000Z",
        data: {
          id: "dispute_1",
          created_at: "2026-11-10T09:00:00.000Z",
          order_id: "order_1",
          status,
        },
      }),
    );
    return post();
  }

  it.each([
    {
      taken: 18_000n,
      stopped: 0,
      text: "it took at most 18000 credits. A refund or another dispute may account for some of them: check the ledger before granting any again",
    },
    { taken: 0n, stopped: 0, text: TOOK_NONE },
    {
      taken: 0n,
      stopped: 1,
      text: `${TOOK_NONE}. Stopped for this order: the plan's later monthly credits and the order's ad money`,
    },
  ])("alerts on a won dispute: $text", async ({ taken, stopped, text }) => {
    m.prisma.$queryRaw.mockResolvedValue([{ cents: taken * CENTS_PER_CREDIT }]);
    m.prisma.polarSubscription.count.mockResolvedValue(stopped);
    m.prisma.cmoAdPayment.count.mockResolvedValue(stopped);

    const response = await deliverDispute("won");

    expect(response.status).toBe(200);
    expect(m.captureMessage).toHaveBeenCalledExactlyOnceWith(
      `A payment dispute was won: ${text}`,
      {
        level: "error",
        fingerprint: ["payment-dispute-won", "dispute_1"],
        tags: { error_type: "payment_dispute_won", provider: "polar" },
        extra: {
          creditsTakenAtMost: Number(taken),
          disputeId: "dispute_1",
          polarOrderId: "order_1",
        },
      },
    );
    expect(m.prisma.$executeRaw).not.toHaveBeenCalled();
    expect(writeOffs()).toEqual([]);
  });

  it.each([
    ["year", new Date(), true],
    // Nothing was taken: the win came first.
    ["year", null, false],
    ["month", new Date(), false],
  ])(
    "says a won dispute of an upgrade (%s, returned %s) stopped its later credits: %s",
    async (interval, refundedAt, named) => {
      m.prisma.$queryRaw.mockResolvedValue([{ cents: 0n }]);
      m.prisma.polarOrder.findUnique.mockResolvedValue({ refundedAt });
      m.getPolarOrder.mockResolvedValue({
        billing_reason: "subscription_update",
        subscription: { recurring_interval: interval },
      });

      expect((await deliverDispute("won")).status).toBe(200);

      expect(m.captureMessage).toHaveBeenCalledExactlyOnceWith(
        `A payment dispute was won: ${TOOK_NONE}${named ? ". Stopped for this order: the upgrade's part of the plan's later monthly credits" : ""}`,
        expect.anything(),
      );
      expect(m.prisma.$executeRaw).not.toHaveBeenCalled();
    },
  );

  it("takes nothing when a dispute's opening arrives after it was won", async () => {
    m.prisma.$queryRaw.mockResolvedValue([left("bucket_0", 18_000n)]);
    m.getPolarDispute.mockResolvedValue({ status: "won" });

    const response = await deliverDispute("needs_response");

    expect(response.status).toBe(200);
    expect(m.prisma.$executeRaw).not.toHaveBeenCalled();
    expect(writeOffs()).toEqual([]);
  });

  it.each([
    { status: "needs_response", alerts: 1 },
    { status: "lost", alerts: 0 },
  ])(
    "goes by a $status event when Core may not read disputes, with $alerts alerts",
    async ({ status, alerts }) => {
      m.prisma.$queryRaw
        .mockResolvedValueOnce([left("bucket_0", 18_000n)])
        .mockResolvedValue([{ cents: 18_000n * CENTS_PER_CREDIT }]);
      m.prisma.polarSubscription.count.mockResolvedValue(1);
      m.prisma.cmoAdPayment.count.mockResolvedValue(1);
      m.prisma.cmoAdPayment.findUnique.mockResolvedValue(null);
      m.getPolarDispute.mockResolvedValue(null);
      m.getPolarOrder.mockResolvedValue({ id: "order_1", metadata: {} });

      expect((await deliverDispute(status)).status).toBe(200);
      expect(writeOffs()).toEqual([writeOff("bucket_0", 18_000n)]);
      expect(m.captureMessage).toHaveBeenCalledTimes(alerts);
      if (alerts === 0) return;
      expect(m.captureMessage).toHaveBeenCalledWith(
        "Core could not read a payment dispute and took credits for it by its event alone. If it is already won, this was wrong and has to be undone by hand: it took at most 18000 credits. Stopped for this order: the plan's later monthly credits and the order's ad money",
        expect.objectContaining({
          level: "error",
          fingerprint: ["payment-dispute-unread", "dispute_1"],
        }),
      );
    },
  );

  it("answers 500 when the write-off cannot be written, so Polar delivers again", async () => {
    m.prisma.$queryRaw.mockResolvedValue([left("bucket_0", 18_000n)]);
    m.prisma.transaction.create.mockRejectedValue(new Error("db down"));

    const response = await post();

    expect(response.status).toBe(500);
  });
});
