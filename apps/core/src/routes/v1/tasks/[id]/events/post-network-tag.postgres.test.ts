/**
 * A Mainnet Task payment claim's stored Network and its pickup, on a real
 * PostgreSQL through Core's `/v1` with a real Coworker key.
 *
 * On the split layout the claim's tag comes from the payment's scope, never
 * from the deployment's `NETWORK`, which the one deployment may leave unset
 * (`env.ts` then says "Preprod") or set either way. For each value, with
 * Preprod on: the claim says "Mainnet"; Mainnet's claim worker, sync and an
 * operator's reviewed retry pick it up on Mainnet's node; a claim row written
 * straight into Preprod's table is never touched.
 *
 * On both layouts: older eligible rows tagged Preprod (on the split layout
 * in Preprod's own table) never take Mainnet's batch, four ticks complete 40
 * Mainnet claims ten at a time; a worker whose lease expired while the node's
 * first reply was outstanding loses to its successor.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… [DATABASE_SCHEMA_*=… SPLIT_LAYOUT_RUN=must-pass] pnpm --filter core test src/routes/v1/tasks/[id]/events/post-network-tag.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { randomBytes, randomUUID } from "node:crypto";
import { convertCreditsToCents } from "@sokosumi/utils";
import { err, ok } from "neverthrow";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { onSplitLayout, testSchemaNames } from "@/test/split-layout";

const outside = vi.hoisted(() => ({
  pools: [] as Pool[],
  background: [] as Promise<unknown>[],
  /** The Network of each payment client a purchase reached. */
  node: [] as string[],
  /** Purchases that wait for their release before they answer, in turn. */
  holds: [] as { id: string; reached: () => void; release: Promise<void> }[],
}));
vi.mock("@vercel/functions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vercel/functions")>();
  return {
    ...actual,
    waitUntil: (work: Promise<unknown>) => {
      outside.background.push(work);
    },
    attachDatabasePool: (pool: Pool) => {
      outside.pools.push(pool);
      actual.attachDatabasePool(pool);
    },
  };
});
// setup.ts mocks this module for every file; its factory result survives
// vi.resetModules(), so a reload with another environment would keep the first.
vi.unmock("@/lib/db/prisma");
vi.mock("@/clients/masumi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/masumi")>()),
  masumiClients: (network: string) => ({
    payment: {
      createPurchaseFromMasumiTaskPayment: async () => {
        outside.node.push(network);
        const held = outside.holds.shift();
        if (held) {
          held.reached();
          await held.release;
          return ok({ id: held.id });
        }
        return ok({ id: `purchase-${network}-${outside.node.length}` });
      },
      // A retried claim looks for its purchase first: the node has none.
      resolveMasumiTaskPaymentPurchase: async () => {
        outside.node.push(`${network} lookup`);
        return err({ kind: "not_found", message: "no purchase yet" });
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

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

const SETUP_TIMEOUT = 60_000;
const CASE_TIMEOUT = 120_000;
const DAY = 86_400_000;

type Preprod = "on" | "off" | "degraded";

/** Core loaded afresh for one deployment `NETWORK`; `undefined` leaves it unset. */
async function load(
  network: "Mainnet" | "Preprod" | undefined,
  // Core starts with Preprod on only on the split layout.
  preprod: Preprod = onSplitLayout ? "on" : "off",
) {
  delete (globalThis as { coreDatabase?: unknown }).coreDatabase;
  vi.resetModules();
  vi.unstubAllEnvs();
  vi.stubEnv("NETWORK_PREPROD_ENABLED", preprod === "off" ? "false" : "true");
  if (preprod === "degraded") {
    // `env.ts` switches Preprod off in production when its Masumi settings are missing.
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("PREPROD_PAYMENT_API_URL", undefined);
    // Production refuses the test defaults' in-memory Soko Bot runtime and Turnstile secret.
    vi.stubEnv("SOKO_BOT_ENABLED", "false");
    vi.stubEnv("TURNSTILE_SECRET_KEY", undefined);
  }
  vi.stubEnv("NETWORK", network);
  // The request's deferred purchase does not run: each claim stays PENDING for
  // the claim worker this file calls. Registered per load: a hoisted mock's
  // module survives vi.resetModules() and would keep the first load's env.
  vi.doUnmock("@/services/task-payment-claim.service");
  vi.doMock(
    "@/services/task-payment-claim.service",
    async (importOriginal) => ({
      ...(await importOriginal<
        typeof import("@/services/task-payment-claim.service")
      >()),
      processTaskPaymentClaim: async () => ({ status: "skipped" }),
    }),
  );
  const fixture = await import("@/test-fixtures/core-session");
  const { default: prisma } = await import("@/lib/db/prisma");
  const { createNetworkScope } = await import("@/lib/db/network-scope");
  const { createPersonalWorkspace } = await import(
    "@/helpers/personal-workspace"
  );
  const claims = await vi.importActual<
    typeof import("@/services/task-payment-claim.service")
  >("@/services/task-payment-claim.service");
  const { getEnv } = await import("@/config/env");
  const { isNetworkRoutingEnabled, isPreprodOn } = await import(
    "@/lib/network"
  );
  return {
    fixture,
    isNetworkRoutingEnabled,
    isPreprodOn,
    prisma,
    createNetworkScope,
    createPersonalWorkspace,
    claims,
    getEnv,
    app: fixture.createCoreApp(),
  };
}

afterAll(async () => {
  vi.unstubAllEnvs();
  await Promise.all(outside.pools.map((pool) => pool.end()));
});

type Loaded = Awaited<ReturnType<typeof load>>;

/** One Coworker, one unit priced one credit on Mainnet, and what to remove. */
function world() {
  const state = {
    loaded: undefined as unknown as Loaded,
    coworker: { id: "", token: "" },
    unit: "",
    vendorId: "",
    userIds: [] as string[],
    taskIds: [] as string[],
    oauthClientIds: [] as string[],
    removals: [] as (() => Promise<unknown>)[],
  };
  const mainnet = () => state.loaded.createNetworkScope("mainnet");

  async function setUp(
    network: "Mainnet" | "Preprod" | undefined,
    preprod?: Preprod,
  ) {
    state.loaded = await load(network, preprod);
    const { prisma, fixture } = state.loaded;
    const key = await fixture.createCoworkerKey();
    state.vendorId = key.vendorId;
    const row = await prisma.coworker.findFirstOrThrow({
      where: { vendorId: key.vendorId },
    });
    await prisma.coworker.update({
      where: { id: row.id },
      data: { capabilities: ["tasks"], isWhitelisted: true },
    });
    state.coworker = { id: row.id, token: key.token };
    state.unit = randomBytes(30).toString("hex");
    const id = randomUUID();
    const write = (remove: boolean) =>
      mainnet().netTransaction(async (tx) => {
        // shortcut: the unit trigger calls `public.canonical_credit_cost_unit`,
        // which the split layout moved to `shared`; drop this line with ticket 19.
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        if (remove) await tx.creditCost.deleteMany({ where: { id } });
        else
          await tx.creditCost.create({
            data: {
              id,
              unit: state.unit,
              centsPerUnit: convertCreditsToCents(1),
            },
          });
      }, "Fixture conflict");
    state.removals.push(() => write(true));
    await write(false);
  }

  async function tearDown() {
    const { prisma } = state.loaded;
    for (const remove of state.removals.reverse()) await remove();
    const db = mainnet().networkDb;
    const claimIds = (
      await db.taskPaymentClaim.findMany({
        where: { transaction: { userId: { in: state.userIds } } },
        select: { id: true },
      })
    ).map((claim) => claim.id);
    await db.taskPaymentClaimAction.deleteMany({
      where: { claimId: { in: claimIds } },
    });
    await db.taskPaymentClaim.deleteMany({ where: { id: { in: claimIds } } });
    await prisma.task.deleteMany({ where: { id: { in: state.taskIds } } });
    await db.creditConsumption.deleteMany({
      where: { transaction: { userId: { in: state.userIds } } },
    });
    await db.creditBucket.deleteMany({
      where: { userId: { in: state.userIds } },
    });
    await db.transaction.deleteMany({
      where: { userId: { in: state.userIds } },
    });
    await prisma.workspace.deleteMany({
      where: { userId: { in: state.userIds } },
    });
    await prisma.subscription.deleteMany({
      where: { referenceId: { in: state.userIds } },
    });
    const oauth = { where: { clientId: { in: state.oauthClientIds } } };
    await prisma.oauthAccessToken.deleteMany(oauth);
    await prisma.oauthConsent.deleteMany(oauth);
    await prisma.oauthClient.deleteMany(oauth);
    await prisma.user.deleteMany({ where: { id: { in: state.userIds } } });
    await prisma.coworker.deleteMany({ where: { vendorId: state.vendorId } });
    await prisma.vendor.deleteMany({ where: { id: state.vendorId } });
  }

  /** A person with Preprod access and `credits` Mainnet credits. */
  async function payer(credits: number) {
    const { prisma, fixture } = state.loaded;
    const user = await fixture.createPasswordUser("Claim pickup fixture");
    state.userIds.push(user.id);
    await prisma.user.update({
      where: { id: user.id },
      data: { preprodEnabled: true },
    });
    const workspace = await state.loaded.createPersonalWorkspace(user.id);
    const db = mainnet().networkDb;
    await db.creditBucket.deleteMany({ where: { userId: user.id } });
    await db.transaction.deleteMany({ where: { userId: user.id } });
    const cents = convertCreditsToCents(credits);
    await db.transaction.create({
      data: {
        amount: cents,
        userId: user.id,
        sourceCreditBucket: {
          create: {
            amount: cents,
            userId: user.id,
            expiresAt: new Date(Date.now() + DAY),
          },
        },
      },
    });
    return { userId: user.id, workspaceId: workspace.id };
  }

  async function task(owner: { userId: string; workspaceId: string }) {
    const created = await state.loaded.prisma.task.create({
      data: {
        ownerId: owner.userId,
        creatorUserId: owner.userId,
        workspaceId: owner.workspaceId,
        assigneeId: state.coworker.id,
        name: "Claim pickup fixture",
        status: "RUNNING",
      },
    });
    state.taskIds.push(created.id);
    return created.id;
  }

  /** A Cardano V1 payment of one unit, without a source or header: Mainnet's. */
  async function pay(taskId: string) {
    const response = await state.loaded.app.request(
      `${state.loaded.fixture.ORIGIN}/v1/tasks/${taskId}/events`,
      {
        method: "POST",
        headers: {
          origin: state.loaded.fixture.ORIGIN,
          "content-type": "application/json",
          authorization: `Bearer ${state.coworker.token}`,
        },
        body: JSON.stringify({
          masumiPayment: {
            blockchainIdentifier: randomBytes(20).toString("hex"),
            identifierFromPurchaser: "aabbccddeeff00112233",
            agentIdentifier:
              "7e8bdaf2b2b919a3a4b94002cafb50086c0c845fe535d07a77ab7f7773756d6d617279426f74",
            sellerVkey:
              "0bde475ace6b116298363b268309fa62172f7208625a9a83eeaffdbd",
            submitResultTime: "1775681853000",
            payByTime: "1775737949000",
            unlockTime: "1775763149000",
            externalDisputeUnlockTime: "1775784749000",
            inputHash:
              "3b2d456a720bf5b3e2cc2cebaea9f9a937cd8b4d64267da3271bca937cb56af1",
            Amounts: [{ amount: "1", unit: state.unit }],
          },
        }),
      },
    );
    const body = (await response.json()) as {
      data?: { transactionId?: string };
    };
    while (outside.background.length > 0) {
      await Promise.allSettled(outside.background.splice(0));
    }
    expect(response.status).toBe(201);
    const found = await mainnet().networkDb.taskPaymentClaim.findFirst({
      where: { transactionId: body.data?.transactionId ?? "" },
      select: { id: true },
    });
    if (!found) throw new Error("claim missing");
    return found.id;
  }

  /** An operator's reviewed action on a claim, the request naming `network`. */
  async function operate(
    action: "retry" | "refund" | "resolve",
    claimId: string,
    network: "mainnet" | "preprod",
  ) {
    const { fixture } = state.loaded;
    const user = await fixture.createPasswordUser("Claim operator", "admin");
    state.userIds.push(user.id);
    const oauth = await fixture.createOAuthToken(user.id);
    state.oauthClientIds.push(oauth.clientId);
    const response = await state.loaded.app.request(
      `${fixture.ORIGIN}/v1/admin/task-payment-claims/${claimId}/${action}`,
      {
        method: "POST",
        headers: {
          origin: fixture.ORIGIN,
          "content-type": "application/json",
          authorization: `Bearer ${oauth.token}`,
          "x-sokosumi-network": network,
        },
        body: JSON.stringify({ reason: `operator ${action}` }),
      },
    );
    while (outside.background.length > 0) {
      await Promise.allSettled(outside.background.splice(0));
    }
    const body = (await response.json()) as {
      data?: unknown;
      kind?: string;
    };
    const actions = await mainnet().networkDb.taskPaymentClaimAction.findMany({
      where: { claimId },
      select: { action: true },
    });
    return {
      status: response.status,
      data: body.data ?? null,
      kind: body.kind ?? null,
      actions: actions.map((row) => row.action),
    };
  }

  const claim = (id: string) =>
    mainnet().networkDb.taskPaymentClaim.findUniqueOrThrow({
      where: { id },
      select: {
        network: true,
        status: true,
        externalPurchaseId: true,
        reviewRequiredAt: true,
        processingToken: true,
      },
    });

  /**
   * `count` eligible PENDING rows tagged Preprod, a day older than any ready
   * Mainnet claim: on the split layout straight into Preprod's table, on
   * today's layout into the one table. Raw SQL: Core keeps Preprod's tables
   * closed to Mainnet work.
   */
  async function preprodRows(count: number, userId: string, taskId: string) {
    const names = testSchemaNames();
    const schema = onSplitLayout
      ? names.DATABASE_SCHEMA_PREPROD
      : names.DATABASE_SCHEMA_MAINNET;
    const shared = names.DATABASE_SCHEMA_SHARED;
    const { prisma } = state.loaded;
    const ids: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const transactionId = randomUUID();
      const eventId = randomUUID();
      const id = randomUUID();
      await prisma.$executeRawUnsafe(
        `INSERT INTO "${schema}"."Transaction" (id, "updatedAt", amount, "userId") VALUES ($1, now(), -1, $2)`,
        transactionId,
        userId,
      );
      await prisma.$executeRawUnsafe(
        `INSERT INTO "${shared}"."taskEvent" (id, "updatedAt", "taskId", "transactionId", network) VALUES ($1, now(), $2, $3, 'preprod')`,
        eventId,
        taskId,
        onSplitLayout ? transactionId : null,
      );
      await prisma.$executeRawUnsafe(
        `INSERT INTO "${schema}"."task_payment_claim" (id, "updatedAt", network, "blockchainIdentifier", "purchasePayload", "nextAttemptAt", "transactionId", "taskEventId") VALUES ($1, now(), 'Preprod', $2, '{}'::jsonb, now() - interval '1 day', $3, $4)`,
        id,
        randomBytes(20).toString("hex"),
        transactionId,
        eventId,
      );
      ids.push(id);
    }
    const read = async () =>
      prisma.$queryRawUnsafe<unknown[]>(
        `SELECT id, status::text, "nextAttemptAt", "attemptCount", "processingToken", "updatedAt" FROM "${schema}"."task_payment_claim" WHERE id = ANY($1::text[]) ORDER BY id`,
        ids,
      );
    const remove = async () => {
      await prisma.$executeRawUnsafe(
        `DELETE FROM "${schema}"."task_payment_claim" WHERE id = ANY($1::text[])`,
        ids,
      );
      await prisma.$executeRawUnsafe(
        `DELETE FROM "${shared}"."taskEvent" WHERE "taskId" = $1 AND network = 'preprod'`,
        taskId,
      );
      await prisma.$executeRawUnsafe(
        `DELETE FROM "${schema}"."Transaction" WHERE "userId" = $1 AND amount = -1`,
        userId,
      );
    };
    state.removals.push(remove);
    return { ids, read };
  }

  return {
    state,
    mainnet,
    setUp,
    tearDown,
    payer,
    task,
    pay,
    operate,
    claim,
    preprodRows,
  };
}

describe.runIf(enabled && onSplitLayout).each([
  ["unset", undefined],
  ["Mainnet", "Mainnet"],
  ["Preprod", "Preprod"],
] as const)(
  "A Mainnet Task payment claim on the split layout, NETWORK %s",
  (_label, deploymentNetwork) => {
    const fixture = world();
    beforeAll(() => fixture.setUp(deploymentNetwork), SETUP_TIMEOUT);
    afterAll(() => fixture.tearDown(), SETUP_TIMEOUT);

    it(
      "tags the claim Mainnet; Mainnet's worker, sync and reviewed retry take it on Mainnet's node, and leave Preprod's table alone",
      async () => {
        const { loaded } = fixture.state;
        // `env.ts` defaults an unset NETWORK to "Preprod": the case the tag must ignore.
        expect(loaded.getEnv().NETWORK).toBe(deploymentNetwork ?? "Preprod");
        const owner = await fixture.payer(10);
        const scope = fixture.mainnet();
        const preprod = await fixture.preprodRows(
          2,
          owner.userId,
          await fixture.task(owner),
        );
        const untouched = await preprod.read();

        // The worker the request starts, run here as it runs there.
        outside.node.length = 0;
        const byWorker = await fixture.pay(await fixture.task(owner));
        expect(await fixture.claim(byWorker)).toMatchObject({
          network: "Mainnet",
          status: "PENDING",
        });
        expect(
          await loaded.claims.processTaskPaymentClaim(scope, byWorker),
        ).toMatchObject({ status: "purchased" });
        expect(outside.node).toEqual(["mainnet"]);

        // The cron's sync.
        outside.node.length = 0;
        const bySync = await fixture.pay(await fixture.task(owner));
        expect(
          await loaded.claims.syncPendingTaskPaymentClaims(scope),
        ).toMatchObject({ processed: 1, eligible: 1, reviewRequired: 0 });
        expect(await fixture.claim(bySync)).toMatchObject({
          network: "Mainnet",
          status: "PURCHASED",
        });
        expect(outside.node).toEqual(["mainnet"]);

        // An operator's reviewed retry, then the sync that runs it.
        outside.node.length = 0;
        const reviewed = await fixture.pay(await fixture.task(owner));
        await scope.networkDb.taskPaymentClaim.update({
          where: { id: reviewed },
          data: { reviewRequiredAt: new Date() },
        });
        expect(
          await loaded.claims.syncPendingTaskPaymentClaims(scope),
        ).toMatchObject({ processed: 0, eligible: 0, reviewRequired: 1 });
        expect(
          await loaded.claims.retryReviewedTaskPaymentClaim(scope, {
            claimId: reviewed,
            operatorId: owner.userId,
            reason: "fixture retry",
          }),
        ).toBe(true);
        expect(
          await loaded.claims.syncPendingTaskPaymentClaims(scope),
        ).toMatchObject({ processed: 1, eligible: 1, reviewRequired: 0 });
        expect(await fixture.claim(reviewed)).toMatchObject({
          network: "Mainnet",
          status: "PURCHASED",
          reviewRequiredAt: null,
        });
        expect(outside.node).toEqual(["mainnet lookup", "mainnet"]);

        expect(await preprod.read()).toEqual(untouched);
      },
      CASE_TIMEOUT,
    );

    it(
      "refuses a claim refund on Preprod's scope before it reads or writes either ledger",
      async () => {
        const { loaded } = fixture.state;
        const owner = await fixture.payer(10);
        const claimId = await fixture.pay(await fixture.task(owner));
        const names = testSchemaNames();
        const digest = async () => {
          const ledger: Record<string, unknown> = {};
          for (const schema of [
            names.DATABASE_SCHEMA_MAINNET,
            names.DATABASE_SCHEMA_PREPROD,
          ])
            for (const table of [
              "Transaction",
              "credit_bucket",
              "credit_consumption",
              "task_payment_claim",
            ]) {
              const [row] = await loaded.prisma.$queryRawUnsafe<
                { digest: string | null }[]
              >(
                `SELECT md5(string_agg(t::text, ',' ORDER BY t.id)) AS digest FROM "${schema}"."${table}" t`,
              );
              ledger[`${schema}.${table}`] = row?.digest;
            }
          return ledger;
        };
        const before = await digest();
        await expect(
          loaded.claims.refundFailedTaskPaymentClaim(
            loaded.createNetworkScope("preprod"),
            claimId,
            "refund on the other Network",
          ),
        ).rejects.toThrow("Expected the Mainnet scope, got preprod's");
        expect(await digest()).toEqual(before);
      },
      CASE_TIMEOUT,
    );
  },
);

describe.runIf(enabled)(
  "Mainnet's claim sync beside older Preprod rows, NETWORK Mainnet",
  () => {
    const fixture = world();
    beforeAll(() => fixture.setUp("Mainnet"), SETUP_TIMEOUT);
    afterAll(() => fixture.tearDown(), SETUP_TIMEOUT);

    it.each([0, 1, 10])(
      "completes 40 Mainnet claims in four ticks of ten with %i older Preprod rows ahead of them",
      async (count) => {
        const { loaded } = fixture.state;
        const scope = fixture.mainnet();
        const owner = await fixture.payer(100);
        const preprod = await fixture.preprodRows(
          count,
          owner.userId,
          await fixture.task(owner),
        );
        const before = await preprod.read();
        const claimIds: string[] = [];
        for (let index = 0; index < 40; index += 1)
          claimIds.push(await fixture.pay(await fixture.task(owner)));
        const purchased = async () =>
          scope.networkDb.taskPaymentClaim.count({
            where: { id: { in: claimIds }, status: "PURCHASED" },
          });

        outside.node.length = 0;
        const ticks = [];
        for (let tick = 1; tick <= 4; tick += 1) {
          const result =
            await loaded.claims.syncPendingTaskPaymentClaims(scope);
          ticks.push({ ...result, purchased: await purchased() });
        }
        expect(ticks).toEqual([
          { processed: 10, eligible: 40, reviewRequired: 0, purchased: 10 },
          { processed: 10, eligible: 30, reviewRequired: 0, purchased: 20 },
          { processed: 10, eligible: 20, reviewRequired: 0, purchased: 30 },
          { processed: 10, eligible: 10, reviewRequired: 0, purchased: 40 },
        ]);
        expect(outside.node).toEqual(Array(40).fill("mainnet"));
        // The Preprod rows keep their status and their eligibility.
        expect(await preprod.read()).toEqual(before);
      },
      CASE_TIMEOUT,
    );

    it(
      "lets only the successor complete when a lease expired while the node's first reply was outstanding",
      async () => {
        const { loaded } = fixture.state;
        const scope = fixture.mainnet();
        const owner = await fixture.payer(10);
        const claimId = await fixture.pay(await fixture.task(owner));
        outside.node.length = 0;
        const hold = (id: string) => {
          let reached!: () => void;
          let release!: () => void;
          const atNode = new Promise<void>((resolve) => {
            reached = resolve;
          });
          outside.holds.push({
            id,
            reached,
            release: new Promise<void>((resolve) => {
              release = resolve;
            }),
          });
          return { atNode, release };
        };
        const firstReply = hold("first-reply");
        const successorReply = hold("successor-reply");
        const settled = (work: Promise<unknown>) =>
          work.then(
            (result) => ({ result }),
            (error: Error) => ({ error: error.message }),
          );
        const first = settled(
          loaded.claims.processTaskPaymentClaim(scope, claimId),
        );
        await firstReply.atNode;
        // The first worker's lease runs out while its reply is outstanding.
        await scope.networkDb.taskPaymentClaim.update({
          where: { id: claimId },
          data: { processingStartedAt: new Date(Date.now() - 3 * 60_000) },
        });
        const successor = settled(
          loaded.claims.processTaskPaymentClaim(scope, claimId),
        );
        await successorReply.atNode;
        // The first reply lands while the successor holds the lease.
        firstReply.release();
        expect(await first).toEqual({
          error: `Task payment claim ${claimId} is no longer pending`,
        });
        expect(await fixture.claim(claimId)).toMatchObject({
          status: "PENDING",
          externalPurchaseId: null,
          reviewRequiredAt: null,
          processingToken: expect.any(String),
        });
        successorReply.release();
        expect(await successor).toEqual({
          result: { status: "purchased", purchaseId: "successor-reply" },
        });
        expect(await fixture.claim(claimId)).toMatchObject({
          status: "PURCHASED",
          externalPurchaseId: "successor-reply",
          reviewRequiredAt: null,
          processingToken: null,
        });
        expect(outside.node).toEqual(["mainnet", "mainnet lookup", "mainnet"]);
      },
      CASE_TIMEOUT,
    );
  },
);

describe.runIf(enabled).each(
  // Core refuses to start on today's layout while Preprod is on.
  onSplitLayout ? (["off", "degraded"] as const) : (["off"] as const),
)(
  "An operator's action on a reviewed Mainnet claim, the request naming Preprod, Preprod %s",
  (preprod) => {
    const fixture = world();
    beforeAll(() => fixture.setUp("Mainnet", preprod), SETUP_TIMEOUT);
    afterAll(() => fixture.tearDown(), SETUP_TIMEOUT);

    it.each(["retry", "refund", "resolve"] as const)(
      "%s",
      async (action) => {
        const { loaded } = fixture.state;
        expect([
          loaded.isPreprodOn(),
          loaded.isNetworkRoutingEnabled(),
        ]).toEqual(preprod === "off" ? [false, false] : [false, true]);
        const owner = await fixture.payer(10);
        const claimId = await fixture.pay(await fixture.task(owner));
        const db = fixture.mainnet().networkDb;
        await db.taskPaymentClaim.update({
          where: { id: claimId },
          data: { reviewRequiredAt: new Date() },
        });
        const ledger = () =>
          Promise.all([
            db.taskPaymentClaim.findUniqueOrThrow({ where: { id: claimId } }),
            db.creditBucket.findMany({
              where: { userId: owner.userId },
              orderBy: { id: "asc" },
            }),
            db.transaction.findMany({
              where: { userId: owner.userId },
              orderBy: { id: "asc" },
            }),
          ]);
        const before = await ledger();
        outside.node.length = 0;

        const answer = await fixture.operate(action, claimId, "preprod");

        if (onSplitLayout) {
          // The Task charge route's answer for a Network the middleware refused.
          expect(answer).toEqual({
            status: 403,
            data: null,
            kind: "preprod_off",
            actions: [],
          });
          expect(await ledger()).toEqual(before);
          expect(outside.node).toEqual([]);
          return;
        }
        // Today's layout keeps `origin/main`'s answer: the header is not read
        // while routing is off, and the action takes the Mainnet claim.
        const today = {
          retry: {
            data: { status: "retry_scheduled", reason: "operator retry" },
            node: [],
            claim: { status: "PENDING", reviewRequiredAt: null },
          },
          refund: {
            data: {
              status: "refunded",
              reason: expect.stringMatching(
                /^Administrator .+ refunded claim: operator refund$/,
              ),
              compensated: true,
            },
            node: [],
            claim: {
              status: "REFUNDED",
              refundTransactionId: expect.any(String),
            },
          },
          resolve: {
            data: {
              status: "refunded",
              reason: "Operator resolve confirmed not_found: no purchase yet",
              compensated: true,
            },
            node: ["mainnet lookup"],
            claim: {
              status: "REFUNDED",
              refundTransactionId: expect.any(String),
            },
          },
        }[action];
        expect(answer).toEqual({
          status: 200,
          data: today.data,
          kind: null,
          actions: [action],
        });
        expect(outside.node).toEqual(today.node);
        expect((await ledger())[0]).toMatchObject(today.claim);
      },
      CASE_TIMEOUT,
    );
  },
);
