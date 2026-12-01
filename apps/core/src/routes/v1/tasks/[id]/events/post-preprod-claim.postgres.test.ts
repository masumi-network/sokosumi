/**
 * A Cardano Task payment on Preprod, through Core's `/v1` with a real
 * Coworker key on a real PostgreSQL with all three schemas (ticket 29, slice
 * 3c).
 *
 * - Accounting: the quote at Preprod's rate, the debit as a price marker and
 *   the shared event with its Network, no credits taken, the claim on
 *   Preprod's table in the same transaction, bought on Preprod's node. A
 *   definite refusal closes the claim with its quote and reason, restores
 *   nothing, once.
 * - The fence: the claim's writes take Preprod's pause row FOR SHARE with the
 *   generation the payment was admitted at, in the write's own transaction.
 *   Admitted once, a claim runs to the end: a pause at its generation stops
 *   new charges only. A reply that comes back after a raise or a wipe, or
 *   while the control cannot be read, writes nothing: the claim stays
 *   PENDING as it was, one log event records the purchase, and once the
 *   control reads again at that generation recovery looks the purchase up
 *   instead of buying again. Against the operator's real pause and real
 *   raise, gated, in both orders, at admission and at the write after the
 *   node's reply. Ticket 41's contract: what recovery does to a
 *   claim of an old generation left in place when Preprod reopens.
 * - Opt-in (`RUN_HIRE_LOCK_HOLD=true`): the write after the reply behind the
 *   pause row held 6.25 s meets Prisma's 5 s transaction limit, writes
 *   nothing, and is recovered by lookup; a Mainnet payment and its purchase
 *   do not wait while Preprod's claim table is held exclusively 6.25 s.
 * - The owner's answer A (2026-11-29): each Network refuses a second claim of
 *   its own references only. A Preprod claim of a reference, in any status,
 *   changes nothing for a Mainnet payment with it, and the other way round.
 *
 * Each worker case keeps a Mainnet claim with the Preprod claim's id, which
 * stays as it was. Split layout only: on today's layout Preprod's schema is
 * Mainnet's. `PREPROD_CLAIM_OUTCOME_DIR` keeps the observations of the
 * pause cases (the comparison with the parked branch).
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… DATABASE_SCHEMA_*=… SPLIT_LAYOUT_RUN=must-pass pnpm --filter core test src/routes/v1/tasks/[id]/events/post-preprod-claim.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { err, ok } from "neverthrow";
import {
  afterAll,
  afterEach,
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

type Held = { reached: (pid?: number) => void; release: Promise<void> };
const outside = vi.hoisted(() => ({
  background: [] as Promise<unknown>[],
  /** Each node call: the payment client's Network and what it was asked. */
  node: [] as { network: string; call: "create" | "resolve" }[],
  create: { kind: "ok" as "ok" | "permanent" | "transient" | "throw" },
  resolve: { kind: "ambiguous" as "ok" | "ambiguous" | "mismatch" },
  /** Holds the next create, before the node's reply. */
  createHeld: null as Held | null,
  /** Holds the next fenced write after a node call, after its stamp. */
  applyHeld: null as Held | null,
  /** Holds the operator's pause after its update, before its commit. */
  operatorHeld: null as Held | null,
  /** Holds the payment after its admission stamp, before its first write. */
  chargeHeld: null as Held | null,
  /** The request's deferred purchase does not run: the claim stays as written. */
  deferPurchase: false,
  /**
   * Runs in a fence's `nth` stamp, in its transaction before its first
   * statement (1: the claim's lease).
   */
  beforeStamp: null as null | { nth: number; run: () => Promise<unknown> },
}));
vi.mock("@vercel/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/functions")>()),
  waitUntil: (promise: Promise<unknown>) => {
    outside.background.push(promise);
  },
}));
vi.mock("@/clients/masumi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/clients/masumi")>();
  return {
    ...actual,
    masumiClients: (network: string) => ({
      payment: {
        createPurchaseFromMasumiTaskPayment: async () => {
          outside.node.push({ network, call: "create" });
          const held = outside.createHeld;
          if (held) {
            outside.createHeld = null;
            held.reached();
            await held.release;
          }
          if (outside.create.kind === "throw")
            throw new Error("node client crashed");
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
            return ok({ id: `purchase-${network}` });
          return err({
            kind: outside.resolve.kind,
            message: `node says ${outside.resolve.kind}`,
          });
        },
      },
    }),
  };
});
vi.mock("@/services/task-payment-claim.service", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/services/task-payment-claim.service")
    >();
  // The parked branch has no fence: its route never asks for one.
  const fence = (actual as Partial<typeof actual>).preprodClaimFence;
  return {
    ...actual,
    processTaskPaymentClaim: ((...args) =>
      outside.deferPurchase
        ? Promise.resolve({ status: "skipped" })
        : actual.processTaskPaymentClaim(
            ...args,
          )) satisfies typeof actual.processTaskPaymentClaim,
    preprodClaimFence: (generation: number) => {
      if (!fence) throw new Error("No fence on this release");
      const real = fence(generation);
      let stamps = 0;
      return {
        generation,
        stamp: async (tx: Parameters<typeof real.stamp>[0]) => {
          stamps += 1;
          const before = outside.beforeStamp;
          if (before?.nth === stamps) {
            outside.beforeStamp = null;
            await before.run();
          }
          const stamped = await real.stamp(tx);
          const held = outside.applyHeld;
          if (held && outside.node.length > 0) {
            outside.applyHeld = null;
            const [{ pid }] = await tx.$queryRaw<
              [{ pid: number }]
            >`SELECT pg_backend_pid() AS pid`;
            held.reached(pid);
            await held.release;
          }
          return stamped;
        },
      };
    },
  };
});
vi.mock("@/helpers/preprod-access", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/helpers/preprod-access")>();
  return {
    ...actual,
    recordPreprodAccessChange: (async (...args) => {
      const held = outside.operatorHeld;
      if (held) {
        outside.operatorHeld = null;
        const [{ pid }] = await args[0].$queryRaw<
          [{ pid: number }]
        >`SELECT pg_backend_pid() AS pid`;
        held.reached(pid);
        await held.release;
      }
      return actual.recordPreprodAccessChange(...args);
    }) satisfies typeof actual.recordPreprodAccessChange,
  };
});
vi.mock(
  "@/routes/v1/tasks/[id]/events/settle-charge",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/routes/v1/tasks/[id]/events/settle-charge")
      >();
    return {
      settleTaskEventCharge: (async (...args) => {
        const held = outside.chargeHeld;
        if (held) {
          outside.chargeHeld = null;
          const [{ pid }] = await args[0].tx.$queryRaw<
            [{ pid: number }]
          >`SELECT pg_backend_pid() AS pid`;
          held.reached(pid);
          await held.release;
        }
        return actual.settleTaskEventCharge(...args);
      }) satisfies typeof actual.settleTaskEventCharge,
    };
  },
);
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

import { NotificationKind } from "@sokosumi/database";

import {
  PREPROD_PAUSE_KEY,
  raisePreprodGeneration,
  setPreprodPaused,
} from "@/helpers/preprod-control";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { Network } from "@/lib/network";
import * as claims from "@/services/task-payment-claim.service";
import { coreLogEvents, expectCoreLog } from "@/test/core-log";
import { recordStatements } from "@/test/record-statements";
import { testSchemaNames } from "@/test/split-layout";
import { createCoreApp } from "@/test-fixtures/core-session";
import {
  type Answer,
  claimsOf,
  client,
  coworkerOf,
  creditCosts,
  credits,
  gate,
  heldRaise,
  keepControl,
  made,
  networkDb,
  owner,
  payment,
  RATE,
  removeMade,
  rows,
  send,
  setControl,
  task,
  waiterOn,
  world,
  writerOf,
} from "@/test-fixtures/preprod-task-payment";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres")) &&
  onSplitLayout;
const holding = enabled && process.env.RUN_HIRE_LOCK_HOLD === "true";
const OUTCOME_DIR = process.env.PREPROD_CLAIM_OUTCOME_DIR;
const observed: Record<string, unknown> = {};

const SETUP_TIMEOUT = 60_000;
const CASE_TIMEOUT = 60_000;
const LEASE_MS = 2 * 60 * 1_000;
const REFUSAL_LOG = "Left a Preprod Task payment claim unchanged";

const record = made();
let app: ReturnType<typeof createCoreApp>;
let coworker: { id: string; token: string };
let unit: string;

async function settleBackground() {
  while (outside.background.length > 0) {
    await Promise.allSettled(outside.background.splice(0));
  }
}

/** One Task event of the Coworker, its background work awaited. */
async function post(
  taskId: string,
  body: unknown,
  network?: Network,
): Promise<Answer> {
  const answer = await send(app, coworker.token, taskId, body, network);
  await settleBackground();
  return answer;
}

/** A Mainnet claim with a Preprod claim's id, its debit of the same id too. */
async function mainnetTwin(claimId: string, transactionId: string) {
  const user = await owner(record, 0);
  await networkDb("mainnet").transaction.create({
    data: { id: transactionId, amount: -credits(9), userId: user.id },
  });
  return networkDb("mainnet").taskPaymentClaim.create({
    data: {
      id: claimId,
      network: "Mainnet",
      blockchainIdentifier: randomBytes(20).toString("hex"),
      purchasePayload: {},
      transactionId,
    },
  });
}

const twinOf = (claimId: string) =>
  networkDb("mainnet").taskPaymentClaim.findUniqueOrThrow({
    where: { id: claimId },
  });

beforeAll(async () => {
  if (!enabled) return;
  app = createCoreApp();
  coworker = await coworkerOf(record);
  unit = await creditCosts(record);
  await keepControl(record);
}, SETUP_TIMEOUT);

afterAll(async () => {
  if (!enabled) return;
  if (OUTCOME_DIR) {
    mkdirSync(OUTCOME_DIR, { recursive: true });
    writeFileSync(
      `${OUTCOME_DIR}/pause.json`,
      `${JSON.stringify(observed, (_key, value) => (typeof value === "bigint" ? String(value) : value), 2)}\n`,
    );
  }
  await removeMade(record);
}, SETUP_TIMEOUT);

beforeEach(async () => {
  outside.create.kind = "ok";
  outside.resolve.kind = "ambiguous";
  outside.node.length = 0;
  outside.createHeld = null;
  outside.applyHeld = null;
  outside.operatorHeld = null;
  outside.chargeHeld = null;
  outside.deferPurchase = false;
  outside.beforeStamp = null;
  if (enabled) await setControl("open", "10");
});

afterEach(() => {
  vi.useRealTimers();
});

describe.runIf(enabled)("A Cardano Task payment on Preprod", () => {
  it(
    "records a Preprod payment at Preprod's rate with no credits, its debit, event and claim in one transaction, bought on Preprod's node",
    async () => {
      for (const [body, header, deferred] of [
        // V1 whose payload names Preprod; V1 without a source and the header.
        [payment(unit, "Preprod"), undefined, true],
        [payment(unit), "preprod", false],
      ] as const) {
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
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
        const after = await world(payer.id, taskId);
        expect(after.preprod.transactions.map((row) => row.amount)).toEqual([
          -RATE.preprod,
        ]);
        expect([after.preprod.buckets, after.preprod.consumptions]).toEqual([
          [],
          [],
        ]);
        // Mainnet's wallet is untouched: its one grant.
        expect(after.mainnet.transactions.map((row) => row.amount)).toEqual([
          credits(10),
        ]);
        expect(after.mainnet.claims).toEqual([]);
        const [debit] = after.preprod.transactions;
        const [claim] = after.preprod.claims;
        const [event] = after.events;
        if (!debit || !claim || !event) throw new Error("rows missing");
        expect(event).toMatchObject({
          network: "preprod",
          cents: RATE.preprod,
          transactionId: debit.id,
        });
        expect(claim).toMatchObject({
          network: "Preprod",
          blockchainIdentifier: body.blockchainIdentifier.toLowerCase(),
          taskEventId: event.id,
          transactionId: debit.id,
        });
        if (deferred) {
          // As the request wrote them: one PostgreSQL transaction wrote the
          // debit, the event and the claim.
          expect(claim.status).toBe("PENDING");
          const writer = await writerOf("Transaction", debit.id, "preprod");
          expect(await writerOf("taskEvent", event.id, "preprod")).toBe(writer);
          expect(
            await writerOf("task_payment_claim", claim.id, "preprod"),
          ).toBe(writer);
          expect(outside.node).toEqual([]);
          outside.deferPurchase = false;
          // The deferred worker, as the request starts it, on Preprod's node.
          await expect(
            claims.processTaskPaymentClaim(
              createNetworkScope("preprod"),
              claim.id,
              { fence: claims.preprodClaimFence(10) },
            ),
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
        expect(outside.node).toEqual([{ network: "preprod", call: "create" }]);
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
    "closes a refused Preprod purchase with its price and reason, no credit refund, once, under its fence",
    async () => {
      const scope = createNetworkScope("preprod");
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      outside.create.kind = "transient";
      outside.resolve.kind = "ambiguous";
      expectCoreLog("warn", "Scheduled a retry of a Masumi task purchase", 1);
      const answer = await post(taskId, {
        masumiPayment: payment(unit, "Preprod"),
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
      const twin = await mainnetTwin(pending.id, pending.transactionId);

      // The node now refuses it for good.
      outside.node.length = 0;
      outside.resolve.kind = "mismatch";
      await networkDb("preprod").taskPaymentClaim.update({
        where: { id: pending.id },
        data: { nextAttemptAt: new Date(Date.now() - 1000) },
      });
      await expect(
        claims.processTaskPaymentClaim(scope, pending.id, {
          fence: claims.preprodClaimFence(10),
        }),
      ).resolves.toEqual({
        status: "refunded",
        reason: "node says mismatch",
        compensated: true,
      });
      expect(outside.node).toEqual([{ network: "preprod", call: "resolve" }]);
      const preprod = await rows("preprod", payer.id);
      expect(preprod.claims).toMatchObject([
        {
          status: "REFUNDED",
          failureReason: "node says mismatch",
          refundTransactionId: null,
          processingToken: null,
          processingStartedAt: null,
        },
      ]);
      // The quoted debit stays; no refund row and no bucket.
      expect(preprod.transactions.map((row) => row.amount)).toEqual([
        -RATE.preprod,
      ]);
      expect([preprod.buckets, preprod.consumptions]).toEqual([[], []]);
      // A repeat restores nothing again, with the refund id still NULL.
      await expect(
        claims.refundFailedTaskPaymentClaim(
          scope,
          pending.id,
          "again",
          undefined,
          claims.preprodClaimFence(10),
        ),
      ).resolves.toBe(false);
      // Without its fence a Preprod close is refused before anything runs.
      await expect(
        claims.refundFailedTaskPaymentClaim(scope, pending.id, "unfenced"),
      ).rejects.toThrow("Expected the Mainnet scope, got preprod's");
      expect((await rows("preprod", payer.id)).claims[0]).toMatchObject({
        failureReason: "node says mismatch",
        refundTransactionId: null,
      });
      expect((await rows("mainnet", payer.id)).transactions).toHaveLength(1);
      expect(await twinOf(pending.id)).toEqual(twin);
    },
    CASE_TIMEOUT,
  );

  /**
   * Each statement of a recording that binds the claim's id, checked against
   * its connection's statements back to its transaction's BEGIN: it must be
   * inside a transaction (no COMMIT or ROLLBACK since that BEGIN) whose
   * statements before it include Preprod's pause read. Returns how many
   * transactions touched the claim and whether each statement passed.
   */
  function stampedBeforeEachClaimStatement(
    recorded: ReturnType<typeof recordStatements>,
    claimId: string,
  ) {
    const { statements, texts, clients } = recorded;
    const begins = new Set<number>();
    const stamped = statements.flatMap((values, at) => {
      if (!values.includes(claimId)) return [];
      const own = (index: number) => clients[index] === clients[at];
      let begin = at - 1;
      while (begin >= 0 && !(own(begin) && texts[begin]?.trim() === "BEGIN"))
        begin -= 1;
      const between = statements
        .slice(begin + 1, at)
        .map((bound, offset) => ({ bound, index: begin + 1 + offset }))
        .filter(({ index }) => own(index));
      begins.add(begin);
      return [
        begin >= 0 &&
          !between.some(({ index }) =>
            ["COMMIT", "ROLLBACK"].includes(texts[index]?.trim() ?? ""),
          ) &&
          between.some(({ bound }) => bound.includes(PREPROD_PAUSE_KEY)),
      ];
    });
    return { transactions: begins.size, stamped };
  }

  // Every write of the Preprod worker after a node outcome takes its fence:
  // each row reaches one site. An equal-id Mainnet claim stays as it was.
  it.each([
    {
      site: "an unexpected worker error escalates",
      create: "throw",
      throws: "node client crashed",
      claim: {
        status: "PENDING",
        attemptCount: 1,
        failureReason: "node client crashed",
        review: true,
      },
      node: ["create"],
    },
    {
      site: "an invalid stored payload goes to review",
      payload: {},
      result: { status: "review_required" },
      claim: { status: "PENDING", attemptCount: 1, review: true },
      node: [],
    },
    {
      site: "a redelivery whose lookup finds the purchase records it",
      redelivery: true,
      resolve: "ok",
      result: { status: "purchased", purchaseId: "purchase-preprod" },
      claim: { status: "PURCHASED", attemptCount: 2, review: false },
      node: ["resolve"],
    },
    {
      site: "a redelivery whose lookup reports a mismatch closes",
      redelivery: true,
      resolve: "mismatch",
      result: { status: "refunded", reason: "node says mismatch" },
      claim: { status: "REFUNDED", attemptCount: 2, review: false },
      node: ["resolve"],
    },
    {
      site: "a redelivery whose lookup is ambiguous schedules a retry",
      redelivery: true,
      resolve: "ambiguous",
      result: { status: "retry_scheduled", reason: "node says ambiguous" },
      claim: {
        status: "PENDING",
        attemptCount: 2,
        failureReason: "node says ambiguous",
        review: false,
      },
      node: ["resolve"],
    },
    {
      site: "a first create the node accepts records it",
      create: "ok",
      result: { status: "purchased", purchaseId: "purchase-preprod" },
      claim: { status: "PURCHASED", attemptCount: 1, review: false },
      node: ["create"],
    },
    {
      site: "a first create the node refuses for good closes",
      create: "permanent",
      result: { status: "refunded", reason: "node says permanent" },
      claim: { status: "REFUNDED", attemptCount: 1, review: false },
      node: ["create"],
    },
    {
      site: "an ambiguous create whose lookup finds the purchase records it",
      create: "transient",
      resolve: "ok",
      result: { status: "purchased", purchaseId: "purchase-preprod" },
      claim: { status: "PURCHASED", attemptCount: 1, review: false },
      node: ["create", "resolve"],
    },
    {
      site: "an ambiguous create whose lookup reports a mismatch closes",
      create: "transient",
      resolve: "mismatch",
      result: { status: "refunded", reason: "node says mismatch" },
      claim: { status: "REFUNDED", attemptCount: 1, review: false },
      node: ["create", "resolve"],
    },
    {
      site: "an ambiguous create and lookup schedule a retry",
      create: "transient",
      resolve: "ambiguous",
      result: {
        status: "retry_scheduled",
        reason: "node says transient; reconciliation: node says ambiguous",
      },
      claim: { status: "PENDING", attemptCount: 1, review: false },
      node: ["create", "resolve"],
    },
  ] as const satisfies readonly {
    site: string;
    create?: "ok" | "permanent" | "transient" | "throw";
    resolve?: "ok" | "ambiguous" | "mismatch";
    payload?: object;
    redelivery?: true;
    throws?: string;
    result?: object;
    claim: {
      status: string;
      attemptCount: number;
      failureReason?: string;
      review: boolean;
    };
    node: readonly ("create" | "resolve")[];
  }[])(
    "the Preprod worker under its fence: $site",
    async (row) => {
      const scope = createNetworkScope("preprod");
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      outside.deferPurchase = true;
      expect(
        (await post(taskId, { masumiPayment: payment(unit, "Preprod") }))
          .status,
      ).toBe(201);
      outside.deferPurchase = false;
      const [written] = (await rows("preprod", payer.id)).claims;
      if (!written) throw new Error("no claim");
      const twin = await mainnetTwin(written.id, written.transactionId);
      if ("payload" in row || "redelivery" in row)
        await networkDb("preprod").taskPaymentClaim.update({
          where: { id: written.id },
          data: {
            ...("payload" in row && { purchasePayload: row.payload }),
            // A delivery before this one ran and backed off.
            ...("redelivery" in row && {
              attemptCount: 1,
              nextAttemptAt: new Date(Date.now() - 1000),
            }),
          },
        });
      outside.create.kind = ("create" in row && row.create) || "ok";
      outside.resolve.kind = ("resolve" in row && row.resolve) || "ambiguous";
      outside.node.length = 0;

      const recorded = recordStatements();
      const run = claims.processTaskPaymentClaim(scope, written.id, {
        fence: claims.preprodClaimFence(10),
      });
      try {
        if ("throws" in row) await expect(run).rejects.toThrow(row.throws);
        else
          await expect(run).resolves.toMatchObject({
            ...row.result,
            ...(row.claim.status === "REFUNDED" && { compensated: true }),
          });
      } finally {
        recorded.restore();
      }

      const [after] = (await rows("preprod", payer.id)).claims;
      expect(after).toMatchObject({
        status: row.claim.status,
        attemptCount: row.claim.attemptCount,
        processingToken: null,
        processingStartedAt: null,
        refundTransactionId: null,
        ...("failureReason" in row.claim && {
          failureReason: row.claim.failureReason,
        }),
      });
      expect(after?.reviewRequiredAt !== null).toBe(row.claim.review);
      expect(outside.node).toEqual(
        row.node.map((call) => ({ network: "preprod", call })),
      );
      // The lease, then the write after the node: each in a transaction that
      // read Preprod's pause first, on its own connection.
      const order = stampedBeforeEachClaimStatement(recorded, written.id);
      expect(order.transactions).toBeGreaterThanOrEqual(2);
      expect(order.stamped).not.toContain(false);
      expect(await twinOf(written.id)).toEqual(twin);
      expect((await rows("preprod", payer.id)).transactions).toHaveLength(1);
    },
    CASE_TIMEOUT,
  );

  // The two writes after the node's reply that the paths above cannot reach
  // at another generation: each checks the claim's own generation, not the
  // current one, and its refusal is the fence's warning.
  it.each([
    ["an ambiguous create's retry schedule", "transient"],
    ["an unexpected worker error's escalation", "throw"],
  ] as const)(
    "the Preprod worker across a raised generation: %s writes nothing",
    async (_site, create) => {
      const scope = createNetworkScope("preprod");
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      outside.deferPurchase = true;
      expect(
        (await post(taskId, { masumiPayment: payment(unit, "Preprod") }))
          .status,
      ).toBe(201);
      outside.deferPurchase = false;
      const [written] = (await rows("preprod", payer.id)).claims;
      if (!written) throw new Error("no claim");
      outside.create.kind = create;
      const atNode = gate();
      const reply = gate();
      outside.createHeld = {
        reached: () => atNode.open(),
        release: reply.passed,
      };

      const run = claims.processTaskPaymentClaim(scope, written.id, {
        fence: claims.preprodClaimFence(10),
      });
      await atNode.passed;
      const [leased] = (await rows("preprod", payer.id)).claims;
      expect(leased?.processingToken).not.toBeNull();
      // Raised without a pause: open at 11, the claim was admitted at 10.
      expect(await raisePreprodGeneration()).toBe(11);
      expectCoreLog("warn", REFUSAL_LOG, 1);
      reply.open();
      if (create === "throw")
        await expect(run).rejects.toThrow("node client crashed");
      else await expect(run).resolves.toEqual({ status: "skipped" });

      expect((await rows("preprod", payer.id)).claims).toEqual([leased]);
      const fenceEvents = coreLogEvents().filter(
        (event) => event.operation === "task_payment_claim_fence",
      ) as { claimId?: string; warnings?: { details?: unknown }[] }[];
      expect(fenceEvents).toHaveLength(1);
      expect(fenceEvents[0]?.claimId).toBe(written.id);
      // Both sites name the claim's reference, the escalation included.
      expect(fenceEvents[0]?.warnings?.[0]?.details).toMatchObject({
        blockchainIdentifier: written.blockchainIdentifier,
        preprodGeneration: 10,
        reason: "soko_bot_network_stale",
      });
      expect(outside.node).toEqual([
        { network: "preprod", call: "create" },
        ...(create === "transient"
          ? [{ network: "preprod", call: "resolve" }]
          : []),
      ]);
    },
    CASE_TIMEOUT,
  );

  // The create is what buys: the request's worker reads the claim's fence
  // once more just before it, in its own transaction.
  it.each([
    ["a raise", "sends no create"],
    ["a pause", "still buys"],
  ] as const)(
    "the request's worker, %s committed between its lease and its create: %s",
    async (change, _outcome) => {
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      const reference = randomBytes(20).toString("hex");
      // Stamp 1 is the lease's; stamp 2 comes before the create.
      outside.beforeStamp = {
        nth: 2,
        run: () =>
          change === "a raise"
            ? raisePreprodGeneration()
            : setPreprodPaused({
                paused: true,
                operatorId: "fixture-operator",
                reason: "fixture pause",
              }),
      };
      if (change === "a raise") expectCoreLog("warn", REFUSAL_LOG, 1);
      expect(
        (
          await post(taskId, {
            masumiPayment: payment(unit, "Preprod", reference),
          })
        ).status,
      ).toBe(201);
      expect(outside.beforeStamp).toBeNull();
      const [claim] = (await rows("preprod", payer.id)).claims;
      if (change === "a pause") {
        expect(claim).toMatchObject({
          status: "PURCHASED",
          externalPurchaseId: "purchase-preprod",
        });
        expect(outside.node).toEqual([{ network: "preprod", call: "create" }]);
        return;
      }
      // Leased once, nothing sent: the row stays as leased.
      expect(claim).toMatchObject({
        status: "PENDING",
        attemptCount: 1,
        processingToken: expect.any(String),
        externalPurchaseId: null,
      });
      expect(outside.node).toEqual([]);
      const fenceEvents = coreLogEvents().filter(
        (event) => event.operation === "task_payment_claim_fence",
      ) as { claimId?: string; warnings?: { details?: unknown }[] }[];
      expect(fenceEvents).toHaveLength(1);
      expect(fenceEvents[0]?.claimId).toBe(claim?.id);
      expect(fenceEvents[0]?.warnings?.[0]?.details).toEqual({
        blockchainIdentifier: reference,
        preprodGeneration: 10,
        reason: "soko_bot_network_stale",
      });
    },
    CASE_TIMEOUT,
  );

  it.each([
    ["paused at the same generation", "pause"],
    ["paused and raised", "raise"],
    ["raised and wiped", "wipe"],
    ["while Preprod's state cannot be read", "unreadable"],
  ] as const)(
    "a purchase whose reply comes back %s: recorded only at its own readable generation; new payments refused meanwhile",
    async (label, change) => {
      const scope = createNetworkScope("preprod");
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      const reference = randomBytes(20).toString("hex");
      const atNode = gate();
      const reply = gate();
      outside.createHeld = {
        reached: () => atNode.open(),
        release: reply.passed,
      };
      const answer = await send(app, coworker.token, taskId, {
        masumiPayment: payment(unit, "Preprod", reference),
      });
      expect(answer.status).toBe(201);
      await atNode.passed;
      const [leased] = (await rows("preprod", payer.id)).claims;
      if (!leased) throw new Error("no claim");
      expect(leased).toMatchObject({ status: "PENDING", attemptCount: 1 });
      expect(leased.processingToken).not.toBeNull();
      const twin = await mainnetTwin(leased.id, leased.transactionId);
      const mainnetBefore = await rows("mainnet", payer.id);

      if (change === "unreadable") {
        await setControl("open", "x");
        // The reply's write and the second submission each read it once.
        expectCoreLog(
          "error",
          "Could not read the Preprod pause and generation",
          2,
        );
      } else
        await setPreprodPaused({
          paused: true,
          operatorId: "fixture-operator",
          reason: "fixture pause",
        });
      if (change === "raise" || change === "wipe")
        expect(await raisePreprodGeneration()).toBe(11);
      if (change === "wipe")
        await networkDb("preprod").taskPaymentClaim.deleteMany({});

      // Admitted once, it runs to the end: a pause alone stops new charges
      // only. Another generation or an unreadable control writes nothing.
      const written = change === "pause";
      if (!written) expectCoreLog("warn", REFUSAL_LOG, 1);
      reply.open();
      await settleBackground();
      const left = (await rows("preprod", payer.id)).claims;
      const nodeAfterReply = [...outside.node];

      // A second submission meanwhile: the retryable 503, nothing written.
      const second = await task(record, payer, coworker.id);
      const otherReference = randomBytes(20).toString("hex");
      const beforeSecond = await world(payer.id, second);
      const refused = await post(second, {
        masumiPayment: payment(unit, "Preprod", otherReference),
      });
      observed[label] = {
        leased,
        released: left,
        second: refused,
        secondRows: await claimsOf(otherReference),
        node: [...outside.node],
      };

      expect(left).toEqual(
        written
          ? [
              {
                ...leased,
                status: "PURCHASED",
                externalPurchaseId: "purchase-preprod",
                processingToken: null,
                processingStartedAt: null,
                failureReason: null,
                updatedAt: left[0]?.updatedAt,
              },
            ]
          : change === "wipe"
            ? []
            : [leased],
      );
      expect(nodeAfterReply).toEqual([{ network: "preprod", call: "create" }]);
      const fenceEvents = coreLogEvents().filter(
        (event) => event.operation === "task_payment_claim_fence",
      ) as { claimId?: string; warnings?: { details?: unknown }[] }[];
      if (written) expect(fenceEvents).toEqual([]);
      else {
        expect(fenceEvents).toHaveLength(1);
        expect(fenceEvents[0]?.claimId).toBe(leased.id);
        expect(fenceEvents[0]?.warnings?.[0]?.details).toEqual({
          blockchainIdentifier: reference,
          purchaseId: "purchase-preprod",
          preprodGeneration: 10,
          reason:
            change === "unreadable"
              ? "preprod_control_unavailable"
              : "soko_bot_network_stale",
        });
      }

      expect([refused.status, refused.body.kind]).toEqual([
        503,
        change === "unreadable"
          ? "preprod_control_unavailable"
          : "preprod_paused",
      ]);
      expect(await world(payer.id, second)).toEqual(beforeSecond);
      expect(await claimsOf(otherReference)).toEqual({
        mainnet: [],
        preprod: [],
      });
      expect(outside.node).toHaveLength(1);

      if (change === "unreadable") {
        // Readable again at the same generation; the first lease ran out.
        await setControl("open", "10");
        vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + LEASE_MS + 1 });
        outside.resolve.kind = "ok";
        await expect(
          claims.syncPendingTaskPaymentClaims(scope, {
            fence: claims.preprodClaimFence(10),
          }),
        ).resolves.toMatchObject({ processed: 1 });
        vi.useRealTimers();
        expect((await rows("preprod", payer.id)).claims).toMatchObject([
          {
            id: leased.id,
            status: "PURCHASED",
            externalPurchaseId: "purchase-preprod",
            attemptCount: 2,
            processingToken: null,
          },
        ]);
        // Looked up, not bought again: still one purchase at the node.
        expect(outside.node).toEqual([
          { network: "preprod", call: "create" },
          { network: "preprod", call: "resolve" },
        ]);
      }
      expect(await twinOf(leased.id)).toEqual(twin);
      expect(await rows("mainnet", payer.id)).toEqual(mainnetBefore);
    },
    CASE_TIMEOUT,
  );

  it(
    "writes nothing for a reply admitted at an older generation while Preprod stays open at a raised one",
    async () => {
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      const atNode = gate();
      const reply = gate();
      outside.createHeld = {
        reached: () => atNode.open(),
        release: reply.passed,
      };
      const answer = await send(app, coworker.token, taskId, {
        masumiPayment: payment(unit, "Preprod"),
      });
      expect(answer.status).toBe(201);
      await atNode.passed;
      const [leased] = (await rows("preprod", payer.id)).claims;
      // Raised without a pause: open at 11, the claim was admitted at 10.
      expect(await raisePreprodGeneration()).toBe(11);
      expectCoreLog("warn", REFUSAL_LOG, 1);
      reply.open();
      await settleBackground();
      expect((await rows("preprod", payer.id)).claims).toEqual([leased]);
      // A new payment is admitted at 11 and bought.
      const next = await task(record, payer, coworker.id);
      expect(
        (await post(next, { masumiPayment: payment(unit, "Preprod") })).status,
      ).toBe(201);
      expect(
        (await rows("preprod", payer.id)).claims.map((claim) => claim.status),
      ).toEqual(["PENDING", "PURCHASED"]);
    },
    CASE_TIMEOUT,
  );

  // Ticket 41's contract: "the reset removes Preprod's Task payment claims
  // before the pause is lifted". This pins what recovery does when that is
  // not kept: a claim of an old generation still in Preprod's table while
  // Preprod is open at a raised one. Its own fence refuses it for good; a
  // recovery at the current generation takes it, looks its purchase up on
  // Preprod's node first (never a second create), and writes the old claim
  // under the new generation. No code path raises without the wipe today.
  it.each([
    ["finds the purchase", "ok", "PURCHASED"],
    ["has no such purchase", "mismatch", "REFUNDED"],
  ] as const)(
    "ticket 41's contract: a claim of an old generation left in place when Preprod reopens; recovery at the new generation, whose node %s, writes it",
    async (_label, resolved, status) => {
      const scope = createNetworkScope("preprod");
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      const atNode = gate();
      const reply = gate();
      outside.createHeld = {
        reached: () => atNode.open(),
        release: reply.passed,
      };
      expect(
        (
          await send(app, coworker.token, taskId, {
            masumiPayment: payment(unit, "Preprod"),
          })
        ).status,
      ).toBe(201);
      await atNode.passed;
      const [leased] = (await rows("preprod", payer.id)).claims;
      if (!leased) throw new Error("no claim");
      // The reset without its wipe: paused, raised, reopened.
      await setPreprodPaused({
        paused: true,
        operatorId: "fixture-operator",
        reason: "fixture reset",
      });
      expect(await raisePreprodGeneration()).toBe(11);
      expectCoreLog("warn", REFUSAL_LOG, 2);
      reply.open();
      await settleBackground();
      await setPreprodPaused({
        paused: false,
        operatorId: "fixture-operator",
        reason: "fixture reopen without the wipe",
      });
      expect((await rows("preprod", payer.id)).claims).toEqual([leased]);
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + LEASE_MS + 1 });
      outside.resolve.kind = resolved;
      // Its own generation: refused, nothing written, no node call.
      // The claim alone, as the cron's sync runs each claim it finds.
      await expect(
        claims.processTaskPaymentClaim(scope, leased.id, {
          fence: claims.preprodClaimFence(10),
        }),
      ).resolves.toEqual({ status: "skipped" });
      expect((await rows("preprod", payer.id)).claims).toEqual([leased]);
      expect(outside.node).toEqual([{ network: "preprod", call: "create" }]);
      // The current generation, as a cron at 11 would pass: taken and written.
      await claims.processTaskPaymentClaim(scope, leased.id, {
        fence: claims.preprodClaimFence(11),
      });
      vi.useRealTimers();
      expect((await rows("preprod", payer.id)).claims).toMatchObject([
        { id: leased.id, status, attemptCount: 2, processingToken: null },
      ]);
      expect(outside.node).toEqual([
        { network: "preprod", call: "create" },
        { network: "preprod", call: "resolve" },
      ]);
    },
    CASE_TIMEOUT,
  );

  it(
    "takes nothing and calls no node for a claim admitted at an older generation; paused at its own, it runs to the end",
    async () => {
      const scope = createNetworkScope("preprod");
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      outside.create.kind = "transient";
      expectCoreLog("warn", "Scheduled a retry of a Masumi task purchase", 1);
      await post(taskId, { masumiPayment: payment(unit, "Preprod") });
      const [claim] = (await rows("preprod", payer.id)).claims;
      if (!claim) throw new Error("no claim");
      await networkDb("preprod").taskPaymentClaim.update({
        where: { id: claim.id },
        data: { nextAttemptAt: new Date(Date.now() - 1000) },
      });
      const before = (await rows("preprod", payer.id)).claims;
      outside.node.length = 0;
      expectCoreLog("warn", REFUSAL_LOG, 2);
      await expect(
        claims.processTaskPaymentClaim(scope, claim.id, {
          fence: claims.preprodClaimFence(9),
        }),
      ).resolves.toEqual({ status: "skipped" });
      // No pause row to lock: unreadable, not paused, for an admitted claim.
      expectCoreLog("error", "Could not read the Preprod pause and generation");
      await setControl(null, "10");
      await expect(
        claims.processTaskPaymentClaim(scope, claim.id, {
          fence: claims.preprodClaimFence(10),
        }),
      ).resolves.toEqual({ status: "skipped" });
      expect(
        coreLogEvents()
          .filter((event) => event.operation === "task_payment_claim_fence")
          .map(
            (event) =>
              (event as { warnings?: { details?: { reason?: string } }[] })
                .warnings?.[0]?.details?.reason,
          ),
      ).toEqual(["soko_bot_network_stale", "preprod_control_unavailable"]);
      expect((await rows("preprod", payer.id)).claims).toEqual(before);
      expect(outside.node).toEqual([]);
      // Without a fence a Preprod claim is not taken at all.
      await expect(
        claims.processTaskPaymentClaim(scope, claim.id),
      ).rejects.toThrow("Expected the Mainnet scope, got preprod's");
      expect((await rows("preprod", payer.id)).claims).toEqual(before);
      // Paused at its own generation: taken, looked up and recorded.
      await setControl("paused", "10");
      outside.resolve.kind = "ok";
      await expect(
        claims.processTaskPaymentClaim(scope, claim.id, {
          fence: claims.preprodClaimFence(10),
        }),
      ).resolves.toEqual({
        status: "purchased",
        purchaseId: "purchase-preprod",
      });
      expect((await rows("preprod", payer.id)).claims).toMatchObject([
        { status: "PURCHASED", attemptCount: 2, processingToken: null },
      ]);
      expect(outside.node).toEqual([{ network: "preprod", call: "resolve" }]);
    },
    CASE_TIMEOUT,
  );

  it(
    "applies a reply whose write holds the pause row first; the operator's pause waits for it",
    async () => {
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      const watch = await client();
      try {
        const at = gate<number | undefined>();
        const release = gate();
        outside.applyHeld = { reached: at.open, release: release.passed };
        const answer = await send(app, coworker.token, taskId, {
          masumiPayment: payment(unit, "Preprod"),
        });
        expect(answer.status).toBe(201);
        const holder = await at.passed;
        if (holder === undefined) throw new Error("no backend");
        const pausing = setPreprodPaused({
          paused: true,
          operatorId: "fixture-operator",
          reason: "fixture pause",
        });
        await waiterOn(watch, holder);
        release.open();
        await settleBackground();
        expect((await pausing).paused).toBe(true);
        expect((await rows("preprod", payer.id)).claims).toMatchObject([
          { status: "PURCHASED", externalPurchaseId: "purchase-preprod" },
        ]);
        expect(outside.node).toEqual([{ network: "preprod", call: "create" }]);
      } finally {
        await watch.end();
      }
    },
    CASE_TIMEOUT,
  );

  it(
    "records a reply whose write waits on the operator's pause, holding the row first: admitted, it runs to the end",
    async () => {
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      const watch = await client();
      try {
        const atNode = gate();
        const reply = gate();
        outside.createHeld = {
          reached: () => atNode.open(),
          release: reply.passed,
        };
        const answer = await send(app, coworker.token, taskId, {
          masumiPayment: payment(unit, "Preprod"),
        });
        expect(answer.status).toBe(201);
        await atNode.passed;
        const at = gate<number | undefined>();
        const commit = gate();
        outside.operatorHeld = { reached: at.open, release: commit.passed };
        const pausing = setPreprodPaused({
          paused: true,
          operatorId: "fixture-operator",
          reason: "fixture pause",
        });
        const holder = await at.passed;
        if (holder === undefined) throw new Error("no backend");
        reply.open();
        // The reply's write waits on the operator's update.
        await waiterOn(watch, holder);
        commit.open();
        expect((await pausing).paused).toBe(true);
        await settleBackground();
        expect((await rows("preprod", payer.id)).claims).toMatchObject([
          {
            status: "PURCHASED",
            externalPurchaseId: "purchase-preprod",
            processingToken: null,
          },
        ]);
        expect(outside.node).toEqual([{ network: "preprod", call: "create" }]);
      } finally {
        await watch.end();
      }
    },
    CASE_TIMEOUT,
  );
  it(
    "admits a payment that holds the pause row before the operator's raise at the old generation; the raise waits, then its worker writes nothing and calls no node",
    async () => {
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      const watch = await client();
      try {
        const at = gate<number | undefined>();
        const release = gate();
        outside.chargeHeld = { reached: at.open, release: release.passed };
        const paying = post(taskId, {
          masumiPayment: payment(unit, "Preprod"),
        });
        const holder = await at.passed;
        if (holder === undefined) throw new Error("no backend");
        const raising = raisePreprodGeneration();
        // The raise's fence waits on the payment's FOR SHARE lock.
        await waiterOn(watch, holder);
        expectCoreLog("warn", REFUSAL_LOG, 1);
        release.open();
        const answer = await paying;
        expect(answer.status).toBe(201);
        expect(await raising).toBe(11);
        // Admitted at 10, its lease refused at 11: the claim as written.
        expect((await rows("preprod", payer.id)).claims).toMatchObject([
          { status: "PENDING", attemptCount: 0, processingToken: null },
        ]);
        expect(outside.node).toEqual([]);
      } finally {
        await watch.end();
      }
    },
    CASE_TIMEOUT,
  );

  it(
    "makes a payment that reaches the pause row after the operator's raise retry and run at the raised generation",
    async () => {
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      const watch = await client();
      try {
        const raise = await heldRaise(raisePreprodGeneration, watch);
        const paying = post(taskId, {
          masumiPayment: payment(unit, "Preprod"),
        });
        // The payment's FOR SHARE waits on the raise's update.
        await waiterOn(watch, raise.pid);
        expect(await raise.commit()).toBe(11);
        const answer = await paying;
        expect(answer.status).toBe(201);
        // The serializable payment met the raise's commit (40001), retried,
        // and was admitted at 11: bought once.
        expect((await rows("preprod", payer.id)).claims).toMatchObject([
          { status: "PURCHASED", externalPurchaseId: "purchase-preprod" },
        ]);
        expect(outside.node).toEqual([{ network: "preprod", call: "create" }]);
      } finally {
        await watch.end();
      }
    },
    CASE_TIMEOUT,
  );

  it(
    "applies a reply whose write holds the pause row before the operator's raise, which waits for it",
    async () => {
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      const watch = await client();
      try {
        const at = gate<number | undefined>();
        const release = gate();
        outside.applyHeld = { reached: at.open, release: release.passed };
        expect(
          (
            await send(app, coworker.token, taskId, {
              masumiPayment: payment(unit, "Preprod"),
            })
          ).status,
        ).toBe(201);
        const holder = await at.passed;
        if (holder === undefined) throw new Error("no backend");
        const raising = raisePreprodGeneration();
        await waiterOn(watch, holder);
        release.open();
        await settleBackground();
        expect(await raising).toBe(11);
        expect((await rows("preprod", payer.id)).claims).toMatchObject([
          { status: "PURCHASED", externalPurchaseId: "purchase-preprod" },
        ]);
        expect(outside.node).toEqual([{ network: "preprod", call: "create" }]);
      } finally {
        await watch.end();
      }
    },
    CASE_TIMEOUT,
  );

  it(
    "leaves a reply unwritten when the operator's raise holds the row first; its own fence never buys it again",
    async () => {
      const scope = createNetworkScope("preprod");
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      const reference = randomBytes(20).toString("hex");
      const watch = await client();
      try {
        const atNode = gate();
        const reply = gate();
        outside.createHeld = {
          reached: () => atNode.open(),
          release: reply.passed,
        };
        expect(
          (
            await send(app, coworker.token, taskId, {
              masumiPayment: payment(unit, "Preprod", reference),
            })
          ).status,
        ).toBe(201);
        await atNode.passed;
        const [leased] = (await rows("preprod", payer.id)).claims;
        const raise = await heldRaise(raisePreprodGeneration, watch);
        expectCoreLog("warn", REFUSAL_LOG, 2);
        reply.open();
        // The reply's write waits on the raise's update.
        await waiterOn(watch, raise.pid);
        expect(await raise.commit()).toBe(11);
        await settleBackground();
        expect((await rows("preprod", payer.id)).claims).toEqual([leased]);
        const [refusal] = coreLogEvents().filter(
          (event) => event.operation === "task_payment_claim_fence",
        ) as { warnings?: { details?: unknown }[] }[];
        // The purchase is not lost: its id is in the record.
        expect(refusal?.warnings?.[0]?.details).toEqual({
          blockchainIdentifier: reference,
          purchaseId: "purchase-preprod",
          preprodGeneration: 10,
          reason: "soko_bot_network_stale",
        });
        // Open at 11, the lease run out: its own fence refuses it again,
        // with no node call; ticket 41's wipe removes it.
        if (!leased) throw new Error("no claim");
        vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + LEASE_MS + 1 });
        await expect(
          claims.processTaskPaymentClaim(scope, leased.id, {
            fence: claims.preprodClaimFence(10),
          }),
        ).resolves.toEqual({ status: "skipped" });
        vi.useRealTimers();
        expect((await rows("preprod", payer.id)).claims).toEqual([leased]);
        expect(outside.node).toEqual([{ network: "preprod", call: "create" }]);
      } finally {
        await watch.end();
      }
    },
    CASE_TIMEOUT,
  );
});

describe.runIf(enabled)(
  "A Cardano payment reference on each Network (the owner's answer A)",
  () => {
    /** A Mainnet payment's answer, rows and node calls, its reference given. */
    async function mainnetPayment(reference: string) {
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      outside.node.length = 0;
      const answer = await post(
        taskId,
        { masumiPayment: payment(unit, undefined, reference) },
        "mainnet",
      );
      const after = await world(payer.id, taskId);
      return {
        status: answer.status,
        credits: answer.body.data?.credits,
        debits: after.mainnet.transactions.map((row) => row.amount),
        consumptions: after.mainnet.consumptions.length,
        claims: after.mainnet.claims.map((claim) => ({
          status: claim.status,
          network: claim.network,
          externalPurchaseId: claim.externalPurchaseId,
        })),
        preprod: after.preprod,
        events: after.events.map((event) => event.network),
        node: [...outside.node],
      };
    }

    it.each([
      ["PENDING", false],
      ["PURCHASED", false],
      ["REFUNDED", false],
      ["PENDING", true],
    ] as const)(
      "charges a Mainnet payment beside a Preprod claim of its reference, %s, event link cleared %s, as with no Preprod claim",
      async (status, cleared) => {
        const control = await mainnetPayment(randomBytes(20).toString("hex"));
        const reference = randomBytes(20).toString("hex");
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
        expect(
          (
            await post(taskId, {
              masumiPayment: payment(unit, "Preprod", reference),
            })
          ).status,
        ).toBe(201);
        await networkDb("preprod").taskPaymentClaim.updateMany({
          where: { blockchainIdentifier: reference },
          data: {
            status,
            ...(cleared && { taskEventId: null }),
          },
        });
        const preprodBefore = await claimsOf(reference);
        // Another casing of the same reference, on Mainnet.
        const paid = await mainnetPayment(reference.toUpperCase());
        expect(paid).toEqual(control);
        expect(paid.status).toBe(201);
        expect((await claimsOf(reference)).preprod).toEqual(
          preprodBefore.preprod,
        );
      },
      CASE_TIMEOUT,
    );

    it(
      "charges a Preprod payment beside a Mainnet claim of its reference; each Network refuses its own repeat",
      async () => {
        const reference = randomBytes(20).toString("hex");
        const first = await mainnetPayment(reference);
        expect(first.status).toBe(201);
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
        outside.node.length = 0;
        const onPreprod = await post(taskId, {
          masumiPayment: payment(unit, "Preprod", reference.toUpperCase()),
        });
        expect(onPreprod.status).toBe(201);
        expect(outside.node).toEqual([{ network: "preprod", call: "create" }]);
        const both = await claimsOf(reference);
        expect([both.mainnet?.length, both.preprod?.length]).toEqual([1, 1]);

        for (const [network, source] of [
          ["mainnet", undefined],
          ["preprod", "Preprod"],
        ] as const) {
          const again = await task(record, payer, coworker.id);
          outside.node.length = 0;
          const repeat = await post(
            again,
            { masumiPayment: payment(unit, source, reference) },
            network,
          );
          expect([repeat.status, repeat.body.message]).toEqual([
            409,
            "A task payment with this blockchainIdentifier already exists",
          ]);
          expect(outside.node).toEqual([]);
          expect((await world(payer.id, again)).events).toEqual([]);
        }
        expect(await claimsOf(reference)).toEqual(both);
      },
      CASE_TIMEOUT,
    );

    it(
      "answers a repeated payment with a status on Preprod as a first Preprod payment with that status",
      async () => {
        const reference = randomBytes(20).toString("hex");
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
        const onMainnet = await post(
          taskId,
          {
            masumiPayment: payment(unit, undefined, reference),
            status: "COMPLETED",
          },
          "mainnet",
        );
        expect(onMainnet.status).toBe(201);
        const repeated = await post(taskId, {
          masumiPayment: payment(unit, "Preprod", reference),
          status: "COMPLETED",
        });
        // A first Preprod payment with that status on a completed Task.
        const fresh = await task(record, payer, coworker.id, "COMPLETED");
        const first = await post(fresh, {
          masumiPayment: payment(unit, "Preprod"),
          status: "COMPLETED",
        });
        expect([repeated.status, repeated.body.message]).toEqual([
          first.status,
          first.body.message,
        ]);
        expect([first.status, first.body.message]).toEqual([
          422,
          "Invalid status transition: same status",
        ]);
        // And on a running Task, as a first one there.
        const running = await task(record, payer, coworker.id);
        const onRunning = await post(running, {
          masumiPayment: payment(unit, "Preprod", reference),
          status: "COMPLETED",
        });
        expect(onRunning.status).toBe(201);
      },
      CASE_TIMEOUT,
    );

    it(
      "charges a Mainnet payment while every Preprod table is locked exclusively: it touches none",
      async () => {
        const reference = randomBytes(20).toString("hex");
        const payer = await owner(record);
        const preprodTask = await task(record, payer, coworker.id);
        await post(preprodTask, {
          masumiPayment: payment(unit, "Preprod", reference),
        });
        const mainnetPayer = await owner(record);
        const mainnetTask = await task(record, mainnetPayer, coworker.id);
        const holder = await client();
        let answer: Answer;
        try {
          await holder.query("BEGIN");
          const { rows: tables } = await holder.query(
            `SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables WHERE schemaname = $1`,
            [testSchemaNames().DATABASE_SCHEMA_PREPROD],
          );
          expect(tables.length).toBeGreaterThan(10);
          await holder.query(
            `LOCK TABLE ${tables.map((table) => table.name).join(", ")} IN ACCESS EXCLUSIVE MODE`,
          );
          outside.node.length = 0;
          // The request and its purchase finish while every lock is held.
          answer = await post(
            mainnetTask,
            { masumiPayment: payment(unit, undefined, reference) },
            "mainnet",
          );
        } finally {
          await holder.query("ROLLBACK");
          await holder.end();
        }
        expect(answer.status).toBe(201);
        expect(outside.node).toEqual([{ network: "mainnet", call: "create" }]);
        expect((await rows("mainnet", mainnetPayer.id)).claims).toMatchObject([
          { status: "PURCHASED", network: "Mainnet" },
        ]);
      },
      CASE_TIMEOUT,
    );
  },
);

describe.runIf(holding)("Preprod's fences and tables held 6.25 s", () => {
  it(
    "waits, meets Prisma's 5 s transaction limit, writes nothing, and is recovered by lookup once the row is free",
    async () => {
      const scope = createNetworkScope("preprod");
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      const reference = randomBytes(20).toString("hex");
      const holder = await client();
      const watch = await client();
      try {
        const atNode = gate();
        const reply = gate();
        outside.createHeld = {
          reached: () => atNode.open(),
          release: reply.passed,
        };
        const answer = await send(app, coworker.token, taskId, {
          masumiPayment: payment(unit, "Preprod", reference),
        });
        // What the payer gets: the request answered before the reply.
        expect(answer.status).toBe(201);
        await atNode.passed;
        const [leased] = (await rows("preprod", payer.id)).claims;
        const {
          rows: [self],
        } = await holder.query("SELECT pg_backend_pid() AS pid");
        await holder.query("BEGIN");
        // The operator's fence: the pause row's update, uncommitted.
        await holder.query(
          `UPDATE "${testSchemaNames().DATABASE_SCHEMA_SHARED}"."sync_metadata" SET "cursorId" = "cursorId" WHERE "key" = $1`,
          [PREPROD_PAUSE_KEY],
        );
        expectCoreLog(
          "error",
          "Could not read the Preprod pause and generation",
        );
        expectCoreLog("warn", REFUSAL_LOG, 1);
        const released = Date.now();
        reply.open();
        await waiterOn(watch, self.pid);
        await new Promise((resolve) => setTimeout(resolve, 6_250));
        await holder.query("ROLLBACK");
        await settleBackground();
        // It waited at least Prisma's limit, then counted the control as
        // unreadable: nothing written, the reply's purchase in the record.
        expect(Date.now() - released).toBeGreaterThanOrEqual(5_000);
        expect((await rows("preprod", payer.id)).claims).toEqual([leased]);
        const [refusal] = coreLogEvents().filter(
          (event) => event.operation === "task_payment_claim_fence",
        ) as { warnings?: { details?: unknown }[] }[];
        expect(refusal?.warnings?.[0]?.details).toEqual({
          blockchainIdentifier: reference,
          purchaseId: "purchase-preprod",
          preprodGeneration: 10,
          reason: "preprod_control_unavailable",
        });
        // The row free and the lease run out: looked up, not bought again.
        outside.resolve.kind = "ok";
        vi.useFakeTimers({
          toFake: ["Date"],
          now: Date.now() + LEASE_MS + 1,
        });
        if (!leased) throw new Error("no claim");
        await expect(
          claims.processTaskPaymentClaim(scope, leased.id, {
            fence: claims.preprodClaimFence(10),
          }),
        ).resolves.toEqual({
          status: "purchased",
          purchaseId: "purchase-preprod",
        });
        vi.useRealTimers();
        expect((await rows("preprod", payer.id)).claims).toMatchObject([
          { id: leased.id, status: "PURCHASED", attemptCount: 2 },
        ]);
        expect(outside.node).toEqual([
          { network: "preprod", call: "create" },
          { network: "preprod", call: "resolve" },
        ]);
      } finally {
        await holder.end();
        await watch.end();
      }
    },
    CASE_TIMEOUT,
  );
  it(
    "runs a Mainnet payment and its purchase without a wait while Preprod's claim table is held exclusively 6.25 s",
    async () => {
      const reference = randomBytes(20).toString("hex");
      const payer = await owner(record);
      const preprodTask = await task(record, payer, coworker.id);
      await post(preprodTask, {
        masumiPayment: payment(unit, "Preprod", reference),
      });
      const mainnetPayer = await owner(record);
      const mainnetTask = await task(record, mainnetPayer, coworker.id);
      const holder = await client();
      const watch = await client();
      try {
        const {
          rows: [self],
        } = await holder.query("SELECT pg_backend_pid() AS pid");
        await holder.query("BEGIN");
        await holder.query(
          `LOCK TABLE "${testSchemaNames().DATABASE_SCHEMA_PREPROD}"."task_payment_claim" IN ACCESS EXCLUSIVE MODE`,
        );
        const until = Date.now() + 6_250;
        outside.node.length = 0;
        const started = Date.now();
        // The request and its purchase, same reference as the Preprod claim.
        const answer = await post(
          mainnetTask,
          { masumiPayment: payment(unit, undefined, reference) },
          "mainnet",
        );
        const elapsed = Date.now() - started;
        // Nobody waited on the held table while the payment ran.
        const { rows: waiting } = await watch.query(
          `SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))`,
          [self.pid],
        );
        expect(Date.now()).toBeLessThan(until);
        await new Promise((resolve) =>
          setTimeout(resolve, Math.max(0, until - Date.now())),
        );
        await holder.query("ROLLBACK");
        expect(answer.status).toBe(201);
        expect((waiting[0] as { n: number }).n).toBe(0);
        expect(elapsed).toBeLessThan(6_250);
        expect(outside.node).toEqual([{ network: "mainnet", call: "create" }]);
        expect((await rows("mainnet", mainnetPayer.id)).claims).toMatchObject([
          { status: "PURCHASED", network: "Mainnet" },
        ]);
      } finally {
        await holder.end();
        await watch.end();
      }
    },
    CASE_TIMEOUT,
  );
});
