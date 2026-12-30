/**
 * Real-Postgres run of the yearly grant job (ADR 0068): the months of a paid
 * year that no run granted are granted by the next run, once, and what a year's
 * orders grant does not depend on the order Polar delivers its events in.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/services/polar-yearly-grant-sync.postgres.test.ts
 *
 * The job's tests use a Prisma fake; this runs its query, the grant's row
 * lock and the bucket key on PostgreSQL. Fixtures are committed and deleted
 * after.
 */

import { randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { createPrismaClient } from "@sokosumi/database/client";
import { getNextMonthlyPeriodEnd } from "@sokosumi/database/helpers";
import {
  createSqlTables,
  sqlTableLayoutFromEnv,
} from "@sokosumi/database/sql-tables";
import { CMO_SOKO_BOT_VERSION_IDS } from "@sokosumi/soko-bot";
import * as fc from "fast-check";
import { ok } from "neverthrow";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { errorHandler } from "@/helpers/error-handler";
import type { EnvVariables } from "@/lib/hono";
import router from "@/routes/v1/webhooks/index";
import { testSchemaNames } from "@/test/split-layout";

import { syncPolarYearlyGrants } from "./polar-yearly-grant-sync.service";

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
// A paid order starts Cuso's research, which has its own tests.
vi.mock("@/services/cmo-hiring.service", () => ({
  startDeferredCmoResearchForProject: async () => undefined,
}));

// Fixed, so a run on an unrelated change cannot fail on a new input.
fc.configureGlobal({ seed: 20261230 });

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
const ORDER = `order-${randomUUID()}`;
const DAY_MS = 86_400_000;
/** Paid 100 days ago: months 1 to 3 have started, none was granted. */
const PERIOD_START = new Date(Date.now() - 100 * DAY_MS);

/** 10^10 ledger units are one credit. */
const CREDIT = 10_000_000_000n;

function networkDatabase() {
  if (!mainnet) throw new Error("Missing integration database");
  return mainnet;
}

function database() {
  if (!db) throw new Error("Missing integration database");
  return db;
}

/** The Project's yearly subscription, in place of the one before. */
async function yearlySubscription(periodStart: Date): Promise<string> {
  const polarSubscriptionId = `sub-${randomUUID()}`;
  await database().polarSubscription.deleteMany({
    where: { projectId: PROJECT },
  });
  await database().polarSubscription.create({
    data: {
      kind: "CMO",
      projectId: PROJECT,
      organizationId: ORGANIZATION,
      polarSubscriptionId,
      polarProductId: "prod_growth_year",
      tier: "growth",
      interval: "year",
      status: "active",
      currentPeriodStart: periodStart,
      currentPeriodEnd: yearAfter(periodStart),
      polarEventAt: periodStart,
    },
  });
  return polarSubscriptionId;
}

function yearAfter(date: Date): Date {
  const after = new Date(date);
  after.setUTCFullYear(after.getUTCFullYear() + 1);
  return after;
}

/** Delivers one Polar event through the webhook's route. */
async function deliver(event: unknown): Promise<void> {
  m.verifyPolarWebhook.mockResolvedValueOnce(ok(event));
  const app = new OpenAPIHono<EnvVariables>();
  app.use("*", async (c, next) => {
    c.set("requestId", "polar_yearly_postgres_test");
    await next();
  });
  app.onError(errorHandler);
  app.route("/v1/webhooks", router);
  const response = await app.request("http://localhost/v1/webhooks/polar", {
    method: "POST",
    body: "{}",
  });
  expect(response.status).toBe(200);
}

const TIERS = [
  { tier: "starter", credits: 10_000 },
  { tier: "growth", credits: 25_000 },
  { tier: "scale", credits: 50_000 },
] as const;

function product(level: number) {
  const { credits, tier } = TIERS[level] ?? TIERS[0];
  return {
    id: `prod_${tier}_year`,
    name: `${tier} yearly`,
    metadata: { kind: "plan", tier, credits: String(credits) },
  };
}

/** The fixed time of every generated history: noon, to the millisecond. */
const NOW = new Date("2026-12-15T12:00:00.000Z");

/** Where in the shuffled history an event is delivered, once or twice. */
const deliveries = fc.array(fc.nat(1_000), { minLength: 1, maxLength: 2 });
/** A refund or a dispute of an order, or neither. */
const returned = fc.option(
  fc.record({ by: fc.constantFrom("refund", "dispute"), at: deliveries }),
  { nil: null, freq: 2 },
);
const paidYear = fc.record({
  level: fc.nat(2),
  paid: deliveries,
  returned,
  // How far into the year each upgrade was paid, in thousandths of it.
  upgrades: fc.array(
    fc.record({
      share: fc.integer({ min: 1, max: 999 }),
      paid: deliveries,
      returned,
      /** Polar wrote the event only after the year had renewed. */
      late: fc.boolean(),
    }),
    { maxLength: 2, size: "max" },
  ),
});
const history = fc.record({
  startedDaysAgo: fc.integer({ min: 1, max: 700 }),
  years: fc.tuple(paidYear, paidYear),
  jobs: fc.array(fc.nat(1_000), { maxLength: 4 }),
});

type History = typeof history extends fc.Arbitrary<infer T> ? T : never;

interface PaidOrder {
  id: string;
  monthlyCredits: number;
  paidFrom: Date;
  returned: { by: string; at: number[] } | null;
  yearStartsAt: Date;
}

/** The orders of a history and its steps, in the order they happen. */
function plan(
  { jobs, startedDaysAgo, years }: History,
  subscriptionId: string,
) {
  const orders: PaidOrder[] = [];
  const steps: { at: number; returns?: string; run: () => Promise<unknown> }[] =
    jobs.map((at) => ({ at, run: () => syncPolarYearlyGrants(() => true) }));
  function pay(order: PaidOrder, at: number[], event: unknown) {
    orders.push(order);
    for (const time of at) {
      steps.push({ at: time, run: () => deliver(event) });
    }
    for (const time of order.returned?.at ?? []) {
      steps.push({
        at: time,
        returns: order.id,
        run: () =>
          deliver(
            order.returned?.by === "refund"
              ? {
                  type: "order.refunded",
                  timestamp: NOW.toISOString(),
                  data: { id: order.id, metadata: {} },
                }
              : {
                  type: "dispute.created",
                  timestamp: NOW.toISOString(),
                  data: {
                    id: `dispute-${order.id}`,
                    created_at: NOW.toISOString(),
                    order_id: order.id,
                    status: "needs_response",
                  },
                },
          ),
      });
    }
  }
  function paidEvent(
    id: string,
    level: number,
    paidAt: Date,
    periodStart: Date,
    upgradeFrom?: number,
  ) {
    const plan = product(level);
    return {
      type: "order.paid",
      timestamp: (periodStart > paidAt ? periodStart : paidAt).toISOString(),
      data: {
        id,
        created_at: paidAt.toISOString(),
        billing_reason:
          upgradeFrom === undefined
            ? "subscription_cycle"
            : "subscription_update",
        metadata: {},
        items:
          upgradeFrom === undefined
            ? []
            : [
                {
                  proration: true,
                  amount: -(TIERS[upgradeFrom]?.credits ?? 0),
                  product_price_id: `price_${upgradeFrom}`,
                  start_timestamp: paidAt.toISOString(),
                  end_timestamp: null,
                },
              ],
        customer: { id: "cus_1", external_id: ORGANIZATION },
        product: plan,
        subscription: {
          id: subscriptionId,
          status: "active",
          product_id: plan.id,
          recurring_interval: "year",
          current_period_start: periodStart.toISOString(),
          current_period_end: yearAfter(periodStart).toISOString(),
          cancel_at_period_end: false,
          ended_at: null,
          metadata:
            upgradeFrom === undefined
              ? {}
              : {
                  upgradeFromCredits: TIERS[upgradeFrom]?.credits,
                  upgradeFromPriceIds: `price_${upgradeFrom}`,
                  upgradeToProductId: plan.id,
                },
        },
      },
    };
  }

  const firstStart = new Date(NOW.getTime() - startedDaysAgo * DAY_MS);
  const starts = [firstStart, yearAfter(firstStart)].filter(
    (start) => start <= NOW,
  );
  starts.forEach((yearStartsAt, index) => {
    const year = years[index === 0 ? 0 : 1];
    const id = `order-${randomUUID()}`;
    pay(
      {
        id,
        monthlyCredits: TIERS[year.level]?.credits ?? 0,
        paidFrom: yearStartsAt,
        returned: year.returned,
        yearStartsAt,
      },
      year.paid,
      paidEvent(id, year.level, yearStartsAt, yearStartsAt),
    );
    const next = yearAfter(yearStartsAt);
    const until = next < NOW ? next : NOW;
    const upgrades = year.upgrades.toSorted((a, b) => a.share - b.share);
    let level = year.level;
    for (const upgrade of upgrades) {
      if (level === TIERS.length - 1) break;
      const paidFrom = new Date(
        yearStartsAt.getTime() +
          Math.floor(
            ((until.getTime() - yearStartsAt.getTime()) * upgrade.share) /
              1_000,
          ),
      );
      const upgradeId = `order-${randomUUID()}`;
      pay(
        {
          id: upgradeId,
          monthlyCredits:
            (TIERS[level + 1]?.credits ?? 0) - (TIERS[level]?.credits ?? 0),
          paidFrom,
          returned: upgrade.returned,
          yearStartsAt,
        },
        upgrade.paid,
        paidEvent(
          upgradeId,
          level + 1,
          paidFrom,
          upgrade.late && next <= NOW ? next : yearStartsAt,
          level,
        ),
      );
      level += 1;
    }
  });
  return { orders, steps: steps.toSorted((a, b) => a.at - b.at) };
}

/** Each bucket of an order: what it granted, and what can be spent of it. */
async function bucketsOf(orderId: string) {
  const buckets = await networkDatabase().creditBucket.findMany({
    where: { referenceId: { startsWith: `${orderId}:` } },
    include: { consumptions: { select: { amount: true } } },
  });
  return buckets.map((bucket) => {
    const left = bucket.consumptions.reduce(
      (rest, { amount }) => rest - amount,
      bucket.amount,
    );
    return {
      month: Number(bucket.referenceId?.split(":").at(-1)),
      granted: Number(bucket.amount / CREDIT),
      spendable:
        bucket.expiresAt && bucket.expiresAt > NOW ? Number(left / CREDIT) : 0,
    };
  });
}

/**
 * What a kept order owes by now, as month and credits: the rest of the month
 * it was paid in (month 0, from its payment), then its full amount in each
 * later month that has started.
 */
function owed(order: PaidOrder): [month: number, credits: number][] {
  const { monthlyCredits, paidFrom, yearStartsAt } = order;
  const grants: [number, number][] = [];
  let startsAt = yearStartsAt;
  for (let month = 0; month <= 11 && startsAt <= NOW; month += 1) {
    const endsAt = getNextMonthlyPeriodEnd(startsAt, yearStartsAt);
    if (startsAt > paidFrom) {
      grants.push([month, monthlyCredits]);
    } else if (paidFrom < endsAt) {
      const left =
        (endsAt.getTime() - paidFrom.getTime()) /
        (endsAt.getTime() - startsAt.getTime());
      const credits = Math.round(monthlyCredits * left);
      if (credits > 0) grants.push([0, credits]);
    }
    startsAt = endsAt;
  }
  return grants;
}

describe.skipIf(!db)("the yearly grant job against PostgreSQL", () => {
  beforeAll(async () => {
    if (!db) return;
    await db.$executeRaw`INSERT INTO ${sharedTable("organization")} ("id", "name", "slug", "createdAt") VALUES (${ORGANIZATION}, 'Polar Org', ${ORGANIZATION}, NOW())`;
    await db.$executeRaw`INSERT INTO ${sharedTable("workspace")} ("id", "createdAt", "updatedAt", "userId", "organizationId") VALUES (${WORKSPACE}::uuid, NOW(), NOW(), NULL, ${ORGANIZATION})`;
    await db.$executeRaw`INSERT INTO ${sharedTable("project")} ("id", "createdAt", "updatedAt", "workspaceId", "name") VALUES (${PROJECT}::uuid, NOW(), NOW(), ${WORKSPACE}::uuid, 'Cuso project')`;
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
    await mainnet?.transaction.deleteMany({
      where: { organizationId: ORGANIZATION },
    });
    await db.polarOrder.deleteMany({ where: { polarOrderId: ORDER } });
    // The subscription row and the bot go with their Project.
    await db.$executeRaw`DELETE FROM ${sharedTable("project")} WHERE "id" = ${PROJECT}::uuid`;
    await db.$executeRaw`DELETE FROM ${sharedTable("workspace")} WHERE "id" = ${WORKSPACE}::uuid`;
    await db.$executeRaw`DELETE FROM ${sharedTable("organization")} WHERE "id" = ${ORGANIZATION}`;
    await db.$disconnect();
    await mainnet?.$disconnect();
  });

  it("grants every started month no run granted, then nothing more", async () => {
    const subscriptionId = await yearlySubscription(PERIOD_START);
    await database().polarOrder.create({
      data: {
        polarOrderId: ORDER,
        polarSubscriptionId: subscriptionId,
        yearStartsAt: PERIOD_START,
        paidFrom: PERIOD_START,
        monthlyCredits: 25_000,
        productName: "Growth yearly",
      },
    });
    const before = new Date();
    await syncPolarYearlyGrants(() => true);
    const after = new Date();

    // Other files' rows may share the database: count this order's buckets.
    const buckets = await networkDatabase().creditBucket.findMany({
      where: { referenceId: { startsWith: `${ORDER}:` } },
      orderBy: { referenceId: "asc" },
      select: { referenceId: true, expiresAt: true },
    });
    expect(buckets.map((bucket) => bucket.referenceId)).toEqual([
      `${ORDER}:1`,
      `${ORDER}:2`,
      `${ORDER}:3`,
    ]);
    // Months 1 and 2 ended already: one month from the grant.
    for (const bucket of buckets.slice(0, 2)) {
      expect(bucket.expiresAt?.getTime()).toBeGreaterThanOrEqual(
        getNextMonthlyPeriodEnd(before, before).getTime(),
      );
      expect(bucket.expiresAt?.getTime()).toBeLessThanOrEqual(
        getNextMonthlyPeriodEnd(after, after).getTime(),
      );
    }
    // Month 3 runs: its own end, after now.
    expect(buckets[2]?.expiresAt?.getTime()).toBeGreaterThan(after.getTime());

    await syncPolarYearlyGrants(() => true);
    expect(
      await networkDatabase().creditBucket.count({
        where: { referenceId: { startsWith: `${ORDER}:` } },
      }),
    ).toBe(3);
  });

  it("leaves the same credits whatever order payments, returns and job runs come in", async () => {
    m.getPolarDispute.mockResolvedValue({ status: "needs_response" });
    m.getPolarOrder.mockImplementation(async (id: string) => ({
      id,
      metadata: {},
      product: { metadata: { kind: "plan" } },
    }));
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    try {
      await fc.assert(
        fc.asyncProperty(history, async (events) => {
          m.captureMessage.mockClear();
          const subscriptionId = await yearlySubscription(
            new Date(NOW.getTime() - events.startedDaysAgo * DAY_MS),
          );
          const { orders, steps } = plan(events, subscriptionId);
          const grantedAtReturn = new Map<string, number>();
          for (const step of steps) {
            await step.run();
            for (const order of orders) {
              const buckets = await bucketsOf(order.id);
              const months = buckets.map((bucket) => bucket.month);
              expect(new Set(months).size).toBe(months.length);
              for (const { granted } of buckets) {
                expect(granted).toBeLessThanOrEqual(order.monthlyCredits);
              }
              if (step.returns === order.id && !grantedAtReturn.has(order.id)) {
                grantedAtReturn.set(order.id, buckets.length);
              }
              expect(buckets.length).toBeLessThanOrEqual(
                grantedAtReturn.get(order.id) ?? 12,
              );
            }
          }

          expect(await syncPolarYearlyGrants(() => true)).toMatchObject({
            errors: 0,
          });

          for (const order of orders) {
            const buckets = await bucketsOf(order.id);
            if (order.returned) {
              expect(buckets.map((bucket) => bucket.spendable)).toEqual(
                buckets.map(() => 0),
              );
              continue;
            }
            const grants = buckets.toSorted((a, b) => a.month - b.month);
            expect(
              grants.map(({ granted, month }) => [month, granted]),
            ).toEqual(owed(order));
            // The job grants late months with a month to spend them.
            for (const { granted, month, spendable } of grants) {
              if (month > 0) expect(spendable).toBe(granted);
            }
          }
          // The running year was returned and an upgrade of it kept: whichever
          // came last, an admin was told.
          const [year, ...upgrades] = orders.filter(
            (order) =>
              order.yearStartsAt.getTime() ===
              orders.at(-1)?.yearStartsAt.getTime(),
          );
          if (year?.returned && upgrades.some((order) => !order.returned)) {
            expect(m.captureMessage).toHaveBeenCalledWith(
              expect.stringContaining("cancel the subscription at Polar"),
              expect.objectContaining({
                fingerprint: ["polar-upgrade-without-year", year.id],
              }),
            );
          }
          await database().polarOrder.deleteMany({
            where: { polarSubscriptionId: subscriptionId },
          });
        }),
        { numRuns: 200 },
      );
    } finally {
      vi.useRealTimers();
    }
  }, 120_000);
});
