import { randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { convertCreditsToCents } from "@sokosumi/utils";
import type { Pool } from "pg";
import sharp from "sharp";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

/**
 * The five findings, against a real PostgreSQL database and the actual service.
 *
 * Only the provider and Blob are mocked — every query, transaction, lease and
 * status transition below is executed by PostgreSQL.
 */

const {
  fetchQueueStatusMock,
  fetchQueueResultMock,
  submitToQueueMock,
  downloadMediaMock,
  putMock,
  accessMock,
  publishStudioAssetToFilesMock,
  ensureStudioAssetDriveFileMock,
  editTalkingVideoMock,
  pools,
} = vi.hoisted(() => ({
  fetchQueueStatusMock: vi.fn(),
  fetchQueueResultMock: vi.fn(),
  submitToQueueMock: vi.fn(),
  downloadMediaMock: vi.fn(),
  putMock: vi.fn(),
  accessMock: vi.fn(),
  publishStudioAssetToFilesMock: vi.fn(),
  ensureStudioAssetDriveFileMock: vi.fn(),
  editTalkingVideoMock: vi.fn(),
  pools: [] as Pool[],
}));

const source =
  process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL;
const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  source !== undefined &&
  source.startsWith("postgres");

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    // Keep the real environment — the Prisma pool is built from
    // `getEnv().DATABASE_URL` — and add only what the studio needs.
    getEnv: () => ({
      ...actual.getEnv(),
      ...(database && { DATABASE_URL: database.url }),
      FAL_KEY: "k",
      BLOB_READ_WRITE_TOKEN: "shared-public-store-token",
      IMAGE_STUDIO_BLOB_READ_WRITE_TOKEN: "studio-private-store-token",
    }),
    getBetterAuthPublicBaseUrl: () => null,
  };
});
vi.mock("@/services/image-studio-drive.service", () => ({
  publishStudioAssetToFiles: publishStudioAssetToFilesMock,
  ensureStudioAssetDriveFile: ensureStudioAssetDriveFileMock,
}));
vi.mock("@vercel/blob", () => ({ put: putMock }));
vi.mock("@vercel/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/functions")>()),
  attachDatabasePool(pool: Pool) {
    pools.push(pool);
  },
}));
vi.mock("@/lib/image-studio/access", () => ({
  requireProjectAccess: accessMock,
  requireProjectAccessForUser: accessMock,
}));
vi.mock("@/lib/image-studio/fal-client", async () => ({
  ...(await vi.importActual<typeof import("@/lib/image-studio/fal-client")>(
    "@/lib/image-studio/fal-client",
  )),
  fetchQueueStatus: fetchQueueStatusMock,
  fetchQueueResult: fetchQueueResultMock,
  submitToQueue: submitToQueueMock,
  downloadMedia: downloadMediaMock,
}));
vi.mock("@/lib/image-studio/talking-video-edit", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/image-studio/talking-video-edit")
  >()),
  editTalkingVideo: editTalkingVideoMock,
  reviewPresenterFallback: vi.fn(),
}));
vi.mock("@/lib/image-studio/talking-video-brand", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/image-studio/talking-video-brand")
  >()),
  loadTalkingVideoEndCard: vi.fn(async () => null),
}));
vi.mock("@/services/image-studio-assets.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/image-studio-assets.service")
  >()),
  readAssetBytes: vi.fn(),
}));

import type { MainnetScope } from "@/lib/db/network-scope";
import type { EnvVariables } from "@/lib/hono";
import { RECRAFT_VECTOR_ENDPOINT } from "@/lib/image-studio/catalog-overrides";
import { MediaRefusedError } from "@/lib/image-studio/fal-client";
import { readTalkingVideoSettings } from "@/lib/image-studio/talking-video";
import { expectCoreLog } from "@/test/core-log";
import { pngBytes } from "@/test/image-bytes";
import { copyPostgresTestDatabase } from "@/test/postgres-database-copy";

type Recovery = typeof import("@/services/image-studio-jobs.service");
type Assets = typeof import("@/services/image-studio-assets.service");

let database: Awaited<ReturnType<typeof copyPostgresTestDatabase>> | undefined;
let prisma: typeof import("@/lib/db/prisma").default;
/** The charge's Network, created by name as the entry points do. */
let scope: MainnetScope;
let failImageJob: Recovery["failImageJob"];
let createImageJob: Recovery["createImageJob"];
let createDrawnSvgJob: Recovery["createDrawnSvgJob"];
let reconcileJob: Recovery["reconcileJob"];
let reconcileProjectJobs: Recovery["reconcileProjectJobs"];
let reconcileStaleJobs: Recovery["reconcileStaleJobs"];
let settleWithMedia: Recovery["settleWithMedia"];
let getAsset: Assets["getAsset"];
let openAssetStream: Assets["openAssetStream"];
let sweepStalledSubmissions: Recovery["sweepStalledSubmissions"];
let otherInstance: Recovery;
/** How long a poll trusts a job's stored status (`POLL_PROVIDER_READ_AFTER_MS`). */
let quietMs: number;
/** An `updatedAt` a poll treats as quiet: the webhook never came. */
const quiet = () => ({ updatedAt: new Date(Date.now() - quietMs - 1_000) });
let otherScope: MainnetScope;
let userId: string;
let workspaceId: string;
let projectId: string;

function pauseSettlement() {
  return {
    reached: Promise.withResolvers<void>(),
    resume: Promise.withResolvers<void>(),
  };
}

let leaseClaimGate:
  | (ReturnType<typeof pauseSettlement> & {
      jobId: string;
      settingsWrite?: boolean;
      submission?: boolean;
    })
  | undefined;

beforeAll(async () => {
  if (!enabled) return;
  // The cron scans every Project. Other files can leave jobs on the worker DB.
  database = await copyPostgresTestDatabase(source, "cron_test");
  ({ default: prisma } = await import("@/lib/db/prisma"));
  const { createNetworkScope } = await import("@/lib/db/network-scope");
  scope = createNetworkScope("mainnet");
  ({
    failImageJob,
    createImageJob,
    createDrawnSvgJob,
    reconcileJob,
    reconcileProjectJobs,
    reconcileStaleJobs,
    settleWithMedia,
    sweepStalledSubmissions,
    POLL_PROVIDER_READ_AFTER_MS: quietMs,
  } = await import("@/services/image-studio-jobs.service"));
  ({ getAsset, openAssetStream } = await import(
    "@/services/image-studio-assets.service"
  ));
  const [connection] = await prisma.$queryRaw<{ name: string; pid: number }[]>`
    SELECT current_database() AS name, pg_backend_pid() AS pid
  `;
  expect(connection?.name).toBe(database.name);

  // Reload the service and its pool so the two settlers do not share the
  // process-local FFmpeg guard, the heavy slot or a PostgreSQL connection.
  const cache = globalThis as { coreDatabase?: unknown };
  const original = cache.coreDatabase;
  try {
    delete cache.coreDatabase;
    const otherDatabase = await vi.importActual<
      typeof import("@/lib/db/prisma")
    >("@/lib/db/prisma?other-instance");
    const [otherConnection] = await otherDatabase.default.$queryRaw<
      { name: string; pid: number }[]
    >`SELECT current_database() AS name, pg_backend_pid() AS pid`;
    expect(otherConnection?.name).toBe(database.name);
    expect(otherConnection?.pid).not.toBe(connection?.pid);

    vi.doMock("@/lib/db/prisma", () => ({
      ...otherDatabase,
      default: otherDatabase.default.$extends({
        query: {
          projectImageJob: {
            async updateMany({ args, query }) {
              const gate = leaseClaimGate;
              if (
                gate &&
                args.where &&
                "id" in args.where &&
                args.where.id === gate.jobId &&
                (gate.submission
                  ? args.data.submittedAt instanceof Date
                  : gate.settingsWrite
                    ? args.data.settings !== undefined
                    : typeof args.data.settleLeaseOwner === "string")
              ) {
                leaseClaimGate = undefined;
                gate.reached.resolve();
                await gate.resume.promise;
              }
              return query(args);
            },
          },
        },
      }),
    }));
    // Its own heavy slot too: another instance's settlement is not refused here.
    const otherHeavyWork = await vi.importActual<
      typeof import("@/lib/heavy-work")
    >("@/lib/heavy-work?other-instance");
    vi.doMock("@/lib/heavy-work", () => otherHeavyWork);
    otherInstance = await vi.importActual<Recovery>(
      "@/services/image-studio-jobs.service?other-instance",
    );
    expect(otherInstance.settleWithMedia).not.toBe(settleWithMedia);
    const otherNetwork = await vi.importActual<
      typeof import("@/lib/db/network-scope")
    >("@/lib/db/network-scope?other-instance");
    otherScope = otherNetwork.createNetworkScope("mainnet");
  } finally {
    vi.doUnmock("@/lib/db/prisma");
    vi.doUnmock("@/lib/heavy-work");
    cache.coreDatabase = original;
  }

  userId = randomUUID();
  workspaceId = randomUUID();
  await prisma.user.create({
    data: {
      id: userId,
      name: "Image studio recovery fixture",
      email: `${userId}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      workspace: { create: { id: workspaceId } },
    },
  });
  const project = await prisma.project.create({
    data: { workspaceId, name: "Image studio recovery fixture" },
  });
  projectId = project.id;
});

afterAll(async () => {
  try {
    await Promise.all(pools.map((pool) => pool.end()));
  } finally {
    await database?.drop();
  }
});

async function makeJob(overrides: Record<string, unknown> = {}) {
  return await prisma.projectImageJob.create({
    data: {
      projectId,
      workspaceId,
      requestedByUserId: userId,
      kind: "GENERATE",
      model: "fal-ai/gemini-3.1-flash-image-preview",
      prompt: "a cup",
      settings: {},
      referenceAssetIds: [],
      idempotencyKey: `k-${Math.random()}`,
      status: "QUEUED",
      falRequestId: `fal-${Math.random()}`,
      submitAttempts: 1,
      submittedAt: new Date(Date.now() - 8 * 60 * 60 * 1000),
      ...overrides,
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  leaseClaimGate = undefined;
  submitToQueueMock.mockRejectedValue(new Error("Unexpected paid submission"));
  accessMock.mockResolvedValue({ projectId, workspaceId, userId });
  ensureStudioAssetDriveFileMock.mockResolvedValue({ id: "restored" });
  publishStudioAssetToFilesMock.mockResolvedValue(undefined);
  downloadMediaMock.mockResolvedValue({
    bytes: pngBytes(1024, 1024),
    contentType: "image/png",
  });
  putMock.mockResolvedValue({ pathname: `projects/${projectId}/x` });
  fetchQueueResultMock.mockResolvedValue({
    kind: "media",
    media: [{ url: "https://v3b.fal.media/files/a.png" }],
  });
});

describe.skipIf(!enabled)("stalled submissions", () => {
  it("closes only a weekly commercial that has no request id after 45 minutes", async () => {
    const now = new Date();
    const stale = {
      kind: "TALKING_VIDEO",
      status: "SUBMISSION_UNCERTAIN",
      updatedAt: new Date(now.getTime() - 46 * 60_000),
      falRequestId: null,
    };
    const jobs = [
      await makeJob({
        ...stale,
        idempotencyKey: "cmo-commercial:2026-12-07:1",
      }),
      await makeJob({
        ...stale,
        idempotencyKey: "cmo-commercial:2026-12-07:2",
        updatedAt: now,
      }),
      await makeJob({
        ...stale,
        idempotencyKey: "cmo-commercial:2026-12-07:3",
        falRequestId: randomUUID(),
      }),
      await makeJob(stale),
    ];
    try {
      await sweepStalledSubmissions(now, { projectId });
      const states = await Promise.all(
        jobs.map(({ id }) =>
          prisma.projectImageJob.findUniqueOrThrow({ where: { id } }),
        ),
      );
      expect(states[0]).toMatchObject({
        status: "FAILED",
        failureReason: "submission_uncertain",
        submitAttempts: 1,
        transactionId: null,
      });
      for (const state of states.slice(1))
        expect(state.status).toBe("SUBMISSION_UNCERTAIN");
      expect(submitToQueueMock).not.toHaveBeenCalled();
    } finally {
      await prisma.projectImageJob.deleteMany({
        where: { id: { in: jobs.map(({ id }) => id) } },
      });
    }
  });

  it.each(["sweeper", "sender"])(
    "only buys the job when the sender wins (%s first)",
    async (winner) => {
      const job = await makeJob({
        status: "PENDING",
        submitAttempts: 0,
        submittedAt: null,
        falRequestId: null,
        createdAt: new Date(Date.now() - 120_000),
        settings: {
          aspectRatio: "1:1",
          resolution: "1K",
          outputFormat: "png",
          seed: null,
        },
      });
      const gate = pauseSettlement();
      leaseClaimGate = { ...gate, jobId: job.id, submission: true };
      const provider = pauseSettlement();
      submitToQueueMock.mockImplementation(async () => {
        provider.reached.resolve();
        await provider.resume.promise;
        return { kind: "queued", requestId: job.id };
      });
      const sending = otherInstance.recoverUnclaimedReservations({ projectId });
      try {
        await Promise.race([
          gate.reached.promise,
          sending.then(() => {
            throw new Error("Sender stopped before the marker");
          }),
        ]);
        await prisma.projectImageJob.update({
          where: { id: job.id },
          data: { submitLeaseAt: new Date(0) },
        });
        if (winner === "sender") {
          gate.resume.resolve();
          await Promise.race([
            provider.reached.promise,
            sending.then(() => {
              throw new Error("Provider never called");
            }),
          ]);
        }
        await sweepStalledSubmissions(new Date(), { projectId });
        const current = await prisma.projectImageJob.findUniqueOrThrow({
          where: { id: job.id },
        });
        if (winner === "sender") {
          expect(current).toMatchObject({
            status: "SUBMITTING",
            submittedAt: expect.any(Date),
            submitLeaseAt: current.submittedAt,
          });
        } else {
          expect(current).toMatchObject({
            status: "FAILED",
            failureReason: "abandoned_before_send",
            submittedAt: null,
          });
        }
      } finally {
        gate.resume.resolve();
        provider.resume.resolve();
        await sending;
      }
      expect(submitToQueueMock).toHaveBeenCalledTimes(
        winner === "sender" ? 1 : 0,
      );
      const final = await prisma.projectImageJob.findUniqueOrThrow({
        where: { id: job.id },
      });
      expect(final.status).toBe(winner === "sender" ? "QUEUED" : "FAILED");
      await prisma.projectImageJob.delete({ where: { id: job.id } });
    },
  );

  it("settles a definitive rejection after a sweep marked the send uncertain", async () => {
    const job = await makeJob({
      status: "PENDING",
      submitAttempts: 0,
      submittedAt: null,
      falRequestId: null,
      createdAt: new Date(Date.now() - 120_000),
      settings: {
        aspectRatio: "1:1",
        resolution: "1K",
        outputFormat: "png",
        seed: null,
      },
    });
    expectCoreLog("warn", "The image provider refused a generation", 1);
    submitToQueueMock.mockImplementationOnce(async () => {
      await sweepStalledSubmissions(new Date(Date.now() + 120_000), {
        projectId,
      });
      expect(
        await prisma.projectImageJob.findUniqueOrThrow({
          where: { id: job.id },
        }),
      ).toMatchObject({ status: "SUBMISSION_UNCERTAIN" });
      return { kind: "rejected", status: 422 };
    });
    await otherInstance.recoverUnclaimedReservations({ projectId });
    expect(
      await prisma.projectImageJob.findUniqueOrThrow({ where: { id: job.id } }),
    ).toMatchObject({
      status: "FAILED",
      failureReason: "provider_rejected",
      settledAt: expect.any(Date),
      transactionId: null,
    });
    expect(submitToQueueMock).toHaveBeenCalledOnce();
  });

  it("releases only an expired preparation and keeps a possible send uncertain", async () => {
    const now = new Date();
    const stalled = {
      status: "SUBMITTING",
      falRequestId: null,
      submitLeaseAt: new Date(now.getTime() - 600_000),
      chargedCents: convertCreditsToCents(1),
    };
    const legacy = await makeJob({ ...stalled, submittedAt: null });
    const preparing = await makeJob({
      ...stalled,
      status: "PENDING",
      submittedAt: null,
    });
    const sending = await makeJob(stalled);
    const fresh = await makeJob({
      ...stalled,
      status: "PENDING",
      submittedAt: null,
      submitLeaseAt: now,
    });
    const read = (id: string) =>
      prisma.projectImageJob.findUniqueOrThrow({ where: { id } });

    expect(await sweepStalledSubmissions(now, { projectId })).toBe(3);
    expect((await read(legacy.id)).status).toBe("SUBMISSION_UNCERTAIN");
    expect(await read(preparing.id)).toMatchObject({
      status: "FAILED",
      failureReason: "abandoned_before_send",
      submitLeaseAt: null,
      transactionId: null,
      settledAt: now,
    });
    expect(await read(sending.id)).toMatchObject({
      status: "SUBMISSION_UNCERTAIN",
      submitLeaseAt: null,
      settledAt: null,
    });
    expect((await read(fresh.id)).status).toBe("PENDING");
    expect(await sweepStalledSubmissions(now, { projectId })).toBe(0);
    expect(submitToQueueMock).not.toHaveBeenCalled();
    await prisma.projectImageJob.deleteMany({
      where: { id: { in: [legacy.id, preparing.id, sending.id, fresh.id] } },
    });
  });
});

describe.skipIf(!enabled)(
  "make_realistic settlement racing a failure callback",
  () => {
    it.each(["failure", "delivery", "abandonment"] as const)(
      "keeps only the %s when it finishes first",
      async (winner) => {
        const cents = convertCreditsToCents(15);
        const grant = await scope.networkDb.transaction.create({
          data: { userId, amount: cents },
        });
        await scope.networkDb.creditBucket.create({
          data: { userId, amount: cents, sourceTransactionId: grant.id },
        });
        const first = await makeJob({
          status: "SUCCEEDED",
          model: RECRAFT_VECTOR_ENDPOINT,
          letteringQuoteCents: cents,
        });
        const layout = await prisma.projectImageAsset.create({
          data: {
            projectId,
            workspaceId,
            jobId: first.id,
            rootId: randomUUID(),
            version: 1,
            model: first.model,
            prompt: first.prompt,
            settings: {},
            hiddenAt: new Date(),
            blobPathname: `projects/${projectId}/${first.id}.png`,
            contentType: "image/png",
            width: 32,
            height: 32,
            bytes: 42,
            checksum: first.id,
          },
        });
        const assetScope = {
          assetId: layout.id,
          projectId,
          workspaceId,
          userId,
        };
        await expect(getAsset(assetScope)).rejects.toMatchObject({
          status: 404,
        });
        await expect(openAssetStream(assetScope)).rejects.toMatchObject({
          status: 404,
        });
        const render = await makeJob({
          kind: "EDIT",
          parentAssetId: layout.id,
          chargedCents: cents,
          settings: { route: "make_realistic" },
          idempotencyKey: `studio-realistic:${first.id}`,
        });
        if (winner === "abandonment") {
          await prisma.projectImageJob.update({
            where: { id: render.id },
            data: {
              status: "PENDING",
              submitLeaseAt: new Date(0),
              submittedAt: null,
              falRequestId: null,
            },
          });
          await sweepStalledSubmissions(new Date(), { projectId });
          expect(
            await prisma.projectImageAsset.findUniqueOrThrow({
              where: { id: layout.id },
            }),
          ).toMatchObject({ hiddenAt: null });
          expect(ensureStudioAssetDriveFileMock).toHaveBeenCalledOnce();
          return;
        }
        const bytes = await sharp({
          create: { width: 32, height: 32, channels: 3, background: "red" },
        })
          .png()
          .toBuffer();
        downloadMediaMock.mockResolvedValue({
          bytes,
          contentType: "image/png",
        });
        const barrier = Promise.withResolvers<void>();
        const reached = Promise.withResolvers<void>();
        if (winner === "failure") {
          putMock.mockImplementationOnce(async () => {
            reached.resolve();
            await barrier.promise;
            return { pathname: `projects/${projectId}/${render.id}.png` };
          });
        } else {
          publishStudioAssetToFilesMock.mockImplementationOnce(async () => {
            reached.resolve();
            await barrier.promise;
          });
        }
        const settling = settleWithMedia(
          scope,
          render.id,
          "https://v3b.fal.media/render.png",
        );
        try {
          await Promise.race([reached.promise, settling]);
          await failImageJob(scope, render.id, "provider_error");
        } finally {
          barrier.resolve();
          await settling;
        }
        const row = await prisma.projectImageJob.findUniqueOrThrow({
          where: { id: render.id },
          include: { asset: true },
        });
        const parent = await prisma.projectImageAsset.findUniqueOrThrow({
          where: { id: layout.id },
        });
        if (winner === "failure") {
          expect(row).toMatchObject({
            status: "FAILED",
            asset: null,
            transactionId: null,
          });
          expect(parent.hiddenAt).toBeNull();
          expect(ensureStudioAssetDriveFileMock).toHaveBeenCalledOnce();
        } else {
          expect(row).toMatchObject({
            status: "SUCCEEDED",
            asset: { parentId: layout.id },
            transactionId: expect.any(String),
          });
          const debit = await scope.networkDb.transaction.findUniqueOrThrow({
            where: { id: row.transactionId! },
          });
          expect(debit.amount).toBe(-cents);
          expect(parent.hiddenAt).not.toBeNull();
          expect(ensureStudioAssetDriveFileMock).not.toHaveBeenCalled();
        }
      },
    );
  },
);
describe.skipIf(!enabled)("Studio credit reservations", () => {
  it.each(["project", "pool"])(
    "admits only one admin when racing for the last %s credits",
    async (bucket) => {
      const adminId = randomUUID();
      const organizationId = randomUUID();
      const orgWorkspace = randomUUID();
      await prisma.user.create({
        data: {
          id: adminId,
          name: "Studio admin",
          email: `${adminId}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      await prisma.organization.create({
        data: {
          id: organizationId,
          name: "Studio organization",
          slug: organizationId,
          workspace: { create: { id: orgWorkspace } },
          members: {
            create: [userId, adminId].map((id) => ({
              userId: id,
              role: "admin",
              seatAssignedAt: new Date(),
            })),
          },
        },
      });
      const makeProject = () =>
        prisma.project.create({
          data: { workspaceId: orgWorkspace, name: randomUUID() },
        });
      const first = await makeProject();
      const second = bucket === "pool" ? await makeProject() : first;
      const amount = convertCreditsToCents(8);
      const grant = await scope.networkDb.transaction.create({
        data: { organizationId, amount },
      });
      await scope.networkDb.creditBucket.create({
        data: {
          organizationId,
          projectId: bucket === "project" ? first.id : null,
          amount,
          sourceTransactionId: grant.id,
        },
      });
      accessMock.mockImplementation(async (input) => ({
        ...input,
        organizationId,
      }));
      submitToQueueMock.mockImplementation(async () => ({
        kind: "queued",
        requestId: randomUUID(),
      }));
      const input = {
        workspaceId: orgWorkspace,
        sessionId: null,
        modelId: "gemini-flash",
        settings: {
          aspectRatio: "1:1",
          resolution: "1K",
          outputFormat: "png",
          seed: null,
        },
        prompt: "A cup of coffee",
        referenceAssetIds: [],
        parentAssetId: null,
      };
      const results = await Promise.allSettled([
        createImageJob({
          ...input,
          projectId: first.id,
          userId,
          idempotencyKey: randomUUID(),
        }),
        otherInstance.createImageJob({
          ...input,
          projectId: second.id,
          userId: adminId,
          idempotencyKey: randomUUID(),
        }),
      ]);
      expect(results).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            status: "fulfilled",
            value: expect.objectContaining({ chargedCents: amount }),
          }),
          expect.objectContaining({
            status: "rejected",
            reason: expect.objectContaining({ status: 422 }),
          }),
        ]),
      );
      expect(submitToQueueMock).toHaveBeenCalledOnce();
      await prisma.projectImageJob.updateMany({
        where: { workspaceId: orgWorkspace },
        data: { status: "FAILED", settledAt: new Date() },
      });
    },
  );

  it.each(["delivery", "retirement"])(
    "keeps the asset and debit together when %s wins during upload",
    async (winner) => {
      const amount = convertCreditsToCents(7);
      const grant = await scope.networkDb.transaction.create({
        data: { userId, amount },
      });
      await scope.networkDb.creditBucket.create({
        data: { userId, amount, sourceTransactionId: grant.id },
      });
      const debits = () =>
        scope.networkDb.transaction.count({
          where: { userId, amount: -amount },
        });
      const before = await debits();
      const job = await makeJob({ chargedCents: amount });
      const gate = pauseSettlement();
      const pause = async () => {
        gate.reached.resolve();
        await gate.resume.promise;
        return { pathname: `projects/${projectId}/${job.id}.png` };
      };
      if (winner === "retirement") putMock.mockImplementationOnce(pause);
      else publishStudioAssetToFilesMock.mockImplementationOnce(pause);
      const settling = otherInstance.settleWithMedia(
        otherScope,
        job.id,
        "https://v3b.fal.media/files/a.png",
      );
      try {
        await Promise.race([
          gate.reached.promise,
          settling.then(() => {
            throw new Error("Settlement ended before upload");
          }),
        ]);
        await prisma.projectImageJob.updateMany({
          where: { id: job.id, status: "QUEUED" },
          data: {
            status: "FAILED",
            settleLeaseOwner: null,
            settleLeaseAt: null,
            idempotencyKey: `retired:cmo-commercial:${job.id}`,
          },
        });
      } finally {
        gate.resume.resolve();
        await settling;
      }
      const final = await prisma.projectImageJob.findUniqueOrThrow({
        where: { id: job.id },
        include: { asset: true },
      });
      if (winner === "retirement") {
        expect(final).toMatchObject({
          status: "FAILED",
          asset: null,
          transactionId: null,
        });
        expect(await debits()).toBe(before);
        expect(publishStudioAssetToFilesMock).not.toHaveBeenCalled();
      } else {
        expect(final.status).toBe("SUCCEEDED");
        expect(final.asset).not.toBeNull();
        expect(await debits()).toBe(before + 1);
      }
    },
  );
});

describe.skipIf(!enabled)("a job closed while it was being sent", () => {
  const close = () =>
    prisma.projectImageJob.updateMany({
      where: { projectId, status: { in: ["PENDING", "SUBMITTING"] } },
      data: { status: "FAILED", settledAt: new Date(), submitLeaseAt: null },
    });
  const create = async (preparePrompt?: () => Promise<string>) => {
    const amount = convertCreditsToCents(8);
    const grant = await scope.networkDb.transaction.create({
      data: { userId, amount },
    });
    await scope.networkDb.creditBucket.create({
      data: { userId, amount, sourceTransactionId: grant.id },
    });
    return createImageJob({
      projectId,
      workspaceId,
      userId,
      sessionId: null,
      modelId: "gemini-flash",
      settings: {
        aspectRatio: "1:1",
        resolution: "1K",
        outputFormat: "png",
        seed: null,
      },
      prompt: "A cup of coffee",
      referenceAssetIds: [],
      parentAssetId: null,
      idempotencyKey: randomUUID(),
      preparePrompt,
    });
  };

  it("buys nothing when it closed during prompt preparation", async () => {
    expectCoreLog("warn", "An image generation failed before it was sent", 1);
    const job = await create(async () => {
      await close();
      return "A prepared cup of coffee";
    });
    expect(job).toMatchObject({ status: "FAILED", falRequestId: null });
    expect(submitToQueueMock).not.toHaveBeenCalled();
  });

  it("stays closed when the provider accepts afterwards", async () => {
    submitToQueueMock.mockImplementationOnce(async () => {
      await close();
      return { kind: "queued", requestId: randomUUID() };
    });
    await expect(create()).resolves.toMatchObject({
      status: "FAILED",
      falRequestId: null,
    });
    expect(submitToQueueMock).toHaveBeenCalledOnce();
  });
});

describe.skipIf(!enabled)("drawing delivery and stale recovery", () => {
  it.each(["sweeper", "delivery"])(
    "charges only when %s wins the job",
    async (winner) => {
      const amount = convertCreditsToCents(1);
      const grant = await scope.networkDb.transaction.create({
        data: { userId, amount },
      });
      await scope.networkDb.creditBucket.create({
        data: { userId, amount, sourceTransactionId: grant.id },
      });
      const debits = () =>
        scope.networkDb.transaction.count({
          where: { userId, amount: -amount },
        });
      const before = await debits();
      accessMock.mockResolvedValue({
        projectId,
        workspaceId,
        userId,
        organizationId: null,
      });
      const input = {
        scope,
        projectId,
        workspaceId,
        userId,
        aspectRatio: "1:1",
        prompt: "Square",
        svg: '<svg width="2" height="2"></svg>',
        idempotencyKey: randomUUID(),
      };
      const uploading = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      putMock.mockImplementationOnce(async (pathname: string) => {
        uploading.resolve();
        await resume.promise;
        return { pathname };
      });
      const render = createDrawnSvgJob(input);
      try {
        await Promise.race([
          uploading.promise,
          render.then(() => {
            throw new Error("Drawing ended before upload");
          }),
        ]);
        const replay = await createDrawnSvgJob(input);
        expect(replay.status).toBe("RUNNING");
        await prisma.projectImageJob.update({
          where: { id: replay.id },
          data: { createdAt: new Date(Date.now() - 600_000) },
        });
        if (winner === "sweeper") await sweepStalledSubmissions();
      } finally {
        resume.resolve();
      }
      const drawn = await render;
      if (winner === "delivery") await sweepStalledSubmissions();
      const final = await prisma.projectImageJob.findUniqueOrThrow({
        where: { id: drawn.id },
        include: { asset: true },
      });
      if (winner === "delivery") {
        expect(final.status).toBe("SUCCEEDED");
        expect(final.asset?.contentType).toBe("image/png");
        expect(await debits()).toBe(before + 1);
      } else {
        expect(final.failureReason).toBe("invalid_vector_image");
        expect(final.asset).toBeNull();
        expect(await debits()).toBe(before);
      }
    },
  );
});

describe.skipIf(!enabled)("a talking video whose edit keeps failing", () => {
  const AVATAR_URL = "https://v3b.fal.media/files/avatar.mp4";
  // 118 characters, quoted at 10 s: 52 credits with captions, 51 without.
  const SCRIPT = "x".repeat(118);
  // The video and voice, the 50-credit B-roll and the 10-credit music.
  const QUOTED = convertCreditsToCents(112);
  const CLIP = convertCreditsToCents(51);

  async function fundedJob(settings: Record<string, unknown> = {}) {
    const grant = await scope.networkDb.transaction.create({
      data: { userId, amount: QUOTED },
    });
    await scope.networkDb.creditBucket.create({
      data: { userId, amount: QUOTED, sourceTransactionId: grant.id },
    });
    fetchQueueStatusMock.mockResolvedValue({ kind: "completed" });
    fetchQueueResultMock.mockResolvedValue({
      kind: "media",
      media: [{ url: AVATAR_URL }],
    });
    downloadMediaMock.mockResolvedValue({
      bytes: new Uint8Array([9]),
      contentType: "video/mp4",
    });
    putMock.mockImplementation(async (pathname: string) => ({ pathname }));
    editTalkingVideoMock.mockRejectedValue(new Error("ffmpeg was killed"));
    return await makeJob({
      kind: "TALKING_VIDEO",
      model: "heygen/avatar-6/turbo/image-to-video",
      prompt: SCRIPT,
      status: "RUNNING",
      chargedCents: QUOTED,
      settings: {
        durationSeconds: 9,
        words: [{ text: "Stop", start: 0.1, end: 0.4 }],
        hookLine: "Stop the scroll",
        broll: true,
        brollRequestId: "fal-broll",
        music: true,
        musicRequestId: "fal-music",
        ...settings,
      },
    });
  }

  /** Moves the edit's first failure past its 30-minute deadline. */
  async function passDeadline(jobId: string) {
    const row = await prisma.projectImageJob.findUniqueOrThrow({
      where: { id: jobId },
    });
    await prisma.projectImageJob.update({
      where: { id: jobId },
      data: {
        settings: {
          ...(row.settings as Record<string, unknown>),
          editFailedAt: new Date(Date.now() - 31 * 60 * 1000).toISOString(),
        },
      },
    });
  }

  async function payerDebits() {
    return await scope.networkDb.transaction.findMany({
      where: { userId, amount: { lt: 0n } },
      select: { id: true, amount: true },
    });
  }

  async function expectShippedOnce(jobId: string, before: Set<string>) {
    const delivered = await prisma.projectImageJob.findUniqueOrThrow({
      where: { id: jobId },
      include: { asset: true },
    });
    expect(delivered).toMatchObject({
      status: "SUCCEEDED",
      chargedCents: CLIP,
      transactionId: expect.any(String),
      settleLeaseOwner: null,
      asset: expect.objectContaining({ width: 0, height: 0 }),
    });
    expect(
      (await payerDebits()).filter((debit) => !before.has(debit.id)),
    ).toEqual([{ id: delivered.transactionId, amount: -CLIP }]);
    expect(await prisma.projectImageAsset.count({ where: { jobId } })).toBe(1);
  }

  const orderings = [
    ["the webhook", "the cron"],
    ["the cron", "the webhook"],
  ] as const;
  type Settler = (typeof orderings)[number][number];

  function settle(
    by: Settler,
    job: Awaited<ReturnType<typeof fundedJob>>,
    other = false,
  ) {
    const network = other ? otherScope : scope;
    return by === "the webhook"
      ? (other ? otherInstance.settleWithMedia : settleWithMedia)(
          network,
          job.id,
          AVATAR_URL,
          undefined,
          job.falRequestId!,
        )
      : (other ? otherInstance.reconcileJob : reconcileJob)(network, job.id);
  }

  async function whilePaused<T>(
    gate: ReturnType<typeof pauseSettlement>,
    pending: Promise<void>,
    race: () => Promise<T>,
  ): Promise<T> {
    try {
      await Promise.race([
        gate.reached.promise,
        pending.then(() => {
          throw new Error("Settlement ended before reaching the gate");
        }),
      ]);
      return await race();
    } finally {
      gate.resume.resolve();
      await pending;
    }
  }

  it("ships the presenter once when a capacity-refused captioned video is oversized", async () => {
    const job = await fundedJob();
    const before = new Set((await payerDebits()).map(({ id }) => id));
    const url = "https://v3b.fal.media/files/captioned.mp4";
    await prisma.projectImageJob.update({
      where: { id: job.id },
      data: {
        pendingMediaUrl: AVATAR_URL,
        settings: {
          refusedMedia: { requestId: job.falRequestId, url },
        },
      },
    });
    const refusal = new MediaRefusedError(
      "video is larger than 134217728 bytes",
    );
    downloadMediaMock
      .mockRejectedValueOnce(refusal)
      .mockRejectedValueOnce(new Error("clip download failed (503)"))
      .mockRejectedValueOnce(refusal);
    expectCoreLog("warn", "Deferred settling an image job");

    await reconcileJob(scope, job.id);

    expect(
      await prisma.projectImageJob.findUniqueOrThrow({ where: { id: job.id } }),
    ).toMatchObject({
      status: "RUNNING",
      resultUnreachableSince: expect.any(Date),
      settleLeaseOwner: null,
      transactionId: null,
      chargedCents: QUOTED,
    });

    await reconcileJob(scope, job.id);
    await reconcileJob(scope, job.id);

    expect(downloadMediaMock.mock.calls.map(([url]) => url)).toEqual([
      url,
      AVATAR_URL,
      url,
      AVATAR_URL,
    ]);
    await expectShippedOnce(job.id, before);
  });

  it.each([true, false])(
    "preserves both delivery and edit clock when refusal writes first = %s",
    async (refusalFirst) => {
      expectCoreLog("warn", "Will retry a talking video's edit", 2);
      const busy = await fundedJob();
      const job = await fundedJob();
      const downloading = pauseSettlement();
      downloadMediaMock.mockImplementationOnce(async () => {
        downloading.reached.resolve();
        await downloading.resume.promise;
        return { bytes: new Uint8Array([9]), contentType: "video/mp4" };
      });
      // The second instance pauses after reading settings, just before writing.
      await whilePaused(
        downloading,
        settle("the webhook", busy, !refusalFirst),
        async () => {
          const writing = {
            ...pauseSettlement(),
            jobId: job.id,
            settingsWrite: true,
          };
          leaseClaimGate = writing;
          const refuse = async () => {
            await expect(
              settle("the webhook", job, !refusalFirst),
            ).rejects.toMatchObject({ status: 503 });
          };
          const edit = () => settle("the webhook", job, refusalFirst);
          await whilePaused(
            writing,
            refusalFirst ? edit() : refuse(),
            refusalFirst ? refuse : edit,
          );
        },
      );
      const row = await prisma.projectImageJob.findUniqueOrThrow({
        where: { id: job.id },
      });
      expect(row.settings).toMatchObject({
        refusedMedia: { requestId: job.falRequestId, url: AVATAR_URL },
        editStartedAt: expect.any(String),
        editFailedAt: expect.any(String),
      });
    },
  );

  it.each(orderings)(
    "retries when %s meets the failure, then %s ships the clip for the presenter and voice only",
    async (first, second) => {
      expectCoreLog("warn", "Will retry a talking video's edit", 2);
      expectCoreLog("warn", "Delivered a talking video without its edit");
      const job = await fundedJob();
      const before = new Set((await payerDebits()).map(({ id }) => id));

      await settle(first, job);
      const waiting = await prisma.projectImageJob.findUniqueOrThrow({
        where: { id: job.id },
        include: { asset: true },
      });
      expect(waiting).toMatchObject({
        status: "RUNNING",
        asset: null,
        transactionId: null,
        chargedCents: QUOTED,
        settleLeaseOwner: null,
      });
      const { editFailedAt } = waiting.settings as { editFailedAt: string };
      expect(editFailedAt).toEqual(expect.any(String));

      // A retry inside the deadline waits again, on the same clock.
      await settle(second, job);
      const retried = await prisma.projectImageJob.findUniqueOrThrow({
        where: { id: job.id },
        include: { asset: true },
      });
      expect(retried).toMatchObject({ status: "RUNNING", asset: null });
      expect(retried.settings).toMatchObject({ editFailedAt });

      await passDeadline(job.id);
      await settle(second, job);

      await expectShippedOnce(job.id, before);
      // Past the deadline the edit never runs again: one that runs the
      // instance out of memory would never reach the give-up (SOKOSUMI-CORE-5Z).
      expect(editTalkingVideoMock).toHaveBeenCalledTimes(2);
    },
  );

  it.each(orderings)(
    "keeps the first edit failure and one debit when %s wins against %s on another instance",
    async (winner, other) => {
      expectCoreLog("warn", "Will retry a talking video's edit", 2);
      expectCoreLog("warn", "Delivered a talking video without its edit");
      const deferred =
        other === "the cron"
          ? expectCoreLog("warn", "Deferred settling an image job")
          : null;
      const job = await fundedJob();
      const before = new Set((await payerDebits()).map(({ id }) => id));
      const readJob = () =>
        prisma.projectImageJob.findUniqueOrThrow({ where: { id: job.id } });
      const claiming = { ...pauseSettlement(), jobId: job.id };
      leaseClaimGate = claiming;
      const firstSettings = await whilePaused(
        claiming,
        settle(other, job, true),
        async () => {
          await settle(winner, job);
          const { settings } = await readJob();
          const { editFailedAt } = readTalkingVideoSettings(settings);
          expect(editFailedAt).toEqual(expect.any(String));
          await vi.waitFor(
            () => expect(Date.now()).toBeGreaterThan(Date.parse(editFailedAt!)),
            { interval: 1 },
          );
          return settings;
        },
      );
      expect((await readJob()).settings).toEqual(firstSettings);

      await passDeadline(job.id);
      const uploading = pauseSettlement();
      putMock.mockImplementationOnce(async (pathname: string) => {
        uploading.reached.resolve();
        await uploading.resume.promise;
        return { pathname };
      });
      await whilePaused(uploading, settle(winner, job), async () => {
        expect((await readJob()).settleLeaseOwner).toEqual(expect.any(String));
        await settle(other, job, true);
        expect(await payerDebits()).toHaveLength(before.size);
      });

      await expectShippedOnce(job.id, before);
      expect(putMock).toHaveBeenCalledTimes(1);
      if (deferred) {
        expect(deferred[0]?.event).toMatchObject({
          operation: "image_job_settle",
          imageJobs: [{ id: job.id, reason: "lease_busy" }],
        });
      }
    },
  );

  it.each(orderings)(
    "records the cut-out attempt before POST when %s wins against %s on another instance",
    async (winner, other) => {
      const refusal = expectCoreLog(
        "warn",
        "Delivered a talking video without its second step",
      );
      expectCoreLog("warn", "Will retry a talking video's edit", 2);
      const job = await fundedJob({
        siteShots: true,
        sitePagePathname: "fixture/site.jpg",
      });
      const settingsAtSubmit: unknown[] = [];
      submitToQueueMock.mockImplementation(async () => {
        const row = await prisma.projectImageJob.findUniqueOrThrow({
          where: { id: job.id },
        });
        settingsAtSubmit.push(row.settings);
        return { kind: "uncertain", message: "response lost" };
      });

      const claiming = { ...pauseSettlement(), jobId: job.id };
      leaseClaimGate = claiming;
      await whilePaused(claiming, settle(other, job, true), () =>
        settle(winner, job),
      );

      expect(submitToQueueMock).toHaveBeenCalledTimes(1);
      expect(settingsAtSubmit).toEqual([
        expect.objectContaining({ secondStepAttempted: true }),
      ]);
      expect(refusal).toHaveLength(1);
    },
  );
});

describe.skipIf(!enabled)("Talking video history", () => {
  it("reads older project videos across a timestamp tie without repeating a page", async () => {
    const createdAt = new Date("2026-10-01T12:00:00.000Z");
    const project = await prisma.project.create({
      data: { workspaceId, name: "Talking video history" },
    });
    try {
      const video = {
        projectId: project.id,
        workspaceId,
        requestedByUserId: userId,
        kind: "TALKING_VIDEO" as const,
        model: "talking-video",
        status: "SUCCEEDED" as const,
        prompt: "Video",
        settings: {},
        createdAt,
      };
      const ids = Array.from({ length: 31 }, () => randomUUID())
        .sort()
        .reverse();
      await prisma.projectImageJob.createMany({
        data: [
          ...ids.map((id) => ({ ...video, id, idempotencyKey: id })),
          { ...video, kind: "GENERATE", idempotencyKey: randomUUID() },
          { ...video, projectId, idempotencyKey: randomUUID() },
        ],
      });
      const app = new OpenAPIHono<EnvVariables>();
      app.use("*", async (c, next) => {
        c.set("requestId", "talking-video-history");
        c.set("authContext", {
          actor: "user",
          authenticationMethod: "session",
          userId,
          organizationId: null,
          role: "user",
        });
        c.set("workspaceContext", {
          userId,
          workspaceId,
          organizationId: null,
        });
        await next();
      });
      const { default: mountTalkingVideos } = await import(
        "@/routes/v1/projects/[id]/image-studio/talking-videos-get"
      );
      mountTalkingVideos(app);
      const path = `/${project.id}/image-studio/talking-videos`;
      const first = await app.request(path);
      expect(first.status).toBe(200);
      const { data } = (await first.json()) as {
        data: { jobs: { id: string }[]; hasMore: boolean };
      };
      expect(data.jobs).toHaveLength(30);
      const params = new URLSearchParams({
        before: createdAt.toISOString(),
        beforeId: ids[29]!,
      });
      const second = await app.request(`${path}?${params}`);
      expect(second.status).toBe(200);
      expect(await second.json()).toMatchObject({
        data: { jobs: [{ id: ids[30] }], hasMore: false },
      });
      expect(data.jobs.map((job) => job.id)).toEqual(ids.slice(0, 30));
      expect(data.hasMore).toBe(true);
      expect((await app.request(`${path}?beforeId=${ids[29]}`)).status).toBe(
        400,
      );
      await prisma.projectImageJob.delete({ where: { id: ids[30]! } });
      const fullLastPage = await app.request(path);
      expect(await fullLastPage.json()).toMatchObject({
        data: { hasMore: false },
      });
    } finally {
      await prisma.project.delete({ where: { id: project.id } });
    }
  });
});

describe.skipIf(!enabled)("Studio ad batches", () => {
  it("returns every finished ad in the batch and excludes other batches and projects", async () => {
    const batchId = randomUUID();
    const campaign = await prisma.project.create({
      data: { workspaceId, name: "Ad batch fixture" },
    });
    const other = await prisma.project.create({
      data: { workspaceId, name: "Another project" },
    });
    async function finishedAd(
      scopeId: string,
      savedBatchId: string,
      createdAt: Date,
    ) {
      const job = await makeJob({
        projectId: scopeId,
        batchId: savedBatchId,
        status: "SUCCEEDED",
      });
      return prisma.projectImageAsset.create({
        data: {
          projectId: scopeId,
          workspaceId,
          jobId: job.id,
          rootId: randomUUID(),
          version: 1,
          model: job.model,
          prompt: job.prompt,
          settings: {},
          blobPathname: `projects/${scopeId}/${job.id}.png`,
          contentType: "image/png",
          width: 1024,
          height: 1024,
          bytes: 42,
          checksum: job.id,
          createdAt,
        },
      });
    }

    try {
      const first = await finishedAd(
        campaign.id,
        batchId,
        new Date("2026-08-01"),
      );
      const last = await finishedAd(
        campaign.id,
        batchId,
        new Date("2026-09-01"),
      );
      await finishedAd(other.id, batchId, new Date());
      await finishedAd(campaign.id, randomUUID(), new Date());
      await makeJob({ projectId: campaign.id, batchId });

      const app = new OpenAPIHono<EnvVariables>();
      app.use("*", async (c, next) => {
        c.set("requestId", "studio-batch");
        c.set("authContext", {
          actor: "user",
          authenticationMethod: "session",
          userId,
          organizationId: null,
          role: "user",
        });
        c.set("workspaceContext", {
          userId,
          workspaceId,
          organizationId: null,
        });
        await next();
      });
      const { default: mountBatchAssets } = await import(
        "@/routes/v1/projects/[id]/image-studio/batch-assets-get"
      );
      mountBatchAssets(app);
      const response = await app.request(
        `/${campaign.id}/image-studio/batches/${batchId}/assets`,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        data: [
          { id: last.id, projectId: campaign.id, batchId },
          { id: first.id, projectId: campaign.id, batchId },
        ],
      });
      expect(accessMock).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: campaign.id,
          userId,
          workspaceId,
        }),
      );
    } finally {
      await prisma.project.deleteMany({
        where: { id: { in: [campaign.id, other.id] } },
      });
    }
  });
});

describe.skipIf(!enabled)("finding 1 — uncertain jobs stay recoverable", () => {
  it("survives many rapid outages, then succeeds when the provider returns", async () => {
    const job = await makeJob();
    fetchQueueStatusMock.mockResolvedValue({
      kind: "unreachable",
      message: "503",
    });
    for (let n = 0; n < 40; n++) await reconcileJob(scope, job.id);

    let row = await prisma.projectImageJob.findUniqueOrThrow({
      where: { id: job.id },
    });
    // Forty failures inside a minute is not a six-hour outage.
    expect(row.status).toBe("QUEUED");

    fetchQueueStatusMock.mockResolvedValue({ kind: "completed" });
    await reconcileJob(scope, job.id);

    row = await prisma.projectImageJob.findUniqueOrThrow({
      where: { id: job.id },
    });
    expect(row.status).toBe("SUCCEEDED");
    expect(downloadMediaMock).toHaveBeenCalledTimes(1);
  });

  it("recovers a job already written off as uncertain", async () => {
    const job = await makeJob({
      status: "SUBMISSION_UNCERTAIN",
      settledAt: new Date(),
      statusUnreachableSince: new Date(Date.now() - 7 * 60 * 60 * 1000),
    });

    // The completion callback the webhook drives.
    await settleWithMedia(scope, job.id, "https://v3b.fal.media/files/a.png");

    const row = await prisma.projectImageJob.findUniqueOrThrow({
      where: { id: job.id },
      include: { asset: true },
    });
    // Previously ignored forever: zero polls, zero downloads, zero assets.
    expect(row.status).toBe("SUCCEEDED");
    expect(row.asset).not.toBeNull();
  });

  it("gives up only after the outage itself has run for six hours", async () => {
    const job = await makeJob({
      statusUnreachableSince: new Date(Date.now() - 7 * 60 * 60 * 1000),
      pollFailures: 2,
    });
    fetchQueueStatusMock.mockResolvedValue({
      kind: "unreachable",
      message: "503",
    });

    await reconcileJob(scope, job.id);

    const row = await prisma.projectImageJob.findUniqueOrThrow({
      where: { id: job.id },
    });
    expect(row.status).toBe("SUBMISSION_UNCERTAIN");
    // Still recoverable, and still honest that it may have been charged.
    expect(row.error).toContain("provider could not be reached");
  });
});

describe.skipIf(!enabled)(
  "finding 2 — the settlement lease is owner-fenced",
  () => {
    it("is not released by an unrelated failed poll mid-settlement", async () => {
      const job = await makeJob();
      let releaseUpload: (() => void) | undefined;
      putMock.mockImplementation(
        () =>
          new Promise((resolve) => {
            releaseUpload = () =>
              resolve({ pathname: `projects/${projectId}/x` });
          }),
      );

      // One settler, held inside the upload.
      const settling = settleWithMedia(
        scope,
        job.id,
        "https://v3b.fal.media/a.png",
      );
      await vi.waitFor(() => expect(putMock).toHaveBeenCalled());

      const held = await prisma.projectImageJob.findUniqueOrThrow({
        where: { id: job.id },
      });
      expect(held.settleLeaseAt).not.toBeNull();

      // Meanwhile a status read fails. It owns no lease.
      fetchQueueStatusMock.mockResolvedValue({
        kind: "unreachable",
        message: "503",
      });
      await reconcileJob(scope, job.id);

      const during = await prisma.projectImageJob.findUniqueOrThrow({
        where: { id: job.id },
      });
      // Used to be null here, which let a second worker download and store the
      // same image concurrently.
      expect(during.settleLeaseAt).not.toBeNull();
      expect(during.settleLeaseOwner).toBe(held.settleLeaseOwner);

      // A second settler is refused while the first still holds it.
      await settleWithMedia(scope, job.id, "https://v3b.fal.media/a.png");
      expect(downloadMediaMock).toHaveBeenCalledTimes(1);

      releaseUpload?.();
      await settling;
    });

    it("lets a later settler through once the lease has expired", async () => {
      const job = await makeJob({
        settleLeaseAt: new Date(Date.now() - 10 * 60 * 1000),
        settleLeaseOwner: "dead-worker",
      });

      await settleWithMedia(scope, job.id, "https://v3b.fal.media/a.png");

      const row = await prisma.projectImageJob.findUniqueOrThrow({
        where: { id: job.id },
      });
      // Crash recovery still works.
      expect(row.status).toBe("SUCCEEDED");
    });
  },
);

describe.skipIf(!enabled)("outage clocks are per dependency", () => {
  it("a healthy status read does not reset a continuing result outage", async () => {
    // Reproduced by an independent review as RESULT_OUTAGE_RESET: every
    // successful status read cleared the single shared clock, so a continuing
    // result failure could be reconciled forever without its elapsed time ever
    // reaching the grace period.
    const startedAt = new Date(Date.now() - 7 * 60 * 60 * 1000);
    const job = await makeJob({ resultUnreachableSince: startedAt });
    fetchQueueStatusMock.mockResolvedValue({ kind: "completed" });
    fetchQueueResultMock.mockResolvedValue({
      kind: "unreachable",
      message: "result fetch failed",
    });

    await reconcileJob(scope, job.id);

    const row = await prisma.projectImageJob.findUniqueOrThrow({
      where: { id: job.id },
    });
    // The status read succeeded, so only its own clock is clear.
    expect(row.statusUnreachableSince).toBeNull();
    // The result outage keeps the seven hours it has actually been failing,
    // and so reaches the grace period.
    expect(row.status).toBe("SUBMISSION_UNCERTAIN");
    expect(row.error).toContain("could not fetch");
  });

  it("a healthy status read does not reset a continuing authorization outage", async () => {
    // AUTH_OUTAGE_RESET in the same review.
    const startedAt = new Date(Date.now() - 7 * 60 * 60 * 1000);
    const job = await makeJob({ authUnreachableSince: startedAt });
    fetchQueueStatusMock.mockResolvedValue({ kind: "in_queue" });

    await reconcileJob(scope, job.id);

    let row = await prisma.projectImageJob.findUniqueOrThrow({
      where: { id: job.id },
    });
    expect(row.authUnreachableSince?.getTime()).toBe(startedAt.getTime());

    // Now the ownership lookup fails again, on its own long-running outage.
    accessMock.mockRejectedValue(new Error("P1001 cannot reach database"));
    await settleWithMedia(scope, job.id, "https://v3b.fal.media/a.png");

    row = await prisma.projectImageJob.findUniqueOrThrow({
      where: { id: job.id },
    });
    expect(row.status).toBe("SUBMISSION_UNCERTAIN");
    expect(row.error).toContain("belongs to");
  });

  it("a newly failing dependency does not inherit another's elapsed time", async () => {
    // SOURCE_SWITCH: a seven-hour authorization outage followed by the *first*
    // failed provider read was announced as a seven-hour provider outage.
    const job = await makeJob({
      authUnreachableSince: new Date(Date.now() - 7 * 60 * 60 * 1000),
    });
    fetchQueueStatusMock.mockResolvedValue({
      kind: "unreachable",
      message: "first provider failure",
    });

    await reconcileJob(scope, job.id);

    const row = await prisma.projectImageJob.findUniqueOrThrow({
      where: { id: job.id },
    });
    // Still live: the provider has been unreachable for seconds, not hours.
    expect(row.status).toBe("QUEUED");
    expect(row.statusUnreachableSince).not.toBeNull();
    expect(row.authUnreachableSince).not.toBeNull();
  });
});

describe.skipIf(!enabled)("bounded recovery sweeps make progress", () => {
  // These assert what a *bounded* batch reaches, so the project must hold only
  // the rows under test — a leftover live job would fill a slot on its own
  // merits and prove nothing either way.
  beforeEach(async () => {
    if (!enabled) return;
    await prisma.projectImageAsset.deleteMany({ where: { projectId } });
    await prisma.projectImageJob.deleteMany({ where: { projectId } });
  });

  it("are not starved by uncertain rows with no provider request id", async () => {
    // PROJECT_STARVATION / CRON_STARVATION: rows with no request id can never
    // be advanced by a provider read, but they sorted first and consumed the
    // whole batch, so the job that could have progressed was never reached.
    const older = new Date(Date.now() - 9 * 60 * 60 * 1000);
    for (let n = 0; n < 3; n++) {
      await prisma.projectImageJob.create({
        data: {
          projectId,
          workspaceId,
          requestedByUserId: userId,
          kind: "GENERATE",
          model: "fal-ai/gemini-3.1-flash-image-preview",
          prompt: "stranded",
          settings: {},
          referenceAssetIds: [],
          idempotencyKey: `no-id-${n}-${Math.random()}`,
          status: "SUBMISSION_UNCERTAIN",
          falRequestId: null,
          submitAttempts: 1,
          createdAt: older,
          updatedAt: older,
        },
      });
    }
    const recoverable = await makeJob(quiet());
    fetchQueueStatusMock.mockResolvedValue({ kind: "completed" });

    await reconcileProjectJobs(scope, projectId);

    expect(fetchQueueStatusMock).toHaveBeenCalled();
    const row = await prisma.projectImageJob.findUniqueOrThrow({
      where: { id: recoverable.id },
    });
    expect(row.status).toBe("SUCCEEDED");

    // The stranded rows are still there, still fenced against resubmission.
    const stranded = await prisma.projectImageJob.findMany({
      where: { projectId, falRequestId: null },
    });
    expect(stranded).toHaveLength(3);
    for (const job of stranded) expect(job.submitAttempts).toBe(1);
  });

  it("reaches a recoverable job through the cron sweep too", async () => {
    const old = new Date(Date.now() - 9 * 60 * 60 * 1000);
    const recoverable = await makeJob();
    await prisma.projectImageJob.update({
      where: { id: recoverable.id },
      data: { updatedAt: old },
    });
    fetchQueueStatusMock.mockResolvedValue({ kind: "completed" });

    expect(
      await reconcileStaleJobs({
        scope,
        olderThanMs: 60_000,
        limit: 3,
        shouldContinue: () => true,
      }),
    ).toMatchObject({ reconciled: 1, recovered: 0 });

    const row = await prisma.projectImageJob.findUniqueOrThrow({
      where: { id: recoverable.id },
    });
    expect(row.status).toBe("SUCCEEDED");
  });
});

describe.skipIf(!enabled)(
  "a studio read sweeps only its own Project's stalled submissions",
  () => {
    it("leaves another workspace's job for the cron sweep", async () => {
      const otherUserId = randomUUID();
      const otherWorkspaceId = randomUUID();
      await prisma.user.create({
        data: {
          id: otherUserId,
          name: "Other workspace fixture",
          email: `${otherUserId}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
          workspace: { create: { id: otherWorkspaceId } },
        },
      });
      const otherProject = await prisma.project.create({
        data: { workspaceId: otherWorkspaceId, name: "Other workspace" },
      });
      const stalled = {
        status: "SUBMITTING" as const,
        falRequestId: null,
        submitLeaseAt: new Date(Date.now() - 10 * 60 * 1000),
      };
      const own = await makeJob(stalled);
      const ownLater = await makeJob(stalled);
      const other = await makeJob({
        ...stalled,
        projectId: otherProject.id,
        workspaceId: otherWorkspaceId,
        requestedByUserId: otherUserId,
      });
      const statusOf = async (id: string) =>
        (
          await prisma.projectImageJob.findUniqueOrThrow({
            where: { id },
            select: { status: true },
          })
        ).status;
      try {
        // The bot's get_image / get_video read.
        await reconcileProjectJobs(scope, projectId);
        expect(await statusOf(own.id)).toBe("SUBMISSION_UNCERTAIN");
        expect(await statusOf(other.id)).toBe("SUBMITTING");

        // The studio page read, through its route.
        await prisma.projectImageJob.update({
          where: { id: ownLater.id },
          data: stalled,
        });
        const app = new OpenAPIHono<EnvVariables>();
        app.use("*", async (c, next) => {
          c.set("requestId", "studio-read-scope");
          c.set("authContext", {
            actor: "user",
            authenticationMethod: "session",
            userId,
            organizationId: null,
            role: "user",
          });
          c.set("workspaceContext", {
            userId,
            workspaceId,
            organizationId: null,
          });
          await next();
        });
        const { default: mountStudioGet } = await import(
          "@/routes/v1/projects/[id]/image-studio/get"
        );
        mountStudioGet(app);
        const response = await app.request(`/${projectId}/image-studio`);
        expect(response.status).toBe(200);
        expect(await statusOf(ownLater.id)).toBe("SUBMISSION_UNCERTAIN");
        expect(await statusOf(other.id)).toBe("SUBMITTING");

        // Only the maintenance cron sweeps every Project.
        await reconcileStaleJobs({
          scope,
          olderThanMs: 60 * 60 * 1000,
          limit: 10,
          shouldContinue: () => true,
        });
        expect(await statusOf(other.id)).toBe("SUBMISSION_UNCERTAIN");
      } finally {
        await prisma.projectImageJob.deleteMany({
          where: { projectId: otherProject.id },
        });
        await prisma.project.delete({ where: { id: otherProject.id } });
      }
    });
  },
);

describe.skipIf(!enabled)("a delivery that cannot settle", () => {
  beforeEach(async () => {
    if (!enabled) return;
    await prisma.projectImageAsset.deleteMany({ where: { projectId } });
    await prisma.projectImageJob.deleteMany({ where: { projectId } });
    fetchQueueStatusMock.mockResolvedValue({ kind: "completed" });
  });

  it("fails a job whose media Core refuses, and charges nothing", async () => {
    // Production, December 2026: three jobs whose file fal served with HTTP
    // 200 stayed live for days, and every 3 s page poll redid their status
    // read, result read and download, one after another.
    expectCoreLog("warn", "Failed an image job whose media Core refuses");
    const debits = () =>
      scope.networkDb.transaction.count({ where: { userId } });
    const before = await debits();
    const job = await makeJob({
      chargedCents: convertCreditsToCents(1),
      ...quiet(),
    });
    downloadMediaMock.mockRejectedValue(
      new MediaRefusedError("image is larger than 25165824 bytes", 30_000_000),
    );

    await reconcileProjectJobs(scope, projectId);
    await reconcileProjectJobs(scope, projectId);

    const row = await prisma.projectImageJob.findUniqueOrThrow({
      where: { id: job.id },
      include: { asset: true },
    });
    expect(row.status).toBe("FAILED");
    expect(row.failureReason).toBe("storage_unavailable");
    expect(row.asset).toBeNull();
    expect(downloadMediaMock).toHaveBeenCalledTimes(1);
    expect(putMock).not.toHaveBeenCalled();
    expect(await debits()).toBe(before);
  });

  it("puts a make_realistic render's paid layout back when its file is refused", async () => {
    expectCoreLog("warn", "Failed an image job whose media Core refuses");
    const first = await makeJob({
      status: "SUCCEEDED",
      model: RECRAFT_VECTOR_ENDPOINT,
    });
    const layout = await prisma.projectImageAsset.create({
      data: {
        projectId,
        workspaceId,
        jobId: first.id,
        rootId: randomUUID(),
        version: 1,
        model: first.model,
        prompt: first.prompt,
        settings: {},
        hiddenAt: new Date(),
        blobPathname: `projects/${projectId}/${first.id}.png`,
        contentType: "image/png",
        width: 32,
        height: 32,
        bytes: 42,
        checksum: first.id,
      },
    });
    const render = await makeJob({
      kind: "EDIT",
      parentAssetId: layout.id,
      settings: { route: "make_realistic" },
      idempotencyKey: `studio-realistic:${first.id}`,
    });
    downloadMediaMock.mockRejectedValue(
      new MediaRefusedError("image is larger than 25165824 bytes", 30_000_000),
    );

    await reconcileJob(scope, render.id);

    expect(
      (
        await prisma.projectImageJob.findUniqueOrThrow({
          where: { id: render.id },
        })
      ).status,
    ).toBe("FAILED");
    expect(
      (
        await prisma.projectImageAsset.findUniqueOrThrow({
          where: { id: layout.id },
        })
      ).hiddenAt,
    ).toBeNull();
  });

  it("does not fail a job another settler took over meanwhile", async () => {
    const job = await makeJob();
    downloadMediaMock.mockImplementation(async () => {
      // This settler's lease ran out and a webhook took the job over.
      await prisma.projectImageJob.update({
        where: { id: job.id },
        data: { settleLeaseOwner: "webhook", settleLeaseAt: new Date() },
      });
      throw new MediaRefusedError("image is larger than 25165824 bytes");
    });

    await reconcileJob(scope, job.id);

    const row = await prisma.projectImageJob.findUniqueOrThrow({
      where: { id: job.id },
    });
    expect(row.status).toBe("QUEUED");
    expect(row.settleLeaseOwner).toBe("webhook");
  });

  it("keeps a job live when its download did not get through", async () => {
    expectCoreLog("warn", "Deferred settling an image job");
    downloadMediaMock.mockRejectedValue(
      new Error("image download failed (503)"),
    );
    const job = await makeJob(quiet());

    await reconcileProjectJobs(scope, projectId);

    const row = await prisma.projectImageJob.findUniqueOrThrow({
      where: { id: job.id },
    });
    expect(row.status).toBe("QUEUED");
    expect(row.resultUnreachableSince).not.toBeNull();
  });

  it("leaves a job whose last read failed to the sweep until its retry is due", async () => {
    const failed = await makeJob({
      resultUnreachableSince: new Date(Date.now() - 60 * 60 * 1000),
      polledAt: new Date(),
      ...quiet(),
    });

    await reconcileProjectJobs(scope, projectId);
    expect(fetchQueueStatusMock).not.toHaveBeenCalled();

    await prisma.projectImageJob.update({
      where: { id: failed.id },
      data: { polledAt: new Date(Date.now() - 6 * 60 * 1000), ...quiet() },
    });
    await reconcileProjectJobs(scope, projectId);
    expect(fetchQueueStatusMock).toHaveBeenCalledTimes(1);
    expect(
      (
        await prisma.projectImageJob.findUniqueOrThrow({
          where: { id: failed.id },
        })
      ).status,
    ).toBe("SUCCEEDED");
  });

  it("reads a quiet healthy job once per interval, not on every poll", async () => {
    fetchQueueStatusMock.mockResolvedValue({ kind: "in_progress" });
    const job = await makeJob({ polledAt: new Date(), ...quiet() });

    await reconcileProjectJobs(scope, projectId);
    await reconcileProjectJobs(scope, projectId);

    // The first read wrote `polledAt`, which made the job recent again.
    expect(fetchQueueStatusMock).toHaveBeenCalledTimes(1);
    expect(
      (
        await prisma.projectImageJob.findUniqueOrThrow({
          where: { id: job.id },
        })
      ).status,
    ).toBe("RUNNING");
  });
});

describe.skipIf(!enabled)("jobs finishing in the same poll", () => {
  beforeEach(async () => {
    if (!enabled) return;
    await prisma.projectImageAsset.deleteMany({ where: { projectId } });
    await prisma.projectImageJob.deleteMany({ where: { projectId } });
  });

  it("settles every one, though the instance stores one image at a time", async () => {
    // Reconciling whole jobs side by side let siblings meet in the single media
    // slot (IMAGE_STUDIO_SETTLEMENTS_PER_INSTANCE), and the loser was refused
    // until a later poll. Only the status reads may overlap.
    fetchQueueStatusMock.mockResolvedValue({ kind: "completed" });
    const first = await makeJob(quiet());
    const second = await makeJob(quiet());

    await reconcileProjectJobs(scope, projectId);

    const rows = await prisma.projectImageJob.findMany({
      where: { id: { in: [first.id, second.id] } },
      include: { asset: true },
    });
    expect(rows.map((row) => row.status)).toEqual(["SUCCEEDED", "SUCCEEDED"]);
    expect(rows.every((row) => row.asset !== null)).toBe(true);
    expect(fetchQueueStatusMock).toHaveBeenCalledTimes(2);
  });
});

describe.skipIf(!enabled)("a poll of a generating job", () => {
  beforeEach(async () => {
    if (!enabled) return;
    await prisma.projectImageAsset.deleteMany({ where: { projectId } });
    await prisma.projectImageJob.deleteMany({ where: { projectId } });
    fetchQueueStatusMock.mockResolvedValue({ kind: "completed" });
  });

  it("answers a recently written job from its stored status, without asking the provider", async () => {
    // Just inside the interval: the webhook or the sync sweep still owns it.
    const job = await makeJob({
      status: "RUNNING",
      updatedAt: new Date(Date.now() - quietMs + 5_000),
    });

    await reconcileProjectJobs(scope, projectId);

    expect(fetchQueueStatusMock).not.toHaveBeenCalled();
    expect(fetchQueueResultMock).not.toHaveBeenCalled();
    const row = await prisma.projectImageJob.findUniqueOrThrow({
      where: { id: job.id },
      include: { asset: true },
    });
    expect(row.status).toBe("RUNNING");
    expect(row.asset).toBeNull();
  });

  it("asks the provider for a job quiet past the interval, and settles it once", async () => {
    // A webhook that never arrived: the poll is the backstop.
    const debits = () =>
      scope.networkDb.transaction.count({ where: { userId } });
    const before = await debits();
    const job = await makeJob({
      status: "RUNNING",
      chargedCents: convertCreditsToCents(1),
      ...quiet(),
    });

    await reconcileProjectJobs(scope, projectId);
    await reconcileProjectJobs(scope, projectId);

    expect(fetchQueueStatusMock).toHaveBeenCalledTimes(1);
    const row = await prisma.projectImageJob.findUniqueOrThrow({
      where: { id: job.id },
      include: { asset: true },
    });
    expect(row.status).toBe("SUCCEEDED");
    expect(row.asset).not.toBeNull();
    expect(await debits()).toBe(before + 1);
  });
});
