import { describe, expect, it, vi } from "vitest";
import { onSplitLayout } from "@/test/split-layout";

// Before any import reads the environment: Preprod is on in the split run
// only, as the switch allows there.
await vi.hoisted(async () => {
  const { isSplitLayout } = await import("@/test/split-layout-pending");
  vi.stubEnv(
    "NETWORK_PREPROD_ENABLED",
    isSplitLayout(process.env) ? "true" : "false",
  );
});

const enabled = process.env.RUN_DATABASE_INTEGRATION_TESTS === "true";

describe.runIf(enabled)("the registry cursor ID", () => {
  it.each(["real", "same millisecond"] as const)(
    "pins UUID version, time and insertion order under a %s clock",
    async (clock) => {
      const { createNetworkScope } = await import("@/lib/db/network-scope");
      const { networkSyncLease } = await import("./network-sync-lease");
      const { syncLockService } = await import("./sync-lock.service");
      const scope = createNetworkScope("mainnet");
      const lock = await syncLockService.acquireLock("cursor-id-pin");
      const lease = networkSyncLease(scope, lock, null);
      const table = scope.sharedDb.syncMetadata;
      const cursor = { cursorId: null, lastSyncedAt: new Date(0) };
      if (clock === "same millisecond") vi.useFakeTimers({ toFake: ["Date"] });
      try {
        for (const version of ["base", "head"]) {
          const prefix = `cursor-id-pin:${version}:`;
          const storedPrefix =
            version === "head" && onSplitLayout ? `mainnet:${prefix}` : prefix;
          try {
            for (let index = 0; index < 1000; index++) {
              const key = prefix + String(index).padStart(4, "0");
              if (version === "base") {
                await table.upsert({
                  where: { key },
                  create: { key, ...cursor },
                  update: cursor,
                });
              } else {
                await lease.writeCursor(key, cursor);
              }
            }
            const rows = await table.findMany({
              where: { key: { startsWith: storedPrefix } },
              select: { id: true, createdAt: true },
              orderBy: { key: "asc" },
            });
            expect(rows).toHaveLength(1000);
            const ids = rows.map(({ id }) => id);
            const invalidVersion = ids.filter((id) => id[14] !== "7").length;
            const afterCreation = rows.filter(
              ({ id, createdAt }) =>
                Number.parseInt(id.slice(0, 13).replace("-", ""), 16) >
                createdAt.getTime(),
            ).length;
            const sorted = ids.toSorted();
            const outOfOrder = ids.filter(
              (id, index) => id !== sorted[index],
            ).length;
            expect(
              { invalidVersion, afterCreation, outOfOrder },
              version,
            ).toEqual({
              invalidVersion: 0,
              afterCreation: 0,
              outOfOrder: 0,
            });
          } finally {
            await table.deleteMany({
              where: { key: { startsWith: storedPrefix } },
            });
          }
        }
      } finally {
        vi.useRealTimers();
        await syncLockService.releaseLock(lock.key, lock.ownerToken);
        await scope.sharedDb.lock.delete({ where: { key: lock.key } });
      }
    },
    60_000,
  );
});

it.skipIf(!enabled)(
  "holds the lease row while a cursor write waits on a different connection",
  async () => {
    const { sharedTable } = await import("@sokosumi/database/sql-tables");
    const { getEnv } = await import("@/config/env");
    const { createNetworkScope } = await import("@/lib/db/network-scope");
    const { networkSyncLease, SyncLeaseLost } = await import(
      "./network-sync-lease"
    );
    const { syncLockService } = await import("./sync-lock.service");
    const scope = createNetworkScope("mainnet");
    const db = scope.sharedDb;
    const key = "cursor-row-lock-fence";
    const storedKey = onSplitLayout ? `mainnet:${key}` : key;
    const lock = await syncLockService.acquireLock(key);
    const lease = networkSyncLease(scope, lock, null);
    const lastSyncedAt = new Date(0);
    await lease.writeCursor(key, { cursorId: "seed", lastSyncedAt });
    const blockedBy = async (pid: number) =>
      (
        await db.$queryRaw<{ pid: number }[]>`
      SELECT pid FROM pg_stat_activity
      WHERE datname = current_database() AND ${pid} = ANY (pg_blocking_pids(pid))`
      ).map((row) => row.pid);
    const rowHeld = Promise.withResolvers<number>();
    const release = Promise.withResolvers<void>();
    const blocker = scope.sharedTransaction(async (tx) => {
      const [row] = await tx.$queryRaw<{ pid: number }[]>`
      SELECT pg_backend_pid() AS pid FROM ${sharedTable("sync_metadata")}
      WHERE "key" = ${storedKey} FOR UPDATE`;
      rowHeld.resolve(row.pid);
      await release.promise;
    }, "The fixture could not hold the cursor row");
    let writer: ReturnType<typeof lease.writeCursor> | undefined;
    let takeover: ReturnType<typeof syncLockService.acquireLock> | undefined;
    try {
      const blockerPid = await rowHeld.promise;
      writer = lease.writeCursor(key, { cursorId: "first", lastSyncedAt });
      await expect.poll(() => blockedBy(blockerPid)).toHaveLength(1);
      const [writerPid] = await blockedBy(blockerPid);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + getEnv().LOCK_TIMEOUT + 1);
      takeover = syncLockService.acquireLock(key);
      // The takeover must be waiting on the writer's row lock, not on the cursor.
      await expect.poll(() => blockedBy(writerPid)).toHaveLength(1);
      release.resolve();
      await writer;
      const successor = await takeover;
      expect(
        (await db.syncMetadata.findUniqueOrThrow({ where: { key: storedKey } }))
          .cursorId,
      ).toBe("first");
      await expect(lease.writeCursor(key, null)).rejects.toBeInstanceOf(
        SyncLeaseLost,
      );
      await expect(
        lease.writeCursor(key, { cursorId: "stale", lastSyncedAt }),
      ).rejects.toBeInstanceOf(SyncLeaseLost);
      await networkSyncLease(scope, successor, null).writeCursor(key, {
        cursorId: "successor",
        lastSyncedAt,
      });
      expect(
        (await db.syncMetadata.findUniqueOrThrow({ where: { key: storedKey } }))
          .cursorId,
      ).toBe("successor");
    } finally {
      vi.useRealTimers();
      release.resolve();
      await Promise.allSettled([blocker, writer, takeover]);
      await db.syncMetadata.delete({ where: { key: storedKey } });
      await db.lock.delete({ where: { key } });
    }
  },
  15_000,
);

it.runIf(enabled && onSplitLayout)(
  "hands out its admission generation, and lets a pause pass only the stamp of an admitted claim, never a pause value the switch does not store",
  async () => {
    const { createNetworkScope } = await import("@/lib/db/network-scope");
    const { DetachedNetworkRefusal } = await import(
      "@/lib/soko-bot/detached-network-refusal"
    );
    const { PREPROD_GENERATION_KEY, PREPROD_PAUSE_KEY } = await import(
      "@/helpers/preprod-control"
    );
    const { networkSyncLease, SyncLeaseLost } = await import(
      "./network-sync-lease"
    );
    const { syncLockService } = await import("./sync-lock.service");
    const scope = createNetworkScope("preprod");
    const rows = scope.sharedDb.syncMetadata;
    const keys = [PREPROD_PAUSE_KEY, PREPROD_GENERATION_KEY];
    const kept = await rows.findMany({ where: { key: { in: keys } } });
    const setControl = async (pause: string | null, generation: string) => {
      for (const [key, cursorId] of [
        [PREPROD_PAUSE_KEY, pause],
        [PREPROD_GENERATION_KEY, generation],
      ] as const) {
        await rows.upsert({
          where: { key },
          create: { key, cursorId, lastSyncedAt: new Date() },
          update: { cursorId },
        });
      }
    };
    const lock = await syncLockService.acquireLock("lease-admitted-claim");
    const lease = networkSyncLease(scope, lock, 7);
    /** What each stamp does in a transaction of its own: "passed" or the refusal. */
    const stamps = async () => {
      const outcome = async (admitted?: { admittedClaim: true }) => {
        try {
          await scope.netTransaction(
            (tx) => lease.stamp(tx, admitted),
            "Fixture conflict",
          );
          return "passed";
        } catch (error) {
          if (error instanceof DetachedNetworkRefusal) return error.kind;
          if (error instanceof SyncLeaseLost) return "lease lost";
          throw error;
        }
      };
      return {
        plain: await outcome(),
        claim: await outcome({ admittedClaim: true }),
      };
    };
    try {
      expect(lease.generation).toBe(7);
      await setControl("open", "7");
      expect(await stamps()).toEqual({ plain: "passed", claim: "passed" });
      await setControl("paused", "7");
      expect(await stamps()).toEqual({
        plain: "preprod_paused",
        claim: "passed",
      });
      await setControl("paused", "8");
      expect(await stamps()).toEqual({
        plain: "soko_bot_network_stale",
        claim: "soko_bot_network_stale",
      });
      // A pause row whose value is not one the switch stores: a plain stamp
      // reads it as paused, as before; an admitted claim, which a pause
      // would pass, finds the control unreadable.
      const { expectCoreLog } = await import("@/test/core-log");
      expectCoreLog(
        "error",
        "Could not read the Preprod pause and generation",
        2,
      );
      for (const pause of ["unrecognised", null]) {
        await setControl(pause, "7");
        expect(await stamps()).toEqual({
          plain: "preprod_paused",
          claim: "preprod_control_unavailable",
        });
      }
      await setControl("open", "7");
      await scope.sharedDb.lock.update({
        where: { key: lock.key },
        data: { lockedBy: "successor" },
      });
      expect(await stamps()).toEqual({
        plain: "lease lost",
        claim: "lease lost",
      });
    } finally {
      await scope.sharedDb.lock.delete({ where: { key: lock.key } });
      await rows.deleteMany({ where: { key: { in: keys } } });
      for (const row of kept) await rows.create({ data: row });
    }
  },
  15_000,
);
