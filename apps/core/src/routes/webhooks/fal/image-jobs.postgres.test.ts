import crypto, { randomUUID } from "node:crypto";
import { createPrismaClient } from "@sokosumi/database/client";
import { convertCreditsToCents } from "@sokosumi/utils";
import { Hono } from "hono";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

/**
 * fal's completion callback against a real PostgreSQL database: the signed
 * delivery in, the job's rows out. A failed job takes nothing, a finished one
 * is charged its quote once, and the charge is a Mainnet one on either layout,
 * because the handler names Mainnet (Image Studio is Mainnet only).
 *
 * The expected rows were recorded from `origin/main` at `170ba780a`, before
 * the handler named the Network, by running this file against that tree.
 *
 * Only fal's key endpoint, fal's queue reads, the media download, Blob and the
 * copy into Files are stubbed by default. The video concurrency test also
 * stubs presenter review because its three-byte fixture has no real frames.
 */

const {
  downloadMediaMock,
  putMock,
  fetchQueueStatusMock,
  fetchQueueResultMock,
} = vi.hoisted(() => ({
  downloadMediaMock: vi.fn(),
  putMock: vi.fn(),
  fetchQueueStatusMock: vi.fn(),
  fetchQueueResultMock: vi.fn(),
}));

const url = process.env.DATABASE_URL;
const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  url?.startsWith("postgres");

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      FAL_KEY: "k",
      BLOB_READ_WRITE_TOKEN: "shared-public-store-token",
      IMAGE_STUDIO_BLOB_READ_WRITE_TOKEN: "studio-private-store-token",
    }),
    getBetterAuthPublicBaseUrl: () => null,
  };
});
vi.mock("@/services/image-studio-drive.service", () => ({
  publishStudioAssetToFiles: vi.fn(),
}));
vi.mock("@vercel/blob", () => ({ put: putMock }));
vi.mock("@/lib/image-studio/fal-client", async () => ({
  ...(await vi.importActual<typeof import("@/lib/image-studio/fal-client")>(
    "@/lib/image-studio/fal-client",
  )),
  downloadMedia: downloadMediaMock,
  fetchQueueStatus: fetchQueueStatusMock,
  fetchQueueResult: fetchQueueResultMock,
}));

import { LIMITS } from "@/config/constants";
import { errorHandler } from "@/helpers/error-handler";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { resetJwksCacheForTests } from "@/lib/image-studio/fal-webhook";
import * as talkingVideoEdit from "@/lib/image-studio/talking-video-edit";
import falImageJobs from "@/routes/webhooks/fal/image-jobs";
import { reconcileStaleJobs } from "@/services/image-studio-jobs.service";
import { expectCoreLog } from "@/test/core-log";
import { pngBytes } from "@/test/image-bytes";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";

const JWKS_URL = "https://rest.fal.ai/.well-known/jwks.json";
const QUOTE = convertCreditsToCents(8);
const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
const webhook = new Hono()
  .onError(errorHandler)
  .route("/webhooks", falImageJobs);

/** A client on one Network's schema, for the fixture's credits and the reads. */
const mainnet =
  enabled && url
    ? createPrismaClient(url, {
        schema: testSchemaNames().DATABASE_SCHEMA_MAINNET,
      })
    : null;
const preprod =
  enabled && url && onSplitLayout
    ? createPrismaClient(url, {
        schema: testSchemaNames().DATABASE_SCHEMA_PREPROD,
      })
    : null;

let userId: string;
let workspaceId: string;
let projectId: string;

beforeAll(async () => {
  if (!enabled || !mainnet) return;
  userId = randomUUID();
  workspaceId = randomUUID();
  await prisma.user.create({
    data: {
      id: userId,
      name: "fal callback fixture",
      email: `${userId}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      workspace: { create: { id: workspaceId } },
    },
  });
  projectId = (
    await prisma.project.create({
      data: { workspaceId, name: "fal callback fixture" },
    })
  ).id;
  const grant = await mainnet.transaction.create({
    data: { userId, amount: convertCreditsToCents(100) },
  });
  await mainnet.creditBucket.create({
    data: { userId, amount: grant.amount, sourceTransactionId: grant.id },
  });
}, 30_000);

afterAll(async () => {
  if (!enabled || !mainnet) return;
  // Lets teardown work when setup stopped before the project or user existed
  // (the client rejects an undefined filter: `strictUndefinedChecks`).
  if (projectId) {
    await prisma.projectImageAsset.deleteMany({ where: { projectId } });
    await prisma.projectImageJob.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
  }
  if (userId) {
    await mainnet.creditConsumption.deleteMany({
      where: { transaction: { userId } },
    });
    await mainnet.creditBucket.deleteMany({ where: { userId } });
    await mainnet.transaction.deleteMany({ where: { userId } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  }
  await mainnet.$disconnect();
  await preprod?.$disconnect();
}, 30_000);

beforeEach(() => {
  resetJwksCacheForTests();
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (String(input) !== JWKS_URL) return realFetch(input, init);
    const { x } = publicKey.export({ format: "jwk" });
    return Response.json({ keys: [{ kty: "OKP", crv: "Ed25519", x }] });
  });
  downloadMediaMock.mockResolvedValue({
    bytes: pngBytes(1024, 1024),
    contentType: "image/png",
  });
  putMock.mockResolvedValue({ pathname: `projects/${projectId}/x` });
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function makeJob(kind: "GENERATE" | "TALKING_VIDEO" = "GENERATE") {
  return await prisma.projectImageJob.create({
    data: {
      projectId,
      workspaceId,
      requestedByUserId: userId,
      kind,
      model: "fal-ai/gemini-3.1-flash-image-preview",
      prompt: "a cup",
      settings: kind === "TALKING_VIDEO" ? { durationSeconds: 20 } : {},
      pendingMediaUrl:
        kind === "TALKING_VIDEO"
          ? "https://v3b.fal.media/files/source.mp4"
          : null,
      referenceAssetIds: [],
      idempotencyKey: randomUUID(),
      status: "QUEUED",
      falRequestId: `fal-${randomUUID()}`,
      submitAttempts: 1,
      submittedAt: new Date(),
      chargedCents: QUOTE,
    },
  });
}

/** A delivery as fal signs it: request id, user id, time, body hash. */
async function deliver(body: unknown, sign = true) {
  const raw = JSON.stringify(body);
  const requestId = (body as { request_id: string }).request_id;
  const falUserId = "fal-user";
  const timestamp = String(Math.floor(Date.now() / 1000));
  const hash = crypto.createHash("sha256").update(raw).digest("hex");
  const message = [requestId, falUserId, timestamp, hash].join("\n");
  const signature = sign
    ? crypto.sign(null, Buffer.from(message), privateKey).toString("hex")
    : "00".repeat(64);
  return await webhook.request("/webhooks/fal/image-jobs", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-fal-webhook-request-id": requestId,
      "x-fal-webhook-user-id": falUserId,
      "x-fal-webhook-timestamp": timestamp,
      "x-fal-webhook-signature": signature,
    },
    body: raw,
  });
}

/** The job's rows that money and the answer depend on, ids replaced by roles. */
async function rows(jobId: string) {
  const job = await prisma.projectImageJob.findUniqueOrThrow({
    where: { id: jobId },
  });
  const assets = await prisma.projectImageAsset.findMany({
    where: { jobId },
    select: { version: true, contentType: true, width: true, height: true },
  });
  const spends = await mainnet!.transaction.findMany({
    where: { userId, amount: { lt: 0n } },
    select: {
      id: true,
      amount: true,
      userId: true,
      organizationId: true,
      creditConsumptions: { select: { amount: true } },
    },
  });
  return {
    job: {
      status: job.status,
      failureReason: job.failureReason,
      error: job.error,
      chargedCents: job.chargedCents,
      charged: spends.some((spend) => spend.id === job.transactionId),
      settled: job.settledAt !== null,
    },
    assets,
    spends: spends.map(({ id: _id, userId: owner, ...spend }) => ({
      ...spend,
      user: owner === userId ? "requester" : owner,
    })),
  };
}

describe.skipIf(!enabled)("fal's callback on PostgreSQL", () => {
  afterEach(async () => {
    // Each test reads the requester's spends from none.
    await mainnet!.creditConsumption.deleteMany({
      where: { transaction: { userId, amount: { lt: 0n } } },
    });
    await mainnet!.transaction.deleteMany({
      where: { userId, amount: { lt: 0n } },
    });
  });

  it("takes nothing for a job fal reports as failed", async () => {
    expectCoreLog("warn", "The image provider failed a generation");
    const job = await makeJob();

    const response = await deliver({
      request_id: job.falRequestId,
      status: "ERROR",
      error: "Unexpected status code: 422",
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(await rows(job.id)).toEqual({
      job: {
        status: "FAILED",
        failureReason: "provider_error",
        error: "The image provider could not finish this image.",
        chargedCents: QUOTE,
        charged: false,
        settled: true,
      },
      assets: [],
      spends: [],
    });
  });

  it("charges a finished job its quote once, on Mainnet only", async () => {
    const job = await makeJob();
    const body = {
      request_id: job.falRequestId,
      status: "OK",
      payload: {
        images: [
          {
            url: "https://v3b.fal.media/files/a.png",
            width: 1024,
            height: 1024,
          },
        ],
      },
    };

    const response = await deliver(body);
    // fal retries a delivery; the second one changes nothing.
    const retry = await deliver(body);

    expect([response.status, retry.status]).toEqual([200, 200]);
    expect(await response.json()).toEqual({ ok: true });
    expect(await rows(job.id)).toEqual({
      job: {
        status: "SUCCEEDED",
        failureReason: null,
        error: null,
        chargedCents: QUOTE,
        charged: true,
        settled: true,
      },
      assets: [
        { version: 1, contentType: "image/png", width: 1024, height: 1024 },
      ],
      spends: [
        {
          amount: -QUOTE,
          user: "requester",
          organizationId: null,
          creditConsumptions: [{ amount: QUOTE }],
        },
      ],
    });
    // On the split layout Preprod has its own ledger, and it stays empty.
    if (preprod) {
      expect(await preprod.transaction.count({ where: { userId } })).toBe(0);
      expect(
        await preprod.creditConsumption.count({
          where: { transaction: { userId } },
        }),
      ).toBe(0);
    }
  });

  it("retries a concurrent video delivery without taking a second settlement slot or debit", async () => {
    const review = vi
      .spyOn(talkingVideoEdit, "reviewPresenterFallback")
      .mockResolvedValue(undefined);
    const first = await makeJob("TALKING_VIDEO");
    const second = await makeJob("TALKING_VIDEO");
    const firstUrl = "https://v3b.fal.media/files/first.mp4";
    const secondUrl = "https://v3b.fal.media/files/second.mp4";
    const firstBody = {
      request_id: first.falRequestId,
      status: "OK",
      payload: { video: { url: firstUrl } },
    };
    const secondBody = {
      request_id: second.falRequestId,
      status: "OK",
      payload: { video: { url: secondUrl } },
    };
    const bytes = {
      bytes: new Uint8Array([0, 1, 2]),
      contentType: "video/mp4",
    };
    const downloading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    downloadMediaMock.mockImplementation(async (url: string) => {
      if (url === firstUrl) {
        downloading.resolve();
        await release.promise;
      }
      return bytes;
    });

    const image = await makeJob();
    const imageBody = {
      request_id: image.falRequestId,
      status: "OK",
      payload: { images: [{ url: "https://v3b.fal.media/files/a.png" }] },
    };
    const firstDelivery = deliver(firstBody);
    try {
      await Promise.race([downloading.promise, firstDelivery]);
      expect((await deliver(firstBody)).status).toBe(200);
      expect((await deliver(imageBody)).status).toBe(503);
      const busy = await deliver(secondBody);
      expect(busy.status).toBe(503);
      expect(busy.headers.has("Retry-After")).toBe(true);
      expect(downloadMediaMock).toHaveBeenCalledTimes(1);
      expect(await rows(second.id)).toMatchObject({
        job: { status: "QUEUED", settled: false },
        assets: [],
        spends: [],
      });
    } finally {
      release.resolve();
      await firstDelivery;
    }

    expect((await firstDelivery).status).toBe(200);
    expect((await deliver(secondBody)).status).toBe(200);
    expect((await deliver(secondBody)).status).toBe(200);
    for (const job of [first, second]) {
      expect(await rows(job.id)).toMatchObject({
        job: { status: "SUCCEEDED", chargedCents: QUOTE, charged: true },
        assets: [{ contentType: "video/mp4" }],
        spends: [
          { amount: -QUOTE, creditConsumptions: [{ amount: QUOTE }] },
          { amount: -QUOTE, creditConsumptions: [{ amount: QUOTE }] },
        ],
      });
    }
    expect(downloadMediaMock).toHaveBeenCalledTimes(2);
    expect(review).toHaveBeenCalledTimes(2);
    downloadMediaMock.mockResolvedValue({
      bytes: pngBytes(1024, 1024),
      contentType: "image/png",
    });
    expect((await deliver(imageBody)).status).toBe(200);
    expect((await rows(image.id)).job.charged).toBe(true);
  });

  it("settles a burst of image callbacks and the sync sweep a few at a time, each job once", async () => {
    const slots = LIMITS.IMAGE_STUDIO_SETTLEMENTS_PER_INSTANCE;
    const delivered = await Promise.all(
      Array.from({ length: slots + 2 }, () => makeJob()),
    );
    // Only the sync sweep learns of this one.
    const swept = await makeJob();
    const jobs = [...delivered, swept];
    const bodyFor = (job: { falRequestId: string | null }) => ({
      request_id: job.falRequestId,
      status: "OK",
      payload: {
        images: [
          { url: `https://v3b.fal.media/files/${job.falRequestId}.png` },
        ],
      },
    });
    fetchQueueStatusMock.mockResolvedValue({ kind: "completed" });
    fetchQueueResultMock.mockImplementation(
      async ({ requestId }: { requestId: string }) => ({
        kind: "media",
        media: [{ url: `https://v3b.fal.media/files/${requestId}.png` }],
      }),
    );
    const release = Promise.withResolvers<void>();
    let downloading = 0;
    let mostAtOnce = 0;
    downloadMediaMock.mockImplementation(async () => {
      downloading += 1;
      mostAtOnce = Math.max(mostAtOnce, downloading);
      await release.promise;
      downloading -= 1;
      return { bytes: pngBytes(1024, 1024), contentType: "image/png" };
    });

    const answered: number[] = [];
    const burst = delivered.map((job) =>
      deliver(bodyFor(job)).then((response) => {
        answered.push(response.status);
        return response;
      }),
    );
    let sweep: ReturnType<typeof reconcileStaleJobs> | undefined;
    try {
      await vi.waitFor(() =>
        expect(downloading + answered.length).toBe(delivered.length),
      );
      expect(downloading).toBe(slots);
      expect(answered).toEqual([503, 503]);

      // The sync sweep on the same instance finds every slot taken, so it
      // downloads nothing and leaves each job live for its next pass: the
      // jobs settling here are deferred, the others refused.
      const deferred = expectCoreLog(
        "warn",
        "Deferred settling an image job",
        slots,
      );
      const refused = expectCoreLog(
        "warn",
        "Could not reconcile a stale image job",
        jobs.length - slots,
      );
      sweep = reconcileStaleJobs({
        scope: createNetworkScope("mainnet"),
        olderThanMs: 0,
        limit: 50,
        shouldContinue: () => true,
      });
      await sweep;
      expect(deferred).toHaveLength(slots);
      expect(refused).toHaveLength(jobs.length - slots);
      expect(mostAtOnce).toBe(slots);
    } finally {
      release.resolve();
      await Promise.all(burst);
      await sweep;
    }

    // fal retries the refused deliveries, the next sweep settles the job only
    // it knows about, and a late retry of every delivery changes nothing.
    for (const job of delivered) {
      expect((await deliver(bodyFor(job))).status).toBe(200);
    }
    await reconcileStaleJobs({
      scope: createNetworkScope("mainnet"),
      olderThanMs: 0,
      limit: 50,
      shouldContinue: () => true,
    });
    for (const job of delivered) {
      expect((await deliver(bodyFor(job))).status).toBe(200);
    }

    expect(mostAtOnce).toBe(slots);
    expect(downloadMediaMock).toHaveBeenCalledTimes(jobs.length);
    for (const job of jobs) {
      expect(await rows(job.id)).toMatchObject({
        job: { status: "SUCCEEDED", chargedCents: QUOTE, charged: true },
        assets: [{ version: 1, contentType: "image/png" }],
      });
    }
    const { spends } = await rows(swept.id);
    expect(spends).toHaveLength(jobs.length);
    for (const spend of spends) {
      expect(spend).toMatchObject({
        amount: -QUOTE,
        creditConsumptions: [{ amount: QUOTE }],
      });
    }
  });

  it("settles a refused delivery from the job once fal no longer has it", async () => {
    const slots = LIMITS.IMAGE_STUDIO_SETTLEMENTS_PER_INSTANCE;
    // Older and still waiting on fal: it must not keep the refused job out of
    // a one-job sweep before it reaches the stale threshold.
    const waiting = await makeJob();
    await prisma.projectImageJob.update({
      where: { id: waiting.id },
      data: { updatedAt: new Date(Date.now() - 30_000) },
    });
    const busy = await Promise.all(
      Array.from({ length: slots }, () => makeJob()),
    );
    const refused = await makeJob();
    const bodyFor = (job: { falRequestId: string | null }) => ({
      request_id: job.falRequestId,
      status: "OK",
      payload: {
        images: [
          {
            url: `https://v3b.fal.media/files/${job.falRequestId}.png`,
            width: 1024,
            height: 1024,
          },
        ],
      },
    });
    const release = Promise.withResolvers<void>();
    let downloading = 0;
    downloadMediaMock.mockImplementation(async (url: string) => {
      if (!url.includes(refused.falRequestId!)) {
        downloading += 1;
        await release.promise;
      }
      return { bytes: pngBytes(1024, 1024), contentType: "image/png" };
    });

    const settling = busy.map((job) => deliver(bodyFor(job)));
    try {
      await vi.waitFor(() => expect(downloading).toBe(slots));
      expect((await deliver(bodyFor(refused))).status).toBe(503);
    } finally {
      release.resolve();
      await Promise.all(settling);
    }
    const kept = await prisma.projectImageJob.findUniqueOrThrow({
      where: { id: refused.id },
    });
    expect(kept.status).toBe("QUEUED");
    expect(kept.settings).toMatchObject({
      refusedMedia: {
        requestId: refused.falRequestId,
        url: `https://v3b.fal.media/files/${refused.falRequestId}.png`,
      },
    });

    // fal's retries ran out and its queue no longer has the request.
    fetchQueueStatusMock.mockResolvedValue({ kind: "not_found" });
    fetchQueueResultMock.mockResolvedValue({ kind: "pending" });
    await reconcileStaleJobs({
      scope: createNetworkScope("mainnet"),
      olderThanMs: 60_000,
      limit: 1,
      shouldContinue: () => true,
    });

    expect(fetchQueueStatusMock).not.toHaveBeenCalled();
    expect(
      (
        await prisma.projectImageJob.findUniqueOrThrow({
          where: { id: waiting.id },
        })
      ).status,
    ).toBe("QUEUED");
    expect(await rows(refused.id)).toMatchObject({
      job: { status: "SUCCEEDED", chargedCents: QUOTE, charged: true },
      assets: [
        { version: 1, contentType: "image/png", width: 1024, height: 1024 },
      ],
    });
    const { spends } = await rows(refused.id);
    expect(spends).toHaveLength(slots + 1);
    expect(downloadMediaMock).toHaveBeenCalledTimes(slots + 1);
  });

  it.each(["before", "during"])(
    "keeps a completed delivery saved %s the cancellation check",
    async (when) => {
      const job = await makeJob();
      const settings = {
        refusedMedia: {
          requestId: job.falRequestId,
          url: "https://v3b.fal.media/files/kept.png",
        },
      };
      await prisma.projectImageJob.update({
        where: { id: job.id },
        data: {
          cancelRequestedAt: new Date(),
          settings: when === "before" ? settings : {},
        },
      });
      fetchQueueStatusMock.mockImplementation(async () => {
        await prisma.projectImageJob.update({
          where: { id: job.id },
          data: { settings },
        });
        return { kind: "not_found" };
      });
      await reconcileStaleJobs({
        scope: createNetworkScope("mainnet"),
        olderThanMs: 60_000,
        limit: 50,
        shouldContinue: () => true,
      });
      expect(fetchQueueStatusMock).toHaveBeenCalledTimes(
        when === "before" ? 0 : 1,
      );
      const result = await rows(job.id);
      expect(result.job.status).toBe("SUCCEEDED");
      expect(result.spends).toHaveLength(1);
    },
  );

  it("polls an older queued job even when a retained URL keeps failing", async () => {
    const waiting = await makeJob();
    await prisma.projectImageJob.update({
      where: { id: waiting.id },
      data: { updatedAt: new Date(Date.now() - 3_600_000) },
    });
    const refused = await makeJob();
    await prisma.projectImageJob.update({
      where: { id: refused.id },
      data: {
        settings: {
          refusedMedia: {
            requestId: refused.falRequestId,
            url: "https://v3b.fal.media/files/expired.png",
          },
        },
      },
    });
    downloadMediaMock.mockRejectedValue(
      new Error("image download failed (404)"),
    );
    fetchQueueStatusMock.mockResolvedValue({
      kind: "in_queue",
      queuePosition: 0,
    });
    expectCoreLog("warn", "Deferred settling an image job");
    for (let i = 0; i < 2; i++)
      await reconcileStaleJobs({
        scope: createNetworkScope("mainnet"),
        olderThanMs: 60_000,
        limit: 1,
        shouldContinue: () => true,
      });
    expect(fetchQueueStatusMock).toHaveBeenCalledWith({
      model: waiting.model,
      requestId: waiting.falRequestId,
    });
    expect(downloadMediaMock).toHaveBeenCalledTimes(1);
    await prisma.projectImageJob.deleteMany({
      where: { id: { in: [waiting.id, refused.id] } },
    });
  });

  it("answers an unsigned delivery 401 and changes nothing", async () => {
    expectCoreLog("warn", "Rejected a fal webhook delivery");
    const job = await makeJob();

    const response = await deliver(
      {
        request_id: job.falRequestId,
        status: "OK",
        payload: { images: [{ url: "https://v3b.fal.media/files/a.png" }] },
      },
      false,
    );

    expect(response.status).toBe(401);
    expect(await rows(job.id)).toEqual({
      job: {
        status: "QUEUED",
        failureReason: null,
        error: null,
        chargedCents: QUOTE,
        charged: false,
        settled: false,
      },
      assets: [],
      spends: [],
    });
  });
});
