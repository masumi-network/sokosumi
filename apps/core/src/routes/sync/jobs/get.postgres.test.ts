import { CMO_SOKO_BOT_VERSION_ID } from "@sokosumi/soko-bot";
import { makeJobStatusChannelName } from "@sokosumi/utils";
import { Hono } from "hono";
import { err, ok } from "neverthrow";
import type { Pool } from "pg";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { NetworkDb, NetworkScope } from "@/lib/db/network-scope";
import type { Network } from "@/lib/network";
import { expectCoreLog } from "@/test/core-log";
import { copyPostgresTestDatabase } from "@/test/postgres-database-copy";
import { onSplitLayout } from "@/test/split-layout";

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
}));

vi.unmock("@/lib/db/prisma");
vi.mock("@vercel/functions", async (load) => ({
  ...(await load<typeof import("@vercel/functions")>()),
  attachDatabasePool: (pool: Pool) => state.pools.push(pool),
  waitUntil: (work: Promise<unknown>) => state.pending.push(work),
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

const clock = new Date("2026-11-29T12:00:00Z");
const deadline = new Date("2026-11-30T12:00:00Z");
const times = { createdAt: clock, updatedAt: clock };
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
    nextActionOrOnChainStateOrResultLastChangedAt: new Date(
      clock.getTime() - 600_000,
    ),
  };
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
          const preprodRun = await service.syncUnfinishedJobs({
            scope: preprod,
            ...options(),
          });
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
            new Date("2026-10-30T12:00:00Z"),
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
        await service.syncUnfinishedJobs({ scope: mainnet, ...options() });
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
        await service.syncUnfinishedJobs({ scope: mainnet, ...options() });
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
        const lastSyncedAt = new Date("2026-11-29T10:00:00Z");
        const changedAt = new Date("2026-11-29T10:15:00Z");
        const cursorId = JSON.stringify({
          changedAt: changedAt.toISOString(),
          cursorId: "preprod-resume",
          stableThrough: "2026-11-29T11:00:00.000Z",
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
          await syncPurchasesFromDiff({
            scope,
            ...options(),
            ...(resetCursor && { resetCursor }),
            applyPurchase: vi.fn(),
          });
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
          new Date("2026-11-29T09:55:00Z"),
          null,
        );
      },
    );
  },
);
