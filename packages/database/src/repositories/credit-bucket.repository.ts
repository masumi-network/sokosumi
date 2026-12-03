import { randomUUIDv7 } from "node:crypto";
import {
  CreditBucketReferenceType,
  Prisma,
} from "../generated/prisma/client.js";
import { creditBucketActivatesAtOrBeforeSql } from "../helpers/credit.js";
import {
  buildCreditBucketScopeSql,
  buildEnterprisePoolScopeSql,
  buildOrganizationPoolScopeSql,
  type CreditBucketProjectOption,
  type CreditBucketScopeContext,
  creditBucketSpendOrderSql,
  resolveCreditBucketScopeContext,
} from "../helpers/credit-bucket-scope.js";
import { netTable, sharedTable, type TableNetwork } from "../sql-tables.js";
import type { SharedDb } from "../types/shared-db.js";

export interface Consumption {
  bucketId: string;
  amount: bigint;
}

export class InsufficientBalanceError extends Error {
  /** What was to be consumed, in cents. */
  readonly requested: bigint;
  /** What the buckets could cover, in cents. */
  readonly available: bigint;

  constructor(cents: bigint, available: bigint) {
    super(
      `Insufficient balance: tried to consume ${cents} but only ${available} available`,
    );
    this.name = "InsufficientBalanceError";
    this.requested = cents;
    this.available = available;
  }
}

/** Per-bucket amounts in cents from listAvailableBucketsWithBalances */
interface CreditBucketBalanceRow {
  totalCents: bigint;
  remainingCents: bigint;
  expiresAt: Date | null;
  /** Set on Project credits (ADR 0067); null for the pool. */
  projectId: string | null;
  projectName: string | null;
}

/**
 * Every active unexpired bucket row a credits view needs (spendable pool,
 * extra/project/enterprise lists, and current subscription period usage), read
 * in a single pass over `credit_bucket` and `credit_consumption`.
 */
export interface CreditsViewBucketRow {
  id: string;
  totalCents: bigint;
  lifetimeUsedCents: bigint;
  remainingCents: bigint;
  periodUsedCents: bigint;
  expiresAt: Date | null;
  createdAt: Date;
  projectId: string | null;
  projectName: string | null;
  referenceType: CreditBucketReferenceType | null;
  userId: string | null;
}

/** Unexpired, active non-subscription buckets with remaining > 0. */
async function queryBucketBalances(
  network: TableNetwork,
  where: Prisma.Sql,
  orderBy: Prisma.Sql,
  now: Date,
  tx: SharedDb,
): Promise<CreditBucketBalanceRow[]> {
  return await tx.$queryRaw<CreditBucketBalanceRow[]>`
    WITH bucket_avail AS (
      SELECT
        cb.id,
        cb.amount,
        (cb.amount - COALESCE(SUM(cc.amount), 0))::bigint AS available,
        cb."expiresAt",
        cb."createdAt",
        cb."projectId",
        p.name AS "projectName"
      FROM ${netTable(network, "credit_bucket")} cb
      LEFT JOIN ${netTable(network, "credit_consumption")} cc ON cc."bucketId" = cb.id
      LEFT JOIN ${sharedTable("project")} p ON p.id = cb."projectId"
      WHERE ${where}
        AND (cb."expiresAt" IS NULL OR cb."expiresAt" > ${now})
        AND ${creditBucketActivatesAtOrBeforeSql(now)}
        AND cb."referenceType" IS DISTINCT FROM ${CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD}
        AND cb."referenceType" IS DISTINCT FROM ${CreditBucketReferenceType.ENTERPRISE_PERIOD}
        AND cb."referenceType" IS DISTINCT FROM ${CreditBucketReferenceType.ENTERPRISE_TOP_UP}
      GROUP BY cb.id, cb.amount, cb."expiresAt", cb."createdAt", cb."projectId", p.name
      HAVING (cb.amount - COALESCE(SUM(cc.amount), 0)) > 0
    )
    SELECT
      amount AS "totalCents",
      available AS "remainingCents",
      "expiresAt",
      "projectId",
      "projectName"
    FROM bucket_avail
    ${orderBy}
  `;
}

export const creditBucketRepository = {
  /**
   * What `userId` can spend in this workspace. A null user with an
   * organization reads the Organization pool a charge with no member draws on
   * (ADR 0057). With a Project it adds that Project's credits (ADR 0067).
   *
   * `getBalance` for the buckets of `network`, on a transaction of the shared
   * side: the read a spend makes when what it charges depends on the balance.
   */
  async getNetworkBalance(
    network: TableNetwork,
    userId: string | null,
    organizationId: string | null,
    tx: SharedDb,
    options: CreditBucketProjectOption = {},
  ): Promise<bigint> {
    const now = new Date();
    const scopeContext = await resolveCreditBucketScopeContext(
      userId,
      organizationId,
      tx,
      now,
    );
    return await sumAvailableCents(
      buildCreditBucketScopeSql(scopeContext, options),
      now,
      tx,
      network,
    );
  },

  /**
   * The Organization pool a seated member would see, with no seat check. Only
   * for deciding whether the pool itself is empty; spend uses `getBalance`.
   */
  async getOrganizationPoolBalance(
    network: TableNetwork,
    organizationId: string,
    tx: SharedDb,
    options: CreditBucketProjectOption = {},
  ): Promise<bigint> {
    const now = new Date();
    return await sumAvailableCents(
      await buildOrganizationPoolScopeSql(organizationId, tx, now, options),
      now,
      tx,
      network,
    );
  },

  /**
   * Unexpired buckets with remaining > 0. Omits subscription-period buckets
   * (`referenceType` subscription); those credits live on the subscription
   * payload. Order: expiresAt ASC NULLS LAST, smallest original `amount`,
   * then createdAt ASC, then id ASC; a Project's credits come first when
   * given one. Amounts in cents.
   */
  async listAvailableBucketsWithBalances(
    network: TableNetwork,
    userId: string | null,
    organizationId: string | null,
    tx: SharedDb,
    options: CreditBucketProjectOption = {},
  ): Promise<CreditBucketBalanceRow[]> {
    const now = new Date();
    const scopeContext = await resolveCreditBucketScopeContext(
      userId,
      organizationId,
      tx,
      now,
    );
    return await queryBucketBalances(
      network,
      buildCreditBucketScopeSql(scopeContext, options),
      creditBucketSpendOrderSql(options.projectId),
      now,
      tx,
    );
  },

  /**
   * Every Project's credits in the organization the member can see, as their
   * own rows named by Project (ADR 0067). Organization balances leave them out.
   */
  async listProjectBucketsWithBalances(
    network: TableNetwork,
    userId: string | null,
    organizationId: string,
    tx: SharedDb,
  ): Promise<CreditBucketBalanceRow[]> {
    const now = new Date();
    const scopeContext = await resolveCreditBucketScopeContext(
      userId,
      organizationId,
      tx,
      now,
    );
    if (
      scopeContext.workspace !== "organization" ||
      scopeContext.poolAccess === "none"
    ) {
      return [];
    }
    return await queryBucketBalances(
      network,
      Prisma.sql`cb."organizationId" = ${organizationId} AND cb."projectId" IS NOT NULL`,
      creditBucketSpendOrderSql(undefined),
      now,
      tx,
    );
  },

  async sumOrganizationEnterprisePoolBalances(
    network: TableNetwork,
    organizationId: string,
    tx: SharedDb,
    now: Date = new Date(),
  ): Promise<{ totalCents: bigint; remainingCents: bigint }> {
    const rows = await tx.$queryRaw<
      Array<{ totalCents: bigint; remainingCents: bigint }>
    >`
      WITH bucket_avail AS (
        SELECT
          cb.amount,
          (cb.amount - COALESCE(SUM(cc.amount), 0))::bigint AS available
        FROM ${netTable(network, "credit_bucket")} cb
        LEFT JOIN ${netTable(network, "credit_consumption")} cc ON cc."bucketId" = cb.id
        WHERE cb."organizationId" = ${organizationId}
          AND cb."referenceType" IN (
            ${CreditBucketReferenceType.ENTERPRISE_PERIOD},
            ${CreditBucketReferenceType.ENTERPRISE_TOP_UP}
          )
          AND (cb."expiresAt" IS NULL OR cb."expiresAt" > ${now})
          AND ${creditBucketActivatesAtOrBeforeSql(now)}
        GROUP BY cb.id, cb.amount
      )
      SELECT
        COALESCE(SUM(amount), 0)::bigint AS "totalCents",
        COALESCE(SUM(GREATEST(available, 0)), 0)::bigint AS "remainingCents"
      FROM bucket_avail
    `;

    return rows[0] ?? { totalCents: 0n, remainingCents: 0n };
  },

  async sumOrganizationOwnedCreditBalances(
    network: TableNetwork,
    organizationId: string,
    tx: SharedDb,
    now: Date = new Date(),
  ): Promise<{ totalCents: bigint; remainingCents: bigint }> {
    const rows = await tx.$queryRaw<
      Array<{ totalCents: bigint; remainingCents: bigint }>
    >`
      WITH bucket_avail AS (
        SELECT
          cb.amount,
          (cb.amount - COALESCE(SUM(cc.amount), 0))::bigint AS available
        FROM ${netTable(network, "credit_bucket")} cb
        LEFT JOIN ${netTable(network, "credit_consumption")} cc ON cc."bucketId" = cb.id
        WHERE cb."organizationId" = ${organizationId}
          AND cb."userId" IS NULL
          AND cb."referenceType" IS DISTINCT FROM ${CreditBucketReferenceType.ENTERPRISE_PERIOD}
          AND cb."referenceType" IS DISTINCT FROM ${CreditBucketReferenceType.ENTERPRISE_TOP_UP}
          AND (cb."expiresAt" IS NULL OR cb."expiresAt" > ${now})
          AND ${creditBucketActivatesAtOrBeforeSql(now)}
        GROUP BY cb.id, cb.amount
      )
      SELECT
        COALESCE(SUM(amount), 0)::bigint AS "totalCents",
        COALESCE(SUM(GREATEST(available, 0)), 0)::bigint AS "remainingCents"
      FROM bucket_avail
    `;

    return rows[0] ?? { totalCents: 0n, remainingCents: 0n };
  },

  async readWalletBucketsForCreditsView(
    network: TableNetwork,
    scopeContext: CreditBucketScopeContext,
    options: {
      now: Date;
      subscriptionPeriod: { periodStart: Date; periodEnd: Date } | null;
    },
    tx: SharedDb,
  ): Promise<CreditsViewBucketRow[]> {
    const { now, subscriptionPeriod } = options;

    if (
      scopeContext.workspace === "organization" &&
      scopeContext.poolAccess === "none" &&
      !subscriptionPeriod
    ) {
      return [];
    }

    const currentSubPeriodSql = subscriptionPeriod
      ? scopeContext.workspace === "organization"
        ? Prisma.sql`
            cb."referenceType" = ${CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD}
            AND cb."userId" IS NULL
            AND cb."expiresAt" > ${subscriptionPeriod.periodStart}
            AND cb."expiresAt" <= ${subscriptionPeriod.periodEnd}
            AND cb."createdAt" < ${now}
          `
        : Prisma.sql`
            cb."referenceType" = ${CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD}
            AND cb."expiresAt" > ${subscriptionPeriod.periodStart}
            AND cb."expiresAt" <= ${subscriptionPeriod.periodEnd}
            AND cb."createdAt" < ${now}
          `
      : Prisma.sql`FALSE`;

    const ownerWhereSql =
      scopeContext.workspace === "personal"
        ? Prisma.sql`cb."userId" = ${scopeContext.userId} AND cb."organizationId" IS NULL`
        : scopeContext.poolAccess === "none"
          ? Prisma.sql`cb."organizationId" = ${scopeContext.organizationId} AND (${currentSubPeriodSql})`
          : Prisma.sql`cb."organizationId" = ${scopeContext.organizationId}`;

    const periodUsedSql = subscriptionPeriod
      ? Prisma.sql`
          COALESCE(
            SUM(cc.amount) FILTER (
              WHERE cc."createdAt" >= ${subscriptionPeriod.periodStart}
                AND cc."createdAt" < ${now}
            ),
            0
          )::bigint
        `
      : Prisma.sql`0::bigint`;

    return await tx.$queryRaw<CreditsViewBucketRow[]>`
      WITH bucket_avail AS (
        SELECT
          cb.id,
          cb.amount,
          COALESCE(SUM(cc.amount), 0)::bigint AS "lifetimeUsedCents",
          (cb.amount - COALESCE(SUM(cc.amount), 0))::bigint AS "remainingCents",
          ${periodUsedSql} AS "periodUsedCents",
          cb."expiresAt",
          cb."createdAt",
          cb."projectId",
          cb."referenceType",
          cb."userId"
        FROM ${netTable(network, "credit_bucket")} cb
        LEFT JOIN ${netTable(network, "credit_consumption")} cc ON cc."bucketId" = cb.id
        WHERE ${ownerWhereSql}
          AND (cb."expiresAt" IS NULL OR cb."expiresAt" > ${now})
          AND ${creditBucketActivatesAtOrBeforeSql(now)}
        GROUP BY cb.id, cb.amount, cb."expiresAt", cb."createdAt", cb."projectId", cb."referenceType", cb."userId"
        HAVING (cb.amount - COALESCE(SUM(cc.amount), 0)) <> 0
          OR (${currentSubPeriodSql})
      )
      SELECT
        b.id,
        b.amount AS "totalCents",
        b."lifetimeUsedCents",
        b."remainingCents",
        b."periodUsedCents",
        b."expiresAt",
        b."createdAt",
        b."projectId",
        p.name AS "projectName",
        b."referenceType"::text AS "referenceType",
        b."userId"
      FROM bucket_avail b
      LEFT JOIN ${sharedTable("project")} p ON p.id = b."projectId"
      ORDER BY b."expiresAt" ASC NULLS LAST, b.amount ASC, b."createdAt" ASC, b.id ASC
    `;
  },

  async listEnterprisePoolBucketsWithBalances(
    network: TableNetwork,
    userId: string | null,
    organizationId: string,
    tx: SharedDb,
  ): Promise<
    Pick<
      CreditBucketBalanceRow,
      "totalCents" | "remainingCents" | "expiresAt"
    >[]
  > {
    const now = new Date();
    const scopeContext = await resolveCreditBucketScopeContext(
      userId,
      organizationId,
      tx,
      now,
    );
    const where = buildEnterprisePoolScopeSql(scopeContext);
    if (!where) {
      return [];
    }

    return await tx.$queryRaw<
      Array<{
        totalCents: bigint;
        remainingCents: bigint;
        expiresAt: Date | null;
      }>
    >`
      WITH bucket_avail AS (
        SELECT
          cb.id,
          cb.amount,
          (cb.amount - COALESCE(SUM(cc.amount), 0))::bigint AS available,
          cb."expiresAt",
          cb."createdAt"
        FROM ${netTable(network, "credit_bucket")} cb
        LEFT JOIN ${netTable(network, "credit_consumption")} cc ON cc."bucketId" = cb.id
        WHERE ${where}
          AND (cb."expiresAt" IS NULL OR cb."expiresAt" > ${now})
          AND ${creditBucketActivatesAtOrBeforeSql(now)}
        GROUP BY cb.id, cb.amount, cb."expiresAt", cb."createdAt"
        HAVING (cb.amount - COALESCE(SUM(cc.amount), 0)) > 0
      )
      SELECT
        amount AS "totalCents",
        available AS "remainingCents",
        "expiresAt"
      FROM bucket_avail
      ORDER BY "expiresAt" ASC NULLS LAST, amount ASC, "createdAt" ASC, id ASC
    `;
  },

  /**
   * FIFO consume in list order until `cents` is covered. Throws if
   * insufficient. A null user with an organization consumes the Organization
   * pool with no member and no Seat (ADR 0057). With a Project it draws that
   * Project's credits first, then the pool (ADR 0067). The buckets are those
   * of `network`.
   */
  async prepareConsumption(
    network: TableNetwork,
    userId: string | null,
    organizationId: string | null,
    cents: bigint,
    tx: SharedDb,
    options: CreditBucketProjectOption = {},
  ): Promise<Consumption[]> {
    if (cents <= BigInt(0)) {
      throw new Error("Cents to consume must be positive");
    }

    const now = new Date();
    const buckets = await getFifoBucketsToCoverSpend(
      network,
      userId,
      organizationId,
      now,
      cents,
      tx,
      options,
    );

    const consumptions: Consumption[] = [];
    let remaining = cents;

    for (const bucket of buckets) {
      if (remaining <= BigInt(0)) {
        break;
      }

      const available = bucket.available;

      if (available <= BigInt(0)) {
        continue;
      }

      const consumeFromBucket = available < remaining ? available : remaining;

      consumptions.push({ bucketId: bucket.id, amount: consumeFromBucket });
      remaining -= consumeFromBucket;
    }

    if (remaining > BigInt(0)) {
      throw new InsufficientBalanceError(cents, cents - remaining);
    }

    return consumptions;
  },

  /**
   * Records a spend on `network`: the credit transaction and one consumption
   * per bucket `prepareConsumption` chose. Raw SQL, so it also runs on a
   * transaction of the shared side. It sets `id` (UUID v7) and the timestamps
   * itself, as Prisma did: one instant of this process for every row, or
   * `createdAt` when the caller gives one. The consumptions' ids sort in the
   * order `prepareConsumption` chose the buckets, as Prisma's did. The user
   * and the Organization are written as ids. Returns the transaction's id.
   */
  async recordSpend(
    network: TableNetwork,
    spend: {
      userId: string | null;
      organizationId: string | null;
      cents: bigint;
      consumptions: readonly Consumption[];
      /** The time of every row; this process's clock when absent. */
      createdAt?: Date;
    },
    tx: SharedDb,
  ): Promise<string> {
    const id = randomUUIDv7();
    const now = spend.createdAt ?? new Date();
    await tx.$executeRaw`
      INSERT INTO ${netTable(network, "Transaction")}
        (id, "createdAt", "updatedAt", amount, "userId", "organizationId")
      VALUES (${id}, ${now}, ${now}, ${-spend.cents}, ${spend.userId}, ${spend.organizationId})
    `;
    // UUIDv7s of one millisecond are random among themselves: sorted, they
    // follow the allocation, and the history reader, which names a spend's
    // Project by its first consumption (lowest createdAt, id), sees the
    // bucket that paid first.
    const ids = spend.consumptions.map(() => randomUUIDv7()).sort();
    const amounts = spend.consumptions.map(({ amount }) => amount);
    const bucketIds = spend.consumptions.map(({ bucketId }) => bucketId);
    await tx.$executeRaw`
      INSERT INTO ${netTable(network, "credit_consumption")}
        (id, "createdAt", amount, "bucketId", "transactionId")
      SELECT c.id, ${now}::timestamp(3), c.amount, c."bucketId", ${id}::text
      FROM unnest(${ids}::text[], ${amounts}::bigint[], ${bucketIds}::text[])
        AS c(id, amount, "bucketId")
    `;
    return id;
  },
};

async function sumAvailableCents(
  where: Prisma.Sql,
  now: Date,
  tx: SharedDb,
  network: TableNetwork,
): Promise<bigint> {
  const result = await tx.$queryRaw<Array<{ balance: bigint }>>`
    WITH bucket_avail AS (
      SELECT
        (cb.amount - COALESCE(SUM(cc.amount), 0))::bigint AS available
      FROM ${netTable(network, "credit_bucket")} cb
      LEFT JOIN ${netTable(network, "credit_consumption")} cc ON cc."bucketId" = cb.id
      WHERE ${where}
        AND (cb."expiresAt" IS NULL OR cb."expiresAt" > ${now})
        AND ${creditBucketActivatesAtOrBeforeSql(now)}
      GROUP BY cb.id, cb.amount
    )
    SELECT COALESCE(SUM(available), 0)::bigint AS balance
    FROM bucket_avail
  `;

  return result[0]?.balance ?? 0n;
}

async function getFifoBucketsToCoverSpend(
  network: TableNetwork,
  userId: string | null,
  organizationId: string | null,
  now: Date,
  cents: bigint,
  tx: SharedDb,
  options: CreditBucketProjectOption,
): Promise<Array<{ id: string; available: bigint }>> {
  const scopeContext = await resolveCreditBucketScopeContext(
    userId,
    organizationId,
    tx,
    now,
  );
  const where = buildCreditBucketScopeSql(scopeContext, options);
  const spendOrder = creditBucketSpendOrderSql(options.projectId);

  return await tx.$queryRaw<Array<{ id: string; available: bigint }>>`
    WITH bucket_avail AS (
      SELECT
        cb.id,
        cb.amount,
        (cb.amount - COALESCE(SUM(cc.amount), 0))::bigint AS available,
        cb."expiresAt",
        cb."createdAt",
        cb."projectId"
      FROM ${netTable(network, "credit_bucket")} cb
      LEFT JOIN ${netTable(network, "credit_consumption")} cc ON cc."bucketId" = cb.id
      WHERE ${where}
        AND (cb."expiresAt" IS NULL OR cb."expiresAt" > ${now})
        AND ${creditBucketActivatesAtOrBeforeSql(now)}
      GROUP BY cb.id, cb.amount, cb."expiresAt", cb."createdAt", cb."projectId"
      HAVING (cb.amount - COALESCE(SUM(cc.amount), 0)) > 0
    ),
    ordered AS (
      SELECT
        id,
        amount,
        available,
        "expiresAt",
        "createdAt",
        "projectId",
        SUM(available) OVER (
          ${spendOrder}
        ) AS running_total
      FROM bucket_avail
    )
    SELECT id, available
    FROM ordered
    WHERE running_total - available < ${cents}
    ${spendOrder}
  `;
}
