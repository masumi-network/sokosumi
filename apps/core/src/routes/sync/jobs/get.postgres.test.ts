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

import { readFileSync } from "node:fs";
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
import { networkCursorKey } from "@/lib/network";
import { coreLogEvents, expectCoreLog } from "@/test/core-log";
import { cursorObserver, layoutKey } from "@/test/network-cursors";
import { inspectParityStatements } from "@/test/network-statement-invariants";
import {
  comparingRecordedSql,
  expectRecordedParity,
  recordingBaseline,
  sqlFieldsFor,
  withoutRecordedFields,
  writeRecordedBaseline,
} from "@/test/parity-baseline";
import { copyPostgresTestDatabase } from "@/test/postgres-database-copy";
import { inFlow, observePool, observing } from "@/test/spend-comparison";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";
import {
  concurrencyOf,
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

/** Runs after a Job's agent state was applied, or failed to be. */
const hooks = vi.hoisted(() => ({
  afterAgentState: undefined as
    | undefined
    | ((jobId: string, error: unknown) => void),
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
let cursorKey: string;
let preprodCursorKey: string;
async function loadCursorKeys() {
  const { PURCHASE_DIFF_SYNC_METADATA_KEY: name } = await import(
    "@/services/job-purchase-diff.service"
  );
  cursorKey = networkCursorKey("mainnet", name);
  preprodCursorKey = networkCursorKey("preprod", name);
}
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
      await loadCursorKeys();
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
              where: { key: `preprod:${preprodCursorKey}` },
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
const recording = recordingBaseline();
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

/**
 * One Mainnet tick at the fixed clock: what Core sent and what it left, and
 * how its reads outside a transaction went out.
 */
async function observedMainnetTick(path: string) {
  // Unobserved: the Network pool's connections open first. A pool still
  // opening one answers an earlier read before it sends a later one, which
  // says nothing of how the tick sends them.
  const { createNetworkScope } = await import("@/lib/db/network-scope");
  const pool = createNetworkScope("mainnet").networkDb;
  await Promise.all(Array.from({ length: 10 }, () => pool.$queryRaw`SELECT 1`));
  const { log, outcome } = await observing(
    async () => {
      const response = await tickAt(path);
      return [response.status, await response.json()];
    },
    { trackResponses: true },
  );
  await inspectParityStatements(log);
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
  return {
    observed,
    cursorWrites: stable(cursorWrites),
    reads: concurrencyOf(log),
  };
}

interface Observed {
  observed: unknown;
  cursorWrites: unknown;
}

function recorded(): Record<string, Observed> {
  try {
    return JSON.parse(readFileSync(BASE_FILE, "utf8")) as Record<
      string,
      Observed
    >;
  } catch {
    return {};
  }
}

/** The base case as `origin/main` recorded it; while recording, writes it. */
function baseOf(key: string, observed: Observed): Observed {
  if (recording) {
    writeRecordedBaseline(BASE_FILE, { ...recorded(), [key]: observed });
    return observed;
  }
  const base = recorded()[key];
  if (base === undefined) {
    expectRecordedParity(observed, base, { caseName: key });
    return observed;
  }
  if (!onSplitLayout) return base;
  return JSON.parse(JSON.stringify(base), (_field, value) =>
    value === "purchase-diff-sync:v2" ? `mainnet:${value}` : value,
  ) as Observed;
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
    await loadCursorKeys();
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
        // Sees a Preprod Job's status live.
        preprodEnabled: true,
        workspace: { create: { id: workspaceId } },
        ...times,
      },
    });
    // Registered after the reset, so the Job sync gets this database's modules.
    vi.doMock("@/services/job-sync-state.service", async (load) => {
      const actual =
        await load<typeof import("@/services/job-sync-state.service")>();
      return {
        ...actual,
        applyAgentState: (async (...args) => {
          try {
            await actual.applyAgentState(...args);
            hooks.afterAgentState?.(args[1].id, undefined);
          } catch (error) {
            hooks.afterAgentState?.(args[1].id, error);
            throw error;
          }
        }) satisfies typeof actual.applyAgentState,
      };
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
    hooks.afterAgentState = undefined;
    await emptyTables();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(clock);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  interface Answers {
    /** The diff's pages in order, then empty ones. */
    pages?: readonly Page[];
    /** Each runs once, at its double's first call, before it answers. */
    onDiff?: () => Promise<void>;
    onPurchase?: () => Promise<void>;
    onAgent?: (jobId: string) => Promise<void>;
    /** The node finds no purchase for any Job. */
    purchaseMiss?: boolean;
    /** The seller's answer for one Job, before the usual one. */
    agentFor?: Record<string, () => Promise<unknown>>;
    /** The Network whose node answers nothing until this settles. */
    silent?: { network: Network; until: Promise<void> };
  }

  /** What the node and the seller answer, and what runs at their first call. */
  function answer({
    pages = [],
    onDiff,
    onPurchase,
    onAgent,
    purchaseMiss,
    agentFor = {},
    silent,
  }: Answers) {
    const quiet = async (network: Network) => {
      if (silent?.network === network) await silent.until;
    };
    const queue = [...pages];
    const once = <T extends unknown[]>(
      hook?: (...args: T) => Promise<void>,
    ) => {
      let pending = hook;
      return async (...args: T) => {
        const run = pending;
        pending = undefined;
        await run?.(...args);
      };
    };
    const beforeDiff = once(onDiff);
    const beforePurchase = once(onPurchase);
    const beforeAgent = once(onAgent);
    state.diff.mockImplementation(async (network: Network) => {
      await quiet(network);
      // Taken before the hook: a tick the hook runs gets the next page.
      const page = queue.shift() ?? ok([]);
      await beforeDiff();
      return page;
    });
    state.purchase.mockImplementation(
      async (network: Network, identifier: string) => {
        await quiet(network);
        await beforePurchase();
        const job = Object.values(jobTerms).find(
          (item) => item.identifier === identifier,
        );
        if (!job || purchaseMiss) return err(new Error("unknown purchase"));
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
    state.agent.mockImplementation(async (_agent: unknown, jobId: string) => {
      await beforeAgent(jobId);
      const own = agentFor[jobId];
      if (own) return own();
      return jobId === "mainnet-agent"
        ? ok({
            status: "failed",
            statusHash: "mainnet-failed",
            result:
              "[file](https://mainnet.example.test/result.pdf) [page](https://mainnet.example.test/result)",
          })
        : err("pending");
    });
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

  /**
   * The statement comparison numbers transactions by the connection that
   * began them, so it pins each statement's transaction; these pin what it
   * sorts away. Each run of reads outside a transaction is a Prisma query
   * with its relations, as origin/main sends it: the first read answered
   * before the relation reads that need its rows, then those sent together,
   * at least three in flight at once, each on its own connection.
   */
  function expectConcurrentReads(
    reads: ReturnType<typeof concurrencyOf>,
  ): void {
    expect(reads.length).toBeGreaterThan(0);
    for (const run of reads) {
      expect(run).toMatchObject({
        firstAnsweredBeforeNext: true,
        ownConnections: true,
      });
      expect(run.mostInFlight).toBeGreaterThanOrEqual(3);
    }
  }

  async function runMainnetCase(item: MainnetCase) {
    await seedAgent(tables.mainnet);
    for (const kind of item.jobs ?? []) await seedJob(tables.mainnet, kind);
    await seedCursor(item.cursor, cursorKey);
    answer({ pages: item.pages, ...(item.takeover && { onDiff: takeOver }) });
    for (const [level, start] of item.logs ?? []) expectCoreLog(level, start);
    return observedMainnetTick(
      `/sync/jobs${item.replay ? "?replay=true" : ""}`,
    );
  }

  it.each(["empty", "both", ...(onSplitLayout ? ["rename"] : [])])(
    "resumes the purchase diff across two ticks with %s cursor names",
    async (initial) => {
      const { PURCHASE_DIFF_SYNC_METADATA_KEY: name } = await import(
        "@/services/job-purchase-diff.service"
      );
      const observer = await cursorObserver(pairDatabase.url);
      const key = layoutKey(name);
      const other = onSplitLayout ? name : `mainnet:${name}`;
      expect((await observer.rows()).length).toBe(0);
      if (initial === "both") {
        await seedCursor("scan", key);
        await seedCursor("drained", other);
      }
      const before = await observer.rows();
      const untouched = before.find((row) => row.key === other);
      answer({
        pages: [
          ok(Array.from({ length: 20 }, (_, n) => foreign(n))),
          err({
            hasNodeErrorEnvelope: true,
            message: "node down",
            status: 500,
          }),
        ],
      });
      expect((await tickAt("/sync/jobs")).status).toBe(200);
      if (initial === "both") {
        const seed = JSON.parse(
          before.find((row) => row.key === key)!.cursorId!,
        );
        const [, since, id] = state.diff.mock.calls[0];
        expect(
          id === seed.cursorId && since.toISOString() === seed.changedAt,
        ).toBe(true);
      }
      const first = await observer.rows();
      expect(first.map((row) => row.key).sort()).toEqual(
        (untouched ? [key, other] : [key]).sort(),
      );
      const stored = JSON.parse(
        first.find((row) => row.key === key)?.cursorId ?? "null",
      );
      expect(stored?.cursorId === foreign(19).id).toBe(true);
      if (initial === "rename") await observer.rehearseRename();
      state.diff.mockClear();
      answer({});
      expect((await tickAt("/sync/jobs")).status).toBe(200);
      const [, since, id] = state.diff.mock.calls[0];
      expect(
        id === stored.cursorId && since.toISOString() === stored.changedAt,
      ).toBe(true);
      const after = await observer.rows();
      expect(after.find((row) => row.key === key)?.cursorId === null).toBe(
        true,
      );
      expect(
        after.find((row) => row.key === other)?.content === untouched?.content,
      ).toBe(true);
    },
    30_000,
  );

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
        "sends origin/main's statements, cursor writes included, and leaves its rows, for $name",
        async (item) => {
          const { reads, ...head } = await runMainnetCase(item);
          expectRecordedParity(head, baseOf(keyOf(item), head), {
            caseName: keyOf(item),
            business: (value) =>
              withoutRecordedFields(value, sqlFieldsFor("jobs-mainnet")),
          });
          if (comparingRecordedSql()) expectConcurrentReads(reads);
        },
        30_000,
      );

      // A Mainnet tick that lost its Lock row runs as origin/main's does: it
      // writes its cursor, runs its later phases and ends completed.
      it("runs a tick whose Lock row another tick took as origin/main does: the cursor written, the seller asked, completed", async () => {
        const item = cases.find((candidate) => candidate.takeover);
        if (!item) throw new Error("No takeover case");
        const { reads, ...head } = await runMainnetCase(item);
        expectRecordedParity(head, baseOf(keyOf(item), head), {
          caseName: keyOf(item),
          business: (value) =>
            withoutRecordedFields(value, sqlFieldsFor("jobs-mainnet")),
        });
        if (comparingRecordedSql()) expectConcurrentReads(reads);
        const observed = head.observed as {
          cursorImages: unknown[];
          calls: { agent: unknown[] };
          runs: unknown[];
        };
        expect(observed.cursorImages).toHaveLength(1);
        expect(observed.calls.agent).toEqual(["mainnet-agent"]);
        expect(observed.runs).toEqual(["completed"]);
      }, 30_000);
    },
  );

  // --- Preprod's tick (split layout) -------------------------------------

  const PREPROD_PATH = "/sync/preprod/jobs";
  const PREPROD_LOCK_KEY = `preprod:${LOCK_KEY}`;
  const NOT_RELEASED_LOG = "A scheduled sync's lock was not released";
  const UNREADABLE_LOG = "Could not read the Preprod pause and generation";

  const control = () => import("@/helpers/preprod-control");

  async function openPreprod() {
    await (await control()).setPreprodPaused({
      paused: false,
      operatorId: ownerId,
      reason: "Jobs cron test",
    });
  }

  /** Every row a tick could write, on both Networks, and both cursors. */
  async function snapshot() {
    return stable({
      cursors: await tables.shared.syncMetadata.findMany({
        where: { key: { in: [cursorKey, preprodCursorKey] } },
        select: { key: true, cursorId: true, lastSyncedAt: true },
        orderBy: { key: "asc" },
      }),
      mainnet: await rowsOf(tables.mainnet),
      preprod: await rowsOf(tables.preprod),
    });
  }

  /** The node's and the seller's calls so far. */
  const callCount = () =>
    state.diff.mock.calls.length +
    state.purchase.mock.calls.length +
    state.agent.mock.calls.length;

  /** The cursor rows written to `key`, in order. */
  async function imagesOf(key: string) {
    return (await cursorImages()).filter((image) => image.key === key);
  }

  type Cause =
    | "a pause"
    | "a raised generation"
    | "the pause row deleted"
    | "the generation text x"
    | "the Lock row taken over"
    | "the Lock row expired, its owner unchanged";

  /** Each way a Preprod write is refused, committed by another session. */
  const causes: Record<Cause, () => Promise<unknown>> = {
    "a pause": async () =>
      (await control()).setPreprodPaused({
        paused: true,
        operatorId: ownerId,
        reason: "Jobs cron test",
      }),
    "a raised generation": async () =>
      (await control()).raisePreprodGeneration(),
    "the pause row deleted": async () =>
      tables.shared.syncMetadata.deleteMany({
        where: { key: (await control()).PREPROD_PAUSE_KEY },
      }),
    "the generation text x": async () => {
      const key = (await control()).PREPROD_GENERATION_KEY;
      await tables.shared.syncMetadata.upsert({
        where: { key },
        create: { key, cursorId: "x", lastSyncedAt: clock },
        update: { cursorId: "x" },
      });
    },
    "the Lock row taken over": () =>
      tables.shared.lock.update({
        where: { key: PREPROD_LOCK_KEY },
        data: { lockedBy: "another-tick", lockedAt: clock },
      }),
    "the Lock row expired, its owner unchanged": () =>
      tables.shared.lock.update({
        where: { key: PREPROD_LOCK_KEY },
        data: { lockedAt: new Date(clock.getTime() - 2 * LOCK_TIMEOUT) },
      }),
  };

  /** The Core logs a refused tick sends for its cause. */
  function causeLogs(cause: Cause): [level: "warn" | "error", start: string][] {
    if (cause === "the Lock row taken over")
      return [["warn", NOT_RELEASED_LOG]];
    if (cause === "the generation text x") return [["error", UNREADABLE_LOG]];
    return [];
  }

  interface WriteCase {
    name: string;
    jobs: Kind[];
    cursor: CursorSeed;
    /** The double whose first call commits the cause, before it answers. */
    at: "onDiff" | "onPurchase" | "onAgent";
    pages?: Page[];
    purchaseMiss?: boolean;
    replay?: boolean;
    logs?: [level: "warn" | "error", start: string][];
  }
  /** Each write of a Preprod tick, and the call it comes after. */
  const writes: WriteCase[] = [
    {
      name: "the backfilled purchase (J1)",
      jobs: ["backfill"],
      cursor: "drained",
      at: "onPurchase",
    },
    {
      name: "the first run's cursor (J2)",
      jobs: ["backfill"],
      cursor: "none",
      at: "onPurchase",
      purchaseMiss: true,
    },
    {
      name: "the replay's cursor reset (J2)",
      jobs: ["backfill"],
      cursor: "scan",
      at: "onPurchase",
      purchaseMiss: true,
      replay: true,
    },
    {
      name: "the invalid cursor's repair (J2)",
      jobs: ["backfill"],
      cursor: "corrupt",
      at: "onPurchase",
      purchaseMiss: true,
      logs: [["error", "The stored purchase diff cursor is invalid"]],
    },
    {
      name: "the page advance (J2)",
      jobs: [],
      cursor: "scan",
      at: "onDiff",
      pages: [ok(Array.from({ length: 20 }, (_, n) => foreign(n)))],
    },
    {
      name: "the drained mark (J2)",
      jobs: [],
      cursor: "drained",
      at: "onDiff",
    },
    {
      name: "a changed purchase from the diff (J3, applyPurchaseState)",
      jobs: ["diff"],
      cursor: "drained",
      at: "onDiff",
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
      name: "a polled purchase transaction (J3, applyPurchaseState)",
      jobs: ["purchase-transaction"],
      cursor: "drained",
      at: "onPurchase",
    },
    {
      name: "the seller's status (J3, applyAgentState)",
      jobs: ["agent"],
      cursor: "drained",
      at: "onAgent",
    },
  ];

  async function seedPreprod(write: WriteCase) {
    await openPreprod();
    await seedAgent(tables.preprod);
    for (const kind of write.jobs) await seedJob(tables.preprod, kind);
    await seedCursor(write.cursor, preprodCursorKey);
  }

  describe.runIf(onSplitLayout)("Preprod's Job tick", () => {
    beforeEach(() => {
      state.env = {
        ...state.env,
        NETWORK: "Mainnet",
        NETWORK_PREPROD_ENABLED: true,
      };
    });

    it.each(writes)(
      "writes $name while Preprod is open at its generation and the tick holds its lease",
      async (write) => {
        await seedPreprod(write);
        await seedCursor("scan", cursorKey);
        const before = await snapshot();
        answer({
          pages: write.pages,
          ...(write.purchaseMiss && { purchaseMiss: true }),
        });
        for (const [level, start] of write.logs ?? [])
          expectCoreLog(level, start);
        const response = await tickAt(
          `${PREPROD_PATH}${write.replay ? "?replay=true" : ""}`,
        );
        expect(response.status).toBe(200);
        expect(runOutcomes()).toEqual(["completed"]);
        const after = (await snapshot()) as typeof before & {
          cursors: unknown[];
        };
        expect(after).not.toEqual(before);
        // Its own cursor only: Mainnet's row is as it was.
        expect((await imagesOf(cursorKey)).length).toBe(0);
        expect((await imagesOf(preprodCursorKey)).length).toBeGreaterThan(0);
        expect(
          state.diff.mock.calls.every(([network]) => network === "preprod"),
        ).toBe(true);
      },
      30_000,
    );

    describe.each(Object.keys(causes) as Cause[])("after %s", (cause) => {
      it.each(writes)(
        "writes nothing more, asks no one more and ends skipped, at $name (J4)",
        async (write) => {
          await seedPreprod(write);
          let atCause:
            | { snapshot: unknown; calls: number; images: number }
            | undefined;
          answer({
            pages: write.pages,
            ...(write.purchaseMiss && { purchaseMiss: true }),
            [write.at]: async () => {
              await causes[cause]();
              atCause = {
                snapshot: await snapshot(),
                calls: callCount(),
                images: (await cursorImages()).length,
              };
            },
          });
          for (const [level, start] of [
            ...(write.logs ?? []),
            ...causeLogs(cause),
          ])
            expectCoreLog(level, start);
          const response = await tickAt(
            `${PREPROD_PATH}${write.replay ? "?replay=true" : ""}`,
          );
          expect(response.status).toBe(200);
          if (!atCause) throw new Error("The cause was never committed");
          expect(await snapshot()).toEqual(atCause.snapshot);
          expect((await cursorImages()).length).toBe(atCause.images);
          expect(callCount()).toBe(atCause.calls);
          expect(runOutcomes()).toEqual(["skipped"]);
        },
        30_000,
      );
    });

    it("still logs and reports a job's own failure beside a refused write, then ends skipped", async () => {
      await openPreprod();
      await seedAgent(tables.preprod);
      await seedJob(tables.preprod, "agent");
      await tables.preprod.job.create({
        data: {
          id: "poll-agent-2",
          agentId: "agent",
          agentJobId: "second-agent",
          workspaceId,
          ownerId,
          jobType: "FREE",
          ...times,
        },
      });
      await seedCursor("drained", preprodCursorKey);
      let refused!: () => void;
      const refusedNow = new Promise<void>((resolve) => {
        refused = resolve;
      });
      const before = await snapshot();
      answer({
        agentFor: {
          // Answers once the other Job's write was refused.
          "second-agent": async () => {
            await refusedNow;
            throw new Error("seller client crashed");
          },
          "mainnet-agent": async () => {
            await causes["a pause"]();
            return ok({
              status: "failed",
              statusHash: "preprod-failed",
              result: "failed",
            });
          },
        },
      });
      hooks.afterAgentState = (jobId, error) => {
        if (jobId === "poll-agent" && error) refused();
      };
      const failures = expectCoreLog(
        "error",
        "Could not sync a job's agent status",
      );
      const response = await tickAt(PREPROD_PATH);
      expect(response.status).toBe(200);
      expect(runOutcomes()).toEqual(["skipped"]);
      expect(failures[0]?.event).toMatchObject({ job: { id: "poll-agent-2" } });
      expect(
        state.captureException.mock.calls.map(([error]) => String(error)),
      ).toEqual(["Error: seller client crashed"]);
      // The pause is the one change; no Job row moved.
      expect(((await snapshot()) as { preprod: unknown }).preprod).toEqual(
        (before as { preprod: unknown }).preprod,
      );
    }, 30_000);

    it("sends no new seller request once a pause commits while five wait, and ends skipped: the five sent finish (J4)", async () => {
      await openPreprod();
      await seedAgent(tables.preprod);
      const sellerJobs = Array.from({ length: 10 }, (_job, n) => `seller-${n}`);
      for (const agentJobId of sellerJobs)
        await tables.preprod.job.create({
          data: {
            id: `poll-${agentJobId}`,
            agentId: "agent",
            agentJobId,
            workspaceId,
            ownerId,
            jobType: "FREE",
            ...times,
          },
        });
      await seedCursor("drained", preprodCursorKey);
      const before = await snapshot();
      let release!: () => void;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let waiting = 0;
      let allWaiting!: () => void;
      const fiveWaiting = new Promise<void>((resolve) => {
        allWaiting = resolve;
      });
      answer({
        agentFor: Object.fromEntries(
          sellerJobs.map((agentJobId) => [
            agentJobId,
            async () => {
              waiting += 1;
              if (waiting === 5) allWaiting();
              await released;
              // Nothing to write for this answer.
              return err("pending");
            },
          ]),
        ),
      });
      const tick = await startTick(PREPROD_PATH);
      expect(tick.response.status).toBe(200);
      await fiveWaiting;
      await causes["a pause"]();
      release();
      await tick.done();
      expect(state.agent).toHaveBeenCalledTimes(5);
      expect(runOutcomes()).toEqual(["skipped"]);
      expect(((await snapshot()) as { preprod: unknown }).preprod).toEqual(
        (before as { preprod: unknown }).preprod,
      );
    }, 30_000);

    it("sends no diff request after a backfill lookup that missed while a pause committed, and ends skipped (J4)", async () => {
      await openPreprod();
      await seedAgent(tables.preprod);
      await seedJob(tables.preprod, "backfill");
      await seedCursor("drained", preprodCursorKey);
      const before = await snapshot();
      answer({
        purchaseMiss: true,
        onPurchase: async () => {
          await causes["a pause"]();
        },
      });
      const response = await tickAt(PREPROD_PATH);
      expect(response.status).toBe(200);
      expect(state.purchase).toHaveBeenCalledTimes(1);
      expect(state.diff).not.toHaveBeenCalled();
      expect(runOutcomes()).toEqual(["skipped"]);
      expect(await snapshot()).toEqual(before);
    }, 30_000);

    it("fences every write of a tick with the pause row and then its Lock row, in the write's own transaction", async () => {
      await openPreprod();
      await seedAgent(tables.preprod);
      for (const kind of [
        "backfill",
        "diff",
        "purchase-transaction",
        "agent",
      ] as const)
        await seedJob(tables.preprod, kind);
      answer({
        pages: [
          ok([
            payment(
              jobTerms.diff.purchaseId,
              jobTerms.diff.identifier,
              "ResultSubmitted",
            ),
          ]),
        ],
      });
      const { log } = await observing(() => tickAt(PREPROD_PATH));
      expect(runOutcomes()).toEqual(["completed"]);
      const preprodRows = await rowsOf(tables.preprod);
      // Each write of the tick happened: the backfilled purchase, the two
      // purchase states, the seller's event and its result's links.
      expect(preprodRows.purchases.map(({ jobId }) => jobId)).toEqual([
        "backfill",
        "diffed",
        "poll-purchase",
      ]);
      expect(
        preprodRows.purchases.map(({ onChainStatus }) => onChainStatus),
      ).toEqual(["FUNDS_LOCKED", "RESULT_SUBMITTED", "RESULT_SUBMITTED"]);
      expect(preprodRows.events.map(({ status }) => status)).toContain(
        "FAILED",
      );
      expect(preprodRows.links).toHaveLength(1);
      // The first run's cursor, the page's advance, the drained mark.
      expect(await imagesOf(preprodCursorKey)).toHaveLength(3);

      // Each statement with its transaction: the statements of one
      // connection from its BEGIN to its COMMIT or ROLLBACK.
      const open = new Map<number, Sent[]>();
      const transactions: Sent[][] = [];
      const outside: Sent[] = [];
      for (const entry of log) {
        const current = open.get(entry.connection);
        if (/^BEGIN\b/i.test(entry.text.trim())) {
          const started = [entry];
          open.set(entry.connection, started);
          transactions.push(started);
        } else if (current) {
          current.push(entry);
          if (isControl(entry.text)) open.delete(entry.connection);
        } else outside.push(entry);
      }
      const plans = new Map<string, Awaited<ReturnType<typeof planOf>>>();
      for (const { text } of log) {
        if (!isControl(text) && !plans.has(text))
          plans.set(text, await planOf(pairDatabase.url, text));
      }
      const writes = (entry: Sent) => plans.get(entry.text)?.writes ?? [];
      const binds = (entry: Sent, value: string) =>
        entry.values.includes(value);
      const { PREPROD_PAUSE_KEY } = await control();

      /** Each write without the fence: where it ran, what it did, on what. */
      const unfenced: {
        at: string;
        operation: string;
        table: string;
        lockKey: boolean;
      }[] = [];
      const unfencedIn = (at: string, entry: Sent) =>
        unfenced.push(
          ...(plans.get(entry.text)?.modifies ?? []).map((write) => ({
            at,
            ...write,
            lockKey: binds(entry, PREPROD_LOCK_KEY),
          })),
        );
      let fenced = 0;
      for (const [index, transaction] of transactions.entries()) {
        const first = transaction.findIndex(
          (entry) => writes(entry).length > 0,
        );
        if (first === -1) continue;
        const pauseAt = transaction.findIndex((entry) =>
          binds(entry, PREPROD_PAUSE_KEY),
        );
        const leaseAt = transaction.findIndex((entry) =>
          binds(entry, PREPROD_LOCK_KEY),
        );
        if (pauseAt === 1 && leaseAt > pauseAt && leaseAt < first) fenced += 1;
        else
          for (const entry of transaction)
            unfencedIn(`transaction ${index + 1}`, entry);
      }
      for (const entry of outside)
        unfencedIn(
          entry === log.at(-1)
            ? "the last statement"
            : `statement ${log.indexOf(entry) + 1}`,
          entry,
        );
      // The only writes without the fence. The handler takes the cron's Lock
      // row in the tick's first transaction and releases it in its last
      // statement. After the seller's event commits under the fence, its
      // result's sources are queued (`finalizeJobSyncResult`): a blob and a
      // link, each a child of that event, outside a transaction.
      const lockTable = `${testSchemaNames().DATABASE_SCHEMA_SHARED}.Lock`;
      const preprodSchema = testSchemaNames().DATABASE_SCHEMA_PREPROD;
      const failed = preprodRows.events.find(
        ({ status }) => status === "FAILED",
      );
      const children = outside.filter((entry) => writes(entry).length > 0);
      expect(
        unfenced.map(({ at, ...write }) => ({
          ...write,
          at: at.startsWith("statement ") ? "outside" : at,
        })),
      ).toEqual([
        ...["Insert", "Update"].map((operation) => ({
          at: "transaction 1",
          operation,
          table: lockTable,
          lockKey: true,
        })),
        ...["blob", "link"].map((table) => ({
          at: "outside",
          operation: "Insert",
          table: `${preprodSchema}.${table}`,
          lockKey: false,
        })),
        {
          at: "the last statement",
          operation: "Update",
          table: lockTable,
          lockKey: true,
        },
      ]);
      // The relation as PostgreSQL plans it: the model's mapped name.
      const eventWritten = transactions.find((transaction) =>
        transaction.some((entry) =>
          writes(entry).includes(`${preprodSchema}.jobEvent`),
        ),
      );
      const eventCommit = eventWritten?.at(-1);
      if (!eventCommit) throw new Error("No transaction wrote the event");
      expect(eventCommit.text.trim()).toMatch(/^COMMIT\b/i);
      const sources = children.slice(0, -1);
      expect(sources).toHaveLength(2);
      for (const child of sources) {
        expect(child.values).toContain(failed?.id);
        expect(log.indexOf(child)).toBeGreaterThan(log.indexOf(eventCommit));
      }
      // The backfilled purchase, two purchase states, the seller's event and
      // three cursor writes.
      expect(fenced).toBe(7);
    }, 30_000);

    it("starts no tick while paused: one read of the control, no Lock row, no call (row 4)", async () => {
      await seedAgent(tables.preprod);
      await seedJob(tables.preprod, "agent");
      answer({});
      const paused = await observing(() => tickAt(PREPROD_PATH));
      expect(await paused.outcome).toBeInstanceOf(Response);
      expect((paused.outcome as Response).status).toBe(200);
      expect(await (paused.outcome as Response).json()).toEqual({
        message: "Sync skipped",
        reason: "paused",
      });
      expect(paused.log).toHaveLength(1);
      expect(callCount()).toBe(0);
      expect(await tables.shared.lock.count()).toBe(0);
    });
  });

  describe.runIf(onSplitLayout)(
    "Mainnet's tick beside a stuck Preprod tick",
    () => {
      beforeEach(() => {
        state.env = {
          ...state.env,
          NETWORK: "Mainnet",
          NETWORK_PREPROD_ENABLED: true,
        };
      });

      it.each(["node", "seller"] as const)(
        "runs four rounds, each as it would alone, while Preprod's %s never answers (test 12)",
        async (stuck) => {
          await openPreprod();
          await seedAgent(tables.preprod);
          if (stuck === "node") await seedJob(tables.preprod, "backfill");
          else
            await tables.preprod.job.create({
              data: {
                id: "poll-agent",
                agentId: "agent",
                agentJobId: "preprod-agent",
                workspaceId,
                ownerId,
                jobType: "FREE",
                ...times,
              },
            });
          await seedAgent(tables.mainnet);
          await seedJob(tables.mainnet, "diff");
          await seedJob(tables.mainnet, "agent");
          await seedCursor("drained", cursorKey);
          let answerNow!: () => void;
          const until = new Promise<void>((resolve) => {
            answerNow = resolve;
          });
          const changed = () =>
            ok([
              payment(
                jobTerms.diff.purchaseId,
                jobTerms.diff.identifier,
                "ResultSubmitted",
              ),
            ]);
          answer({
            // Stuck at its seller, Preprod's tick takes the first page.
            pages: Array.from({ length: stuck === "node" ? 4 : 5 }, changed),
            ...(stuck === "node" && {
              silent: { network: "preprod" as const, until },
            }),
            agentFor: {
              "preprod-agent": async () => {
                await until;
                return err("pending");
              },
            },
          });
          const { PREPROD_PAUSE_KEY, PREPROD_GENERATION_KEY } = await control();
          const stuckTick = await startTick(PREPROD_PATH);
          expect(stuckTick.response.status).toBe(200);
          // Released whatever an assertion does, so no tick is left waiting.
          try {
            // Preprod's tick is at its call that never answers.
            await vi.waitFor(() => {
              expect(
                stuck === "node"
                  ? state.purchase.mock.calls
                  : state.agent.mock.calls,
              ).toHaveLength(1);
            });
            const preprodPrefix = `${testSchemaNames().DATABASE_SCHEMA_PREPROD}.`;
            for (const round of [1, 2, 3, 4]) {
              if (round > 1)
                expect((await tickAt(PREPROD_PATH)).status).toBe(409);
              const diffCalls = state.diff.mock.calls.length;
              // Mainnet's statements: those of its own flow.
              const { log: sent, outcome } = await observing(() =>
                inFlow("mainnet", () => tickAt("/sync/jobs")),
              );
              const log = sent.filter((entry) => entry.flow === "mainnet");
              expect(log.length).toBeGreaterThan(0);
              expect((outcome as Response).status).toBe(200);
              expect(
                runOutcomes().filter((run) => run === "completed"),
              ).toHaveLength(round);
              // Each round asks Mainnet's node for its page and applies it.
              expect(state.diff.mock.calls.slice(diffCalls)).toEqual([
                ["mainnet", expect.any(Date), null],
              ]);
              for (const entry of log) {
                expect(entry.values).not.toContain(PREPROD_PAUSE_KEY);
                expect(entry.values).not.toContain(PREPROD_GENERATION_KEY);
                expect(entry.values).not.toContain(PREPROD_LOCK_KEY);
                if (isControl(entry.text)) continue;
                const { reads, writes } = await planOf(
                  pairDatabase.url,
                  entry.text,
                );
                for (const table of [...reads, ...writes])
                  expect(table.startsWith(preprodPrefix)).toBe(false);
              }
            }
            expect(
              (
                await tables.mainnet.jobPurchase.findUniqueOrThrow({
                  where: { jobId: "diffed" },
                })
              ).onChainStatus,
            ).toBe("RESULT_SUBMITTED");
            // The seller was asked for Mainnet's Job once: it failed in round 1.
            expect(
              state.agent.mock.calls.filter(
                ([, jobId]) => jobId === "mainnet-agent",
              ),
            ).toHaveLength(1);
            expect(
              (
                await tables.shared.lock.findMany({ orderBy: { key: "asc" } })
              ).map(({ key, isLocked }) => [key, isLocked]),
            ).toEqual([
              [LOCK_KEY, false],
              [PREPROD_LOCK_KEY, true],
            ]);
          } finally {
            answerNow();
          }
          await stuckTick.done();
          expect(
            runOutcomes().filter((run) => run === "completed"),
          ).toHaveLength(5);
        },
        60_000,
      );
    },
  );

  it("sends no statement for Preprod's tick in an invocation whose switch is off (row 1)", async () => {
    state.env = { ...state.env, NETWORK_PREPROD_ENABLED: false };
    answer({});
    const off = await observing(() => tickAt(PREPROD_PATH));
    const response = off.outcome as Response;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      message: "Sync skipped",
      reason: "off",
    });
    expect(off.log).toEqual([]);
    expect(callCount()).toBe(0);
  });

  describe.each(
    (onSplitLayout ? ["mainnet", "preprod"] : ["mainnet"]) as Network[],
  )("a successor tick on %s", (network) => {
    const path = network === "mainnet" ? "/sync/jobs" : PREPROD_PATH;
    const lockKey = network === "mainnet" ? LOCK_KEY : PREPROD_LOCK_KEY;
    let key: string;
    const db = () => (network === "mainnet" ? tables.mainnet : tables.preprod);

    beforeEach(() => {
      key = network === "mainnet" ? cursorKey : preprodCursorKey;
      state.env = {
        ...state.env,
        NETWORK: "Mainnet",
        NETWORK_PREPROD_ENABLED: onSplitLayout,
      };
    });

    const stale: {
      name: string;
      cursor: CursorSeed;
      at: "onPurchase" | "onDiff";
      replay?: boolean;
      pages?: Page[];
      /** Invalid-cursor errors of both ticks, by Network. */
      logs: Record<Network, number>;
    }[] = [
      {
        name: "reset",
        cursor: "scan",
        at: "onPurchase",
        replay: true,
        logs: { mainnet: 0, preprod: 0 },
      },
      // On Mainnet the stale tick's repair is written, so the successor
      // reads a valid cursor.
      {
        name: "repair",
        cursor: "corrupt",
        at: "onPurchase",
        logs: { mainnet: 1, preprod: 2 },
      },
      {
        name: "advance",
        cursor: "scan",
        at: "onDiff",
        pages: [ok(Array.from({ length: 20 }, (_, n) => foreign(n)))],
        logs: { mainnet: 0, preprod: 0 },
      },
      {
        name: "drain",
        cursor: "drained",
        at: "onDiff",
        logs: { mainnet: 0, preprod: 0 },
      },
    ];

    // As origin/main: the drained mark and the repair are an `updateMany`,
    // which writes nothing when the row is gone.
    it("writes no drained mark when the cursor row was deleted by hand during the run", async () => {
      if (network === "preprod") await openPreprod();
      await seedAgent(db());
      await seedCursor("drained", key);
      answer({
        onDiff: async () => {
          await tables.shared.syncMetadata.delete({ where: { key } });
        },
      });
      const response = await tickAt(path);
      expect(response.status).toBe(200);
      expect(runOutcomes()).toEqual(["completed"]);
      expect((await imagesOf(key)).map(({ op }) => op)).toEqual(["DELETE"]);
      expect(
        await tables.shared.syncMetadata.findUnique({ where: { key } }),
      ).toBeNull();
    }, 30_000);

    it("writes no repair when the cursor row is deleted by hand while the repair waits for it", async () => {
      if (network === "preprod") await openPreprod();
      await seedAgent(db());
      await seedCursor("corrupt", key);
      answer({});
      expectCoreLog("error", "The stored purchase diff cursor is invalid");
      const holder = new Client({ connectionString: pairDatabase.url });
      await holder.connect();
      try {
        const {
          rows: [self],
        } = await holder.query("SELECT pg_backend_pid() AS pid");
        await holder.query("BEGIN");
        await holder.query(
          `DELETE FROM "${testSchemaNames().DATABASE_SCHEMA_SHARED}".sync_metadata WHERE "key" = $1`,
          [key],
        );
        const tick = await startTick(path);
        expect(tick.response.status).toBe(200);
        // The tick read the row before the delete; its repair waits for it.
        await vi.waitFor(
          async () => {
            const { rows } = await holder.query(
              "SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))",
              [self.pid],
            );
            expect(rows[0].n).toBe(1);
          },
          { timeout: 10_000, interval: 20 },
        );
        await holder.query("COMMIT");
        await tick.done();
      } finally {
        await holder.end();
      }
      expect(runOutcomes()).toEqual(["completed"]);
      expect((await imagesOf(key)).map(({ op }) => op)).toEqual(["DELETE"]);
      expect(
        await tables.shared.syncMetadata.findUnique({ where: { key } }),
      ).toBeNull();
    }, 30_000);

    it.each(stale)(
      "advances the successor's cursor; the stale tick's $name writes as origin/main's does on Mainnet, nothing on Preprod (test 10)",
      async (item) => {
        if (network === "preprod") await openPreprod();
        await seedAgent(db());
        await seedJob(db(), "backfill");
        await seedCursor(item.cursor, key);
        expectCoreLog("warn", NOT_RELEASED_LOG);
        if (item.logs[network] > 0)
          expectCoreLog(
            "error",
            "The stored purchase diff cursor is invalid",
            item.logs[network],
          );
        let successor: Awaited<ReturnType<typeof startTick>> | undefined;
        let release!: () => void;
        const released = new Promise<void>((resolve) => {
          release = resolve;
        });
        let imagesAtTakeover = 0;
        answer({
          pages: item.pages,
          purchaseMiss: true,
          [item.at]: async () => {
            // The stale tick's lease runs out; the successor takes the Lock
            // row and waits at its own first call of the same kind.
            await tables.shared.lock.update({
              where: { key: lockKey },
              data: { lockedAt: new Date(clock.getTime() - 2 * LOCK_TIMEOUT) },
            });
            let reached!: () => void;
            const waiting = new Promise<void>((resolve) => {
              reached = resolve;
            });
            const double = item.at === "onDiff" ? state.diff : state.purchase;
            double.mockImplementationOnce(async () => {
              reached();
              await released;
              return item.at === "onDiff" ? ok([]) : err(new Error("unknown"));
            });
            successor = await startTick(path);
            expect(successor.response.status).toBe(200);
            await waiting;
            imagesAtTakeover = (await imagesOf(key)).length;
          },
        });
        // Released whatever an assertion does, so no tick is left waiting.
        let afterStale: number;
        try {
          const staleResponse = await tickAt(
            `${path}${item.replay ? "?replay=true" : ""}`,
          );
          expect(staleResponse.status).toBe(200);
          afterStale = (await imagesOf(key)).length;
          // Only Preprod's tick is fenced: Mainnet's runs on, as origin/main's.
          if (network === "mainnet")
            expect(afterStale).toBeGreaterThan(imagesAtTakeover);
          else expect(afterStale).toBe(imagesAtTakeover);
        } finally {
          release();
        }
        await successor?.done();
        const images = await imagesOf(key);
        expect(images.length).toBeGreaterThan(afterStale);
        const [row] = await tables.shared.syncMetadata.findMany({
          where: { key },
          select: { key: true, cursorId: true, lastSyncedAt: true },
        });
        const last = images.at(-1);
        expect(row).toEqual({
          key,
          cursorId: last?.cursorId,
          lastSyncedAt: last?.lastSyncedAt,
        });
        expect(runOutcomes().sort()).toEqual(
          network === "mainnet"
            ? ["completed", "completed"]
            : ["completed", "skipped"],
        );
      },
      30_000,
    );
  });
});
