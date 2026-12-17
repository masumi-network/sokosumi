import { TaskPaymentClaimStatus } from "@sokosumi/database";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { testNetworkScope } from "@/test-fixtures/network-scope";

const {
  redisStore,
  redisMock,
  getRedisClientMock,
  getPurchaseMock,
  refundMock,
  createNotificationMock,
  prismaMock,
} = vi.hoisted(() => {
  const store = new Map<string, string>();
  const redis = {
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
      return "OK";
    }),
    del: vi.fn(async (key: string) => {
      store.delete(key);
      return 1;
    }),
  };
  return {
    redisStore: store,
    redisMock: redis,
    getRedisClientMock: vi.fn(() => redis),
    getPurchaseMock: vi.fn(),
    refundMock: vi.fn(),
    createNotificationMock: vi.fn().mockResolvedValue({ created: true }),
    prismaMock: {
      $transaction: vi.fn(),
      taskEvent: { findUnique: vi.fn().mockResolvedValue(null) },
      taskSpendApproval: {
        findMany: vi.fn().mockResolvedValue([]),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      task: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      user: { findUnique: vi.fn().mockResolvedValue(null) },
    },
  };
});

vi.mock("@/lib/redis", () => ({
  getRedisClient: getRedisClientMock,
}));

vi.mock("@/clients/masumi", () => ({
  masumiClients: () => ({
    payment: {
      getPurchaseByBlockchainIdentifier: getPurchaseMock,
      requestRefund: vi.fn(),
    },
  }),
}));

vi.mock("@/lib/credits/refund", () => ({
  refund: refundMock,
}));

vi.mock("@/helpers/notifications", () => ({
  createNotification: createNotificationMock,
  resolveDelivery: vi.fn().mockResolvedValue({ email: false }),
}));

vi.mock("@/clients/email.client", () => ({
  sendEmail: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: prismaMock,
  networkPrisma: vi.fn(() => prismaMock),
}));

import { sweepMasumiDisputesAndReminders } from "./coworker-spend-notices";

function makeClaim(id: string, createdAtIso: string) {
  return {
    id,
    createdAt: new Date(createdAtIso),
    status: TaskPaymentClaimStatus.DISPUTE_REQUESTED,
    blockchainIdentifier: `chain-${id}`,
    purchasePayload: {
      unlockTime: new Date("2026-12-25T00:00:00.000Z").toISOString(),
    },
    disputeRequestedAt: new Date("2026-12-16T00:00:00.000Z"),
    refundTransactionId: null,
    taskEventId: null,
    transaction: {
      id: `tx-${id}`,
      amount: -10_000_000_000n,
      userId: "user_1",
      organizationId: null,
      coworkerId: "cow_1",
      workspaceId: "ws_1",
      taskId: "tsk_1",
      creditConsumptions: [],
    },
  };
}

describe("sweepMasumiDisputesAndReminders cursor pagination", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    redisStore.clear();
    getRedisClientMock.mockReturnValue(redisMock);
    redisMock.get.mockImplementation(
      async (key: string) => redisStore.get(key) ?? null,
    );
    redisMock.set.mockImplementation(async (key: string, value: string) => {
      redisStore.set(key, value);
      return "OK";
    });
    redisMock.del.mockImplementation(async (key: string) => {
      redisStore.delete(key);
      return 1;
    });
    createNotificationMock.mockResolvedValue({ created: true });
    prismaMock.taskEvent.findUnique.mockResolvedValue(null);
    prismaMock.taskSpendApproval.findMany.mockResolvedValue([]);
    prismaMock.taskSpendApproval.updateMany.mockResolvedValue({ count: 0 });
    prismaMock.task.updateMany.mockResolvedValue({ count: 0 });
    prismaMock.user.findUnique.mockResolvedValue(null);
  });

  it("persists keyset cursor across ticks past maxBatches and clears it on wrap-around", async () => {
    const claims = [
      makeClaim("c1", "2026-12-16T01:00:00.000Z"),
      makeClaim("c2", "2026-12-16T02:00:00.000Z"),
      makeClaim("c3", "2026-12-16T03:00:00.000Z"),
    ];

    const findMany = vi
      .fn()
      // Tick 1: dispute batch 1 returns [c1, c2] (hits batchSize=2, maxBatches=1)
      .mockResolvedValueOnce([claims[0], claims[1]])
      // Tick 1: reminders empty
      .mockResolvedValueOnce([])
      // Tick 2: dispute batch 1 resumes after c2 and returns [c3] (< batchSize -> reachedEnd)
      .mockResolvedValueOnce([claims[2]])
      // Tick 2: reminders empty
      .mockResolvedValueOnce([]);

    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const update = vi.fn().mockResolvedValue({});
    const networkDb = {
      taskPaymentClaim: { findMany, updateMany, update },
    };
    const scope = {
      ...testNetworkScope(),
      networkDb,
      netTransactionOnce: vi.fn(
        async (fn: (tx: typeof networkDb) => Promise<unknown>) => fn(networkDb),
      ),
    } as never;
    prismaMock.$transaction.mockImplementation(
      async (fn: (tx: typeof networkDb) => Promise<unknown>) => fn(networkDb),
    );

    // c1 & c2 are still disputed on-chain; c3 settled as RefundWithdrawn.
    getPurchaseMock.mockImplementation(async (id: string) => ({
      isErr: () => false,
      value: {
        onChainState: id === "chain-c3" ? "RefundWithdrawn" : "Disputed",
      },
    }));
    refundMock.mockResolvedValue("ref_tx_c3");

    const now = new Date("2026-12-17T00:00:00.000Z");

    // Tick 1: hits maxBatches=1 after [c1, c2], saves cursor at c2.
    const tick1 = await sweepMasumiDisputesAndReminders(scope, now, {
      batchSize: 2,
      maxBatches: 1,
    });
    expect(tick1).toEqual({ settledRefunds: 0, remindersSent: 0 });
    const cursorKey = "coworker:dispute-sweep:mainnet:disputes:cursor";
    expect(JSON.parse(redisStore.get(cursorKey) ?? "{}")).toEqual({
      createdAt: "2026-12-16T02:00:00.000Z",
      id: "c2",
    });

    // Tick 2: resumes strictly after c2, settles c3, and deletes cursor on end.
    const tick2 = await sweepMasumiDisputesAndReminders(scope, now, {
      batchSize: 2,
      maxBatches: 1,
    });
    expect(tick2).toEqual({ settledRefunds: 1, remindersSent: 0 });
    expect(findMany.mock.calls[2]?.[0]?.where).toMatchObject({
      OR: [
        { createdAt: { gt: new Date("2026-12-16T02:00:00.000Z") } },
        {
          createdAt: new Date("2026-12-16T02:00:00.000Z"),
          id: { gt: "c2" },
        },
      ],
    });
    expect(redisStore.has(cursorKey)).toBe(false);
  });

  it("saves cursor at the last processed claim when shouldContinue stops mid-batch", async () => {
    const claims = [
      makeClaim("c1", "2026-12-16T01:00:00.000Z"),
      makeClaim("c2", "2026-12-16T02:00:00.000Z"),
    ];
    const findMany = vi
      .fn()
      .mockResolvedValueOnce(claims)
      .mockResolvedValueOnce([]);
    const scope = {
      ...testNetworkScope(),
      networkDb: { taskPaymentClaim: { findMany } },
    } as never;

    getPurchaseMock.mockResolvedValue({
      isErr: () => false,
      value: { onChainState: "Disputed" },
    });

    // Allow batch start + claim 1, then stop before claim 2.
    let checks = 0;
    const shouldContinue = () => {
      checks += 1;
      return checks <= 2;
    };

    await sweepMasumiDisputesAndReminders(
      scope,
      new Date("2026-12-17T00:00:00.000Z"),
      { batchSize: 10, maxBatches: 5, shouldContinue },
    );

    const cursorKey = "coworker:dispute-sweep:mainnet:disputes:cursor";
    expect(JSON.parse(redisStore.get(cursorKey) ?? "{}")).toEqual({
      createdAt: "2026-12-16T01:00:00.000Z",
      id: "c1",
    });
  });

  it("fails open without throwing when Redis is unavailable", async () => {
    getRedisClientMock.mockReturnValue(null as never);
    const findMany = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    const scope = {
      ...testNetworkScope(),
      networkDb: { taskPaymentClaim: { findMany } },
    } as never;

    await expect(
      sweepMasumiDisputesAndReminders(
        scope,
        new Date("2026-12-17T00:00:00.000Z"),
      ),
    ).resolves.toEqual({ settledRefunds: 0, remindersSent: 0 });
  });
});
