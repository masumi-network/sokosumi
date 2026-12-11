/**
 * A Task x402 payment's charge and its link (`task_event_charge`), over HTTP
 * with a real Coworker key on a real PostgreSQL (ticket 54, slice 2).
 *
 * - A fresh payment writes one link in the charge's transaction, the
 *   statement directly after the charge event's insert and before the payment
 *   row's. The pause event of an insufficient balance gets none.
 * - A replay of the same key, in any state of its payment, writes no second
 *   link.
 * - A refused and refunded payment keeps its link to the original debit, as
 *   the event's column does.
 * - A statement that fails after the link leaves no event, debit, link or
 *   payment row.
 *
 * Before the first case the database holds charged events of the shape
 * releases before the link wrote (`seedChargesWithoutLinks`): no tag and no
 * link, tagged `mainnet` and no link, and on the split layout a debit under
 * the same id on both Networks. They stay unlinked.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… [DATABASE_SCHEMA_*=… SPLIT_LAYOUT_RUN=must-pass] pnpm --filter core test src/services/task-x402-payment-charge-link.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { randomBytes, randomUUID } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { err, ok } from "neverthrow";
import type { Pool, PoolClient } from "pg";
import { privateKeyToAccount } from "viem/accounts";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { readinessKey } from "@/lib/agent-catalog/readiness";

await vi.hoisted(async () => {
  const { useHistoricalTaskEventDatabase } = await import(
    "@/test/historical-task-event-database"
  );
  await useHistoricalTaskEventDatabase();
});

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

const outside = await vi.hoisted(async () => ({
  chargeContext: new (await import("node:async_hooks")).AsyncLocalStorage<
    Set<string>
  >(),
  background: [] as Promise<unknown>[],
  pool: undefined as Pool | undefined,
  payX402: vi.fn(),
  /** Whether a statement is a link insert: set once the helper is loaded. */
  isLink: (_sql: string): boolean => false,
  /** The next link insert is followed by a statement PostgreSQL fails. */
  failAfterLink: false,
  lockedReplay: undefined as ((pid: number) => Promise<void>) | undefined,
  preflight: undefined as (() => Promise<void>) | undefined,
  chargeTransactions: undefined as Set<string> | undefined,
}));
vi.mock("@vercel/functions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vercel/functions")>();
  const { observePool } = await import("@/test/spend-comparison");
  return {
    ...actual,
    waitUntil: (promise: Promise<unknown>) => {
      outside.background.push(promise);
    },
    attachDatabasePool: (pool: Pool) => {
      outside.pool = pool;
      observePool(pool);
      pool.on("connect", (client: PoolClient) => {
        const run = client.query.bind(client) as (
          ...args: unknown[]
        ) => Promise<unknown>;
        (client as { query: unknown }).query = async (...args: unknown[]) => {
          const [first] = args;
          const text =
            typeof first === "string"
              ? first
              : ((first as { text?: string } | undefined)?.text ?? "");
          const sample = outside.chargeContext.getStore();
          if (sample) {
            const { rows } = (await run(
              "SELECT pg_backend_pid()::text || '/' || pg_current_xact_id()::text AS identity",
            )) as { rows: { identity: string }[] };
            sample.add(rows[0]!.identity);
          }
          const result = await run(...args);
          if (
            outside.lockedReplay &&
            text.includes("task_x402_payment") &&
            text.includes("FOR UPDATE")
          ) {
            const locked = outside.lockedReplay;
            outside.lockedReplay = undefined;
            const { rows } = (await run("SELECT pg_backend_pid() AS pid")) as {
              rows: { pid: number }[];
            };
            await locked(rows[0]!.pid);
          }
          if (outside.failAfterLink && outside.isLink(text)) {
            outside.failAfterLink = false;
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
vi.mock("@/lib/db/transaction", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db/transaction")>();
  return {
    ...actual,
    serializableTransaction<T>(
      work: (tx: Prisma.TransactionClient) => Promise<T>,
      message: string,
      timing?: import("@/lib/db/transaction").TransactionTiming,
    ) {
      const sample = outside.chargeTransactions;
      return actual.serializableTransaction(
        sample
          ? (tx) => outside.chargeContext.run(sample, () => work(tx))
          : work,
        message,
        timing,
      );
    },
  };
});
vi.mock("@/lib/agent-catalog/availability", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/agent-catalog/availability")>();
  return {
    ...actual,
    requireRates: (async (...args) => {
      const rates = await actual.requireRates(...args);
      await outside.preflight?.();
      return rates;
    }) satisfies typeof actual.requireRates,
  };
});
vi.mock("@/clients/masumi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/masumi")>()),
  masumiClients: () => ({ payment: { payX402: outside.payX402 } }),
}));
vi.mock("@/helpers/billing-notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/billing-notifications")>()),
  notifyLowBalanceAfterCharge: vi.fn(async () => undefined),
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

import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import * as transactions from "@/lib/db/transaction";
import { PARKED_IDENTIFIER_PREFIX } from "@/services/agent-sync.consolidation";
import {
  assertCurrentChargeLinks,
  chargeLinkNetwork,
  chargeLinksOf,
  insertedInto,
  LINK_NETWORKS,
  physicalTaskEvents,
  seedChargesWithoutLinks,
  withEventColumnPrivileges,
  withoutChargeLinks,
} from "@/test/charge-link";
import { observing, statements } from "@/test/spend-comparison";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";
import { createCoreApp, ORIGIN, signIn } from "@/test-fixtures/core-session";
import {
  coworkerOf,
  creditCosts,
  credits,
  made,
  networkDb,
  owner,
  removeMade,
  task,
} from "@/test-fixtures/preprod-task-payment";
import { finalizeVerifiedTaskX402Payment } from "./task-x402-payment.finalize";
import {
  refundVerifiedTaskX402Payment,
  resolvePendingTaskX402Payment,
} from "./task-x402-payment.refund";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

const SETUP_TIMEOUT = 60_000;
const CASE_TIMEOUT = 60_000;
const CHAIN = {
  caip2Network: "eip155:8453",
  asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
  name: "USD Coin",
};
const PAY_TO = "0x1111111111111111111111111111111111111111";
/** The managed wallet the fixture's node signs with. */
const PAYER = privateKeyToAccount(`0x${"01".repeat(32)}`);
/** What the Agent asks: 2 USDC, at 1 credit per USDC. */
const ASKED = 2_000_000n;
const READINESS = { key: readinessKey("mainnet", "x402") };

const record = made();
let app: ReturnType<typeof createCoreApp>;
let coworker: { id: string; token: string };
let agentId: string;
let started: Date;
let unlinked: Awaited<ReturnType<typeof seedChargesWithoutLinks>>;

const NO_LINKS = Object.fromEntries(
  LINK_NETWORKS.map((network) => [network, []]),
);
const accepted = {
  scheme: "exact",
  network: CHAIN.caip2Network,
  asset: CHAIN.asset,
  amount: String(ASKED),
  payTo: PAY_TO,
  maxTimeoutSeconds: 60,
  extra: { name: CHAIN.name, version: "2" },
};

/** The request that pays the Agent's 402 under a new key. */
const demand = () => ({
  idempotencyKey: `charge-link:${randomUUID()}`,
  agentId,
  paymentRequired: { x402Version: 2, accepts: [accepted] },
});

/** A payTo the Agent did not register. */
const OTHER_PAY_TO = "0x2222222222222222222222222222222222222222";
/**
 * Shaped like Exa's live 402: Base USDC at one price to two payTos, the
 * unregistered one first, once under Circle's gateway domain.
 */
const offeringOtherPayTo = () => ({
  ...demand(),
  paymentRequired: {
    x402Version: 2,
    accepts: [
      { ...accepted, payTo: OTHER_PAY_TO },
      {
        ...accepted,
        payTo: OTHER_PAY_TO,
        extra: { name: "GatewayWalletBatched", version: "1" },
      },
      accepted,
    ],
  },
});
/** What the node was asked to sign, per call. */
const forwarded = () =>
  outside.payX402.mock.calls.map(
    ([request]) =>
      (request as { paymentRequired: { accepts: unknown } }).paymentRequired
        .accepts,
  );

/** The node's answer with a real EIP-3009 authorization, which Core verifies. */
async function signed() {
  const nonce = `0x${randomBytes(32).toString("hex")}` as const;
  const validBefore = Math.floor(Date.now() / 1000) + 60;
  const signature = await PAYER.signTypedData({
    domain: {
      name: CHAIN.name,
      version: "2",
      chainId: Number(CHAIN.caip2Network.split(":")[1]),
      verifyingContract: CHAIN.asset as `0x${string}`,
    },
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: {
      from: PAYER.address,
      to: PAY_TO,
      value: ASKED,
      validAfter: 0n,
      validBefore: BigInt(validBefore),
      nonce,
    },
  });
  const authorization = {
    from: PAYER.address.toLowerCase(),
    to: PAY_TO,
    value: String(ASKED),
    validAfter: "0",
    validBefore: String(validBefore),
    nonce,
  };
  return ok({
    attemptId: "fixture-attempt",
    payer: PAYER.address.toLowerCase(),
    caip2Network: CHAIN.caip2Network,
    asset: CHAIN.asset,
    amount: String(ASKED),
    payTo: PAY_TO,
    xPaymentHeader: Buffer.from(
      JSON.stringify({
        x402Version: 2,
        accepted,
        payload: { signature, authorization },
      }),
    ).toString("base64"),
    paymentPayload: { payload: { authorization } },
    paymentPayloadHash: `0x${randomBytes(32).toString("hex")}`,
    paymentIdentifier: null,
  });
}
const refused = err({
  kind: "refused",
  status: 400,
  message: "fixture refusal",
  nodeMessage: "fixture refusal",
});
const lost = err({ kind: "ambiguous", message: "fixture lost answer" });

async function payAnswer(
  taskId: string,
  body: unknown,
  header?: "mainnet" | "preprod",
) {
  const response = await app.request(
    `${ORIGIN}/v1/tasks/${taskId}/x402-payments`,
    {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
        authorization: `Bearer ${coworker.token}`,
        ...(header && { "X-Sokosumi-Network": header }),
      },
      body: JSON.stringify(body),
    },
  );
  const answer = (await response.json()) as { kind?: string; message?: string };
  return {
    status: response.status,
    kind: answer.kind,
    message: answer.kind ? answer.message : undefined,
  };
}

async function pay(taskId: string, body: unknown) {
  const answer = await payAnswer(taskId, body);
  await drainRequests();
  return answer.status;
}

async function drainRequests() {
  while (outside.background.length > 0) {
    await Promise.allSettled(outside.background.splice(0));
  }
}

/** A payer's debits, a Task's events with their links, and its payment rows. */
async function written(payerId: string, taskId: string) {
  const events = await physicalTaskEvents(taskId);
  return {
    debits: (
      await networkDb("mainnet").transaction.findMany({
        where: { userId: payerId, amount: { lt: 0n } },
        select: { id: true },
      })
    ).map((debit) => debit.id),
    events,
    links: await chargeLinksOf(events.map((event) => event.id)),
    payments: await networkDb("mainnet").taskX402Payment.findMany({
      where: { taskId },
      select: { status: true, taskEventId: true, transactionId: true },
    }),
  };
}

/** One debit, its charge event, the event's link and the payment row, all naming each other. */
async function expectOneLinkedCharge(
  payerId: string,
  taskId: string,
  status: string,
) {
  const rows = await written(payerId, taskId);
  const [debit] = rows.debits;
  const [event] = rows.events;
  expect(rows).toEqual({
    debits: [debit],
    events: [
      { id: event?.id, status: null, transactionId: null, network: "mainnet" },
    ],
    links: {
      ...NO_LINKS,
      mainnet: [{ taskEventId: event?.id, transactionId: debit }],
    },
    payments: [{ status, taskEventId: event?.id, transactionId: debit }],
  });
  expect(debit).toEqual(expect.any(String));
}

describe.runIf(enabled)("A Task x402 payment's charge and its link", () => {
  beforeAll(async () => {
    outside.isLink = (sql) => chargeLinkNetwork(sql) !== undefined;
    app = createCoreApp();
    coworker = await coworkerOf(record);

    // The Agent's chain and asset are buy-side ready and priced.
    const kept = await prisma.syncMetadata.findUnique({ where: READINESS });
    const cursorId = JSON.stringify([
      {
        caip2Network: CHAIN.caip2Network,
        asset: CHAIN.asset,
        decimals: 6,
        evmWalletId: "fixture-wallet",
        evmWalletAddress: PAYER.address.toLowerCase(),
      },
    ]);
    await prisma.syncMetadata.upsert({
      where: READINESS,
      create: { ...READINESS, cursorId, lastSyncedAt: new Date() },
      update: { cursorId, lastSyncedAt: new Date() },
    });
    record.removals.push(() =>
      kept
        ? prisma.syncMetadata.update({ where: READINESS, data: kept })
        : prisma.syncMetadata.deleteMany({ where: READINESS }),
    );
    const db = networkDb("mainnet");
    const unit = `${CHAIN.caip2Network}/erc20:${CHAIN.asset}`;
    if (!(await db.creditCost.findFirst({ where: { unit } }))) {
      await creditCosts(record, ["mainnet"], unit);
    }
    const ids = { agent: randomUUID(), pricing: randomUUID() };
    agentId = ids.agent;
    record.removals.push(async () => {
      await db.agent.deleteMany({ where: { id: ids.agent } });
      await db.agentPricing.deleteMany({ where: { id: ids.pricing } });
    });
    await db.agent.create({
      data: {
        id: ids.agent,
        blockchainIdentifier: randomUUID(),
        type: "X402",
        name: "Charge link fixture",
        description: "Fixture",
        isShown: true,
        lastUptimeCheck: new Date(),
        uptimeCount: 1,
        uptimeCheckCount: 1,
        x402ResourcesUrl: "https://agent.example.com/.well-known/x402",
        pricing: { create: { id: ids.pricing, pricingType: "UNKNOWN" } },
        paymentSources: {
          create: {
            sourceIndex: 0,
            chain: "EVM",
            network: CHAIN.caip2Network,
            scheme: "exact",
            payTo: PAY_TO,
            address: CHAIN.asset,
            pricingType: "FIXED",
            amounts: {
              create: { unit: CHAIN.asset, amount: ASKED, decimals: 6 },
            },
          },
        },
      },
    });

    const payer = await owner(record, 0);
    unlinked = await seedChargesWithoutLinks(
      await task(record, payer, coworker.id),
      payer.id,
    );
    record.removals.push(unlinked.remove);
    started = new Date();
  }, SETUP_TIMEOUT);

  beforeEach(() => {
    outside.payX402.mockReset();
    outside.failAfterLink = false;
  });

  afterAll(async () => {
    const db = networkDb("mainnet");
    const payments = await db.taskX402Payment.findMany({
      where: { taskId: { in: record.taskIds } },
      select: { id: true },
    });
    await db.taskX402PaymentAction.deleteMany({
      where: { paymentId: { in: payments.map((payment) => payment.id) } },
    });
    await db.taskX402Payment.deleteMany({
      where: { taskId: { in: record.taskIds } },
    });
    await removeMade(record);
  }, SETUP_TIMEOUT);

  describe("on the payment Network", () => {
    it(
      "serves a fresh x402 receipt with access to the live event columns",
      async () => {
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
        outside.payX402.mockImplementation(signed);
        await withEventColumnPrivileges(outside.pool!, async () => {
          expect(await pay(taskId, demand())).toBe(200);
          await expectOneLinkedCharge(payer.id, taskId, "VERIFIED");
        });
      },
      CASE_TIMEOUT,
    );

    it(
      "writes one link for a fresh payment, directly after its charge event and before its payment row, and none on its replay",
      async () => {
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
        const body = demand();
        outside.payX402.mockImplementation(signed);

        const { outcome, log } = await observing(() => pay(taskId, body));
        expect(outcome).toBe(200);
        await expectOneLinkedCharge(payer.id, taskId, "VERIFIED");
        const sent = statements(log, { asSent: true });
        const { links } = await withoutChargeLinks(
          sent.transactions,
          "mainnet",
        );
        expect(links).toHaveLength(1);
        expect(
          sent.outsideTransactions.filter(({ sql }) => chargeLinkNetwork(sql)),
        ).toEqual([]);
        const transaction = sent.transactions.find((statements_) =>
          statements_.some(({ sql }) => chargeLinkNetwork(sql)),
        );
        if (!transaction) throw new Error("no charge transaction");
        const inserts = await insertedInto(transaction);
        const link = transaction.findIndex(({ sql }) => chargeLinkNetwork(sql));
        expect({
          first: transaction[0]?.sql,
          isolation: transaction[1]?.sql,
          last: transaction.at(-1)?.sql,
          event: inserts.indexOf("taskEvent"),
          linkTable: inserts[link],
          paymentRow: inserts.indexOf("task_x402_payment"),
        }).toEqual({
          first: "BEGIN",
          isolation: "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE",
          last: "COMMIT",
          event: link - 1,
          linkTable: "task_event_charge",
          paymentRow: link + 1,
        });

        // The verified payment replayed under its key.
        const replay = await observing(() => pay(taskId, body));
        expect(replay.outcome).toBe(200);
        expect(
          replay.log.filter(({ text }) => chargeLinkNetwork(text)),
        ).toEqual([]);
        await expectOneLinkedCharge(payer.id, taskId, "VERIFIED");
      },
      CASE_TIMEOUT,
    );

    it.runIf(onSplitLayout)(
      "stores the creation and lease timestamps in a non-UTC session",
      async () => {
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
        const body = demand();
        const table =
          createNetworkScope("mainnet").networkTable("task_x402_payment");
        const observed: {
          sameCreationTime: boolean;
          updatedDuringLease: boolean;
        }[] = [];
        const serializable = transactions.serializableTransaction;
        const spy = vi
          .spyOn(transactions, "serializableTransaction")
          .mockImplementation((work, message, timing) =>
            serializable(
              async (tx) => {
                await tx.$executeRaw`SET LOCAL TIME ZONE 'Asia/Tokyo'`;
                const result = await work(tx);
                observed.push(
                  ...(await tx.$queryRaw<typeof observed>`
                    SELECT "createdAt" = "updatedAt" AS "sameCreationTime",
                           "updatedAt" BETWEEN "processingAt" AND "signRiskExpiresAt" AS "updatedDuringLease"
                    FROM ${table} WHERE "taskId" = ${taskId}`),
                );
                return result;
              },
              message,
              timing,
            ),
          );
        try {
          outside.payX402.mockResolvedValue(lost);
          expect(await pay(taskId, body)).toBe(502);
          expect(observed).toEqual([
            { sameCreationTime: true, updatedDuringLease: true },
          ]);
          await networkDb("mainnet").taskX402Payment.updateMany({
            where: { taskId },
            data: { processingAt: new Date(Date.now() - 60 * 60_000) },
          });
          outside.payX402.mockImplementation(signed);
          expect(await pay(taskId, body)).toBe(200);
          expect(observed.map((row) => row.updatedDuringLease)).toEqual([
            true,
            true,
          ]);
        } finally {
          spy.mockRestore();
        }
      },
      CASE_TIMEOUT,
    );

    it(
      "writes no second link while a payment is pending, leased or signed on replay",
      async () => {
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
        const body = demand();

        outside.payX402.mockResolvedValue(lost);
        expect(await pay(taskId, body)).toBe(502);
        await expectOneLinkedCharge(payer.id, taskId, "PENDING");

        // While the first request's lease holds.
        expect(await pay(taskId, body)).toBe(409);
        await expectOneLinkedCharge(payer.id, taskId, "PENDING");

        await networkDb("mainnet").taskX402Payment.updateMany({
          where: { taskId, status: "PENDING" },
          data: { processingAt: new Date(Date.now() - 60 * 60_000) },
        });
        outside.payX402.mockImplementation(signed);
        expect(await pay(taskId, body)).toBe(200);
        await expectOneLinkedCharge(payer.id, taskId, "VERIFIED");
      },
      CASE_TIMEOUT,
    );

    it(
      "pays the registered entry of a 402 that offers another payTo on the same pair, forwards it alone, and replays the key to the stored payment",
      async () => {
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
        const body = offeringOtherPayTo();
        outside.payX402.mockImplementation(signed);

        expect(await pay(taskId, body)).toBe(200);
        expect(await pay(taskId, body)).toBe(200);
        expect(forwarded()).toEqual([[accepted]]);
        await expectOneLinkedCharge(payer.id, taskId, "VERIFIED");
      },
      CASE_TIMEOUT,
    );

    it(
      "re-signs a pending payment under its key when the 402's entries for another payTo change",
      async () => {
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
        const body = offeringOtherPayTo();

        outside.payX402.mockResolvedValue(lost);
        expect(await pay(taskId, body)).toBe(502);
        await expectOneLinkedCharge(payer.id, taskId, "PENDING");

        await networkDb("mainnet").taskX402Payment.updateMany({
          where: { taskId, status: "PENDING" },
          data: { processingAt: new Date(Date.now() - 60 * 60_000) },
        });
        outside.payX402.mockImplementation(signed);
        const [other] = body.paymentRequired.accepts;
        const replay = {
          ...body,
          paymentRequired: {
            x402Version: 2,
            accepts: [{ ...other, amount: "1000000000" }, accepted],
          },
        };
        expect(await pay(taskId, replay)).toBe(200);
        expect(forwarded()).toEqual([[accepted], [accepted]]);
        await expectOneLinkedCharge(payer.id, taskId, "VERIFIED");
      },
      CASE_TIMEOUT,
    );

    it.each([0, 1])(
      "charges concurrent first uses of a key once when request %i proceeds first",
      async (winner) => {
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
        const body = demand();
        const arrivals = [
          Promise.withResolvers<void>(),
          Promise.withResolvers<void>(),
        ];
        const releases = [
          Promise.withResolvers<void>(),
          Promise.withResolvers<void>(),
        ];
        let arrived = 0;
        outside.preflight = () => {
          const index = arrived++;
          arrivals[index]!.resolve();
          if (arrived === 2) outside.preflight = undefined;
          return releases[index]!.promise;
        };
        const signing = Promise.withResolvers<void>();
        const finish = Promise.withResolvers<void>();
        outside.payX402.mockImplementation(async () => {
          signing.resolve();
          await finish.promise;
          return signed();
        });
        const calls = [payAnswer(taskId, body)];
        try {
          await Promise.race([arrivals[0]!.promise, calls[0]]);
          calls.push(payAnswer(taskId, body));
          await Promise.race([arrivals[1]!.promise, Promise.all(calls)]);
          releases[winner]!.resolve();
          await Promise.race([signing.promise, calls[winner]]);
          releases[1 - winner]!.resolve();
          const loser = await calls[1 - winner]!;
          expect(loser.status).toBe(409);
          expect(loser.kind).toBe("x402_payment_key_in_flight");
          expect(
            loser.message ===
              "Another request is already signing this x402 payment. Wait for it to finish, then retry with the SAME idempotencyKey; a new key would charge twice.",
          ).toBe(true);
          finish.resolve();
          expect((await calls[winner]!).status).toBe(200);
          expect(outside.payX402).toHaveBeenCalledTimes(1);
          await expectOneLinkedCharge(payer.id, taskId, "VERIFIED");
        } finally {
          outside.preflight = undefined;
          for (const release of releases) release.resolve();
          finish.resolve();
          await Promise.allSettled(calls);
          await drainRequests();
        }
      },
      CASE_TIMEOUT,
    );

    it(
      "reports a payment key collision without a second charge",
      async () => {
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
        outside.payX402.mockImplementation(signed);
        expect(await pay(taskId, demand())).toBe(200);
        const pool = outside.pool!;
        const schema = testSchemaNames().DATABASE_SCHEMA_MAINNET;
        const table = `"${schema}".task_x402_payment`;
        await pool.query(`CREATE FUNCTION "${schema}".test_collide_payment_key() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN
          SELECT p."idempotencyKey" INTO STRICT NEW."idempotencyKey" FROM ${table} p WHERE p."taskId" = NEW."taskId";
          RETURN NEW;
        END $$`);
        try {
          await pool.query(`CREATE TRIGGER test_collide_key BEFORE INSERT ON ${table}
          FOR EACH ROW EXECUTE FUNCTION "${schema}".test_collide_payment_key()`);
          const result = await payAnswer(taskId, demand());
          expect(result.status).toBe(409);
          expect(result.kind).toBe("x402_payment_key_in_flight");
          expect(
            result.message ===
              "An x402 payment with this idempotencyKey is already in flight for this task",
          ).toBe(true);
          await expectOneLinkedCharge(payer.id, taskId, "VERIFIED");
          expect(outside.payX402).toHaveBeenCalledTimes(1);
        } finally {
          await pool.query(
            `DROP TRIGGER IF EXISTS test_collide_key ON ${table}`,
          );
          await pool.query(
            `DROP FUNCTION "${schema}".test_collide_payment_key()`,
          );
        }
      },
      CASE_TIMEOUT,
    );

    it(
      "orders verified replay and goodwill on the payment row",
      async () => {
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
        const body = demand();
        outside.payX402.mockImplementation(signed);
        expect(await pay(taskId, body)).toBe(200);
        const payment = await networkDb(
          "mainnet",
        ).taskX402Payment.findFirstOrThrow({
          where: { taskId },
          select: { id: true },
        });
        const reached = Promise.withResolvers<number>();
        const release = Promise.withResolvers<void>();
        outside.lockedReplay = (pid) => {
          reached.resolve(pid);
          return release.promise;
        };
        const replay = pay(taskId, body);
        const scope = createNetworkScope("mainnet");
        const goodwill = () =>
          refundVerifiedTaskX402Payment(scope, {
            paymentId: payment.id,
            operatorId: payer.id,
            reason: "support_adjustment",
          });
        let refund: ReturnType<typeof goodwill> | undefined;
        try {
          const pid = await Promise.race([
            reached.promise,
            replay.then(() => {
              throw new Error("Replay ended before its row lock");
            }),
          ]);
          refund = goodwill();
          let waiting = false;
          while (!waiting) {
            waiting = await Promise.race([
              outside
                .pool!.query<{ waiting: boolean }>(
                  `SELECT EXISTS (SELECT 1 FROM pg_locks WHERE NOT granted AND $1::integer = ANY(pg_blocking_pids(pid))) AS waiting`,
                  [pid],
                )
                .then(({ rows }) => rows[0]!.waiting),
              refund.then(() => {
                throw new Error(
                  "Refund completed before replay released its lock",
                );
              }),
            ]);
          }
          release.resolve();
          expect(await replay).toBe(200);
          expect((await refund).status).toBe("refunded");
          expect(await pay(taskId, body)).toBe(409);
          await expectOneLinkedCharge(payer.id, taskId, "REFUNDED");
        } finally {
          outside.lockedReplay = undefined;
          release.resolve();
          await Promise.allSettled([replay, refund]);
        }
      },
      CASE_TIMEOUT,
    );

    it.each(["finalize", "resolve"] as const)(
      "preserves the first terminal outcome when %s completes first",
      async (first) => {
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
        const body = demand();
        outside.payX402.mockResolvedValue(lost);
        expect(await pay(taskId, body)).toBe(502);
        const scope = createNetworkScope("mainnet");
        const { id } = await scope.networkDb.taskX402Payment.findFirstOrThrow({
          where: { taskId },
          select: { id: true },
        });
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
          vi.setSystemTime(Date.now() + 7 * 86_400_000);
          const receipt = (await signed())._unsafeUnwrap();
          const finalize = () =>
            finalizeVerifiedTaskX402Payment(
              scope,
              id,
              receipt,
              {
                x402Version: 2,
                ...CHAIN,
                domainName: CHAIN.name,
                domainVersion: "2",
                scheme: accepted.scheme,
                amount: accepted.amount,
                payTo: PAY_TO,
                maxTimeoutSeconds: accepted.maxTimeoutSeconds,
                assetTransferMethod: null,
                sourceRequirement: accepted,
                evmWalletAddress: PAYER.address.toLowerCase(),
              },
              taskId,
            );
          const resolve = () =>
            resolvePendingTaskX402Payment(scope, {
              paymentId: id,
              operatorId: payer.id,
              reason: "node_unreachable",
            });
          if (first === "finalize") {
            await finalize();
            expect((await resolve()).status).toBe("not_resolvable");
            await expectOneLinkedCharge(payer.id, taskId, "VERIFIED");
          } else {
            expect((await resolve()).status).toBe("resolved");
            const consumed = await finalize().then(
              () => false,
              (error: { status?: number; cause?: { kind?: string } }) =>
                error.status === 409 &&
                error.cause?.kind === "x402_payment_key_consumed",
            );
            expect(consumed).toBe(true);
            await expectOneLinkedCharge(payer.id, taskId, "REFUNDED");
          }
        } finally {
          vi.useRealTimers();
        }
      },
      CASE_TIMEOUT,
    );

    it.runIf(onSplitLayout)(
      "refuses another Network before reading an operator's payment",
      async () => {
        const payer = await owner(record);
        const { email } = await prisma.user.update({
          where: { id: payer.id },
          data: { role: "admin" },
          select: { email: true },
        });
        const cookie = await signIn(app, email);
        const taskId = await task(record, payer, coworker.id);
        outside.payX402.mockImplementation(signed);
        expect(await pay(taskId, demand())).toBe(200);
        const { id } = await networkDb(
          "mainnet",
        ).taskX402Payment.findFirstOrThrow({
          where: { taskId },
          select: { id: true },
        });
        const act = async (
          paymentId: string,
          action: "refund" | "resolve",
          header?: "mainnet" | "preprod",
        ) =>
          app.request(
            `${ORIGIN}/v1/admin/task-x402-payments/${paymentId}/${action}`,
            {
              method: "POST",
              headers: {
                cookie,
                origin: ORIGIN,
                "content-type": "application/json",
                ...(header && { "X-Sokosumi-Network": header }),
              },
              body: JSON.stringify({
                reason:
                  action === "refund"
                    ? "support_adjustment"
                    : "node_unreachable",
              }),
            },
          );
        for (const action of ["refund", "resolve"] as const) {
          const { outcome, log } = await observing(() =>
            act(id, action, "preprod"),
          );
          if ("threw" in outcome) throw new Error("Missing operator response");
          expect(outcome.status).toBe(403);
          expect((await outcome.json()).kind).toBe("network_mismatch");
          expect(
            log.some(({ text }) => text.includes("task_x402_payment")),
          ).toBe(false);
        }
        await expectOneLinkedCharge(payer.id, taskId, "VERIFIED");
        expect(
          await networkDb("mainnet").taskX402PaymentAction.count({
            where: { paymentId: id },
          }),
        ).toBe(0);
        for (const header of [undefined, "mainnet"] as const) {
          for (const action of ["refund", "resolve"] as const) {
            const nextTask = await task(record, payer, coworker.id);
            if (action === "refund") outside.payX402.mockImplementation(signed);
            else outside.payX402.mockResolvedValue(lost);
            expect(await pay(nextTask, demand())).toBe(
              action === "refund" ? 200 : 502,
            );
            const db = networkDb("mainnet");
            const payment = await db.taskX402Payment.findFirstOrThrow({
              where: { taskId: nextTask },
              select: { id: true },
            });
            if (action === "resolve") {
              const past = new Date(Date.now() - 7 * 86_400_000);
              await db.taskX402Payment.update({
                where: { id: payment.id },
                data: { processingAt: past, signRiskExpiresAt: past },
              });
            }
            expect((await act(payment.id, action, header)).status).toBe(200);
            expect(
              await db.taskX402Payment.count({
                where: {
                  id: payment.id,
                  status: "REFUNDED",
                  refundTransactionId: { not: null },
                },
              }),
            ).toBe(1);
            expect(
              await db.taskX402PaymentAction.count({
                where: { paymentId: payment.id, action },
              }),
            ).toBe(1);
          }
        }
      },
      CASE_TIMEOUT,
    );

    it.runIf(onSplitLayout)(
      "validates the payment Network before reading its row",
      async () => {
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
        const body = demand();
        const testnet = {
          ...body,
          paymentRequired: {
            x402Version: 2,
            accepts: [{ ...accepted, network: "eip155:84532" }],
          },
        };
        for (const access of [true, false]) {
          await prisma.user.update({
            where: { id: payer.id },
            data: { preprodEnabled: access },
          });
          for (const [offer, header, status, kind] of [
            [body, "preprod", 400, "network_mismatch"],
            [testnet, "mainnet", 400, "network_mismatch"],
            [
              testnet,
              "preprod",
              403,
              access ? "network_mismatch" : "preprod_access_required",
            ],
            [
              testnet,
              undefined,
              403,
              access ? "network_mismatch" : "preprod_access_required",
            ],
          ] as const) {
            const { outcome, log } = await observing(() =>
              payAnswer(taskId, offer, header),
            );
            if ("threw" in outcome) throw new Error("Missing payment response");
            expect(outcome.status).toBe(status);
            expect(outcome.kind).toBe(kind);
            expect(
              log.some(({ text }) => text.includes("task_x402_payment")),
            ).toBe(false);
          }
        }
        expect(
          await networkDb("mainnet").taskX402Payment.count({
            where: { taskId },
          }),
        ).toBe(0);
        expect(
          await networkDb("preprod").taskX402Payment.count({
            where: { taskId },
          }),
        ).toBe(0);
        expect(outside.payX402).not.toHaveBeenCalled();
      },
      CASE_TIMEOUT,
    );

    it.each(["mixed", "under_score", "per%cent"])(
      "keeps a pending payment on its catalog Agent after consolidation (%s)",
      async (spelling) => {
        const db = networkDb("mainnet");
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
        const body = demand();
        const original = await db.agent.findUniqueOrThrow({
          where: { id: agentId },
          select: { blockchainIdentifier: true },
        });
        const identifier = `${randomUUID()}-${spelling}`;
        const parkedId = randomUUID();
        const pricingId = randomUUID();
        try {
          await db.agent.update({
            where: { id: agentId },
            data: { blockchainIdentifier: identifier },
          });
          await db.agent.create({
            data: {
              id: parkedId,
              name: "Previous catalog entry",
              isShown: false,
              blockchainIdentifier: `${PARKED_IDENTIFIER_PREFIX}${parkedId}:${identifier.toUpperCase()}`,
              lastUptimeCheck: new Date(),
              uptimeCount: 0,
              uptimeCheckCount: 0,
              pricing: { create: { id: pricingId, pricingType: "UNKNOWN" } },
            },
          });
          outside.payX402.mockResolvedValue(lost);
          expect(await pay(taskId, body)).toBe(502);
          await db.taskX402Payment.updateMany({
            where: { taskId, status: "PENDING" },
            data: { processingAt: new Date(Date.now() - 60 * 60_000) },
          });
          outside.payX402.mockImplementation(signed);
          expect(await pay(taskId, { ...body, agentId: parkedId })).toBe(200);
          await expectOneLinkedCharge(payer.id, taskId, "VERIFIED");
        } finally {
          await db.agent.deleteMany({ where: { id: parkedId } });
          await db.agentPricing.deleteMany({ where: { id: pricingId } });
          await db.agent.update({ where: { id: agentId }, data: original });
        }
      },
      CASE_TIMEOUT,
    );

    it(
      "rolls the charge back when PostgreSQL rejects the payment insert",
      async () => {
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
        const body = demand();
        const pool = outside.pool!;
        const schema = testSchemaNames().DATABASE_SCHEMA_MAINNET;
        const table = `"${schema}"."task_x402_payment"`;
        await pool.query(`CREATE FUNCTION "${schema}".test_refuse_task_payment() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture payment write refused'; END $$`);
        try {
          await pool.query(`CREATE TRIGGER test_refuse_payment BEFORE INSERT ON ${table}
          FOR EACH ROW EXECUTE FUNCTION "${schema}".test_refuse_task_payment()`);
          outside.payX402.mockImplementation(signed);
          expect(await pay(taskId, body)).toBe(500);
          const after = await written(payer.id, taskId);
          expect(
            after.debits.length + after.events.length + after.payments.length,
          ).toBe(0);
          expect(Object.values(after.links).flat().length).toBe(0);
          expect(outside.payX402).not.toHaveBeenCalled();
        } finally {
          await pool.query(
            `DROP TRIGGER IF EXISTS test_refuse_payment ON ${table}`,
          );
          await pool.query(
            `DROP FUNCTION "${schema}".test_refuse_task_payment()`,
          );
        }
        outside.chargeTransactions = new Set();
        try {
          expect(await pay(taskId, body)).toBe(200);
          expect(outside.chargeTransactions.size).toBe(1);
          await expectOneLinkedCharge(payer.id, taskId, "VERIFIED");
        } finally {
          outside.chargeTransactions = undefined;
        }
      },
      CASE_TIMEOUT,
    );

    it(
      "writes no link for the pause event of an insufficient balance",
      async () => {
        const payer = await owner(record, 0);
        const taskId = await task(record, payer, coworker.id);
        expect(await pay(taskId, demand())).toBe(422);
        expect(await written(payer.id, taskId)).toEqual({
          debits: [],
          events: [
            expect.objectContaining({
              status: "OUT_OF_CREDITS",
              transactionId: null,
              network: null,
            }),
          ],
          links: NO_LINKS,
          payments: [],
        });
        expect(outside.payX402).not.toHaveBeenCalled();
      },
      CASE_TIMEOUT,
    );

    it(
      "keeps the link to the original debit when the node refuses the payment and its credits are refunded",
      async () => {
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
        const body = demand();
        outside.payX402.mockResolvedValue(refused);

        expect(await pay(taskId, body)).toBe(422);
        await expectOneLinkedCharge(payer.id, taskId, "FAILED");
        // The credits are back: the grant, the debit and its refund.
        expect(
          (
            await networkDb("mainnet").transaction.findMany({
              where: { userId: payer.id },
              orderBy: { amount: "asc" },
              select: { amount: true },
            })
          ).map((row) => row.amount),
        ).toEqual([-credits(2), credits(2), credits(10)]);

        const payment = await networkDb(
          "mainnet",
        ).taskX402Payment.findFirstOrThrow({
          where: { taskId },
          select: { id: true, refundTransactionId: true },
        });
        expect(payment.refundTransactionId !== null).toBe(true);
        const failureActions = () =>
          networkDb("mainnet").taskX402PaymentAction.count({
            where: {
              paymentId: payment.id,
              action: "failure",
              refundTransactionId: payment.refundTransactionId,
            },
          });
        expect(await failureActions()).toBe(1);
        // Its key is consumed.
        expect(await pay(taskId, body)).toBe(409);
        await expectOneLinkedCharge(payer.id, taskId, "FAILED");
        expect(await failureActions()).toBe(1);
      },
      CASE_TIMEOUT,
    );

    it(
      "leaves no event, debit, link or payment row when the statement after the link fails",
      async () => {
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
        const body = demand();
        outside.payX402.mockImplementation(signed);

        outside.failAfterLink = true;
        expect(await pay(taskId, body)).toBe(500);
        expect(outside.failAfterLink).toBe(false);
        expect(await written(payer.id, taskId)).toEqual({
          debits: [],
          events: [],
          links: NO_LINKS,
          payments: [],
        });
        expect(outside.payX402).not.toHaveBeenCalled();

        // The same key afterwards is a fresh payment.
        expect(await pay(taskId, body)).toBe(200);
        await expectOneLinkedCharge(payer.id, taskId, "VERIFIED");
      },
      CASE_TIMEOUT,
    );
  });

  it.runIf(onSplitLayout)(
    "charges and links the Mainnet payment on the split layout",
    async () => {
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      outside.payX402.mockImplementation(signed);
      expect(await pay(taskId, demand())).toBe(200);
      await expectOneLinkedCharge(payer.id, taskId, "VERIFIED");
      expect(
        await networkDb("preprod").taskX402Payment.count({ where: { taskId } }),
      ).toBe(0);
      expect(outside.payX402).toHaveBeenCalledTimes(1);
    },
    CASE_TIMEOUT,
  );

  it("leaves every charge written since the file started with its link", async () => {
    await assertCurrentChargeLinks(started, record.taskIds);
    expect(await chargeLinksOf(unlinked.eventIds)).toEqual(NO_LINKS);
  });
});
