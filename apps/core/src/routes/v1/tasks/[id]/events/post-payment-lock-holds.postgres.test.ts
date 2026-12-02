/**
 * A Task payment behind a row another session holds, on a real PostgreSQL
 * through Core's `/v1` with a real Coworker key, on both layouts: the payer's
 * credit buckets, the Task row, and (for a Cardano payment) the claim's
 * unique key. The other session takes the lock, the payment is sent, and once
 * PostgreSQL reports the payment's backend waiting for that session the lock
 * is held 6.25 seconds more and then released. Recorded per case: the answer,
 * how long the payment waited, and the rows it left. The payment's
 * transaction has Prisma's five-second limit, as on `origin/main`.
 *
 * Opt-in: a held lock blocks other test workers (RUN_HIRE_LOCK_HOLD=true).
 * The original measurements on `origin/main` yielded 500 after expiry.
 * `LOCK_HOLD_OUTCOME_DIR` keeps each run's answers, including the status.
 * RUN_HIRE_LOCK_HOLD=true RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… [DATABASE_SCHEMA_*=… SPLIT_LAYOUT_RUN=must-pass] pnpm --filter core test src/routes/v1/tasks/[id]/events/post-payment-lock-holds.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { ok } from "neverthrow";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { onSplitLayout, testSchemaNames } from "@/test/split-layout";

// Before any import reads the environment: a Mainnet deployment.
vi.hoisted(() => {
  vi.stubEnv("NETWORK", "Mainnet");
});

const outside = vi.hoisted(() => ({
  background: [] as Promise<unknown>[],
  node: [] as string[],
}));
vi.mock("@vercel/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/functions")>()),
  waitUntil: (promise: Promise<unknown>) => {
    outside.background.push(promise);
  },
}));
vi.mock("@/clients/masumi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/masumi")>()),
  masumiClients: (network: string) => ({
    payment: {
      createPurchaseFromMasumiTaskPayment: async () => {
        outside.node.push(network);
        return ok({ id: `purchase-${network}` });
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

import { convertCreditsToCents } from "@sokosumi/utils";

import { createPersonalWorkspace } from "@/helpers/personal-workspace";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { expectCoreLog } from "@/test/core-log";
import {
  createCoreApp,
  createCoworkerKey,
  createPasswordUser,
  ORIGIN,
} from "@/test-fixtures/core-session";

const enabled =
  process.env.RUN_HIRE_LOCK_HOLD === "true" &&
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

const HOLD_MS = 6_250;
const SETUP_TIMEOUT = 60_000;
const CASE_TIMEOUT = 60_000;
const mainnet = () => createNetworkScope("mainnet").networkDb;

const made = {
  userIds: [] as string[],
  taskIds: [] as string[],
  vendorIds: [] as string[],
};
const removals: (() => Promise<unknown>)[] = [];
const outcomes: Record<string, unknown> = {};
let app: ReturnType<typeof createCoreApp>;
let coworker: { id: string; token: string };
let unit: string;

async function payerTask() {
  const user = await createPasswordUser("Lock hold payer");
  made.userIds.push(user.id);
  const workspace = await createPersonalWorkspace(user.id);
  await mainnet().creditBucket.deleteMany({ where: { userId: user.id } });
  await mainnet().transaction.deleteMany({ where: { userId: user.id } });
  const cents = convertCreditsToCents(10);
  await mainnet().transaction.create({
    data: {
      amount: cents,
      userId: user.id,
      sourceCreditBucket: {
        create: {
          amount: cents,
          userId: user.id,
          expiresAt: new Date(Date.now() + 86_400_000),
        },
      },
    },
  });
  const task = await prisma.task.create({
    data: {
      ownerId: user.id,
      creatorUserId: user.id,
      workspaceId: workspace.id,
      assigneeId: coworker.id,
      name: "Lock hold fixture",
      status: "RUNNING",
    },
  });
  made.taskIds.push(task.id);
  return { userId: user.id, taskId: task.id };
}

function body(kind: "cardano" | "credits", reference: string) {
  if (kind === "credits") return { credits: 1 };
  return {
    masumiPayment: {
      blockchainIdentifier: reference,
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
  };
}

/** Waits until PostgreSQL reports a session waiting for `holder`; how long it took. */
async function waiterOn(watch: Client, holder: number) {
  const started = Date.now();
  for (let tries = 0; tries < 200; tries += 1) {
    const { rows } = await watch.query(
      `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND $1::int = ANY(pg_blocking_pids(pid))`,
      [holder],
    );
    if ((rows[0] as { n: number }).n > 0) return Date.now() - started;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return null;
}

async function money(userId: string, taskId: string) {
  const db = mainnet();
  return {
    debits: (
      await db.transaction.findMany({
        where: { userId, amount: { lt: 0 } },
        select: { amount: true },
      })
    ).map((row) => String(row.amount)),
    consumptions: await db.creditConsumption.count({
      where: { transaction: { userId } },
    }),
    claims: (
      await db.taskPaymentClaim.findMany({
        where: { transaction: { userId } },
        select: { status: true },
      })
    ).map((row) => row.status),
    events: await prisma.taskEvent.count({ where: { taskId } }),
    task: (
      await prisma.task.findUniqueOrThrow({
        where: { id: taskId },
        select: { status: true },
      })
    ).status,
  };
}

describe.runIf(enabled)("a Task payment behind a held row", () => {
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
            data: { id, unit, centsPerUnit: convertCreditsToCents(1) },
          });
      }, "Fixture conflict");
    removals.push(() => write(true));
    await write(false);
  }, SETUP_TIMEOUT);

  afterAll(async () => {
    const dir = process.env.LOCK_HOLD_OUTCOME_DIR;
    if (dir) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        `${dir}/${onSplitLayout ? "split" : "today"}.json`,
        `${JSON.stringify(outcomes, null, 2)}\n`,
      );
    }
    const db = mainnet();
    await db.taskPaymentClaim.deleteMany({
      where: { transaction: { userId: { in: made.userIds } } },
    });
    await prisma.task.deleteMany({ where: { id: { in: made.taskIds } } });
    await db.creditConsumption.deleteMany({
      where: { transaction: { userId: { in: made.userIds } } },
    });
    await db.creditBucket.deleteMany({
      where: { userId: { in: made.userIds } },
    });
    await db.transaction.deleteMany({
      where: { userId: { in: made.userIds } },
    });
    for (const remove of removals.reverse()) await remove();
    await prisma.workspace.deleteMany({
      where: { userId: { in: made.userIds } },
    });
    await prisma.subscription.deleteMany({
      where: { referenceId: { in: made.userIds } },
    });
    await prisma.user.deleteMany({ where: { id: { in: made.userIds } } });
    await prisma.coworker.deleteMany({
      where: { vendorId: { in: made.vendorIds } },
    });
    await prisma.vendor.deleteMany({ where: { id: { in: made.vendorIds } } });
  }, SETUP_TIMEOUT);

  it.each([
    ["cardano", "the payer's buckets"],
    ["cardano", "the Task row"],
    ["cardano", "the claim's key"],
    ["credits", "the payer's buckets"],
    ["credits", "the Task row"],
  ] as const)(
    "%s payment behind %s held 6.25 s after PostgreSQL reports the wait",
    async (kind, target) => {
      // Prisma's transaction limit (P2028) is recorded in Core's warning logs.
      expectCoreLog("warn", "Serializable database transaction expired");
      const { userId, taskId } = await payerTask();
      const reference = randomBytes(20).toString("hex");
      const names = testSchemaNames();
      const net = names.DATABASE_SCHEMA_MAINNET;
      const shared = names.DATABASE_SCHEMA_SHARED;
      const holder = new Client({ connectionString: process.env.DATABASE_URL });
      const watch = new Client({ connectionString: process.env.DATABASE_URL });
      await holder.connect();
      await watch.connect();
      try {
        const {
          rows: [self],
        } = await holder.query("SELECT pg_backend_pid() AS pid");
        await holder.query("BEGIN");
        if (target === "the payer's buckets")
          await holder.query(
            `SELECT id FROM "${net}"."credit_bucket" WHERE "userId" = $1 FOR UPDATE`,
            [userId],
          );
        else if (target === "the Task row")
          await holder.query(
            `SELECT id FROM "${shared}"."task" WHERE id = $1 FOR UPDATE`,
            [taskId],
          );
        else {
          // An uncommitted claim of the same reference: its unique key.
          const debit = randomUUID();
          await holder.query(
            `INSERT INTO "${net}"."Transaction" (id, "updatedAt", amount, "userId") VALUES ($1, now(), -1, $2)`,
            [debit, userId],
          );
          await holder.query(
            `INSERT INTO "${net}"."task_payment_claim" (id, "updatedAt", network, "blockchainIdentifier", "purchasePayload", "transactionId") VALUES ($1, now(), 'Mainnet', $2, '{}'::jsonb, $3)`,
            [randomUUID(), reference, debit],
          );
        }
        const before = await money(userId, taskId);
        outside.node.length = 0;
        const sent = Date.now();
        const answer = Promise.resolve(
          app.request(`${ORIGIN}/v1/tasks/${taskId}/events`, {
            method: "POST",
            headers: {
              origin: ORIGIN,
              "content-type": "application/json",
              authorization: `Bearer ${coworker.token}`,
            },
            body: JSON.stringify(body(kind, reference)),
          }),
        ).then(async (response: Response) => ({
          status: response.status,
          body: (await response.json()) as { message?: string; kind?: string },
          at: Date.now(),
        }));
        const waitedAfter = await waiterOn(watch, self.pid as number);
        let released = false;
        if (waitedAfter !== null)
          await new Promise((resolve) => setTimeout(resolve, HOLD_MS));
        await holder.query("ROLLBACK");
        released = true;
        const { status, body: answered, at } = await answer;
        while (outside.background.length > 0) {
          await Promise.allSettled(outside.background.splice(0));
        }
        const after = await money(userId, taskId);
        const observed = {
          waited: waitedAfter !== null,
          status,
          kind: answered.kind,
          message: answered.message,
          // Whole seconds from sending to the answer: the hold is 6.25 s.
          answeredAfterSeconds: Math.floor((at - sent) / 1_000),
          released,
          rows: after,
          unchanged: JSON.stringify(after) === JSON.stringify(before),
          node: [...outside.node],
        };
        outcomes[`${kind}, ${target}`] = observed;
        // The payment waits for the row past its transaction's five seconds,
        // answers with a retryable conflict and leaves nothing behind.
        expect(observed).toMatchObject({
          waited: true,
          status: 409,
          kind: "concurrency_conflict",
          unchanged: true,
          node: [],
        });
      } finally {
        await holder.end();
        await watch.end();
      }
    },
    CASE_TIMEOUT,
  );
});
