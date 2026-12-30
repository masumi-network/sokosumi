import { PrismaPg } from "@prisma/adapter-pg";
import type { Pool } from "pg";

import { PrismaClient } from "./generated/prisma/client.js";

/**
 * Connection strings use TCP keepalive (initial delay 10s).
 * Supplied pools retain caller-owned configuration and lifetime.
 */
export function createPrismaClient(
  poolOrUrl: string | Pool,
  options?: PrismaClientPoolOptions,
): PrismaClient {
  const adapter = new PrismaPgQueriesInTurn(
    typeof poolOrUrl === "string"
      ? {
          connectionString: poolOrUrl,
          // Detect dead TCP connections before the next query hits them.
          // Without this, a server-side idle-timeout closure looks like
          // "server conn crashed?" mid-transaction in serverless runtimes.
          // keepAliveInitialDelayMillis must be set explicitly: the OS default
          // (tcp_keepalive_time, typically 7200 s on Linux) is far longer than
          // the 60 s between cron invocations, so probes would never fire in time.
          keepAlive: true,
          keepAliveInitialDelayMillis: 10_000,
        }
      : poolOrUrl,
    options,
  );
  // No default read returns the admin who made a grant, so no response can
  // hand it to the credit's owner. Ask for it with `select` or `omit: false`.
  return new PrismaClient({
    adapter,
    omit: { creditBucket: { grantedByUserId: true } },
  });
}

type PgAdapter = Awaited<ReturnType<PrismaPg["connect"]>>;
type PgTransaction = Awaited<ReturnType<PgAdapter["startTransaction"]>>;

/**
 * A transaction runs on one pooled `pg` connection, and Prisma's query
 * interpreter loads the relations of an `include` with `Promise.all`. Inside a
 * `$transaction` (batch or interactive) those child queries all reach that one
 * connection at once, which `pg` 8 warns about ("Calling client.query() when
 * the client is already executing a query") and `pg` 9 refuses. The
 * connection ran them one at a time anyway; this keeps that order here, so
 * each query starts after the one before it settles. Queries outside a
 * transaction go to `pool.query`, a connection each, and are left alone.
 */
class PrismaPgQueriesInTurn extends PrismaPg {
  override async connect(): Promise<PgAdapter> {
    const adapter = await super.connect();
    const startTransaction = adapter.startTransaction.bind(adapter);
    adapter.startTransaction = async (isolationLevel) =>
      runQueriesInTurn(await startTransaction(isolationLevel));
    return adapter;
  }
}

/**
 * Replaces the methods on the transaction itself, not on a wrapper, so the
 * savepoint statements it sends through `this.executeRaw` take their turn too.
 */
function runQueriesInTurn(transaction: PgTransaction): PgTransaction {
  let previous: Promise<unknown> = Promise.resolve();
  const inTurn =
    <A extends unknown[], R>(run: (...args: A) => Promise<R>) =>
    (...args: A): Promise<R> => {
      const result = previous.then(() => run(...args));
      previous = result.catch(() => undefined);
      return result;
    };
  transaction.queryRaw = inTurn(transaction.queryRaw.bind(transaction));
  transaction.executeRaw = inTurn(transaction.executeRaw.bind(transaction));
  return transaction;
}

export interface PrismaClientPoolOptions {
  /** Schema named in every model query; Prisma's default is `public`. */
  schema?: string;
  onPoolError?: (error: Error) => void;
  onConnectionError?: (error: Error) => void;
}

/**
 * Client-side Prisma namespace, re-exported for parameterised raw SQL.
 *
 * The package root re-exports the *browser* namespace, which deliberately has
 * no `sql`/`empty` tag — importing that in a raw query fails at type-check.
 */
export { Prisma as PrismaRaw } from "./generated/prisma/client.js";
