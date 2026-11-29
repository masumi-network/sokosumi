/**
 * Cardano and credit-only Task events on the payment's Network, with Preprod
 * on, on a real PostgreSQL with all three schemas, through Core's `/v1` with a
 * real Coworker key (ticket 29, slice 3): the price, debit, shared event and
 * Cardano claim are written on the payment's Network in one transaction; a
 * Preprod payment takes no credits; a reference claimed on the other Network
 * is a final 409 before any money moves, also for two first uses at once; the
 * deferred purchase and its failure close on that Network's client and
 * tables; the Task detail, the event lists and the public Task token read
 * each event's debit from its own Network.
 *
 * Runs on the split layout only: on today's layout Preprod's schema is
 * Mainnet's. Mainnet's statements on today's layout are compared with
 * `origin/main` by `helpers/task-credits-spend.postgres.test.ts`.
 * SPLIT_LAYOUT_RUN=must-pass RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… DATABASE_SCHEMA_*=… pnpm --filter core test src/routes/v1/tasks/[id]/events/post-network.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { randomBytes, randomUUID } from "node:crypto";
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

// Before any import reads the environment: Preprod is on in this run only,
// on a deployment whose `NETWORK` is Mainnet, as the unified one.
await vi.hoisted(async () => {
  const { isSplitLayout } = await import("@/test/split-layout-pending");
  vi.stubEnv(
    "NETWORK_PREPROD_ENABLED",
    isSplitLayout(process.env) ? "true" : "false",
  );
  vi.stubEnv("NETWORK", "Mainnet");
});

/** What a request reaches outside the database, and its background work. */
const outside = vi.hoisted(() => ({
  background: [] as Promise<unknown>[],
  /** The Network of each payment client asked for, and what it was asked. */
  node: [] as { network: string; call: "create" | "resolve" }[],
  create: { kind: "ok" as "ok" | "permanent" | "transient" },
  /** The request's deferred purchase does not run: the claim stays as written. */
  deferPurchase: false,
  resolve: { kind: "ambiguous" as "ok" | "ambiguous" | "mismatch" },
  /** Task ids whose event response read waits, inside its transaction. */
  held: new Map<string, { reached: () => void; release: Promise<void> }>(),
  email: vi.fn(async () => undefined),
  publish: vi.fn(),
  dispatchEmail: vi.fn(async () => undefined),
}));
vi.mock("@vercel/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/functions")>()),
  waitUntil: (promise: Promise<unknown>) => {
    outside.background.push(promise);
  },
}));
vi.mock("@/services/task-payment-claim.service", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/services/task-payment-claim.service")
    >();
  return {
    ...actual,
    processTaskPaymentClaim: ((...args) =>
      outside.deferPurchase
        ? Promise.resolve({ status: "skipped" })
        : actual.processTaskPaymentClaim(
            ...args,
          )) satisfies typeof actual.processTaskPaymentClaim,
  };
});
vi.mock("@/clients/masumi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/clients/masumi")>();
  return {
    ...actual,
    masumiClients: (network: string) => ({
      payment: {
        createPurchaseFromMasumiTaskPayment: async () => {
          outside.node.push({ network, call: "create" });
          if (outside.create.kind === "ok")
            return ok({ id: `purchase-${network}` });
          return err({
            kind: outside.create.kind,
            message: `node says ${outside.create.kind}`,
          });
        },
        resolveMasumiTaskPaymentPurchase: async () => {
          outside.node.push({ network, call: "resolve" });
          if (outside.resolve.kind === "ok")
            return ok({ id: `resolved-${network}` });
          return err({
            kind: outside.resolve.kind,
            message: `node says ${outside.resolve.kind}`,
          });
        },
      },
    }),
  };
});
// The last step inside the event's transaction, after the debit, the event
// and the claim: a race case holds one request there.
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
        if (outside.held.size > 0) {
          const { taskId } = await tx.taskEvent.findUniqueOrThrow({
            where: { id: eventId },
            select: { taskId: true },
          });
          const held = outside.held.get(taskId);
          if (held) {
            outside.held.delete(taskId);
            held.reached();
            await held.release;
          }
        }
        return actual.mapCreatedTaskEventForResponse(...args);
      }) satisfies typeof actual.mapCreatedTaskEventForResponse,
    };
  },
);
vi.mock("@/helpers/billing-notification-email", () => ({
  sendBillingNotificationEmail: outside.email,
}));
vi.mock("@/helpers/notification-publish-queue", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/helpers/notification-publish-queue")
  >()),
  scheduleNotificationPublish: outside.publish,
}));
vi.mock("@/helpers/notification-email-dispatch", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/helpers/notification-email-dispatch")
  >()),
  dispatchNotificationEmail: outside.dispatchEmail,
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

import { NotificationKind, TaskVisibility } from "@sokosumi/database";
import { convertCreditsToCents } from "@sokosumi/utils";

import { createPersonalWorkspace } from "@/helpers/personal-workspace";
import { withTaskEventTransactions } from "@/helpers/task-event-transactions";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { Network } from "@/lib/network";
import { NETWORK_HEADER } from "@/middleware/network-scope";
import {
  processTaskPaymentClaim,
  refundFailedTaskPaymentClaim,
} from "@/services/task-payment-claim.service";
import { expectCoreLog } from "@/test/core-log";
import {
  createApiKey,
  createCoreApp,
  createCoworkerKey,
  createPasswordUser,
  ORIGIN,
} from "@/test-fixtures/core-session";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres")) &&
  onSplitLayout;

/** Workspaces through the product's own path and all of `/v1`: past 10 s on CI's runner. */
const SETUP_TIMEOUT = 60_000;
const CASE_TIMEOUT = 60_000;
const DAY = 86_400_000;
const NETWORKS = ["mainnet", "preprod"] as const satisfies Network[];
const credits = (value: number) => convertCreditsToCents(value);
/** One unit of the payment's asset costs 1 credit on Mainnet and 3 on Preprod. */
const RATE = { mainnet: credits(1), preprod: credits(3) };

const networkDb = (network: Network) => createNetworkScope(network).networkDb;

const userIds: string[] = [];
const vendorIds: string[] = [];
const taskIds: string[] = [];
const removals: (() => Promise<unknown>)[] = [];
let app: ReturnType<typeof createCoreApp>;
let coworker: { id: string; token: string };
let unit: string;

/** A credit cost on each Network for the unit, each its own rate. */
async function creditCosts() {
  unit = randomBytes(30).toString("hex");
  for (const network of NETWORKS) {
    const scope = createNetworkScope(network);
    const id = randomUUID();
    const write = (remove: boolean) =>
      scope.netTransaction(async (tx) => {
        // shortcut: the unit trigger calls `public.canonical_credit_cost_unit`,
        // which the split layout moved to `shared`; drop this line with ticket 19.
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        if (remove) await tx.creditCost.deleteMany({ where: { id } });
        else
          await tx.creditCost.create({
            data: { id, unit, centsPerUnit: RATE[network] },
          });
      }, "Fixture conflict");
    removals.push(() => write(true));
    await write(false);
  }
}

/** A person with Preprod access and Mainnet credits, in a personal workspace. */
async function owner(mainnetCredits = 10, preprodEnabled = true) {
  const user = await createPasswordUser("Task payment Network fixture");
  userIds.push(user.id);
  await prisma.user.update({
    where: { id: user.id },
    data: { preprodEnabled },
  });
  const workspace = await createPersonalWorkspace(user.id);
  for (const network of NETWORKS) {
    await networkDb(network).creditBucket.deleteMany({
      where: { userId: user.id },
    });
    await networkDb(network).transaction.deleteMany({
      where: { userId: user.id },
    });
  }
  if (mainnetCredits > 0) {
    const cents = credits(mainnetCredits);
    await networkDb("mainnet").transaction.create({
      data: {
        amount: cents,
        userId: user.id,
        sourceCreditBucket: {
          create: {
            amount: cents,
            userId: user.id,
            expiresAt: new Date(Date.now() + 10 * DAY),
          },
        },
      },
    });
  }
  return { id: user.id, workspaceId: workspace.id };
}

async function task(payer: { id: string; workspaceId: string }) {
  const created = await prisma.task.create({
    data: {
      ownerId: payer.id,
      creatorUserId: payer.id,
      workspaceId: payer.workspaceId,
      assigneeId: coworker.id,
      name: "Task payment Network fixture",
      status: "RUNNING",
      visibility: TaskVisibility.PUBLIC,
    },
  });
  taskIds.push(created.id);
  return created.id;
}

/** A Cardano V1 payment of one unit, optionally naming its Network. */
function payment(source?: "Mainnet" | "Preprod", reference?: string) {
  return {
    blockchainIdentifier: reference ?? randomBytes(20).toString("hex"),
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
    ...(source && {
      PaymentSource: {
        network: source,
        policyId: "7e8bdaf2b2b919a3a4b94002cafb50086c0c845fe535d07a77ab7f77",
        smartContractAddress:
          source === "Mainnet"
            ? "addr1_fixture_contract"
            : "addr_test1_fixture_contract",
      },
    }),
  };
}

interface Answer {
  status: number;
  body: { data?: Record<string, unknown>; kind?: string; message?: string };
}

/** One Task event of the Coworker, its background work awaited. */
async function post(
  taskId: string,
  body: unknown,
  network?: Network,
): Promise<Answer> {
  const response = await app.request(`${ORIGIN}/v1/tasks/${taskId}/events`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      authorization: `Bearer ${coworker.token}`,
      ...(network && { [NETWORK_HEADER]: network }),
    },
    body: JSON.stringify(body),
  });
  const answer = { status: response.status, body: await response.json() };
  while (outside.background.length > 0) {
    await Promise.allSettled(outside.background.splice(0));
  }
  return answer;
}

/** Every money row of a payer on one Network. */
async function rows(network: Network, userId: string) {
  const db = networkDb(network);
  return {
    transactions: await db.transaction.findMany({
      where: { userId },
      orderBy: { createdAt: "asc" },
      select: { id: true, amount: true },
    }),
    buckets: await db.creditBucket.count({ where: { userId } }),
    consumptions: await db.creditConsumption.count({
      where: { transaction: { userId } },
    }),
    claims: await db.taskPaymentClaim.findMany({
      where: { transaction: { userId } },
      orderBy: { createdAt: "asc" },
    }),
  };
}

const events = (taskId: string) =>
  prisma.taskEvent.findMany({
    where: { taskId },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      status: true,
      cents: true,
      network: true,
      transactionId: true,
    },
  });

/** The id of the PostgreSQL transaction that wrote a row (`xmin`). */
async function writerOf(
  table: "Transaction" | "task_payment_claim" | "taskEvent",
  id: string,
  network: Network,
) {
  const db = networkDb(network);
  const name =
    table === "taskEvent"
      ? (await import("@sokosumi/database/sql-tables")).sharedTable("taskEvent")
      : createNetworkScope(network).networkTable(table);
  const [row] = await db.$queryRaw<{ xmin: string }[]>`
    SELECT xmin::text AS xmin FROM ${name} WHERE id = ${id}`;
  if (!row) throw new Error(`No ${table} row ${id}`);
  return row.xmin;
}

describe.runIf(enabled)(
  "Cardano and credit-only Task events on the payment's Network",
  () => {
    beforeAll(async () => {
      app = createCoreApp();
      const key = await createCoworkerKey();
      vendorIds.push(key.vendorId);
      const row = await prisma.coworker.findFirstOrThrow({
        where: { vendorId: key.vendorId },
      });
      await prisma.coworker.update({
        where: { id: row.id },
        data: { capabilities: ["tasks"], isWhitelisted: true },
      });
      coworker = { id: row.id, token: key.token };
      await creditCosts();
    }, SETUP_TIMEOUT);

    beforeEach(() => {
      outside.deferPurchase = false;
      outside.create.kind = "ok";
      outside.resolve.kind = "ambiguous";
      outside.node.length = 0;
    });

    afterAll(async () => {
      for (const remove of removals.reverse()) await remove();
      for (const network of NETWORKS) {
        await networkDb(network).taskPaymentClaim.deleteMany({
          where: { transaction: { userId: { in: userIds } } },
        });
      }
      await prisma.task.deleteMany({ where: { id: { in: taskIds } } });
      for (const network of NETWORKS) {
        await networkDb(network).creditBucket.deleteMany({
          where: { userId: { in: userIds } },
        });
        await networkDb(network).transaction.deleteMany({
          where: { userId: { in: userIds } },
        });
      }
      await prisma.workspace.deleteMany({
        where: { userId: { in: userIds } },
      });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      await prisma.coworker.deleteMany({
        where: { vendorId: { in: vendorIds } },
      });
      await prisma.vendor.deleteMany({ where: { id: { in: vendorIds } } });
    }, SETUP_TIMEOUT);

    it(
      "records a Preprod Cardano payment at Preprod's rate with no credits, its debit, event and claim in one transaction",
      async () => {
        for (const [body, header, deferred] of [
          // V1 whose payload names Preprod; V1 without a source and the header.
          [payment("Preprod"), undefined, true],
          [payment(), "preprod", false],
        ] as const) {
          const payer = await owner();
          const taskId = await task(payer);
          outside.node.length = 0;
          outside.deferPurchase = deferred;
          const answer = await post(
            taskId,
            {
              masumiPayment: {
                ...body,
                blockchainIdentifier: body.blockchainIdentifier.toUpperCase(),
              },
            },
            header,
          );
          expect(answer.status).toBe(201);
          expect(answer.body.data?.credits).toBe(3);

          const preprod = await rows("preprod", payer.id);
          const mainnet = await rows("mainnet", payer.id);
          expect(preprod.transactions.map((row) => row.amount)).toEqual([
            -RATE.preprod,
          ]);
          // No credits taken: Preprod has no bucket and no consumption.
          expect([preprod.buckets, preprod.consumptions]).toEqual([0, 0]);
          // Mainnet's wallet is untouched: its one grant.
          expect(mainnet.transactions.map((row) => row.amount)).toEqual([
            credits(10),
          ]);
          expect(mainnet.claims).toEqual([]);

          const [debit] = preprod.transactions;
          const [claim] = preprod.claims;
          const [event] = await events(taskId);
          expect(event).toMatchObject({
            network: "preprod",
            cents: RATE.preprod,
            transactionId: debit?.id,
          });
          // A Preprod debit with no Mainnet row of its id (the test layout
          // has no key to Mainnet's Transaction).
          expect(
            await networkDb("mainnet").transaction.count({
              where: { id: debit?.id },
            }),
          ).toBe(0);
          expect(claim).toMatchObject({
            network: "Preprod",
            blockchainIdentifier: body.blockchainIdentifier.toLowerCase(),
            taskEventId: event?.id,
            transactionId: debit?.id,
          });
          if (!debit || !claim || !event) throw new Error("rows missing");
          if (deferred) {
            // As written by the request: one PostgreSQL transaction wrote the
            // debit, the event and the claim.
            expect(claim.status).toBe("PENDING");
            const writer = await writerOf("Transaction", debit.id, "preprod");
            expect(await writerOf("taskEvent", event.id, "preprod")).toBe(
              writer,
            );
            expect(
              await writerOf("task_payment_claim", claim.id, "preprod"),
            ).toBe(writer);
            expect(outside.node).toEqual([]);
            outside.deferPurchase = false;
            // The deferred worker, as the request starts it, on Preprod's node.
            await expect(
              processTaskPaymentClaim(createNetworkScope("preprod"), claim.id),
            ).resolves.toEqual({
              status: "purchased",
              purchaseId: "purchase-preprod",
            });
          }
          expect((await rows("preprod", payer.id)).claims[0]).toMatchObject({
            status: "PURCHASED",
            externalPurchaseId: "purchase-preprod",
            processingToken: null,
          });
          expect(outside.node).toEqual([
            { network: "preprod", call: "create" },
          ]);
          expect(
            await prisma.notification.count({
              where: { userId: payer.id, kind: NotificationKind.BILLING },
            }),
          ).toBe(0);
        }
      },
      CASE_TIMEOUT,
    );

    it(
      "keeps a funded Mainnet payment on Mainnet, without a source and with the Mainnet header",
      async () => {
        for (const header of [undefined, "mainnet"] as const) {
          const payer = await owner();
          const taskId = await task(payer);
          outside.node.length = 0;
          const answer = await post(
            taskId,
            { masumiPayment: payment() },
            header,
          );
          expect(answer.status).toBe(201);
          const mainnet = await rows("mainnet", payer.id);
          expect(mainnet.transactions.map((row) => row.amount)).toEqual([
            credits(10),
            -RATE.mainnet,
          ]);
          expect(mainnet.consumptions).toBe(1);
          expect(mainnet.claims).toMatchObject([
            { network: "Mainnet", status: "PURCHASED" },
          ]);
          expect((await rows("preprod", payer.id)).transactions).toEqual([]);
          expect((await events(taskId))[0]?.network).toBe("mainnet");
          expect(outside.node).toEqual([
            { network: "mainnet", call: "create" },
          ]);
        }
      },
      CASE_TIMEOUT,
    );

    it(
      "records a credit-only event on Preprod with the same Task transition, and no claim",
      async () => {
        const payer = await owner(0);
        const taskId = await task(payer);
        const answer = await post(
          taskId,
          { credits: 2, status: "COMPLETED" },
          "preprod",
        );
        // An empty Preprod wallet is never short: no OUT_OF_CREDITS pause.
        expect(answer.status).toBe(201);
        expect(answer.body.data).toMatchObject({
          status: "COMPLETED",
          credits: 2,
        });
        expect(
          (await prisma.task.findUniqueOrThrow({ where: { id: taskId } }))
            .status,
        ).toBe("COMPLETED");
        const preprod = await rows("preprod", payer.id);
        expect(preprod.transactions.map((row) => row.amount)).toEqual([
          -credits(2),
        ]);
        expect([preprod.buckets, preprod.consumptions, preprod.claims]).toEqual(
          [0, 0, []],
        );
        expect((await events(taskId))[0]).toMatchObject({
          network: "preprod",
          transactionId: preprod.transactions[0]?.id,
        });

        // The same call on Mainnet without credits pauses the Task, as before.
        const short = await owner(0);
        const shortTask = await task(short);
        const paused = await post(shortTask, { credits: 2 }, "mainnet");
        expect([paused.status, paused.body.kind]).toEqual([
          422,
          "insufficient_balance",
        ]);
      },
      CASE_TIMEOUT,
    );

    it(
      "refuses a reference claimed on the other Network with a final 409 before any money moves, in both directions and across Tasks",
      async () => {
        for (const [first, second] of [
          ["mainnet", "preprod"],
          ["preprod", "mainnet"],
        ] as const) {
          const payer = await owner();
          const reference = randomBytes(20).toString("hex");
          const firstTask = await task(payer);
          const committed = await post(
            firstTask,
            { masumiPayment: payment(undefined, reference) },
            first,
          );
          expect(committed.status).toBe(201);
          // Its event link cleared: the reference still counts.
          await networkDb(first).taskPaymentClaim.updateMany({
            where: { blockchainIdentifier: reference },
            data: { taskEventId: null },
          });
          const before = {
            mainnet: await rows("mainnet", payer.id),
            preprod: await rows("preprod", payer.id),
          };
          outside.node.length = 0;
          const secondTask = await task(payer);
          const refused = await post(
            secondTask,
            // Another casing of the same reference, and another Task.
            { masumiPayment: payment(undefined, reference.toUpperCase()) },
            second,
          );
          expect([refused.status, refused.body.message]).toEqual([
            409,
            "A task payment with this blockchainIdentifier already exists on the other Network",
          ]);
          expect(await events(secondTask)).toEqual([]);
          const after = {
            mainnet: await rows("mainnet", payer.id),
            preprod: await rows("preprod", payer.id),
          };
          expect(after).toEqual(before);
          expect(outside.node).toEqual([]);

          // On the same Network a reused reference keeps today's answer.
          const again = await post(
            secondTask,
            { masumiPayment: payment(undefined, reference) },
            first,
          );
          expect([again.status, again.body.message]).toEqual([
            409,
            "A task payment with this blockchainIdentifier already exists",
          ]);
        }
      },
      CASE_TIMEOUT,
    );

    it(
      "lets only one of two first uses of a reference commit, one per Network, in both orders",
      async () => {
        for (const [held, free] of [
          ["mainnet", "preprod"],
          ["preprod", "mainnet"],
        ] as const) {
          const payer = await owner();
          const reference = randomBytes(20).toString("hex");
          const heldTask = await task(payer);
          const freeTask = await task(payer);
          let reached = () => {};
          const atGate = new Promise<void>((resolve) => {
            reached = resolve;
          });
          let release = () => {};
          outside.held.set(heldTask, {
            reached,
            release: new Promise<void>((resolve) => {
              release = resolve;
            }),
          });
          const first = post(
            heldTask,
            { masumiPayment: payment(undefined, reference) },
            held,
          );
          // Held after its debit, event and claim, inside its transaction.
          await atGate;
          const second = await post(
            freeTask,
            { masumiPayment: payment(undefined, reference.toUpperCase()) },
            free,
          );
          release();
          const answers = [await first, second].map((answer) => answer.status);
          expect(answers.sort()).toEqual([201, 409]);
          const claims = [
            ...(await rows("mainnet", payer.id)).claims,
            ...(await rows("preprod", payer.id)).claims,
          ];
          expect(claims).toHaveLength(1);
          const debits = [
            ...(await rows("mainnet", payer.id)).transactions,
            ...(await rows("preprod", payer.id)).transactions,
          ].filter((row) => row.amount < 0n);
          expect(debits.map((row) => row.id)).toEqual([
            claims[0]?.transactionId,
          ]);
        }
      },
      CASE_TIMEOUT,
    );

    it(
      "closes a refused Preprod purchase with its price and reason, no credit refund, once; keeps an uncertain one recoverable",
      async () => {
        const scope = createNetworkScope("preprod");
        const payer = await owner();
        const taskId = await task(payer);
        outside.create.kind = "transient";
        outside.resolve.kind = "ambiguous";
        expectCoreLog("warn", "Scheduled a retry of a Masumi task purchase", 1);
        try {
          const answer = await post(taskId, {
            masumiPayment: payment("Preprod"),
          });
          expect(answer.status).toBe(201);
          const [pending] = (await rows("preprod", payer.id)).claims;
          expect(pending).toMatchObject({
            status: "PENDING",
            processingToken: null,
            processingStartedAt: null,
            attemptCount: 1,
            failureReason:
              "node says transient; reconciliation: node says ambiguous",
          });
          if (!pending) throw new Error("no claim");

          // The node now refuses it for good.
          outside.node.length = 0;
          outside.resolve.kind = "mismatch";
          await networkDb("preprod").taskPaymentClaim.update({
            where: { id: pending.id },
            data: { nextAttemptAt: new Date(Date.now() - 1000) },
          });
          await expect(
            processTaskPaymentClaim(scope, pending.id),
          ).resolves.toEqual({
            status: "refunded",
            reason: "node says mismatch",
            compensated: true,
          });
          expect(outside.node).toEqual([
            { network: "preprod", call: "resolve" },
          ]);
          const preprod = await rows("preprod", payer.id);
          expect(preprod.claims).toMatchObject([
            {
              status: "REFUNDED",
              failureReason: "node says mismatch",
              refundTransactionId: null,
              processingToken: null,
            },
          ]);
          // The quoted debit stays; no refund row and no bucket.
          expect(preprod.transactions.map((row) => row.amount)).toEqual([
            -RATE.preprod,
          ]);
          expect(preprod.buckets).toBe(0);
          // A repeat restores nothing again, with the refund id still NULL.
          await expect(
            refundFailedTaskPaymentClaim(scope, pending.id, "again"),
          ).resolves.toBe(false);
          expect((await rows("preprod", payer.id)).claims[0]).toMatchObject({
            failureReason: "node says mismatch",
            refundTransactionId: null,
          });
          expect((await rows("mainnet", payer.id)).transactions).toHaveLength(
            1,
          );
        } finally {
          outside.create.kind = "ok";
          outside.resolve.kind = "ambiguous";
        }
      },
      CASE_TIMEOUT,
    );

    it(
      "reads each event's debit from its own Network in the Task detail, the event list and the public Task token",
      async () => {
        const payer = await owner();
        const taskId = await task(payer);
        const apiKey = await createApiKey(payer.id);
        const equalId = randomUUID();
        const preprodOnly = randomUUID();
        const legacy = randomUUID();
        const mainnetDebit = (id: string, amount: bigint) =>
          networkDb("mainnet").transaction.create({
            data: { id, amount, userId: payer.id },
          });
        await mainnetDebit(equalId, -credits(5));
        await networkDb("preprod").transaction.create({
          data: { id: equalId, amount: -credits(7), userId: payer.id },
        });
        await networkDb("preprod").transaction.create({
          data: { id: preprodOnly, amount: -credits(11), userId: payer.id },
        });
        await mainnetDebit(legacy, -credits(2));
        const at = (minute: number) =>
          new Date(Date.UTC(2026, 10, 29, 9, minute));
        await prisma.taskEvent.createMany({
          data: [
            // Mainnet's debit of an id Preprod also has.
            {
              taskId,
              comment: "a",
              cents: credits(5),
              transactionId: equalId,
              network: "mainnet",
              createdAt: at(1),
            },
            {
              taskId,
              comment: "b",
              cents: credits(7),
              transactionId: equalId,
              network: "preprod",
              createdAt: at(2),
            },
            {
              taskId,
              comment: "c",
              cents: credits(11),
              transactionId: preprodOnly,
              network: "preprod",
              createdAt: at(3),
            },
            // Written before the column: no Network, no cents.
            {
              taskId,
              comment: "d",
              cents: null,
              transactionId: legacy,
              network: null,
              createdAt: at(4),
            },
            // A quote with no charge, and an event with neither.
            {
              taskId,
              comment: "e",
              cents: credits(13),
              transactionId: null,
              network: null,
              createdAt: at(5),
            },
            { taskId, comment: "f", createdAt: at(6) },
          ],
        });
        // A legacy Mainnet Job of the Task, shown by the public token.
        const agentId = `post-network-${randomUUID()}`;
        await networkDb("mainnet").agent.create({
          data: {
            id: agentId,
            name: "Public Job agent",
            blockchainIdentifier: agentId,
            isShown: true,
            uptimeCount: 0,
            uptimeCheckCount: 0,
            lastUptimeCheck: new Date(),
            pricing: { create: { id: agentId, pricingType: "FREE" } },
          },
        });
        const jobId = randomUUID();
        await networkDb("mainnet").job.create({
          data: {
            id: jobId,
            name: "Public Mainnet Job",
            agentId,
            agentJobId: jobId,
            jobType: "FREE",
            workspaceId: payer.workspaceId,
            ownerId: payer.id,
            taskId,
            events: { create: { status: "COMPLETED" } },
          },
        });
        removals.push(async () => {
          await networkDb("mainnet").job.deleteMany({ where: { id: jobId } });
          await networkDb("mainnet").agent.deleteMany({
            where: { id: agentId },
          });
        });
        const token = `post-network-${randomUUID()}`;
        await prisma.publicShare.create({ data: { taskId, token } });

        const read = (path: string) =>
          app.request(`${ORIGIN}/v1${path}`, {
            headers: { authorization: `Bearer ${apiKey}` },
          });
        const detail = await read(`/tasks/${taskId}`);
        expect(detail.status).toBe(200);
        const { data: shown } = await detail.json();
        // Mainnet's total: its debit of the equal id and the legacy one.
        expect(shown.credits).toBe(7);
        expect(
          shown.events
            .filter((event: { comment: string | null }) => event.comment)
            .map((event: { credits: number | null }) => event.credits),
        ).toEqual([5, 7, 11, null, 13, null]);
        // The request names Mainnet: its Jobs (slice 25-2).
        expect(shown.jobs.map((job: { id: string }) => job.id)).toEqual([
          jobId,
        ]);

        const list = await read(`/tasks/${taskId}/events`);
        expect(list.status).toBe(200);

        // The debit each reader is handed, from the event's own Network: the
        // Preprod event of the equal id gets Preprod's 7, not Mainnet's 5. No
        // response shows a Preprod event's debit (`taskEventCountsOn`), so it
        // is read here.
        const events = await prisma.taskEvent.findMany({
          where: { taskId },
          orderBy: { createdAt: "asc" },
          select: { comment: true, transactionId: true, network: true },
        });
        expect(
          (await withTaskEventTransactions(prisma, events)).map((event) => [
            event.comment,
            event.transaction?.amount ?? null,
          ]),
        ).toEqual([
          ["a", -credits(5)],
          ["b", -credits(7)],
          ["c", -credits(11)],
          ["d", -credits(2)],
          ["e", null],
          ["f", null],
        ]);

        const shared = await app.request(`${ORIGIN}/v1/share/${token}`);
        expect(shared.status).toBe(200);
        const { data: publicTask } = await shared.json();
        expect(
          publicTask.task.events.map(
            (event: { comment: string; credits: number | null }) => [
              event.comment,
              event.credits,
            ],
          ),
        ).toEqual([
          ["a", 5],
          ["b", 7],
          ["c", 11],
          // The legacy event's credits come from Mainnet's debit.
          ["d", 2],
          ["e", 13],
          ["f", null],
        ]);
        expect(publicTask.task.jobs).toMatchObject([
          { id: jobId, name: "Public Mainnet Job", status: "completed" },
        ]);

        // A private Task's token is still unknown.
        await prisma.task.update({
          where: { id: taskId },
          data: { visibility: TaskVisibility.PRIVATE },
        });
        expect((await app.request(`${ORIGIN}/v1/share/${token}`)).status).toBe(
          404,
        );
        await prisma.publicShare.deleteMany({ where: { token } });
      },
      CASE_TIMEOUT,
    );
  },
);
