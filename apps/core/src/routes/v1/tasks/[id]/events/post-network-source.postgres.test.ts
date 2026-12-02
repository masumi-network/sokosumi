/**
 * `NETWORK` never decides a Task payment on the split layout: the one
 * deployment may leave it unset (`env.ts` then says "Preprod") or set either
 * value, and Preprod may be on, off, or switched off by missing Masumi
 * configuration. For each, through Core's `/v1` with a real Coworker key on a
 * real PostgreSQL, every payload kind with and without a Network header: the
 * answer, every debit and claim in both Network schemas and the Task's events
 * and status in the shared one (raw SQL), and the node called. A Mainnet
 * payment is charged on Mainnet wherever Mainnet is its scope; a payment
 * whose scope is Preprod's, open in this file, is recorded on Preprod at its
 * price with no credits taken, and a Cardano one is bought on Preprod's node;
 * a payload that names Preprod is never charged on Mainnet.
 *
 * Today's layout keeps the Mainnet validation and tag, with Preprod
 * off (Core refuses to start there with it on): its matrix asserts the
 * answers, rows and node calls of a Mainnet deployment for all legacy values.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… [DATABASE_SCHEMA_*=… SPLIT_LAYOUT_RUN=must-pass] pnpm --filter core test src/routes/v1/tasks/[id]/events/post-network-source.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { convertCreditsToCents } from "@sokosumi/utils";
import { ok } from "neverthrow";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { expectCoreLog } from "@/test/core-log";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";

const outside = vi.hoisted(() => ({
  reviewNextPurchase: false,
  pools: [] as Pool[],
  background: [] as Promise<unknown>[],
  /** The Network of each payment client a purchase reached. */
  node: [] as string[],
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
        if (outside.reviewNextPurchase) {
          outside.reviewNextPurchase = false;
          throw new Error("Fixture purchase interrupted");
        }
        return ok({ id: `purchase-${network}-${randomUUID()}` });
      },
      resolveMasumiTaskPaymentPurchase: async () => {
        outside.node.push(`${network} lookup`);
        return ok({
          id: "fixture-purchase",
          onChainState: "Withdrawn",
          CurrentTransaction: { txHash: "fixture-settlement" },
        });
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

/**
 * With a directory, every slot's answer, rows and node calls are written
 * there: the comparison of a release with `origin/main` (both run this file).
 */
const MATRIX_DIR = process.env.TASK_PAYMENT_MATRIX_DIR;
const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));
const observed: Record<string, unknown> = {};

const SETUP_TIMEOUT = 60_000;
const CASE_TIMEOUT = 60_000;
const NETWORKS = ["mainnet", "preprod"] as const;
type Net = (typeof NETWORKS)[number];
const TAG = { mainnet: "Mainnet", preprod: "Preprod" } as const;

type Preprod = "on" | "off" | "degraded";
type Payload =
  | "V2"
  | "V2 Preprod"
  | "V1 Mainnet"
  | "V1 Preprod"
  | "V1 none"
  | "credits";

const V2_POLICY_ID = "67ab0c92c4ac1610895a1c965ee50aba41a8f1513b15240723b3bd0b";
const V1_POLICY_ID = "7e8bdaf2b2b919a3a4b94002cafb50086c0c845fe535d07a77ab7f77";
const CONTRACT = {
  Mainnet: "addr1_source_fixture_contract",
  Preprod: "addr_test1_source_fixture_contract",
} as const;

/** Core loaded afresh for one deployment `NETWORK` and Preprod state; `undefined` leaves `NETWORK` unset. */
async function load(
  network: "Mainnet" | "Preprod" | undefined,
  preprod: Preprod,
) {
  delete (globalThis as { coreDatabase?: unknown }).coreDatabase;
  vi.resetModules();
  vi.unstubAllEnvs();
  vi.stubEnv("NETWORK", network);
  vi.stubEnv("NETWORK_PREPROD_ENABLED", preprod === "off" ? "false" : "true");
  if (preprod === "degraded") {
    // `env.ts` switches Preprod off in production when its Masumi settings are missing.
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("PREPROD_PAYMENT_API_URL", undefined);
    // Production refuses the test defaults' in-memory Soko Bot runtime and Turnstile secret.
    vi.stubEnv("SOKO_BOT_ENABLED", "false");
    vi.stubEnv("TURNSTILE_SECRET_KEY", undefined);
  }
  const fixture = await import("@/test-fixtures/core-session");
  const { default: prisma } = await import("@/lib/db/prisma");
  const { createNetworkScope } = await import("@/lib/db/network-scope");
  const { createPersonalWorkspace } = await import(
    "@/helpers/personal-workspace"
  );
  const { readinessKey } = await import("@/lib/agent-catalog/readiness");
  const { getEnv } = await import("@/config/env");
  const { isPreprodOn, isNetworkRoutingEnabled } = await import(
    "@/lib/network"
  );
  return {
    fixture,
    prisma,
    createNetworkScope,
    createPersonalWorkspace,
    readinessKey,
    getEnv,
    isPreprodOn,
    isNetworkRoutingEnabled,
    app: fixture.createCoreApp(),
  };
}

afterAll(async () => {
  vi.unstubAllEnvs();
  await Promise.all(outside.pools.map((pool) => pool.end()));
  if (MATRIX_DIR) {
    mkdirSync(MATRIX_DIR, { recursive: true });
    writeFileSync(
      `${MATRIX_DIR}/${onSplitLayout ? "split" : "today"}.json`,
      `${JSON.stringify(observed, (_key, value) => (typeof value === "bigint" ? String(value) : value), 2)}\n`,
    );
  }
});

/** Where a payment lands: Mainnet, or nowhere with this answer. */
function expected(
  preprod: Preprod,
  payload: Payload,
  header?: Net,
): { status: number; kind?: string; charged?: Net } {
  const named =
    payload === "V1 Preprod" || payload === "V2 Preprod"
      ? "preprod"
      : payload === "V1 Mainnet" || payload === "V2"
        ? "mainnet"
        : undefined;
  if (preprod === "on") {
    // The payload names its Network; a header naming the other is 400.
    if (named && header && named !== header)
      return { status: 400, kind: "network_mismatch" };
    // A Preprod payment is recorded there and bought on Preprod's node.
    if ((named ?? header) === "preprod")
      return { status: 201, charged: "preprod" };
    return { status: 201, charged: "mainnet" };
  }
  // Otherwise every payment is Mainnet's: a source naming Preprod fails the
  // schema's check, and a request naming Preprod is refused before the route.
  if (named === "preprod") return { status: 422 };
  // As on `origin/main`: with routing off the charge meets the refused scope.
  if (preprod === "off" && payload === "credits" && header === "preprod")
    return { status: 422 };
  if (header === "preprod") return { status: 403, kind: "preprod_off" };
  return { status: 201, charged: "mainnet" };
}

/**
 * `origin/main`'s answer on today's layout, Preprod off: a source is checked
 * against Mainnet, and a charge is Mainnet's, its claim tagged Mainnet.
 */
function expectedToday(
  payload: Payload,
  header?: Net,
): { status: number; message?: string } {
  if (payload === "V1 Preprod" || payload === "V2 Preprod")
    return {
      status: 422,
      message:
        "Key: masumiPayment.PaymentSource.network - PaymentSource.network must match server network (Mainnet)",
    };
  if (header === "preprod")
    return { status: 422, message: "Preprod is switched off" };
  return { status: 201 };
}

describe.runIf(enabled).each(
  (["unset", "Mainnet", "Preprod"] as const).flatMap((label) =>
    // Core refuses to start on today's layout while Preprod is on.
    (onSplitLayout
      ? (["on", "off", "degraded"] as const)
      : (["off"] as const)
    ).map((preprod) => [label, preprod] as const),
  ),
)(
  "A Task payment's PaymentSource, NETWORK %s, Preprod %s",
  (label, preprod) => {
    const deploymentNetwork = label === "unset" ? undefined : label;
    let loaded: Awaited<ReturnType<typeof load>>;
    let coworker: { id: string; token: string };
    let unit: string;
    const userIds: string[] = [];
    const taskIds: string[] = [];
    let vendorId: string;
    const removals: (() => Promise<unknown>)[] = [];
    const networkDb = (network: Net) =>
      loaded.createNetworkScope(network).networkDb;
    /**
     * The Networks Core may open: Preprod's client refuses while Preprod is
     * off. On today's layout Preprod's tables are Mainnet's.
     */
    const open = () =>
      preprod === "on" && onSplitLayout ? NETWORKS : (["mainnet"] as const);

    beforeAll(async () => {
      loaded = await load(deploymentNetwork, preprod);
      const env = loaded.getEnv();
      // `env.ts` defaults an unset NETWORK to "Preprod": the case the check must ignore.
      expect(env.NETWORK).toBe(deploymentNetwork ?? "Preprod");
      expect([loaded.isPreprodOn(), loaded.isNetworkRoutingEnabled()]).toEqual(
        { on: [true, true], off: [false, false], degraded: [false, true] }[
          preprod
        ],
      );
      const { prisma } = loaded;
      const key = await loaded.fixture.createCoworkerKey();
      vendorId = key.vendorId;
      const row = await prisma.coworker.findFirstOrThrow({
        where: { vendorId },
      });
      await prisma.coworker.update({
        where: { id: row.id },
        data: { capabilities: ["tasks"], isWhitelisted: true },
      });
      coworker = { id: row.id, token: key.token };
      unit = randomBytes(30).toString("hex");
      for (const network of open()) {
        const id = randomUUID();
        const write = (remove: boolean) =>
          loaded.createNetworkScope(network).netTransaction(async (tx) => {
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

        // Each Network's V2 source is purchase-ready, as its readiness sync records it.
        const readiness =
          loaded.createNetworkScope(network).sharedDb.syncMetadata;
        const where = { key: loaded.readinessKey(network, "cardanoV2") };
        const before = await readiness.findUnique({ where });
        const cursorId = JSON.stringify([
          {
            policyId: V2_POLICY_ID,
            smartContractAddress: CONTRACT[TAG[network]],
          },
        ]);
        await readiness.upsert({
          where,
          create: { ...where, cursorId, lastSyncedAt: new Date() },
          update: { cursorId },
        });
        removals.push(() =>
          before
            ? readiness.update({ where, data: { cursorId: before.cursorId } })
            : readiness.delete({ where }),
        );
      }
      if (preprod === "on" && onSplitLayout) {
        // Preprod admits a charge only while its pause row says open.
        const pause = loaded.prisma.syncMetadata;
        const where = { key: "network-pause:preprod" };
        const before = await pause.findUnique({ where });
        await pause.upsert({
          where,
          create: { ...where, cursorId: "open", lastSyncedAt: new Date() },
          update: { cursorId: "open" },
        });
        removals.push(() =>
          before
            ? pause.update({ where, data: { cursorId: before.cursorId } })
            : pause.delete({ where }),
        );
      }
    }, SETUP_TIMEOUT);

    afterAll(async () => {
      const { prisma } = loaded;
      for (const remove of removals.reverse()) await remove();
      for (const network of open()) {
        await networkDb(network).taskPaymentClaim.deleteMany({
          where: { transaction: { userId: { in: userIds } } },
        });
      }
      await prisma.task.deleteMany({ where: { id: { in: taskIds } } });
      for (const network of open()) {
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
      await prisma.coworker.deleteMany({ where: { vendorId } });
      await prisma.vendor.deleteMany({ where: { id: vendorId } });
    }, SETUP_TIMEOUT);

    /** A Task of a person with Preprod access and 10 credits on each Network. */
    async function payerTask() {
      const { prisma, fixture } = loaded;
      const user = await fixture.createPasswordUser("Payment source fixture");
      userIds.push(user.id);
      await prisma.user.update({
        where: { id: user.id },
        data: { preprodEnabled: preprod === "on" },
      });
      const workspace = await loaded.createPersonalWorkspace(user.id);
      const cents = convertCreditsToCents(10);
      for (const network of open()) {
        await networkDb(network).transaction.create({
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
      }
      const created = await prisma.task.create({
        data: {
          ownerId: user.id,
          creatorUserId: user.id,
          workspaceId: workspace.id,
          assigneeId: coworker.id,
          name: "Payment source fixture",
          status: "RUNNING",
        },
      });
      taskIds.push(created.id);
      return { userId: user.id, taskId: created.id, workspaceId: workspace.id };
    }

    function masumiPayment(payload: Exclude<Payload, "credits">) {
      const source = (
        {
          V2: "Mainnet",
          "V2 Preprod": "Preprod",
          "V1 Mainnet": "Mainnet",
          "V1 Preprod": "Preprod",
          "V1 none": undefined,
        } as const
      )[payload];
      const v2 = payload === "V2" || payload === "V2 Preprod";
      const policyId = v2 ? V2_POLICY_ID : V1_POLICY_ID;
      return {
        blockchainIdentifier: randomBytes(20).toString("hex"),
        identifierFromPurchaser: "aabbccddeeff00112233",
        agentIdentifier: v2
          ? `${V2_POLICY_ID}${"ab".repeat(29)}000002`
          : `${V1_POLICY_ID}73756d6d617279426f74`,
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
            policyId,
            smartContractAddress: CONTRACT[source],
          },
        }),
      };
    }

    async function pay(
      taskId: string,
      payload: Payload,
      header?: Net,
      expectedContext?: {
        ownerId: string;
        workspaceId: string;
        organizationId: null;
      },
      payment = payload === "credits" ? undefined : masumiPayment(payload),
    ) {
      const response = await loaded.app.request(
        `${loaded.fixture.ORIGIN}/v1/tasks/${taskId}/events${expectedContext ? "/context-v1" : ""}`,
        {
          method: "POST",
          headers: {
            origin: loaded.fixture.ORIGIN,
            "content-type": "application/json",
            authorization: `Bearer ${coworker.token}`,
            ...(header && { "x-sokosumi-network": header }),
          },
          body: JSON.stringify({
            ...(payload === "credits"
              ? { credits: 1 }
              : { masumiPayment: payment }),
            expectedContext,
          }),
        },
      );
      const body = (await response.json()) as {
        message?: string;
        error?: unknown;
      };
      while (outside.background.length > 0) {
        await Promise.allSettled(outside.background.splice(0));
      }
      return { status: response.status, body };
    }

    /**
     * Every debit and claim of a payer in each Network's schema, and its Task's
     * events. Raw SQL: it reads Preprod's tables while Core keeps them closed.
     */
    async function rows(userId: string, taskId: string) {
      const schema = testSchemaNames();
      const perNetwork = {} as Record<
        Net,
        { debits: bigint[]; claims: { network: string; status: string }[] }
      >;
      for (const network of onSplitLayout ? NETWORKS : (["mainnet"] as const)) {
        const name =
          network === "mainnet"
            ? schema.DATABASE_SCHEMA_MAINNET
            : schema.DATABASE_SCHEMA_PREPROD;
        const debits = await loaded.prisma.$queryRawUnsafe<
          { amount: bigint }[]
        >(
          `SELECT "amount" FROM "${name}"."Transaction" WHERE "userId" = $1 AND "amount" < 0`,
          userId,
        );
        perNetwork[network] = {
          debits: debits.map((debit) => debit.amount),
          claims: await loaded.prisma.$queryRawUnsafe(
            `SELECT c."network", c."status"::text AS "status" FROM "${name}"."task_payment_claim" c JOIN "${name}"."Transaction" t ON t."id" = c."transactionId" WHERE t."userId" = $1`,
            userId,
          ),
        };
      }
      const shared = schema.DATABASE_SCHEMA_SHARED;
      const events = await loaded.prisma.$queryRawUnsafe<
        { network: string | null }[]
      >(
        `SELECT "network" FROM "${shared}"."taskEvent" WHERE "taskId" = $1`,
        taskId,
      );
      const [task] = await loaded.prisma.$queryRawUnsafe<{ status: string }[]>(
        `SELECT "status"::text AS "status" FROM "${shared}"."task" WHERE "id" = $1`,
        taskId,
      );
      return {
        ...perNetwork,
        events: events.map((event) => event.network),
        task: task?.status,
      };
    }

    it.each(["policyId", "smartContractAddress"] as const)(
      "checks V2 %s on a context event before charging",
      async (field) => {
        const { userId, workspaceId, taskId } = await payerTask();
        const payment = masumiPayment("V2");
        if (!payment.PaymentSource) throw new Error("Expected a V2 source");
        if (field === "policyId") payment.PaymentSource.policyId = V1_POLICY_ID;
        else payment.PaymentSource.smartContractAddress = CONTRACT.Preprod;
        const before = await rows(userId, taskId);
        outside.node.length = 0;
        const answer = await pay(
          taskId,
          "V2",
          undefined,
          { ownerId: userId, workspaceId, organizationId: null },
          payment,
        );
        expect(answer.status).toBe(422);
        expect(answer.body.message).toContain(
          field === "policyId"
            ? "PaymentSource.policyId must match the agentIdentifier's policy prefix"
            : "PaymentSource.smartContractAddress must be a Mainnet bech32 address",
        );
        expect(await rows(userId, taskId)).toEqual(before);
        expect(outside.node).toEqual([]);
      },
      CASE_TIMEOUT,
    );

    it.runIf(onSplitLayout && preprod === "on")(
      "buys the same identifier independently on each admitted Network",
      async () => {
        const { userId, taskId } = await payerTask();
        const payment = masumiPayment("V1 none");
        outside.node.length = 0;
        for (const network of NETWORKS) {
          expect(
            (await pay(taskId, "V1 none", network, undefined, payment)).status,
          ).toBe(201);
          const claim = await networkDb(
            network,
          ).taskPaymentClaim.findFirstOrThrow({
            where: { blockchainIdentifier: payment.blockchainIdentifier },
          });
          expect(claim).toMatchObject({
            network: TAG[network],
            status: "PURCHASED",
          });
        }
        const before = await rows(userId, taskId);
        for (const network of NETWORKS) {
          expect(
            (await pay(taskId, "V1 none", network, undefined, payment)).status,
          ).toBe(409);
          expect(await rows(userId, taskId)).toEqual(before);
        }
        expect(outside.node).toEqual(["mainnet", "preprod"]);
      },
      CASE_TIMEOUT,
    );

    it.runIf(!onSplitLayout)(
      "lists, retries and settles the admitted context payment on Mainnet",
      async () => {
        const { userId, workspaceId, taskId } = await payerTask();
        const { fixture, prisma, app } = loaded;
        const operator = await fixture.createPasswordUser(
          "Claim operator",
          "admin",
        );
        userIds.push(operator.id);
        const oauth = await fixture.createOAuthToken(operator.id);
        removals.push(() =>
          prisma.oauthClient.delete({ where: { clientId: oauth.clientId } }),
        );
        const headers = {
          authorization: `Bearer ${oauth.token}`,
          "content-type": "application/json",
        };
        outside.node.length = 0;
        expectCoreLog(
          "error",
          "A Masumi task purchase failed before it finished",
        );
        outside.reviewNextPurchase = true;
        const answer = await pay(taskId, "V2", undefined, {
          ownerId: userId,
          workspaceId,
          organizationId: null,
        });
        expect(answer.status).toBe(201);
        const claim = await prisma.taskPaymentClaim.findFirstOrThrow({
          where: { taskEvent: { taskId } },
        });
        expect(claim).toMatchObject({
          network: "Mainnet",
          status: "PENDING",
          reviewRequiredAt: expect.any(Date),
        });
        const list = `${fixture.ORIGIN}/v1/admin/task-payment-claims`;
        const page = await app.request(list, { headers });
        expect(page.status).toBe(200);
        expect((await page.json()).data).toContainEqual(
          expect.objectContaining({ id: claim.id, network: "Mainnet" }),
        );
        const retry = await app.request(`${list}/${claim.id}/retry`, {
          method: "POST",
          headers,
          body: JSON.stringify({ reason: "Review complete" }),
        });
        expect(retry.status).toBe(200);
        const { syncPendingTaskPaymentClaims } = await import(
          "@/services/task-payment-claim.service"
        );
        expect(
          await syncPendingTaskPaymentClaims(
            loaded.createNetworkScope("mainnet"),
          ),
        ).toEqual({ processed: 1, eligible: 1, reviewRequired: 0 });
        const receipt = await app.request(
          `${fixture.ORIGIN}/v1/tasks/${taskId}/receipt`,
          { headers: { authorization: `Bearer ${coworker.token}` } },
        );
        expect(receipt.status).toBe(200);
        expect((await receipt.json()).data).toMatchObject({
          blockchainIdentifier: claim.blockchainIdentifier,
          claimStatus: "PURCHASED",
          settled: true,
          txHash: "fixture-settlement",
        });
        expect(outside.node).toEqual([
          "mainnet",
          "mainnet lookup",
          "mainnet lookup",
        ]);
        expect((await rows(userId, taskId)).mainnet.debits).toEqual([
          convertCreditsToCents(-1),
        ]);
      },
      CASE_TIMEOUT,
    );

    const cases: [Payload, Net | undefined][] = [
      ["V2", undefined],
      ["V1 Mainnet", undefined],
      ["V1 none", undefined],
      ["V1 none", "mainnet"],
      ["V1 Preprod", undefined],
      ["V2 Preprod", undefined],
      // The reviewer's second reproduction: a Preprod source sent as Mainnet.
      ["V1 Preprod", "mainnet"],
      ["V1 Preprod", "preprod"],
      ["V2", "mainnet"],
      ["V1 none", "preprod"],
      ["credits", "preprod"],
    ];

    it.each(cases)(
      "%s, header %s",
      async (payload, header) => {
        outside.node.length = 0;
        const { userId, taskId } = await payerTask();
        const answer = await pay(taskId, payload, header);
        const found = await rows(userId, taskId);
        const kind = (answer.body as { kind?: string }).kind;
        observed[
          `NETWORK ${label}, Preprod ${preprod}, ${payload}, header ${header}`
        ] = {
          status: answer.status,
          kind,
          message: answer.body.message,
          rows: found,
          node: [...outside.node],
        };
        const charged = convertCreditsToCents(-1);
        const none = { debits: [], claims: [] };
        const cardano = payload !== "credits";
        if (!onSplitLayout) {
          const want = expectedToday(payload, header);
          expect({
            status: answer.status,
            kind,
            message: answer.body.message,
          }).toEqual({ ...want, kind: undefined });
          const paid = want.status === 201;
          expect(found).toEqual({
            mainnet: paid
              ? {
                  debits: [charged],
                  claims: [{ network: "Mainnet", status: "PURCHASED" }],
                }
              : none,
            events: paid ? ["mainnet"] : [],
            task: "RUNNING",
          });
          expect(outside.node).toEqual(paid ? ["mainnet"] : []);
          return;
        }
        const want = expected(preprod, payload, header);
        expect(
          [answer.status, want.kind && kind],
          JSON.stringify(answer.body),
        ).toEqual([want.status, want.kind]);
        const paid = want.charged;
        expect(found).toEqual(
          paid
            ? {
                mainnet: none,
                preprod: none,
                [paid]: {
                  debits: [charged],
                  claims: cardano
                    ? [{ network: TAG[paid], status: "PURCHASED" }]
                    : [],
                },
                events: [paid],
                task: "RUNNING",
              }
            : { mainnet: none, preprod: none, events: [], task: "RUNNING" },
        );
        expect(outside.node).toEqual(paid && cardano ? [paid] : []);
        if (want.status === 422)
          expect(answer.body.message ?? JSON.stringify(answer.body)).toContain(
            payload === "credits"
              ? "Preprod is switched off"
              : "PaymentSource.network must match server network (Mainnet)",
          );
      },
      CASE_TIMEOUT,
    );
  },
);
