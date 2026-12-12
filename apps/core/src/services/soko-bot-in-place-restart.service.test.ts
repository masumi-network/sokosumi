import { beforeEach, describe, expect, it, vi } from "vitest";

const BOT_ID = "cccccccc-cccc-4ccc-8ccc-000000000099";

const mocks = vi.hoisted(() => ({
  sokoBotFindUnique: vi.fn(),
  sokoBotUpdate: vi.fn(),
  sokoBotUpdateMany: vi.fn(),
  sokoBotTurnFindMany: vi.fn(),
  sokoBotTurnFindFirst: vi.fn(),
  sokoBotMemoryRevisionCreate: vi.fn(),
  txQueryRaw: vi.fn(),
  serializableTransaction: vi.fn(),
  resetSession: vi.fn(),
  deliverRuntimeCancellation: vi.fn(),
  settleTurn: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $transaction: mocks.serializableTransaction,
    sokoBot: {
      findUnique: mocks.sokoBotFindUnique,
      update: mocks.sokoBotUpdate,
      updateMany: mocks.sokoBotUpdateMany,
    },
    sokoBotTurn: {
      findMany: mocks.sokoBotTurnFindMany,
      findFirst: mocks.sokoBotTurnFindFirst,
    },
    sokoBotMemoryRevision: {
      create: mocks.sokoBotMemoryRevisionCreate,
    },
  },
}));

vi.mock("@/lib/evlog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/evlog")>()),
  recordCoreWarning: vi.fn(),
  emitCoreWarning: vi.fn(),
}));

import { CMO_ADMIN_RESTART_MEMORY_SOURCE } from "@/services/cmo-cuso.service";
import {
  SokoBotBusyError,
  SokoBotNotFoundError,
  sokoBotControlPlane,
} from "@/services/soko-bot-control-plane.service";

describe("sokoBotControlPlane.resetForInPlaceRestart", () => {
  let txClient: {
    $queryRaw: typeof mocks.txQueryRaw;
    sokoBot: {
      findUnique: typeof mocks.sokoBotFindUnique;
      update: typeof mocks.sokoBotUpdate;
    };
    sokoBotTurn: {
      findFirst: typeof mocks.sokoBotTurnFindFirst;
    };
    sokoBotMemoryRevision: {
      create: typeof mocks.sokoBotMemoryRevisionCreate;
    };
  };

  beforeEach(() => {
    vi.clearAllMocks();
    txClient = {
      $queryRaw: mocks.txQueryRaw,
      sokoBot: {
        findUnique: mocks.sokoBotFindUnique,
        update: mocks.sokoBotUpdate,
      },
      sokoBotTurn: {
        findFirst: mocks.sokoBotTurnFindFirst,
      },
      sokoBotMemoryRevision: {
        create: mocks.sokoBotMemoryRevisionCreate,
      },
    };
    mocks.txQueryRaw.mockResolvedValue([{ id: BOT_ID }]);
    mocks.serializableTransaction.mockImplementation(
      async (run: (tx: typeof txClient) => Promise<unknown>) => run(txClient),
    );
    mocks.sokoBotFindUnique.mockResolvedValue({
      id: BOT_ID,
      status: "RUNNING",
      adminPausedAt: null,
      eveSessionId: "sess-old",
      archivedAt: null,
      deletedAt: null,
      memoryVersion: 3,
    });
    mocks.sokoBotUpdate.mockResolvedValue({ id: BOT_ID });
    mocks.sokoBotUpdateMany.mockResolvedValue({ count: 1 });
    mocks.sokoBotTurnFindMany.mockResolvedValue([
      {
        id: "turn-active-1",
        requestedByUserId: "user-1",
        sokoBotId: BOT_ID,
        workspaceId: "ws-1",
        eveSessionId: "sess-old",
        eveTurnId: "eve-turn-1",
      },
    ]);
    mocks.sokoBotTurnFindFirst.mockResolvedValue(null);
    mocks.sokoBotMemoryRevisionCreate.mockResolvedValue({ id: "rev-4" });
    mocks.resetSession.mockResolvedValue(undefined);
    mocks.deliverRuntimeCancellation.mockResolvedValue(undefined);
    mocks.settleTurn.mockResolvedValue(true);

    vi.spyOn(
      sokoBotControlPlane as unknown as {
        deliverRuntimeCancellation: (turn: unknown) => Promise<void>;
        settleTurn: (input: unknown) => Promise<boolean>;
        runtime: { resetSession: (input: unknown) => Promise<void> };
      },
      "deliverRuntimeCancellation",
    ).mockImplementation(mocks.deliverRuntimeCancellation);
    vi.spyOn(
      sokoBotControlPlane as unknown as {
        settleTurn: (input: unknown) => Promise<boolean>;
      },
      "settleTurn",
    ).mockImplementation(mocks.settleTurn);
    (
      sokoBotControlPlane as unknown as {
        runtime: { resetSession: typeof mocks.resetSession };
      }
    ).runtime = { resetSession: mocks.resetSession };
  });

  it("fences to PAUSED, cancels active turns, resets session, runs onLockedReset atomically, writes cmo_admin_restart revision, and releases to IDLE", async () => {
    const order: string[] = [];
    mocks.sokoBotUpdate.mockImplementation(
      async (args: { data: { status?: string } }) => {
        order.push(`bot:${args.data.status}`);
        return { id: BOT_ID };
      },
    );
    mocks.settleTurn.mockImplementation(async () => {
      order.push("settleTurn");
      return true;
    });
    mocks.resetSession.mockImplementation(async () => {
      order.push("resetSession");
    });

    const onLockedReset = vi.fn(async () => {
      order.push("onLockedReset");
      return 7;
    });

    const result = await sokoBotControlPlane.resetForInPlaceRestart(
      BOT_ID,
      "admin restart",
      { onLockedReset },
    );

    expect(result).toEqual({ canceledTurns: 1, resetResult: 7 });
    expect(order).toEqual([
      "bot:PAUSED",
      "settleTurn",
      "resetSession",
      "onLockedReset",
      "bot:IDLE",
    ]);
    expect(onLockedReset).toHaveBeenCalledExactlyOnceWith(txClient);
    expect(mocks.sokoBotMemoryRevisionCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sokoBotId: BOT_ID,
        version: 4,
        source: CMO_ADMIN_RESTART_MEMORY_SOURCE,
      }),
    });
    expect(mocks.sokoBotUpdate).toHaveBeenLastCalledWith({
      where: { id: BOT_ID },
      data: expect.objectContaining({
        status: "IDLE",
        eveSessionId: null,
        memoryVersion: 4,
      }),
    });
  });

  it("preserves PAUSED status when the bot was admin-paused", async () => {
    mocks.sokoBotFindUnique.mockResolvedValue({
      id: BOT_ID,
      status: "PAUSED",
      adminPausedAt: new Date("2026-10-01T00:00:00Z"),
      eveSessionId: null,
      archivedAt: null,
      deletedAt: null,
      memoryVersion: 2,
    });
    mocks.sokoBotTurnFindMany.mockResolvedValue([]);

    await sokoBotControlPlane.resetForInPlaceRestart(BOT_ID, "admin restart");

    expect(mocks.sokoBotUpdate).toHaveBeenLastCalledWith({
      where: { id: BOT_ID },
      data: expect.objectContaining({
        status: "PAUSED",
        eveSessionId: null,
        memoryVersion: 3,
      }),
    });
  });

  it("throws SokoBotBusyError if an active turn remains under the Phase 3 lock and restores IDLE", async () => {
    mocks.sokoBotTurnFindFirst.mockResolvedValueOnce({ id: "sneaky-turn" });

    await expect(
      sokoBotControlPlane.resetForInPlaceRestart(BOT_ID, "admin restart"),
    ).rejects.toBeInstanceOf(SokoBotBusyError);

    expect(mocks.sokoBotMemoryRevisionCreate).not.toHaveBeenCalled();
    expect(mocks.sokoBotUpdateMany).toHaveBeenCalledWith({
      where: {
        id: BOT_ID,
        status: "PAUSED",
        adminPausedAt: null,
        archivedAt: null,
        deletedAt: null,
      },
      data: { status: "IDLE" },
    });
  });

  it("throws SokoBotNotFoundError for an archived bot", async () => {
    mocks.sokoBotFindUnique.mockResolvedValueOnce({
      id: BOT_ID,
      status: "PAUSED",
      adminPausedAt: null,
      eveSessionId: null,
      archivedAt: new Date("2026-10-02T00:00:00Z"),
      deletedAt: null,
      memoryVersion: 1,
    });

    await expect(
      sokoBotControlPlane.resetForInPlaceRestart(BOT_ID, "admin restart"),
    ).rejects.toBeInstanceOf(SokoBotNotFoundError);
    expect(mocks.sokoBotUpdateMany).not.toHaveBeenCalled();
  });
});
