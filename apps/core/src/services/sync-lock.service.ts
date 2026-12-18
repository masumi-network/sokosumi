import { v7 as uuidv7 } from "uuid";
import { getEnv } from "@/config/env";
import { isPrismaUniqueViolation } from "@/helpers/prisma";
import prisma from "@/lib/db/prisma";

export interface AcquiredSyncLock {
  key: string;
  ownerToken: string;
}

/**
 * True when a P2002 is on the lock's logical key: the unique index
 * `Lock_key_key`, or an exact single-field target `key`. `helpers/prisma.ts`
 * matches by substring, and `Lock_pkey` contains `key` too. The pg adapter
 * reports the index in `meta.driverAdapterError.cause.constraint`, and older
 * clients in `meta.target`.
 */
function isLockKeyViolation(error: unknown): boolean {
  if (!isPrismaUniqueViolation(error)) return false;
  const meta = (
    error as {
      meta?: {
        target?: unknown;
        driverAdapterError?: {
          cause?: { constraint?: { index?: unknown; fields?: unknown } };
        };
      };
    }
  ).meta;
  const constraint = meta?.driverAdapterError?.cause?.constraint;
  const isKeyOnly = (target: unknown) =>
    target === "Lock_key_key" ||
    (Array.isArray(target) && target.length === 1 && target[0] === "key");
  return (
    isKeyOnly(constraint?.index) ||
    isKeyOnly(constraint?.fields) ||
    isKeyOnly(meta?.target)
  );
}

export const syncLockService = {
  /**
   * `staleAfterMs` is for a holder that renews its lock while it works
   * (`renewLock`): a lock not renewed for that long is taken over, so a
   * holder that was killed blocks the key for that long, not `LOCK_TIMEOUT`.
   */
  async acquireLock(
    key: string,
    options?: { staleAfterMs?: number },
  ): Promise<AcquiredSyncLock> {
    try {
      return await prisma.$transaction(async (tx) => {
        await tx.lock.upsert({
          where: { key },
          create: { key },
          update: {},
        });

        const lockAcquiredAt = new Date();
        const lockExpirationThreshold = new Date(
          lockAcquiredAt.getTime() -
            (options?.staleAfterMs ?? getEnv().LOCK_TIMEOUT),
        );
        const ownerToken = `${getEnv().INSTANCE_ID}:${uuidv7()}`;

        const acquireResult = await tx.lock.updateMany({
          where: {
            key,
            OR: [
              { isLocked: false },
              { isLocked: true, lockedAt: null },
              {
                isLocked: true,
                lockedAt: {
                  lt: lockExpirationThreshold,
                },
              },
            ],
          },
          data: {
            isLocked: true,
            lockedBy: ownerToken,
            lockedAt: lockAcquiredAt,
          },
        });

        if (acquireResult.count === 0) {
          throw new Error("LOCK_IS_LOCKED");
        }

        return {
          key,
          ownerToken,
        };
      });
    } catch (error) {
      // The transaction is rolled back. Only the upsert's insert can break a
      // unique constraint, and a violation of the lock's key means another
      // caller is creating this lock now. Any other constraint (the primary
      // key, say) is a real failure and keeps its original error.
      if (isLockKeyViolation(error)) throw new Error("LOCK_IS_LOCKED");
      throw error;
    }
  },

  /** Keeps a held lock fresh. False when another caller has taken it over. */
  async renewLock(key: string, ownerToken: string): Promise<boolean> {
    const renewed = await prisma.lock.updateMany({
      where: { key, isLocked: true, lockedBy: ownerToken },
      data: { lockedAt: new Date() },
    });
    return renewed.count > 0;
  },

  async releaseLock(key: string, ownerToken: string): Promise<boolean> {
    const releaseResult = await prisma.lock.updateMany({
      where: {
        key,
        isLocked: true,
        lockedBy: ownerToken,
      },
      data: {
        isLocked: false,
        lockedBy: null,
        lockedAt: null,
      },
    });

    return releaseResult.count > 0;
  },
};
