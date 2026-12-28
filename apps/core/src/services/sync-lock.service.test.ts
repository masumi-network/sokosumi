import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  lockUpdateManyMock,
  lockUpdateManyRootMock,
  lockUpsertMock,
  prismaTransactionMock,
} = vi.hoisted(() => ({
  lockUpdateManyMock: vi.fn(),
  lockUpdateManyRootMock: vi.fn(),
  lockUpsertMock: vi.fn(),
  prismaTransactionMock: vi.fn(),
}));

vi.mock("@/config/env", () => ({
  getEnv: () => ({
    LOCK_TIMEOUT: 120000,
    INSTANCE_ID: "instance-test",
  }),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $transaction: prismaTransactionMock,
    lock: {
      updateMany: lockUpdateManyRootMock,
    },
  },
}));

async function getSyncLockService() {
  const module = await import("./sync-lock.service");
  return module.syncLockService;
}

describe("syncLockService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaTransactionMock.mockImplementation(
      async (callback: (tx: unknown) => unknown) => {
        return await callback({
          lock: {
            updateMany: lockUpdateManyMock,
            upsert: lockUpsertMock,
          },
        });
      },
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("creates and acquires a lock when lock does not exist", async () => {
    const syncLockService = await getSyncLockService();
    const acquiredAt = new Date("2026-02-24T12:00:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(acquiredAt);

    lockUpsertMock.mockResolvedValue({ key: "agents-sync" });
    lockUpdateManyMock.mockResolvedValue({ count: 1 });

    const lock = await syncLockService.acquireLock("agents-sync");

    expect(lockUpsertMock).toHaveBeenCalledWith({
      where: { key: "agents-sync" },
      create: { key: "agents-sync" },
      update: {},
    });
    expect(lockUpdateManyMock).toHaveBeenCalledWith({
      where: {
        key: "agents-sync",
        OR: [
          { isLocked: false },
          { isLocked: true, lockedAt: null },
          {
            isLocked: true,
            lockedAt: {
              lt: new Date(acquiredAt.getTime() - 120000),
            },
          },
        ],
      },
      data: {
        isLocked: true,
        lockedBy: expect.stringMatching(/^instance-test:/),
        lockedAt: acquiredAt,
      },
    });
    expect(lock).toEqual({
      key: "agents-sync",
      ownerToken: expect.stringMatching(/^instance-test:/),
    });
  });

  it("throws when lock is active and not expired", async () => {
    const syncLockService = await getSyncLockService();
    lockUpsertMock.mockResolvedValue({ key: "agents-sync" });
    lockUpdateManyMock.mockResolvedValue({ count: 0 });

    await expect(syncLockService.acquireLock("agents-sync")).rejects.toThrow(
      "LOCK_IS_LOCKED",
    );
  });

  const uniqueViolation = (meta?: Record<string, unknown>) =>
    Object.assign(new Error("Unique constraint failed"), {
      code: "P2002",
      meta,
    });

  it.each([
    [
      "the adapter's constraint index",
      {
        driverAdapterError: {
          cause: { constraint: { index: "Lock_key_key" } },
        },
      },
    ],
    ["a target naming the index", { target: "Lock_key_key" }],
    ["a single-field target `key`", { target: ["key"] }],
  ])(
    "answers a unique violation on the lock key (%s) as locked",
    async (_name, meta) => {
      const syncLockService = await getSyncLockService();
      prismaTransactionMock.mockRejectedValue(uniqueViolation(meta));

      await expect(syncLockService.acquireLock("agents-sync")).rejects.toThrow(
        "LOCK_IS_LOCKED",
      );
    },
  );

  it.each([
    [
      "the primary key",
      {
        driverAdapterError: { cause: { constraint: { index: "Lock_pkey" } } },
      },
    ],
    ["a target naming the primary key", { target: "Lock_pkey" }],
    ["a target of another field", { target: ["id"] }],
    ["a composite target containing `key`", { target: ["key", "id"] }],
    ["no constraint information", undefined],
    ["empty metadata", {}],
  ])(
    "rethrows a unique violation on %s as the original error",
    async (_name, meta) => {
      const syncLockService = await getSyncLockService();
      const failure = uniqueViolation(meta);
      prismaTransactionMock.mockRejectedValue(failure);

      await expect(syncLockService.acquireLock("agents-sync")).rejects.toBe(
        failure,
      );
    },
  );

  it("rethrows any other error of the transaction unchanged", async () => {
    const syncLockService = await getSyncLockService();
    const failure = Object.assign(new Error("connection lost"), {
      code: "P1001",
    });
    prismaTransactionMock.mockRejectedValue(failure);

    await expect(syncLockService.acquireLock("agents-sync")).rejects.toBe(
      failure,
    );
  });

  it("acquires lock when a stale lock exists", async () => {
    const syncLockService = await getSyncLockService();

    lockUpsertMock.mockResolvedValue({ key: "agents-sync" });
    lockUpdateManyMock.mockResolvedValue({ count: 1 });

    const lock = await syncLockService.acquireLock("agents-sync");

    expect(lockUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          key: "agents-sync",
        }),
      }),
    );
    expect(lock.ownerToken).toMatch(/^instance-test:/);
  });

  it("takes over a lock its holder stopped renewing, sooner than the lock timeout", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-18T12:00:00Z") });
    const syncLockService = await getSyncLockService();
    lockUpsertMock.mockResolvedValue({ key: "launch-film:job-1" });
    lockUpdateManyMock.mockResolvedValue({ count: 1 });
    const threshold = () =>
      lockUpdateManyMock.mock.calls.at(-1)![0].where.OR[2].lockedAt.lt;

    await syncLockService.acquireLock("launch-film:job-1", {
      staleAfterMs: 60_000,
    });
    expect(threshold()).toEqual(new Date("2026-12-18T11:59:00Z"));
    await syncLockService.acquireLock("launch-film:job-1");
    expect(threshold()).toEqual(new Date("2026-12-18T11:58:00Z"));
  });

  it("renews a lock only for its owner, and says when another caller took it over", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-18T12:00:00Z") });
    const syncLockService = await getSyncLockService();
    lockUpdateManyRootMock.mockResolvedValueOnce({ count: 1 });
    expect(
      await syncLockService.renewLock("launch-film:job-1", "instance:a"),
    ).toBe(true);
    expect(lockUpdateManyRootMock).toHaveBeenCalledWith({
      where: {
        key: "launch-film:job-1",
        isLocked: true,
        lockedBy: "instance:a",
      },
      data: { lockedAt: new Date("2026-12-18T12:00:00Z") },
    });
    lockUpdateManyRootMock.mockResolvedValueOnce({ count: 0 });
    expect(
      await syncLockService.renewLock("launch-film:job-1", "instance:a"),
    ).toBe(false);
  });

  it("releases only when owner token matches", async () => {
    const syncLockService = await getSyncLockService();
    lockUpdateManyRootMock.mockResolvedValue({ count: 1 });

    const result = await syncLockService.releaseLock(
      "agents-sync",
      "instance-test:token-1",
    );

    expect(result).toBe(true);
    expect(lockUpdateManyRootMock).toHaveBeenCalledWith({
      where: {
        key: "agents-sync",
        isLocked: true,
        lockedBy: "instance-test:token-1",
      },
      data: {
        isLocked: false,
        lockedBy: null,
        lockedAt: null,
      },
    });
  });

  it("does not release when ownership changed", async () => {
    const syncLockService = await getSyncLockService();
    lockUpdateManyRootMock.mockResolvedValue({ count: 0 });

    const result = await syncLockService.releaseLock(
      "agents-sync",
      "instance-test:token-1",
    );

    expect(result).toBe(false);
  });
});
