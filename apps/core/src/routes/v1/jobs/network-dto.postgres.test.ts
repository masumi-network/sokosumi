import "@hono/zod-openapi";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { copyPostgresTestDatabase } from "@/test/postgres-database-copy";
import { observing } from "@/test/spend-comparison";
import { onSplitLayout } from "@/test/split-layout";
import { TEST_VENDOR_ID } from "@/test-fixtures/vendor";

const outside = vi.hoisted(() => ({
  pools: [] as Pool[],
  objects: new Map<string, string>(),
  reads: [] as string[],
  uploads: [] as string[],
  refunds: [] as { network: string; id: string }[],
}));
vi.unmock("@/lib/db/prisma");
vi.mock("@vercel/functions", async (load) => {
  const actual = await load<typeof import("@vercel/functions")>();
  const { observePool } = await import("@/test/spend-comparison");
  return {
    ...actual,
    attachDatabasePool: (pool: Pool) => {
      outside.pools.push(pool);
      observePool(pool);
    },
  };
});
vi.mock("@vercel/blob", async (load) => ({
  ...(await load<typeof import("@vercel/blob")>()),
  put: async (pathname: string, file: File) => {
    const url = `https://objects.example.test/${pathname}`;
    outside.uploads.push(pathname);
    outside.objects.set(url, await file.text());
    return { url };
  },
  head: async (url: string) => ({
    contentType: "text/plain",
    size: outside.objects.get(url)?.length,
  }),
}));
vi.mock("@/lib/drive-blob", async (load) => ({
  ...(await load<typeof import("@/lib/drive-blob")>()),
  driveRead: async (key: string) => {
    outside.reads.push(key);
    const value = outside.objects.get(key);
    if (value === undefined) throw new Error("Fixture object missing");
    return {
      stream: new Response(value).body,
      size: value.length,
      contentType: "text/plain",
    };
  },
}));
vi.mock("@sokosumi/net", async (load) => ({
  ...(await load<typeof import("@sokosumi/net")>()),
  ssrfSafeFetch: async (url: string) =>
    new Response(new URL(url).pathname.slice(1), {
      headers: { "content-type": "text/plain" },
    }),
}));

vi.mock("@/clients/masumi", async (load) => ({
  ...(await load<typeof import("@/clients/masumi")>()),
  masumiClients: (network: string) => ({
    payment: {
      requestRefund: async (id: string) => {
        outside.refunds.push({ network, id });
        const { ok } = await import("neverthrow");
        return ok({});
      },
    },
  }),
}));

const clock = new Date("2026-11-28T00:00:00.000Z");
const ownerId = "network-dto-owner";
const workspaceId = "25600000-0000-4000-8000-000000000001";
const enabled = process.env.RUN_DATABASE_INTEGRATION_TESTS === "true";
const tracePath = process.env.NETWORK_DTO_TRACE_PATH;

async function setup() {
  const source =
    process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL;
  if (!source) throw new Error("Network DTO proof needs PostgreSQL");
  const database = await copyPostgresTestDatabase(source, "job_reads_test");
  release = database.drop;
  vi.stubEnv("DATABASE_URL", database.url);
  vi.stubEnv("DATABASE_URL_UNPOOLED", database.url);
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", "fixture-storage");
  vi.stubEnv("NETWORK_PREPROD_ENABLED", onSplitLayout ? "true" : "false");
  const { default: shared } = await import("@/lib/db/prisma");
  const { createNetworkScope } = await import("@/lib/db/network-scope");
  const { createCoreApp } = await import("@/test-fixtures/core-session");
  const { Hono } = await import("hono");
  const { requestId } = await import("hono/request-id");
  await shared.user.create({
    data: {
      id: ownerId,
      name: "Owner",
      email: "network-dto@example.test",
      emailVerified: true,
      termsAccepted: true,
      preprodEnabled: true,
      createdAt: clock,
      updatedAt: clock,
      workspace: { create: { id: workspaceId } },
    },
  });
  await shared.vendorGrant.create({
    data: {
      id: "25600000-0000-4000-8000-000000000002",
      vendorId: TEST_VENDOR_ID,
      workspaceId,
      permission: "workspace",
      status: "GRANTED",
      resolvedById: ownerId,
      resolvedAt: clock,
      grantedOnWorkspaceCreate: true,
      createdAt: clock,
      updatedAt: clock,
    },
  });
  await shared.apikey.create({
    data: {
      id: "network-dto-key",
      referenceId: ownerId,
      key: createHash("sha256").update("network-dto-key").digest("base64url"),
      enabled: true,
      rateLimitEnabled: false,
      createdAt: clock,
      updatedAt: clock,
    },
  });
  if (onSplitLayout)
    await shared.apikey.create({
      data: {
        id: "network-dto-preprod-key",
        referenceId: ownerId,
        prefix: "soko_preprod_",
        key: createHash("sha256")
          .update("soko_preprod_network-dto-key")
          .digest("base64url"),
        enabled: true,
        rateLimitEnabled: false,
        createdAt: clock,
        updatedAt: clock,
      },
    });
  await shared.organization.create({
    data: {
      id: "network-dto-org",
      name: "Organization",
      slug: "network-dto-org",
      createdAt: clock,
      workspace: { create: { id: "25600000-0000-4000-8000-000000000003" } },
      members: {
        create: {
          id: "network-dto-member",
          userId: ownerId,
          role: "owner",
          createdAt: clock,
        },
      },
    },
  });
  await shared.vendorGrant.create({
    data: {
      id: "25600000-0000-4000-8000-000000000004",
      vendorId: TEST_VENDOR_ID,
      workspaceId: "25600000-0000-4000-8000-000000000003",
      permission: "workspace",
      status: "GRANTED",
      resolvedById: ownerId,
      resolvedAt: clock,
      grantedOnWorkspaceCreate: true,
      createdAt: clock,
      updatedAt: clock,
    },
  });
  await shared.task.create({
    data: {
      id: "network-dto-task",
      name: "Task",
      ownerId,
      workspaceId,
      status: "READY",
      createdAt: clock,
      updatedAt: clock,
    },
  });
  const networks = onSplitLayout
    ? (["mainnet", "preprod"] as const)
    : (["mainnet"] as const);
  for (const network of networks) {
    const scope = createNetworkScope(network);
    await scope.networkDb.agent.create({
      data: {
        id: "network-dto-agent",
        name: network,
        blockchainIdentifier: "network-dto-agent",
        isShown: true,
        uptimeCount: 0,
        uptimeCheckCount: 0,
        lastUptimeCheck: clock,
        pricing: { create: { id: "network-dto-pricing", pricingType: "FREE" } },
      },
    });
    for (const id of ["network-dto-job", "network-dto-standalone"]) {
      await scope.networkDb.job.create({
        data: {
          id,
          name: "Job",
          agentId: "network-dto-agent",
          agentJobId: id,
          ownerId,
          creatorUserId: ownerId,
          workspaceId,
          jobType: "FREE",
          taskId: id === "network-dto-job" ? "network-dto-task" : null,
          createdAt: clock,
          updatedAt: clock,
          events: {
            create: {
              id: `${id}-event`,
              status: "COMPLETED",
              result: `${network} result`,
              createdAt: clock,
              updatedAt: clock,
            },
          },
        },
      });
    }
    await scope.networkDb.job.update({
      where: { id: "network-dto-standalone" },
      data: {
        jobType: "PAID",
        blockchainIdentifier: `${network}-purchase`,
        updatedAt: clock,
        payByTime: clock,
        submitResultTime: clock,
        unlockTime: clock,
        externalDisputeUnlockTime: clock,
        sellerVkey: "fixture-seller",
        identifierFromPurchaser: "fixture-buyer",
        transaction: {
          create: {
            id: "network-dto-debit",
            amount: -10000000000n,
            userId: ownerId,
            createdAt: clock,
            updatedAt: clock,
          },
        },
        purchase: {
          create: {
            id: "network-dto-purchase",
            externalId: "network-dto-purchase",
            onChainStatus: "FUNDS_LOCKED",
            createdAt: clock,
            updatedAt: clock,
          },
        },
      },
    });
    await scope.networkDb.job.update({
      where: { id: "network-dto-standalone" },
      data: { updatedAt: clock },
    });
    await scope.networkDb.blob.create({
      data: {
        id: "network-dto-file",
        eventId: "network-dto-job-event",
        sourceUrl: `https://seller.example.test/${network}`,
        name: "result.txt",
        status: "PENDING",
        createdAt: clock,
        updatedAt: clock,
      },
    });
  }
  await shared.publicShare.create({
    data: {
      id: "network-dto-share",
      token: "network-dto-share",
      jobId: "network-dto-job",
      createdAt: clock,
      updatedAt: clock,
    },
  });
  return {
    shared,
    networks,
    createNetworkScope,
    app: new Hono().use(requestId()).route("/", createCoreApp()),
  };
}
let system: Awaited<ReturnType<typeof setup>>;
let release: (() => Promise<void>) | undefined;

async function call(
  path: string,
  network?: "mainnet" | "preprod",
  method = "GET",
  body?: object,
) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(clock);
  try {
    const { outcome, log } = await observing(async () => {
      const response = await system.app.request(
        `https://example.com/v1${path}`,
        {
          method,
          headers: {
            authorization: `Bearer ${onSplitLayout && network === "preprod" ? "soko_preprod_network-dto-key" : "network-dto-key"}`,
            "X-Request-Id": "network-dto",
            ...(network && { "X-Sokosumi-Network": network }),
            ...(body && { "content-type": "application/json" }),
          },
          ...(body && { body: JSON.stringify(body) }),
        },
      );
      return {
        status: response.status,
        headers: [...response.headers],
        body: await response.text(),
      };
    });
    if ("threw" in outcome) throw new Error(JSON.stringify(outcome.threw));
    const db = system.createNetworkScope("mainnet").networkDb;
    const rows = {
      jobs: await db.job.findMany({ orderBy: { id: "asc" } }),
      purchases: await db.jobPurchase.findMany({ orderBy: { id: "asc" } }),
    };
    return { ...outcome, statements: log, rows };
  } finally {
    vi.useRealTimers();
  }
}

describe.runIf(enabled)("Job DTO Network over PostgreSQL", () => {
  beforeAll(async () => {
    system = await setup();
  }, 60_000);
  afterAll(async () => {
    await Promise.all(outside.pools.map((pool) => pool.end()));
    vi.unstubAllEnvs();
    await release?.();
  }, 30_000);

  it.runIf(!onSplitLayout)(
    "records literal Mainnet responses and driver work before and after the additive field",
    async () => {
      const observed: Record<string, Awaited<ReturnType<typeof call>>> = {};
      for (const network of [undefined, "mainnet"] as const) {
        for (const path of [
          "/jobs",
          "/agents/network-dto-agent/jobs",
          "/jobs/network-dto-job",
          "/tasks/network-dto-task/jobs",
          "/tasks/network-dto-task",
          "/share/network-dto-share",
          "/jobs/missing",
        ]) {
          observed[`${network ?? "omitted"} GET ${path}`] = await call(
            path,
            network,
          );
        }
        observed[`${network ?? "omitted"} PATCH`] = await call(
          "/jobs/network-dto-standalone",
          network,
          "PATCH",
          { name: "Job" },
        );
        observed[`${network ?? "omitted"} workspace no-op`] = await call(
          "/jobs/network-dto-standalone/workspace",
          network,
          "PUT",
          { organizationId: null },
        );
        observed[`${network ?? "omitted"} workspace move`] = await call(
          "/jobs/network-dto-standalone/workspace",
          network,
          "PUT",
          { organizationId: "network-dto-org" },
        );
        observed[`${network ?? "omitted"} workspace return`] = await call(
          "/jobs/network-dto-standalone/workspace",
          network,
          "PUT",
          { organizationId: null },
        );
        observed[`${network ?? "omitted"} refund`] = await call(
          "/jobs/network-dto-standalone/refund",
          network,
          "POST",
        );
        observed[`${network ?? "omitted"} refused`] = await call(
          "/jobs/network-dto-job",
          "preprod",
        );
      }
      if (tracePath)
        writeFileSync(tracePath, `${JSON.stringify(observed, null, 2)}\n`);
      for (const [key, response] of Object.entries(observed)) {
        if (key.endsWith("refused")) {
          expect(response.status).toBe(403);
          continue;
        }
        if (key.includes("/jobs/missing")) {
          expect(response.status).toBe(404);
          continue;
        }
        expect(response.status, `${key}: ${response.body}`).toBe(200);
        const { data } = JSON.parse(response.body);
        const jobs = Array.isArray(data)
          ? data
          : (data.jobs ?? [data.job ?? data]);
        expect(jobs.length, key).toBeGreaterThan(0);
        for (const job of jobs) expect(job.network, key).toBe("mainnet");
      }
    },
  );

  it("keeps twin detail, list, rename and nested Task replies on the admitted Network", async () => {
    for (const network of system.networks) {
      for (const [path, method, body] of [
        ["/jobs/network-dto-job", "GET", undefined],
        ["/jobs", "GET", undefined],
        ["/tasks/network-dto-task/jobs", "GET", undefined],
        ["/tasks/network-dto-task", "GET", undefined],
        ["/jobs/network-dto-standalone", "PATCH", { name: "Job" }],
        [
          "/jobs/network-dto-standalone/workspace",
          "PUT",
          { organizationId: null },
        ],
        [
          "/jobs/network-dto-standalone/workspace",
          "PUT",
          { organizationId: "network-dto-org" },
        ],
        [
          "/jobs/network-dto-standalone/workspace",
          "PUT",
          { organizationId: null },
        ],
        ["/jobs/network-dto-standalone/refund", "POST", undefined],
      ] as const) {
        const response = await call(path, network, method, body);
        expect(response.status, `${path}: ${response.body}`).toBe(200);
        const { data } = JSON.parse(response.body);
        const jobs = Array.isArray(data) ? data : (data.jobs ?? [data]);
        expect(jobs.length).toBeGreaterThan(0);
        for (const job of jobs) {
          expect(job.network, path).toBe(network);
          expect(job.result, path).toBe(`${network} result`);
        }
      }
      expect(outside.refunds).toContainEqual({
        network,
        id: `${network}-purchase`,
      });
    }
  });

  it("imports each selected Job object and streams only its ready file", async () => {
    const { sourceImportSyncService } = await import(
      "@/services/source-import-sync.service"
    );
    for (const network of system.networks) {
      const scope = system.createNetworkScope(network);
      expect(
        await sourceImportSyncService.importPendingResultBlobs({
          scope,
          write: (work) => work(scope.networkDb),
          abortSignal: new AbortController().signal,
          deadlineMs: Date.now() + 60_000,
          shouldContinue: () => true,
        }),
      ).toBe(1);
      const blob = await scope.networkDb.blob.findUniqueOrThrow({
        where: { id: "network-dto-file" },
      });
      const pathname = `${network === "preprod" ? "preprod/" : ""}jobs/network-dto-job/result.txt`;
      expect(outside.uploads.at(-1)).toBe(pathname);
      expect(blob.fileUrl).toBe(`https://objects.example.test/${pathname}`);
      const headers = {
        authorization: `Bearer ${network === "preprod" ? "soko_preprod_network-dto-key" : "network-dto-key"}`,
        "X-Sokosumi-Network": network,
      };
      const list = await system.app.request(
        "https://example.com/v1/jobs/network-dto-job/files",
        { headers },
      );
      expect(list.status).toBe(200);
      expect(await list.json()).toMatchObject({
        data: [expect.objectContaining({ id: blob.id })],
      });
      const response = await system.app.request(
        "https://example.com/v1/jobs/network-dto-job/files/network-dto-file/content",
        { headers },
      );
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(network);
      expect(outside.reads.at(-1)).toBe(blob.fileUrl);
      expect(response.headers.get("cache-control")).toBe("private, no-cache");
      const before = outside.reads.length;
      for (const fileId of ["missing", "pending"]) {
        if (fileId === "pending")
          await scope.networkDb.blob.create({
            data: {
              id: "pending",
              eventId: "network-dto-job-event",
              sourceUrl: "https://seller.example.test/pending",
              status: "PENDING",
            },
          });
        const missing = await system.app.request(
          `https://example.com/v1/jobs/network-dto-job/files/${fileId}/content`,
          { headers },
        );
        expect(missing.status).toBe(404);
      }
      expect(outside.reads.length).toBe(before);
      if (network === "preprod") {
        await system.shared.user.update({
          where: { id: ownerId },
          data: { preprodEnabled: false },
        });
        try {
          const refused = await system.app.request(
            "https://example.com/v1/jobs/network-dto-job/files/network-dto-file/content",
            { headers },
          );
          expect(refused.status).toBe(403);
          expect(outside.reads.length).toBe(before);
        } finally {
          await system.shared.user.update({
            where: { id: ownerId },
            data: { preprodEnabled: true },
          });
        }
      } else if (!onSplitLayout) {
        const refused = await system.app.request(
          "https://example.com/v1/jobs/network-dto-job/files/network-dto-file/content",
          { headers: { ...headers, "X-Sokosumi-Network": "preprod" } },
        );
        expect(refused.status).toBe(403);
        expect(outside.reads.length).toBe(before);
      }
    }
  });
});
