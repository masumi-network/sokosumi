/**
 * `GET /sync/jobs` on a real PostgreSQL: the real route, handler, lease and
 * Job sync, with doubles of the payment node, the seller and the notices.
 *
 * - The public phases in order, and a direct Preprod run beside them.
 * - Mainnet's tick as `origin/main` sent it (`jobs-mainnet.base.json`,
 *   recorded on `origin/main` with RECORD_JOBS_MAINNET_BASE=true), on both
 *   layouts: every statement with its binds and transaction, except a write
 *   of the purchase diff cursor, which is compared by the row it leaves after
 *   each write (`test_cursor_image`, a trigger of this test's database).
 *
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core test src/routes/sync/jobs/get.postgres.test.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createPrismaClient } from "@sokosumi/database/client";
import { CMO_SOKO_BOT_VERSION_ID } from "@sokosumi/soko-bot";
import { makeJobStatusChannelName } from "@sokosumi/utils";
import { Hono } from "hono";
import { err, ok, type Result } from "neverthrow";
import { Client, type Pool } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { NetworkDb, NetworkScope } from "@/lib/db/network-scope";
import type { Network } from "@/lib/network";
import { coreLogEvents, expectCoreLog } from "@/test/core-log";
import { copyPostgresTestDatabase } from "@/test/postgres-database-copy";
import { observePool, observing } from "@/test/spend-comparison";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";
import {
  inSendOrder,
  isControl,
  planOf,
  type Sent,
} from "@/test/statement-log";

const state = vi.hoisted(() => ({
  pools: [] as Pool[],
  pending: [] as Promise<unknown>[],
  order: [] as string[],
  diff: vi.fn(),
  purchase: vi.fn(),
  agent: vi.fn(),
  publish: vi.fn(),
  webhook: vi.fn(async () => ({ status: "success" })),
  emails: vi.fn(async () => {}),
  /** Set by a test that reads its environment through this, not the process's. */
  env: undefined as undefined | Record<string, unknown>,
  checkIn: vi.fn((..._args: unknown[]) => "test-check-in"),
  captureException: vi.fn(),
}));

/** The work each request deferred, kept apart when requests overlap. */
const deferred = await vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  return new AsyncLocalStorage<Promise<unknown>[]>();
});

vi.unmock("@/lib/db/prisma");
vi.mock("@/config/env", async (load) => {
  const actual = await load<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () =>
      state.env
        ? {
            ...actual.getEnv(),
            DATABASE_URL: process.env.DATABASE_URL,
            DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
            ...state.env,
          }
        : actual.getEnv(),
  };
});
vi.mock("@sentry/node", async (load) => ({
  ...(await load<typeof import("@sentry/node")>()),
  captureCheckIn: state.checkIn,
  captureException: state.captureException,
}));
vi.mock("@vercel/functions", async (load) => ({
  ...(await load<typeof import("@vercel/functions")>()),
  attachDatabasePool: (pool: Pool) => {
    state.pools.push(pool);
    observePool(pool);
  },
  waitUntil: (work: Promise<unknown>) =>
    (deferred.getStore() ?? state.pending).push(work),
}));
vi.mock("@/clients/masumi", () => ({
  masumiClients: (network: Network) => ({
    payment: {
      getPurchasesDiff: (since: Date, cursor: string | null) =>
        state.diff(network, since, cursor),
      getPurchaseByBlockchainIdentifier: (identifier: string) =>
        state.purchase(network, identifier),
    },
  }),
}));
vi.mock("@sokosumi/masumi", async (load) => ({
  ...(await load<typeof import("@sokosumi/masumi")>()),
  createAgentClient: () => ({ fetchAgentJobStatus: state.agent }),
}));
vi.mock("@/lib/ably/client", () => ({
  getRestClient: () => ({
    channels: {
      get: (channel: string) => ({
        publish: (event: string, payload: unknown) =>
          state.publish(channel, event, payload),
      }),
    },
  }),
}));
vi.mock("@sokosumi/net", async (load) => ({
  ...(await load<typeof import("@sokosumi/net")>()),
  postWebhook: state.webhook,
}));
vi.mock("@/clients/email.client", async (load) => ({
  ...(await load<typeof import("@/clients/email.client")>()),
  sendEmails: state.emails,
}));

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/**
 * The time every tick of this file runs at: the start of its run, to the
 * second. A tick's lease is held by the database's clock, so this is the real
 * one; a recording keeps a time as its distance from it.
 */
const clock = new Date(Math.floor(Date.now() / 1000) * 1000);
const deadline = new Date(clock.getTime() + DAY);
const times = { createdAt: clock, updatedAt: clock };
/** Longer than this file runs, so a tick at `clock` holds its lease. */
const LOCK_TIMEOUT = HOUR;
const workspaceId = "25050000-0000-7000-8000-000000000001";
const projectId = "25050000-0000-7000-8000-000000000002";
const organizationWorkspaceId = "25050000-0000-7000-8000-000000000003";
const organizationId = "job-sync-organization";
const ownerId = "job-sync-owner";
const cursorKey = "purchase-diff-sync:v2";
const preprodCursorKey = `preprod:${cursorKey}`;
const hook = (network: Network) => `https://${network}.example.test/jobs`;
const recipient = (network: Network) => `${network}@example.test`;
const terms = {
  mainnet: {
    backfill: "aa11",
    poll: "aa22",
    refund: "aa33",
    sellerVkey: "ccdd",
    inputHash: "ffaa",
    pollExternalId: "poll-purchase",
    refundExternalId: "refund",
  },
  preprod: {
    backfill: "bb11",
    poll: "bb22",
    refund: "bb33",
    sellerVkey: "ddee",
    inputHash: "ffbb",
    // A Mainnet lookup finds a different purchase with this external id.
    pollExternalId: "refund",
    refundExternalId: "preprod-refund",
  },
} as const;

async function fundProject(db: NetworkDb) {
  await db.transaction.create({
    data: {
      id: "project-grant",
      amount: 500n,
      organizationId,
      sourceCreditBucket: {
        create: {
          id: "project-bucket",
          amount: 500n,
          organizationId,
          projectId,
        },
      },
    },
  });
}

async function seed(db: NetworkDb, network: Network) {
  const purchaseTerms = terms[network];
  await db.agent.create({
    data: {
      id: "agent",
      blockchainIdentifier: "aabb",
      name: network,
      apiBaseUrl: `https://${network}.example.test`,
      isShown: true,
      lastUptimeCheck: clock,
      uptimeCheckCount: 1,
      uptimeCount: 1,
      pricing: { create: { id: "pricing", pricingType: "FREE", ...times } },
      ...times,
    },
  });
  await db.job.create({
    data: {
      id: "poll-agent",
      agentId: "agent",
      agentJobId: `${network}-agent`,
      workspaceId,
      ownerId,
      jobType: "FREE",
      ...times,
    },
  });
  for (const [id, blockchainIdentifier] of [
    ["backfill", purchaseTerms.backfill],
    ["poll-purchase", purchaseTerms.poll],
    ["refund", purchaseTerms.refund],
  ] as const) {
    const projectRefund = network === "preprod" && id === "refund";
    await db.transaction.create({
      data: {
        id,
        amount: -100n,
        userId: ownerId,
        ...(projectRefund && {
          organizationId,
          creditConsumptions: {
            create: { bucketId: "project-bucket", amount: 100n },
          },
        }),
        ...times,
      },
    });
    await db.job.create({
      data: {
        id,
        agentId: "agent",
        agentJobId: id,
        workspaceId: projectRefund ? organizationWorkspaceId : workspaceId,
        ownerId,
        jobType: "PAID",
        blockchainIdentifier,
        transactionId: id,
        identifierFromPurchaser: id,
        sellerVkey: purchaseTerms.sellerVkey,
        payByTime: deadline,
        submitResultTime: deadline,
        unlockTime: deadline,
        externalDisputeUnlockTime: deadline,
        ...(id === "poll-purchase" && { paymentSourceType: "Web3CardanoV2" }),
        ...(projectRefund && { organizationId, projectId }),
        ...times,
      },
    });
    if (id === "backfill") {
      await db.jobEvent.create({
        data: {
          id: "backfill-input",
          jobId: id,
          status: "INITIATED",
          input: {
            create: {
              id,
              input: "{}",
              inputHash: purchaseTerms.inputHash,
              ...times,
            },
          },
          ...times,
        },
      });
    } else {
      await db.jobPurchase.create({
        data: {
          id,
          jobId: id,
          externalId:
            id === "refund"
              ? purchaseTerms.refundExternalId
              : purchaseTerms.pollExternalId,
          onChainStatus: id === "refund" ? "REFUND_WITHDRAWN" : "FUNDS_LOCKED",
          ...times,
        },
      });
    }
  }
}

function payment(
  id: string,
  blockchainIdentifier: string,
  state: string,
  network: Network = "mainnet",
  changedAt = new Date(clock.getTime() - 600_000),
) {
  const epoch = String(deadline.getTime());
  const { inputHash, sellerVkey } = terms[network];
  return {
    id,
    blockchainIdentifier,
    inputHash,
    agentIdentifier: "aabb",
    SellerWallet: { walletVkey: sellerVkey },
    metadata: JSON.stringify({ inputData: {}, jobId: "backfill" }),
    payByTime: epoch,
    submitResultTime: epoch,
    unlockTime: epoch,
    externalDisputeUnlockTime: epoch,
    onChainState: state,
    NextAction: { requestedAction: "None", errorType: null },
    nextActionOrOnChainStateOrResultLastChangedAt: changedAt,
  };
}

type Lease = ReturnType<
  typeof import("@/services/network-sync-lease").networkSyncLease
>;

/**
 * Runs `work` with the lease a tick of the Network holds: its Lock row taken
 * now and, on Preprod, the generation the control reads open at.
 */
async function withTickLease<T>(
  scope: NetworkScope,
  work: (lease: Lease) => Promise<T>,
): Promise<T> {
  const { syncLockService } = await import("@/services/sync-lock.service");
  const { networkSyncLease } = await import("@/services/network-sync-lease");
  const { readPreprodControl } = await import("@/helpers/preprod-control");
  const { networkKey } = await import("@/lib/network");
  const lock = await syncLockService.acquireLock(
    networkKey(scope.network, "jobs-sync"),
  );
  try {
    const control =
      scope.network === "preprod" ? await readPreprodControl() : null;
    if (control && control.state !== "open")
      throw new Error(`Preprod's control reads ${control.state}`);
    return await work(
      networkSyncLease(scope, lock, control?.generation ?? null),
    );
  } finally {
    await syncLockService.releaseLock(lock.key, lock.ownerToken);
  }
}

const url = process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL;
describe.runIf(process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" && !!url)(
  "Jobs cron over PostgreSQL",
  () => {
    let database: Awaited<ReturnType<typeof copyPostgresTestDatabase>>;
    let app: Hono;
    let mainnet: NetworkScope;
    let preprod: NetworkScope | undefined;
    let service: typeof import("@/services/job-sync.service").jobSyncService;
    let channelEnvironment: ReturnType<
      typeof import("@/lib/ably/realtime-channel-environment").getRealtimeChannelEnvironment
    >;

    beforeAll(async () => {
      if (!url) throw new Error("Missing Jobs cron test database");
      database = await copyPostgresTestDatabase(url, "cron_test");
      delete (globalThis as { coreDatabase?: unknown }).coreDatabase;
      vi.resetModules();
      vi.stubEnv("DATABASE_URL", database.url);
      vi.stubEnv("DATABASE_URL_UNPOOLED", database.url);
      vi.stubEnv("NETWORK", "Mainnet");
      vi.stubEnv("LOCK_TIMEOUT", String(LOCK_TIMEOUT));
      vi.stubEnv("NETWORK_PREPROD_ENABLED", String(onSplitLayout));
      vi.stubEnv("JOB_FAILURE_WEBHOOK_URL", hook("mainnet"));
      vi.stubEnv("PREPROD_JOB_FAILURE_WEBHOOK_URL", hook("preprod"));
      vi.stubEnv("JOB_FAILURE_NOTIFICATION_EMAILS", recipient("mainnet"));
      vi.stubEnv(
        "PREPROD_JOB_FAILURE_NOTIFICATION_EMAILS",
        recipient("preprod"),
      );
      const { createNetworkScope } = await import("@/lib/db/network-scope");
      const { getRealtimeChannelEnvironment } = await import(
        "@/lib/ably/realtime-channel-environment"
      );
      channelEnvironment = getRealtimeChannelEnvironment();
      mainnet = createNetworkScope("mainnet");
      preprod = onSplitLayout ? createNetworkScope("preprod") : undefined;
      const shared = mainnet.sharedDb;
      await shared.user.create({
        data: {
          id: ownerId,
          name: "Owner",
          email: "job-sync-owner@example.test",
          emailVerified: true,
          preprodEnabled: true,
          workspace: { create: { id: workspaceId } },
          ...times,
        },
      });
      await seed(mainnet.networkDb, "mainnet");
      if (preprod) {
        // An ended Cuso's Project still has credits to drain if a refund reaches it.
        await shared.organization.create({
          data: {
            id: organizationId,
            name: "Jobs",
            slug: organizationId,
            workspace: {
              create: {
                id: organizationWorkspaceId,
                projects: { create: { id: projectId, name: "Funded Project" } },
              },
            },
          },
        });
        await shared.sokoBot.create({
          data: {
            workspaceId: organizationWorkspaceId,
            projectId,
            versionId: CMO_SOKO_BOT_VERSION_ID,
            archivedAt: clock,
          },
        });
        await fundProject(mainnet.networkDb);
        await fundProject(preprod.networkDb);
        await seed(preprod.networkDb, "preprod");
        // A tick runs only while Preprod reads open, and each write checks it.
        const { setPreprodPaused } = await import("@/helpers/preprod-control");
        await setPreprodPaused({
          paused: false,
          operatorId: ownerId,
          reason: "Jobs cron test",
        });
      }
      service = (await import("@/services/job-sync.service")).jobSyncService;
      const { default: mount } = await import("./get");
      const sync = new Hono();
      mount(sync);
      app = new Hono().route("/sync", sync);
    }, 60_000);

    afterAll(async () => {
      delete (globalThis as { coreDatabase?: unknown }).coreDatabase;
      await Promise.all(state.pools.splice(0).map((pool) => pool.end()));
      await database?.drop();
      vi.unstubAllEnvs();
    }, 30_000);

    const options = () => ({
      abortSignal: new AbortController().signal,
      deadlineMs: Date.now() + 60_000,
      shouldContinue: () => true,
    });

    it("runs the public phases in order, then isolates a direct Preprod run", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(clock);
      try {
        const main = mainnet.networkDb;
        let preprodResultAtPoll: string | null | undefined;
        state.purchase.mockImplementation(
          async (network: Network, identifier: string) => {
            state.order.push(`${network}:${identifier}`);
            if (identifier === terms[network].backfill) {
              const db = network === "mainnet" ? main : preprod?.networkDb;
              expect(
                await db?.creditBucket.count({
                  where: { referenceType: "REFUND" },
                }),
              ).toBe(0);
              return ok(
                payment("backfilled", identifier, "FundsLocked", network),
              );
            }
            if (network === "preprod") {
              const stored = await preprod?.networkDb.jobPurchase.findUnique({
                where: { jobId: "poll-purchase" },
              });
              preprodResultAtPoll = stored?.resultHash;
            }
            return ok(
              payment(
                terms[network].pollExternalId,
                identifier,
                "ResultSubmitted",
                network,
              ),
            );
          },
        );
        state.diff.mockImplementation(async (network: Network) => {
          state.order.push(`${network}:diff`);
          return network === "mainnet"
            ? ok([
                payment(
                  "backfilled",
                  terms.mainnet.backfill,
                  "RefundWithdrawn",
                ),
              ])
            : ok([
                {
                  ...payment(
                    terms.preprod.pollExternalId,
                    terms.preprod.poll,
                    "FundsLocked",
                    "preprod",
                  ),
                  resultHash: "preprod-diff-result",
                },
              ]);
        });
        state.agent.mockImplementation(
          async (_agent: unknown, jobId: string) => {
            if (!jobId.endsWith("-agent")) return err("pending");
            const network = jobId === "mainnet-agent" ? "mainnet" : "preprod";
            state.order.push(`${network}:agent`);
            return ok({
              status: "failed",
              statusHash: `${network}-failed`,
              result: `[file](https://${network}.example.test/result.pdf) [page](https://${network}.example.test/result)`,
            });
          },
        );
        state.emails.mockImplementation(async () => {
          state.order.push("email");
        });
        const response = await app.request("/sync/jobs", {
          headers: { authorization: "Bearer test-cron-secret" },
        });
        expect(response.status).toBe(200);
        for (const work of state.pending) await work;
        state.pending.length = 0;
        expect(state.order).toEqual([
          "mainnet:aa11",
          "mainnet:diff",
          "mainnet:aa22",
          "mainnet:agent",
          "email",
        ]);
        expect(
          await main.jobPurchase.findUnique({ where: { jobId: "backfill" } }),
        ).toMatchObject({
          externalId: "backfilled",
          onChainStatus: "REFUND_WITHDRAWN",
        });
        const backfilledJob = await main.job.findUniqueOrThrow({
          where: { id: "backfill" },
        });
        expect(backfilledJob.refundedTransactionId).toEqual(expect.any(String));
        expect(
          await main.jobPurchase.findUnique({
            where: { jobId: "poll-purchase" },
          }),
        ).toMatchObject({ onChainStatus: "RESULT_SUBMITTED" });
        expect(
          await main.creditBucket.findMany({
            where: { referenceType: "REFUND" },
            orderBy: { referenceId: "asc" },
          }),
        ).toMatchObject([
          {
            referenceId: "backfill",
            amount: 100n,
            sourceTransactionId: backfilledJob.refundedTransactionId,
          },
          { referenceId: "refund", amount: 100n },
        ]);
        expect(await main.link.count()).toBe(1);
        const before = await mainnet.sharedDb.syncMetadata.findUnique({
          where: { key: cursorKey },
        });
        expect(before).not.toBeNull();

        if (preprod) {
          const ledger = (db: NetworkDb) =>
            Promise.all([
              db.transaction.findMany({ orderBy: { id: "asc" } }),
              db.creditBucket.findMany({ orderBy: { id: "asc" } }),
              db.creditConsumption.findMany({ orderBy: { id: "asc" } }),
            ]);
          const mainLedgerBefore = await ledger(main);
          const preprodLedgerBefore = await ledger(preprod.networkDb);
          state.order.length = 0;
          const scopeOfRun = preprod;
          const preprodRun = await withTickLease(scopeOfRun, (lease) =>
            service.syncUnfinishedJobs({
              scope: scopeOfRun,
              lease,
              ...options(),
            }),
          );
          const { refundJob } = await import("@/services/job-refund");
          const scope = preprod;
          await scope.netTransactionOnce(
            (tx) => refundJob(scope, "refund", tx),
            { timeout: 20_000 },
          );
          for (const work of state.pending) await work;
          expect(state.order).toEqual([
            "preprod:bb11",
            "preprod:diff",
            "preprod:bb22",
            "preprod:agent",
            "email",
          ]);
          expect(state.diff).toHaveBeenCalledWith(
            "preprod",
            new Date(clock.getTime() - 30 * DAY),
            null,
          );
          expect(preprodResultAtPoll).toBe("preprod-diff-result");
          expect(await ledger(main)).toEqual(mainLedgerBefore);
          expect(await ledger(preprod.networkDb)).toEqual(preprodLedgerBefore);
          expect(preprodRun.unfinishedFound).toBe(3);
          expect(
            await preprod.networkDb.job.findUnique({ where: { id: "refund" } }),
          ).toMatchObject({ refundedTransactionId: null });
          expect(
            await preprod.networkDb.jobPurchase.findUnique({
              where: { jobId: "poll-purchase" },
            }),
          ).toMatchObject({ onChainStatus: "RESULT_SUBMITTED" });
          expect(await preprod.networkDb.link.findMany()).toMatchObject([
            { url: "https://preprod.example.test/result" },
          ]);
          expect(await main.link.findMany()).toMatchObject([
            { url: "https://mainnet.example.test/result" },
          ]);
          expect(await preprod.networkDb.blob.findMany()).toMatchObject([
            { sourceUrl: "https://preprod.example.test/result.pdf" },
          ]);
          expect(await main.blob.findMany()).toMatchObject([
            { sourceUrl: "https://mainnet.example.test/result.pdf" },
          ]);
          expect(
            await mainnet.sharedDb.syncMetadata.findUnique({
              where: { key: `preprod:preprod:${cursorKey}` },
            }),
          ).toBeNull();
          expect(
            await mainnet.sharedDb.syncMetadata.findUnique({
              where: { key: preprodCursorKey },
            }),
          ).not.toBeNull();
          expect(
            await mainnet.sharedDb.syncMetadata.findUnique({
              where: { key: cursorKey },
            }),
          ).toEqual(before);
        }
        for (const network of preprod
          ? (["mainnet", "preprod"] as const)
          : (["mainnet"] as const)) {
          expect(state.publish).toHaveBeenCalledWith(
            makeJobStatusChannelName(
              network,
              workspaceId,
              ownerId,
              channelEnvironment,
            ),
            "job_status_data",
            expect.objectContaining({ jobId: "poll-agent" }),
          );
          expect(state.webhook).toHaveBeenCalledWith(
            hook(network),
            expect.objectContaining({ jobId: "poll-agent" }),
            expect.anything(),
          );
          expect(state.emails).toHaveBeenCalledWith([
            expect.objectContaining({ to: [recipient(network)] }),
          ]);
        }
        expect(state.webhook).toHaveBeenCalledTimes(preprod ? 2 : 1);
        expect(state.emails).toHaveBeenCalledTimes(preprod ? 2 : 1);

        const first = {
          ...payment("backfilled", "aa11", "RefundWithdrawn"),
          resultHash: "saved-prefix",
        };
        const second = {
          ...payment("poll-purchase", "aa22", "ResultSubmitted"),
          resultHash: "forced-failure",
        };
        const table = mainnet.networkTable("jobPurchase");
        await main.$executeRaw`
        ALTER TABLE ${table} ADD CHECK ("resultHash" <> 'forced-failure')
      `;
        state.diff.mockResolvedValueOnce(ok([first, second]));
        expectCoreLog("error", "Could not apply a changed purchase to its job");
        await withTickLease(mainnet, (lease) =>
          service.syncUnfinishedJobs({ scope: mainnet, lease, ...options() }),
        );
        expect(
          await main.jobPurchase.findUnique({ where: { jobId: "backfill" } }),
        ).toMatchObject({ resultHash: "saved-prefix" });
        const parked = await mainnet.sharedDb.syncMetadata.findUniqueOrThrow({
          where: { key: cursorKey },
        });
        expect(JSON.parse(parked.cursorId ?? "null")).toEqual({
          changedAt:
            first.nextActionOrOnChainStateOrResultLastChangedAt.toISOString(),
          cursorId: first.id,
          stableThrough: new Date(clock.getTime() - 300_000).toISOString(),
          version: 1,
        });
        state.diff.mockResolvedValueOnce(
          err(new Error("temporary payment diff failure")),
        );
        await withTickLease(mainnet, (lease) =>
          service.syncUnfinishedJobs({ scope: mainnet, lease, ...options() }),
        );
        expect(
          await mainnet.sharedDb.syncMetadata.findUnique({
            where: { key: cursorKey },
          }),
        ).toEqual(parked);
      } finally {
        vi.useRealTimers();
      }
    }, 30_000);

    it.runIf(onSplitLayout)(
      "resumes, resets and repairs only the Preprod purchase diff cursor",
      async () => {
        const scope = preprod;
        if (!scope) throw new Error("Expected a Preprod scope");
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(clock);
        onTestFinished(() => {
          vi.useRealTimers();
        });
        const { syncPurchasesFromDiff } = await import(
          "@/services/job-purchase-diff.service"
        );
        const metadata = scope.sharedDb.syncMetadata;
        const lastSyncedAt = new Date(clock.getTime() - 2 * HOUR);
        const changedAt = new Date(clock.getTime() - 1.75 * HOUR);
        const cursorId = JSON.stringify({
          changedAt: changedAt.toISOString(),
          cursorId: "preprod-resume",
          stableThrough: new Date(clock.getTime() - HOUR).toISOString(),
          version: 1,
        });
        const read = (key: string) =>
          metadata.findUniqueOrThrow({ where: { key } });
        const mainnetCursor = await metadata.upsert({
          where: { key: cursorKey },
          create: { key: cursorKey, lastSyncedAt: new Date(0) },
          update: {},
        });
        await metadata.upsert({
          where: { key: preprodCursorKey },
          create: { key: preprodCursorKey, lastSyncedAt, cursorId },
          update: { lastSyncedAt, cursorId },
        });
        state.diff.mockResolvedValue(ok([]));
        const run = async (resetCursor?: boolean) => {
          await withTickLease(scope, (lease) =>
            syncPurchasesFromDiff({
              scope,
              lease,
              ...options(),
              ...(resetCursor && { resetCursor }),
              applyPurchase: vi.fn(),
            }),
          );
          expect(await read(cursorKey)).toEqual(mainnetCursor);
          expect((await read(preprodCursorKey)).cursorId).toBeNull();
        };
        await run();
        expect(state.diff).toHaveBeenLastCalledWith(
          "preprod",
          changedAt,
          "preprod-resume",
        );

        await metadata.update({
          where: { key: preprodCursorKey },
          data: { lastSyncedAt, cursorId },
        });
        await run(true);
        expect(state.diff).toHaveBeenLastCalledWith(
          "preprod",
          new Date(0),
          null,
        );

        await metadata.update({
          where: { key: preprodCursorKey },
          data: { lastSyncedAt, cursorId: "corrupt" },
        });
        expectCoreLog("error", "The stored purchase diff cursor is invalid");
        await run();
        expect(state.diff).toHaveBeenLastCalledWith(
          "preprod",
          new Date(lastSyncedAt.getTime() - 300_000),
          null,
        );
      },
    );
  },
);

const enabled = process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" && !!url;
const recording = process.env.RECORD_JOBS_MAINNET_BASE === "true";
const LAYOUT = onSplitLayout ? "split layout" : "today's layout";
const BASE_FILE = new URL("./jobs-mainnet.base.json", import.meta.url);
const auth = { headers: { authorization: "Bearer test-cron-secret" } };
const LOCK_KEY = "jobs-sync";

type Deployment = "Mainnet" | "Preprod";
type Kind = "backfill" | "diff" | "purchase-transaction" | "agent" | "refund";
type CursorSeed = "none" | "drained" | "scan" | "corrupt";
type Page = Result<unknown[], unknown>;

/** A scan cursor in the middle of the feed, as `persistCursor` stores it. */
const scanCursor = JSON.stringify({
  changedAt: new Date(clock.getTime() - 2 * HOUR).toISOString(),
  cursorId: "resume",
  stableThrough: new Date(clock.getTime() - 1.5 * HOUR).toISOString(),
  version: 1,
});

/**
 * A purchase of another API key's consumer, changed after the scan cursor's
 * row and before its horizon.
 */
const foreign = (n: number) =>
  payment(
    `foreign-${String(n).padStart(2, "0")}`,
    `ee${n}`,
    "FundsLocked",
    "mainnet",
    new Date(clock.getTime() - 1.75 * HOUR),
  );

/** Each Job's blockchain identifier and its purchase's id on the node. */
const jobTerms = {
  backfill: { jobId: "backfill", identifier: "aa11", purchaseId: "backfilled" },
  diff: { jobId: "diffed", identifier: "aa44", purchaseId: "diffed" },
  "purchase-transaction": {
    jobId: "poll-purchase",
    identifier: "aa22",
    purchaseId: "poll-purchase",
  },
  refund: { jobId: "refund", identifier: "aa33", purchaseId: "refund" },
} as const;

/** The database's clients, past Core's: each names its schema itself. */
let tables: {
  shared: ReturnType<typeof createPrismaClient>;
  mainnet: ReturnType<typeof createPrismaClient>;
  preprod: ReturnType<typeof createPrismaClient>;
};
let pairDatabase: Awaited<ReturnType<typeof copyPostgresTestDatabase>>;
let pairApp: Hono;

/** The Network tables a tick writes, and the shared rows it keeps, emptied. */
async function emptyTables() {
  const schemas = testSchemaNames();
  for (const schema of new Set([
    schemas.DATABASE_SCHEMA_MAINNET,
    schemas.DATABASE_SCHEMA_PREPROD,
  ])) {
    await tables.shared.$executeRawUnsafe(
      `TRUNCATE "${schema}"."Agent", "${schema}"."AgentPricing", "${schema}"."Transaction", "${schema}".link, "${schema}".blob CASCADE`,
    );
  }
  await tables.shared.lock.deleteMany();
  await tables.shared.syncMetadata.deleteMany();
  await tables.shared.$executeRawUnsafe(
    "TRUNCATE public.test_cursor_image RESTART IDENTITY",
  );
}

/** The Agent, one Job of the kind, and its debit and purchase. */
async function seedJob(db: ReturnType<typeof createPrismaClient>, kind: Kind) {
  const { sellerVkey, inputHash } = terms.mainnet;
  if (kind === "agent") {
    await db.job.create({
      data: {
        id: "poll-agent",
        agentId: "agent",
        agentJobId: "mainnet-agent",
        workspaceId,
        ownerId,
        jobType: "FREE",
        ...times,
      },
    });
    return;
  }
  const { jobId: id, identifier, purchaseId } = jobTerms[kind];
  await db.transaction.create({
    data: { id, amount: -100n, userId: ownerId, ...times },
  });
  await db.job.create({
    data: {
      id,
      agentId: "agent",
      agentJobId: id,
      workspaceId,
      ownerId,
      jobType: "PAID",
      blockchainIdentifier: identifier,
      transactionId: id,
      identifierFromPurchaser: id,
      sellerVkey,
      payByTime: deadline,
      submitResultTime: deadline,
      unlockTime: deadline,
      externalDisputeUnlockTime: deadline,
      ...(kind === "purchase-transaction" && {
        paymentSourceType: "Web3CardanoV2",
      }),
      ...times,
    },
  });
  if (kind === "backfill") {
    await db.jobEvent.create({
      data: {
        id: "backfill-input",
        jobId: id,
        status: "INITIATED",
        input: { create: { id, input: "{}", inputHash, ...times } },
        ...times,
      },
    });
    return;
  }
  await db.jobPurchase.create({
    data: {
      id,
      jobId: id,
      externalId: purchaseId,
      onChainStatus: kind === "refund" ? "REFUND_WITHDRAWN" : "FUNDS_LOCKED",
      ...times,
    },
  });
}

async function seedAgent(db: ReturnType<typeof createPrismaClient>) {
  await db.agent.create({
    data: {
      id: "agent",
      blockchainIdentifier: "aabb",
      name: "mainnet",
      apiBaseUrl: "https://mainnet.example.test",
      isShown: true,
      lastUptimeCheck: clock,
      uptimeCheckCount: 1,
      uptimeCount: 1,
      pricing: { create: { id: "pricing", pricingType: "FREE", ...times } },
      ...times,
    },
  });
}

/** The diff cursor the run starts from, under its Network's key. */
async function seedCursor(cursor: CursorSeed, key: string) {
  if (cursor === "none") return;
  const stored = {
    drained: { cursorId: null, lastSyncedAt: new Date(clock.getTime() - HOUR) },
    scan: {
      cursorId: scanCursor,
      lastSyncedAt: new Date(clock.getTime() - 3 * HOUR),
    },
    corrupt: {
      cursorId: "corrupt",
      lastSyncedAt: new Date(clock.getTime() - 3 * HOUR),
    },
  }[cursor];
  await tables.shared.syncMetadata.create({
    data: { key, ...stored, createdAt: clock, updatedAt: clock },
  });
  await tables.shared.$executeRawUnsafe(
    "TRUNCATE public.test_cursor_image RESTART IDENTITY",
  );
}

/** Calls the cron as Vercel does; `done` waits for the run it started. */
async function startTick(path: string) {
  const work: Promise<unknown>[] = [];
  const response = await deferred.run(work, () => pairApp.request(path, auth));
  return {
    response,
    done: async () => {
      while (work.length > 0) await Promise.allSettled(work.splice(0));
    },
  };
}

async function tickAt(path: string) {
  const { response, done } = await startTick(path);
  await done();
  return response;
}

/** Every row of the Network a tick writes, ordered, in plain data. */
async function rowsOf(db: ReturnType<typeof createPrismaClient>) {
  return {
    jobs: await db.job.findMany({ orderBy: { id: "asc" } }),
    purchases: await db.jobPurchase.findMany({ orderBy: { jobId: "asc" } }),
    events: await db.jobEvent.findMany({
      orderBy: [{ jobId: "asc" }, { createdAt: "asc" }, { status: "asc" }],
    }),
    transactions: await db.transaction.findMany({
      orderBy: [{ amount: "asc" }, { id: "asc" }],
    }),
    buckets: await db.creditBucket.findMany({
      orderBy: [{ amount: "asc" }, { id: "asc" }],
    }),
    consumptions: await db.creditConsumption.findMany({
      orderBy: [{ amount: "asc" }, { id: "asc" }],
    }),
    links: await db.link.findMany({ orderBy: { url: "asc" } }),
    blobs: await db.blob.findMany({ orderBy: { sourceUrl: "asc" } }),
  };
}

/** Each row a write of the diff cursor left, in write order (the trigger's log). */
async function cursorImages() {
  return tables.shared.$queryRawUnsafe<
    { op: string; key: string; cursorId: string | null; lastSyncedAt: Date }[]
  >(
    `SELECT op, key, "cursorId", "lastSyncedAt" FROM public.test_cursor_image ORDER BY seq`,
  );
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const FIXED = new Set<string>([workspaceId]);

/** A time as the driver or JSON writes it. */
const TIME = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z?/g;
const YEAR = 365 * 24 * HOUR;

/** A time within a year of `clock` as `<NOW±ms>`; any other as it is. */
function relative(ms: number, as: string) {
  const offset = ms - clock.getTime();
  if (Number.isNaN(ms) || Math.abs(offset) > YEAR) return as;
  return `<NOW${offset < 0 ? "-" : "+"}${Math.abs(offset)}ms>`;
}

/**
 * Plain data: an id the run made is `<id n>`, numbered as first seen; a time
 * (or an epoch in milliseconds) within a year of `clock` is `<NOW±ms>`.
 */
function stable(value: unknown) {
  const made = new Map<string, string>();
  const text = JSON.stringify(value, (_key, item) => {
    if (typeof item === "bigint") return `${item}n`;
    if (typeof item === "number" && /^\d{13}$/.test(String(item)))
      return relative(item, String(item));
    if (typeof item !== "string") return item;
    return item
      .replace(TIME, (time) =>
        relative(
          Date.parse(time.includes("T") ? time : `${time.replace(" ", "T")}Z`),
          time,
        ),
      )
      .replace(/^\d{13}$/, (epoch) => relative(Number(epoch), epoch));
  }).replace(UUID, (id) => {
    if (FIXED.has(id)) return id;
    if (!made.has(id)) made.set(id, `<id ${made.size + 1}>`);
    return made.get(id) ?? id;
  });
  return JSON.parse(text) as unknown;
}

/**
 * The statements in send order. A write of `sync_metadata`, as PostgreSQL
 * plans it, is a placeholder with its transaction: the row it left is in
 * `cursorImages`. Those writes themselves are kept apart, as sent.
 */
async function classified(log: readonly Sent[]) {
  const plans = new Map<string, boolean>();
  for (const { text } of log) {
    if (isControl(text) || plans.has(text)) continue;
    const { writes } = await planOf(pairDatabase.url, text);
    plans.set(
      text,
      writes.some((table) => table.endsWith(".sync_metadata")),
    );
  }
  const sql: unknown[] = [];
  const cursorWrites: unknown[] = [];
  for (const statement of inSendOrder(log)) {
    if (plans.get(statement.text)) {
      sql.push({ cursorWrite: true, transaction: statement.transaction });
      cursorWrites.push(statement);
    } else sql.push(statement);
  }
  return { sql, cursorWrites };
}

/** The calls each double got, in order. */
function doubleCalls() {
  return {
    diff: state.diff.mock.calls,
    purchase: state.purchase.mock.calls,
    agent: state.agent.mock.calls.map(([, jobId]) => jobId),
    publish: state.publish.mock.calls,
    webhook: state.webhook.mock.calls,
    emails: state.emails.mock.calls,
    monitor: state.checkIn.mock.calls,
    sentry: state.captureException.mock.calls.map(([error]) =>
      error instanceof Error ? error.message : String(error),
    ),
  };
}

/** The outcome of each run event of the ticks observed. */
function runOutcomes() {
  return coreLogEvents()
    .filter((event) => event.operation === "cron_sync")
    .map((event) => (event.sync as { outcome?: unknown } | undefined)?.outcome)
    .filter((outcome) => outcome !== undefined);
}

/** One Mainnet tick at the fixed clock: what Core sent and what it left. */
async function observedMainnetTick(path: string) {
  const { log, outcome } = await observing(async () => {
    const response = await tickAt(path);
    return [response.status, await response.json()];
  });
  const { sql, cursorWrites } = await classified(log);
  // Plain data first, so a write of the cursor numbers no id of the rest.
  const observed = stable({
    outcome,
    sql,
    cursorImages: await cursorImages(),
    locks: await tables.shared.lock.findMany({ orderBy: { key: "asc" } }),
    rows: await rowsOf(tables.mainnet),
    calls: doubleCalls(),
    runs: runOutcomes(),
  });
  return { observed, cursorWrites: stable(cursorWrites) };
}

function recorded(): Record<string, { observed: unknown }> {
  try {
    return JSON.parse(readFileSync(BASE_FILE, "utf8")) as Record<
      string,
      { observed: unknown }
    >;
  } catch {
    return {};
  }
}

/** The base case as `origin/main` recorded it; while recording, writes it. */
function baseOf(
  key: string,
  observed: { observed: unknown; cursorWrites: unknown },
) {
  if (recording) {
    writeFileSync(
      BASE_FILE,
      `${JSON.stringify({ ...recorded(), [key]: observed }, null, 2)}\n`,
    );
    return observed.observed;
  }
  const base = recorded()[key];
  if (base === undefined) throw new Error(`The base file has no case "${key}"`);
  return base.observed;
}

describe.runIf(enabled)("the Jobs cron pair over PostgreSQL", () => {
  beforeAll(async () => {
    if (!url) throw new Error("Missing Jobs cron test database");
    await Promise.all(state.pools.splice(0).map((pool) => pool.end()));
    pairDatabase = await copyPostgresTestDatabase(url, "cron_test");
    delete (globalThis as { coreDatabase?: unknown }).coreDatabase;
    vi.resetModules();
    vi.stubEnv("DATABASE_URL", pairDatabase.url);
    vi.stubEnv("DATABASE_URL_UNPOOLED", pairDatabase.url);
    state.env = {
      NETWORK: "Mainnet",
      NETWORK_PREPROD_ENABLED: onSplitLayout,
      LOCK_TIMEOUT,
      JOB_FAILURE_WEBHOOK_URL: hook("mainnet"),
      PREPROD_JOB_FAILURE_WEBHOOK_URL: hook("preprod"),
      JOB_FAILURE_NOTIFICATION_EMAILS: [recipient("mainnet")],
      PREPROD_JOB_FAILURE_NOTIFICATION_EMAILS: [recipient("preprod")],
    };
    const schemas = testSchemaNames();
    tables = {
      shared: createPrismaClient(pairDatabase.url, {
        schema: schemas.DATABASE_SCHEMA_SHARED,
      }),
      mainnet: createPrismaClient(pairDatabase.url, {
        schema: schemas.DATABASE_SCHEMA_MAINNET,
      }),
      preprod: createPrismaClient(pairDatabase.url, {
        schema: schemas.DATABASE_SCHEMA_PREPROD,
      }),
    };
    // Test-only: every row a write of the diff cursor leaves, in order.
    const client = new Client({ connectionString: pairDatabase.url });
    await client.connect();
    try {
      await client.query(`
        CREATE TABLE public.test_cursor_image (
          seq bigserial PRIMARY KEY, op text NOT NULL, key text NOT NULL,
          "cursorId" text, "lastSyncedAt" timestamp(3) NOT NULL)`);
      await client.query(`
        CREATE FUNCTION public.test_cursor_image() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
          IF TG_OP = 'DELETE' THEN
            INSERT INTO public.test_cursor_image (op, key, "cursorId", "lastSyncedAt")
            VALUES (TG_OP, OLD.key, OLD."cursorId", OLD."lastSyncedAt");
          ELSE
            INSERT INTO public.test_cursor_image (op, key, "cursorId", "lastSyncedAt")
            VALUES (TG_OP, NEW.key, NEW."cursorId", NEW."lastSyncedAt");
          END IF;
          RETURN NULL;
        END $$`);
      await client.query(`
        CREATE TRIGGER test_cursor_image
        AFTER INSERT OR UPDATE OR DELETE ON "${schemas.DATABASE_SCHEMA_SHARED}".sync_metadata
        FOR EACH ROW EXECUTE FUNCTION public.test_cursor_image()`);
    } finally {
      await client.end();
    }
    await tables.shared.user.create({
      data: {
        id: ownerId,
        name: "Owner",
        email: "job-sync-owner@example.test",
        emailVerified: true,
        workspace: { create: { id: workspaceId } },
        ...times,
      },
    });
    const { default: mount } = await import("./get");
    const sync = new Hono();
    mount(sync);
    pairApp = new Hono().route("/sync", sync);
  }, 60_000);

  afterAll(async () => {
    state.env = undefined;
    await tables?.shared.$disconnect();
    await tables?.mainnet.$disconnect();
    await tables?.preprod.$disconnect();
    delete (globalThis as { coreDatabase?: unknown }).coreDatabase;
    await Promise.all(state.pools.splice(0).map((pool) => pool.end()));
    await pairDatabase?.drop();
    vi.unstubAllEnvs();
  }, 30_000);

  beforeEach(async () => {
    for (const double of [
      state.diff,
      state.purchase,
      state.agent,
      state.publish,
      state.webhook,
      state.emails,
      state.checkIn,
      state.captureException,
    ])
      double.mockClear();
    state.diff.mockReset();
    state.purchase.mockReset();
    state.agent.mockReset();
    await emptyTables();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(clock);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** The node's pages in order (then empty ones), and each Job's purchase. */
  function answer(pages: readonly Page[], during?: () => Promise<void>) {
    const queue = [...pages];
    state.diff.mockImplementation(async () => {
      await during?.();
      return queue.shift() ?? ok([]);
    });
    state.purchase.mockImplementation(
      async (_network: Network, identifier: string) => {
        const job = Object.values(jobTerms).find(
          (item) => item.identifier === identifier,
        );
        if (!job) return err(new Error("unknown purchase"));
        return ok(
          payment(
            job.purchaseId,
            identifier,
            identifier === jobTerms.backfill.identifier
              ? "FundsLocked"
              : "ResultSubmitted",
          ),
        );
      },
    );
    state.agent.mockImplementation(async (_agent: unknown, jobId: string) =>
      jobId === "mainnet-agent"
        ? ok({
            status: "failed",
            statusHash: "mainnet-failed",
            result:
              "[file](https://mainnet.example.test/result.pdf) [page](https://mainnet.example.test/result)",
          })
        : err("pending"),
    );
  }

  /** Another tick's lease on Mainnet's Job lock, as a takeover leaves it. */
  const takeOver = async () => {
    await tables.shared.lock.update({
      where: { key: LOCK_KEY },
      data: { lockedBy: "another-tick", lockedAt: clock },
    });
  };

  interface MainnetCase {
    name: string;
    cursor: CursorSeed;
    jobs?: Kind[];
    pages?: Page[];
    replay?: boolean;
    takeover?: boolean;
    logs?: [level: "warn" | "error", start: string][];
  }
  const cases: MainnetCase[] = [
    { name: "a first run: no cursor, an empty feed", cursor: "none" },
    {
      name: "a page advance, then a node error",
      cursor: "scan",
      pages: [
        ok(Array.from({ length: 20 }, (_, n) => foreign(n))),
        err({ hasNodeErrorEnvelope: true, message: "node down", status: 500 }),
      ],
    },
    {
      name: "the drained mark after a short page",
      cursor: "scan",
      pages: [ok([foreign(1)])],
    },
    { name: "a replay (?replay=true)", cursor: "scan", replay: true },
    {
      name: "an invalid stored cursor",
      cursor: "corrupt",
      logs: [["error", "The stored purchase diff cursor is invalid"]],
    },
    {
      name: "the backfill phase with one Job",
      cursor: "drained",
      jobs: ["backfill"],
    },
    {
      name: "the purchase diff with one Job",
      cursor: "drained",
      jobs: ["diff"],
      pages: [
        ok([
          payment(
            jobTerms.diff.purchaseId,
            jobTerms.diff.identifier,
            "ResultSubmitted",
          ),
        ]),
      ],
    },
    {
      name: "the purchase-transaction phase with one Job",
      cursor: "drained",
      jobs: ["purchase-transaction"],
    },
    {
      name: "the agent phase with one Job",
      cursor: "drained",
      jobs: ["agent"],
    },
    {
      name: "the refund phase with one Job",
      cursor: "drained",
      jobs: ["refund"],
    },
    {
      name: "a tick whose Lock row another tick took during its diff request",
      cursor: "drained",
      jobs: ["agent"],
      takeover: true,
      logs: [["warn", "A scheduled sync's lock was not released"]],
    },
  ];

  /** The Preprod switch states each layout runs Mainnet's tick under. */
  const variants: { deployment: Deployment; on: boolean }[] = onSplitLayout
    ? [
        { deployment: "Mainnet", on: false },
        { deployment: "Mainnet", on: true },
      ]
    : [
        { deployment: "Mainnet", on: false },
        { deployment: "Preprod", on: false },
      ];

  async function runMainnetCase(item: MainnetCase) {
    await seedAgent(tables.mainnet);
    for (const kind of item.jobs ?? []) await seedJob(tables.mainnet, kind);
    await seedCursor(item.cursor, cursorKey);
    answer(item.pages ?? [], item.takeover ? takeOver : undefined);
    for (const [level, start] of item.logs ?? []) expectCoreLog(level, start);
    return observedMainnetTick(
      `/sync/jobs${item.replay ? "?replay=true" : ""}`,
    );
  }

  describe.each(variants)(
    "Mainnet's tick on a $deployment deployment, Preprod switch on: $on",
    ({ deployment, on }) => {
      const keyOf = (item: MainnetCase) =>
        `${LAYOUT}, NETWORK=${deployment}, Preprod ${on ? "on" : "off"}: ${item.name}`;
      beforeEach(() => {
        state.env = {
          ...state.env,
          NETWORK: deployment,
          NETWORK_PREPROD_ENABLED: on,
        };
      });

      it.each(cases.filter((item) => !item.takeover))(
        "leaves origin/main's rows and sends its statements, but for the cursor's writes, for $name",
        async (item) => {
          const observed = await runMainnetCase(item);
          expect(observed.observed).toEqual(baseOf(keyOf(item), observed));
        },
        30_000,
      );

      // D2: on origin/main this tick writes the cursor and runs its later
      // phases (the base case); here it stops at its cursor write.
      it("ends a tick skipped at its cursor write once another tick took its Lock row: origin/main's statements up to that write, then only the release", async () => {
        const item = cases.find((candidate) => candidate.takeover);
        if (!item) throw new Error("No takeover case");
        const base = recorded()[keyOf(item)]?.observed as
          | Record<string, unknown>
          | undefined;
        if (!base)
          throw new Error(`The base file has no case "${keyOf(item)}"`);
        await seedAgent(tables.mainnet);
        for (const kind of item.jobs ?? []) await seedJob(tables.mainnet, kind);
        await seedCursor(item.cursor, cursorKey);
        const before = stable({
          cursor: await tables.shared.syncMetadata.findMany({
            select: { key: true, cursorId: true, lastSyncedAt: true },
          }),
          rows: await rowsOf(tables.mainnet),
        });
        answer(item.pages ?? [], takeOver);
        expectCoreLog("warn", "A scheduled sync's lock was not released");
        const { observed } = await observedMainnetTick("/sync/jobs");
        const head = observed as Record<string, unknown>;
        const sql = head.sql as unknown[];
        const baseSql = base.sql as unknown[];
        // The one cursor write of the tick, refused: it wrote no row.
        const at = sql.findIndex((statement) =>
          Boolean((statement as { cursorWrite?: boolean }).cursorWrite),
        );
        expect(at).toBeGreaterThan(0);
        expect(sql.slice(0, at + 1)).toEqual(baseSql.slice(0, at + 1));
        const tail = sql.slice(at + 1);
        expect(tail).toEqual(baseSql.slice(baseSql.length - tail.length));
        // What origin/main ran after that write and this tick does not: the
        // agent phase, its seller call and its Job's write.
        expect(baseSql.length - tail.length).toBeGreaterThan(at + 1);
        expect(head.cursorImages).toEqual([]);
        expect(base.cursorImages).toHaveLength(1);
        expect(
          stable({
            cursor: await tables.shared.syncMetadata.findMany({
              select: { key: true, cursorId: true, lastSyncedAt: true },
            }),
            rows: await rowsOf(tables.mainnet),
          }),
        ).toEqual(before);
        expect(head.calls).toMatchObject({ agent: [] });
        expect(base.calls).toMatchObject({ agent: ["mainnet-agent"] });
        expect(head.runs).toEqual(["skipped"]);
        expect(base.runs).toEqual(["completed"]);
        expect(head.outcome).toEqual(base.outcome);
        expect(head.locks).toEqual(base.locks);
      }, 30_000);
    },
  );
});
