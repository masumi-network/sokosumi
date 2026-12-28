/**
 * A Task payment and its refund against a concurrent account deletion, and
 * two Tasks spending one single-credit wallet at once, on a real PostgreSQL
 * through Core's `/v1` with a real Coworker key, on both layouts.
 *
 * The first party is held inside its own transaction, after its writes and
 * before its commit; the second is started, PostgreSQL is asked whether any
 * session waits for a lock, and then the first is released. Both orders. The
 * deletion is ticket 26's `prepareTasksForUserDeletion`. Asserted per case:
 * whether the first was reached and the second waited on the first's own
 * backend, both outcomes, and the rows left, as `origin/main`'s code answers
 * on today's layout. The file runs unchanged on that code;
 * `RACE_OUTCOME_DIR` keeps each run's answers for the comparison.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… [DATABASE_SCHEMA_*=… SPLIT_LAYOUT_RUN=must-pass] pnpm --filter core test src/routes/v1/tasks/[id]/events/post-payment-races.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { err, ok } from "neverthrow";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { onSplitLayout } from "@/test/split-layout";

// Before any import reads the environment: a Mainnet deployment.
vi.hoisted(() => {
  vi.stubEnv("NETWORK", "Mainnet");
});

interface Gate {
  /** Called with the held transaction's backend pid. */
  reached: (pid: number) => void;
  release: Promise<void>;
}
const outside = vi.hoisted(() => ({
  background: [] as Promise<unknown>[],
  node: [] as string[],
  create: "ok" as "ok" | "ambiguous",
  /** Task ids whose event write waits here, inside its transaction. */
  payments: new Map<string, Gate>(),
  /** The next claim refund waits here, after its writes, before its commit. */
  refund: null as Gate | null,
  /** The claim worker's purchase waits here, the claim acquired and PENDING. */
  purchase: null as Promise<void> | null,
  /** The next keyed request waits here, after its first lookup found nothing. */
  lookup: null as { reached: () => void; release: Promise<void> } | null,
  /** The deletion's claim checks wait here, inside its transaction. */
  claimCheck: null as Promise<void> | null,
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
        outside.node.push(`${network} create`);
        await outside.purchase;
        return outside.create === "ok"
          ? ok({ id: `purchase-${randomUUID()}` })
          : err({ kind: "ambiguous", message: "the node says ambiguous" });
      },
      resolveMasumiTaskPaymentPurchase: async () => {
        outside.node.push(`${network} resolve`);
        return err({ kind: "ambiguous", message: "the node says ambiguous" });
      },
    },
  }),
}));
vi.mock("@/services/task-event-idempotency.service", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/services/task-event-idempotency.service")
    >();
  return {
    ...actual,
    findRepeatedTaskEvent: (async (...args) => {
      const found = await actual.findRepeatedTaskEvent(...args);
      const held = outside.lookup;
      if (held) {
        outside.lookup = null;
        held.reached();
        await held.release;
      }
      return found;
    }) satisfies typeof actual.findRepeatedTaskEvent,
  };
});
// A third party's payment is checked against the catalog and the node's
// registry before the transaction; `masumi-task-payment.test.ts` covers that.
vi.mock("@/lib/agent-catalog/masumi-task-payment", () => ({
  verifyMasumiTaskPaymentCatalog: async () => ({
    agentId: null,
    agentName: "Payment race agent",
    sellerVkey: "0bde475ace6b116298363b268309fa62172f7208625a9a83eeaffdbd",
  }),
}));
/** The backend of a transaction, so a waiter can be tied to it. */
async function backend(tx: {
  $queryRaw: <T = unknown>(query: TemplateStringsArray) => Promise<T>;
}) {
  const [row] = await tx.$queryRaw<
    { pid: number }[]
  >`SELECT pg_backend_pid() AS pid`;
  if (!row) throw new Error("no backend pid");
  return row.pid;
}
// The last step inside the event's transaction, after the debit, the event
// and the claim.
vi.mock(
  "@/routes/v1/tasks/[id]/events/map-created-event",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/routes/v1/tasks/[id]/events/map-created-event")
      >();
    return {
      mapCreatedTaskEventForResponse: (async (...args) => {
        const [tx, eventId] = args;
        if (outside.payments.size > 0) {
          const { taskId } = await tx.taskEvent.findUniqueOrThrow({
            where: { id: eventId },
            select: { taskId: true },
          });
          const held = outside.payments.get(taskId);
          if (held) {
            outside.payments.delete(taskId);
            held.reached(await backend(tx));
            await held.release;
          }
        }
        return actual.mapCreatedTaskEventForResponse(...args);
      }) satisfies typeof actual.mapCreatedTaskEventForResponse,
    };
  },
);
// The refund's last call inside the claim's transaction.
vi.mock("@/lib/credits/refund", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/credits/refund")>();
  return {
    ...actual,
    refund: (async (...args: Parameters<typeof actual.refund>) => {
      const id = await actual.refund(...args);
      const held = outside.refund;
      if (held) {
        outside.refund = null;
        held.reached(await backend(args[0].tx));
        await held.release;
      }
      return id;
    }) as typeof actual.refund,
  };
});
// The deletion's first claim read, after it holds the payer's locks.
vi.mock("@/helpers/user-deletion-network", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/helpers/user-deletion-network")>();
  return {
    ...actual,
    findReviewRequiredClaim: (async (...args) => {
      await outside.claimCheck;
      return actual.findReviewRequiredClaim(...args);
    }) satisfies typeof actual.findReviewRequiredClaim,
  };
});
// A background write on the payer's row, which a held deletion locks; it
// touches no claim, charge or Task.
vi.mock("@/helpers/billing-notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/billing-notifications")>()),
  notifyLowBalanceAfterCharge: vi.fn(async () => undefined),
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
import { prepareTasksForUserDeletion } from "@/helpers/user-deletion-tasks";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import * as claims from "@/services/task-payment-claim.service";
import { takeCoreLogFailures } from "@/test/core-log";
import {
  createCoreApp,
  createCoworkerKey,
  createPasswordUser,
  ORIGIN,
} from "@/test-fixtures/core-session";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

const SETUP_TIMEOUT = 60_000;
const CASE_TIMEOUT = 60_000;
const mainnet = () => createNetworkScope("mainnet").networkDb;

const made = {
  userIds: [] as string[],
  taskIds: [] as string[],
  vendorIds: [] as string[],
};
const removals: (() => Promise<unknown>)[] = [];
const CREDIT = convertCreditsToCents(1);
/** A deleted payer's rows. */
const EMPTY = { user: 0, tasks: 0, events: [], transactions: [], claims: [] };
const outcomes: Record<string, unknown> = {};
let app: ReturnType<typeof createCoreApp>;
let coworker: { id: string; token: string };
let unit: string;

function gate() {
  let reached!: (pid: number) => void;
  let release!: () => void;
  const atGate = new Promise<number>((resolve) => {
    reached = resolve;
  });
  const entry: Gate = {
    reached,
    release: new Promise<void>((resolve) => {
      release = resolve;
    }),
  };
  return { entry, atGate, release };
}

const observe = (work: Promise<unknown>) =>
  work.then(
    (result) => ({ ok: true as const, result }),
    (error: Error & { code?: unknown; body?: { code?: unknown } }) => ({
      ok: false as const,
      code: error.body?.code ?? error.code ?? null,
      message: error.message.replace(
        /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
        "<id>",
      ),
    }),
  );

/** Whether PostgreSQL reports a session waiting for a lock that backend `holder` holds. */
async function someoneWaits(holder: number, done: () => boolean) {
  const watch = new Client({ connectionString: process.env.DATABASE_URL });
  await watch.connect();
  try {
    for (let tries = 0; tries < 60 && !done(); tries += 1) {
      const { rows } = await watch.query(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))`,
        [holder],
      );
      if ((rows[0] as { n: number }).n > 0) return true;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return false;
  } finally {
    await watch.end();
  }
}

/** A person with one Mainnet credit and `tasks` Tasks. */
async function payer(tasks: number) {
  const user = await createPasswordUser("Payment race payer");
  made.userIds.push(user.id);
  const workspace = await createPersonalWorkspace(user.id);
  await mainnet().creditBucket.deleteMany({ where: { userId: user.id } });
  await mainnet().transaction.deleteMany({ where: { userId: user.id } });
  const cents = convertCreditsToCents(1);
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
  const taskIds: string[] = [];
  for (let index = 0; index < tasks; index += 1) {
    const task = await prisma.task.create({
      data: {
        ownerId: user.id,
        creatorUserId: user.id,
        workspaceId: workspace.id,
        assigneeId: coworker.id,
        name: `Payment race fixture ${index}`,
        status: "RUNNING",
      },
    });
    made.taskIds.push(task.id);
    taskIds.push(task.id);
  }
  return { userId: user.id, taskIds };
}

async function pay(
  taskId: string,
  repeat: {
    idempotencyKey?: string;
    blockchainIdentifier?: string;
    status?: "COMPLETED";
  } = {},
) {
  const response = await app.request(`${ORIGIN}/v1/tasks/${taskId}/events`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      authorization: `Bearer ${coworker.token}`,
    },
    body: JSON.stringify({
      idempotencyKey: repeat.idempotencyKey,
      status: repeat.status,
      masumiPayment: {
        blockchainIdentifier:
          repeat.blockchainIdentifier ?? randomBytes(20).toString("hex"),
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
  const body = (await response.json()) as {
    kind?: string;
    data?: { id: string };
  };
  return {
    status: response.status,
    kind: body.kind ?? null,
    ...(repeat.idempotencyKey && { id: body.data?.id }),
  };
}

async function settle() {
  while (outside.background.length > 0) {
    await Promise.allSettled(outside.background.splice(0));
  }
}

/** The payer's rows, by what they are. */
async function rows(userId: string, taskIds: string[]) {
  const db = mainnet();
  return {
    user: await prisma.user.count({ where: { id: userId } }),
    tasks: await prisma.task.count({ where: { id: { in: taskIds } } }),
    events: (
      await prisma.taskEvent.findMany({
        where: { taskId: { in: taskIds } },
        select: { status: true, cents: true },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      })
    ).map((event) => ({ status: event.status, cents: String(event.cents) })),
    transactions: (
      await db.transaction.findMany({
        where: { userId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { amount: true },
      })
    ).map((row) => String(row.amount)),
    claims: (
      await db.taskPaymentClaim.findMany({
        where: { transaction: { userId } },
        select: { status: true },
      })
    ).map((row) => row.status),
  };
}

/** The deletion, held before its commit when `held` is given. */
function deletion(userId: string, held?: Gate) {
  const db = new Proxy(prisma, {
    get(target, property, receiver) {
      if (property !== "$transaction")
        return Reflect.get(target, property, receiver);
      return (
        work: (tx: unknown) => Promise<unknown>,
        options?: Record<string, unknown>,
      ) =>
        target.$transaction(
          async (tx) => {
            const result = await work(tx);
            if (held) {
              held.reached(await backend(tx));
              await held.release;
            }
            return result;
          },
          { ...options, timeout: 30_000 },
        );
    },
  });
  return prepareTasksForUserDeletion(userId, db as never);
}

/** The claim's refund as the worker calls it, with each release's signature. */
function callRefund(claimId: string) {
  const refund = claims.refundFailedTaskPaymentClaim as unknown as (
    ...args: unknown[]
  ) => Promise<boolean>;
  return refund.length >= 4
    ? refund(createNetworkScope("mainnet"), claimId, "operator reviewed")
    : refund(claimId, "operator reviewed");
}

describe.skipIf(!enabled)("Task payment races", () => {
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
    const dir = process.env.RACE_OUTCOME_DIR;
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

  it(
    "charges and claims a payment repeated under its idempotencyKey once",
    async () => {
      outside.create = "ok";
      const { userId, taskIds } = await payer(1);
      const [taskId] = taskIds;
      if (!taskId) throw new Error("task missing");
      const repeat = {
        idempotencyKey: "payment-1",
        blockchainIdentifier: randomBytes(20).toString("hex"),
      };
      const answers = await Promise.all([
        pay(taskId, repeat),
        pay(taskId, repeat),
      ]);
      answers.push(await pay(taskId, repeat));
      await settle();
      expect(answers.map(({ status }) => status)).toEqual([201, 201, 201]);
      expect(await rows(userId, taskIds)).toMatchObject({
        events: [{ status: null, cents: String(CREDIT) }],
        transactions: [CREDIT, -CREDIT].map(String),
        claims: ["PURCHASED"],
      });
      takeCoreLogFailures();
    },
    CASE_TIMEOUT,
  );

  it(
    "answers a third party's repeated completion with the first event when it commits between the repeat's lookup and its status check",
    async () => {
      outside.create = "ok";
      const { userId, taskIds } = await payer(1);
      const [taskId] = taskIds;
      if (!taskId) throw new Error("task missing");
      const { workspaceId } = await prisma.task.findUniqueOrThrow({
        where: { id: taskId },
      });
      await prisma.vendor.updateMany({
        where: { id: { in: made.vendorIds } },
        data: { trustTier: "THIRD_PARTY" },
      });
      await prisma.coworkerGrant.create({
        data: {
          coworkerId: coworker.id,
          workspaceId,
          status: "GRANTED",
          scopes: ["credits.spend_agents"],
          spendPolicy: "UNLIMITED",
        },
      });
      try {
        const repeat = {
          idempotencyKey: "completion-1",
          blockchainIdentifier: randomBytes(20).toString("hex"),
          status: "COMPLETED" as const,
        };
        let release!: () => void;
        let second!: ReturnType<typeof pay>;
        await new Promise<void>((reached) => {
          outside.lookup = {
            reached,
            release: new Promise((resolve) => {
              release = resolve;
            }),
          };
          second = pay(taskId, repeat);
        });
        const first = await pay(taskId, repeat);
        release();
        const answers = [first, await second, await pay(taskId, repeat)];
        await settle();
        expect(answers).toEqual(
          Array(3).fill({ status: 201, kind: null, id: first.id }),
        );
        expect(await rows(userId, taskIds)).toMatchObject({
          events: [{ status: "COMPLETED", cents: String(CREDIT) }],
          transactions: [CREDIT, -CREDIT].map(String),
          claims: ["PURCHASED"],
        });
        takeCoreLogFailures();
      } finally {
        await prisma.vendor.updateMany({
          where: { id: { in: made.vendorIds } },
          data: { trustTier: "FIRST_PARTY" },
        });
      }
    },
    CASE_TIMEOUT,
  );

  // After the payment commits, its route's claim worker purchases the claim
  // in the background while the deletion, released from the payer's lock,
  // goes on to its claim checks. Neither waits on the other, so each order
  // of the purchase and the checks is held here by a gate.
  it.each([
    "the deletion first",
    "the payment first, its claim purchased before the deletion's claim checks",
    "the payment first, the deletion's claim checks before the purchase",
  ] as const)(
    "orders a payment and the payer's deletion: %s",
    async (order) => {
      outside.create = "ok";
      const first = order === "the deletion first" ? "deletion" : "payment";
      const { userId, taskIds } = await payer(1);
      const [taskId] = taskIds;
      if (!taskId) throw new Error("task missing");
      const held = gate();
      const purchase = gate();
      const checks = gate();
      const payment = () => observe(pay(taskId));
      const deleting = (hold?: Gate) => observe(deletion(userId, hold));
      if (first === "payment") {
        outside.payments.set(taskId, held.entry);
        outside.purchase = purchase.entry.release;
        outside.claimCheck = checks.entry.release;
      }
      const owner = first === "payment" ? payment() : deleting(held.entry);
      const holder = await Promise.race([held.atGate, owner.then(() => null)]);
      const reached = holder !== null;
      let finished = false;
      const second = (first === "payment" ? deleting() : payment()).finally(
        () => {
          finished = true;
        },
      );
      const waited =
        holder !== null ? await someoneWaits(holder, () => finished) : false;
      held.release();
      const a = await owner;
      if (order.includes("purchased before")) {
        purchase.release();
        await settle();
        checks.release();
      } else if (first === "payment") {
        checks.release();
        await second;
        purchase.release();
      }
      const b = await second;
      outside.purchase = null;
      outside.claimCheck = null;
      await settle();
      const observed = {
        reached,
        waited,
        first: a,
        second: b,
        rows: await rows(userId, taskIds),
      };
      outcomes[`payment and deletion, ${order}`] = observed;
      // Either way the second waits on the first's transaction. A deletion
      // that reads the claim PURCHASED leaves nothing; one that reads it
      // PENDING refuses, and the purchase then lands on the kept payer.
      const paid = { ok: true, result: { status: 201, kind: null } };
      const gone = { ok: true, result: { status: 404, kind: null } };
      const deleted = { ok: true, result: undefined };
      expect(observed).toEqual({
        reached: true,
        waited: true,
        first: first === "payment" ? paid : deleted,
        second:
          first === "deletion"
            ? gone
            : order.includes("purchased before")
              ? deleted
              : {
                  ok: false,
                  code: "TASK_PAYMENT_CLAIM_PENDING",
                  message:
                    "Wait for pending task payments to settle before deleting your account.",
                },
        rows: order.includes("checks before")
          ? {
              user: 1,
              tasks: 1,
              events: [{ status: null, cents: String(CREDIT) }],
              transactions: [CREDIT, -CREDIT].map(String),
              claims: ["PURCHASED"],
            }
          : EMPTY,
      });
      takeCoreLogFailures();
    },
    CASE_TIMEOUT,
  );

  it.each(["refund", "deletion"] as const)(
    "orders a claim refund and the payer's deletion when the %s goes first",
    async (first) => {
      outside.create = "ambiguous";
      const { userId, taskIds } = await payer(1);
      const [taskId] = taskIds;
      if (!taskId) throw new Error("task missing");
      expect((await pay(taskId)).status).toBe(201);
      await settle();
      const [claim] = await mainnet().taskPaymentClaim.findMany({
        where: { transaction: { userId } },
        select: { id: true },
      });
      if (!claim) throw new Error("claim missing");
      const held = gate();
      if (first === "refund") outside.refund = held.entry;
      const owner =
        first === "refund"
          ? observe(callRefund(claim.id))
          : observe(deletion(userId, held.entry));
      const holder = await Promise.race([held.atGate, owner.then(() => null)]);
      const reached = holder !== null;
      let finished = false;
      const second = (
        first === "refund"
          ? observe(deletion(userId))
          : observe(callRefund(claim.id))
      ).finally(() => {
        finished = true;
      });
      const waited =
        holder !== null ? await someoneWaits(holder, () => finished) : false;
      held.release();
      const a = await owner;
      const b = await second;
      outside.refund = null;
      await settle();
      const observed = {
        reached,
        waited,
        first: a,
        second: b,
        rows: await rows(userId, taskIds),
      };
      outcomes[`refund and deletion, ${first} first`] = observed;
      const refunded = { ok: true, result: true };
      expect(observed).toEqual(
        first === "refund"
          ? // The deletion waits on the refund's transaction, then removes all.
            {
              reached: true,
              waited: true,
              first: refunded,
              second: { ok: true, result: undefined },
              rows: EMPTY,
            }
          : // The deletion refuses on the PENDING claim before its gate, as
            // on `origin/main`; the refund then commits.
            {
              reached: false,
              waited: false,
              first: {
                ok: false,
                code: "TASK_PAYMENT_CLAIM_PENDING",
                message:
                  "Wait for pending task payments to settle before deleting your account.",
              },
              second: refunded,
              rows: {
                user: 1,
                tasks: 1,
                events: [{ status: null, cents: String(CREDIT) }],
                transactions: [CREDIT, -CREDIT, CREDIT].map(String),
                claims: ["REFUNDED"],
              },
            },
      );
      takeCoreLogFailures();
    },
    CASE_TIMEOUT,
  );

  it.each(["first", "second"] as const)(
    "lets one of two Tasks spend a single-credit wallet when the %s is held",
    async (heldOne) => {
      outside.create = "ok";
      const { userId, taskIds } = await payer(2);
      const [one, two] = taskIds as [string, string];
      const [heldTask, freeTask] =
        heldOne === "first" ? [one, two] : [two, one];
      const held = gate();
      outside.payments.set(heldTask, held.entry);
      const owner = observe(pay(heldTask));
      const holder = await held.atGate;
      let finished = false;
      const second = observe(pay(freeTask)).finally(() => {
        finished = true;
      });
      const waited = await someoneWaits(holder, () => finished);
      held.release();
      const a = await owner;
      const b = await second;
      await settle();
      const observed = {
        waited,
        held: a,
        other: b,
        rows: await rows(userId, taskIds),
      };
      outcomes[`one wallet, ${heldOne} held`] = observed;
      const statuses = [a, b]
        .map((answer) =>
          answer.ok ? (answer.result as { status: number }).status : 0,
        )
        .sort();
      expect(statuses).toEqual([201, 422]);
      expect(
        observed.rows.transactions.filter((amount) => amount.startsWith("-")),
      ).toHaveLength(1);
      takeCoreLogFailures();
    },
    CASE_TIMEOUT,
  );
});
