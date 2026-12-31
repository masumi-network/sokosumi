import { PrismaRaw } from "@sokosumi/database/client";
import { getNextMonthlyPeriodEnd } from "@sokosumi/database/helpers";
import * as fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectCoreLogWhys } from "@/test/core-log";

import {
  startedMonths,
  syncPolarYearlyGrants,
} from "./polar-yearly-grant-sync.service";

/** Credits are stored as cents, base 10^10 (docs/agents/core-credits.md#credit-conversion). */
const CENTS_PER_CREDIT = 10_000_000_000n;

const m = vi.hoisted(() => ({
  prisma: {
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
    polarOrder: { findMany: vi.fn() },
    polarSubscription: { findMany: vi.fn() },
    creditBucket: { findMany: vi.fn() },
    sokoBot: { findFirst: vi.fn(), updateMany: vi.fn() },
    task: { findMany: vi.fn() },
    transaction: { create: vi.fn() },
  },
}));

vi.mock("@/lib/db/prisma", () => ({ default: m.prisma }));
vi.mock("@sentry/node", () => ({ captureException: vi.fn() }));

// Fixed, so a run on an unrelated change cannot fail on a new input.
fc.configureGlobal({ seed: 20261230 });

const ORGANIZATION_ID = "org_1";
const PROJECT_ID = "0190a000-0000-7000-8000-000000000001";

/** A year paid on January 31st, so the short months show the day clamp. */
const SUBSCRIPTION = {
  id: "0190a000-0000-7000-8000-0000000000aa",
  projectId: PROJECT_ID,
  organizationId: ORGANIZATION_ID,
  polarSubscriptionId: "sub_1",
  interval: "year",
  status: "active",
  currentPeriodStart: new Date("2026-01-31T10:00:00.000Z"),
  currentPeriodEnd: new Date("2027-01-31T10:00:00.000Z"),
  cancelAtPeriodEnd: false,
  endedAt: null,
};

/** The order that paid that year, as its payment recorded it. */
const ORDER = {
  polarOrderId: "order_y1",
  polarSubscriptionId: "sub_1",
  yearStartsAt: new Date("2026-01-31T10:00:00.000Z"),
  paidFrom: new Date("2026-01-31T10:00:00.000Z"),
  monthlyCredits: 25_000,
  productName: "Growth yearly",
  refundedAt: null as Date | null,
};

/** An upgrade of that year, paid within its first month. */
function upgrade(polarOrderId: string, monthlyCredits: number) {
  return {
    ...ORDER,
    polarOrderId,
    paidFrom: new Date("2026-02-10T08:00:00.000Z"),
    monthlyCredits,
    productName: `Upgrade ${polarOrderId}`,
  };
}

/** When month 1 to 11 of that year begin, then the year's end. */
const MONTH_STARTS = [
  "2026-02-28T10:00:00.000Z",
  "2026-03-31T10:00:00.000Z",
  "2026-04-30T10:00:00.000Z",
  "2026-05-31T10:00:00.000Z",
  "2026-06-30T10:00:00.000Z",
  "2026-07-31T10:00:00.000Z",
  "2026-08-31T10:00:00.000Z",
  "2026-09-30T10:00:00.000Z",
  "2026-10-31T10:00:00.000Z",
  "2026-11-30T10:00:00.000Z",
  "2026-12-31T10:00:00.000Z",
  "2027-01-31T10:00:00.000Z",
];

let orders: (typeof ORDER)[];
let subscriptions: (typeof SUBSCRIPTION | Record<string, unknown>)[];
/** The grants written so far, by the bucket's unique reference id. */
let buckets: Map<string, { amount: bigint; expiresAt: Date; note: string }>;

function matches(row: Record<string, unknown>, where: Record<string, unknown>) {
  return Object.entries(where).every(([field, condition]) => {
    const value = row[field];
    if (condition === null || typeof condition !== "object") {
      return value === condition;
    }
    if ("in" in condition) return (condition.in as unknown[]).includes(value);
    if ("gt" in condition) return (value as Date) > (condition.gt as Date);
    throw new Error(`The fake does not know the filter on ${field}`);
  });
}

function sync() {
  return syncPolarYearlyGrants(() => true);
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  subscriptions = [SUBSCRIPTION];
  orders = [ORDER];
  buckets = new Map();
  m.prisma.$transaction.mockImplementation((run) => run(m.prisma));
  // The grant locks its order's row, then its subscription's; the Cuso is live.
  m.prisma.$queryRaw.mockImplementation(
    async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = PrismaRaw.sql(strings, ...values);
      return query.sql.includes('INSERT INTO "public"."polar_order"')
        ? orders.filter((row) => row.polarOrderId === query.values[0])
        : subscriptions.filter((row) => row.id === query.values[0]);
    },
  );
  m.prisma.sokoBot.findFirst.mockResolvedValue({ id: "bot_1" });
  // The grant write-locks the live Cuso's row.
  m.prisma.sokoBot.updateMany.mockResolvedValue({ count: 1 });
  m.prisma.polarSubscription.findMany.mockImplementation(async ({ where }) =>
    subscriptions.filter((row) => matches(row, where)),
  );
  m.prisma.polarOrder.findMany.mockImplementation(async ({ where }) =>
    orders.filter((row) => matches(row, where)),
  );
  m.prisma.creditBucket.findMany.mockImplementation(async ({ where }) =>
    where.referenceId.in
      .filter((referenceId: string) => buckets.has(referenceId))
      .map((referenceId: string) => ({ referenceId })),
  );
  m.prisma.task.findMany.mockResolvedValue([]);
  m.prisma.transaction.create.mockImplementation(async ({ data }) => {
    const bucket = data.sourceCreditBucket.create;
    if (buckets.has(bucket.referenceId)) {
      throw Object.assign(new Error("unique"), {
        code: "P2002",
        meta: { target: ["referenceId", "referenceType"] },
      });
    }
    buckets.set(bucket.referenceId, {
      amount: bucket.amount,
      expiresAt: bucket.expiresAt,
      note: bucket.referenceNote,
    });
    return { id: "tx_1" };
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("syncPolarYearlyGrants", () => {
  it("grants the second month as Project credits once it has begun", async () => {
    vi.setSystemTime(new Date("2026-02-28T10:00:00.000Z"));

    const result = await sync();

    expect(result).toEqual({ errors: 0, granted: 1, stoppedEarly: false });
    expect(m.prisma.transaction.create).toHaveBeenCalledTimes(1);
    expect(m.prisma.transaction.create.mock.calls[0]?.[0].data).toEqual({
      amount: 25_000n * CENTS_PER_CREDIT,
      organizationId: ORGANIZATION_ID,
      userId: null,
      sourceCreditBucket: {
        create: {
          amount: 25_000n * CENTS_PER_CREDIT,
          expiresAt: new Date("2026-03-31T10:00:00.000Z"),
          organizationId: ORGANIZATION_ID,
          projectId: PROJECT_ID,
          referenceId: "order_y1:1",
          referenceNote: "Growth yearly",
          referenceType: "POLAR_SUBSCRIPTION_MONTH",
          userId: null,
        },
      },
    });
  });

  it("grants nothing while the first month runs: the paid order granted it", async () => {
    vi.setSystemTime(new Date("2026-02-28T09:59:59.000Z"));

    expect(await sync()).toEqual({
      errors: 0,
      granted: 0,
      stoppedEarly: false,
    });
    expect(buckets.size).toBe(0);
  });

  it("grants months 1 to 11 over the paid year, each expiring when the next begins", async () => {
    for (const monthStart of MONTH_STARTS.slice(0, 11)) {
      vi.setSystemTime(new Date(monthStart));
      await sync();
    }

    expect(
      [...buckets].map(([referenceId, bucket]) => [
        referenceId,
        bucket.expiresAt.toISOString(),
      ]),
    ).toEqual(
      MONTH_STARTS.slice(1).map((nextMonthStart, index) => [
        `order_y1:${index + 1}`,
        nextMonthStart,
      ]),
    );
    expect(
      [...buckets.values()].every(
        (bucket) => bucket.amount === 25_000n * CENTS_PER_CREDIT,
      ),
    ).toBe(true);
  });

  it("grants a month once however often it runs in that month", async () => {
    vi.setSystemTime(new Date("2026-03-31T10:00:00.000Z"));
    await sync();
    vi.setSystemTime(new Date("2026-04-15T00:00:00.000Z"));

    expect(await sync()).toEqual({
      errors: 0,
      granted: 0,
      stoppedEarly: false,
    });
    expect([...buckets.keys()]).toEqual(["order_y1:1", "order_y1:2"]);
    expect(m.prisma.transaction.create).toHaveBeenCalledTimes(2);
  });

  it("grants the months a skipped run missed, none of them already expired", async () => {
    vi.setSystemTime(new Date("2026-02-28T10:00:00.000Z"));
    await sync();
    // No run from March to mid-June: months 2 and 3 passed unseen.
    vi.setSystemTime(new Date("2026-06-15T12:00:00.000Z"));

    expect(await sync()).toEqual({
      errors: 0,
      granted: 3,
      stoppedEarly: false,
    });
    expect(
      [...buckets].map(([referenceId, bucket]) => [
        referenceId,
        bucket.expiresAt.toISOString(),
      ]),
    ).toEqual([
      ["order_y1:1", "2026-03-31T10:00:00.000Z"],
      // Their own month ended: one month from the grant.
      ["order_y1:2", "2026-07-15T12:00:00.000Z"],
      ["order_y1:3", "2026-07-15T12:00:00.000Z"],
      // Still running: its own month end.
      ["order_y1:4", "2026-06-30T10:00:00.000Z"],
    ]);

    vi.setSystemTime(new Date("2026-06-20T00:00:00.000Z"));
    expect(await sync()).toEqual({
      errors: 0,
      granted: 0,
      stoppedEarly: false,
    });
  });

  it("grants nothing when the subscription ended or the order was refunded after it was read", async () => {
    vi.setSystemTime(new Date("2026-02-28T10:00:00.000Z"));
    m.prisma.polarSubscription.findMany.mockResolvedValue([SUBSCRIPTION]);
    m.prisma.polarOrder.findMany.mockResolvedValue([ORDER]);

    subscriptions = [{ ...SUBSCRIPTION, endedAt: new Date() }];
    expect(await sync()).toMatchObject({ errors: 0, granted: 0 });
    subscriptions = [SUBSCRIPTION];
    orders = [{ ...ORDER, refundedAt: new Date() }];
    expect(await sync()).toMatchObject({ errors: 0, granted: 0 });

    expect(m.prisma.transaction.create).not.toHaveBeenCalled();
  });

  it("writes the subscription row it locks, so a refund reading the order's buckets at the same time runs again", async () => {
    vi.setSystemTime(new Date("2026-02-28T10:00:00.000Z"));

    await sync();

    // A refund is Serializable: only a write of the row, not a lock, makes
    // its update fail when its snapshot predates the grant (coding conventions).
    const queries = m.prisma.$queryRaw.mock.calls.map(
      ([strings, ...values]) => PrismaRaw.sql(strings, ...values).sql,
    );
    expect(queries).toContainEqual(
      expect.stringMatching(
        /^\s*UPDATE "public"\."polar_subscription"\s+SET "updatedAt" = "updatedAt"/,
      ),
    );
  });

  it("counts no grant when a concurrent run wrote the month first", async () => {
    vi.setSystemTime(new Date("2026-03-31T10:00:00.000Z"));
    m.prisma.transaction.create.mockRejectedValue(
      Object.assign(new Error("unique"), {
        code: "P2002",
        meta: { target: ["referenceId", "referenceType"] },
      }),
    );

    expect(await sync()).toEqual({
      errors: 0,
      granted: 0,
      stoppedEarly: false,
    });
  });

  it("counts a grant that fails and logs it with its subscription and amount", async () => {
    const errors = expectCoreLogWhys(
      "error",
      "Could not grant a CMO yearly subscription its month of credits",
      ["Writing the month's credit bucket failed"],
      ["db down"],
    );
    vi.setSystemTime(new Date("2026-02-28T10:00:00.000Z"));
    m.prisma.transaction.create.mockRejectedValue(new Error("db down"));

    expect(await sync()).toEqual({
      errors: 1,
      granted: 0,
      stoppedEarly: false,
    });
    expect(errors[0]?.event).toMatchObject({
      operation: "polar_yearly_grant_sync",
      creditGrant: {
        referenceId: "order_y1:1",
        paidOrderId: "order_y1",
        // evlog masks all-digit UUID segments until ticket 14 lands.
        projectId: expect.any(String),
        credits: 25_000,
      },
    });
  });

  it("grants nothing to a past-due subscription, and every started month once Polar collects", async () => {
    vi.setSystemTime(new Date("2026-06-30T10:00:00.000Z"));
    subscriptions = [{ ...SUBSCRIPTION, status: "past_due" }];

    await sync();
    expect(buckets.size).toBe(0);

    subscriptions = [SUBSCRIPTION];
    vi.setSystemTime(new Date("2026-08-02T00:00:00.000Z"));
    await sync();
    expect([...buckets.keys()]).toEqual(
      [1, 2, 3, 4, 5, 6].map((index) => `order_y1:${index}`),
    );
  });

  it("grants nothing to an ended subscription", async () => {
    vi.setSystemTime(new Date("2026-06-30T10:00:00.000Z"));
    subscriptions = [
      {
        ...SUBSCRIPTION,
        status: "canceled",
        endedAt: new Date("2026-06-01T00:00:00.000Z"),
      },
    ];

    await sync();

    expect(buckets.size).toBe(0);
  });

  it("keeps granting to a subscription with a scheduled cancel until its paid year ends", async () => {
    subscriptions = [{ ...SUBSCRIPTION, cancelAtPeriodEnd: true }];

    for (const monthStart of MONTH_STARTS) {
      vi.setSystemTime(new Date(monthStart));
      await sync();
    }

    expect([...buckets.keys()]).toEqual(
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((index) => `order_y1:${index}`),
    );
  });

  it.each([
    ["nothing", [], 50_000],
    ["the first upgrade", ["order_u1"], 35_000],
    ["the second upgrade", ["order_u2"], 25_000],
    ["both upgrades", ["order_u1", "order_u2"], 10_000],
    ["the year's own order", ["order_y1"], 40_000],
    ["every order", ["order_y1", "order_u1", "order_u2"], 0],
  ])(
    "grants the later months of a year upgraded twice as paid for after %s was returned",
    async (_name, returned, credits) => {
      vi.setSystemTime(new Date("2026-02-28T10:00:00.000Z"));
      // Starter's 10,000 to Growth's 25,000 to Scale's 50,000.
      orders = [
        { ...ORDER, monthlyCredits: 10_000 },
        upgrade("order_u1", 15_000),
        upgrade("order_u2", 25_000),
      ].map((order) => ({
        ...order,
        refundedAt: returned.includes(order.polarOrderId) ? new Date() : null,
      }));

      await sync();

      const granted = [...buckets.values()].reduce(
        (sum, bucket) => sum + bucket.amount,
        0n,
      );
      expect(Number(granted / CENTS_PER_CREDIT)).toBe(credits);
    },
  );

  it("grants an upgrade only the months that begin after it was paid", async () => {
    vi.setSystemTime(new Date("2026-05-01T00:00:00.000Z"));
    orders = [
      {
        ...upgrade("order_u1", 15_000),
        // Within month 2, which its payment granted the rest of.
        paidFrom: new Date("2026-04-02T00:00:00.000Z"),
      },
    ];

    await sync();

    expect([...buckets]).toEqual([
      [
        "order_u1:3",
        {
          amount: 15_000n * CENTS_PER_CREDIT,
          expiresAt: new Date("2026-05-31T10:00:00.000Z"),
          note: "Upgrade order_u1",
        },
      ],
    ]);
  });

  it("counts the next twelve months from the renewal order", async () => {
    subscriptions = [
      {
        ...SUBSCRIPTION,
        currentPeriodStart: new Date("2027-01-31T10:00:00.000Z"),
        currentPeriodEnd: new Date("2028-01-31T10:00:00.000Z"),
      },
    ];
    orders = [
      {
        ...ORDER,
        polarOrderId: "order_y2",
        yearStartsAt: new Date("2027-01-31T10:00:00.000Z"),
        paidFrom: new Date("2027-01-31T10:00:00.000Z"),
      },
    ];
    vi.setSystemTime(new Date("2027-01-31T10:00:00.000Z"));
    await sync();
    expect(buckets.size).toBe(0);

    vi.setSystemTime(new Date("2027-02-28T10:00:00.000Z"));
    await sync();

    expect([...buckets]).toEqual([
      [
        "order_y2:1",
        {
          amount: 25_000n * CENTS_PER_CREDIT,
          expiresAt: new Date("2027-03-31T10:00:00.000Z"),
          note: "Growth yearly",
        },
      ],
    ]);
  });

  it("leaves a monthly subscription to its orders", async () => {
    vi.setSystemTime(new Date("2026-06-30T10:00:00.000Z"));
    subscriptions = [{ ...SUBSCRIPTION, interval: "month" }];

    await sync();

    expect(buckets.size).toBe(0);
  });

  it("still grants the last months of a year whose renewal arrived first", async () => {
    vi.setSystemTime(new Date("2027-01-31T10:00:00.000Z"));
    for (let index = 1; index <= 10; index += 1) {
      buckets.set(`order_y1:${index}`, {
        amount: 0n,
        expiresAt: new Date(),
        note: "",
      });
    }
    subscriptions = [
      { ...SUBSCRIPTION, currentPeriodEnd: new Date("2028-01-31T10:00:00Z") },
    ];

    expect(await sync()).toMatchObject({ errors: 0, granted: 1 });
    expect(buckets.get("order_y1:11")?.expiresAt).toEqual(
      new Date("2027-02-28T10:00:00.000Z"),
    );
  });

  it("grants nothing from an order whose payment is not recorded yet", async () => {
    vi.setSystemTime(new Date("2026-02-28T10:00:00.000Z"));
    m.prisma.polarOrder.findMany.mockResolvedValue([
      { ...ORDER, yearStartsAt: null, paidFrom: null, monthlyCredits: null },
    ]);

    expect(await sync()).toMatchObject({ errors: 0, granted: 0 });
  });

  it("stops between grants when the run is told to", async () => {
    vi.setSystemTime(new Date("2026-02-28T10:00:00.000Z"));

    expect(await syncPolarYearlyGrants(() => false)).toEqual({
      errors: 0,
      granted: 0,
      stoppedEarly: true,
    });
  });
});

describe("startedMonths", () => {
  it("lists every started month that begins after the payment once, none of them expired", async () => {
    const start = fc.date({
      min: new Date("2024-01-01T00:00:00.000Z"),
      max: new Date("2032-01-01T00:00:00.000Z"),
      noInvalidDate: true,
    });
    const upTo = (days: number) => fc.integer({ min: 0, max: days * 86_400 });
    await fc.assert(
      fc.property(start, upTo(364), upTo(500), (yearStartsAt, paid, passed) => {
        const after = (seconds: number) =>
          new Date(yearStartsAt.getTime() + seconds * 1000);
        const now = after(passed);
        const paidFrom = after(paid);

        const months = startedMonths(
          { paidFrom, polarOrderId: "order", yearStartsAt },
          now,
        );

        // Month n of the year, counted from its start without the job's loop.
        const starts = Array.from({ length: 12 }, (_, month) => {
          const first = new Date(yearStartsAt);
          first.setUTCDate(1);
          first.setUTCMonth(first.getUTCMonth() + month);
          const days = new Date(
            Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
          ).getUTCDate();
          first.setUTCDate(Math.min(yearStartsAt.getUTCDate(), days));
          return first;
        });
        expect(months.map((month) => month.referenceId)).toEqual(
          starts.flatMap((startsAt, index) =>
            index > 0 && startsAt > paidFrom && startsAt <= now
              ? [`order:${index}`]
              : [],
          ),
        );
        for (const { expiresAt } of months) {
          expect(expiresAt > now).toBe(true);
          expect(expiresAt <= getNextMonthlyPeriodEnd(now, now)).toBe(true);
        }
      }),
      { numRuns: 1000 },
    );
  });
});
