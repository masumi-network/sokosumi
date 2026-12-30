import { PrismaRaw } from "@sokosumi/database/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectCoreLogWhys } from "@/test/core-log";

import { syncPolarYearlyGrants } from "./polar-yearly-grant-sync.service";

/** Credits are stored as cents, base 10^10 (docs/agents/core-credits.md#credit-conversion). */
const CENTS_PER_CREDIT = 10_000_000_000n;

const m = vi.hoisted(() => ({
  listPolarProducts: vi.fn(),
  captureMessage: vi.fn(),
  prisma: {
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
    polarOrder: { findMany: vi.fn() },
    polarSubscription: { findMany: vi.fn() },
    creditBucket: { findMany: vi.fn(), findUnique: vi.fn() },
    sokoBot: { findFirst: vi.fn(), updateMany: vi.fn() },
    task: { findMany: vi.fn() },
    transaction: { create: vi.fn() },
  },
}));

vi.mock("@/clients/polar.client", () => ({
  listPolarProducts: m.listPolarProducts,
}));
vi.mock("@/lib/db/prisma", () => ({ default: m.prisma }));
vi.mock("@sentry/node", () => ({
  captureException: vi.fn(),
  captureMessage: m.captureMessage,
}));

const GRANT_FAILED =
  "Reading what the paid year still covers or writing the month's credit bucket failed";
const ORGANIZATION_ID = "org_1";
const PROJECT_ID = "0190a000-0000-7000-8000-000000000001";

function yearlyProduct(
  id: string,
  name: string,
  tier: string,
  credits: string,
) {
  return {
    id,
    name,
    is_recurring: true,
    recurring_interval: "year",
    recurring_interval_count: 1,
    metadata: { kind: "plan", tier, credits },
    prices: [
      {
        amount_type: "fixed",
        is_archived: false,
        price_amount: 100,
        price_currency: "usd",
      },
    ],
  };
}

/** A year paid on January 31st, so the short months show the day clamp. */
const SUBSCRIPTION = {
  id: "0190a000-0000-7000-8000-0000000000aa",
  projectId: PROJECT_ID,
  organizationId: ORGANIZATION_ID,
  polarProductId: "prod_growth_year",
  interval: "year",
  status: "active",
  currentPeriodStart: new Date("2026-01-31T10:00:00.000Z"),
  currentPeriodEnd: new Date("2027-01-31T10:00:00.000Z"),
  cancelAtPeriodEnd: false,
  lastPaidOrderId: "order_y1",
  lastPaidOrderRefundedAt: null,
  endedAt: null,
};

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

/** The upgrades Core recorded, by the order that paid their year. */
let upgrades: {
  upgradesOrderId: string | null;
  addedMonthlyCredits: number | null;
  refundedAt: Date | null;
}[];
let subscriptions: (typeof SUBSCRIPTION | Record<string, unknown>)[];
/** The grants written so far, by the bucket's unique reference id. */
let buckets: Map<string, { amount: bigint; expiresAt: Date; note: string }>;

function matches(row: Record<string, unknown>, where: Record<string, unknown>) {
  return Object.entries(where).every(([field, condition]) => {
    const value = row[field];
    if (condition === null || typeof condition !== "object") {
      return value === condition;
    }
    if ("not" in condition) return value !== condition.not;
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
  buckets = new Map();
  upgrades = [];
  m.listPolarProducts.mockResolvedValue([
    yearlyProduct("prod_starter_year", "Starter yearly", "starter", "10000"),
    yearlyProduct("prod_growth_year", "Growth yearly", "growth", "25000"),
    yearlyProduct("prod_scale_year", "Scale yearly", "scale", "50000"),
  ]);
  m.prisma.$transaction.mockImplementation((run) => run(m.prisma));
  // The grant locks its subscription row by id; the Cuso is live.
  m.prisma.$queryRaw.mockImplementation(
    async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const {
        values: [id],
      } = PrismaRaw.sql(strings, ...values);
      return subscriptions.filter((row) => row.id === id);
    },
  );
  m.prisma.sokoBot.findFirst.mockResolvedValue({ id: "bot_1" });
  // The grant write-locks the live Cuso's row.
  m.prisma.sokoBot.updateMany.mockResolvedValue({ count: 1 });
  m.prisma.polarSubscription.findMany.mockImplementation(async ({ where }) =>
    subscriptions.filter((row) => matches(row, where)),
  );
  m.prisma.creditBucket.findMany.mockImplementation(async ({ where }) =>
    where.referenceId.in
      .filter((referenceId: string) => buckets.has(referenceId))
      .map((referenceId: string) => ({ referenceId })),
  );
  m.prisma.creditBucket.findUnique.mockImplementation(
    async ({ where }) =>
      buckets.get(where.referenceId_referenceType.referenceId) ?? null,
  );
  m.prisma.polarOrder.findMany.mockImplementation(async ({ where }) =>
    upgrades.filter((row) => row.upgradesOrderId === where.upgradesOrderId),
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

  it("grants nothing when the subscription ended or its order was refunded after it was read", async () => {
    vi.setSystemTime(new Date("2026-02-28T10:00:00.000Z"));
    const locked = [
      [{ ...SUBSCRIPTION, endedAt: new Date() }],
      [{ ...SUBSCRIPTION, lastPaidOrderRefundedAt: new Date() }],
    ];
    m.prisma.$queryRaw.mockImplementation(
      async (strings: TemplateStringsArray, ...values: unknown[]) =>
        PrismaRaw.sql(strings, ...values).sql.includes(
          'UPDATE "public"."polar_subscription"',
        )
          ? locked.shift()
          : [],
    );

    expect(await sync()).toEqual({
      errors: 0,
      granted: 0,
      stoppedEarly: false,
    });
    expect(await sync()).toEqual({
      errors: 0,
      granted: 0,
      stoppedEarly: false,
    });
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
      [GRANT_FAILED],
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

  it("grants the tier the subscription is on when the month begins", async () => {
    vi.setSystemTime(new Date("2026-02-28T10:00:00.000Z"));
    await sync();
    subscriptions = [{ ...SUBSCRIPTION, polarProductId: "prod_starter_year" }];
    vi.setSystemTime(new Date("2026-03-31T10:00:00.000Z"));
    await sync();

    expect(buckets.get("order_y1:1")).toMatchObject({
      amount: 25_000n * CENTS_PER_CREDIT,
      note: "Growth yearly",
    });
    expect(buckets.get("order_y1:2")).toMatchObject({
      amount: 10_000n * CENTS_PER_CREDIT,
      note: "Starter yearly",
    });
  });

  describe("after an upgrade", () => {
    /** An upgrade Core recorded for the year `order_y1` paid. */
    function upgrade(
      addedMonthlyCredits: number,
      paid: "paid" | "returned",
      upgradesOrderId: string | null = "order_y1",
    ) {
      return {
        upgradesOrderId,
        addedMonthlyCredits,
        refundedAt: paid === "returned" ? new Date() : null,
      };
    }

    /** Month 1 of a year whose own order granted Starter's month 0. */
    async function monthOne(
      tier: string,
      recorded: typeof upgrades,
      baseCredits: bigint | null = 10_000n,
    ) {
      vi.setSystemTime(new Date("2026-02-28T10:00:00.000Z"));
      subscriptions = [
        { ...SUBSCRIPTION, polarProductId: `prod_${tier}_year` },
      ];
      upgrades = recorded;
      if (baseCredits !== null) {
        buckets.set("order_y1:0", {
          amount: baseCredits * CENTS_PER_CREDIT,
          expiresAt: new Date("2026-02-28T10:00:00.000Z"),
          note: "Starter yearly",
        });
      }
      const result = await sync();
      const granted = buckets.get("order_y1:1");
      return {
        errors: result.errors,
        credits: granted && Number(granted.amount / CENTS_PER_CREDIT),
      };
    }

    it.each([
      ["no upgrade", "starter", [], 10_000],
      ["a paid upgrade", "growth", [upgrade(15_000, "paid")], 25_000],
      ["a returned upgrade", "growth", [upgrade(15_000, "returned")], 10_000],
      [
        "two paid upgrades",
        "scale",
        [upgrade(15_000, "paid"), upgrade(25_000, "paid")],
        50_000,
      ],
      [
        "two upgrades, the second returned",
        "scale",
        [upgrade(15_000, "paid"), upgrade(25_000, "returned")],
        25_000,
      ],
      [
        "two upgrades, the first returned",
        "scale",
        [upgrade(15_000, "returned"), upgrade(25_000, "paid")],
        35_000,
      ],
      [
        "two upgrades, both returned",
        "scale",
        [upgrade(15_000, "returned"), upgrade(25_000, "returned")],
        10_000,
      ],
      [
        "a returned upgrade, then a move back",
        "starter",
        [upgrade(15_000, "returned")],
        10_000,
      ],
      [
        "a paid upgrade, a returned one and a move back below both",
        "starter",
        [upgrade(15_000, "paid"), upgrade(25_000, "returned")],
        10_000,
      ],
      [
        "a returned upgrade, a move back and the upgrade paid again",
        "growth",
        [upgrade(15_000, "returned"), upgrade(15_000, "paid")],
        25_000,
      ],
      [
        "a returned upgrade of the year before",
        "growth",
        [upgrade(15_000, "returned", "order_y0")],
        25_000,
      ],
      [
        "an upgrade without a recorded year",
        "growth",
        [upgrade(15_000, "paid", null)],
        25_000,
      ],
    ])(
      "grants what is paid for after %s",
      async (_name, tier, recorded, credits) => {
        expect(await monthOne(tier, recorded)).toEqual({ errors: 0, credits });
      },
    );

    it("grants nothing yet when the year's first month is missing after a return, and the month once it is there", async () => {
      expectCoreLogWhys(
        "error",
        "Could not grant a CMO yearly subscription its month of credits",
        [GRANT_FAILED],
        ["The paid order's first month of credits is missing"],
      );
      const returned = [upgrade(15_000, "returned")];

      expect(await monthOne("growth", returned, null)).toEqual({
        errors: 1,
        credits: undefined,
      });
      expect(await monthOne("growth", returned)).toEqual({
        errors: 0,
        credits: 10_000,
      });
    });
  });

  it("counts the next twelve months from the renewal order", async () => {
    subscriptions = [
      {
        ...SUBSCRIPTION,
        currentPeriodStart: new Date("2027-01-31T10:00:00.000Z"),
        currentPeriodEnd: new Date("2028-01-31T10:00:00.000Z"),
        lastPaidOrderId: "order_y2",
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

  it("reports a subscription whose product is not a plan in the catalog and grants the others", async () => {
    vi.setSystemTime(new Date("2026-02-28T10:00:00.000Z"));
    subscriptions = [
      { ...SUBSCRIPTION, id: "sub_gone", polarProductId: "prod_gone" },
      { ...SUBSCRIPTION, lastPaidOrderId: "order_other" },
    ];

    expect(await sync()).toEqual({
      errors: 1,
      granted: 1,
      stoppedEarly: false,
    });
    expect(m.captureMessage).toHaveBeenCalledTimes(1);
    expect([...buckets.keys()]).toEqual(["order_other:1"]);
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
