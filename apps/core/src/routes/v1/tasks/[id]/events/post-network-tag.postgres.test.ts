/**
 * The `network` a Cardano Task payment claim stores on the split layout comes
 * from the payment's Network, never from the deployment's `NETWORK`: the one
 * deployment may leave it unset (`env.ts` then says "Preprod") or set either
 * value. For each, through Core's `/v1` with a real Coworker key on a real
 * PostgreSQL: a Mainnet claim says "Mainnet" and a Preprod claim "Preprod";
 * a real Mainnet claim's reference replayed on Preprod is the final 409
 * before any charge; each Network's claim worker picks up its own pending
 * claims and never the other's.
 *
 * Split layout only. Today's layout keeps `origin/main`'s tag, the
 * deployment's `NETWORK`: `helpers/task-credits-spend.postgres.test.ts`.
 * SPLIT_LAYOUT_RUN=must-pass RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… DATABASE_SCHEMA_*=… pnpm --filter core test src/routes/v1/tasks/[id]/events/post-network-tag.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { randomBytes, randomUUID } from "node:crypto";
import { convertCreditsToCents } from "@sokosumi/utils";
import { ok } from "neverthrow";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { onSplitLayout } from "@/test/split-layout";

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

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres")) &&
  onSplitLayout;

const SETUP_TIMEOUT = 60_000;
const CASE_TIMEOUT = 60_000;
const NETWORKS = ["mainnet", "preprod"] as const;
type Net = (typeof NETWORKS)[number];
const TAG = { mainnet: "Mainnet", preprod: "Preprod" } as const;
const OTHER_NETWORK_CONFLICT =
  "A task payment with this blockchainIdentifier already exists on the other Network";

/** Core loaded afresh for one deployment `NETWORK`; `undefined` leaves it unset. */
async function load(network: "Mainnet" | "Preprod" | undefined) {
  delete (globalThis as { coreDatabase?: unknown }).coreDatabase;
  vi.resetModules();
  vi.unstubAllEnvs();
  vi.stubEnv("NETWORK_PREPROD_ENABLED", "true");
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
  const { syncPendingTaskPaymentClaims } = await import(
    "@/services/task-payment-claim.service"
  );
  const { getEnv } = await import("@/config/env");
  return {
    fixture,
    prisma,
    createNetworkScope,
    createPersonalWorkspace,
    syncPendingTaskPaymentClaims,
    getEnv,
    app: fixture.createCoreApp(),
  };
}

afterAll(async () => {
  vi.unstubAllEnvs();
  await Promise.all(outside.pools.map((pool) => pool.end()));
});

describe.runIf(enabled).each([
  ["unset", undefined],
  ["Mainnet", "Mainnet"],
  ["Preprod", "Preprod"],
] as const)(
  "A Task payment claim's stored Network on the split layout, NETWORK %s",
  (_label, deploymentNetwork) => {
    let loaded: Awaited<ReturnType<typeof load>>;
    let coworker: { id: string; token: string };
    let unit: string;
    const userIds: string[] = [];
    const taskIds: string[] = [];
    let vendorId: string;
    const removals: (() => Promise<unknown>)[] = [];
    const networkDb = (network: Net) =>
      loaded.createNetworkScope(network).networkDb;

    beforeAll(async () => {
      loaded = await load(deploymentNetwork);
      // `env.ts` defaults an unset NETWORK to "Preprod": the case the claim tag must ignore.
      expect(loaded.getEnv().NETWORK).toBe(deploymentNetwork ?? "Preprod");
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
      for (const network of NETWORKS) {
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
      }
    }, SETUP_TIMEOUT);

    afterAll(async () => {
      const { prisma } = loaded;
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
      await prisma.coworker.deleteMany({ where: { vendorId } });
      await prisma.vendor.deleteMany({ where: { id: vendorId } });
    }, SETUP_TIMEOUT);

    /** A Task of a person with Preprod access and 10 Mainnet credits. */
    async function payerTask() {
      const { prisma, fixture } = loaded;
      const user = await fixture.createPasswordUser("Claim tag fixture");
      userIds.push(user.id);
      await prisma.user.update({
        where: { id: user.id },
        data: { preprodEnabled: true },
      });
      const workspace = await loaded.createPersonalWorkspace(user.id);
      const cents = convertCreditsToCents(10);
      await networkDb("mainnet").transaction.create({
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
      const created = await prisma.task.create({
        data: {
          ownerId: user.id,
          creatorUserId: user.id,
          workspaceId: workspace.id,
          assigneeId: coworker.id,
          name: "Claim tag fixture",
          status: "RUNNING",
        },
      });
      taskIds.push(created.id);
      return { userId: user.id, taskId: created.id };
    }

    /** A Cardano V1 payment of one unit, its Network from the header. */
    async function pay(taskId: string, network: Net, reference: string) {
      const response = await loaded.app.request(
        `${loaded.fixture.ORIGIN}/v1/tasks/${taskId}/events`,
        {
          method: "POST",
          headers: {
            origin: loaded.fixture.ORIGIN,
            "content-type": "application/json",
            authorization: `Bearer ${coworker.token}`,
            "x-sokosumi-network": network,
          },
          body: JSON.stringify({
            masumiPayment: {
              blockchainIdentifier: reference,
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
              Amounts: [{ amount: "1", unit }],
            },
          }),
        },
      );
      const body = (await response.json()) as { message?: string };
      while (outside.background.length > 0) {
        await Promise.allSettled(outside.background.splice(0));
      }
      return { status: response.status, message: body.message };
    }

    /** Every claim and debit of a payer on one Network. */
    async function money(network: Net, userId: string) {
      const db = networkDb(network);
      return {
        debits: await db.transaction.findMany({
          where: { userId, amount: { lt: 0 } },
          select: { id: true },
        }),
        claims: await db.taskPaymentClaim.findMany({
          where: { transaction: { userId } },
          select: { id: true, network: true, status: true },
        }),
      };
    }

    it(
      "stores each claim's own Network, refuses the cross-Network replay before any charge, and leaves each pending claim to its own Network's worker",
      async () => {
        outside.node.length = 0;
        const claims = {} as Record<Net, { id: string; userId: string }>;
        for (const network of NETWORKS) {
          const { userId, taskId } = await payerTask();
          const reference = randomBytes(20).toString("hex");
          expect((await pay(taskId, network, reference)).status).toBe(201);
          const [claim] = (await money(network, userId)).claims;
          expect(claim).toMatchObject({
            network: TAG[network],
            status: "PENDING",
          });
          if (!claim) throw new Error("claim missing");
          claims[network] = { id: claim.id, userId };

          // The reviewer's replay: the same reference on the other Network.
          const other = network === "mainnet" ? "preprod" : "mainnet";
          const before = {
            mainnet: await money("mainnet", userId),
            preprod: await money("preprod", userId),
          };
          const replay = await payerTask();
          const otherBefore = await money(other, replay.userId);
          const refused = await pay(replay.taskId, other, reference);
          expect([refused.status, refused.message]).toEqual([
            409,
            OTHER_NETWORK_CONFLICT,
          ]);
          expect(await money(other, replay.userId)).toEqual(otherBefore);
          expect(
            await loaded.prisma.taskEvent.count({
              where: { taskId: replay.taskId },
            }),
          ).toBe(0);
          expect({
            mainnet: await money("mainnet", userId),
            preprod: await money("preprod", userId),
          }).toEqual(before);
        }
        expect(outside.node).toEqual([]);

        // Each Network's worker settles its own claim and leaves the other's:
        // Preprod's first, so Mainnet's claim is still there to be left alone.
        const status = async (network: Net) =>
          (
            await networkDb(network).taskPaymentClaim.findUniqueOrThrow({
              where: { id: claims[network].id },
              select: { status: true },
            })
          ).status;
        for (const [network, other] of [
          ["preprod", "mainnet"],
          ["mainnet", "preprod"],
        ] as const) {
          outside.node.length = 0;
          const otherBefore = await status(other);
          await loaded.syncPendingTaskPaymentClaims(
            loaded.createNetworkScope(network),
          );
          expect(outside.node.length).toBeGreaterThan(0);
          expect(outside.node.every((called) => called === network)).toBe(true);
          expect(await status(network)).toBe("PURCHASED");
          expect(await status(other)).toBe(otherBefore);
        }
      },
      CASE_TIMEOUT,
    );
  },
);
