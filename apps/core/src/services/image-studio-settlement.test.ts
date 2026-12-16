import { Hono } from "hono";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

/**
 * Settling a job exactly once.
 *
 * An independent review ran six settlers against one job on a real database:
 * one asset row was created, and six objects were written to storage. The row
 * was deduplicated, but only after every settler had already downloaded the
 * image and uploaded its own copy, leaving five with nothing referencing them.
 */

const {
  jobFindUniqueMock,
  jobUpdateMock,
  jobUpdateManyMock,
  assetFindUniqueMock,
  assetFindFirstMock,
  assetCreateMock,
  downloadMediaMock,
  fetchQueueStatusMock,
  putMock,
  requireProjectAccessForUserMock,
  getEnvMock,
  adEventCreateMock,
  enqueueAdEvalMock,
  jobFindManyMock,
  fetchQueueResultMock,
  waitUntilMock,
} = vi.hoisted(() => ({
  jobFindUniqueMock: vi.fn(),
  jobUpdateMock: vi.fn(),
  jobUpdateManyMock: vi.fn(),
  assetFindUniqueMock: vi.fn(),
  assetFindFirstMock: vi.fn(),
  assetCreateMock: vi.fn(),
  downloadMediaMock: vi.fn(),
  fetchQueueStatusMock: vi.fn(),
  putMock: vi.fn(),
  requireProjectAccessForUserMock: vi.fn(),
  getEnvMock: vi.fn(),
  adEventCreateMock: vi.fn(),
  enqueueAdEvalMock: vi.fn(),
  jobFindManyMock: vi.fn(),
  fetchQueueResultMock: vi.fn(),
  waitUntilMock: vi.fn(),
}));

vi.mock("@vercel/functions", () => ({ waitUntil: waitUntilMock }));

vi.mock("@/services/ad-eval.service", () => ({
  enqueueAdEval: enqueueAdEvalMock,
}));

// `BLOB_READ_WRITE_TOKEN` is present on purpose. It is the shared *public*
// store, the studio must never reach for it, and leaving it set is what lets
// the fail-closed tests below prove the studio refuses rather than falls back.
vi.mock("@/services/image-studio-drive.service", () => ({
  publishStudioAssetToFiles: vi.fn(),
}));
vi.mock("@/config/env", () => ({
  getEnv: getEnvMock,
  getBetterAuthPublicBaseUrl: () => "https://core.example.com",
}));
vi.mock("@vercel/blob", () => ({ put: putMock }));
vi.mock("@/lib/db/prisma", async () => {
  const { withSubmitLeaseFilter } = await import("@/test/reservation-sweep");
  const client = {
    projectImageJob: {
      findUnique: jobFindUniqueMock,
      findUniqueOrThrow: vi.fn(),
      findMany: withSubmitLeaseFilter(jobFindManyMock),
      // No shape of a delivered video waits to be cut.
      findFirst: vi.fn().mockResolvedValue(null),
      update: jobUpdateMock,
      updateMany: jobUpdateManyMock,
      count: vi.fn(),
      create: vi.fn(),
    },
    projectImageAsset: {
      findUnique: assetFindUniqueMock,
      findFirst: assetFindFirstMock,
      findMany: vi.fn().mockResolvedValue([]),
      create: assetCreateMock,
    },
    project: { findUnique: vi.fn() },
    adEvent: { create: adEventCreateMock },
    $transaction: (run: (tx: unknown) => unknown) => run(client),
  };
  return { default: client };
});
vi.mock("@/lib/db/transaction", async () => ({
  ...(await vi.importActual<typeof import("@/lib/db/transaction")>(
    "@/lib/db/transaction",
  )),
  serializableTransaction: async (run: (tx: unknown) => Promise<unknown>) =>
    await run((await import("@/lib/db/prisma")).default),
}));
vi.mock("@/lib/image-studio/access", () => ({
  requireProjectAccess: vi.fn(),
  requireProjectAccessForUser: requireProjectAccessForUserMock,
}));
vi.mock("@/lib/image-studio/fal-client", async () => ({
  ...(await vi.importActual<typeof import("@/lib/image-studio/fal-client")>(
    "@/lib/image-studio/fal-client",
  )),
  downloadMedia: downloadMediaMock,
  fetchQueueStatus: fetchQueueStatusMock,
  fetchQueueResult: fetchQueueResultMock,
}));
vi.mock("@/services/image-studio-assets.service", () => ({
  readAssetBytes: vi.fn(),
}));

import type { MainnetScope } from "@/lib/db/network-scope";
import {
  EVAL_STUB_REQUEST_PREFIX,
  EVAL_STUB_SOURCE,
} from "@/lib/evals/media-stub";
import { coreEvlogMiddleware } from "@/lib/evlog";
import { RECRAFT_VECTOR_ENDPOINT } from "@/lib/image-studio/catalog-overrides";
import {
  reconcileJob,
  reconcileProjectJobs,
  settleWithMedia,
} from "@/services/image-studio-jobs.service";
import {
  coreLogEvents,
  expectCoreLog,
  expectCoreLogWhys,
} from "@/test/core-log";
import { pngBytes } from "@/test/image-bytes";

/** The charge's Network, handed down as the entry point would. */
const scope = { network: "mainnet" } as MainnetScope;

const JOB = {
  id: "job-1",
  projectId: "project-1",
  workspaceId: "workspace-1",
  requestedByUserId: "user-1",
  model: "fal-ai/gemini-3.1-flash-image-preview",
  kind: "GENERATE",
  prompt: "a cup",
  settings: {},
  parentAssetId: null,
  referenceAssetIds: [],
  status: "QUEUED",
  falRequestId: "fal-1",
  cancelRequestedAt: null,
  createdAt: new Date(),
  asset: null,
  idempotencyKey: "key-abcdefgh",
};

const STUDIO_BLOB_TOKEN = "studio-private-store-token";

beforeEach(() => {
  vi.clearAllMocks();
  getEnvMock.mockReturnValue({
    FAL_KEY: "k",
    BLOB_READ_WRITE_TOKEN: "shared-public-store-token",
    IMAGE_STUDIO_BLOB_READ_WRITE_TOKEN: STUDIO_BLOB_TOKEN,
  });
  jobFindUniqueMock.mockResolvedValue(JOB);
  jobFindManyMock.mockResolvedValue([]);
  requireProjectAccessForUserMock.mockResolvedValue({
    projectId: "project-1",
    workspaceId: "workspace-1",
    userId: "user-1",
  });
  downloadMediaMock.mockResolvedValue({
    bytes: pngBytes(1024, 1024),
    contentType: "image/png",
  });
  putMock.mockResolvedValue({ pathname: "projects/p/image-studio/job-1-abc" });
  assetFindUniqueMock.mockResolvedValue(null);
  assetFindFirstMock.mockResolvedValue(null);
  assetCreateMock.mockResolvedValue({ id: "asset-1" });
  jobUpdateMock.mockResolvedValue({
    pollFailures: 1,
    submittedAt: new Date(),
    createdAt: new Date(),
  });
});

describe("vector settlement", () => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="24"><rect width="32" height="24" fill="red"/></svg>';
  const sourceKey = "projects/project-1/image-studio/job-1-source.svg";
  beforeEach(() => {
    jobUpdateManyMock.mockResolvedValue({ count: 1 });
    putMock.mockImplementation(async (pathname: string) => ({ pathname }));
  });
  it("stores the checked source privately and publishes the rendered PNG as the version", async () => {
    const fal = await vi.importActual<
      typeof import("@/lib/image-studio/fal-client")
    >("@/lib/image-studio/fal-client");
    downloadMediaMock.mockImplementationOnce(fal.downloadMedia);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(svg, {
          headers: { "content-type": "image/svg+xml; charset=utf-8" },
        }),
      ),
    );
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    await settleWithMedia(scope, JOB.id, "https://fal.media/a.svg", {
      width: 99,
      height: 99,
    });
    expect(putMock).toHaveBeenCalledTimes(2);
    expect(putMock).toHaveBeenCalledWith(
      sourceKey,
      Buffer.from(svg),
      expect.objectContaining({
        access: "private",
        contentType: "image/svg+xml",
      }),
    );
    const [pngKey, png, options] = putMock.mock.calls[1]!;
    expect(options).toMatchObject({
      contentType: "image/png",
      access: "private",
    });
    expect(Buffer.from(png).subarray(0, 8).toString("hex")).toBe(
      "89504e470d0a1a0a",
    );
    expect(pngKey).not.toEqual(sourceKey);
    expect(assetCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          blobPathname: pngKey,
          width: 32,
          height: 24,
          contentType: "image/png",
          bytes: png.length,
        }),
      }),
    );
  });
  it("settles a benchmark stub vector job through the normal source-and-PNG path", async () => {
    jobFindUniqueMock.mockResolvedValue({
      ...JOB,
      model: RECRAFT_VECTOR_ENDPOINT,
      falRequestId: `${EVAL_STUB_REQUEST_PREFIX}job-1`,
    });
    await settleWithMedia(scope, JOB.id, EVAL_STUB_SOURCE);
    expect(downloadMediaMock).not.toHaveBeenCalled();
    expect(jobUpdateManyMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          failureReason: "invalid_vector_image",
        }),
      }),
    );
    expect(putMock).toHaveBeenCalledWith(
      sourceKey,
      expect.anything(),
      expect.objectContaining({ contentType: "image/svg+xml" }),
    );
    expect(assetCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ contentType: "image/png" }),
      }),
    );
  });
  it("fails an unsafe vector before writing or charging, even with a missing SVG MIME", async () => {
    jobFindUniqueMock.mockResolvedValue({
      ...JOB,
      model: "fal-ai/recraft/v4.1/text-to-vector",
    });
    downloadMediaMock.mockResolvedValue({
      bytes: Buffer.from('<svg onload="invalid"></svg>'),
      contentType: "application/octet-stream",
    });
    await settleWithMedia(scope, JOB.id, "https://fal.media/a");
    expect(jobUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "FAILED",
          failureReason: "invalid_vector_image",
          error:
            "Studio could not safely convert the generated artwork to PNG.",
        }),
      }),
    );
    expect(putMock).not.toHaveBeenCalled();
    expect(assetCreateMock).not.toHaveBeenCalled();
  });
});

describe("the settlement lease", () => {
  it("is not touched at all by an unrelated failed poll", async () => {
    // An independent review held one settler inside the Blob put, made another
    // reader's status request unreachable, and watched the active lease go
    // null — so a second worker downloaded and stored the same image. A poll
    // does not hold this lease, so it has no business writing to it.
    const touched: string[] = [];
    jobUpdateManyMock.mockImplementation(async (args: never) => {
      const data = (args as unknown as { data: Record<string, unknown> }).data;
      for (const key of ["settleLeaseAt", "settleLeaseOwner"]) {
        if (key in data) touched.push(key);
      }
      return { count: 1 };
    });
    jobUpdateMock.mockImplementation(async (args: never) => {
      const data = (args as unknown as { data: Record<string, unknown> }).data;
      for (const key of ["settleLeaseAt", "settleLeaseOwner"]) {
        if (key in data) touched.push(key);
      }
      return { statusUnreachableSince: new Date() };
    });
    jobFindUniqueMock.mockResolvedValue({ ...JOB, status: "QUEUED" });
    fetchQueueStatusMock.mockResolvedValue({
      kind: "unreachable",
      message: "socket hang up",
    });

    await reconcileJob(scope, "job-1");

    expect(touched).toEqual([]);
  });

  it("claims with an owner and releases only as that owner", async () => {
    const calls: Array<{
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }> = [];
    jobUpdateManyMock.mockImplementation(async (args: never) => {
      const typed = args as unknown as {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      };
      calls.push(typed);
      return { count: 1 };
    });
    downloadMediaMock.mockRejectedValue(new Error("connection reset"));
    jobUpdateMock.mockResolvedValue({ statusUnreachableSince: null });

    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.png");

    const claim = calls.find((call) => call.data.settleLeaseOwner != null);
    const release = calls.find(
      (call) => call.data.settleLeaseAt === null && call.where.settleLeaseOwner,
    );
    expect(claim).toBeDefined();
    // Handed back by the same owner that took it, so a concurrent failure
    // elsewhere cannot unlock a settlement that is still running.
    expect(release?.where.settleLeaseOwner).toBe(claim?.data.settleLeaseOwner);
  });
});

describe("model and placement provenance", () => {
  it("copies the saved job endpoint and placement settings to the immutable version", async () => {
    const settings = {
      aspectRatio: "2:3",
      resolution: "2K",
      outputFormat: "png",
      seed: 17,
      placementId: "pinterest-pin",
    };
    jobFindUniqueMock.mockResolvedValue({
      ...JOB,
      model: "fal-ai/flux-2-pro",
      settings,
    });
    jobUpdateManyMock.mockResolvedValue({ count: 1 });
    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.png");
    expect(assetCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ model: "fal-ai/flux-2-pro", settings }),
      }),
    );
  });
});

describe("automatic ad eval enqueue", () => {
  beforeEach(() => {
    jobUpdateManyMock.mockResolvedValue({ count: 1 });
  });

  it("enqueues once after inserting an image asset", async () => {
    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.png");

    expect(assetCreateMock).toHaveBeenCalledOnce();
    expect(enqueueAdEvalMock).toHaveBeenCalledExactlyOnceWith("job-1");
    expect(assetCreateMock.mock.invocationCallOrder[0]).toBeLessThan(
      enqueueAdEvalMock.mock.invocationCallOrder[0]!,
    );
  });

  it("does not enqueue a job that already has an asset", async () => {
    expectCoreLog(
      "warn",
      "Repaired a live image job that already had an asset",
    );
    jobFindUniqueMock.mockResolvedValue({
      ...JOB,
      asset: { id: "existing-asset" },
    });

    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.png");

    expect(assetCreateMock).not.toHaveBeenCalled();
    expect(enqueueAdEvalMock).not.toHaveBeenCalled();
  });

  it("does not enqueue when the transaction finds another settler's asset", async () => {
    assetFindUniqueMock.mockResolvedValue({ id: "existing-asset" });

    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.png");

    expect(assetCreateMock).not.toHaveBeenCalled();
    expect(enqueueAdEvalMock).not.toHaveBeenCalled();
  });

  it("does not enqueue a settlement lease loser", async () => {
    jobUpdateManyMock.mockResolvedValue({ count: 0 });

    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.png");

    expect(assetCreateMock).not.toHaveBeenCalled();
    expect(enqueueAdEvalMock).not.toHaveBeenCalled();
  });

  it("does not enqueue when a competing insertion wins the unique key", async () => {
    assetCreateMock.mockRejectedValueOnce({ code: "P2002" });

    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.png");

    expect(enqueueAdEvalMock).not.toHaveBeenCalled();
  });
});

describe("ad eval placement", () => {
  it("records a failed ad-eval start on the image-studio GET that reconciled the job", async () => {
    const warnings = expectCoreLog(
      "warn",
      "Could not start the evaluation of a delivered ad",
    );
    const { enqueueAdEval } = await vi.importActual<
      typeof import("@/services/ad-eval.service")
    >("@/services/ad-eval.service");
    enqueueAdEvalMock.mockImplementation(enqueueAdEval);
    onTestFinished(() => {
      enqueueAdEvalMock.mockReset();
      waitUntilMock.mockReset();
    });
    getEnvMock.mockReturnValue({
      ...getEnvMock(),
      AD_EVALS_ENABLED: true,
      AD_EVALS_PAUSED: false,
    });
    // The ad eval registers first; the CMO month nudge after it must not throw.
    waitUntilMock.mockImplementationOnce(() => {
      throw new Error("registration unavailable");
    });
    jobUpdateManyMock.mockResolvedValue({ count: 1 });
    // Reservation recovery finds nothing; then the project's one live job.
    jobFindManyMock
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: "job-1", idempotencyKey: "studio-key-1" }]);
    fetchQueueStatusMock.mockResolvedValue({ kind: "completed" });
    fetchQueueResultMock.mockResolvedValue({
      kind: "media",
      media: [{ url: "https://v3b.fal.media/files/a.png" }],
    });
    const app = new Hono();
    app.use(coreEvlogMiddleware());
    app.get("/projects/:id/image-studio", async (c) => {
      await reconcileProjectJobs(scope, c.req.param("id"));
      return c.json({ ok: true });
    });

    await app.request("http://localhost/projects/project-1/image-studio");

    expect(assetCreateMock).toHaveBeenCalledOnce();
    expect(warnings[0]).toMatchObject({
      why: "Registering the background work threw",
    });
    expect(warnings[0]?.event).toMatchObject({
      method: "GET",
      path: "/projects/project-1/image-studio",
      job: { id: "job-1" },
    });
  });
});

describe("batch slot preference signals", () => {
  it("penalizes the displayed revision when refining an older parent", async () => {
    jobFindUniqueMock.mockResolvedValue({
      ...JOB,
      parentAssetId: "original-a",
      batchSlotId: "slot-job",
    });
    jobUpdateManyMock.mockResolvedValue({ count: 1 });
    assetFindFirstMock.mockImplementation(async ({ where }) => {
      if (where.id === "original-a") return { rootId: "root-a" };
      if (where.rootId) return { version: 2 };
      if (where.job) return { id: "displayed-b" };
      return null;
    });

    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.png");

    expect(assetCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ parentId: "original-a", version: 3 }),
      }),
    );
    expect(adEventCreateMock).toHaveBeenCalledExactlyOnceWith({
      data: {
        workspaceId: "workspace-1",
        assetId: "displayed-b",
        userId: "user-1",
        type: "replaced_in_batch",
        meta: { jobId: "job-1", batchSlotId: "slot-job" },
      },
    });
    expect(assetFindFirstMock).toHaveBeenCalledWith({
      where: {
        projectId: "project-1",
        workspaceId: "workspace-1",
        mediaType: "IMAGE",
        hiddenAt: null,
        version: { lt: 3 },
        job: { OR: [{ id: "slot-job" }, { batchSlotId: "slot-job" }] },
      },
      orderBy: { version: "desc" },
      select: { id: true },
    });
  });

  it("does not replace the slot when the refinement cannot be delivered", async () => {
    jobFindUniqueMock.mockResolvedValue({
      ...JOB,
      parentAssetId: "original-a",
      batchSlotId: "slot-job",
    });
    jobUpdateManyMock.mockResolvedValue({ count: 1 });
    putMock.mockRejectedValueOnce(new Error("storage unavailable"));

    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.png");

    expect(assetCreateMock).not.toHaveBeenCalled();
    expect(adEventCreateMock).not.toHaveBeenCalled();
  });

  it("keeps the delivered refinement when its preference lookup fails", async () => {
    jobFindUniqueMock.mockResolvedValue({
      ...JOB,
      parentAssetId: "original-a",
      batchSlotId: "slot-job",
    });
    jobUpdateManyMock.mockResolvedValue({ count: 1 });
    assetFindFirstMock.mockImplementation(async ({ where }) => {
      if (where.job) throw new Error("event lookup unavailable");
      return where.id ? { rootId: "root-a" } : { version: 2 };
    });

    await expect(
      settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.png"),
    ).resolves.toBeUndefined();
    expect(assetCreateMock).toHaveBeenCalled();
    expect(adEventCreateMock).not.toHaveBeenCalled();
  });
});

describe("the stored version's dimensions", () => {
  /** A minimal lossy WebP, which is what `recraft/v3` actually returns. */
  function webpBytes(width: number, height: number): Uint8Array {
    const bytes = new Uint8Array(30);
    bytes.set([0x52, 0x49, 0x46, 0x46], 0);
    bytes.set([0x57, 0x45, 0x42, 0x50], 8);
    bytes.set([0x56, 0x50, 0x38, 0x20], 12);
    bytes.set([0x9d, 0x01, 0x2a], 23);
    const data = new DataView(bytes.buffer);
    data.setUint16(26, width, true);
    data.setUint16(28, height, true);
    return bytes;
  }

  it("takes the provider's figures when fal reports them", async () => {
    jobUpdateManyMock.mockResolvedValue({ count: 1 });
    downloadMediaMock.mockResolvedValue({
      bytes: pngBytes(1, 1),
      contentType: "image/png",
    });

    // 1344x768 is what nucleus-image really returned at 16:9. The provider knows
    // without anybody guessing, so it wins over the header.
    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.png", {
      width: 1344,
      height: 768,
    });

    expect(assetCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ width: 1344, height: 768 }),
      }),
    );
  });

  it("reads the image's own header when fal reports nothing", async () => {
    // `fal-ai/recraft/v3/text-to-image` — one of the curated five — returns WebP
    // and no dimensions, and every such asset stored 0x0 until this read the bytes.
    jobUpdateManyMock.mockResolvedValue({ count: 1 });
    downloadMediaMock.mockResolvedValue({
      bytes: webpBytes(1024, 1024),
      contentType: "image/webp",
    });

    await settleWithMedia(
      scope,
      "job-1",
      "https://v3b.fal.media/files/a.webp",
      {
        width: null,
        height: null,
      },
    );

    expect(assetCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ width: 1024, height: 1024 }),
      }),
    );
  });

  it("reads the header when the call carries no provider size at all", async () => {
    jobUpdateManyMock.mockResolvedValue({ count: 1 });
    downloadMediaMock.mockResolvedValue({
      bytes: pngBytes(832, 1216),
      contentType: "image/png",
    });

    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.png");

    expect(assetCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ width: 832, height: 1216 }),
      }),
    );
  });

  it("stores zero, and keeps the image, when nothing can be read", async () => {
    const warnings = expectCoreLogWhys(
      "warn",
      "Stored a generated image without dimensions",
      ["Neither the provider nor the image header gave a width and height"],
    );
    // Not a failure: the client falls back to the rendered image's intrinsic size.
    // Throwing away an image we paid for because its header is exotic would be
    // much worse than a missing number.
    jobUpdateManyMock.mockResolvedValue({ count: 1 });
    downloadMediaMock.mockResolvedValue({
      bytes: new Uint8Array([1, 2, 3]),
      contentType: "image/avif",
    });

    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.avif");

    expect(assetCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ width: 0, height: 0 }),
      }),
    );
    expect(warnings[0]?.event).toMatchObject({
      imageJobs: [
        { id: "job-1", media: { contentType: "image/avif", bytes: 3 } },
      ],
    });
  });
});

describe("a provider Content-Type with more than a type", () => {
  it("logs only a known type, never the header's parameters", async () => {
    const warnings = expectCoreLog(
      "warn",
      "Stored a generated image without dimensions",
      2,
    );
    jobUpdateManyMock.mockResolvedValue({ count: 1 });
    downloadMediaMock
      .mockResolvedValueOnce({
        bytes: new Uint8Array([1, 2, 3]),
        contentType: "IMAGE/AVIF; note=SECRET-MERGER sk_live_abc123",
      })
      .mockResolvedValueOnce({
        bytes: new Uint8Array([1, 2, 3]),
        contentType: "x-secret/SECRET-MERGER",
      });

    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.avif");
    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/b.avif");

    expect(
      warnings.map(
        (warning) =>
          (warning.event.imageJobs as { media: { contentType: string } }[])[0]
            ?.media.contentType,
      ),
    ).toEqual(["image/avif", "unrecognized"]);
    const drained = JSON.stringify(coreLogEvents());
    expect(drained).not.toContain("SECRET-MERGER");
    expect(drained).not.toContain("sk_live");
  });
});

describe("concurrent settlement", () => {
  it("does the paid work once when many settlers race one job", async () => {
    // Only the first caller wins the lease; the rest are refused before they
    // reach the network.
    let claims = 0;
    jobUpdateManyMock.mockImplementation(async (args: { data: unknown }) => {
      const data = args.data as Record<string, unknown>;
      const isLeaseClaim =
        "settleLeaseOwner" in data && data.settleLeaseAt instanceof Date;
      if (!isLeaseClaim) return { count: 1 };
      claims += 1;
      return { count: claims === 1 ? 1 : 0 };
    });

    await Promise.all(
      Array.from({ length: 6 }, () =>
        settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.png"),
      ),
    );

    expect(downloadMediaMock).toHaveBeenCalledTimes(1);
    expect(putMock).toHaveBeenCalledTimes(1);
    expect(assetCreateMock).toHaveBeenCalledTimes(1);
    expect(enqueueAdEvalMock).toHaveBeenCalledExactlyOnceWith("job-1");
  });

  it("writes one object per job, so a loser cannot leave an orphan", async () => {
    jobUpdateManyMock.mockResolvedValue({ count: 1 });

    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.png");

    const options = putMock.mock.calls[0]![2];
    // A random suffix meant each settler wrote its own object and the losers'
    // copies were left behind unreferenced. This is an idempotency device, not
    // a secret — nothing about access control rests on the pathname.
    expect(options.addRandomSuffix).toBe(false);
    expect(options.allowOverwrite).toBe(true);
    expect(putMock.mock.calls[0]![0]).toContain("job-1");
  });
});

describe("where generated images are stored", () => {
  // Generated images are project artwork. Vercel fixes public-or-private per
  // store, and `BLOB_READ_WRITE_TOKEN` names the shared store the rest of the
  // platform writes to, which is created with `access: "public"` — everything
  // in it is retrievable by URL with no credential. Serving the bytes through
  // an authorizing route does not un-publish an object the store already
  // serves anonymously, and a hashed pathname is obscurity, not authorization.
  beforeEach(() => {
    jobUpdateManyMock.mockResolvedValue({ count: 1 });
  });

  it("writes privately, into the studio's own store", async () => {
    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.png");

    const options = putMock.mock.calls[0]![2];
    expect(options.access).toBe("private");
    expect(options.token).toBe(STUDIO_BLOB_TOKEN);
  });

  it("never reaches for the shared public store's token", async () => {
    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.png");

    expect(putMock.mock.calls[0]![2].token).not.toBe(
      "shared-public-store-token",
    );
  });

  it("refuses to write anywhere else when no private store is set", async () => {
    expectCoreLogWhys("error", "Deferred storing a generated image", [
      "IMAGE_STUDIO_BLOB_READ_WRITE_TOKEN is not set, so the image has nowhere private to go",
    ]);
    // The shared public token is still present in the environment here. The
    // studio must refuse anyway: an image nobody can see is recoverable, an
    // image published by accident is not.
    getEnvMock.mockReturnValue({
      FAL_KEY: "k",
      BLOB_READ_WRITE_TOKEN: "shared-public-store-token",
    });
    jobUpdateMock.mockResolvedValue({ resultUnreachableSince: null });

    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.png");

    expect(putMock).not.toHaveBeenCalled();
  });

  it("keeps the paid job recoverable instead of failing it", async () => {
    expectCoreLogWhys("error", "Deferred storing a generated image", [
      "IMAGE_STUDIO_BLOB_READ_WRITE_TOKEN is not set, so the image has nowhere private to go",
    ]);
    // `failJob` here was a real loss: fal has already produced and charged for
    // the image, FAILED is outside LIVE_STATUSES, and the row would drop out
    // of recoverableSelection() — so putting the token back could never bring
    // the image back, while the UI offered a "Try again" that would buy a
    // second one.
    getEnvMock.mockReturnValue({
      FAL_KEY: "k",
      BLOB_READ_WRITE_TOKEN: "shared-public-store-token",
    });
    jobUpdateMock.mockResolvedValue({ resultUnreachableSince: null });

    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.png");

    const statuses = jobUpdateManyMock.mock.calls.map(
      (call) => (call[0] as { data: Record<string, unknown> }).data.status,
    );
    expect(statuses).not.toContain("FAILED");

    const noted = jobUpdateMock.mock.calls
      .map((call) => (call[0] as { data: Record<string, unknown> }).data)
      .find((data) => "lastPollError" in data);
    expect(noted?.unreachableSource).toBe("storage");
  });

  it("hands the lease back when it refuses for want of a private store", async () => {
    expectCoreLogWhys("error", "Deferred storing a generated image", [
      "IMAGE_STUDIO_BLOB_READ_WRITE_TOKEN is not set, so the image has nowhere private to go",
    ]);
    getEnvMock.mockReturnValue({
      FAL_KEY: "k",
      BLOB_READ_WRITE_TOKEN: "shared-public-store-token",
    });
    const calls: Array<{
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }> = [];
    jobUpdateManyMock.mockImplementation(async (args: never) => {
      calls.push(
        args as unknown as {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        },
      );
      return { count: 1 };
    });

    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.png");

    const claim = calls.find((call) => call.data.settleLeaseOwner != null);
    const release = calls.find(
      (call) => call.data.settleLeaseAt === null && call.where.settleLeaseOwner,
    );
    expect(release?.where.settleLeaseOwner).toBe(claim?.data.settleLeaseOwner);
  });
});

describe("a settlement whose storage write fails", () => {
  // The put was the one settlement step with no failure handling: it threw
  // past the lease it was holding, wrote nothing to the row, and left the
  // caller to log it. A store that refuses every write therefore showed in the
  // UI as "Generating", with no error and no end, until someone read the
  // server log.
  beforeEach(() => {
    putMock.mockRejectedValue(
      new Error(
        "Vercel Blob: Cannot use private access on a public store. The store must be configured with private access.",
      ),
    );
  });

  it("does not let the failure escape the settler", async () => {
    jobUpdateManyMock.mockResolvedValue({ count: 1 });
    jobUpdateMock.mockResolvedValue({ resultUnreachableSince: null });

    await expect(
      settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.png"),
    ).resolves.toBeUndefined();
    expect(enqueueAdEvalMock).not.toHaveBeenCalled();
  });

  it("hands the lease back to the owner that took it", async () => {
    const calls: Array<{
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }> = [];
    jobUpdateManyMock.mockImplementation(async (args: never) => {
      calls.push(
        args as unknown as {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        },
      );
      return { count: 1 };
    });
    jobUpdateMock.mockResolvedValue({ resultUnreachableSince: null });

    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.png");

    const claim = calls.find((call) => call.data.settleLeaseOwner != null);
    const release = calls.find(
      (call) => call.data.settleLeaseAt === null && call.where.settleLeaseOwner,
    );
    // Without this the row stayed locked for the whole lease window after
    // every attempt, so nothing else could pick the paid image back up.
    expect(release).toBeDefined();
    expect(release?.where.settleLeaseOwner).toBe(claim?.data.settleLeaseOwner);
  });

  it("records the failure against storage, not the provider", async () => {
    jobUpdateManyMock.mockResolvedValue({ count: 1 });
    jobUpdateMock.mockResolvedValue({ resultUnreachableSince: null });

    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.png");

    const noted = jobUpdateMock.mock.calls
      .map((call) => (call[0] as { data: Record<string, unknown> }).data)
      .find((data) => "lastPollError" in data);
    // The same treatment the download failure above already gets: the image is
    // paid for and still recoverable, so the job stays live — but the reason
    // is on the row, and the outage clock that eventually says so has started.
    //
    // "storage" rather than "result": the download succeeded here, so blaming
    // the provider for an image "we could not fetch" would point the reader at
    // the wrong system.
    expect(noted?.unreachableSource).toBe("storage");
    expect(String(noted?.lastPollError)).toContain("public store");
  });
});

describe("settling a video", () => {
  const VIDEO_JOB = {
    ...JOB,
    kind: "TEXT_TO_VIDEO",
    model: "minimax/h3-max-turbo/text-to-video",
    settings: { aspectRatio: "9:16", durationSeconds: 10, resolution: "768P" },
  };

  beforeEach(() => {
    jobFindUniqueMock.mockResolvedValue(VIDEO_JOB);
    jobUpdateManyMock.mockResolvedValue({ count: 1 });
  });

  it("stores it as a video with its length, under the video size limit", async () => {
    downloadMediaMock.mockResolvedValue({
      bytes: new Uint8Array([0, 0, 0, 24]),
      contentType: "video/mp4",
    });

    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.mp4");

    expect(downloadMediaMock).toHaveBeenCalledWith(
      "https://v3b.fal.media/files/a.mp4",
      64 * 1024 * 1024,
      "video/mp4",
    );
    expect(assetCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        mediaType: "VIDEO",
        durationSeconds: 10,
        contentType: "video/mp4",
        width: 0,
        height: 0,
      }),
    });
    expect(enqueueAdEvalMock).not.toHaveBeenCalled();
  });

  it("calls an mp4 a CDN mislabelled a video, so it stays playable", async () => {
    downloadMediaMock.mockResolvedValue({
      bytes: new Uint8Array([0, 0, 0, 24]),
      contentType: "application/octet-stream",
    });

    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.mp4", {
      width: 720,
      height: 1280,
    });

    expect(assetCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        contentType: "video/mp4",
        width: 720,
        height: 1280,
      }),
    });
  });
});
