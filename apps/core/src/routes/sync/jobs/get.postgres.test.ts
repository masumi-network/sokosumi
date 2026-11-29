import { makeJobStatusChannelName } from "@sokosumi/utils";
import { Hono } from "hono";
import { err, ok } from "neverthrow";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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
const ownerId = "job-sync-owner";
const cursorKey = "purchase-diff-sync:v2";
const hook = (network: Network) => `https://${network}.example.test/jobs`;
const recipient = (network: Network) => `${network}@example.test`;

async function seed(db: NetworkDb, network: Network) {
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
    ["backfill", "aa11"],
    ["poll-purchase", "aa22"],
    ["refund", "aa33"],
  ] as const) {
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
        blockchainIdentifier,
        transactionId: id,
        identifierFromPurchaser: id,
        sellerVkey: "ccdd",
        payByTime: deadline,
        submitResultTime: deadline,
        unlockTime: deadline,
        externalDisputeUnlockTime: deadline,
        ...(id === "poll-purchase" && { paymentSourceType: "Web3CardanoV2" }),
        ...times,
      },
    });
    if (id === "backfill") {
      await db.jobEvent.create({
        data: {
          id: "backfill-input",
          jobId: id,
          status: "INITIATED",
          input: { create: { id, input: "{}", inputHash: "ffaa", ...times } },
          ...times,
        },
      });
    } else {
      await db.jobPurchase.create({
        data: {
          id,
          jobId: id,
          externalId: id,
          onChainStatus: id === "refund" ? "REFUND_WITHDRAWN" : "FUNDS_LOCKED",
          ...times,
        },
      });
    }
  }
}

function payment(id: string, blockchainIdentifier: string, state: string) {
  const epoch = String(deadline.getTime());
  return {
    id,
    blockchainIdentifier,
    inputHash: "ffaa",
    agentIdentifier: "aabb",
    SellerWallet: { walletVkey: "ccdd" },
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
      if (preprod) await seed(preprod.networkDb, "preprod");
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
        state.purchase.mockImplementation(
          async (network: Network, identifier: string) => {
            state.order.push(`${network}:${identifier}`);
            if (identifier === "aa11") {
              const db = network === "mainnet" ? main : preprod?.networkDb;
              expect(
                await db?.creditBucket.count({
                  where: { referenceType: "REFUND" },
                }),
              ).toBe(0);
              return ok(payment("backfilled", identifier, "FundsLocked"));
            }
            if (network === "preprod") {
              const stored = await preprod?.networkDb.jobPurchase.findUnique({
                where: { jobId: "poll-purchase" },
              });
              expect(stored?.resultHash).toBe("preprod-diff-result");
            }
            return ok(payment("poll-purchase", identifier, "ResultSubmitted"));
          },
        );
        state.diff.mockImplementation(async (network: Network) => {
          state.order.push(`${network}:diff`);
          return network === "mainnet"
            ? err(new Error("temporary payment diff failure"))
            : ok([
                {
                  ...payment("poll-purchase", "aa22", "FundsLocked"),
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
        ).toMatchObject({ externalId: "backfilled" });
        expect(
          await main.jobPurchase.findUnique({
            where: { jobId: "poll-purchase" },
          }),
        ).toMatchObject({ onChainStatus: "RESULT_SUBMITTED" });
        expect(
          await main.creditBucket.findMany({
            where: { referenceType: "REFUND" },
          }),
        ).toMatchObject([{ referenceId: "refund", amount: 100n }]);
        expect(await main.link.count()).toBe(1);
        const before = await mainnet.sharedDb.syncMetadata.findUnique({
          where: { key: cursorKey },
        });
        expect(before).not.toBeNull();

        if (preprod) {
          const mainLedger = () =>
            Promise.all([
              main.transaction.findMany({ orderBy: { id: "asc" } }),
              main.creditBucket.findMany({ orderBy: { id: "asc" } }),
              main.creditConsumption.findMany({ orderBy: { id: "asc" } }),
            ]);
          const mainLedgerBefore = await mainLedger();
          state.order.length = 0;
          const preprodRun = await service.syncUnfinishedJobs({
            scope: preprod,
            ...options(),
          });
          for (const work of state.pending) await work;
          expect(state.order).toEqual([
            "preprod:aa11",
            "preprod:diff",
            "preprod:aa22",
            "preprod:agent",
            "email",
          ]);
          expect(await preprod.networkDb.creditBucket.count()).toBe(0);
          expect(preprodRun.unfinishedFound).toBe(3);
          expect(await mainLedger()).toEqual(mainLedgerBefore);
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
              where: { key: `preprod:${cursorKey}` },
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
          ...payment("backfilled", "aa11", "FundsLocked"),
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
      } finally {
        vi.useRealTimers();
      }
    }, 30_000);
  },
);
