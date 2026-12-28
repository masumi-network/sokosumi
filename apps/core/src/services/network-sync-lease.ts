import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { v7 as uuidv7 } from "uuid";
import { getEnv } from "@/config/env";
import type { NetworkDb, NetworkScope, SharedDb } from "@/lib/db/network-scope";
import { type Network, networkCursorKey } from "@/lib/network";
import { DetachedNetworkRefusal } from "@/lib/soko-bot/detached-network-refusal";
import type { AcquiredSyncLock } from "@/services/sync-lock.service";

export class SyncLeaseLost extends Error {}

export function isNetworkSyncRefusal(
  error: unknown,
  network: Network,
): boolean {
  return (
    error instanceof SyncLeaseLost ||
    (network === "preprod" && error instanceof DetachedNetworkRefusal)
  );
}

interface Cursor {
  cursorId: string | null;
  lastSyncedAt: Date;
}

export function networkSyncLease(
  scope: NetworkScope,
  lock: AcquiredSyncLock,
  generation: number | null,
) {
  const conflict = "Preprod changed during the scheduled sync";
  function heldLease() {
    // Lock before reading the clock: even the wait for a competing row
    // lock can outlast the lease. A takeover waits until this write commits.
    return PrismaRaw.sql`owner AS MATERIALIZED (
            SELECT "lockedAt" FROM ${sharedTable("Lock")}
            WHERE "key" = ${lock.key} AND "isLocked" AND "lockedBy" = ${lock.ownerToken}
            FOR UPDATE
          ), held AS MATERIALIZED (
            SELECT 1 FROM owner WHERE "lockedAt" >=
              (clock_timestamp() AT TIME ZONE 'UTC') - ${getEnv().LOCK_TIMEOUT} * interval '1 millisecond'
          )`;
  }

  function requireHeld(rows: { held: boolean }[]) {
    if (!rows[0]?.held)
      throw new SyncLeaseLost("Scheduled sync lease expired or changed owner");
  }

  /**
   * `admitted` marks the write of a Task payment claim its admission wrote at
   * the tick's generation: a pause passes it, as `networkStamp` allows.
   *
   * The point of permission is this stamp: once it has locked and validated
   * the fence inside the write's transaction, the write is admitted and runs
   * to the end, even if the lease's time passes while it waits for its rows.
   * The locks it holds order it before any successor and any operator raise.
   */
  async function stamp(
    tx: NetworkDb | SharedDb,
    admitted?: { admittedClaim: true },
  ) {
    if (scope.network === "mainnet") return;
    const { networkStamp } = await import("@/helpers/preprod-control");
    await networkStamp(
      {
        network: scope.network,
        expectedPreprodGeneration: generation,
        ...admitted,
      },
      tx,
    );
    requireHeld(
      await tx.$queryRaw<{ held: boolean }[]>`
      WITH ${heldLease()}
      SELECT EXISTS (SELECT FROM held) AS held`,
    );
  }

  function write<T>(work: (db: NetworkDb) => Promise<T>): Promise<T> {
    if (scope.network === "mainnet") return work(scope.networkDb);
    return scope.netTransaction(async (tx) => {
      await stamp(tx);
      return work(tx);
    }, conflict);
  }

  function writeShared<T>(work: (db: SharedDb) => Promise<T>): Promise<T> {
    if (scope.network === "mainnet") return work(scope.sharedDb);
    return scope.sharedTransaction(async (tx) => {
      await stamp(tx);
      return work(tx);
    }, conflict);
  }

  /**
   * Re-reads Preprod's control and the lease before a new external request;
   * throws the refusal `stamp` throws. Sends nothing on Mainnet.
   */
  function check(): Promise<void> | undefined {
    if (scope.network === "mainnet") return undefined;
    return writeShared(async () => undefined);
  }

  const cursorKey = (name: string) => networkCursorKey(scope.network, name);
  return {
    network: scope.network,
    /** The Preprod generation the tick was admitted at; null on Mainnet. */
    generation,
    stamp,
    write,
    writeShared,
    check,
    cursorKey,
    /** Pass null to remove the cursor, including on manual replay. */
    async writeCursor(name: string, cursor: Cursor | null): Promise<void> {
      const key = cursorKey(name);
      const metadata = sharedTable("sync_metadata");
      const mutation =
        cursor === null
          ? PrismaRaw.sql`DELETE FROM ${metadata} USING held WHERE "key" = ${key}`
          : PrismaRaw.sql`
          INSERT INTO ${metadata} ("id", "key", "cursorId", "lastSyncedAt", "updatedAt")
          SELECT ${uuidv7()}, ${key}, ${cursor.cursorId}::text, ${cursor.lastSyncedAt}::timestamp, clock_timestamp() AT TIME ZONE 'UTC'
          FROM held
          ON CONFLICT ("key") DO UPDATE SET "cursorId" = EXCLUDED."cursorId",
            "lastSyncedAt" = EXCLUDED."lastSyncedAt", "updatedAt" = EXCLUDED."updatedAt"`;
      async function persist(db: SharedDb) {
        requireHeld(
          await db.$queryRaw<{ held: boolean }[]>`
          WITH ${heldLease()}, changed AS (${mutation})
          SELECT EXISTS (SELECT FROM held) AS held`,
        );
      }
      await writeShared(persist);
    },
  };
}
