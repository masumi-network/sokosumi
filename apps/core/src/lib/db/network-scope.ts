import type { Prisma, SharedDb } from "@sokosumi/database";
import type { PrismaRaw } from "@sokosumi/database/client";
import {
  type NetworkModelName,
  type NetworkTableName,
  netTable,
} from "@sokosumi/database/sql-tables";

import {
  type Network,
  networkUsesSharedSchema,
  requireNetworkOn,
} from "@/lib/network";

import prisma, { networkPrisma } from "./prisma";
import {
  retriedTransaction,
  retriedTransactionOn,
  type TransactionTiming,
} from "./transaction";

type NetworkModel = Uncapitalize<NetworkModelName>;
type Tx = Prisma.TransactionClient;

type NetworkSide = Pick<Tx, NetworkModel | "$queryRaw" | "$executeRaw">;

declare const networkSide: unique symbol;

/**
 * The Network side, a client or an open transaction: the Network models and
 * tagged raw SQL. Take the whole type in a helper, not a `Pick` of it: the
 * brand exists in the types only, and without it the default client is
 * accepted again.
 */
export type NetworkDb = NetworkSide & { readonly [networkSide]: true };

/**
 * The shared side, a client or an open transaction: every other model. The
 * database package owns the definition, because its repositories take it.
 */
export type { SharedDb };

/**
 * Whether Prisma can read both sides of a relation in today's public schema.
 * Defined in `@/lib/network`, which loads no database client, so the error
 * classifier can read it; callers keep importing it from here.
 */
export { networkUsesSharedSchema };

/**
 * What Core's database module hands out for work on one Network. An entry
 * point creates it; code below receives it, or one side of it, as an argument.
 */
export interface NetworkScope {
  readonly network: Network;
  /** This Network's client, built on first read. */
  readonly networkDb: NetworkDb;
  readonly sharedDb: SharedDb;
  /** A table of this Network with its schema, for raw SQL. */
  networkTable(table: NetworkTableName): PrismaRaw.Sql;
  /**
   * A transaction on this Network's client, with the retry and conflict rules
   * of `retriedTransaction`: the callback can run up to 8 times. Shared rows:
   * raw SQL with `sharedTable`. Inside, use `tx`, not `networkDb`.
   */
  netTransaction<T>(
    callback: (tx: NetworkDb) => Promise<T>,
    conflictMessage: string,
    isolationLevel?: Prisma.TransactionIsolationLevel,
  ): Promise<T>;
  /** One attempt at the database default isolation. The registry retries from its cursor on the next tick. */
  netTransactionOnce<T>(
    callback: (tx: NetworkDb) => Promise<T>,
    options: { timeout: number },
  ): Promise<T>;
  /**
   * Independent reads on this Network's client in one batch transaction: one
   * snapshot at `isolationLevel`, with no connection held across application
   * code, so a read-only GET can use it. The statements run in order on one
   * connection, so a write's row locks hold until the last one is done.
   * `timing` replaces Prisma's batch deadlines (`maxWait` 2 s for a
   * connection, `timeout` 5 s in all).
   */
  netBatch<T extends readonly Prisma.PrismaPromise<unknown>[]>(
    build: (db: NetworkDb) => [...T],
    isolationLevel?: Prisma.TransactionIsolationLevel,
    timing?: TransactionTiming,
  ): Promise<{ [K in keyof T]: Awaited<T[K]> }>;
  /**
   * The same on the shared client. Network rows: raw SQL with `networkTable`.
   * Inside, use `tx`, not `sharedDb`.
   */
  sharedTransaction<T>(
    callback: (tx: SharedDb) => Promise<T>,
    conflictMessage: string,
    isolationLevel?: Prisma.TransactionIsolationLevel,
  ): Promise<T>;
  /** One Read Committed attempt on the shared client with Prisma's default timeout. */
  sharedTransactionOnce<T>(callback: (tx: SharedDb) => Promise<T>): Promise<T>;
}

/**
 * On today's shared-schema layout, a shared transaction reaches Mainnet's
 * tables on the same connection. Returns `null` on the split layout and
 * refuses a non-Mainnet or refused scope.
 */
export function sharedTxAsNetworkDb(
  scope: NetworkScope,
  tx: SharedDb,
): NetworkDb | null {
  void scope.network;
  if (!networkUsesSharedSchema()) return null;
  assertMainnetScope(scope);
  // biome-ignore lint/plugin/no-double-cast: Existing double cast; repo-conventions.test.mjs keeps the count from growing.
  return tx as unknown as NetworkDb;
}

/**
 * A scope the type checker knows is Mainnet's: for a Mainnet-only feature. It
 * guards against mistakes, not against a fabricated object such as a spread
 * whose `network` is set to `"mainnet"`.
 */
export type MainnetScope = NetworkScope & { readonly network: "mainnet" };

/** Throws unless the scope is Mainnet's. For a Mainnet-only feature that is handed a scope it did not create. */
export function assertMainnetScope(
  scope: NetworkScope,
): asserts scope is MainnetScope {
  // A refusing scope throws on this read by itself.
  const { network } = scope;
  if (network !== "mainnet") {
    throw new Error(`Expected the Mainnet scope, got ${network}'s`);
  }
}

/**
 * The only way to a Network's client. Throws for an unknown Network and for
 * Preprod while Preprod is off. Builds no client and reads nothing from the
 * client module, which most unit tests mock with a default export only.
 */
export function createNetworkScope(network: "mainnet"): MainnetScope;
export function createNetworkScope(network: Network): NetworkScope;
export function createNetworkScope(network: Network): NetworkScope {
  const known = requireNetworkOn(network);
  return {
    network: known,
    get networkDb() {
      // The client itself: the brand is in the types only.
      const client: NetworkSide = networkPrisma(known);
      return client as NetworkDb;
    },
    get sharedDb() {
      return prisma;
    },
    networkTable: (table) => netTable(known, table),
    netTransactionOnce: (callback, options) =>
      networkPrisma(known).$transaction((tx) => {
        const side: NetworkSide = tx;
        return callback(side as NetworkDb);
      }, options),
    netTransaction: (callback, conflictMessage, isolationLevel) =>
      retriedTransactionOn(
        networkPrisma(known),
        (tx) => {
          // The transaction itself: the brand is in the types only.
          const side: NetworkSide = tx;
          return callback(side as NetworkDb);
        },
        conflictMessage,
        isolationLevel,
      ),
    sharedTransaction: (callback, conflictMessage, isolationLevel) =>
      retriedTransaction(callback, conflictMessage, isolationLevel),
    sharedTransactionOnce: (callback) =>
      prisma.$transaction((tx) => callback(tx)),
    netBatch: <T extends readonly Prisma.PrismaPromise<unknown>[]>(
      build: (db: NetworkDb) => [...T],
      isolationLevel?: Prisma.TransactionIsolationLevel,
      timing?: TransactionTiming,
    ) => {
      const client = networkPrisma(known);
      const side: NetworkSide = client;
      // Prisma types the result as its own `UnwrapTuple`, the same tuple.
      return client.$transaction(
        build(side as NetworkDb),
        (isolationLevel || timing) && { isolationLevel, ...timing },
      ) as Promise<{ [K in keyof T]: Awaited<T[K]> }>;
    },
  };
}

/**
 * A scope for a request that names a Network it may not use: its Network side
 * (`network`, `networkDb`, `networkTable`, `netTransaction`, `netTransactionOnce`, `netBatch`) throws `refusal`
 * on first use, its shared side works. So only work on Network data is
 * refused.
 */
export function createRefusedNetworkScope(refusal: Error): NetworkScope {
  const refuse = (): never => {
    throw refusal;
  };
  return {
    get network() {
      return refuse();
    },
    get networkDb() {
      return refuse();
    },
    get sharedDb() {
      return prisma;
    },
    networkTable: refuse,
    netTransaction: async () => refuse(),
    netTransactionOnce: async () => refuse(),
    netBatch: async () => refuse(),
    sharedTransaction: (callback, conflictMessage, isolationLevel) =>
      retriedTransaction(callback, conflictMessage, isolationLevel),
    sharedTransactionOnce: (callback) =>
      prisma.$transaction((tx) => callback(tx)),
  };
}
