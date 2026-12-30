/**
 * Real-Postgres proof that a CMO grant and a Cuso ending that race each other
 * never leave credits on an ended Cuso's Project (ADR 0068).
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/services/polar-credit-grant.postgres.test.ts
 *
 * An ending revokes (writes the subscription row) before its transaction
 * archives the Cuso and writes off his Project's credits. The grant locks the
 * row, so it either waits for the revoke and grants nothing, or commits first
 * and the ending writes its credits off. Each side runs on its own
 * connection; fixtures are committed and deleted after. On PGlite (one
 * backend) the two transactions take turns instead of blocking on the lock.
 */

import { randomUUID } from "node:crypto";
import { CreditBucketReferenceType } from "@sokosumi/database";
import { createPrismaClient } from "@sokosumi/database/client";
import {
  createSqlTables,
  sqlTableLayoutFromEnv,
} from "@sokosumi/database/sql-tables";
import { CMO_SOKO_BOT_VERSION_IDS } from "@sokosumi/soko-bot";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { writeOff } from "@/lib/credits/write-off";
import { createNetworkScope } from "@/lib/db/network-scope";
import { serializableTransaction } from "@/lib/db/transaction";
import { testSchemaNames } from "@/test/split-layout";
import { grantPolarCredits } from "./polar-credit-grant.service";
import { takeBackPolarOrderCredits } from "./polar-subscription.service";

const { sharedTable } = createSqlTables(sqlTableLayoutFromEnv(process.env));

const url = process.env.DATABASE_URL;
const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  url?.startsWith("postgres");
const schemas = testSchemaNames();
const db =
  enabled && url
    ? createPrismaClient(url, { schema: schemas.DATABASE_SCHEMA_SHARED })
    : null;
const mainnet =
  enabled && url
    ? createPrismaClient(url, { schema: schemas.DATABASE_SCHEMA_MAINNET })
    : null;

const ORGANIZATION = `org-${randomUUID()}`;
const WORKSPACE = randomUUID();
/** 10^10 ledger units are one credit. */
const CREDIT = 10_000_000_000n;
const DAY_MS = 86_400_000;

function networkDatabase() {
  if (!mainnet) throw new Error("Missing integration database");
  return mainnet;
}

function database() {
  if (!db) throw new Error("Missing integration database");
  return db;
}

/** A Project with a live Cuso and his live monthly subscription. */
async function subscribedCuso() {
  const projectId = randomUUID();
  await database()
    .$executeRaw`INSERT INTO ${sharedTable("project")} ("id", "createdAt", "updatedAt", "workspaceId", "name") VALUES (${projectId}::uuid, NOW(), NOW(), ${WORKSPACE}::uuid, 'Cuso project')`;
  const bot = await database().sokoBot.create({
    data: {
      workspaceId: WORKSPACE,
      projectId,
      userId: null,
      versionId: CMO_SOKO_BOT_VERSION_IDS[0],
      name: "Cuso",
    },
    select: { id: true },
  });
  const row = await database().polarSubscription.create({
    data: {
      kind: "CMO",
      projectId,
      organizationId: ORGANIZATION,
      polarSubscriptionId: `sub-${randomUUID()}`,
      polarProductId: "prod_growth_month",
      tier: "growth",
      interval: "month",
      status: "active",
      currentPeriodStart: new Date(),
      currentPeriodEnd: new Date(Date.now() + 30 * DAY_MS),
      polarEventAt: new Date(),
    },
    select: { id: true },
  });
  return { botId: bot.id, projectId, subscriptionId: row.id };
}

function grantFor(cuso: { projectId: string; subscriptionId: string }) {
  return {
    scope: createNetworkScope("mainnet"),
    amount: 25_000n * CREDIT,
    expiresAt: new Date(Date.now() + 30 * DAY_MS),
    organizationId: ORGANIZATION,
    projectId: cuso.projectId,
    referenceId: `order-${randomUUID()}:0`,
    referenceNote: "Growth",
    referenceType: CreditBucketReferenceType.POLAR_SUBSCRIPTION_MONTH,
    subscription: { subscriptionRowId: cuso.subscriptionId },
  };
}

/** The revoke's write of the row, as `revokeSubscriptions` does it. */
async function revoke(subscriptionId: string) {
  const endedAt = new Date();
  await database().polarSubscription.updateMany({
    where: { id: subscriptionId, endedAt: null },
    data: { status: "canceled", endedAt, polarEventAt: endedAt },
  });
}

/** The ending's transaction: archive the Cuso, write off his credits. */
async function endCuso(cuso: { botId: string; projectId: string }) {
  await database().$transaction(async (tx) => {
    await tx.sokoBot.update({
      where: { id: cuso.botId },
      data: { archivedAt: new Date() },
    });
    await writeOff({
      scope: createNetworkScope("mainnet"),
      tx,
      of: { projectId: cuso.projectId },
    });
  });
}

/** What is left of the Project's credits. */
async function left(projectId: string): Promise<bigint> {
  const buckets = await networkDatabase().creditBucket.findMany({
    where: { projectId },
    select: { amount: true, consumptions: { select: { amount: true } } },
  });
  return buckets.reduce(
    (sum, bucket) =>
      sum +
      bucket.amount -
      bucket.consumptions.reduce((spent, c) => spent + c.amount, 0n),
    0n,
  );
}

describe.skipIf(!db)("a CMO grant racing a Cuso ending", () => {
  beforeEach(async () => {
    if (!db) return;
    if ((await db.workspace.count({ where: { id: WORKSPACE } })) > 0) return;
    await db.$executeRaw`INSERT INTO ${sharedTable("organization")} ("id", "name", "slug", "createdAt") VALUES (${ORGANIZATION}, 'Polar Org', ${ORGANIZATION}, NOW())`;
    await db.$executeRaw`INSERT INTO ${sharedTable("workspace")} ("id", "createdAt", "updatedAt", "userId", "organizationId") VALUES (${WORKSPACE}::uuid, NOW(), NOW(), NULL, ${ORGANIZATION})`;
  });

  afterAll(async () => {
    if (!db) return;
    await mainnet?.transaction.deleteMany({
      where: { organizationId: ORGANIZATION },
    });
    await db.$executeRaw`DELETE FROM ${sharedTable("project")} WHERE "workspaceId" = ${WORKSPACE}::uuid`;
    await db.$executeRaw`DELETE FROM ${sharedTable("workspace")} WHERE "id" = ${WORKSPACE}::uuid`;
    await db.$executeRaw`DELETE FROM ${sharedTable("organization")} WHERE "id" = ${ORGANIZATION}`;
    await db.$disconnect();
    await mainnet?.$disconnect();
  });

  it("grants nothing when the revoke comes first", async () => {
    const cuso = await subscribedCuso();
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked = () => {};
    const holding = new Promise<void>((resolve) => {
      locked = resolve;
    });
    // The revoke holds the row while the payment arrives.
    const ending = database().$transaction(async (tx) => {
      const endedAt = new Date();
      await tx.polarSubscription.update({
        where: { id: cuso.subscriptionId },
        data: { status: "canceled", endedAt, polarEventAt: endedAt },
      });
      locked();
      await held;
    });
    await holding;
    const granted = grantPolarCredits(grantFor(cuso));
    release();
    await ending;
    await endCuso(cuso);

    expect(await granted).toBe("not_live");
    expect(
      await networkDatabase().creditBucket.count({
        where: { projectId: cuso.projectId },
      }),
    ).toBe(0);
  });

  it("writes the grant off when the grant commits first", async () => {
    const cuso = await subscribedCuso();
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked = () => {};
    const holding = new Promise<void>((resolve) => {
      locked = resolve;
    });
    // The grant holds the row while the Cuso is ended.
    const granted = grantPolarCredits(grantFor(cuso), async () => {
      locked();
      await held;
    });
    await holding;
    const ending = revoke(cuso.subscriptionId).then(() => endCuso(cuso));
    release();

    expect(await granted).toBe("granted");
    await ending;
    expect(await left(cuso.projectId)).toBe(0n);
  });

  it("grants nothing when the archive holds the Cuso's row while the payment arrives", async () => {
    // Start over's first revoke found no subscription: the row is live.
    const cuso = await subscribedCuso();
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked = () => {};
    const holding = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const ending = serializableTransaction(async (tx) => {
      await tx.sokoBot.update({
        where: { id: cuso.botId },
        data: { archivedAt: new Date() },
      });
      await writeOff({
        scope: createNetworkScope("mainnet"),
        tx,
        of: { projectId: cuso.projectId },
      });
      locked();
      await held;
    }, "archive");
    await holding;
    const granted = grantPolarCredits(grantFor(cuso));
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    await ending;

    expect(await granted).toBe("not_live");
    expect(await left(cuso.projectId)).toBe(0n);
  });

  it("writes the grant off when the grant holds the Cuso's row while the archive reads", async () => {
    const cuso = await subscribedCuso();
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked = () => {};
    const holding = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const granted = grantPolarCredits(grantFor(cuso), async () => {
      locked();
      await held;
    });
    await holding;
    // The archive's snapshot predates the grant: its write of the Cuso's
    // row fails and it runs again, finding the bucket.
    const ending = serializableTransaction(async (tx) => {
      await writeOff({
        scope: createNetworkScope("mainnet"),
        tx,
        of: { projectId: cuso.projectId },
      });
      await tx.sokoBot.update({
        where: { id: cuso.botId },
        data: { archivedAt: new Date() },
      });
    }, "archive");
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();

    expect(await granted).toBe("granted");
    await ending;
    expect(await left(cuso.projectId)).toBe(0n);
  });

  it("grants nothing to a live subscription whose Cuso was archived", async () => {
    const cuso = await subscribedCuso();
    await database().sokoBot.update({
      where: { id: cuso.botId },
      data: { archivedAt: new Date() },
    });

    expect(await grantPolarCredits(grantFor(cuso))).toBe("not_live");
  });

  /**
   * A yearly month grant racing a refund of the order it belongs to. The grant
   * writes the subscription row it locks, so a refund whose snapshot is older
   * than the grant fails on that row and runs again, then finds the bucket.
   */
  describe("a yearly month grant racing its order's refund", () => {
    /** A subscribed Cuso on a yearly plan, paid by one order. */
    async function yearlyCuso() {
      const cuso = await subscribedCuso();
      const orderId = `order-${randomUUID()}`;
      await database().polarSubscription.update({
        where: { id: cuso.subscriptionId },
        data: {
          interval: "year",
          lastPaidOrderId: orderId,
          lastPaidAt: new Date(),
        },
      });
      return { ...cuso, orderId };
    }

    function monthGrant(cuso: Awaited<ReturnType<typeof yearlyCuso>>) {
      return {
        ...grantFor(cuso),
        referenceId: `${cuso.orderId}:1`,
        subscription: {
          subscriptionRowId: cuso.subscriptionId,
          paidOrderId: cuso.orderId,
        },
      };
    }

    function refund(orderId: string) {
      return takeBackPolarOrderCredits(orderId, new Date());
    }

    it("writes the month off when the grant commits while the refund reads", async () => {
      const cuso = await yearlyCuso();
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked = () => {};
      const holding = new Promise<void>((resolve) => {
        locked = resolve;
      });
      // The grant holds the row while the refund takes its snapshot.
      const granted = grantPolarCredits(monthGrant(cuso), async () => {
        locked();
        await held;
      });
      await holding;
      const refunded = refund(cuso.orderId);
      await new Promise((resolve) => setTimeout(resolve, 300));
      release();

      expect(await granted).toBe("granted");
      await refunded;
      expect(await left(cuso.projectId)).toBe(0n);
    });

    /** The month's grant, counting an upgrade's order as paid. */
    function upgradedMonthGrant(
      cuso: Awaited<ReturnType<typeof yearlyCuso>>,
      upgradeOrderId: string,
    ) {
      const grant = monthGrant(cuso);
      return {
        ...grant,
        subscription: {
          ...grant.subscription,
          upgradeOrderIds: [upgradeOrderId],
        },
      };
    }

    it("grants nothing when the return of an upgrade it counted commits first", async () => {
      const cuso = await yearlyCuso();
      const upgradeOrderId = `order-${randomUUID()}`;
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked = () => {};
      const holding = new Promise<void>((resolve) => {
        locked = resolve;
      });
      // The return's write of the upgrade's row, held while the month is due.
      const returning = database().$transaction(async (tx) => {
        await tx.polarOrder.create({
          data: { polarOrderId: upgradeOrderId, refundedAt: new Date() },
        });
        locked();
        await held;
      });
      await holding;
      const granted = grantPolarCredits(
        upgradedMonthGrant(cuso, upgradeOrderId),
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      release();
      await returning;

      expect(await granted).toBe("refunded");
      expect(await left(cuso.projectId)).toBe(0n);
    });

    it("makes the return of an upgrade wait for a month that counted it", async () => {
      const cuso = await yearlyCuso();
      const upgradeOrderId = `order-${randomUUID()}`;
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked = () => {};
      const holding = new Promise<void>((resolve) => {
        locked = resolve;
      });
      const granted = grantPolarCredits(
        upgradedMonthGrant(cuso, upgradeOrderId),
        async () => {
          locked();
          await held;
        },
      );
      await holding;
      let returned = false;
      const returning = refund(upgradeOrderId).then(() => {
        returned = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(returned).toBe(false);
      release();

      expect(await granted).toBe("granted");
      await returning;
      // The month began while the upgrade was paid: it stays.
      expect(await left(cuso.projectId)).toBe(grantFor(cuso).amount);
    });

    it("grants nothing when the refund commits first", async () => {
      const cuso = await yearlyCuso();
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked = () => {};
      const holding = new Promise<void>((resolve) => {
        locked = resolve;
      });
      // The refund's write of the row, held while the month is due.
      const refunding = database().$transaction(async (tx) => {
        await tx.polarSubscription.update({
          where: { id: cuso.subscriptionId },
          data: { lastPaidOrderRefundedAt: new Date() },
        });
        locked();
        await held;
      });
      await holding;
      const granted = grantPolarCredits(monthGrant(cuso));
      release();
      await refunding;

      expect(await granted).toBe("not_live");
      expect(await left(cuso.projectId)).toBe(0n);
    });
  });
});
