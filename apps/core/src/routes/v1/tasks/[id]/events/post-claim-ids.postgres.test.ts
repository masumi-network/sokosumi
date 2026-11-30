/**
 * The ids of Task payment claims the event route creates, on a real
 * PostgreSQL through Core's `/v1` with a real Coworker key, on both layouts,
 * under the real clock and under a clock frozen in one millisecond: each id is
 * a UUIDv7 whose time is not after its row's `createdAt`, and the ids sort in
 * the order the requests were made. On the split layout the raw claim insert
 * mints its id with the `uuid` package before it takes the row time, for
 * Mainnet's claims and for Preprod's (Preprod on and open there).
 *
 * `TASK_CLAIM_ID_COUNT` sets the number of requests per clock (default 50;
 * the review's proof used 1,000). The file runs unchanged on `origin/main`'s
 * code; `CLAIM_ID_OUTCOME_DIR` keeps each run's counts.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… [DATABASE_SCHEMA_*=… SPLIT_LAYOUT_RUN=must-pass] pnpm --filter core test src/routes/v1/tasks/[id]/events/post-claim-ids.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { onSplitLayout } from "@/test/split-layout";

// Before any import reads the environment: a Mainnet deployment, with
// Preprod on in the split run only.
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
}));
vi.mock("@vercel/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/functions")>()),
  waitUntil: (promise: Promise<unknown>) => {
    outside.background.push(promise);
  },
}));
// The deferred purchase does not run: only the request writes the claim.
vi.mock("@/services/task-payment-claim.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/task-payment-claim.service")
  >()),
  processTaskPaymentClaim: async () => ({ status: "skipped" }),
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
import { PREPROD_PAUSE_KEY } from "@/helpers/preprod-control";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import {
  createCoreApp,
  createCoworkerKey,
  createPasswordUser,
  ORIGIN,
} from "@/test-fixtures/core-session";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

const COUNT = Number(process.env.TASK_CLAIM_ID_COUNT ?? 50);
const SETUP_TIMEOUT = 60_000;
const CASE_TIMEOUT = Math.max(120_000, COUNT * 500);
const mainnet = () => createNetworkScope("mainnet").networkDb;
/** The Networks whose claims this run makes: Preprod only on the split layout. */
const NETWORKS = onSplitLayout
  ? (["mainnet", "preprod"] as const)
  : (["mainnet"] as const);

const made = {
  userIds: [] as string[],
  taskIds: [] as string[],
  vendorIds: [] as string[],
};
const removals: (() => Promise<unknown>)[] = [];
const outcomes: Record<string, unknown> = {};
let app: ReturnType<typeof createCoreApp>;
let coworker: { id: string; token: string };
let unit: string;
let taskId: string;
let payerId: string;

/** The millisecond in a UUIDv7's first 48 bits. */
function idTime(id: string) {
  return Number.parseInt(id.replaceAll("-", "").slice(0, 12), 16);
}

async function pay(reference: string, network: "mainnet" | "preprod") {
  const response = await app.request(`${ORIGIN}/v1/tasks/${taskId}/events`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      authorization: `Bearer ${coworker.token}`,
      // Mainnet's claims as before: no header.
      ...(network === "preprod" && { "x-sokosumi-network": "preprod" }),
    },
    body: JSON.stringify({
      masumiPayment: {
        blockchainIdentifier: reference,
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
  await response.text();
  while (outside.background.length > 0) {
    await Promise.allSettled(outside.background.splice(0));
  }
  return response.status;
}

describe.skipIf(!enabled)(
  "the ids of route-created Task payment claims",
  () => {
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
      for (const network of NETWORKS) {
        const id = randomUUID();
        const write = (remove: boolean) =>
          createNetworkScope(network).netTransaction(async (tx) => {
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
      if (onSplitLayout) {
        // Preprod admits a payment only while its pause row says open.
        const where = { key: PREPROD_PAUSE_KEY };
        const kept = await prisma.syncMetadata.findUnique({ where });
        await prisma.syncMetadata.upsert({
          where,
          create: { ...where, cursorId: "open", lastSyncedAt: new Date() },
          update: { cursorId: "open" },
        });
        removals.push(() =>
          kept
            ? prisma.syncMetadata.update({ where, data: kept })
            : prisma.syncMetadata.delete({ where }),
        );
      }
      const user = await createPasswordUser("Claim id payer");
      made.userIds.push(user.id);
      payerId = user.id;
      await prisma.user.update({
        where: { id: user.id },
        data: { preprodEnabled: true },
      });
      const workspace = await createPersonalWorkspace(user.id);
      const cents = convertCreditsToCents(4 * COUNT);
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
      const task = await prisma.task.create({
        data: {
          ownerId: user.id,
          creatorUserId: user.id,
          workspaceId: workspace.id,
          assigneeId: coworker.id,
          name: "Claim id fixture",
          status: "RUNNING",
        },
      });
      made.taskIds.push(task.id);
      taskId = task.id;
    }, SETUP_TIMEOUT);

    afterAll(async () => {
      const dir = process.env.CLAIM_ID_OUTCOME_DIR;
      if (dir) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          `${dir}/${onSplitLayout ? "split" : "today"}.json`,
          `${JSON.stringify(outcomes, null, 2)}\n`,
        );
      }
      for (const network of NETWORKS)
        await createNetworkScope(network).networkDb.taskPaymentClaim.deleteMany(
          { where: { transaction: { userId: { in: made.userIds } } } },
        );
      const db = mainnet();
      for (const network of NETWORKS.slice(1))
        await createNetworkScope(network).networkDb.transaction.deleteMany({
          where: { userId: { in: made.userIds } },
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

    it.each(
      // Every real-clock case first: the `uuid` package's v7 generator keeps
      // the last time it used, so ids made after a frozen clock ahead of the
      // real one carry that later time.
      (["real", "frozen"] as const).flatMap((clock) =>
        NETWORKS.map((network) => [network, clock] as const),
      ),
    )(
      "gives each %s claim a v7 id not after its createdAt, in request order, under the %s clock",
      async (network, clock) => {
        const prefix = `${clock}-${randomBytes(4).toString("hex")}-`;
        const references = Array.from(
          { length: COUNT },
          (_, index) => `${prefix}${String(index).padStart(6, "0")}`,
        );
        if (clock === "frozen") {
          // Every row of every request in one millisecond.
          vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 1_000 });
        }
        try {
          for (const reference of references)
            expect(await pay(reference, network)).toBe(201);
        } finally {
          vi.useRealTimers();
        }
        const rows = await createNetworkScope(
          network,
        ).networkDb.taskPaymentClaim.findMany({
          where: { blockchainIdentifier: { startsWith: prefix } },
          select: { id: true, createdAt: true, blockchainIdentifier: true },
        });
        expect(rows).toHaveLength(COUNT);
        const byRequest = [...rows].sort((a, b) =>
          a.blockchainIdentifier.localeCompare(b.blockchainIdentifier),
        );
        const byId = [...rows].sort((a, b) => (a.id < b.id ? -1 : 1));
        const counts = {
          notV7: rows.filter((row) => row.id[14] !== "7").length,
          idAfterCreatedAt: rows.filter(
            (row) => idTime(row.id) > row.createdAt.getTime(),
          ).length,
          outOfRequestOrder: byId.filter(
            (row, index) => row.id !== byRequest[index]?.id,
          ).length,
          createdAtMilliseconds: new Set(
            rows.map((row) => row.createdAt.getTime()),
          ).size,
        };
        outcomes[network === "mainnet" ? clock : `${network} ${clock}`] = {
          count: COUNT,
          ...counts,
        };
        expect(counts).toMatchObject({
          notV7: 0,
          idAfterCreatedAt: 0,
          outOfRequestOrder: 0,
        });
        if (clock === "frozen") expect(counts.createdAtMilliseconds).toBe(1);
        expect(payerId).toBeTruthy();
      },
      CASE_TIMEOUT,
    );
  },
);
