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
 * On the split layout the route stops before its charge, as on `origin/main`
 * (its first read of the payment row has no table there), so it writes no
 * link either: one case holds that.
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

const outside = vi.hoisted(() => ({
  background: [] as Promise<unknown>[],
  pool: undefined as Pool | undefined,
  payX402: vi.fn(),
  /** Whether a statement is a link insert: set once the helper is loaded. */
  isLink: (_sql: string): boolean => false,
  /** The next link insert is followed by a statement PostgreSQL fails. */
  failAfterLink: false,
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
          const result = await run(...args);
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

import prisma from "@/lib/db/prisma";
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
import { expectCoreLog } from "@/test/core-log";
import { observing, statements } from "@/test/spend-comparison";
import { onSplitLayout } from "@/test/split-layout";
import { createCoreApp, ORIGIN } from "@/test-fixtures/core-session";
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

async function pay(taskId: string, body: unknown) {
  const response = await app.request(
    `${ORIGIN}/v1/tasks/${taskId}/x402-payments`,
    {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
        authorization: `Bearer ${coworker.token}`,
      },
      body: JSON.stringify(body),
    },
  );
  await response.text();
  while (outside.background.length > 0) {
    await Promise.allSettled(outside.background.splice(0));
  }
  return response.status;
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

  describe.skipIf(onSplitLayout)("on today's layout", () => {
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

        // Its key is consumed.
        expect(await pay(taskId, body)).toBe(409);
        await expectOneLinkedCharge(payer.id, taskId, "FAILED");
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
    "stops before its charge on the split layout and writes no link",
    async () => {
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      outside.payX402.mockImplementation(signed);
      expectCoreLog(
        "error",
        "Kept a database schema mismatch out of Sentry",
        1,
      );
      expect(await pay(taskId, demand())).toBe(500);
      expect(await written(payer.id, taskId)).toEqual({
        debits: [],
        events: [],
        links: NO_LINKS,
        payments: [],
      });
      expect(outside.payX402).not.toHaveBeenCalled();
    },
    CASE_TIMEOUT,
  );

  it("leaves every charge written since the file started with its link", async () => {
    await assertCurrentChargeLinks(started, record.taskIds);
    expect(await chargeLinksOf(unlinked.eventIds)).toEqual(NO_LINKS);
  });
});
