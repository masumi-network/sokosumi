import { Prisma } from "@sokosumi/database";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";

import { conflict } from "@/helpers/error";
import {
  isPrismaTransactionConflict,
  isPrismaTransactionExpired,
} from "@/helpers/prisma";
import prisma from "@/lib/db/prisma";
import { recordCoreWarning } from "@/lib/evlog";

/**
 * Stable error kind for 409s caused by serialization failures or an expired
 * default Serializable transaction. Unlike semantic conflicts (e.g. an
 * idempotency key reused with different parameters), these are transient and
 * safe to retry verbatim.
 */
export const CONCURRENCY_CONFLICT_KIND =
  CORE_API_ERROR_KINDS.CONCURRENCY_CONFLICT;

/**
 * Runs the callback in a Serializable transaction. Postgres aborts such
 * transactions with a serialization failure (Prisma P2034) under concurrent
 * writes; that is an expected, retryable outcome, so it surfaces as a 409
 * conflict with the given message instead of an unhandled 500.
 */
const SERIALIZATION_RETRY_ATTEMPTS = 8;
const SERIALIZATION_RETRY_BASE_MS = 60;
const SERIALIZATION_RETRY_MAX_DELAY_MS = 1_000;

function retryDelayMs(attempt: number): number {
  return (
    Math.min(
      SERIALIZATION_RETRY_BASE_MS * 2 ** attempt,
      SERIALIZATION_RETRY_MAX_DELAY_MS,
    ) +
    Math.random() * 100
  );
}

/** How long a transaction may wait for a connection, and run in all. */
export interface TransactionTiming {
  maxWait: number;
  timeout: number;
}

export async function serializableTransaction<T>(
  callback: (tx: Prisma.TransactionClient) => Promise<T>,
  conflictMessage: string,
  timing?: TransactionTiming,
): Promise<T> {
  return retriedTransactionOn(
    prisma,
    callback,
    conflictMessage,
    Prisma.TransactionIsolationLevel.Serializable,
    timing,
  );
}

/**
 * As serializableTransaction, at the given isolation level. Without one it
 * runs at the database default, Read Committed, and retries a deadlock
 * (40P01). Use it for a path that keeps Read Committed but can meet another
 * lock order.
 */
export async function retriedTransaction<T>(
  callback: (tx: Prisma.TransactionClient) => Promise<T>,
  conflictMessage: string,
  isolationLevel?: Prisma.TransactionIsolationLevel,
): Promise<T> {
  return retriedTransactionOn(
    prisma,
    callback,
    conflictMessage,
    isolationLevel,
  );
}

/**
 * The one implementation of the retry and conflict rules, on the client it is
 * given. Only for this module and the Network scope: other code opens a
 * transaction through one of them.
 */
export async function retriedTransactionOn<T>(
  client: Pick<typeof prisma, "$transaction">,
  callback: (tx: Prisma.TransactionClient) => Promise<T>,
  conflictMessage: string,
  isolationLevel?: Prisma.TransactionIsolationLevel,
  timing?: TransactionTiming,
): Promise<T> {
  const options = { ...(isolationLevel && { isolationLevel }), ...timing };
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await client.$transaction(
        callback,
        Object.keys(options).length > 0 ? options : undefined,
      );
    } catch (error) {
      if (
        timing === undefined &&
        isolationLevel === Prisma.TransactionIsolationLevel.Serializable &&
        isPrismaTransactionExpired(error)
      ) {
        recordCoreWarning(
          { operation: "serializable_transaction" },
          {
            message: "Serializable database transaction expired",
            why: "The transaction exceeded Prisma's execution timeout and rolled back.",
            fix: "If this recurs, check database lock waits and query latency.",
          },
          { failure: { code: "P2028" } },
        );
        // Replaying the transaction here can spend the full timeout again.
        throw conflict("The database transaction timed out. Please retry.", {
          kind: CONCURRENCY_CONFLICT_KIND,
        });
      }
      if (!isPrismaTransactionConflict(error)) throw error;
      // Serialization failures are transient: a concurrent writer (for
      // example the turn reconciler heart-beating the same row) won the
      // race. Retry with backoff before surfacing a 409.
      if (attempt + 1 >= SERIALIZATION_RETRY_ATTEMPTS) {
        throw conflict(conflictMessage, { kind: CONCURRENCY_CONFLICT_KIND });
      }
      await new Promise((resolve) =>
        setTimeout(resolve, retryDelayMs(attempt)),
      );
    }
  }
}
