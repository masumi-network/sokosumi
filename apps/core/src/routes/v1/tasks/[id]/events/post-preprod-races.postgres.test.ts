/**
 * A Preprod Cardano Task payment and a Preprod claim's close against the
 * payer's account removal and against the Task's removal (archive), on a
 * real PostgreSQL with all three schemas, through Core's `/v1` with a real
 * Coworker key (ticket 29, slice 3c, proof 7).
 *
 * The first party is held inside its own transaction, after its writes and
 * before its commit; the second is started, PostgreSQL is asked whether any
 * session waits on the first's backend, and then the first is released. Both
 * orders. The account removal is ticket 26's `prepareTasksForUserDeletion`;
 * the Task's removal is `DELETE /v1/tasks/{id}` by its Owner.
 *
 * Compared with `post-payment-races` (#8664, Mainnet): every Preprod order
 * whose Mainnet counterpart is pinned there is pinned here with the same
 * answers, and where Preprod's ending differs the case says why. Every Preprod
 * row of the race has a Mainnet twin with the same id (another person's debit
 * and claim), which stays as it was. The Task's removal has no Mainnet pin, so
 * it runs on both Networks with the same expectation.
 *
 * Split layout only. `RACE_OUTCOME_DIR` keeps each run's answers.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… DATABASE_SCHEMA_*=… SPLIT_LAYOUT_RUN=must-pass pnpm --filter core test src/routes/v1/tasks/[id]/events/post-preprod-races.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { err, ok } from "neverthrow";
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

// Before any import reads the environment: Preprod is on in the split run
// only, on a deployment whose `NETWORK` is Mainnet, as the unified one.
await vi.hoisted(async () => {
  const { isSplitLayout } = await import("@/test/split-layout-pending");
  vi.stubEnv(
    "NETWORK_PREPROD_ENABLED",
    isSplitLayout(process.env) ? "true" : "false",
  );
  vi.stubEnv("NETWORK", "Mainnet");
});

interface Gate {
  /** Called with the held transaction's backend pid and what it wrote. */
  reached: (held: { pid: number; claimId?: string; debitId?: string }) => void;
  release: Promise<void>;
}
const outside = vi.hoisted(() => ({
  background: [] as Promise<unknown>[],
  node: [] as string[],
  create: "ok" as "ok" | "ambiguous",
  /** Task ids whose event write waits here, inside its transaction. */
  payments: new Map<string, Gate>(),
  /** The next claim close waits here, after its writes, before its commit. */
  close: null as Gate | null,
  /** The next archive waits here, after its update, before its commit. */
  archive: null as Gate | null,
  /** The claim worker's purchase waits here, the claim acquired and PENDING. */
  purchase: null as Promise<void> | null,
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
          ? ok({ id: `purchase-${network}` })
          : err({ kind: "ambiguous", message: "the node says ambiguous" });
      },
      resolveMasumiTaskPaymentPurchase: async () => {
        outside.node.push(`${network} resolve`);
        return err({ kind: "ambiguous", message: "the node says ambiguous" });
      },
    },
  }),
}));
type RawTx = {
  $queryRawUnsafe: <T>(query: string, ...values: unknown[]) => Promise<T>;
};
async function backend(tx: RawTx) {
  const [row] = await tx.$queryRawUnsafe<{ pid: number }[]>(
    "SELECT pg_backend_pid() AS pid",
  );
  if (!row) throw new Error("no backend pid");
  return row.pid;
}
// The last step inside the event's transaction, after the debit, the event
// and the claim: it reports their ids, so their Mainnet twins can be made.
vi.mock(
  "@/routes/v1/tasks/[id]/events/map-created-event",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/routes/v1/tasks/[id]/events/map-created-event")
      >();
    const { createNetworkScope } = await import("@/lib/db/network-scope");
    return {
      mapCreatedTaskEventForResponse: (async (...args) => {
        const [tx, eventId] = args;
        if (outside.payments.size > 0) {
          const event = await tx.taskEvent.findUniqueOrThrow({
            where: { id: eventId },
            select: { taskId: true, transactionId: true, network: true },
          });
          const held = outside.payments.get(event.taskId);
          if (held) {
            outside.payments.delete(event.taskId);
            const table = createNetworkScope(
              event.network === "preprod" ? "preprod" : "mainnet",
            ).networkTable("task_payment_claim");
            const [claim] = await tx.$queryRaw<{ id: string }[]>`
              SELECT id FROM ${table} WHERE "taskEventId" = ${eventId}`;
            held.reached({
              pid: await backend(tx as unknown as RawTx),
              claimId: claim?.id,
              debitId: event.transactionId ?? undefined,
            });
            await held.release;
          }
        }
        return actual.mapCreatedTaskEventForResponse(...args);
      }) satisfies typeof actual.mapCreatedTaskEventForResponse,
    };
  },
);
// The close's last call inside the claim's transaction.
vi.mock("@/lib/credits/refund", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/credits/refund")>();
  return {
    ...actual,
    refund: (async (...args: Parameters<typeof actual.refund>) => {
      const id = await actual.refund(...args);
      const held = outside.close;
      if (held) {
        outside.close = null;
        held.reached({ pid: await backend(args[0].tx as unknown as RawTx) });
        await held.release;
      }
      return id;
    }) as typeof actual.refund,
  };
});
// The archive's update, inside the route's transaction.
vi.mock("@/services/task-domain-archive", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/task-domain-archive")>();
  return {
    ...actual,
    archiveTaskRecord: (async (...args) => {
      const ids = await actual.archiveTaskRecord(...args);
      const held = outside.archive;
      if (held) {
        outside.archive = null;
        held.reached({ pid: await backend(args[0] as unknown as RawTx) });
        await held.release;
      }
      return ids;
    }) satisfies typeof actual.archiveTaskRecord,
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
  markTaskArchivedRead: vi.fn(async () => undefined),
}));

import { prepareTasksForUserDeletion } from "@/helpers/user-deletion-tasks";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { Network } from "@/lib/network";
import * as claims from "@/services/task-payment-claim.service";
import { expectCoreLog } from "@/test/core-log";
import { createCoreApp, ORIGIN, signIn } from "@/test-fixtures/core-session";
import {
  client,
  coworkerOf,
  creditCosts,
  credits,
  keepControl,
  made,
  networkDb,
  owner,
  payment,
  RATE,
  removeMade,
  send,
  setControl,
  task,
} from "@/test-fixtures/preprod-task-payment";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres")) &&
  onSplitLayout;

const SETUP_TIMEOUT = 60_000;
const CASE_TIMEOUT = 60_000;
const PENDING_REFUSAL = {
  ok: false,
  code: "TASK_PAYMENT_CLAIM_PENDING",
  message:
    "Wait for pending task payments to settle before deleting your account.",
};

const record = made();
const outcomes: Record<string, unknown> = {};
let app: ReturnType<typeof createCoreApp>;
let coworker: { id: string; token: string };
let unit: string;

function gate() {
  let reached!: Gate["reached"];
  let release!: () => void;
  const atGate = new Promise<Parameters<Gate["reached"]>[0]>((resolve) => {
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

/** Whether PostgreSQL reports a session waiting for a lock that `holder` holds. */
async function someoneWaits(holder: number, done: () => boolean) {
  const watch = await client();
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

async function settle() {
  while (outside.background.length > 0) {
    await Promise.allSettled(outside.background.splice(0));
  }
}

/** A Cardano payment of the Coworker on `network`: status and kind. */
async function pay(taskId: string, network: Network = "preprod") {
  const answer = await send(
    app,
    coworker.token,
    taskId,
    {
      masumiPayment: payment(
        unit,
        network === "preprod" ? "Preprod" : undefined,
      ),
    },
    network,
  );
  return { status: answer.status, kind: answer.body.kind ?? null };
}

/** The payer's rows on both Networks, by what they are. */
async function rows(userId: string, taskIds: string[]) {
  const of = async (network: Network) => ({
    transactions: (
      await networkDb(network).transaction.findMany({
        where: { userId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { amount: true },
      })
    ).map((row) => String(row.amount)),
    claims: (
      await networkDb(network).taskPaymentClaim.findMany({
        where: { transaction: { userId } },
        select: { status: true },
      })
    ).map((row) => row.status),
  });
  return {
    user: await prisma.user.count({ where: { id: userId } }),
    tasks: await prisma.task.count({ where: { id: { in: taskIds } } }),
    archived: await prisma.task.count({
      where: { id: { in: taskIds }, archivedAt: { not: null } },
    }),
    events: (
      await prisma.taskEvent.findMany({
        where: { taskId: { in: taskIds } },
        select: { network: true, cents: true },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      })
    ).map((event) => ({ network: event.network, cents: String(event.cents) })),
    mainnet: await of("mainnet"),
    preprod: await of("preprod"),
  };
}

/** A Mainnet debit and claim of another person, with the Preprod rows' ids. */
async function mainnetTwins(ids: { claimId?: string; debitId?: string }) {
  if (!ids.claimId || !ids.debitId) throw new Error("no Preprod ids");
  const other = await owner(record, 0);
  await networkDb("mainnet").transaction.create({
    data: { id: ids.debitId, amount: -credits(9), userId: other.id },
  });
  await networkDb("mainnet").taskPaymentClaim.create({
    data: {
      id: ids.claimId,
      network: "Mainnet",
      blockchainIdentifier: randomBytes(20).toString("hex"),
      purchasePayload: {},
      transactionId: ids.debitId,
    },
  });
  return twinRows(ids as { claimId: string; debitId: string });
}
async function twinRows(ids: { claimId: string; debitId: string }) {
  return {
    debit: await networkDb("mainnet").transaction.findUnique({
      where: { id: ids.debitId },
    }),
    claim: await networkDb("mainnet").taskPaymentClaim.findUnique({
      where: { id: ids.claimId },
    }),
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
              held.reached({ pid: await backend(tx as unknown as RawTx) });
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

/** The Preprod close as the worker calls it: with its fence. */
const close = (claimId: string) =>
  claims.refundFailedTaskPaymentClaim(
    createNetworkScope("preprod"),
    claimId,
    "operator reviewed",
    undefined,
    claims.preprodClaimFence(10),
  );

/** A Mainnet close, as `post-payment-races` calls it. */
const closeOn = (network: Network, claimId: string) =>
  network === "preprod"
    ? close(claimId)
    : claims.refundFailedTaskPaymentClaim(
        createNetworkScope("mainnet"),
        claimId,
        "operator reviewed",
      );

/** The Owner archives the Task through `/v1`. */
async function archive(cookie: string, taskId: string) {
  const response = await app.request(`${ORIGIN}/v1/tasks/${taskId}`, {
    method: "DELETE",
    headers: { origin: ORIGIN, cookie },
  });
  return { status: response.status };
}

/** A payer of `network` with a Task in `status`; Mainnet's has 10 credits. */
async function payerOf(network: Network, status: "RUNNING" | "COMPLETED") {
  const payer = await owner(record, network === "mainnet" ? 10 : 0);
  const taskId = await task(record, payer, coworker.id, status);
  return { payer, taskId };
}

/** A claim left PENDING by an ambiguous purchase, for a close. */
async function pendingClaim(network: Network, taskId: string, userId: string) {
  outside.create = "ambiguous";
  expectCoreLog("warn", "Scheduled a retry of a Masumi task purchase", 1);
  expect((await pay(taskId, network)).status).toBe(201);
  await settle();
  outside.create = "ok";
  const [claim] = await networkDb(network).taskPaymentClaim.findMany({
    where: { transaction: { userId } },
    select: { id: true, transactionId: true, status: true },
  });
  if (!claim) throw new Error("claim missing");
  expect(claim.status).toBe("PENDING");
  return claim;
}

beforeAll(async () => {
  if (!enabled) return;
  app = createCoreApp();
  coworker = await coworkerOf(record);
  unit = await creditCosts(record);
  await keepControl(record);
}, SETUP_TIMEOUT);

afterAll(async () => {
  if (!enabled) return;
  const dir = process.env.RACE_OUTCOME_DIR;
  if (dir) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      `${dir}/preprod.json`,
      `${JSON.stringify(outcomes, null, 2)}\n`,
    );
  }
  await removeMade(record);
}, SETUP_TIMEOUT);

beforeEach(async () => {
  outside.create = "ok";
  outside.node.length = 0;
  outside.payments.clear();
  outside.close = null;
  outside.archive = null;
  outside.purchase = null;
  outside.claimCheck = null;
  if (enabled) await setControl("open", "10");
});

describe.runIf(enabled)(
  "A Preprod Task payment against the payer's account removal",
  () => {
    // As `post-payment-races`: after the payment commits, its route's claim
    // worker buys in the background while the deletion, released from the
    // payer's lock, goes on to its claim checks; each order of the purchase
    // and the checks is held by a gate.
    it.each([
      "the deletion first",
      "the payment first, its claim purchased before the deletion's claim checks",
      "the payment first, the deletion's claim checks before the purchase",
    ] as const)(
      "orders a Preprod payment and the payer's deletion: %s",
      async (order) => {
        const first = order === "the deletion first" ? "deletion" : "payment";
        const { payer, taskId } = await payerOf("preprod", "RUNNING");
        const held = gate();
        const purchase = gate();
        const checks = gate();
        if (first === "payment") {
          outside.payments.set(taskId, held.entry);
          outside.purchase = purchase.entry.release;
          outside.claimCheck = checks.entry.release;
        }
        const owned =
          first === "payment"
            ? observe(pay(taskId))
            : observe(deletion(payer.id, held.entry));
        const at = await Promise.race([held.atGate, owned.then(() => null)]);
        const twins =
          first === "payment" && at ? await mainnetTwins(at) : undefined;
        let finished = false;
        const second = (
          first === "payment"
            ? observe(deletion(payer.id))
            : observe(pay(taskId))
        ).finally(() => {
          finished = true;
        });
        const waited = at ? await someoneWaits(at.pid, () => finished) : false;
        held.release();
        const a = await owned;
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
        await settle();
        const observed = {
          reached: at !== null,
          waited,
          first: a,
          second: b,
          rows: await rows(payer.id, [taskId]),
          node: [...outside.node],
        };
        outcomes[`payment and deletion, ${order}`] = observed;
        // The same answers `post-payment-races` pins for Mainnet: the second
        // waits on the first's transaction (the debit's key-share lock on the
        // payer against the deletion's FOR UPDATE, as on Mainnet: Preprod's
        // `Transaction` references the shared `user`). A deletion that reads
        // the claim PURCHASED leaves nothing; one that reads it PENDING
        // refuses, and the purchase then lands on the kept payer.
        const paid = { ok: true, result: { status: 201, kind: null } };
        const gone = { ok: true, result: { status: 404, kind: null } };
        const deleted = { ok: true, result: undefined };
        const none = { transactions: [], claims: [] };
        expect(observed).toEqual({
          reached: true,
          waited: true,
          first: first === "payment" ? paid : deleted,
          second:
            first === "deletion"
              ? gone
              : order.includes("purchased before")
                ? deleted
                : PENDING_REFUSAL,
          rows: order.includes("checks before")
            ? {
                user: 1,
                tasks: 1,
                archived: 0,
                events: [{ network: "preprod", cents: String(RATE.preprod) }],
                mainnet: none,
                preprod: {
                  transactions: [String(-RATE.preprod)],
                  claims: ["PURCHASED"],
                },
              }
            : {
                user: 0,
                tasks: 0,
                archived: 0,
                events: [],
                mainnet: none,
                preprod: none,
              },
          // Bought once on Preprod's node, or not at all.
          node: first === "payment" ? ["preprod create"] : [],
        });
        if (twins && at?.claimId && at.debitId)
          expect(
            await twinRows({ claimId: at.claimId, debitId: at.debitId }),
          ).toEqual(twins);
      },
      CASE_TIMEOUT,
    );

    it.each(["close", "deletion"] as const)(
      "orders a Preprod claim's close and the payer's deletion when the %s goes first",
      async (first) => {
        const { payer, taskId } = await payerOf("preprod", "RUNNING");
        const claim = await pendingClaim("preprod", taskId, payer.id);
        const twins = await mainnetTwins({
          claimId: claim.id,
          debitId: claim.transactionId,
        });
        const held = gate();
        if (first === "close") outside.close = held.entry;
        const owned =
          first === "close"
            ? observe(close(claim.id))
            : observe(deletion(payer.id, held.entry));
        const at = await Promise.race([held.atGate, owned.then(() => null)]);
        let finished = false;
        const second = (
          first === "close"
            ? observe(deletion(payer.id))
            : observe(close(claim.id))
        ).finally(() => {
          finished = true;
        });
        const waited = at ? await someoneWaits(at.pid, () => finished) : false;
        held.release();
        const a = await owned;
        const b = await second;
        await settle();
        const observed = {
          reached: at !== null,
          waited,
          first: a,
          second: b,
          rows: await rows(payer.id, [taskId]),
        };
        outcomes[`close and deletion, ${first} first`] = observed;
        const kept = {
          user: 1,
          tasks: 1,
          archived: 0,
          events: [{ network: "preprod", cents: String(RATE.preprod) }],
          mainnet: { transactions: [], claims: [] },
          // Closed with its quote: no refund row (decision 3 of 2026-11-28).
          preprod: {
            transactions: [String(-RATE.preprod)],
            claims: ["REFUNDED"],
          },
        };
        expect(observed).toEqual(
          first === "close"
            ? // Differs from Mainnet, where the deletion waits on the refund's
              // credit row (its key-share lock on the payer) and then removes
              // everything. A Preprod close writes no row that references the
              // payer, so nothing makes the deletion wait: it reads the claim
              // PENDING (the close is not committed) and refuses, fail-closed;
              // the close then commits on the kept payer.
              {
                reached: true,
                waited: false,
                first: { ok: true, result: true },
                second: PENDING_REFUSAL,
                rows: kept,
              }
            : // As on Mainnet: the deletion refuses on the PENDING claim
              // before its gate; the close then commits.
              {
                reached: false,
                waited: false,
                first: PENDING_REFUSAL,
                second: { ok: true, result: true },
                rows: kept,
              },
        );
        expect(
          await twinRows({ claimId: claim.id, debitId: claim.transactionId }),
        ).toEqual(twins);
        // Once closed, the payer's deletion goes through.
        await expect(observe(deletion(payer.id))).resolves.toEqual({
          ok: true,
          result: undefined,
        });
        expect(
          await twinRows({ claimId: claim.id, debitId: claim.transactionId }),
        ).toEqual(twins);
      },
      CASE_TIMEOUT,
    );
  },
);

describe.runIf(enabled)(
  "A Task payment and a claim's close against the Task's removal (archive), on each Network",
  () => {
    it.each([
      ["preprod", "payment"],
      ["preprod", "archive"],
      ["mainnet", "payment"],
      ["mainnet", "archive"],
    ] as const)(
      "orders a %s payment on a completed Task and its archive when the %s goes first",
      async (network, first) => {
        const { payer, taskId } = await payerOf(network, "COMPLETED");
        const user = await prisma.user.findUniqueOrThrow({
          where: { id: payer.id },
        });
        const cookie = await signIn(app, user.email);
        const held = gate();
        if (first === "payment") outside.payments.set(taskId, held.entry);
        else outside.archive = held.entry;
        const owned =
          first === "payment"
            ? observe(pay(taskId, network))
            : observe(archive(cookie, taskId));
        const at = await Promise.race([held.atGate, owned.then(() => null)]);
        const twins =
          network === "preprod" && first === "payment" && at
            ? await mainnetTwins(at)
            : undefined;
        let finished = false;
        const second = (
          first === "payment"
            ? observe(archive(cookie, taskId))
            : observe(pay(taskId, network))
        ).finally(() => {
          finished = true;
        });
        const waited = at ? await someoneWaits(at.pid, () => finished) : false;
        held.release();
        const a = await owned;
        const b = await second;
        await settle();
        const observed = {
          reached: at !== null,
          waited,
          first: a,
          second: b,
          rows: await rows(payer.id, [taskId]),
          node: [...outside.node],
        };
        outcomes[`${network} payment and archive, ${first} first`] = observed;
        const paid = { ok: true, result: { status: 201, kind: null } };
        const archived = { ok: true, result: { status: 200 } };
        const gone = { ok: true, result: { status: 404, kind: null } };
        const grant = network === "mainnet" ? [String(credits(10))] : [];
        // The same on both Networks. Each waits on the other's lock on the
        // Task row. A payment first commits and is bought; the archive then
        // archives the paid Task. An archive first commits; the payment's
        // serializable transaction then fails on the changed row, retries,
        // finds the Task archived and answers 404, writing nothing.
        expect(observed).toEqual({
          reached: true,
          waited: true,
          first: first === "payment" ? paid : archived,
          second: first === "payment" ? archived : gone,
          rows:
            first === "payment"
              ? {
                  user: 1,
                  tasks: 1,
                  archived: 1,
                  events: [{ network, cents: String(RATE[network]) }],
                  mainnet: {
                    transactions:
                      network === "mainnet"
                        ? [...grant, String(-RATE.mainnet)]
                        : [],
                    claims: network === "mainnet" ? ["PURCHASED"] : [],
                  },
                  preprod: {
                    transactions:
                      network === "preprod" ? [String(-RATE.preprod)] : [],
                    claims: network === "preprod" ? ["PURCHASED"] : [],
                  },
                }
              : {
                  user: 1,
                  tasks: 1,
                  archived: 1,
                  events: [],
                  mainnet: { transactions: grant, claims: [] },
                  preprod: { transactions: [], claims: [] },
                },
          node: first === "payment" ? [`${network} create`] : [],
        });
        if (twins && at?.claimId && at.debitId)
          expect(
            await twinRows({ claimId: at.claimId, debitId: at.debitId }),
          ).toEqual(twins);
      },
      CASE_TIMEOUT,
    );

    it.each([
      ["preprod", "close"],
      ["preprod", "archive"],
      ["mainnet", "close"],
      ["mainnet", "archive"],
    ] as const)(
      "orders a %s claim's close and its Task's archive when the %s goes first",
      async (network, first) => {
        const { payer, taskId } = await payerOf(network, "COMPLETED");
        const claim = await pendingClaim(network, taskId, payer.id);
        const twins =
          network === "preprod"
            ? await mainnetTwins({
                claimId: claim.id,
                debitId: claim.transactionId,
              })
            : undefined;
        const user = await prisma.user.findUniqueOrThrow({
          where: { id: payer.id },
        });
        const cookie = await signIn(app, user.email);
        const held = gate();
        if (first === "close") outside.close = held.entry;
        else outside.archive = held.entry;
        const owned =
          first === "close"
            ? observe(closeOn(network, claim.id))
            : observe(archive(cookie, taskId));
        const at = await Promise.race([held.atGate, owned.then(() => null)]);
        let finished = false;
        const second = (
          first === "close"
            ? observe(archive(cookie, taskId))
            : observe(closeOn(network, claim.id))
        ).finally(() => {
          finished = true;
        });
        const waited = at ? await someoneWaits(at.pid, () => finished) : false;
        held.release();
        const a = await owned;
        const b = await second;
        await settle();
        const observed = {
          reached: at !== null,
          waited,
          first: a,
          second: b,
          rows: await rows(payer.id, [taskId]),
        };
        outcomes[`${network} close and archive, ${first} first`] = observed;
        const closed = { ok: true, result: true };
        const archived = { ok: true, result: { status: 200 } };
        expect(observed).toEqual({
          reached: true,
          // The close writes the Network's claim (and on Mainnet its credit
          // row); the archive writes the shared Task. Neither waits.
          waited: false,
          first: first === "close" ? closed : archived,
          second: first === "close" ? archived : closed,
          rows: {
            user: 1,
            tasks: 1,
            archived: 1,
            events: [{ network, cents: String(RATE[network]) }],
            mainnet: {
              transactions:
                network === "mainnet"
                  ? [credits(10), -RATE.mainnet, RATE.mainnet].map(String)
                  : [],
              claims: network === "mainnet" ? ["REFUNDED"] : [],
            },
            preprod: {
              transactions:
                network === "preprod" ? [String(-RATE.preprod)] : [],
              claims: network === "preprod" ? ["REFUNDED"] : [],
            },
          },
        });
        if (twins)
          expect(
            await twinRows({ claimId: claim.id, debitId: claim.transactionId }),
          ).toEqual(twins);
      },
      CASE_TIMEOUT,
    );
  },
);
