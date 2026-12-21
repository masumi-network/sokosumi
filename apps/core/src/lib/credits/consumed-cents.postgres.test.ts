/**
 * `credit_bucket."consumedCents"` is the sum of the bucket's consumptions,
 * kept by the trigger `credit_consumption_consumed_cents` in the writer's
 * own transaction (migration 20261221061310). After every writer, refund and
 * reversal it equals that sum, the credits view reads the same rows as the
 * sum-based statement it replaced, and the migration's backfill rebuilds a
 * wrong column.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { CreditBucketReferenceType } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import type { CreditBucketScopeContext } from "@sokosumi/database/helpers";
import { creditBucketRepository } from "@sokosumi/database/repositories";
import { netTable, sharedTable } from "@sokosumi/database/sql-tables";
import { Client } from "pg";
import { afterAll, describe, expect, it } from "vitest";

import { COMPENSATED_SPEND_CONSUMPTIONS_SELECT } from "@/helpers/compensating-refund";
import { refund } from "@/lib/credits/refund";
import { spend } from "@/lib/credits/spend";
import { writeOff } from "@/lib/credits/write-off";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const CREDIT = 10n ** 10n;
const DAY = 86_400_000;
const MIGRATION = new URL(
  "../../../../../packages/database/network-migrations/network/migrations/20261221061310_credit_bucket_consumed_cents/migration.sql",
  import.meta.url,
);

const scope = createNetworkScope("mainnet");
const userIds: string[] = [];
const organizationIds: string[] = [];
const workspaceIds: string[] = [];

/** The production drift check of the PR, limited to this file's owners. */
async function drift(): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ drifted: bigint }>>`
    SELECT count(*)::bigint AS drifted
    FROM ${netTable("mainnet", "credit_bucket")} cb
    LEFT JOIN (
      SELECT "bucketId", SUM(amount) AS used
      FROM ${netTable("mainnet", "credit_consumption")}
      GROUP BY "bucketId"
    ) s ON s."bucketId" = cb.id
    WHERE cb."consumedCents" <> COALESCE(s.used, 0)
      AND (cb."userId" = ANY(${userIds}) OR cb."organizationId" = ANY(${organizationIds}))
  `;
  return Number(rows[0]?.drifted ?? 0n);
}

/** The credits view's statement before the column, kept as the reference. */
async function viewBySum(
  scopeContext: CreditBucketScopeContext,
  options: {
    now: Date;
    subscriptionPeriod: { periodStart: Date; periodEnd: Date } | null;
  },
) {
  const { now, subscriptionPeriod } = options;
  const currentSubPeriodSql = subscriptionPeriod
    ? scopeContext.workspace === "organization"
      ? PrismaRaw.sql`
          cb."referenceType" = ${CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD}
          AND cb."userId" IS NULL
          AND cb."expiresAt" > ${subscriptionPeriod.periodStart}
          AND cb."expiresAt" <= ${subscriptionPeriod.periodEnd}
          AND cb."createdAt" < ${now}
        `
      : PrismaRaw.sql`
          cb."referenceType" = ${CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD}
          AND cb."expiresAt" > ${subscriptionPeriod.periodStart}
          AND cb."expiresAt" <= ${subscriptionPeriod.periodEnd}
          AND cb."createdAt" < ${now}
        `
    : PrismaRaw.sql`FALSE`;
  const ownerWhereSql =
    scopeContext.workspace === "personal"
      ? PrismaRaw.sql`cb."userId" = ${scopeContext.userId} AND cb."organizationId" IS NULL`
      : PrismaRaw.sql`cb."organizationId" = ${scopeContext.organizationId}`;
  const lifetimeUsedSql = subscriptionPeriod
    ? PrismaRaw.sql`CASE WHEN (${currentSubPeriodSql}) THEN COALESCE(SUM(cc.amount), 0)::text ELSE '0' END`
    : PrismaRaw.sql`'0'`;
  const periodUsedSql = subscriptionPeriod
    ? PrismaRaw.sql`
        CASE
          WHEN (${currentSubPeriodSql}) THEN COALESCE(
            SUM(cc.amount) FILTER (
              WHERE cc."createdAt" >= ${subscriptionPeriod.periodStart}
                AND cc."createdAt" < ${now}
            ),
            0
          )::text
          ELSE '0'
        END
      `
    : PrismaRaw.sql`'0'`;
  const rows = await prisma.$queryRaw<
    Array<
      Record<string, unknown> & {
        lifetimeUsedCents: string;
        periodUsedCents: string;
      }
    >
  >`
    WITH bucket_avail AS (
      SELECT
        cb.id,
        cb.amount,
        ${lifetimeUsedSql} AS "lifetimeUsedCents",
        (cb.amount - COALESCE(SUM(cc.amount), 0))::bigint AS "remainingCents",
        ${periodUsedSql} AS "periodUsedCents",
        cb."expiresAt",
        cb."createdAt",
        cb."projectId",
        cb."referenceType",
        cb."userId"
      FROM ${netTable("mainnet", "credit_bucket")} cb
      LEFT JOIN ${netTable("mainnet", "credit_consumption")} cc ON cc."bucketId" = cb.id
      WHERE ${ownerWhereSql}
        AND (cb."expiresAt" IS NULL OR cb."expiresAt" > ${now})
        AND (cb."activatesAt" IS NULL OR cb."activatesAt" <= ${now})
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
  return rows.map((row) => ({
    ...row,
    lifetimeUsedCents: BigInt(row.lifetimeUsedCents),
    periodUsedCents: BigInt(row.periodUsedCents),
  }));
}

async function seed() {
  const userId = randomUUID();
  await prisma.user.create({
    data: {
      id: userId,
      name: "Consumed cents fixture",
      email: `${userId}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  userIds.push(userId);
  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  await prisma.organization.create({
    data: {
      id: organizationId,
      name: "Consumed cents fixture",
      slug: organizationId,
      workspace: { create: { id: workspaceId } },
    },
  });
  organizationIds.push(organizationId);
  workspaceIds.push(workspaceId);
  const { id: projectId } = await prisma.project.create({
    data: { workspaceId, name: "Consumed cents Project" },
    select: { id: true },
  });

  const now = Date.now();
  const period = {
    periodStart: new Date(now - 10 * DAY),
    periodEnd: new Date(now + 20 * DAY),
  };
  const buckets: Array<{
    cents: bigint;
    expiresAt: Date | null;
    owner: { userId: string } | { organizationId: string };
    projectId?: string;
    referenceType?: CreditBucketReferenceType;
    createdAt?: Date;
  }> = [
    {
      cents: 30n * CREDIT,
      expiresAt: period.periodEnd,
      owner: { userId },
      referenceType: CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD,
      createdAt: new Date(now - 5 * DAY),
    },
    { cents: 20n * CREDIT, expiresAt: null, owner: { userId } },
    {
      cents: 10n * CREDIT,
      expiresAt: new Date(now + 40 * DAY),
      owner: { userId },
    },
    { cents: 25n * CREDIT, expiresAt: null, owner: { organizationId } },
    {
      cents: 15n * CREDIT,
      expiresAt: new Date(now + 40 * DAY),
      owner: { organizationId },
    },
    {
      cents: 12n * CREDIT,
      expiresAt: null,
      owner: { organizationId },
      projectId,
    },
  ];
  const db = scope.networkDb;
  const grants = buckets.map((bucket) => ({
    id: randomUUID(),
    amount: bucket.cents,
    ...bucket.owner,
  }));
  await db.transaction.createMany({ data: grants });
  await db.creditBucket.createMany({
    data: buckets.map((bucket, index) => ({
      id: randomUUID(),
      amount: bucket.cents,
      expiresAt: bucket.expiresAt,
      sourceTransactionId: grants[index]?.id ?? "",
      ...bucket.owner,
      ...(bucket.projectId && { projectId: bucket.projectId }),
      ...(bucket.referenceType && {
        referenceType: bucket.referenceType,
        referenceId: randomUUID(),
      }),
      ...(bucket.createdAt && { createdAt: bucket.createdAt }),
    })),
  });
  return { userId, organizationId, projectId, period };
}

function charge(
  payer: {
    userId: string | null;
    organizationId: string | null;
    projectId: string | null;
  },
  cents: bigint,
  mode: "in_full" | "up_to_balance" = "in_full",
) {
  return scope.sharedTransaction(
    (tx) =>
      spend({
        scope,
        tx,
        kind: "competitor_check",
        payer,
        quotedCents: cents,
        mode,
      } as Parameters<typeof spend>[0]),
    "Consumed cents fixture conflict",
  );
}

describe.skipIf(!enabled)("credit_bucket.consumedCents (PostgreSQL)", () => {
  afterAll(async () => {
    const db = scope.networkDb;
    const billedTo = {
      OR: [
        { userId: { in: userIds } },
        { organizationId: { in: organizationIds } },
      ],
    };
    await db.creditConsumption.deleteMany({ where: { transaction: billedTo } });
    await db.creditBucket.deleteMany({ where: billedTo });
    await db.transaction.deleteMany({ where: billedTo });
    await prisma.project.deleteMany({
      where: { workspaceId: { in: workspaceIds } },
    });
    await prisma.workspace.deleteMany({ where: { id: { in: workspaceIds } } });
    await prisma.organization.deleteMany({
      where: { id: { in: organizationIds } },
    });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  });

  it("equals the sum of the consumptions after every writer, and the view reads what the sum read", async () => {
    const { userId, organizationId, projectId, period } = await seed();
    const person = { workspace: "personal", userId } as const;
    const pool = {
      workspace: "organization",
      userId: null,
      organizationId,
      poolAccess: "shared",
    } as const;
    const expectParity = async (step: string) => {
      expect({ step, drifted: await drift() }).toEqual({ step, drifted: 0 });
      const now = new Date();
      for (const [context, subscriptionPeriod] of [
        [person, period],
        [person, null],
        [pool, null],
        [pool, period],
      ] as const) {
        const options = { now, subscriptionPeriod };
        expect({
          step,
          rows: await creditBucketRepository.readWalletBucketsForCreditsView(
            "mainnet",
            context,
            options,
            prisma,
          ),
        }).toEqual({ step, rows: await viewBySum(context, options) });
      }
    };

    await expectParity("granted");

    // A spend across two buckets.
    const personal = await charge(
      { userId, organizationId: null, projectId: null },
      35n * CREDIT,
    );
    await expectParity("personal spend");

    // The pool, drained past its balance, then the Project's credits.
    await charge(
      { userId: null, organizationId, projectId: null },
      100n * CREDIT,
      "up_to_balance",
    );
    await charge({ userId: null, organizationId, projectId }, 5n * CREDIT);
    await expectParity("organization spends");

    // A refund writes a new bucket and leaves the charge's consumptions.
    await scope.netTransaction(async (tx) => {
      const refunded = await tx.transaction.findUniqueOrThrow({
        where: { id: personal.transactionId ?? "" },
        select: {
          amount: true,
          userId: true,
          organizationId: true,
          ...COMPENSATED_SPEND_CONSUMPTIONS_SELECT,
        },
      });
      await refund({ scope, tx, charge: refunded, referenceId: randomUUID() });
    }, "refund conflict");
    await expectParity("refund");

    // A write-off spends what is left of the Project's credits.
    await scope.netTransaction(
      (tx) => writeOff({ scope, tx, of: { projectId } }),
      "write-off conflict",
    );
    await expectParity("write-off");

    // A consumption is never corrected in place: the update is refused.
    await expect(prisma.$executeRaw`
      UPDATE ${netTable("mainnet", "credit_consumption")}
      SET amount = amount - 1, "bucketId" = (
        SELECT id FROM ${netTable("mainnet", "credit_bucket")}
        WHERE "userId" = ${userId} AND "expiresAt" IS NULL
        LIMIT 1
      )
      WHERE id = (
        SELECT id FROM ${netTable("mainnet", "credit_consumption")}
        WHERE "transactionId" = ${personal.transactionId}
        ORDER BY id
        LIMIT 1
      )
    `).rejects.toThrow(/is refused/);
    await expectParity("refused correction");

    // The charge deleted, its consumptions with it (as a user deletion does).
    await prisma.$executeRaw`
      DELETE FROM ${netTable("mainnet", "Transaction")} WHERE id = ${personal.transactionId}
    `;
    await expectParity("deleted charge");
  });

  it("refuses a bucket id change or a moved consumption, and keeps the total through every delete cascade", async () => {
    const { userId, organizationId, projectId } = await seed();
    const bucketTable = netTable("mainnet", "credit_bucket");
    // Spends on every bucket kind, and a member's own charge on the pool.
    const personal = await charge(
      { userId, organizationId: null, projectId: null },
      35n * CREDIT,
    );
    await charge(
      { userId: null, organizationId, projectId: null },
      3n * CREDIT,
    );
    await charge({ userId: null, organizationId, projectId }, 5n * CREDIT);
    const memberCharge = randomUUID();
    await prisma.$executeRaw`
      INSERT INTO ${netTable("mainnet", "Transaction")} (id, amount, "userId", "organizationId", "updatedAt")
      VALUES (${memberCharge}, ${-7n * CREDIT}, ${userId}, ${organizationId}, now())
    `;
    await prisma.$executeRaw`
      INSERT INTO ${netTable("mainnet", "credit_consumption")} (id, amount, "bucketId", "transactionId")
      SELECT ${randomUUID()}, ${7n * CREDIT}, id, ${memberCharge}
      FROM ${bucketTable}
      WHERE "organizationId" = ${organizationId} AND "projectId" IS NULL
      ORDER BY id LIMIT 1
    `;
    const consumed = async (where: PrismaRaw.Sql) =>
      (
        await prisma.$queryRaw<Array<{ cents: bigint }>>`
          SELECT COALESCE(SUM("consumedCents"), 0)::bigint AS cents FROM ${bucketTable} WHERE ${where}
        `
      )[0]?.cents;
    expect(await drift()).toBe(0);
    const poolBefore = await consumed(
      PrismaRaw.sql`"organizationId" = ${organizationId} AND "projectId" IS NULL`,
    );

    // No Core writer changes a bucket's id or moves a consumption: refused,
    // spent bucket or not, and nothing moves.
    const [spentBucket] = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT "bucketId" AS id FROM ${netTable("mainnet", "credit_consumption")}
      WHERE "transactionId" = ${personal.transactionId} ORDER BY "bucketId" LIMIT 1
    `;
    const [unspentBucket] = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM ${bucketTable} WHERE "userId" = ${userId} AND "consumedCents" = 0 LIMIT 1
    `;
    for (const bucket of [spentBucket, unspentBucket]) {
      await expect(
        prisma.$executeRaw`UPDATE ${bucketTable} SET id = ${randomUUID()} WHERE id = ${bucket?.id}`,
      ).rejects.toThrow(/Updating credit_bucket\.id is refused/);
    }
    await expect(prisma.$executeRaw`
      UPDATE ${netTable("mainnet", "credit_consumption")} SET "bucketId" = ${unspentBucket?.id}
      WHERE id = (
          SELECT id FROM ${netTable("mainnet", "credit_consumption")}
          WHERE "transactionId" = ${personal.transactionId} ORDER BY id LIMIT 1
        )
    `).rejects.toThrow(/is refused/);
    expect({ step: "refused updates", drifted: await drift() }).toEqual({
      step: "refused updates",
      drifted: 0,
    });

    // A bucket deleted takes its consumptions along.
    await prisma.$executeRaw`DELETE FROM ${bucketTable} WHERE id = ${spentBucket?.id}`;
    expect({ step: "deleted bucket", drifted: await drift() }).toEqual({
      step: "deleted bucket",
      drifted: 0,
    });

    // The Project deleted: its buckets go, the pool keeps its own total.
    await prisma.project.delete({ where: { id: projectId } });
    expect({ step: "deleted Project", drifted: await drift() }).toEqual({
      step: "deleted Project",
      drifted: 0,
    });

    // The member deleted: their charges cascade out of the pool's buckets.
    await prisma.user.delete({ where: { id: userId } });
    expect({ step: "deleted user", drifted: await drift() }).toEqual({
      step: "deleted user",
      drifted: 0,
    });
    expect(
      await consumed(
        PrismaRaw.sql`"organizationId" = ${organizationId} AND "projectId" IS NULL`,
      ),
    ).toBe((poolBefore ?? 0n) - 7n * CREDIT);

    // The Organization deleted: its buckets go with their consumptions.
    await prisma.organization.delete({ where: { id: organizationId } });
    expect({ step: "deleted Organization", drifted: await drift() }).toEqual({
      step: "deleted Organization",
      drifted: 0,
    });
  });
});

/**
 * The migration file itself, run in a scratch schema shaped like a Network's
 * credit tables before it: one Network schema on the search path, as
 * `migrate deploy` runs it, and no other test's rows or locks in reach.
 */
describe.skipIf(!enabled)("migration 20261221061310 (PostgreSQL)", () => {
  const network = process.env.DATABASE_SCHEMA_MAINNET || "public";
  const schemas: string[] = [];

  async function connect(schema: string) {
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    await client.query(`SET search_path TO "${schema}"`);
    return client;
  }

  /** `buckets` buckets b00001…, each with `rows` consumptions of 3 cents. */
  async function scratch(buckets: number, rows = 2): Promise<string> {
    const schema = `consumed_cents_${randomUUID().replaceAll("-", "")}`;
    schemas.push(schema);
    await prisma.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    for (const table of ["credit_bucket", "credit_consumption"]) {
      await prisma.$executeRawUnsafe(
        `CREATE TABLE "${schema}"."${table}" (LIKE "${network}"."${table}" INCLUDING DEFAULTS INCLUDING INDEXES)`,
      );
    }
    await prisma.$executeRawUnsafe(
      `ALTER TABLE "${schema}"."credit_bucket" DROP COLUMN "consumedCents"`,
    );
    await prisma.$executeRawUnsafe(`
      INSERT INTO "${schema}"."credit_bucket" (id, amount, "sourceTransactionId", "updatedAt")
      SELECT 'b' || lpad(n::text, 5, '0'), 1000, 'grant' || n, now() FROM generate_series(1, ${buckets}) AS n
    `);
    await prisma.$executeRawUnsafe(`
      INSERT INTO "${schema}"."credit_consumption" (id, amount, "bucketId", "transactionId")
      SELECT b.id || '-' || r, 3, b.id, b.id || '-' || r FROM "${schema}"."credit_bucket" b, generate_series(1, ${rows}) AS r
    `);
    return schema;
  }

  async function drifted(schema: string, where = "true"): Promise<string[]> {
    const rows = await prisma.$queryRawUnsafe<Array<{ id: string }>>(`
      SELECT cb.id FROM "${schema}"."credit_bucket" cb
      LEFT JOIN (SELECT "bucketId", SUM(amount) AS used FROM "${schema}"."credit_consumption" GROUP BY 1) s
        ON s."bucketId" = cb.id
      WHERE cb."consumedCents" <> COALESCE(s.used, 0) AND ${where}
      ORDER BY cb.id
    `);
    return rows.map((row) => row.id);
  }

  /**
   * An open write on one bucket: its row lock, as a spend's trigger takes it.
   * It writes its consumption later, with `writeHeld`: an open consumption
   * insert would hold the migration's first step instead.
   */
  async function holdBucket(schema: string, bucketId: string) {
    const holder = await connect(schema);
    await holder.query("BEGIN");
    await holder.query(
      "SELECT FROM credit_bucket WHERE id = $1 FOR NO KEY UPDATE",
      [bucketId],
    );
    return holder;
  }

  function writeHeld(holder: Client, bucketId: string) {
    return holder.query(
      `INSERT INTO credit_consumption (id, amount, "bucketId", "transactionId") VALUES ($1, 5, $2, $1)`,
      [`${bucketId}-held`, bucketId],
    );
  }

  afterAll(async () => {
    for (const schema of schemas) {
      await prisma.$executeRawUnsafe(
        `DROP SCHEMA IF EXISTS "${schema}" CASCADE`,
      );
    }
  });

  it("refuses a bucket whose consumptions sum past bigint, before it changes anything", async () => {
    const schema = await scratch(1, 0);
    // A bucket the sum-based reads accepted: 8e18 granted, 1e19 spent,
    // -2e18 left, which fits bigint while the total spent does not.
    await prisma.$executeRawUnsafe(
      `UPDATE "${schema}"."credit_bucket" SET amount = 8000000000000000000`,
    );
    await prisma.$executeRawUnsafe(`
      INSERT INTO "${schema}"."credit_consumption" (id, amount, "bucketId", "transactionId")
      VALUES ('o1', 5000000000000000000, 'b00001', 'c1'), ('o2', 5000000000000000000, 'b00001', 'c2');
    `);
    const client = await connect(schema);
    try {
      await expect(
        client.query(readFileSync(MIGRATION, "utf8")),
      ).rejects.toMatchObject({
        code: "22003",
        message: expect.stringContaining("credit bucket b00001"),
      });
    } finally {
      await client.end();
    }
    const [left] = await prisma.$queryRawUnsafe<
      Array<{ column: boolean; trigger: boolean; fn: boolean }>
    >(`
      SELECT
        EXISTS (SELECT FROM information_schema.columns WHERE table_schema = '${schema}' AND column_name = 'consumedCents') AS column,
        EXISTS (SELECT FROM pg_trigger WHERE tgrelid IN ('"${schema}"."credit_consumption"'::regclass, '"${schema}"."credit_bucket"'::regclass) AND NOT tgisinternal) AS trigger,
        to_regprocedure('"${schema}".credit_consumption_consumed_cents()') IS NOT NULL AS fn
    `);
    expect(left).toEqual({ column: false, trigger: false, fn: false });
  });

  it("backfills across batches, waits out a held bucket without passing it, then counts the held write", async () => {
    const schema = await scratch(1200);
    const client = await connect(schema);
    const notices: string[] = [];
    client.on("notice", (notice) => notices.push(notice.message ?? ""));
    let holder: Client | undefined;
    try {
      await client.query(readFileSync(MIGRATION, "utf8"));
      expect(await drifted(schema)).toEqual([]);
      // Wrong on purpose, then a write left open on a bucket of the second
      // batch: the rerun must stop there until it commits.
      await prisma.$executeRawUnsafe(
        `UPDATE "${schema}"."credit_bucket" SET "consumedCents" = 999`,
      );
      holder = await holdBucket(schema, "b00700");
      const held = holder;
      const sawHeldBucket = new Promise<void>((resolve) => {
        client.on("notice", (notice) => {
          if (notice.message?.includes("credit bucket b00700")) resolve();
        });
      });
      const rerun = client.query(readFileSync(MIGRATION, "utf8"));
      await sawHeldBucket;
      // While held, everything before the bucket is set, nothing after it.
      expect(await drifted(schema, "cb.id < 'b00700'")).toEqual([]);
      expect(await drifted(schema, "cb.id > 'b00700'")).toHaveLength(500);
      // The held write lands while the backfill waits, then commits.
      await writeHeld(held, "b00700");
      await held.query("COMMIT");
      await rerun;
      expect(await drifted(schema)).toEqual([]);
      expect(notices.some((n) => n.includes("b00700"))).toBe(true);

      // The trigger survives the rerun and still counts a new write.
      await prisma.$executeRawUnsafe(`
        INSERT INTO "${schema}"."credit_consumption" (id, amount, "bucketId", "transactionId")
        VALUES ('after', 4, 'b00001', 'after')
      `);
      expect(await drifted(schema)).toEqual([]);
    } finally {
      await holder?.query("ROLLBACK").catch(() => {});
      await holder?.end();
      await client.end();
    }
  });

  it("reruns on an installed schema without a table lock, leaving it as it is", async () => {
    const schema = await scratch(10);
    const client = await connect(schema);
    const spender = await connect(schema);
    try {
      await client.query(readFileSync(MIGRATION, "utf8"));
      // The table locks an open spend holds: step 1's SHARE ROW EXCLUSIVE
      // would wait for them, and deadlock once the spend waits in turn.
      await spender.query("BEGIN");
      await spender.query(
        "LOCK TABLE credit_bucket, credit_consumption IN ROW EXCLUSIVE MODE",
      );
      await client.query("SET lock_timeout = '1s'");
      await client.query(readFileSync(MIGRATION, "utf8"));
      expect(await drifted(schema)).toEqual([]);
      const [installed] = await prisma.$queryRawUnsafe<
        Array<{ triggers: bigint }>
      >(`
        SELECT count(*)::bigint AS triggers FROM pg_trigger
        WHERE tgrelid IN ('"${schema}"."credit_consumption"'::regclass, '"${schema}"."credit_bucket"'::regclass)
          AND NOT tgisinternal
      `);
      expect(installed?.triggers).toBe(2n);
    } finally {
      await spender.query("ROLLBACK").catch(() => {});
      await spender.end();
      await client.end();
    }
  });

  it("stops with the bucket id when a write holds it past its tries, and a rerun finishes", async () => {
    const schema = await scratch(10);
    const client = await connect(schema);
    let holder: Client | undefined;
    try {
      await client.query(readFileSync(MIGRATION, "utf8"));
      await prisma.$executeRawUnsafe(
        `UPDATE "${schema}"."credit_bucket" SET "consumedCents" = 999`,
      );
      holder = await holdBucket(schema, "b00005");
      await client.query("SET sokosumi_backfill.row_tries = '2'");
      await expect(
        client.query(readFileSync(MIGRATION, "utf8")),
      ).rejects.toMatchObject({
        code: "55P03",
        message: expect.stringContaining("credit bucket b00005"),
      });
      // It set every bucket before the held one and none after it.
      expect(await drifted(schema)).toEqual([
        "b00005",
        "b00006",
        "b00007",
        "b00008",
        "b00009",
        "b00010",
      ]);
      await holder.query("COMMIT");
      await client.query(readFileSync(MIGRATION, "utf8"));
      expect(await drifted(schema)).toEqual([]);
    } finally {
      await holder?.query("ROLLBACK").catch(() => {});
      await holder?.end();
      await client.end();
    }
  });
});
