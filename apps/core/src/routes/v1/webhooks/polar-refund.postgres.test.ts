/**
 * Real-Postgres proof that a refunded or disputed Polar order writes off what
 * is left of the credits it granted, once (ADR 0068).
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/routes/v1/webhooks/polar-refund.postgres.test.ts
 *
 * Mocked Prisma cannot show which buckets the write-off query leaves alone
 * (spent, expired, another order's), nor that two deliveries of one refund,
 * each on its own connection, write the rest off once instead of twice.
 * Fixtures are committed, so both connections see them, and deleted after.
 */

import { randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { createPrismaClient } from "@sokosumi/database/client";
import {
  createSqlTables,
  sqlTableLayoutFromEnv,
} from "@sokosumi/database/sql-tables";
import { CMO_SOKO_BOT_VERSION_IDS } from "@sokosumi/soko-bot";
import { ok } from "neverthrow";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { errorHandler } from "@/helpers/error-handler";
import type { EnvVariables } from "@/lib/hono";
import { syncPolarYearlyGrants } from "@/services/polar-yearly-grant-sync.service";
import { testSchemaNames } from "@/test/split-layout";

import router from "./index";

const m = vi.hoisted(() => ({
  captureMessage: vi.fn(),
  getPolarDispute: vi.fn(),
  getPolarOrder: vi.fn(),
  verifyPolarWebhook: vi.fn(),
}));

vi.mock("@/clients/polar.client", () => ({
  getPolarDispute: m.getPolarDispute,
  getPolarOrder: m.getPolarOrder,
  verifyPolarWebhook: m.verifyPolarWebhook,
}));
vi.mock("@sentry/node", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sentry/node")>()),
  captureMessage: m.captureMessage,
}));
vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: vi.fn(), verifyApiKey: vi.fn() } },
}));

const { sharedTable } = createSqlTables(sqlTableLayoutFromEnv(process.env));

const url = process.env.DATABASE_URL;
const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  url?.startsWith("postgres");
const schemas = testSchemaNames();
const db =
  enabled && url
    ? createPrismaClient(url, { schema: schemas.DATABASE_SCHEMA_SHARED })
    : null;
const mainnet =
  enabled && url
    ? createPrismaClient(url, { schema: schemas.DATABASE_SCHEMA_MAINNET })
    : null;

const ORGANIZATION = `org-${randomUUID()}`;
const WORKSPACE = randomUUID();
const PROJECT = randomUUID();

/** 10^10 ledger units are one credit. */
const CREDIT = 10_000_000_000n;
const NEXT_YEAR = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
const YESTERDAY = new Date(Date.now() - 24 * 60 * 60 * 1000);

function networkDatabase() {
  if (!mainnet) throw new Error("Missing integration database");
  return mainnet;
}

function database() {
  if (!db) throw new Error("Missing integration database");
  return db;
}

/** One bucket the order granted for a month, with part of it spent. */
async function grantMonth(
  orderId: string,
  monthIndex: number,
  { expiresAt = NEXT_YEAR, spent = 0n } = {},
): Promise<string> {
  const granted = await networkDatabase().transaction.create({
    data: {
      amount: 25_000n * CREDIT,
      organizationId: ORGANIZATION,
      sourceCreditBucket: {
        create: {
          amount: 25_000n * CREDIT,
          expiresAt,
          organizationId: ORGANIZATION,
          projectId: PROJECT,
          referenceId: `${orderId}:${monthIndex}`,
          referenceType: "POLAR_SUBSCRIPTION_MONTH",
        },
      },
    },
    select: { sourceCreditBucket: { select: { id: true } } },
  });
  const bucketId = granted.sourceCreditBucket?.id;
  if (!bucketId) throw new Error("The grant created no bucket");
  if (spent > 0n) {
    await networkDatabase().transaction.create({
      data: {
        amount: -spent * CREDIT,
        organizationId: ORGANIZATION,
        creditConsumptions: {
          create: {
            amount: spent * CREDIT,
            bucketId,
            createdAt: new Date(Date.now() - 3_600_000),
          },
        },
      },
    });
  }
  return bucketId;
}

/** Credits consumed from a bucket, one entry per spend or write-off. */
async function consumed(bucketId: string): Promise<bigint[]> {
  const rows = await networkDatabase().creditConsumption.findMany({
    where: { bucketId },
    orderBy: { createdAt: "asc" },
    select: { amount: true },
  });
  return rows.map((row) => row.amount / CREDIT);
}

/** Delivers the refund of one order; each call takes its own connection. */
async function refund(orderId: string): Promise<number> {
  return await deliver({
    type: "order.refunded",
    timestamp: "2026-11-20T09:00:00.000Z",
    data: { id: orderId, metadata: {} },
  });
}

/** Delivers a dispute of one CMO plan order. */
async function dispute(
  orderId: string,
  status = "needs_response",
  { openedAt = new Date(), statusNow = status } = {},
) {
  m.getPolarDispute.mockResolvedValueOnce({ status: statusNow });
  m.getPolarOrder.mockResolvedValueOnce({
    id: orderId,
    metadata: {},
    product: { metadata: { kind: "plan" } },
  });
  return await deliver({
    type: status === "needs_response" ? "dispute.created" : "dispute.updated",
    timestamp: "2026-11-20T09:00:00.000Z",
    data: {
      id: `dispute-${orderId}`,
      created_at: openedAt.toISOString(),
      order_id: orderId,
      status,
    },
  });
}

async function deliver(event: unknown): Promise<number> {
  m.verifyPolarWebhook.mockResolvedValueOnce(ok(event));
  const app = new OpenAPIHono<EnvVariables>();
  app.use("*", async (c, next) => {
    c.set("requestId", "polar_refund_postgres_test");
    await next();
  });
  app.onError(errorHandler);
  app.route("/v1/webhooks", router);
  const response = await app.request("http://localhost/v1/webhooks/polar", {
    method: "POST",
    body: "{}",
  });
  return response.status;
}

describe.skipIf(!db)("order.refunded against PostgreSQL", () => {
  beforeAll(async () => {
    if (!db) return;
    await db.$executeRaw`INSERT INTO ${sharedTable("organization")} ("id", "name", "slug", "createdAt") VALUES (${ORGANIZATION}, 'Polar Org', ${ORGANIZATION}, NOW())`;
    await db.$executeRaw`INSERT INTO ${sharedTable("workspace")} ("id", "createdAt", "updatedAt", "userId", "organizationId") VALUES (${WORKSPACE}::uuid, NOW(), NOW(), NULL, ${ORGANIZATION})`;
    await db.$executeRaw`INSERT INTO ${sharedTable("project")} ("id", "createdAt", "updatedAt", "workspaceId", "name") VALUES (${PROJECT}::uuid, NOW(), NOW(), ${WORKSPACE}::uuid, 'Cuso project')`;
    // A live Cuso: credits are granted only to his Project.
    await db.sokoBot.create({
      data: {
        workspaceId: WORKSPACE,
        projectId: PROJECT,
        userId: null,
        versionId: CMO_SOKO_BOT_VERSION_IDS[0],
        name: "Cuso",
      },
    });
  });

  afterAll(async () => {
    if (!db) return;
    await db.polarSubscription.deleteMany({ where: { projectId: PROJECT } });
    // Buckets and consumptions go with their transactions.
    await mainnet?.transaction.deleteMany({
      where: { organizationId: ORGANIZATION },
    });
    await db.$executeRaw`DELETE FROM ${sharedTable("project")} WHERE "id" = ${PROJECT}::uuid`;
    await db.$executeRaw`DELETE FROM ${sharedTable("workspace")} WHERE "id" = ${WORKSPACE}::uuid`;
    await db.$executeRaw`DELETE FROM ${sharedTable("organization")} WHERE "id" = ${ORGANIZATION}`;
    await db.$disconnect();
    await mainnet?.$disconnect();
  });

  it("writes off the rest of a partly spent grant and keeps what was spent", async () => {
    const orderId = `order-${randomUUID()}`;
    const bucketId = await grantMonth(orderId, 0, { spent: 7_000n });

    expect(await refund(orderId)).toBe(200);

    expect(await consumed(bucketId)).toEqual([7_000n, 18_000n]);
  });

  it("leaves a fully spent, an expired and another order's bucket alone", async () => {
    const orderId = `order-${randomUUID()}`;
    const spentId = await grantMonth(orderId, 0, { spent: 25_000n });
    const expiredId = await grantMonth(orderId, 1, { expiresAt: YESTERDAY });
    // Shares the refunded order's id as a prefix of its own.
    const otherId = await grantMonth(`${orderId}0`, 0);

    expect(await refund(orderId)).toBe(200);

    expect(await consumed(spentId)).toEqual([25_000n]);
    expect(await consumed(expiredId)).toEqual([]);
    expect(await consumed(otherId)).toEqual([]);
  });

  it("leaves an order alone whose id differs only where the refunded id has an underscore", async () => {
    const suffix = randomUUID();
    const bucketId = await grantMonth(`order_${suffix}`, 0);
    const otherId = await grantMonth(`orderX${suffix}`, 0);

    expect(await refund(`order_${suffix}`)).toBe(200);

    expect(await consumed(bucketId)).toEqual([25_000n]);
    expect(await consumed(otherId)).toEqual([]);
  });

  it("writes off every monthly grant of a yearly order", async () => {
    const orderId = `order-${randomUUID()}`;
    const months = [
      await grantMonth(orderId, 0, { spent: 25_000n }),
      await grantMonth(orderId, 1, { spent: 21_000n }),
      await grantMonth(orderId, 11),
    ];

    expect(await refund(orderId)).toBe(200);

    expect(await Promise.all(months.map(consumed))).toEqual([
      [25_000n],
      [21_000n, 4_000n],
      [25_000n],
    ]);
  });

  it("writes the rest off once when the refund is delivered twice at once", async () => {
    const orderId = `order-${randomUUID()}`;
    const bucketId = await grantMonth(orderId, 0, { spent: 7_000n });

    const statuses = await Promise.all([refund(orderId), refund(orderId)]);

    expect(statuses).toEqual([200, 200]);
    expect(await consumed(bucketId)).toEqual([7_000n, 18_000n]);
  });

  it("writes off nothing more when the refund is delivered again later", async () => {
    const orderId = `order-${randomUUID()}`;
    const bucketId = await grantMonth(orderId, 0);

    expect(await refund(orderId)).toBe(200);
    expect(await refund(orderId)).toBe(200);

    expect(await consumed(bucketId)).toEqual([25_000n]);
  });

  it("writes the rest off when a dispute opens, and nothing more when it is lost or refunded", async () => {
    const orderId = `order-${randomUUID()}`;
    const bucketId = await grantMonth(orderId, 0, { spent: 7_000n });

    expect(await dispute(orderId)).toBe(200);
    expect(await consumed(bucketId)).toEqual([7_000n, 18_000n]);

    expect(await dispute(orderId, "lost")).toBe(200);
    expect(await refund(orderId)).toBe(200);
    expect(await consumed(bucketId)).toEqual([7_000n, 18_000n]);
  });

  it("takes nothing when the opening arrives after the win", async () => {
    const orderId = `order-${randomUUID()}`;
    const bucketId = await grantMonth(orderId, 0);

    expect(await dispute(orderId, "won")).toBe(200);
    expect(await dispute(orderId, "needs_response", { statusNow: "won" })).toBe(
      200,
    );

    expect(await consumed(bucketId)).toEqual([]);
  });

  it("alerts with what a won dispute took, not with what was spent or written off before", async () => {
    const orderId = `order-${randomUUID()}`;
    await grantMonth(orderId, 0, { spent: 7_000n });
    const openedAt = new Date();
    expect(await dispute(orderId, "needs_response", { openedAt })).toBe(200);
    m.captureMessage.mockClear();

    expect(await dispute(orderId, "won", { openedAt })).toBe(200);

    expect(m.captureMessage).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("at most 18000 credits"),
      expect.anything(),
    );
  });

  it("takes nothing when the only event is a won dispute", async () => {
    const orderId = `order-${randomUUID()}`;
    const bucketId = await grantMonth(orderId, 0);

    expect(await dispute(orderId, "won")).toBe(200);

    expect(await consumed(bucketId)).toEqual([]);
  });

  it("acknowledges a refund for an order that granted nothing", async () => {
    expect(await refund(`order-${randomUUID()}`)).toBe(200);
  });

  describe("a refunded yearly order", () => {
    const SUBSCRIPTION_ID = `sub-${randomUUID()}`;
    const ORDER = `order-${randomUUID()}`;
    const DAY = 24 * 60 * 60 * 1000;
    // Paid 40 days ago: the job is due to grant month 1.
    const PERIOD_START = new Date(Date.now() - 40 * DAY);
    const PERIOD_END = new Date(PERIOD_START.getTime() + 365 * DAY);
    const PRODUCT = {
      id: "prod_growth_year",
      name: "Growth yearly",
      is_recurring: true,
      recurring_interval: "year",
      recurring_interval_count: 1,
      metadata: { kind: "plan", tier: "growth", credits: "25000" },
    };

    async function row() {
      return await database().polarSubscription.findUniqueOrThrow({
        where: { polarSubscriptionId: SUBSCRIPTION_ID },
        select: { lastPaidOrderId: true, lastPaidOrderRefundedAt: true },
      });
    }

    beforeAll(async () => {
      if (!db) return;
      await db.polarSubscription.create({
        data: {
          kind: "CMO",
          projectId: PROJECT,
          organizationId: ORGANIZATION,
          polarSubscriptionId: SUBSCRIPTION_ID,
          polarProductId: PRODUCT.id,
          tier: "growth",
          interval: "year",
          status: "active",
          currentPeriodStart: PERIOD_START,
          currentPeriodEnd: PERIOD_END,
          lastPaidOrderId: ORDER,
          lastPaidAt: PERIOD_START,
          polarEventAt: PERIOD_START,
        },
      });
      await db.polarOrder.create({
        data: {
          polarOrderId: ORDER,
          polarSubscriptionId: SUBSCRIPTION_ID,
          yearStartsAt: PERIOD_START,
          paidFrom: PERIOD_START,
          monthlyCredits: 25_000,
          productName: PRODUCT.name,
        },
      });
      await grantMonth(ORDER, 0);
    });

    it("marks the subscription and grants no later month of it", async () => {
      expect(await refund(ORDER)).toBe(200);

      expect((await row()).lastPaidOrderRefundedAt).not.toBeNull();
      await syncPolarYearlyGrants(() => true);
      expect(
        await networkDatabase().creditBucket.count({
          where: { referenceId: `${ORDER}:1` },
        }),
      ).toBe(0);
    });

    it("clears the mark when the next order is paid", async () => {
      const next = `order-${randomUUID()}`;
      const status = await deliver({
        type: "order.paid",
        timestamp: new Date().toISOString(),
        data: {
          id: next,
          billing_reason: "subscription_cycle",
          metadata: {},
          items: [],
          customer: { id: "cus_1", external_id: ORGANIZATION },
          product: PRODUCT,
          subscription: {
            id: SUBSCRIPTION_ID,
            status: "active",
            product_id: PRODUCT.id,
            recurring_interval: "year",
            current_period_start: PERIOD_END.toISOString(),
            current_period_end: new Date(
              PERIOD_END.getTime() + 365 * DAY,
            ).toISOString(),
            cancel_at_period_end: false,
            ended_at: null,
          },
        },
      });

      expect(status).toBe(200);
      expect(await row()).toEqual({
        lastPaidOrderId: next,
        lastPaidOrderRefundedAt: null,
      });
    });

    it.each([
      ["refund", refund],
      ["dispute", (orderId: string) => dispute(orderId)],
    ])(
      "grants nothing for an order whose %s Polar delivered before its payment",
      async (_name, returned) => {
        const refundedFirst = `order-${randomUUID()}`;
        expect(await returned(refundedFirst)).toBe(200);

        const status = await deliver({
          type: "order.paid",
          timestamp: new Date(Date.now() + 1000).toISOString(),
          data: {
            id: refundedFirst,
            billing_reason: "subscription_cycle",
            metadata: {},
            items: [],
            customer: { id: "cus_1", external_id: ORGANIZATION },
            product: PRODUCT,
            subscription: {
              id: SUBSCRIPTION_ID,
              status: "active",
              product_id: PRODUCT.id,
              recurring_interval: "year",
              current_period_start: PERIOD_END.toISOString(),
              current_period_end: new Date(
                PERIOD_END.getTime() + 365 * DAY,
              ).toISOString(),
              cancel_at_period_end: false,
              ended_at: null,
            },
          },
        });

        expect(status).toBe(200);
        expect(
          await networkDatabase().creditBucket.count({
            where: { referenceId: { startsWith: `${refundedFirst}:` } },
          }),
        ).toBe(0);
        expect(await row()).toEqual({
          lastPaidOrderId: refundedFirst,
          lastPaidOrderRefundedAt: new Date("2026-11-20T09:00:00.000Z"),
        });
      },
    );
  });

  describe("a returned order of an upgraded year", () => {
    const DAY = 24 * 60 * 60 * 1000;
    // Paid 40 days ago, upgraded 20 days later: month 1 is due, not granted.
    const YEAR_START = new Date(Date.now() - 40 * DAY);
    const YEAR_END = new Date(YEAR_START.getTime() + 365 * DAY);
    const UPGRADED_AT = new Date(Date.now() - 20 * DAY);
    const STARTER = {
      id: "prod_starter_year",
      name: "Starter yearly",
      metadata: { kind: "plan", tier: "starter", credits: "10000" },
    };
    const GROWTH = {
      id: "prod_growth_year",
      name: "Growth yearly",
      metadata: { kind: "plan", tier: "growth", credits: "25000" },
    };

    interface Orders {
      payUpgrade: () => Promise<number>;
      payYear: () => Promise<number>;
      upgradeOrder: string;
      yearOrder: string;
    }

    /** What each order granted of month 1 after the deliveries and a job run. */
    async function monthOneAfter(
      deliveries: ((orders: Orders) => Promise<unknown>)[],
    ) {
      const yearOrder = `order-${randomUUID()}`;
      const upgradeOrder = `order-${randomUUID()}`;
      const subscriptionId = `sub-${randomUUID()}`;
      await database().polarSubscription.deleteMany({
        where: { projectId: PROJECT },
      });
      await database().polarSubscription.create({
        data: {
          kind: "CMO",
          projectId: PROJECT,
          organizationId: ORGANIZATION,
          polarSubscriptionId: subscriptionId,
          polarProductId: STARTER.id,
          tier: "starter",
          interval: "year",
          status: "active",
          currentPeriodStart: YEAR_START,
          currentPeriodEnd: YEAR_END,
          polarEventAt: YEAR_START,
        },
      });
      const pay = (
        id: string,
        paidAt: Date,
        product: typeof GROWTH,
        order: { billing_reason: string; metadata: object },
      ) =>
        deliver({
          type: "order.paid",
          timestamp: paidAt.toISOString(),
          data: {
            id,
            created_at: paidAt.toISOString(),
            billing_reason: order.billing_reason,
            metadata: {},
            items:
              order.billing_reason === "subscription_update"
                ? [
                    {
                      proration: true,
                      amount: -10_000,
                      product_price_id: "price_starter",
                      start_timestamp: paidAt.toISOString(),
                      end_timestamp: null,
                    },
                  ]
                : [],
            customer: { id: "cus_1", external_id: ORGANIZATION },
            product,
            subscription: {
              id: subscriptionId,
              status: "active",
              product_id: product.id,
              recurring_interval: "year",
              current_period_start: YEAR_START.toISOString(),
              current_period_end: YEAR_END.toISOString(),
              cancel_at_period_end: false,
              ended_at: null,
              metadata: order.metadata,
            },
          },
        });
      m.captureMessage.mockClear();
      for (const delivery of deliveries) {
        await delivery({
          payUpgrade: () =>
            pay(upgradeOrder, UPGRADED_AT, GROWTH, {
              billing_reason: "subscription_update",
              metadata: {
                upgradeFromCredits: 10_000,
                upgradeFromPriceIds: "price_starter",
                upgradeToProductId: GROWTH.id,
              },
            }),
          payYear: () =>
            pay(yearOrder, YEAR_START, STARTER, {
              billing_reason: "subscription_cycle",
              metadata: {},
            }),
          upgradeOrder,
          yearOrder,
        });
      }

      await syncPolarYearlyGrants(() => true);

      const monthOne = async (orderId: string) => {
        const bucket = await networkDatabase().creditBucket.findFirst({
          where: { referenceId: `${orderId}:1` },
          select: { amount: true },
        });
        return bucket && Number(bucket.amount / CREDIT);
      };
      return {
        year: await monthOne(yearOrder),
        upgrade: await monthOne(upgradeOrder),
        alerts: m.captureMessage.mock.calls.filter(([message]) =>
          message.includes("cancel the subscription at Polar"),
        ).length,
      };
    }

    const payYear = (orders: Orders) => orders.payYear();
    const pay = (orders: Orders) => orders.payUpgrade();
    const refundUpgrade = (orders: Orders) => refund(orders.upgradeOrder);
    const disputeUpgrade = (orders: Orders) => dispute(orders.upgradeOrder);
    const winUpgrade = (orders: Orders) => dispute(orders.upgradeOrder, "won");
    const refundYear = (orders: Orders) => refund(orders.yearOrder);
    const disputeYear = (orders: Orders) => dispute(orders.yearOrder);

    const KEPT = { year: 10_000, upgrade: 15_000, alerts: 0 };
    const UPGRADE_RETURNED = { year: 10_000, upgrade: null, alerts: 0 };
    const YEAR_RETURNED = { year: null, upgrade: 15_000, alerts: 1 };
    it.each([
      ["a paid upgrade", [payYear, pay], KEPT],
      ["an upgrade paid before its year", [pay, payYear], KEPT],
      ["a refunded upgrade", [payYear, pay, refundUpgrade], UPGRADE_RETURNED],
      ["a disputed upgrade", [payYear, pay, disputeUpgrade], UPGRADE_RETURNED],
      [
        "a refund before the payment",
        [payYear, refundUpgrade, pay],
        UPGRADE_RETURNED,
      ],
      [
        "a dispute before the payment",
        [payYear, disputeUpgrade, pay],
        UPGRADE_RETURNED,
      ],
      ["a won dispute", [payYear, pay, winUpgrade], KEPT],
      [
        "the year's refund, its upgrade kept",
        [payYear, pay, refundYear],
        YEAR_RETURNED,
      ],
      [
        "the year's dispute, its upgrade kept",
        [payYear, pay, disputeYear],
        YEAR_RETURNED,
      ],
      [
        "the year's refund before its upgrade was paid",
        [payYear, refundYear, pay],
        YEAR_RETURNED,
      ],
      [
        "both refunded, the upgrade first",
        [payYear, pay, refundUpgrade, refundYear],
        { year: null, upgrade: null, alerts: 0 },
      ],
    ])(
      "grants the next month as paid for after %s",
      async (_name, deliveries, expected) => {
        expect(await monthOneAfter(deliveries)).toEqual(expected);
      },
    );

    it("names the later credits a dispute stopped once it is won", async () => {
      await monthOneAfter([payYear, pay, disputeUpgrade, winUpgrade]);

      expect(m.captureMessage).toHaveBeenLastCalledWith(
        expect.stringContaining(
          "Stopped for this order: its later monthly credits",
        ),
        expect.anything(),
      );
    });

    it("records an order an older release granted when Polar delivers it again, and grants its month once", async () => {
      const forget = ({ upgradeOrder }: Orders) =>
        database().polarOrder.update({
          where: { polarOrderId: upgradeOrder },
          data: {
            polarSubscriptionId: null,
            yearStartsAt: null,
            paidFrom: null,
            monthlyCredits: null,
            productName: null,
          },
        });
      const onlyItsFirstMonth = async ({ upgradeOrder }: Orders) => {
        expect(
          await networkDatabase().creditBucket.count({
            where: { referenceId: { startsWith: `${upgradeOrder}:` } },
          }),
        ).toBe(1);
      };

      expect(
        await monthOneAfter([payYear, pay, forget, pay, onlyItsFirstMonth]),
      ).toEqual(KEPT);
    });
  });
});
