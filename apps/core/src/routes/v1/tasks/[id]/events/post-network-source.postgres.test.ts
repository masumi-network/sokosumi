/**
 * The Network a Cardano Task payment's schema checks `PaymentSource` against
 * on the split layout is the payment's scope's, never the deployment's
 * `NETWORK`: the one deployment may leave it unset (`env.ts` then says
 * "Preprod") or set either value, and Preprod may be on, off, or switched
 * off by missing Masumi configuration. For each, through Core's `/v1` with a
 * real Coworker key on a real PostgreSQL, a V2 payment, a V1 payment naming
 * Mainnet, one naming Preprod and one naming no Network: the answer, the
 * Network of the debit, the claim and the event, and the node called. A
 * Mainnet payment is accepted wherever Mainnet is its scope; a payload that
 * names Preprod is never charged on Mainnet.
 *
 * Split layout only. Today's layout keeps `origin/main`'s check against
 * `NETWORK`: `post.test.ts`, `helpers/task-credits-spend.postgres.test.ts`.
 * SPLIT_LAYOUT_RUN=must-pass RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… DATABASE_SCHEMA_*=… pnpm --filter core test src/routes/v1/tasks/[id]/events/post-network-source.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { randomBytes, randomUUID } from "node:crypto";
import { convertCreditsToCents } from "@sokosumi/utils";
import { ok } from "neverthrow";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { onSplitLayout, testSchemaNames } from "@/test/split-layout";

const outside = vi.hoisted(() => ({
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
        return ok({ id: `purchase-${network}-${randomUUID()}` });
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
  Boolean(process.env.DATABASE_URL?.startsWith("postgres")) &&
  onSplitLayout;

const SETUP_TIMEOUT = 60_000;
const CASE_TIMEOUT = 60_000;
const NETWORKS = ["mainnet", "preprod"] as const;
type Net = (typeof NETWORKS)[number];
const TAG = { mainnet: "Mainnet", preprod: "Preprod" } as const;

type Preprod = "on" | "off" | "degraded";
type Payload = "V2" | "V1 Mainnet" | "V1 Preprod" | "V1 none";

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
});

/** Where a payment lands: its scope's Network, or nowhere with this answer. */
function expected(
  preprod: Preprod,
  payload: Payload,
  header?: Net,
): { status: number; network?: Net } {
  if (payload !== "V1 Preprod") return { status: 201, network: "mainnet" };
  // While Preprod is on the payload names its Network; a header naming the other is 400.
  if (preprod === "on")
    return header === "mainnet"
      ? { status: 400 }
      : { status: 201, network: "preprod" };
  // Otherwise every payment is Mainnet's, and a source naming Preprod fails validation.
  return { status: 422 };
}

describe
  .runIf(enabled)
  .each(
    (["unset", "Mainnet", "Preprod"] as const).flatMap((label) =>
      (["on", "off", "degraded"] as const).map(
        (preprod) => [label, preprod] as const,
      ),
    ),
  )(
  "A Task payment's PaymentSource on the split layout, NETWORK %s, Preprod %s",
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
    /** The Networks Core may open: Preprod's client refuses while Preprod is off. */
    const open = () => (preprod === "on" ? NETWORKS : (["mainnet"] as const));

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
        data: { preprodEnabled: true },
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
      return { userId: user.id, taskId: created.id };
    }

    function masumiPayment(payload: Payload) {
      const source = (
        {
          V2: "Mainnet",
          "V1 Mainnet": "Mainnet",
          "V1 Preprod": "Preprod",
          "V1 none": undefined,
        } as const
      )[payload];
      const policyId = payload === "V2" ? V2_POLICY_ID : V1_POLICY_ID;
      return {
        blockchainIdentifier: randomBytes(20).toString("hex"),
        identifierFromPurchaser: "aabbccddeeff00112233",
        agentIdentifier:
          payload === "V2"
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

    async function pay(taskId: string, payload: Payload, header?: Net) {
      const response = await loaded.app.request(
        `${loaded.fixture.ORIGIN}/v1/tasks/${taskId}/events`,
        {
          method: "POST",
          headers: {
            origin: loaded.fixture.ORIGIN,
            "content-type": "application/json",
            authorization: `Bearer ${coworker.token}`,
            ...(header && { "x-sokosumi-network": header }),
          },
          body: JSON.stringify({ masumiPayment: masumiPayment(payload) }),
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
      for (const network of NETWORKS) {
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
      const events = await loaded.prisma.taskEvent.findMany({
        where: { taskId },
        select: { network: true },
      });
      return { ...perNetwork, events: events.map((event) => event.network) };
    }

    const cases: [Payload, Net | undefined][] = [
      ["V2", undefined],
      ["V1 Mainnet", undefined],
      ["V1 Preprod", undefined],
      ["V1 none", undefined],
      // The reviewer's second reproduction: a Preprod source sent as Mainnet.
      ["V1 Preprod", "mainnet"],
    ];

    it.each(cases)(
      "%s, header %s",
      async (payload, header) => {
        outside.node.length = 0;
        const { userId, taskId } = await payerTask();
        const answer = await pay(taskId, payload, header);
        const want = expected(preprod, payload, header);
        expect(answer.status, JSON.stringify(answer.body)).toBe(want.status);
        const charged = convertCreditsToCents(-1);
        const none = { debits: [], claims: [] };
        expect(await rows(userId, taskId)).toEqual(
          want.network
            ? {
                ...{ mainnet: none, preprod: none },
                [want.network]: {
                  debits: [charged],
                  claims: [{ network: TAG[want.network], status: "PURCHASED" }],
                },
                events: [want.network],
              }
            : { mainnet: none, preprod: none, events: [] },
        );
        expect(outside.node).toEqual(want.network ? [want.network] : []);
        if (want.status === 422)
          expect(answer.body.message ?? JSON.stringify(answer.body)).toContain(
            "PaymentSource.network must match server network (Mainnet)",
          );
      },
      CASE_TIMEOUT,
    );
  },
);
