import {
  CreditBucketReferenceType,
  EnterpriseContractStatus,
  type Prisma,
} from "@sokosumi/database";
import type { CreditsViewBucketRow } from "@sokosumi/database/repositories";
import { convertCreditsToCents } from "@sokosumi/utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildCreditsPayload,
  getCreditSummary,
  getCurrentSubscriptionCredits,
  mapSubscription,
} from "@/lib/credits/funding";
import type { NetworkScope } from "@/lib/db/network-scope";

const {
  getMemberByUserIdAndOrganizationIdMock,
  readWalletBucketsForCreditsViewMock,
  resolveActiveAndLatestSubscriptionByReferenceIdMock,
} = vi.hoisted(() => ({
  getMemberByUserIdAndOrganizationIdMock: vi.fn(),
  readWalletBucketsForCreditsViewMock: vi.fn(),
  resolveActiveAndLatestSubscriptionByReferenceIdMock: vi.fn(),
}));

vi.mock("@sokosumi/database/repositories", () => ({
  creditBucketRepository: {
    readWalletBucketsForCreditsView: (...args: unknown[]) =>
      readWalletBucketsForCreditsViewMock(...args),
  },
  memberRepository: {
    getMemberByUserIdAndOrganizationId: (...args: unknown[]) =>
      getMemberByUserIdAndOrganizationIdMock(...args),
  },
  subscriptionRepository: {
    resolveActiveAndLatestSubscriptionByReferenceId: (...args: unknown[]) =>
      resolveActiveAndLatestSubscriptionByReferenceIdMock(...args),
  },
}));

function createSubscriptionRecord(
  overrides: Partial<{
    cancelAtPeriodEnd: boolean | null;
    credits: { remaining: number; total: number; used: number } | null;
    periodEnd: Date | null;
    periodStart: Date | null;
    plan: string;
    status: string;
  }> = {},
) {
  return {
    plan: "starter",
    status: "active",
    periodStart: new Date("2025-01-01T00:00:00.000Z"),
    periodEnd: new Date("2025-02-01T00:00:00.000Z"),
    cancelAtPeriodEnd: false,
    credits: null,
    ...overrides,
  };
}

interface PeriodBucketFixture {
  amountCents: bigint;
  id: string;
  lifetimeUsedCents: bigint;
  periodUsedCents: bigint;
}

function createTransactionClient(params?: {
  activeContract?: {
    id: string;
    organizationId: string;
    activatedAt: Date;
    centsPerMonth: bigint;
    periodCount: number;
    seats: number;
    status: EnterpriseContractStatus;
  } | null;
  buckets?: PeriodBucketFixture[];
  contractPeriods?: Array<{ periodEnd: Date; periodStart: Date }>;
  totalCents?: bigint | null;
  usedCents?: bigint | null;
}): {
  findFirstEnterpriseContract: ReturnType<typeof vi.fn>;
  findManyBuckets: ReturnType<typeof vi.fn>;
  findManyContractPeriods: ReturnType<typeof vi.fn>;
  groupByConsumptions: ReturnType<typeof vi.fn>;
  tx: Prisma.TransactionClient;
} {
  const buckets: PeriodBucketFixture[] =
    params?.buckets ??
    (params?.totalCents != null && params.totalCents > 0n
      ? [
          {
            amountCents: params.totalCents,
            id: "bucket_1",
            lifetimeUsedCents: params.usedCents ?? 0n,
            periodUsedCents: params.usedCents ?? 0n,
          },
        ]
      : []);

  const findManyBuckets = vi.fn().mockResolvedValue(
    buckets.map((bucket) => ({
      amount: bucket.amountCents,
      consumedCents: bucket.lifetimeUsedCents,
      id: bucket.id,
    })),
  );
  const groupByConsumptions = vi
    .fn()
    .mockImplementation(async (args: { where?: { createdAt?: unknown } }) => {
      const periodOnly = args.where?.createdAt != null;
      return buckets.map((bucket) => ({
        _sum: {
          amount: periodOnly
            ? bucket.periodUsedCents
            : bucket.lifetimeUsedCents,
        },
        bucketId: bucket.id,
      }));
    });
  const findFirstEnterpriseContract = vi
    .fn()
    .mockResolvedValue(params?.activeContract ?? null);
  const findManyContractPeriods = vi
    .fn()
    .mockResolvedValue(params?.contractPeriods ?? []);

  return {
    findFirstEnterpriseContract,
    findManyBuckets,
    findManyContractPeriods,
    groupByConsumptions,
    tx: {
      creditBucket: {
        findMany: findManyBuckets,
      },
      creditConsumption: {
        groupBy: groupByConsumptions,
      },
      enterpriseContract: {
        findFirst: findFirstEnterpriseContract,
      },
      enterpriseContractPeriod: {
        findMany: findManyContractPeriods,
      },
    } as unknown as Prisma.TransactionClient,
  };
}

function currentPeriodBucketWhere(now: Date, scope: Record<string, unknown>) {
  return {
    AND: [
      { OR: [{ activatesAt: null }, { activatesAt: { lte: now } }] },
      scope,
      { expiresAt: { gt: now } },
    ],
  };
}

describe("mapSubscription", () => {
  it("returns null when subscription does not exist", () => {
    expect(mapSubscription(null)).toBeNull();
  });

  it("maps subscription fields", () => {
    const periodStart = new Date("2025-01-01T00:00:00.000Z");
    const periodEnd = new Date("2025-02-01T00:00:00.000Z");

    expect(
      mapSubscription({
        plan: "starter",
        status: "active",
        periodStart,
        periodEnd,
        cancelAtPeriodEnd: false,
        credits: { total: 100, used: 42.5, remaining: 57.5 },
      }),
    ).toEqual({
      plan: "starter",
      status: "active",
      periodStart,
      periodEnd,
      cancelAtPeriodEnd: false,
      credits: { total: 100, used: 42.5, remaining: 57.5 },
    });
  });
});

describe("getCreditSummary", () => {
  it("returns buffer and total when subscription credits are present", () => {
    expect(
      getCreditSummary({
        totalCredits: 30,
        subscriptionCredits: {
          remaining: 12,
        },
      }),
    ).toEqual({
      buffer: 18,
      total: 30,
    });
  });

  it("returns full total in buffer when no subscription credits are present", () => {
    expect(
      getCreditSummary({
        totalCredits: 11,
        subscriptionCredits: null,
      }),
    ).toEqual({
      buffer: 11,
      total: 11,
    });
  });

  it("clamps buffer at zero and total at totalCredits when subscription remaining exceeds total", () => {
    expect(
      getCreditSummary({
        totalCredits: 5,
        subscriptionCredits: {
          remaining: 8,
        },
      }),
    ).toEqual({
      buffer: 0,
      total: 5,
    });
  });
});

function billingScope(tx: Prisma.TransactionClient): NetworkScope {
  return {
    network: "mainnet",
    sharedDb: tx,
    networkDb: tx,
  } as unknown as NetworkScope;
}

describe("getCurrentSubscriptionCredits", () => {
  it("returns null when subscription does not exist", async () => {
    const { findManyBuckets, groupByConsumptions, tx } =
      createTransactionClient({
        totalCents: convertCreditsToCents(10),
        usedCents: convertCreditsToCents(3),
      });

    await expect(
      getCurrentSubscriptionCredits({
        subscription: null,
        userId: "user_1",
        organizationId: null,
        scope: billingScope(tx),
      }),
    ).resolves.toBeNull();

    expect(findManyBuckets).not.toHaveBeenCalled();
    expect(groupByConsumptions).not.toHaveBeenCalled();
  });

  it("returns null when period start is missing", async () => {
    const { findManyBuckets, groupByConsumptions, tx } =
      createTransactionClient({
        totalCents: convertCreditsToCents(10),
        usedCents: convertCreditsToCents(3),
      });

    await expect(
      getCurrentSubscriptionCredits({
        subscription: createSubscriptionRecord({ periodStart: null }),
        userId: "user_1",
        organizationId: null,
        scope: billingScope(tx),
      }),
    ).resolves.toBeNull();

    expect(findManyBuckets).not.toHaveBeenCalled();
    expect(groupByConsumptions).not.toHaveBeenCalled();
  });

  it("returns null when period end is missing", async () => {
    const { findManyBuckets, groupByConsumptions, tx } =
      createTransactionClient({
        totalCents: convertCreditsToCents(10),
        usedCents: convertCreditsToCents(3),
      });

    await expect(
      getCurrentSubscriptionCredits({
        subscription: createSubscriptionRecord({ periodEnd: null }),
        userId: "user_1",
        organizationId: null,
        scope: billingScope(tx),
      }),
    ).resolves.toBeNull();

    expect(findManyBuckets).not.toHaveBeenCalled();
    expect(groupByConsumptions).not.toHaveBeenCalled();
  });

  it("returns null when subscription period is not current", async () => {
    const now = new Date("2025-01-15T12:00:00.000Z");
    const { findManyBuckets, groupByConsumptions, tx } =
      createTransactionClient({
        totalCents: convertCreditsToCents(10),
        usedCents: convertCreditsToCents(3),
      });

    await expect(
      getCurrentSubscriptionCredits({
        subscription: createSubscriptionRecord({
          periodStart: new Date("2025-02-01T00:00:00.000Z"),
          periodEnd: new Date("2025-03-01T00:00:00.000Z"),
        }),
        userId: "user_1",
        organizationId: null,
        scope: billingScope(tx),
        now,
      }),
    ).resolves.toBeNull();

    await expect(
      getCurrentSubscriptionCredits({
        subscription: createSubscriptionRecord({
          periodStart: new Date("2024-12-01T00:00:00.000Z"),
          periodEnd: new Date("2025-01-10T00:00:00.000Z"),
        }),
        userId: "user_1",
        organizationId: null,
        scope: billingScope(tx),
        now,
      }),
    ).resolves.toBeNull();

    expect(findManyBuckets).not.toHaveBeenCalled();
    expect(groupByConsumptions).not.toHaveBeenCalled();
  });

  it("aggregates personal subscription credits for current period", async () => {
    const now = new Date("2025-01-15T12:00:00.000Z");
    const periodStart = new Date("2025-01-01T00:00:00.000Z");
    const periodEnd = new Date("2025-02-01T00:00:00.000Z");
    const { findManyBuckets, groupByConsumptions, tx } =
      createTransactionClient({
        totalCents: convertCreditsToCents(10),
        usedCents: convertCreditsToCents(3),
      });

    await expect(
      getCurrentSubscriptionCredits({
        subscription: createSubscriptionRecord({ periodStart, periodEnd }),
        userId: "user_1",
        organizationId: null,
        scope: billingScope(tx),
        now,
      }),
    ).resolves.toEqual({
      total: 10,
      used: 3,
      remaining: 7,
    });

    const bucketWhere = currentPeriodBucketWhere(now, {
      referenceType: CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD,
      userId: "user_1",
      organizationId: null,
      expiresAt: {
        gt: periodStart,
        lte: periodEnd,
      },
      createdAt: {
        lt: now,
      },
    });

    expect(findManyBuckets).toHaveBeenCalledWith({
      select: {
        amount: true,
        consumedCents: true,
        id: true,
      },
      where: bucketWhere,
    });
    expect(groupByConsumptions).toHaveBeenCalledTimes(1);
    expect(groupByConsumptions).toHaveBeenCalledWith(
      expect.objectContaining({
        by: ["bucketId"],
        where: {
          bucketId: { in: ["bucket_1"] },
          createdAt: {
            gte: periodStart,
            lt: now,
          },
        },
      }),
    );
  });

  it("aggregates organization subscription credits for current period", async () => {
    const now = new Date("2025-01-15T12:00:00.000Z");
    const periodStart = new Date("2025-01-01T00:00:00.000Z");
    const periodEnd = new Date("2025-02-01T00:00:00.000Z");
    const { findManyBuckets, groupByConsumptions, tx } =
      createTransactionClient({
        totalCents: convertCreditsToCents(20),
        usedCents: convertCreditsToCents(11),
      });

    await expect(
      getCurrentSubscriptionCredits({
        subscription: createSubscriptionRecord({ periodStart, periodEnd }),
        userId: "user_1",
        organizationId: "org_1",
        scope: billingScope(tx),
        now,
      }),
    ).resolves.toEqual({
      total: 20,
      used: 11,
      remaining: 9,
    });

    expect(findManyBuckets).toHaveBeenCalledWith({
      select: {
        amount: true,
        consumedCents: true,
        id: true,
      },
      where: currentPeriodBucketWhere(now, {
        referenceType: CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD,
        organizationId: "org_1",
        userId: null,
        expiresAt: {
          gt: periodStart,
          lte: periodEnd,
        },
        createdAt: {
          lt: now,
        },
      }),
    });
    expect(groupByConsumptions).toHaveBeenCalledTimes(1);
  });

  it("does not count leftover migrated period tombstones in the monthly bar", async () => {
    const now = new Date("2026-09-15T12:00:00.000Z");
    const { tx } = createTransactionClient({
      buckets: [
        {
          amountCents: convertCreditsToCents(1500),
          id: "live_grant",
          lifetimeUsedCents: 0n,
          periodUsedCents: 0n,
        },
        {
          amountCents: convertCreditsToCents(750),
          id: "migrated_tombstone",
          lifetimeUsedCents: convertCreditsToCents(750),
          periodUsedCents: 0n,
        },
      ],
    });

    await expect(
      getCurrentSubscriptionCredits({
        now,
        organizationId: "org_1",
        subscription: createSubscriptionRecord({
          periodEnd: new Date("2026-10-14T11:10:33.000Z"),
          periodStart: new Date("2026-09-14T11:10:33.000Z"),
        }),
        scope: billingScope(tx),
        userId: "user_1",
      }),
    ).resolves.toEqual({
      remaining: 1500,
      total: 1500,
      used: 0,
    });
  });

  it("keeps this-period usage on the live grant and still ignores empty leftovers", async () => {
    const { tx } = createTransactionClient({
      buckets: [
        {
          amountCents: convertCreditsToCents(1500),
          id: "live_grant",
          lifetimeUsedCents: convertCreditsToCents(736.45),
          periodUsedCents: convertCreditsToCents(736.45),
        },
        {
          amountCents: convertCreditsToCents(750),
          id: "migrated_tombstone",
          lifetimeUsedCents: convertCreditsToCents(750),
          periodUsedCents: 0n,
        },
      ],
    });

    await expect(
      getCurrentSubscriptionCredits({
        now: new Date("2025-01-15T12:00:00.000Z"),
        organizationId: "org_1",
        subscription: createSubscriptionRecord(),
        scope: billingScope(tx),
        userId: "user_1",
      }),
    ).resolves.toEqual({
      remaining: 763.55,
      total: 1500,
      used: 736.45,
    });
  });

  it("returns zero usage and remaining equals total when no consumptions exist", async () => {
    const now = new Date("2025-01-15T12:00:00.000Z");
    const { tx } = createTransactionClient({
      totalCents: convertCreditsToCents(9),
      usedCents: null,
    });

    await expect(
      getCurrentSubscriptionCredits({
        subscription: createSubscriptionRecord(),
        userId: "user_1",
        organizationId: null,
        scope: billingScope(tx),
        now,
      }),
    ).resolves.toEqual({
      total: 9,
      used: 0,
      remaining: 9,
    });
  });

  it("caps used at total so used plus remaining always equals total", async () => {
    const now = new Date("2025-01-15T12:00:00.000Z");
    const { tx } = createTransactionClient({
      totalCents: convertCreditsToCents(9),
      usedCents: convertCreditsToCents(12),
    });

    await expect(
      getCurrentSubscriptionCredits({
        subscription: createSubscriptionRecord(),
        userId: "user_1",
        organizationId: null,
        scope: billingScope(tx),
        now,
      }),
    ).resolves.toEqual({
      total: 9,
      used: 9,
      remaining: 0,
    });
  });

  it("does not constrain bucket creation to period start", async () => {
    const now = new Date("2025-01-15T12:00:00.000Z");
    const periodStart = new Date("2025-01-01T00:00:00.000Z");
    const periodEnd = new Date("2025-02-01T00:00:00.000Z");
    const { findManyBuckets, tx } = createTransactionClient({
      totalCents: convertCreditsToCents(10),
      usedCents: convertCreditsToCents(3),
    });

    await getCurrentSubscriptionCredits({
      subscription: createSubscriptionRecord({ periodStart, periodEnd }),
      userId: "user_1",
      organizationId: null,
      scope: billingScope(tx),
      now,
    });

    expect(findManyBuckets).toHaveBeenCalledWith({
      select: {
        amount: true,
        consumedCents: true,
        id: true,
      },
      where: {
        AND: [
          { OR: [{ activatesAt: null }, { activatesAt: { lte: now } }] },
          expect.objectContaining({
            createdAt: {
              lt: now,
            },
          }),
          { expiresAt: { gt: now } },
        ],
      },
    });
  });
});

function createWalletBucketRow(
  overrides: Partial<CreditsViewBucketRow> & {
    totalCents: bigint;
    remainingCents: bigint;
  },
): CreditsViewBucketRow {
  const used = overrides.totalCents - overrides.remainingCents;
  return {
    id: "bucket_1",
    lifetimeUsedCents: used,
    periodUsedCents: used,
    expiresAt: null,
    createdAt: new Date("2025-01-01T00:00:00.000Z"),
    projectId: null,
    projectName: null,
    referenceType: CreditBucketReferenceType.STRIPE_TOPUP,
    userId: null,
    ...overrides,
  };
}

describe("buildCreditsPayload", () => {
  beforeEach(() => {
    resolveActiveAndLatestSubscriptionByReferenceIdMock.mockReset();
    readWalletBucketsForCreditsViewMock.mockReset();
    getMemberByUserIdAndOrganizationIdMock.mockReset();
    resolveActiveAndLatestSubscriptionByReferenceIdMock.mockResolvedValue({
      active: null,
      latest: null,
    });
    readWalletBucketsForCreditsViewMock.mockResolvedValue([]);
    getMemberByUserIdAndOrganizationIdMock.mockResolvedValue({
      id: "member_1",
      seatAssignedAt: new Date("2025-01-01T00:00:00.000Z"),
    });
  });

  it("uses the latest active subscription and reads wallet buckets in a single pass", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2025-01-15T12:00:00.000Z"));

      const periodStart = new Date("2025-01-01T00:00:00.000Z");
      const periodEnd = new Date("2025-02-01T00:00:00.000Z");
      const activeSubscription = createSubscriptionRecord({
        periodEnd,
        periodStart,
      });
      resolveActiveAndLatestSubscriptionByReferenceIdMock.mockResolvedValue({
        active: activeSubscription,
        latest: activeSubscription,
      });

      const { tx } = createTransactionClient();
      readWalletBucketsForCreditsViewMock.mockResolvedValue([
        createWalletBucketRow({
          id: "sub_bucket",
          totalCents: convertCreditsToCents(10),
          remainingCents: convertCreditsToCents(6),
          lifetimeUsedCents: convertCreditsToCents(4),
          periodUsedCents: convertCreditsToCents(4),
          expiresAt: periodEnd,
          referenceType: CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD,
          userId: "user_1",
        }),
        createWalletBucketRow({
          id: "extra_bucket",
          totalCents: convertCreditsToCents(19),
          remainingCents: convertCreditsToCents(19),
          expiresAt: null,
          userId: "user_1",
        }),
      ]);

      await expect(
        buildCreditsPayload({
          userId: "user_1",
          organizationId: null,
          referenceId: "user_1",
          scope: billingScope(tx),
        }),
      ).resolves.toEqual({
        scope: "personal",
        spendable: 25,
        enterprise: null,
        subscription: {
          cancelAtPeriodEnd: false,
          credits: {
            remaining: 6,
            total: 10,
            used: 4,
          },
          periodEnd,
          periodStart,
          plan: "starter",
          status: "active",
        },
        extra: {
          credits: {
            total: 19,
            remaining: 19,
            used: 0,
          },
          buckets: [
            {
              total: 19,
              remaining: 19,
              expiresAt: null,
            },
          ],
          enterprise: null,
        },
        credits: {
          buffer: 19,
          subscription: {
            cancelAtPeriodEnd: false,
            credits: {
              remaining: 6,
              total: 10,
              used: 4,
            },
            periodEnd,
            periodStart,
            plan: "starter",
            status: "active",
          },
          total: 25,
        },
      });

      expect(
        resolveActiveAndLatestSubscriptionByReferenceIdMock,
      ).toHaveBeenCalledTimes(1);
      expect(readWalletBucketsForCreditsViewMock).toHaveBeenCalledTimes(1);
      expect(readWalletBucketsForCreditsViewMock).toHaveBeenCalledWith(
        "mainnet",
        { workspace: "personal", userId: "user_1" },
        {
          now: new Date("2025-01-15T12:00:00.000Z"),
          subscriptionPeriod: { periodStart, periodEnd },
        },
        tx,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to the latest subscription when none are active (e.g. Stripe ended before local successor exists)", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2025-01-15T12:00:00.000Z"));

      const periodStart = new Date("2025-01-01T00:00:00.000Z");
      const periodEnd = new Date("2025-02-01T00:00:00.000Z");
      const canceledSubscription = createSubscriptionRecord({
        periodEnd,
        periodStart,
        status: "canceled",
      });
      resolveActiveAndLatestSubscriptionByReferenceIdMock.mockResolvedValue({
        active: null,
        latest: canceledSubscription,
      });

      const { tx } = createTransactionClient();
      readWalletBucketsForCreditsViewMock.mockResolvedValue([
        createWalletBucketRow({
          id: "sub_bucket",
          totalCents: convertCreditsToCents(10),
          remainingCents: convertCreditsToCents(6),
          lifetimeUsedCents: convertCreditsToCents(4),
          periodUsedCents: convertCreditsToCents(4),
          expiresAt: periodEnd,
          referenceType: CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD,
          userId: "user_1",
        }),
        createWalletBucketRow({
          id: "extra_bucket",
          totalCents: convertCreditsToCents(19),
          remainingCents: convertCreditsToCents(19),
          expiresAt: null,
          userId: "user_1",
        }),
      ]);

      await expect(
        buildCreditsPayload({
          userId: "user_1",
          organizationId: null,
          referenceId: "user_1",
          scope: billingScope(tx),
        }),
      ).resolves.toEqual({
        scope: "personal",
        spendable: 25,
        enterprise: null,
        subscription: {
          cancelAtPeriodEnd: false,
          credits: {
            remaining: 6,
            total: 10,
            used: 4,
          },
          periodEnd,
          periodStart,
          plan: "starter",
          status: "canceled",
        },
        extra: {
          credits: {
            total: 19,
            remaining: 19,
            used: 0,
          },
          buckets: [
            {
              total: 19,
              remaining: 19,
              expiresAt: null,
            },
          ],
          enterprise: null,
        },
        credits: {
          buffer: 19,
          subscription: {
            cancelAtPeriodEnd: false,
            credits: {
              remaining: 6,
              total: 10,
              used: 4,
            },
            periodEnd,
            periodStart,
            plan: "starter",
            status: "canceled",
          },
          total: 25,
        },
      });

      expect(
        resolveActiveAndLatestSubscriptionByReferenceIdMock,
      ).toHaveBeenCalledTimes(1);
      expect(readWalletBucketsForCreditsViewMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("maps credit bucket rows into extra.buckets with single org context resolution", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2025-01-15T12:00:00.000Z"));

      const expiresAt = new Date("2026-03-01T00:00:00.000Z");
      readWalletBucketsForCreditsViewMock.mockResolvedValue([
        createWalletBucketRow({
          id: "b1",
          totalCents: convertCreditsToCents(20),
          remainingCents: convertCreditsToCents(7.5),
          expiresAt,
        }),
        createWalletBucketRow({
          id: "b2",
          totalCents: convertCreditsToCents(5),
          remainingCents: convertCreditsToCents(5),
          expiresAt: null,
        }),
      ]);

      const { findFirstEnterpriseContract, tx } = createTransactionClient();

      await expect(
        buildCreditsPayload({
          userId: "user_1",
          organizationId: "org_1",
          referenceId: "org_1",
          scope: billingScope(tx),
        }),
      ).resolves.toEqual({
        scope: "organization",
        spendable: 12.5,
        enterprise: null,
        subscription: null,
        extra: {
          credits: {
            total: 25,
            remaining: 12.5,
            used: 12.5,
          },
          buckets: [
            { total: 20, remaining: 7.5, expiresAt },
            { total: 5, remaining: 5, expiresAt: null },
          ],
          enterprise: null,
        },
        credits: {
          buffer: 12.5,
          subscription: null,
          total: 12.5,
        },
      });

      // Regression guard: org context and buckets each resolve once, not 4-5 times.
      expect(findFirstEnterpriseContract).toHaveBeenCalledTimes(1);
      expect(
        resolveActiveAndLatestSubscriptionByReferenceIdMock,
      ).toHaveBeenCalledTimes(1);
      expect(getMemberByUserIdAndOrganizationIdMock).toHaveBeenCalledTimes(1);
      expect(readWalletBucketsForCreditsViewMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads Project credits with the pool for a Project and places them first", async () => {
    const { tx } = createTransactionClient();
    readWalletBucketsForCreditsViewMock.mockResolvedValue([
      createWalletBucketRow({
        id: "pool_bucket",
        totalCents: convertCreditsToCents(5),
        remainingCents: convertCreditsToCents(5),
        expiresAt: null,
        projectId: null,
        projectName: null,
      }),
      createWalletBucketRow({
        id: "proj_bucket",
        totalCents: convertCreditsToCents(10),
        remainingCents: convertCreditsToCents(10),
        expiresAt: null,
        projectId: "project_1",
        projectName: "Acme launch",
      }),
      createWalletBucketRow({
        id: "other_proj_bucket",
        totalCents: convertCreditsToCents(99),
        remainingCents: convertCreditsToCents(99),
        expiresAt: null,
        projectId: "project_2",
        projectName: "Other",
      }),
    ]);

    const payload = await buildCreditsPayload({
      userId: null,
      organizationId: "org_1",
      referenceId: "org_1",
      projectId: "project_1",
      scope: billingScope(tx),
    });

    expect(payload.spendable).toBe(15);
    expect(payload.extra.credits).toEqual({
      total: 15,
      remaining: 15,
      used: 0,
    });
    expect(payload.extra.buckets).toEqual([
      {
        total: 10,
        remaining: 10,
        expiresAt: null,
        project: { id: "project_1", name: "Acme launch" },
      },
      { total: 5, remaining: 5, expiresAt: null },
    ]);
  });

  it("lists Project credits as their own rows, named by Project, outside the organization's totals", async () => {
    const { tx } = createTransactionClient();
    readWalletBucketsForCreditsViewMock.mockResolvedValue([
      createWalletBucketRow({
        id: "pool_bucket",
        totalCents: convertCreditsToCents(5),
        remainingCents: convertCreditsToCents(5),
        expiresAt: null,
        projectId: null,
        projectName: null,
      }),
      createWalletBucketRow({
        id: "proj_bucket",
        totalCents: convertCreditsToCents(10_000),
        remainingCents: convertCreditsToCents(9_000),
        expiresAt: null,
        projectId: "project_1",
        projectName: "Acme launch",
      }),
    ]);

    const payload = await buildCreditsPayload({
      userId: "user_1",
      organizationId: "org_1",
      referenceId: "org_1",
      scope: billingScope(tx),
    });

    expect(payload.extra.buckets).toEqual([
      { total: 5, remaining: 5, expiresAt: null },
      {
        total: 10_000,
        remaining: 9_000,
        expiresAt: null,
        project: { id: "project_1", name: "Acme launch" },
      },
    ]);
    expect(payload.extra.credits).toEqual({ total: 5, remaining: 5, used: 0 });
    expect(payload.spendable).toBe(5);
  });

  it("excludes enterprise pool remaining from credits.buffer and exposes the enterprise wallet", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-07-15T12:00:00.000Z"));

      const periodStart = new Date("2026-07-01T00:00:00.000Z");
      const periodEnd = new Date("2026-08-01T00:00:00.000Z");
      const activatedAt = new Date("2026-07-01T00:00:00.000Z");
      const endsAt = new Date("2027-06-30T23:59:59.999Z");
      const activeSub = createSubscriptionRecord({ periodStart, periodEnd });
      resolveActiveAndLatestSubscriptionByReferenceIdMock.mockResolvedValue({
        active: activeSub,
        latest: activeSub,
      });

      const { findFirstEnterpriseContract, findManyContractPeriods, tx } =
        createTransactionClient({
          activeContract: {
            id: "contract_1",
            organizationId: "org_1",
            activatedAt,
            centsPerMonth: convertCreditsToCents(60_000),
            periodCount: 12,
            seats: 10,
            status: EnterpriseContractStatus.active,
          },
          contractPeriods: [{ periodStart, periodEnd }],
        });

      readWalletBucketsForCreditsViewMock.mockResolvedValue([
        createWalletBucketRow({
          id: "sub_bucket",
          totalCents: convertCreditsToCents(10),
          remainingCents: convertCreditsToCents(6),
          lifetimeUsedCents: convertCreditsToCents(4),
          periodUsedCents: convertCreditsToCents(4),
          expiresAt: periodEnd,
          createdAt: periodStart,
          referenceType: CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD,
          userId: null,
        }),
        createWalletBucketRow({
          id: "extra_bucket",
          totalCents: convertCreditsToCents(20),
          remainingCents: convertCreditsToCents(15),
          expiresAt: null,
          referenceType: CreditBucketReferenceType.STRIPE_TOPUP,
        }),
        createWalletBucketRow({
          id: "ent_bucket",
          totalCents: convertCreditsToCents(50),
          remainingCents: convertCreditsToCents(30),
          expiresAt: null,
          referenceType: CreditBucketReferenceType.ENTERPRISE_PERIOD,
        }),
      ]);

      const payload = await buildCreditsPayload({
        userId: "user_1",
        organizationId: "org_1",
        referenceId: "org_1",
        scope: billingScope(tx),
      });

      expect(payload.scope).toBe("organization");
      expect(payload.spendable).toBe(51);
      expect(payload.extra.enterprise).toEqual({
        credits: {
          total: 50,
          remaining: 30,
          used: 20,
        },
        buckets: [
          {
            total: 50,
            remaining: 30,
            expiresAt: null,
          },
        ],
      });
      expect(payload.enterprise).toEqual({
        activatedAt,
        buckets: [{ expiresAt: null, remaining: 30, total: 50 }],
        credits: { remaining: 30, total: 50, used: 20 },
        currentPeriodEnd: periodEnd,
        endsAt,
        isConsumable: true,
        monthlyCredits: 60_000,
        nextActivationAt: null,
        purchasedSeats: 10,
      });
      expect(payload.credits.buffer).toBe(15);
      expect(payload.credits.total).toBe(51);
      expect(findFirstEnterpriseContract).toHaveBeenCalledTimes(1);
      expect(findManyContractPeriods).toHaveBeenCalledTimes(1);
      expect(readWalletBucketsForCreditsViewMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("excludes seat-level subscription buckets (non-null userId) from organization spendable and subscription credits", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-07-15T12:00:00.000Z"));

      const periodStart = new Date("2026-07-01T00:00:00.000Z");
      const periodEnd = new Date("2026-08-01T00:00:00.000Z");
      const activeSub = createSubscriptionRecord({
        plan: "pro",
        periodStart,
        periodEnd,
      });
      resolveActiveAndLatestSubscriptionByReferenceIdMock.mockResolvedValue({
        active: activeSub,
        latest: activeSub,
      });

      const { tx } = createTransactionClient();
      readWalletBucketsForCreditsViewMock.mockResolvedValue([
        createWalletBucketRow({
          id: "org_sub_bucket",
          totalCents: convertCreditsToCents(40),
          remainingCents: convertCreditsToCents(30),
          lifetimeUsedCents: convertCreditsToCents(10),
          periodUsedCents: convertCreditsToCents(10),
          expiresAt: periodEnd,
          createdAt: periodStart,
          referenceType: CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD,
          userId: null,
        }),
        createWalletBucketRow({
          id: "seat_level_sub_bucket",
          totalCents: convertCreditsToCents(12),
          remainingCents: convertCreditsToCents(12),
          lifetimeUsedCents: 0n,
          periodUsedCents: 0n,
          expiresAt: periodEnd,
          createdAt: periodStart,
          referenceType: CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD,
          userId: "user_1",
        }),
        createWalletBucketRow({
          id: "org_topup_bucket",
          totalCents: convertCreditsToCents(15),
          remainingCents: convertCreditsToCents(15),
          expiresAt: null,
          referenceType: CreditBucketReferenceType.STRIPE_TOPUP,
          userId: null,
        }),
      ]);

      const payload = await buildCreditsPayload({
        userId: "user_1",
        organizationId: "org_1",
        referenceId: "org_1",
        scope: billingScope(tx),
      });

      expect(payload.spendable).toBe(45);
      expect(payload.subscription?.credits).toEqual({
        total: 40,
        used: 10,
        remaining: 30,
      });
      expect(payload.credits.buffer).toBe(15);
    } finally {
      vi.useRealTimers();
    }
  });
});
