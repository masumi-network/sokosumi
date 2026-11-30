/**
 * A statement that fails inside a Task payment's transaction, on a real
 * PostgreSQL through Core's `/v1` with a real Coworker key, on both layouts.
 *
 * After each statement of the payment's transaction (the debit, the event,
 * the Task and the claim) and then after each statement of the claim's refund
 * after the node's refusal, PostgreSQL itself runs a failing statement on the
 * same connection: the transaction is aborted, as by any database failure at
 * that point. The payment writes nothing and calls no node; the refund leaves
 * nothing behind, and its claim stays pending for review, from where an
 * operator's refund still gives the credits back. The file runs unchanged on
 * `origin/main`'s code; `FAULT_OUTCOME_DIR` keeps each run's answers.
 *
 * On the split layout only: a reference already claimed meets the raw claim
 * insert's `ON CONFLICT DO NOTHING`, which fails no statement, so earlier and
 * later writes of the same transaction still commit.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… [DATABASE_SCHEMA_*=… SPLIT_LAYOUT_RUN=must-pass] pnpm --filter core test src/routes/v1/tasks/[id]/events/post-payment-faults.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { err } from "neverthrow";
import type { Pool, PoolClient } from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { onSplitLayout } from "@/test/split-layout";

// Before any import reads the environment: a Mainnet deployment.
vi.hoisted(() => {
  vi.stubEnv("NETWORK", "Mainnet");
});

/** Which transaction a failing statement follows, and after which statement. */
type Target = "payment" | "refund";
const outside = vi.hoisted(() => ({
  background: [] as Promise<unknown>[],
  node: [] as string[],
  create: "permanent" as "permanent" | "ambiguous",
  /** Statements per transaction kind of the last run without a fault. */
  counted: { payment: 0, refund: 0 } as Record<Target, number>,
  fault: null as null | { target: Target; after: number; done: boolean },
}));
vi.mock("@vercel/functions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vercel/functions")>();
  return {
    ...actual,
    waitUntil: (promise: Promise<unknown>) => {
      outside.background.push(promise);
    },
    attachDatabasePool: (pool: Pool) => {
      pool.on("connect", (client: PoolClient) => {
        const run = client.query.bind(client) as (
          ...args: unknown[]
        ) => Promise<unknown>;
        // The transaction this connection is in: its kind, decided by its
        // first statement, and how many of its statements ran.
        let open: { kind: Target | null; statements: number } | null = null;
        (client as { query: unknown }).query = async (...args: unknown[]) => {
          const [first] = args;
          const text =
            typeof first === "string"
              ? first
              : ((first as { text?: string } | undefined)?.text ?? "");
          const result = await run(...args);
          if (text === "BEGIN") {
            open = { kind: null, statements: 0 };
            return result;
          }
          if (!open) return result;
          if (text === "COMMIT" || text === "ROLLBACK") {
            if (open.kind) outside.counted[open.kind] = open.statements;
            open = null;
            return result;
          }
          open.statements += 1;
          if (open.statements === 1) {
            // The route's payment is its one Serializable transaction; the
            // refund's first statement takes the claim.
            open.kind =
              text === "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE"
                ? "payment"
                : /^UPDATE .*task_payment_claim/s.test(text)
                  ? "refund"
                  : null;
          }
          const fault = outside.fault;
          if (
            fault &&
            !fault.done &&
            fault.target === open.kind &&
            fault.after === open.statements
          ) {
            fault.done = true;
            // PostgreSQL fails it: 22012, and the transaction is aborted.
            await run("SELECT 1 / 0");
          }
          return result;
        };
      });
      actual.attachDatabasePool(pool);
    },
  };
});
vi.mock("@/clients/masumi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/masumi")>()),
  masumiClients: (network: string) => ({
    payment: {
      createPurchaseFromMasumiTaskPayment: async () => {
        outside.node.push(`${network} create`);
        return err({
          kind: outside.create,
          message: `the node says ${outside.create}`,
        });
      },
      resolveMasumiTaskPaymentPurchase: async () => {
        outside.node.push(`${network} resolve`);
        return err({ kind: "ambiguous", message: "the node says ambiguous" });
      },
    },
  }),
}));
vi.mock("@/helpers/billing-notification-email", () => ({
  sendBillingNotificationEmail: vi.fn(async () => undefined),
}));
vi.mock("@/helpers/notification-publish-queue", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/helpers/notification-publish-queue")
  >()),
  scheduleNotificationPublish: vi.fn(),
}));
vi.mock("@/helpers/notification-email-dispatch", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/helpers/notification-email-dispatch")
  >()),
  dispatchNotificationEmail: vi.fn(async () => undefined),
}));
vi.mock("@/lib/ably/publish", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ably/publish")>()),
  publishTaskEventData: vi.fn(),
}));
vi.mock("@/helpers/calendar-invalidation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/calendar-invalidation")>()),
  deliverCalendarInvalidationsNow: vi.fn(),
}));
vi.mock("@/helpers/task-notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/task-notifications")>()),
  notifyTaskParticipantsAdded: vi.fn(),
  notifyTaskStatusEvent: vi.fn(),
}));

import { workspaceRepository } from "@sokosumi/database/repositories";
import { convertCreditsToCents } from "@sokosumi/utils";

import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import * as claims from "@/services/task-payment-claim.service";
import { expectCoreLog } from "@/test/core-log";
import {
  createCoreApp,
  createCoworkerKey,
  createOAuthToken,
  createPasswordUser,
  ORIGIN,
} from "@/test-fixtures/core-session";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

const SETUP_TIMEOUT = 60_000;
/** One case runs the payment once per statement of its transaction. */
const CASE_TIMEOUT = 240_000;
const DAY = 86_400_000;
const credits = (value: number) => convertCreditsToCents(value);
const mainnet = () => createNetworkScope("mainnet").networkDb;

const made = {
  userIds: [] as string[],
  organizationIds: [] as string[],
  workspaceIds: [] as string[],
  projectIds: [] as string[],
  taskIds: [] as string[],
  vendorIds: [] as string[],
  oauthClientIds: [] as string[],
};
const removals: (() => Promise<unknown>)[] = [];
const outcomes: Record<string, unknown> = {};
let app: ReturnType<typeof createCoreApp>;
let coworker: { id: string; token: string };
let admin: { token: string };
let unit: string;

const billedTo = () => ({
  OR: [
    { userId: { in: made.userIds } },
    { organizationId: { in: made.organizationIds } },
  ],
});

/** An Organization paying 0.25 Project credits (no Cuso) and 0.75 pool credits. */
async function payerTask() {
  const user = await createPasswordUser("Payment fault member");
  made.userIds.push(user.id);
  const organizationId = `payment-fault-${randomUUID()}`;
  await prisma.organization.create({
    data: {
      id: organizationId,
      name: "Payment fault fixture",
      slug: organizationId,
      members: {
        create: { userId: user.id, role: "member", seatAssignedAt: new Date() },
      },
    },
  });
  made.organizationIds.push(organizationId);
  const workspace = await workspaceRepository.upsertOrganizationWorkspace({
    organizationId,
    tx: prisma,
  });
  made.workspaceIds.push(workspace.id);
  const project = await prisma.project.create({
    data: { workspaceId: workspace.id, name: "Payment fault Project" },
    select: { id: true },
  });
  made.projectIds.push(project.id);
  for (const [cents, projectId] of [
    [credits(0.75), undefined],
    [credits(0.25), project.id],
  ] as const) {
    await mainnet().transaction.create({
      data: {
        amount: cents,
        organizationId,
        sourceCreditBucket: {
          create: {
            amount: cents,
            organizationId,
            expiresAt: new Date(Date.now() + 30 * DAY),
            ...(projectId && { projectId }),
          },
        },
      },
    });
  }
  const task = await prisma.task.create({
    data: {
      ownerId: user.id,
      creatorUserId: user.id,
      organizationId,
      workspaceId: workspace.id,
      projectId: project.id,
      assigneeId: coworker.id,
      name: "Payment fault fixture",
      status: "RUNNING",
    },
  });
  made.taskIds.push(task.id);
  return { organizationId, taskId: task.id };
}

async function settle() {
  while (outside.background.length > 0) {
    await Promise.allSettled(outside.background.splice(0));
  }
}

async function pay(taskId: string, blockchainIdentifier?: string) {
  const response = await app.request(`${ORIGIN}/v1/tasks/${taskId}/events`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      authorization: `Bearer ${coworker.token}`,
    },
    body: JSON.stringify({
      masumiPayment: {
        blockchainIdentifier:
          blockchainIdentifier ?? randomBytes(20).toString("hex"),
        identifierFromPurchaser: "aabbccddeeff00112233",
        agentIdentifier:
          "7e8bdaf2b2b919a3a4b94002cafb50086c0c845fe535d07a77ab7f7773756d6d617279426f74",
        sellerVkey: "0bde475ace6b116298363b268309fa62172f7208625a9a83eeaffdbd",
        submitResultTime: "1775681853000",
        payByTime: "1775737949000",
        unlockTime: "1775763149000",
        externalDisputeUnlockTime: "1775784749000",
        inputHash:
          "3b2d456a720bf5b3e2cc2cebaea9f9a937cd8b4d64267da3271bca937cb56af1",
        Amounts: [{ amount: "1", unit }],
      },
    }),
  });
  await response.text();
  await settle();
  return response.status;
}

/** Every money row of the Organization, its Task's events and status, and its claims. */
async function rows(organizationId: string, taskId: string) {
  const db = mainnet();
  const transactions = await db.transaction.findMany({
    where: { organizationId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, amount: true },
  });
  return {
    transactions: transactions.map((row) => String(row.amount)),
    buckets: (
      await db.creditBucket.findMany({
        where: { organizationId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { amount: true, projectId: true, referenceType: true },
      })
    ).map((row) => ({
      amount: String(row.amount),
      project: row.projectId !== null,
      referenceType: row.referenceType,
    })),
    consumptions: (
      await db.creditConsumption.findMany({
        where: { transaction: { organizationId } },
        select: { amount: true },
      })
    )
      .map((row) => String(row.amount))
      .sort(),
    claims: await db.taskPaymentClaim.findMany({
      where: { transaction: { organizationId } },
      select: {
        status: true,
        attemptCount: true,
        refundTransactionId: true,
        processingToken: true,
      },
    }),
    reviewRequired: await db.taskPaymentClaim.count({
      where: {
        transaction: { organizationId },
        reviewRequiredAt: { not: null },
      },
    }),
    events: await prisma.taskEvent.count({ where: { taskId } }),
    task: (
      await prisma.task.findUniqueOrThrow({
        where: { id: taskId },
        select: { status: true },
      })
    ).status,
  };
}

describe.skipIf(!enabled)(
  "a statement that fails inside a Task payment's transactions",
  () => {
    beforeAll(async () => {
      app = createCoreApp();
      const key = await createCoworkerKey();
      made.vendorIds.push(key.vendorId);
      const row = await prisma.coworker.findFirstOrThrow({
        where: { vendorId: key.vendorId },
      });
      await prisma.coworker.update({
        where: { id: row.id },
        data: { capabilities: ["tasks"], isWhitelisted: true },
      });
      coworker = { id: row.id, token: key.token };
      const operatorUser = await createPasswordUser("Fault operator", "admin");
      made.userIds.push(operatorUser.id);
      const oauth = await createOAuthToken(operatorUser.id);
      made.oauthClientIds.push(oauth.clientId);
      admin = { token: oauth.token };
      unit = randomBytes(30).toString("hex");
      const id = randomUUID();
      const write = (remove: boolean) =>
        createNetworkScope("mainnet").netTransaction(async (tx) => {
          // shortcut: the unit trigger calls `public.canonical_credit_cost_unit`,
          // which the split layout moved to `shared`; drop this line with ticket 19.
          await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
          if (remove) await tx.creditCost.deleteMany({ where: { id } });
          else
            await tx.creditCost.create({
              data: { id, unit, centsPerUnit: credits(1) },
            });
        }, "Fixture conflict");
      removals.push(() => write(true));
      await write(false);
    }, SETUP_TIMEOUT);

    beforeEach(() => {
      outside.fault = null;
      outside.create = "permanent";
      outside.node.length = 0;
    });

    afterAll(async () => {
      const dir = process.env.FAULT_OUTCOME_DIR;
      if (dir) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          `${dir}/${onSplitLayout ? "split" : "today"}.json`,
          `${JSON.stringify(outcomes, null, 2)}\n`,
        );
      }
      const db = mainnet();
      const claimIds = (
        await db.taskPaymentClaim.findMany({
          where: { transaction: billedTo() },
          select: { id: true },
        })
      ).map((claim) => claim.id);
      await db.taskPaymentClaimAction.deleteMany({
        where: { claimId: { in: claimIds } },
      });
      await db.taskPaymentClaim.deleteMany({ where: { id: { in: claimIds } } });
      await prisma.task.deleteMany({ where: { id: { in: made.taskIds } } });
      await db.creditConsumption.deleteMany({
        where: { transaction: billedTo() },
      });
      await db.creditBucket.deleteMany({ where: billedTo() });
      await db.transaction.deleteMany({ where: billedTo() });
      for (const remove of removals.reverse()) await remove();
      await prisma.project.deleteMany({
        where: { id: { in: made.projectIds } },
      });
      await prisma.workspace.deleteMany({
        where: { id: { in: made.workspaceIds } },
      });
      await prisma.organization.deleteMany({
        where: { id: { in: made.organizationIds } },
      });
      await prisma.oauthAccessToken.deleteMany({
        where: { clientId: { in: made.oauthClientIds } },
      });
      await prisma.oauthConsent.deleteMany({
        where: { clientId: { in: made.oauthClientIds } },
      });
      await prisma.oauthClient.deleteMany({
        where: { clientId: { in: made.oauthClientIds } },
      });
      await prisma.user.deleteMany({ where: { id: { in: made.userIds } } });
      await prisma.coworker.deleteMany({
        where: { vendorId: { in: made.vendorIds } },
      });
      await prisma.vendor.deleteMany({
        where: { id: { in: made.vendorIds } },
      });
    }, SETUP_TIMEOUT);

    it(
      "writes nothing and calls no node when the payment's transaction fails after any of its statements",
      async () => {
        // A run without a fault counts the transaction's statements.
        const clean = await payerTask();
        expect(await pay(clean.taskId)).toBe(201);
        const statements = outside.counted.payment;
        expect(statements).toBeGreaterThan(5);
        const answers: unknown[] = [];
        for (let after = 1; after <= statements; after += 1) {
          const { organizationId, taskId } = await payerTask();
          const before = await rows(organizationId, taskId);
          outside.node.length = 0;
          outside.fault = { target: "payment", after, done: false };
          const status = await pay(taskId);
          const after_ = await rows(organizationId, taskId);
          answers.push({ after, status, node: [...outside.node] });
          expect(outside.fault.done, `statement ${after}`).toBe(true);
          // Refused: what the route answers for that failure, as on `origin/main`.
          expect(status, `statement ${after}`).toBeGreaterThanOrEqual(400);
          expect(after_, `statement ${after}`).toEqual(before);
          expect(outside.node, `statement ${after}`).toEqual([]);
        }
        outcomes.payment = { statements, answers };
      },
      CASE_TIMEOUT,
    );

    it(
      "leaves nothing of the refund and keeps the claim recoverable when the refund's transaction fails after any of its statements",
      async () => {
        const clean = await payerTask();
        expect(await pay(clean.taskId)).toBe(201);
        const refunded = await rows(clean.organizationId, clean.taskId);
        expect(refunded.claims).toMatchObject([{ status: "REFUNDED" }]);
        const statements = outside.counted.refund;
        expect(statements).toBeGreaterThan(5);
        const answers: unknown[] = [];
        for (let after = 1; after <= statements; after += 1) {
          const { organizationId, taskId } = await payerTask();
          outside.fault = { target: "refund", after, done: false };
          expect(await pay(taskId)).toBe(201);
          const failed = await rows(organizationId, taskId);
          expect(outside.fault.done, `statement ${after}`).toBe(true);
          // Only the payment's rows: the debit and its consumptions, no refund.
          expect(failed.transactions, `statement ${after}`).toEqual([
            String(credits(0.75)),
            String(credits(0.25)),
            String(-credits(1)),
          ]);
          expect(failed.consumptions).toEqual(
            [String(credits(0.25)), String(credits(0.75))].sort(),
          );
          expect(failed.claims, `statement ${after}`).toEqual([
            {
              status: "PENDING",
              attemptCount: 1,
              refundTransactionId: null,
              processingToken: null,
            },
          ]);
          expect(failed.reviewRequired).toBe(1);
          // Recoverable: an operator's refund gives the credits back.
          const [claim] = await mainnet().taskPaymentClaim.findMany({
            where: { transaction: { organizationId } },
            select: { id: true },
          });
          const response = await app.request(
            `${ORIGIN}/v1/admin/task-payment-claims/${claim?.id}/refund`,
            {
              method: "POST",
              headers: {
                origin: ORIGIN,
                "content-type": "application/json",
                authorization: `Bearer ${admin.token}`,
              },
              body: JSON.stringify({ reason: "after a failed refund" }),
            },
          );
          const recovered = await rows(organizationId, taskId);
          answers.push({
            after,
            failed: failed.claims,
            operator: response.status,
          });
          expect(response.status, `statement ${after}`).toBe(200);
          expect(recovered.claims).toMatchObject([{ status: "REFUNDED" }]);
          expect(recovered.transactions).toEqual(refunded.transactions);
        }
        outcomes.refund = { statements, answers };
        // The worker reports each failed refund once and parks its claim.
        expectCoreLog("error", "", statements);
      },
      CASE_TIMEOUT,
    );

    it.runIf(onSplitLayout)(
      "commits a transaction's earlier and later writes around a reference that is already claimed",
      async () => {
        const { organizationId, taskId } = await payerTask();
        const reference = randomBytes(20).toString("hex");
        outside.create = "ambiguous";
        expectCoreLog("warn", "Scheduled a retry of a Masumi task purchase");
        expect(await pay(taskId, reference)).toBe(201);
        const [claim] = await mainnet().taskPaymentClaim.findMany({
          where: { transaction: { organizationId } },
          select: { id: true, transactionId: true, taskEventId: true },
        });
        if (!claim) throw new Error("claim missing");
        const scope = createNetworkScope("mainnet");
        const marker = { earlier: randomUUID(), later: randomUUID() };
        const answer = await prisma.$transaction(async (tx) => {
          await tx.project.create({
            data: {
              id: marker.earlier,
              workspaceId: made.workspaceIds.at(-1) ?? "",
              name: "earlier write",
            },
          });
          const refused = await claims
            .createTaskPaymentClaim({
              scope,
              deploymentNetwork: "Mainnet",
              blockchainIdentifier: reference,
              purchasePayload: {
                blockchainIdentifier: reference,
                agentIdentifier: "agent",
                sellerVkey: "vkey",
                submitResultTime: "1",
                payByTime: "1",
                unlockTime: "1",
                externalDisputeUnlockTime: "1",
                inputHash: "hash",
                Amounts: [],
                identifierFromPurchaser: "purchaser",
              },
              taskEventId: claim.taskEventId ?? "",
              transactionId: claim.transactionId,
              tx,
            })
            .then(
              () => "claimed",
              (error: Error & { status?: number }) =>
                `${error.status} ${error.message}`,
            );
          await tx.project.create({
            data: {
              id: marker.later,
              workspaceId: made.workspaceIds.at(-1) ?? "",
              name: "later write",
            },
          });
          return refused;
        });
        made.projectIds.push(marker.earlier, marker.later);
        expect(answer).toBe(
          "409 A task payment with this blockchainIdentifier already exists",
        );
        expect(
          await prisma.project.count({
            where: { id: { in: [marker.earlier, marker.later] } },
          }),
        ).toBe(2);
        expect(
          await mainnet().taskPaymentClaim.count({
            where: { blockchainIdentifier: reference },
          }),
        ).toBe(1);
      },
      CASE_TIMEOUT,
    );
  },
);
