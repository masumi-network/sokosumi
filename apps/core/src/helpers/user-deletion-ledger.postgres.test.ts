import { randomUUID } from "node:crypto";
import { createPrismaClient } from "@sokosumi/database/client";
import { netTable } from "@sokosumi/database/sql-tables";
import { afterAll, describe, expect, it, vi } from "vitest";

import { COMPENSATED_SPEND_CONSUMPTIONS_SELECT } from "@/helpers/compensating-refund";
import { refund } from "@/lib/credits/refund";
import { createNetworkScope } from "@/lib/db/network-scope";
import { networksThatAreOn } from "@/lib/network";
import { testSchemaNames } from "@/test/split-layout";
import { insertRow } from "@/test-fixtures/user-deletion-world";

import { prepareTasksForUserDeletion } from "./user-deletion-tasks";

// Both Networks keep a ledger.
vi.hoisted(() => vi.stubEnv("NETWORK_PREPROD_ENABLED", "true"));

const url = process.env.DATABASE_URL;
const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  url?.startsWith("postgres");
const db =
  enabled && url
    ? createPrismaClient(url, {
        schema: testSchemaNames().DATABASE_SCHEMA_SHARED,
      })
    : null;
afterAll(async () => {
  await db?.$disconnect();
});

const AT = "2026-01-01T00:00:00";

describe.skipIf(!enabled)("account deletion and the ledger", () => {
  it.each(networksThatAreOn())(
    "keeps the organization's ledger on %s and deletes the personal one",
    async (network) => {
      if (!db) throw new Error("no database");
      const member = randomUUID();
      const organizationId = randomUUID();
      await db.user.create({
        data: {
          id: member,
          name: "Ada",
          email: `${member}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      await db.organization.create({
        data: {
          id: organizationId,
          name: "Acme",
          slug: organizationId,
          createdAt: new Date(),
          members: { create: { userId: member, role: "member" } },
        },
      });

      const transaction = async (
        amount: number,
        owner: { organizationId: string | null },
      ) => {
        const id = randomUUID();
        await insertRow(db, netTable(network, "Transaction"), {
          id,
          updatedAt: AT,
          amount,
          userId: member,
          ...owner,
        });
        return id;
      };
      const bucket = async (
        sourceTransactionId: string,
        owner: { userId?: string; organizationId?: string },
      ) => {
        const id = randomUUID();
        await insertRow(db, netTable(network, "credit_bucket"), {
          id,
          updatedAt: AT,
          amount: 100,
          referenceId: id,
          referenceType: "STRIPE_TOPUP",
          sourceTransactionId,
          ...owner,
        });
        return id;
      };
      const spend = async (bucketId: string, transactionId: string) => {
        await insertRow(db, netTable(network, "credit_consumption"), {
          id: randomUUID(),
          amount: 60,
          bucketId,
          transactionId,
        });
      };

      // The organization's top-up carries the member who bought it.
      const topUp = await transaction(100, { organizationId });
      const pool = await bucket(topUp, { organizationId });
      const debit = await transaction(-60, { organizationId });
      await spend(pool, debit);
      const personalTopUp = await transaction(100, { organizationId: null });
      const personal = await bucket(personalTopUp, { userId: member });
      const personalDebit = await transaction(-60, { organizationId: null });
      await spend(personal, personalDebit);
      const claim = randomUUID();
      await insertRow(db, netTable(network, "task_payment_claim"), {
        id: claim,
        updatedAt: AT,
        network: "Preprod",
        blockchainIdentifier: claim,
        purchasePayload: {},
        status: "PURCHASED",
        transactionId: debit,
        disputeRequestedById: member,
        disputeReason: "Ada's words",
      });

      const client = createNetworkScope(network).networkDb;
      const ledger = async () => ({
        pool: await client.creditBucket.findUniqueOrThrow({
          where: { id: pool },
          select: { amount: true, consumedCents: true },
        }),
        transactions: await client.transaction.findMany({
          where: { id: { in: [topUp, debit, personalTopUp, personalDebit] } },
          orderBy: { amount: "asc" },
          select: { id: true, userId: true, organizationId: true },
        }),
        consumptions: await client.creditConsumption.findMany({
          where: { bucketId: { in: [pool, personal] } },
          select: { transactionId: true, amount: true },
        }),
      });

      const before = await ledger();
      expect(before.pool).toEqual({ amount: 100n, consumedCents: 60n });
      expect(before.transactions).toHaveLength(4);

      await prepareTasksForUserDeletion(member, db);

      const after = await ledger();
      expect(after.pool).toEqual(before.pool);
      expect(after.transactions).toEqual([
        { id: debit, userId: null, organizationId },
        { id: topUp, userId: null, organizationId },
      ]);
      expect(after.consumptions).toEqual([
        { transactionId: debit, amount: 60n },
      ]);
      await expect(
        client.taskPaymentClaim.findUnique({
          where: { id: claim },
          select: { disputeRequestedById: true, disputeReason: true },
        }),
      ).resolves.toEqual({ disputeRequestedById: null, disputeReason: null });

      // Only a Network that charges credits gives any back.
      if (network !== "mainnet") return;
      const scope = createNetworkScope("mainnet");
      const refundId = await scope.netTransactionOnce(
        async (tx) =>
          refund({
            scope,
            tx,
            charge: await tx.transaction.findUniqueOrThrow({
              where: { id: debit },
              include: COMPENSATED_SPEND_CONSUMPTIONS_SELECT,
            }),
            referenceId: claim,
          }),
        { timeout: 5_000 },
      );
      await expect(
        client.transaction.findUnique({
          where: { id: refundId ?? "" },
          select: {
            amount: true,
            userId: true,
            organizationId: true,
            sourceCreditBucket: {
              select: { amount: true, userId: true, organizationId: true },
            },
          },
        }),
      ).resolves.toEqual({
        amount: 60n,
        userId: null,
        organizationId,
        sourceCreditBucket: { amount: 60n, userId: null, organizationId },
      });
    },
  );
});
