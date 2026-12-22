import { createHash } from "node:crypto";
import { FileSourceKind, Prisma } from "@sokosumi/database";
import { convertCreditsToCents } from "@sokosumi/utils";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  onTestFinished,
  vi,
} from "vitest";
import { resolveShortVideoReference } from "@/lib/cmo-video-format/resolve";
import prisma from "@/lib/db/prisma";
import * as blobStore from "@/lib/image-studio/blob-store";
import { loadHarnessBrandVideos } from "@/services/cmo-short-video-audio.service";
import { pickShortVideoClosing } from "@/services/cmo-short-video-harness.service";
import { resolveUgcFormatForPiece } from "@/services/cmo-ugc-formats.service";
import { publishStudioAssetToFiles } from "@/services/image-studio-drive.service";

const {
  jobCountMock,
  jobCreateMock,
  jobFindUniqueMock,
  jobFindUniqueOrThrowMock,
  jobUpdateMock,
  jobUpdateManyMock,
  jobFindManyMock,
  assetFindUniqueMock,
  assetFindManyMock,
  assetFindFirstMock,
  getEnvMock,
  submitToQueueMock,
  uploadReferenceMock,
  readAssetBytesMock,
  readStoredAssetBytesMock,
  requireProjectAccessMock,
  createTaskEventTransactionMock,
  jobAggregateMock,
  getBalanceMock,
  projectFindUniqueMock,
  ssrfSafeFetchMock,
  driveHeadMock,
  driveReadUrlMock,
  loadLiveResourcesMock,
  snapshotUpsertMock,
  waitUntilMock,
  adEventCreateMock,
  readReferenceImageMock,
  runCreativeHarnessMock,
  runShortVideoHarnessMock,
  recordSokoBotCheckUsageMock,
  sokoBotFindFirstMock,
} = vi.hoisted(() => ({
  jobCountMock: vi.fn(),
  jobCreateMock: vi.fn(),
  jobFindUniqueMock: vi.fn(),
  jobFindUniqueOrThrowMock: vi.fn(),
  jobUpdateMock: vi.fn(),
  jobUpdateManyMock: vi.fn(),
  jobFindManyMock: vi.fn(),
  assetFindUniqueMock: vi.fn(),
  assetFindManyMock: vi.fn(),
  assetFindFirstMock: vi.fn(),
  getEnvMock: vi.fn(),
  submitToQueueMock: vi.fn(),
  uploadReferenceMock: vi.fn(),
  readAssetBytesMock: vi.fn(),
  readStoredAssetBytesMock: vi.fn(),
  requireProjectAccessMock: vi.fn(),
  createTaskEventTransactionMock: vi.fn(),
  jobAggregateMock: vi.fn(),
  getBalanceMock: vi.fn(),
  projectFindUniqueMock: vi.fn(),
  ssrfSafeFetchMock: vi.fn(),
  driveHeadMock: vi.fn(),
  driveReadUrlMock: vi.fn(),
  loadLiveResourcesMock: vi.fn(),
  snapshotUpsertMock: vi.fn(),
  waitUntilMock: vi.fn(),
  adEventCreateMock: vi.fn(),
  readReferenceImageMock: vi.fn<
    () => Promise<{ bytes: Uint8Array; contentType: string } | null>
  >(async () => null),
  runCreativeHarnessMock: vi.fn(),
  runShortVideoHarnessMock: vi.fn(),
  recordSokoBotCheckUsageMock: vi.fn(async () => undefined),
  sokoBotFindFirstMock: vi.fn(async () => null),
}));
const {
  isEvalWorkspaceMock,
  fetchQueueStatusMock,
  fetchQueueResultMock,
  downloadMediaMock,
  jobFindFirstMock,
  startCmoProductionMock,
} = vi.hoisted(() => ({
  isEvalWorkspaceMock: vi.fn(async (_workspaceId?: string) => false),
  fetchQueueStatusMock: vi.fn(),
  fetchQueueResultMock: vi.fn(),
  downloadMediaMock: vi.fn(),
  jobFindFirstMock: vi.fn(),
  startCmoProductionMock: vi.fn(async () => undefined),
}));
const observation = vi.hoisted(() => ({ reserving: false }));

vi.mock("@vercel/functions", () => ({ waitUntil: waitUntilMock }));
vi.mock("@/services/cmo-short-video-harness.service", () => ({
  runShortVideoPieceHarness: runShortVideoHarnessMock,
  pickShortVideoClosing: vi.fn(() => "card"),
  SHORT_VIDEO_HARNESS_TIMEOUT_MS: 600_000,
}));
vi.mock("@/services/cmo-short-video-audio.service", () => ({
  loadHarnessBrandVideos: vi.fn(async () => ({})),
  ensureBrandMusicBedForProject: vi.fn(async () => null),
}));
const { withCreativeRendererMock, ensureBrandCastMock } = vi.hoisted(() => ({
  withCreativeRendererMock: vi.fn(
    (
      work: (renderer: { backend: "sandbox" }) => Promise<unknown>,
      _options?: { timeoutMs?: number },
    ) => work({ backend: "sandbox" }),
  ),
  ensureBrandCastMock: vi.fn(async () => []),
}));
vi.mock(
  "@/lib/image-studio/creative-harness-renderer",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/lib/image-studio/creative-harness-renderer")
    >()),
    withCreativeRenderer: withCreativeRendererMock,
  }),
);
vi.mock("@/services/cmo-brand-cast-store.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/cmo-brand-cast-store.service")
  >()),
  ensureBrandCastForProject: ensureBrandCastMock,
}));
vi.mock("@/lib/cmo-video-format/resolve", () => ({
  resolveShortVideoReference: vi.fn(async () => null),
}));
vi.mock("@/services/cmo-ugc-formats.service", () => ({
  resolveUgcFormatForPiece: vi.fn(async () => null),
}));
vi.mock("@/lib/evals/eval-guard", () => ({
  isEvalWorkspace: isEvalWorkspaceMock,
  isEvalWorkspaceNow: (_db: unknown, workspaceId: string) =>
    isEvalWorkspaceMock(workspaceId),
}));

vi.mock("@/lib/drive-blob", () => ({
  driveHead: driveHeadMock,
  driveReadUrl: driveReadUrlMock,
}));

// The submit-time balance check: read-only, and not what this suite is about.
// Money is covered end to end in `image-studio-credits.test.ts`.
vi.mock("@/services/image-studio-drive.service", () => ({
  publishStudioAssetToFiles: vi.fn(),
}));
vi.mock("@sokosumi/database/repositories", () => ({
  creditBucketRepository: { getNetworkBalance: getBalanceMock },
}));

vi.mock("@/helpers/task-credits", () => ({
  createTaskEventTransaction: createTaskEventTransactionMock,
}));

vi.mock("@/config/env", () => ({
  getEnv: getEnvMock,
  getBetterAuthPublicBaseUrl: () => "http://localhost:3001",
}));

vi.mock("@/lib/db/prisma", async () => {
  const { withSubmitLeaseFilter } = await import("@/test/reservation-sweep");
  const client = {
    projectImageJob: {
      aggregate: jobAggregateMock,
      count: jobCountMock,
      create: jobCreateMock,
      findFirst: jobFindFirstMock,
      findUnique: jobFindUniqueMock,
      findUniqueOrThrow: jobFindUniqueOrThrowMock,
      findMany: withSubmitLeaseFilter(jobFindManyMock),
      update: jobUpdateMock,
      updateMany: jobUpdateManyMock,
    },
    projectImageAsset: {
      findUnique: assetFindUniqueMock,
      findMany: assetFindManyMock,
      findFirst: assetFindFirstMock,
      create: vi.fn(),
    },
    project: { findUnique: projectFindUniqueMock },
    sokoBot: { findFirst: sokoBotFindFirstMock },
    projectImagePromptSnapshot: { upsert: snapshotUpsertMock },
    adEvent: { create: adEventCreateMock },
    transaction: { create: vi.fn() },
    $transaction: (run: (tx: unknown) => unknown) => run(client),
  };
  return { default: client };
});

vi.mock("@/lib/db/transaction", async () => ({
  ...(await vi.importActual<typeof import("@/lib/db/transaction")>(
    "@/lib/db/transaction",
  )),
  // Run the body against the same client. What the tests assert is that the
  // count and the insert go through one atomic step at all.
  serializableTransaction: async (run: (tx: unknown) => Promise<unknown>) => {
    const prisma = (await import("@/lib/db/prisma")).default;
    observation.reserving = true;
    try {
      return await run(prisma);
    } finally {
      observation.reserving = false;
    }
  },
}));

vi.mock("@/lib/image-studio/access", () => ({
  requireProjectAccess: requireProjectAccessMock,
  requireProjectAccessForUser: requireProjectAccessMock,
}));

vi.mock("@/lib/image-studio/fal-client", async () => ({
  ...(await vi.importActual<typeof import("@/lib/image-studio/fal-client")>(
    "@/lib/image-studio/fal-client",
  )),
  submitToQueue: submitToQueueMock,
  fetchQueueStatus: fetchQueueStatusMock,
  fetchQueueResult: fetchQueueResultMock,
  downloadMedia: downloadMediaMock,
  uploadReference: uploadReferenceMock,
}));

vi.mock("@/services/cmo-cuso.service", () => ({
  startCmoProductionForProject: startCmoProductionMock,
}));

vi.mock("@/services/file-search.service", () => ({
  loadLiveResources: loadLiveResourcesMock,
}));

vi.mock("@/services/image-studio-assets.service", () => ({
  readAssetBytes: readAssetBytesMock,
  readStoredAssetBytes: readStoredAssetBytesMock,
}));
vi.mock("@/services/reference-library.service", () => ({
  readReferenceImage: readReferenceImageMock,
}));
vi.mock("@/services/cmo-creative-harness.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/cmo-creative-harness.service")
  >()),
  runCreativeHarness: runCreativeHarnessMock,
}));
vi.mock("@/services/soko-bot-billing.service", () => ({
  recordSokoBotCheckUsage: recordSokoBotCheckUsageMock,
}));

vi.mock("@sokosumi/net", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/net")>()),
  ssrfSafeFetch: ssrfSafeFetchMock,
}));

import type {
  createNetworkScope,
  MainnetScope,
  NetworkScope,
} from "@/lib/db/network-scope";
import { decodeImage, runBefore } from "@/lib/heavy-work";
import { imageModel } from "@/lib/image-studio/catalog";
import { STUDIO_PROMPT_ASSEMBLY_VERSION } from "@/lib/image-studio/studio-brand";
import {
  CREATIVE_HARNESS_MODEL,
  createCreativeHarnessJob,
  createDrawnSvgJob,
  createImageJob,
  createShortVideoHarnessJob,
  creativeHarnessQuoteCredits,
  failImageJob,
  isHarnessOutage,
  readPieceHarnessOutcome,
  readProviderSize,
  reconcileJob,
  reconcileProjectJobs,
  reconcileStaleJobs,
  reconcileWorkspaceJobs,
  recoverUnclaimedReservations,
  requestCancel,
  settleWithMedia,
  sweepStalledSubmissions,
} from "@/services/image-studio-jobs.service";
import {
  coreLogEvents,
  expectCoreLog,
  expectCoreLogWhys,
} from "@/test/core-log";
import { pngBytes } from "@/test/image-bytes";

/**
 * The default model's endpoints, taken from the catalog rather than written out.
 *
 * The studio has a hundred and fifty models now, so a literal here would be a
 * second opinion about which one is the default.
 */
const DEFAULT_IMAGE_ENDPOINT_GENERATE = imageModel().generateEndpoint;
const DEFAULT_IMAGE_ENDPOINT_EDIT = imageModel().editEndpoint!;

// Credits are covered end to end in `image-studio-credits.test.ts`; this suite is
// about submission, and only stubs the debit so reservation can get past it.

const BASE_INPUT = {
  projectId: "project-1",
  workspaceId: "workspace-1",
  userId: "user-1",
  sessionId: null,
  prompt: "a calm product shot",
  settings: {
    aspectRatio: "1:1",
    resolution: "1K",
    outputFormat: "png",
    seed: null,
  },
  referenceAssetIds: [] as string[],
  parentAssetId: null,
  idempotencyKey: "key-abcdefgh",
};

function jobRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "job-1",
    projectId: "project-1",
    workspaceId: "workspace-1",
    requestedByUserId: BASE_INPUT.userId,
    idempotencyKey: BASE_INPUT.idempotencyKey,
    model: DEFAULT_IMAGE_ENDPOINT_GENERATE,
    kind: "GENERATE",
    prompt: BASE_INPUT.prompt,
    settings: BASE_INPUT.settings,
    referenceAssetIds: [],
    referenceFileIds: [],
    parentAssetId: null,
    status: "PENDING",
    submitAttempts: 0,
    createdAt: new Date(),
    submittedAt: null,
    settledAt: null,
    error: null,
    ...overrides,
  };
}

describe("image studio job submission", () => {
  beforeEach(() => {
    submitToQueueMock.mockResolvedValue({ kind: "queued", requestId: "fal-1" });
    getEnvMock.mockReturnValue({
      FAL_KEY: "k",
      BLOB_READ_WRITE_TOKEN: "shared-public-store-token",
      IMAGE_STUDIO_BLOB_READ_WRITE_TOKEN: "studio-private-store-token",
    });
    requireProjectAccessMock.mockResolvedValue({
      projectId: "project-1",
      workspaceId: "workspace-1",
      userId: "user-1",
      organizationId: null,
    });
    createTaskEventTransactionMock.mockResolvedValue("txn-debit-1");
    jobAggregateMock.mockResolvedValue({ _sum: { chargedCents: null } });
    // Plenty, so nothing here is refused for money.
    getBalanceMock.mockResolvedValue(10_000_000_000_000n);
    jobCountMock.mockResolvedValue(0);
    jobFindUniqueMock.mockResolvedValue(null);
    jobCreateMock.mockImplementation(async () => jobRow());
    jobFindUniqueOrThrowMock.mockImplementation(async () => jobRow());
    jobUpdateMock.mockImplementation(async ({ data }) =>
      jobRow({ ...data, status: data.status ?? "PENDING" }),
    );
    // One caller wins the lease.
    jobUpdateManyMock.mockResolvedValue({ count: 1 });
    snapshotUpsertMock.mockReset().mockResolvedValue({});
    adEventCreateMock.mockReset().mockResolvedValue({});
    projectFindUniqueMock.mockResolvedValue({
      designMdUrl: null,
      contextMd: null,
    });
  });

  describe("deferred preparePrompt after reservation", () => {
    it("skips preparePrompt on hourly-limit refusal and idempotent replay, and persists resolved prompt after reservation", async () => {
      const preparePrompt = vi.fn(async () => "Resolved styled layout prompt");

      // Hourly limit refusal (HTTP 429): preparePrompt must never run.
      jobCountMock.mockImplementation(
        async (args: { where: { createdAt?: unknown } }) =>
          args.where.createdAt ? 100 : 0,
      );
      await expect(
        createImageJob({ ...BASE_INPUT, preparePrompt }),
      ).rejects.toMatchObject({ status: 429 });
      expect(preparePrompt).not.toHaveBeenCalled();

      // Idempotent replay: existing job returned without running preparePrompt.
      jobCountMock.mockResolvedValue(0);
      jobFindUniqueMock.mockResolvedValueOnce(jobRow({ id: "existing-job" }));
      const replayed = await createImageJob({ ...BASE_INPUT, preparePrompt });
      expect(replayed.id).toBe("existing-job");
      expect(preparePrompt).not.toHaveBeenCalled();

      // Accepted new job: runs preparePrompt after reservation, updates job.prompt, and submits it to fal.
      jobFindUniqueMock.mockResolvedValue(null);
      submitToQueueMock.mockResolvedValue({ requestId: "fal-req-1" });
      await createImageJob({
        ...BASE_INPUT,
        referenceLibraryIds: ["01a1e700-0000-7000-8000-000000000001"],
        referenceFileIds: ["11111111-1111-4111-8111-111111111111"],
        brandReferenceCount: 1,
        styleLayoutOnly: true,
        preparePrompt,
      });
      expect(preparePrompt).toHaveBeenCalledTimes(1);
      expect(jobUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            prompt: "Resolved styled layout prompt",
          }),
        }),
      );
      expect(submitToQueueMock).toHaveBeenCalledWith(
        expect.objectContaining({
          input: expect.objectContaining({
            prompt: "Resolved styled layout prompt",
          }),
        }),
      );
    });

    it("fails recovered styled Chat reservations before submission when prompt preparation did not finish", async () => {
      expectCoreLogWhys(
        "warn",
        "An image generation failed before it was sent",
        [
          "Preparing the request for the image provider threw",
          "Preparing the request for the image provider threw",
        ],
      );
      const now = new Date("2026-11-10T12:00:00Z");
      const bytes = await (await import("sharp"))
        .default({
          create: { width: 32, height: 32, channels: 3, background: "red" },
        })
        .png()
        .toBuffer();
      readReferenceImageMock.mockResolvedValue({
        bytes,
        contentType: "image/png",
      });
      uploadReferenceMock.mockResolvedValue(
        "https://v3b.fal.media/files/b.png",
      );
      submitToQueueMock.mockResolvedValue({
        kind: "queued",
        requestId: "local",
      });

      // Case 1: synthetic legacy placeholder without layout-map prefix.
      const legacyPlaceholder = jobRow({
        id: "job-unprepared-legacy",
        createdAt: new Date(now.getTime() - 120_000),
        idempotencyKey: "soko-bot:owner-turn:photo",
        kind: "EDIT",
        model: "google/nano-banana-2.1/edit",
        styleLayoutOnly: true,
        referenceLibraryIds: ["0199c1f0-0000-7000-8000-000000000001"],
        prompt: "BASE: Photograph the coffee bag.",
      });
      // Case 2: real crash between reserveJob and claimForSubmission (promptPending: true).
      const pendingReserved = jobRow({
        id: "job-unprepared-pending",
        createdAt: new Date(now.getTime() - 120_000),
        idempotencyKey: "soko-bot:owner-turn:photo-2",
        kind: "EDIT",
        model: "google/nano-banana-2.1/edit",
        styleLayoutOnly: true,
        referenceLibraryIds: ["0199c1f0-0000-7000-8000-000000000001"],
        prompt:
          "Image 1 is a block map of a layout: grey shapes mark where the headline sits.",
        settings: {
          aspectRatio: "1:1",
          resolution: "1K",
          outputFormat: "png",
          seed: null,
          promptPending: true,
        },
      });
      jobFindManyMock.mockResolvedValueOnce([
        legacyPlaceholder,
        pendingReserved,
      ]);
      jobFindUniqueOrThrowMock
        .mockResolvedValueOnce(legacyPlaceholder)
        .mockResolvedValueOnce(pendingReserved);

      const summary = await recoverUnclaimedReservations({ now });

      expect(submitToQueueMock).not.toHaveBeenCalled();
      expect(summary.submitted).toBe(0);
      expect(jobUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: "job-unprepared-legacy",
            submitAttempts: 1,
          }),
          data: expect.objectContaining({ status: "FAILED" }),
        }),
      );
      expect(jobUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: "job-unprepared-pending",
            submitAttempts: 1,
          }),
          data: expect.objectContaining({ status: "FAILED" }),
        }),
      );
    });

    it("snapshots submitted logo bytes at submission and reuses the pinned snapshot on retry", async () => {
      const sharp = (await import("sharp")).default;
      const blobStore = await import("@/lib/image-studio/blob-store");
      const redLogo = await sharp({
        create: { width: 8, height: 8, channels: 4, background: "#ff0000" },
      })
        .png()
        .toBuffer();
      const blueLogo = await sharp({
        create: { width: 8, height: 8, channels: 4, background: "#0000ff" },
      })
        .png()
        .toBuffer();
      const refId = "0199c1f0-0000-7000-8000-000000000001";
      const logoFileId = "11111111-1111-4111-8111-111111111111";
      readReferenceImageMock.mockResolvedValue({
        bytes: redLogo,
        contentType: "image/png",
      });
      loadLiveResourcesMock.mockResolvedValue([
        {
          id: logoFileId,
          displayName: "logo.png",
          mimeType: "image/png",
          sizeBytes: redLogo.byteLength,
          sourceKind: FileSourceKind.DRIVE_UPLOAD,
          sourceId: "drive/logo.png",
        },
      ]);
      driveHeadMock.mockResolvedValue({
        pathname: "drive/logo.png",
        url: "https://drive.example/logo.png",
        access: "public",
        contentType: "image/png",
        size: redLogo.byteLength,
      });
      driveReadUrlMock.mockReturnValue("https://drive.example/logo.png");
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response(new Uint8Array(redLogo), {
          status: 200,
          headers: { "Content-Type": "image/png" },
        }),
      );
      const putSpy = vi.spyOn(blobStore, "studioPut").mockResolvedValue({
        pathname: "projects/project-1/image-studio/job-1-logo.png",
      } as never);
      const tokenSpy = vi
        .spyOn(blobStore, "requireStudioBlobToken")
        .mockReturnValue("studio-token");
      uploadReferenceMock.mockResolvedValue(
        "https://v3b.fal.media/files/ref.png",
      );
      submitToQueueMock.mockResolvedValue({
        kind: "queued",
        requestId: "req-1",
      });

      try {
        // Attempt 1: downloads red logo, snapshots it, and persists submittedLogoPathname.
        jobCreateMock.mockImplementationOnce(async ({ data }) =>
          jobRow({
            id: "job-1",
            kind: "EDIT",
            model: DEFAULT_IMAGE_ENDPOINT_EDIT,
            prompt: data.prompt,
            brandReferenceCount: data.brandReferenceCount,
            referenceFileIds: data.referenceFileIds,
            referenceLibraryIds: data.referenceLibraryIds,
            styleLayoutOnly: data.styleLayoutOnly,
            settings: data.settings,
          }),
        );
        jobFindUniqueOrThrowMock.mockImplementationOnce(async () =>
          jobRow({
            id: "job-1",
            kind: "EDIT",
            model: DEFAULT_IMAGE_ENDPOINT_EDIT,
            brandReferenceCount: 1,
            referenceFileIds: [logoFileId],
            referenceLibraryIds: [refId],
            styleLayoutOnly: true,
          }),
        );
        await createImageJob({
          ...BASE_INPUT,
          referenceLibraryIds: [refId],
          referenceFileIds: [logoFileId],
          brandReferenceCount: 1,
          styleLayoutOnly: true,
        });
        expect(putSpy).toHaveBeenCalledWith(
          "projects/project-1/image-studio/job-1-logo.png",
          expect.any(Buffer),
          expect.objectContaining({ contentType: "image/png" }),
        );
        expect(jobUpdateMock).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({ id: "job-1", submitAttempts: 1 }),
            data: expect.objectContaining({
              settings: expect.objectContaining({
                submittedLogoPathname:
                  "projects/project-1/image-studio/job-1-logo.png",
              }),
            }),
          }),
        );

        // Overwrite Drive logo with blue bytes under the same file ID; retry carries pinned pathname.
        fetchSpy.mockClear();
        fetchSpy.mockResolvedValue(
          new Response(new Uint8Array(blueLogo), {
            status: 200,
            headers: { "Content-Type": "image/png" },
          }),
        );
        readAssetBytesMock.mockResolvedValueOnce(redLogo);
        uploadReferenceMock.mockClear();
        const pinnedSettings = {
          aspectRatio: "1:1",
          resolution: "1K",
          outputFormat: "png",
          seed: null,
          submittedLogoPathname:
            "projects/project-1/image-studio/job-1-logo.png",
        };
        jobCreateMock.mockImplementationOnce(async ({ data }) =>
          jobRow({
            id: "job-2",
            kind: "EDIT",
            model: DEFAULT_IMAGE_ENDPOINT_EDIT,
            prompt: data.prompt,
            brandReferenceCount: data.brandReferenceCount,
            referenceFileIds: data.referenceFileIds,
            referenceLibraryIds: data.referenceLibraryIds,
            styleLayoutOnly: data.styleLayoutOnly,
            settings: data.settings,
          }),
        );
        jobFindUniqueOrThrowMock.mockImplementationOnce(async () =>
          jobRow({
            id: "job-2",
            kind: "EDIT",
            model: DEFAULT_IMAGE_ENDPOINT_EDIT,
            brandReferenceCount: 1,
            referenceFileIds: [logoFileId],
            referenceLibraryIds: [refId],
            styleLayoutOnly: true,
            settings: pinnedSettings,
          }),
        );
        await createImageJob({
          ...BASE_INPUT,
          idempotencyKey: "key-retry",
          referenceLibraryIds: [refId],
          referenceFileIds: [logoFileId],
          brandReferenceCount: 1,
          styleLayoutOnly: true,
          submittedLogoPathname:
            "projects/project-1/image-studio/job-1-logo.png",
        });

        expect(readAssetBytesMock).toHaveBeenCalledWith(
          "projects/project-1/image-studio/job-1-logo.png",
        );
        expect(fetchSpy).not.toHaveBeenCalled();
        const uploadedLogo = uploadReferenceMock.mock.calls.at(-1)?.[0]
          ?.bytes as Uint8Array;
        const pixel = await sharp(uploadedLogo)
          .extract({ left: 0, top: 0, width: 1, height: 1 })
          .removeAlpha()
          .raw()
          .toBuffer();
        expect([...pixel]).toEqual([255, 0, 0]);
      } finally {
        fetchSpy.mockRestore();
        putSpy.mockRestore();
        tokenSpy.mockRestore();
      }
    });
  });

  describe("in a benchmark lane", () => {
    beforeEach(() => {
      isEvalWorkspaceMock.mockResolvedValue(true);
      submitToQueueMock.mockRejectedValue(
        new Error("a benchmark lane must never reach fal"),
      );
      fetchQueueStatusMock.mockRejectedValue(
        new Error("a benchmark lane must never ask fal"),
      );
    });
    afterEach(() => {
      isEvalWorkspaceMock.mockResolvedValue(false);
      submitToQueueMock.mockReset();
      fetchQueueStatusMock.mockReset();
    });

    it("keeps an opted-in Studio chat request off the self-QA lane", async () => {
      vi.stubEnv("STUDIO_IMAGE_SELF_QA", "1");
      try {
        await createImageJob({
          ...BASE_INPUT,
          studioQaBrief: "A product photo.",
        });
        expect(
          jobCreateMock.mock.calls[0]?.[0].data.settings,
        ).not.toHaveProperty("studioQaBrief");
        expect(submitToQueueMock).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllEnvs();
      }
    });
    it("queues an image job on the stub, never on fal", async () => {
      await createImageJob(BASE_INPUT);
      expect(submitToQueueMock).not.toHaveBeenCalled();
      expect(jobUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "QUEUED",
            falRequestId: expect.stringMatching(/^eval-stub:/),
          }),
        }),
      );
    });

    it("does not hold stub images to the owner's hourly spend cap", async () => {
      // In flight: 0. Started this hour: far past the cap.
      jobCountMock.mockImplementation(
        async (args: { where: { createdAt?: unknown } }) =>
          args.where.createdAt ? 10_000 : 0,
      );
      await expect(createImageJob(BASE_INPUT)).resolves.toBeDefined();
      jobCountMock.mockResolvedValue(0);
    });

    it("fails a talking video closed: unsent, uncharged, no provider call", async () => {
      expectCoreLogWhys(
        "warn",
        "An image generation failed before it was sent",
        ["Preparing the request for the image provider threw"],
      );
      jobFindUniqueOrThrowMock.mockImplementation(async () =>
        jobRow({ kind: "TALKING_VIDEO" }),
      );
      await createImageJob(BASE_INPUT);
      expect(submitToQueueMock).not.toHaveBeenCalled();
      expect(jobUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "FAILED",
            failureReason: "request_not_supported",
          }),
        }),
      );
    });

    it("settles a stub job without asking fal", async () => {
      const studioPutSpy = vi
        .spyOn(blobStore, "studioPut")
        .mockImplementation(async (pathname) => ({ pathname }) as never);
      try {
        jobFindUniqueMock.mockResolvedValue(
          jobRow({ status: "QUEUED", falRequestId: "eval-stub:job-1" }),
        );
        await reconcileJob({ network: "mainnet" } as MainnetScope, "job-1");
        expect(fetchQueueStatusMock).not.toHaveBeenCalled();
      } finally {
        studioPutSpy.mockRestore();
      }
    });
  });

  describe("agent drawings", () => {
    const scope = { network: "mainnet" } as MainnetScope;
    const input = {
      ...BASE_INPUT,
      scope,
      svg: '<svg width="4" height="3"><rect width="4" height="3" fill="blue"/></svg>',
      aspectRatio: "4:3",
      placementId: "slide",
      experimentArm: "router:sonnet-5" as const,
    };
    let studioPutSpy: MockInstance<typeof blobStore.studioPut>;
    beforeEach(() => {
      studioPutSpy = vi
        .spyOn(blobStore, "studioPut")
        .mockImplementation(async (pathname) => ({ pathname }));
    });
    afterEach(() => {
      studioPutSpy.mockRestore();
    });
    it("limits the private SVG source by its UTF-8 byte length before reserving a job", async () => {
      const svg = `<svg><text>${"界".repeat(45_000)}</text></svg>`;
      await expect(createDrawnSvgJob({ ...input, svg })).rejects.toThrow(
        "128 KiB",
      );
      expect(jobCreateMock).not.toHaveBeenCalled();
      expect(studioPutSpy).not.toHaveBeenCalled();
    });
    it("refuses unsafe markup before reservation or debit", async () => {
      await expect(
        createDrawnSvgJob({ ...input, svg: "<svg onload='bad()'></svg>" }),
      ).rejects.toThrow("An SVG may not contain event handlers");
      expect(jobCreateMock).not.toHaveBeenCalled();
      expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
    });
    it("delivers one PNG, debits its quote and replays the finished row", async () => {
      jobCreateMock.mockImplementation(({ data }) => jobRow(data));
      const done = jobRow({ status: "SUCCEEDED", model: "studio-draw-svg" });
      jobFindUniqueOrThrowMock.mockResolvedValue(done);
      expect(await createDrawnSvgJob(input)).toEqual(done);
      expect(jobCreateMock).toHaveBeenCalledWith({
        data: expect.objectContaining({
          chargedCents: convertCreditsToCents(1),
          model: "studio-draw-svg",
          status: "RUNNING",
          settings: {
            ...BASE_INPUT.settings,
            aspectRatio: "4:3",
            placementId: "slide",
            route: "svg_diagram",
            experimentArm: input.experimentArm,
          },
          promptSnapshot: {
            create: expect.objectContaining({
              finalPrompt: input.prompt,
              route: "svg_diagram",
              experimentArm: input.experimentArm,
            }),
          },
        }),
      });
      expect(studioPutSpy).toHaveBeenNthCalledWith(
        1,
        "projects/project-1/image-studio/job-1-source.svg",
        Buffer.from(input.svg),
        expect.objectContaining({
          access: "private",
          contentType: "image/svg+xml",
        }),
      );
      const png = studioPutSpy.mock.calls[1]![1] as Buffer;
      expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      expect(prisma.projectImageAsset.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          width: 4,
          height: 3,
          contentType: "image/png",
          blobPathname: studioPutSpy.mock.calls[1]![0],
        }),
      });
      expect(publishStudioAssetToFiles).toHaveBeenCalledWith(
        expect.objectContaining({ contentType: "image/png", bytes: png }),
      );
      jobFindUniqueMock.mockResolvedValue(done);
      expect(await createDrawnSvgJob(input)).toEqual(done);
      expect(studioPutSpy).toHaveBeenCalledTimes(2);
      expect(jobCreateMock).toHaveBeenCalledTimes(1);
      expect(createTaskEventTransactionMock).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          cents: convertCreditsToCents(1),
          scope,
        }),
      );
      expect(submitToQueueMock).not.toHaveBeenCalled();
    });
    it.each(["render", "storage"])(
      "fails a %s error without charging",
      async (kind) => {
        if (kind === "storage")
          studioPutSpy.mockRejectedValueOnce(new Error("Unavailable"));
        jobFindUniqueOrThrowMock.mockResolvedValue(
          jobRow({ status: "FAILED" }),
        );
        expect(
          (
            await createDrawnSvgJob({
              ...input,
              svg: kind === "render" ? "<svg >" : input.svg,
            })
          ).status,
        ).toBe("FAILED");
        expect(jobUpdateManyMock).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              status: "FAILED",
              failureReason: "invalid_vector_image",
            }),
          }),
        );
        expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
        expect(submitToQueueMock).not.toHaveBeenCalled();
      },
    );
  });

  describe("createCreativeHarnessJob", () => {
    const scope = { network: "mainnet" } as MainnetScope;
    const harnessInput = {
      scope,
      projectId: "project-1",
      workspaceId: "workspace-1",
      userId: "user-1",
      prompt: "Launch graphic for automated bookkeeping",
      aspectRatio: "16:9",
      channel: "x",
      idempotencyKey: "cmo-media:v1:p1:0:image:abc1234567:h1",
    };
    let studioPutSpy: MockInstance;

    beforeEach(() => {
      getEnvMock.mockReturnValue({
        FAL_KEY: "fal-key",
        IMAGE_STUDIO_BLOB_READ_WRITE_TOKEN: "studio-blob-token",
        CMO_CREATIVE_HARNESS_MAX_USD: 0.25,
        SOKO_BOT_CREDITS_PER_USD: 100,
      });
      studioPutSpy = vi
        .spyOn(blobStore, "studioPut")
        .mockImplementation(async (pathname) => ({
          pathname,
          url: `https://studio.blob/${pathname}`,
          downloadUrl: `https://studio.blob/${pathname}`,
          contentType: "image/png",
          contentDisposition: "",
          etag: "etag-1",
        }));
      jobUpdateManyMock.mockResolvedValue({ count: 1 });
      (publishStudioAssetToFiles as ReturnType<typeof vi.fn>).mockResolvedValue(
        undefined,
      );
      waitUntilMock.mockImplementation((work: Promise<unknown>) => work);
    });

    afterEach(() => {
      studioPutSpy.mockRestore();
    });

    const videoInput = {
      ...harnessInput,
      channel: "instagram",
      idempotencyKey: "cmo-media:v1:p1:0:short:abc1234567:h1",
      languageCode: "de",
      recentPieces: ["Alte Bücher"],
      verifiedFacts: [],
      seedCaption: "Entwurf",
      crossPostCaptions: { tiktok: "Anderer Entwurf" },
    };

    it("sends the language and recent posts to the video writer and stores the final narration with the MP4", async () => {
      jobCreateMock.mockImplementation(({ data }) =>
        jobRow({ ...data, id: "video-1" }),
      );
      const script = {
        caption: "Hier kommt ein neues Buch.",
        hook: "Neu im Regal",
        voiceover: "Dein nächstes Buch wartet schon auf dich.",
      };
      const visibleText = [script.hook, "Der neue Roman", "Jetzt lesen"];
      runShortVideoHarnessMock.mockResolvedValueOnce({
        script,
        visibleText,
        mp4: Buffer.from("mp4"),
        posterPng: Buffer.from("poster"),
        contactSheetPng: Buffer.from("sheet"),
        manifest: { width: 1080, height: 1920 },
        totalUsd: 0.04,
        settledUsd: 0.04,
        durationSeconds: 14,
      });
      const startedAtMs = Date.now();
      await createShortVideoHarnessJob({
        ...videoInput,
        harnessChain: {
          startedAtMs,
          lambdaBudgetMs: 200_000,
        },
      });
      await Promise.all(waitUntilMock.mock.calls.map(([work]) => work));
      expect(runShortVideoHarnessMock).toHaveBeenCalledWith(
        expect.objectContaining({
          referenceShortVideos: false,
          deadlineMs: startedAtMs + 200_000,
          languageCode: "de",
          recentPieces: ["Alte Bücher"],
        }),
      );
      const record = studioPutSpy.mock.calls.find(([path]) =>
        path.endsWith("-piece.json"),
      );
      expect(record).toBeDefined();
      readStoredAssetBytesMock.mockResolvedValueOnce(record![1]);
      await expect(
        readPieceHarnessOutcome({ id: "video-1", projectId: "project-1" }),
      ).resolves.toMatchObject({
        script: script.voiceover,
        hookLine: script.hook,
        visibleText,
        extraSlides: [],
        copy: { caption: script.caption },
        seedCaption: "Entwurf",
        crossPostCaptions: { tiktok: "Anderer Entwurf" },
      });
    });

    it.each([false, true])(
      "only waits for brand footage before Brand Cast when using reference edits (%s)",
      async (enabled) => {
        jobCreateMock.mockImplementation(({ data }) =>
          jobRow({ ...data, id: "video-1" }),
        );
        const order: string[] = [];
        vi.mocked(loadHarnessBrandVideos).mockImplementationOnce(async () => {
          await Promise.resolve();
          order.push("footage");
          return {};
        });
        ensureBrandCastMock.mockImplementationOnce(async () => {
          order.push("cast");
          return [];
        });
        runShortVideoHarnessMock.mockRejectedValueOnce(
          new Error("stop after preparation"),
        );
        expectCoreLog("warn", "Short video harness job failed", 1);
        await createShortVideoHarnessJob({
          ...videoInput,
          brand: { businessName: "Acme Books" },
          ...(enabled
            ? { direction: { talking: true, music: true, broll: true } }
            : {}),
        });
        await Promise.all(waitUntilMock.mock.calls.map(([work]) => work));
        expect(order).toEqual(
          enabled ? ["footage", "cast"] : ["cast", "footage"],
        );
        expect(runShortVideoHarnessMock).toHaveBeenCalledWith(
          expect.objectContaining({ referenceShortVideos: enabled }),
        );
      },
    );

    it("picks one matching reference before any presenter and honours owner opt-outs", async () => {
      const reference = {
        id: "library",
        durationSec: 12,
        needsPresenter: false,
        productDemo: false,
        guide: "Colour change",
        shots: [],
        cutTimes: [4, 8],
      };
      vi.mocked(resolveShortVideoReference).mockResolvedValueOnce({
        reference,
        closing: "footage",
        music: {
          id: reference.id,
          durationSec: 12,
          cutTimes: [4, 8],
          accents: [],
          soundCard: { summary: "Quiet", sections: [], genre: [], bpm: 0 },
        },
      });
      jobCreateMock.mockImplementation(({ data }) =>
        jobRow({ ...data, id: "video-1" }),
      );
      runShortVideoHarnessMock.mockResolvedValueOnce({
        script: { caption: "Book", hook: "New", voiceover: "Open." },
        visibleText: [],
        mp4: Buffer.from("new"),
        posterPng: Buffer.from("poster"),
        contactSheetPng: Buffer.from("sheet"),
        manifest: {
          width: 1080,
          height: 1920,
          reference: { id: reference.id },
        },
        closing: "footage",
        totalUsd: 0.04,
        settledUsd: 0.04,
        durationSeconds: 12,
      });
      await createShortVideoHarnessJob({
        ...videoInput,
        brand: { businessName: "Acme" },
        direction: { talking: false, music: false, broll: false },
      });
      await Promise.all(waitUntilMock.mock.calls.map(([work]) => work));
      expect(ensureBrandCastMock).not.toHaveBeenCalled();
      expect(resolveUgcFormatForPiece).not.toHaveBeenCalled();
      expect(runShortVideoHarnessMock).toHaveBeenCalledWith(
        expect.objectContaining({
          referenceShortVideos: true,
          reference,
          closing: "footage",
          brandCharacter: null,
          loadMusicAudio: undefined,
          allowBroll: false,
          ugcFormat: null,
        }),
      );
      const record = studioPutSpy.mock.calls.find(([path]) =>
        path.endsWith("-piece.json"),
      )![1];
      expect(JSON.parse(record.toString())).toMatchObject({
        archetypeUsed: "library",
        video: { closing: "footage" },
      });
    });

    it("records the original photo consent and blocks a changed consent before download", async () => {
      const consentAt = new Date("2026-12-19T08:00:00Z");
      projectFindUniqueMock.mockResolvedValue({
        presenterFileId: "portrait",
        presenterConsentAt: new Date("2026-12-21T08:00:00Z"),
      });
      expectCoreLog("warn", "Short video harness job failed");
      await createShortVideoHarnessJob({
        ...videoInput,
        direction: {
          talking: true,
          music: false,
          broll: false,
          presenter: {
            kind: "file",
            fileId: "portrait",
            consentAt,
            actor: {
              kind: "soko_bot",
              userId: videoInput.userId,
              organizationId: null,
            },
          },
        },
      });
      await Promise.all(waitUntilMock.mock.calls.map(([work]) => work));
      expect(jobCreateMock.mock.calls[0]![0].data.presenterConsentAt).toEqual(
        consentAt,
      );
      expect(loadLiveResourcesMock).not.toHaveBeenCalled();
      expect(runShortVideoHarnessMock).not.toHaveBeenCalled();
      expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
    });

    it("reserves a stock presenter without personal photo consent", async () => {
      withCreativeRendererMock.mockRejectedValueOnce(new Error("sandbox down"));
      expectCoreLog("warn", "Short video harness job failed");
      await createShortVideoHarnessJob({
        ...videoInput,
        direction: {
          talking: true,
          music: false,
          broll: false,
          presenter: { kind: "stock", id: "jonas" },
        },
      });
      await Promise.all(waitUntilMock.mock.calls.map(([work]) => work));
      expect(jobCreateMock.mock.calls[0]![0].data).not.toHaveProperty(
        "presenterConsentAt",
      );
    });

    it("stores what a video used and has the next video differ from it", async () => {
      const result = {
        script: {
          caption: "Hier kommt ein neues Buch.",
          hook: "Neu im Regal",
          voiceover: "Dein nächstes Buch wartet schon auf dich.",
        },
        visibleText: [],
        mp4: Buffer.from("mp4"),
        posterPng: Buffer.from("poster"),
        contactSheetPng: Buffer.from("sheet"),
        manifest: { width: 1080, height: 1920 },
        totalUsd: 0.04,
        settledUsd: 0.04,
        durationSeconds: 14,
        // Asked for a card (the mocked pick); a presenter ending was made.
        closing: "presenter",
      };
      const format = {
        id: "street-interview",
        liveExamples: [
          { slug: "post-1", hookType: "question" },
          { slug: "post-2", hookType: null },
        ],
      };
      const resolveFormat = vi.mocked(resolveUgcFormatForPiece);
      resolveFormat.mockResolvedValueOnce(format as never);
      jobCreateMock.mockImplementation(({ data }) =>
        jobRow({ ...data, id: "video-1" }),
      );
      runShortVideoHarnessMock.mockResolvedValueOnce(result);
      await createShortVideoHarnessJob(videoInput);
      await Promise.all(waitUntilMock.mock.calls.map(([work]) => work));
      const record = studioPutSpy.mock.calls.find(([path]) =>
        path.endsWith("-piece.json"),
      )![1];
      expect(JSON.parse(record.toString()).video).toEqual({
        presenterId: null,
        closing: "presenter",
        hookTypes: ["question"],
        exampleSlugs: ["post-1", "post-2"],
      });

      jobCreateMock.mockImplementation(({ data }) =>
        jobRow({ ...data, id: "video-2" }),
      );
      jobFindManyMock.mockImplementation(
        async (args: { where?: { asset?: unknown } }) =>
          args.where?.asset ? [{ id: "video-1", projectId: "project-1" }] : [],
      );
      readStoredAssetBytesMock.mockResolvedValue(record);
      runShortVideoHarnessMock.mockResolvedValueOnce(result);
      await createShortVideoHarnessJob({
        ...videoInput,
        idempotencyKey: "cmo-media:v1:p2:0:short:abc1234567:h1",
      });
      await Promise.all(waitUntilMock.mock.calls.map(([work]) => work));
      jobFindManyMock.mockReset();
      readStoredAssetBytesMock.mockReset();
      expect(vi.mocked(pickShortVideoClosing)).toHaveBeenLastCalledWith(
        expect.objectContaining({ recent: ["presenter"] }),
      );
      expect(resolveFormat).toHaveBeenLastCalledWith(
        expect.objectContaining({
          recentFormatIds: ["street-interview"],
          recentHookTypes: ["question"],
          recentExampleSlugs: ["post-1", "post-2"],
        }),
      );
      expect(runShortVideoHarnessMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ recentHooks: ["Neu im Regal"] }),
      );
    });

    it.each(["budget", "run"])(
      "charges nothing for a video that failed on a %s error",
      async (kind) => {
        const { CreativeHarnessBudgetError, CreativeHarnessRunError } =
          await import("@/services/cmo-creative-harness.service");
        jobCreateMock.mockImplementation(({ data }) =>
          jobRow({ ...data, id: "video-failed" }),
        );
        runShortVideoHarnessMock.mockRejectedValueOnce(
          kind === "budget"
            ? new CreativeHarnessBudgetError("over", {
                settledUsd: 2.6,
                spentOrHeldUsd: 2.8,
                maxUsd: 2.2,
              })
            : new CreativeHarnessRunError("bad cut", 2.6),
        );
        expectCoreLog("warn", "Short video harness job failed", 1);
        await createShortVideoHarnessJob({ ...videoInput, maxUsd: 2.2 });
        await Promise.all(waitUntilMock.mock.calls.map(([work]) => work));
        expect(recordSokoBotCheckUsageMock).not.toHaveBeenCalled();
        expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
      },
    );

    it("delivers a held video for Alexa without charging Studio credits", async () => {
      jobCreateMock.mockImplementation(({ data }) => jobRow(data));
      runShortVideoHarnessMock.mockResolvedValueOnce({
        script: { caption: "New book.", hook: "New", voiceover: "Read it." },
        visibleText: [],
        mp4: Buffer.from("mp4"),
        posterPng: Buffer.from("poster"),
        contactSheetPng: Buffer.from("sheet"),
        manifest: { width: 1080, height: 1920 },
        totalUsd: 1.4,
        settledUsd: 1.4,
        durationSeconds: 14,
        reviewFindings: ["[gemini video p0 @9.4s visual_glitch] Frozen"],
      });
      expectCoreLog("warn", "Short video held for human review", 1);
      await createShortVideoHarnessJob(videoInput);
      await Promise.all(waitUntilMock.mock.calls.map(([work]) => work));
      expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
      expect(prisma.projectImageAsset.create).toHaveBeenCalled();
    });

    it("makes a remake Alexa asked for at the platform's cost: nothing quoted, nothing taken", async () => {
      jobCreateMock.mockImplementation(({ data }) => jobRow(data));
      runShortVideoHarnessMock.mockResolvedValueOnce({
        script: { caption: "New book.", hook: "New", voiceover: "Read it." },
        visibleText: [],
        mp4: Buffer.from("mp4"),
        posterPng: Buffer.from("poster"),
        contactSheetPng: Buffer.from("sheet"),
        manifest: { width: 1080, height: 1920 },
        totalUsd: 1.4,
        settledUsd: 1.4,
        durationSeconds: 14,
      });
      await createShortVideoHarnessJob({ ...videoInput, platformPaid: true });
      await Promise.all(waitUntilMock.mock.calls.map(([work]) => work));
      expect(jobCreateMock).toHaveBeenCalledWith({
        data: expect.objectContaining({ chargedCents: 0n }),
      });
      expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
      expect(prisma.projectImageAsset.create).toHaveBeenCalled();
    });

    it("fails a video with unresolved review defects without charging Studio credits", async () => {
      jobCreateMock.mockImplementation(({ data }) => jobRow(data));
      runShortVideoHarnessMock.mockRejectedValueOnce(
        new Error("No time to repair p0 defects"),
      );
      expectCoreLog("warn", "Short video harness job failed", 1);
      await createShortVideoHarnessJob(videoInput);
      await Promise.all(waitUntilMock.mock.calls.map(([work]) => work));
      expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
      expect(studioPutSpy).not.toHaveBeenCalled();
      expect(jobUpdateManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "FAILED",
            failureReason: "creative_harness_failed",
          }),
        }),
      );
    });

    it("opens a sync video's sandbox for the job's whole remaining time, past a slow cold preparation", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const startedAtMs = Date.UTC(2026, 11, 20, 12);
      vi.setSystemTime(startedAtMs);
      jobCreateMock.mockImplementation(({ data }) => jobRow(data));
      // A cold Brand Cast and format lookup take 285 s of the job.
      ensureBrandCastMock.mockImplementationOnce(async () => {
        vi.setSystemTime(startedAtMs + 285_000);
        return [];
      });
      let renderAtMs = 0;
      runShortVideoHarnessMock.mockImplementationOnce(async () => {
        renderAtMs = Date.now() + 25_000; // its first render, at 310 s
        throw new Error("stop after the render check");
      });
      expectCoreLog("warn", "Short video harness job failed", 1);
      await createShortVideoHarnessJob({
        ...videoInput,
        brand: { businessName: "Acme Books", colours: [] },
        harnessChain: { startedAtMs, lambdaBudgetMs: 680_000 },
      });
      await Promise.all(waitUntilMock.mock.calls.map(([work]) => work));
      // The sandbox is asked to live the job's whole time (600 s here, the
      // harness cap), so it outlives a render after a slow preparation;
      // `withCreativeRenderer` adds 30 s to it.
      const { timeoutMs } = withCreativeRendererMock.mock.calls[0]![1] as {
        timeoutMs: number;
      };
      expect(timeoutMs).toBe(600_000);
      expect(renderAtMs).toBe(startedAtMs + 310_000);
      expect(startedAtMs + timeoutMs).toBeGreaterThan(renderAtMs);
    });

    it("records a render sandbox outage as an outage, uncharged and before any paid preparation, so the piece retries without losing a try", async () => {
      const { CreativeRendererUnavailable } = await import(
        "@/lib/image-studio/creative-harness-renderer"
      );
      jobCreateMock.mockImplementation(({ data }) => jobRow(data));
      // The real sandbox gate refuses before `work` runs.
      withCreativeRendererMock.mockRejectedValueOnce(
        new CreativeRendererUnavailable(new Error("sandbox down")),
      );
      expectCoreLog("warn", "Short video harness job failed", 1);
      await createShortVideoHarnessJob({
        ...videoInput,
        brand: { businessName: "Acme Books", colours: [] },
      });
      await Promise.all(waitUntilMock.mock.calls.map(([work]) => work));
      // Neither paid preparation step started: no Brand Cast, no ranking.
      expect(ensureBrandCastMock).not.toHaveBeenCalled();
      expect(vi.mocked(resolveUgcFormatForPiece)).not.toHaveBeenCalled();
      expect(runShortVideoHarnessMock).not.toHaveBeenCalled();
      expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
      expect(recordSokoBotCheckUsageMock).not.toHaveBeenCalled();
      expect(studioPutSpy).not.toHaveBeenCalled();
      expect(jobUpdateManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "FAILED",
            failureReason: "provider_unreachable",
          }),
        }),
      );
    });

    it("settles eval workspaces immediately with 0 credits and stub PNG", async () => {
      isEvalWorkspaceMock
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(true);
      jobCreateMock.mockImplementation(({ data }) => jobRow(data));
      const done = jobRow({
        status: "SUCCEEDED",
        model: CREATIVE_HARNESS_MODEL,
        chargedCents: 0n,
      });
      jobFindUniqueOrThrowMock.mockResolvedValueOnce(done);

      const res = await createCreativeHarnessJob(harnessInput);
      expect(res.status).toBe("SUCCEEDED");
      expect(runCreativeHarnessMock).not.toHaveBeenCalled();
      expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
      expect(jobCreateMock).toHaveBeenCalledWith({
        data: expect.objectContaining({
          model: CREATIVE_HARNESS_MODEL,
          status: "RUNNING",
          chargedCents: 0n,
        }),
      });
    });

    it("reserves RUNNING job, stores private PNG/HTML/manifest in background, and settles clamped metered credits", async () => {
      const png = pngBytes(1600, 900);
      const hash = createHash("sha256").update(png).digest("hex");
      jobCreateMock.mockImplementation(({ data }) =>
        jobRow({ ...data, id: "job-ch-1" }),
      );
      runCreativeHarnessMock.mockResolvedValueOnce({
        png,
        html: "<div>Winner</div>",
        hash,
        width: 1600,
        height: 900,
        winningFilename: "option-b.png",
        rationale: "Cleaner hierarchy",
        review: "Mobile readable",
        winningDifference: "Larger headline",
        renders: 2,
        usedPhoto: false,
        totalUsd: 0.064,
        settledUsd: 0.064,
        backend: "browser",
        manifest: { renders: 2, totalUsd: 0.064 },
      });

      const pendingPromises: Promise<unknown>[] = [];
      waitUntilMock.mockImplementation((work: Promise<unknown>) => {
        pendingPromises.push(work);
      });

      const job = await createCreativeHarnessJob(harnessInput);
      expect(job.status).toBe("RUNNING");
      expect(job.model).toBe(CREATIVE_HARNESS_MODEL);
      expect(creativeHarnessQuoteCredits(0.25)).toBe(25);
      await Promise.all(pendingPromises);

      expect(studioPutSpy).toHaveBeenCalledWith(
        "projects/project-1/image-studio/job-ch-1-source.html",
        expect.any(Buffer),
        expect.objectContaining({
          access: "private",
          contentType: "text/html; charset=utf-8",
        }),
      );
      expect(studioPutSpy).toHaveBeenCalledWith(
        "projects/project-1/image-studio/job-ch-1-manifest.json",
        expect.any(Buffer),
        expect.objectContaining({
          access: "private",
          contentType: "application/json",
        }),
      );
      expect(studioPutSpy).toHaveBeenCalledWith(
        `projects/project-1/image-studio/job-ch-1-${hash.slice(0, 16)}`,
        png,
        expect.objectContaining({
          access: "private",
          contentType: "image/png",
        }),
      );
      // 0.064 USD * 100 credits/USD = 6.4 -> ceil = 7 credits (clamped within [1, 25]).
      expect(createTaskEventTransactionMock).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          cents: convertCreditsToCents(7),
          scope,
        }),
      );
    });

    it("charges nothing for a picture that failed with creative_harness_failed", async () => {
      const { CreativeHarnessRunError } = await import(
        "@/services/cmo-creative-harness.service"
      );
      jobCreateMock.mockImplementation(({ data }) =>
        jobRow({ ...data, id: "job-ch-fail" }),
      );
      runCreativeHarnessMock.mockRejectedValueOnce(
        new CreativeHarnessRunError("loop exhausted", 0.032),
      );
      const pendingPromises: Promise<unknown>[] = [];
      waitUntilMock.mockImplementation((work: Promise<unknown>) => {
        pendingPromises.push(work);
      });

      expectCoreLog("warn", "Creative harness job failed", 1);
      await createCreativeHarnessJob(harnessInput);
      await Promise.all(pendingPromises);

      expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
      expect(jobUpdateManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "FAILED",
            failureReason: "creative_harness_failed",
          }),
        }),
      );
      expect(recordSokoBotCheckUsageMock).not.toHaveBeenCalled();
    });

    it("charges nothing when the finished picture could not be stored", async () => {
      const png = Buffer.from("fake-png-bytes");
      jobCreateMock.mockImplementation(({ data }) =>
        jobRow({ ...data, id: "job-ch-blob-fail" }),
      );
      runCreativeHarnessMock.mockResolvedValueOnce({
        png,
        html: "<div>ok</div>",
        hash: "b".repeat(64),
        width: 400,
        height: 300,
        winningFilename: "option-b.png",
        rationale: "Clearer",
        review: "Good",
        winningDifference: "Contrast",
        renders: 2,
        usedPhoto: false,
        totalUsd: 0.051,
        settledUsd: 0.051,
        backend: "browser",
        manifest: { renders: 2, totalUsd: 0.051 },
      });
      studioPutSpy.mockRejectedValueOnce(new Error("blob storage unavailable"));
      const pendingPromises: Promise<unknown>[] = [];
      waitUntilMock.mockImplementation((work: Promise<unknown>) => {
        pendingPromises.push(work);
      });

      expectCoreLog("warn", "Creative harness job failed", 1);
      await createCreativeHarnessJob(harnessInput);
      await Promise.all(pendingPromises);

      expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
      expect(jobUpdateManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "FAILED",
            failureReason: "creative_harness_failed",
          }),
        }),
      );
      expect(recordSokoBotCheckUsageMock).not.toHaveBeenCalled();
    });

    it("enforces CMO_CREATIVE_HARNESS_CONCURRENT_JOBS cap before creating a job", async () => {
      jobCountMock.mockResolvedValueOnce(2);
      await expect(createCreativeHarnessJob(harnessInput)).rejects.toThrow(
        /already has 2 creative designs running/,
      );
      expect(jobCreateMock).not.toHaveBeenCalled();
    });

    it.each([
      ["a sync, up to 600 s", 740_000, 10_000, 600_000],
      ["a 300 s invocation, what is left of its 240 s", undefined, 0, 240_000],
    ])(
      "gives a picture started by %s",
      async (_name, lambdaBudgetMs, age, limit) => {
        jobCreateMock.mockImplementation(({ data }) =>
          jobRow({ ...data, id: "job-ch-limit" }),
        );
        runCreativeHarnessMock.mockRejectedValueOnce(new Error("stop here"));
        const pendingPromises: Promise<unknown>[] = [];
        waitUntilMock.mockImplementation((work: Promise<unknown>) => {
          pendingPromises.push(work);
        });
        expectCoreLog("warn", "Creative harness job failed", 1);
        await createCreativeHarnessJob({
          ...harnessInput,
          harnessChain: { startedAtMs: Date.now() - age, lambdaBudgetMs },
        });
        await Promise.all(pendingPromises);

        const { timeoutMs } = runCreativeHarnessMock.mock.calls[0]![0];
        expect(timeoutMs).toBeGreaterThan(limit - 5_000);
        expect(timeoutMs).toBeLessThanOrEqual(limit);
      },
    );

    it("clamps runCreativeHarness timeoutMs to remaining Lambda budget and forwards harnessChain into nudgeCmoMonth", async () => {
      const startedAtMs = Date.now() - 150_000;
      const harnessChain = { startedAtMs };
      const cmoIdempotencyKey = "cmo-media:v1:piece-1:0:image:key:h1";
      const cmoHarnessRow = jobRow({
        id: "job-ch-budget",
        model: CREATIVE_HARNESS_MODEL,
        status: "RUNNING",
        idempotencyKey: cmoIdempotencyKey,
        projectId: "project-1",
        workspaceId: "workspace-1",
      });
      jobCreateMock.mockResolvedValueOnce(cmoHarnessRow);
      jobFindUniqueMock
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(cmoHarnessRow);
      const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);
      runCreativeHarnessMock.mockResolvedValueOnce({
        png,
        html: "<div>ok</div>",
        hash: "fedcba9876543210fedcba9876543210",
        width: 1080,
        height: 1080,
        totalUsd: 0.05,
        settledUsd: 0.05,
        manifest: {
          model: "openai/gpt-6.2-sol",
          photoModel: "meta/muse-image-1.0",
          backend: "browser",
          width: 1080,
          height: 1080,
          renders: 2,
          usedPhoto: false,
          winningFilename: "v2.png",
          rationale: "Clean",
          review: "Good",
          winningDifference: "Better contrast",
          totalUsd: 0.05,
          settledUsd: 0.05,
          charges: [],
          decisions: [],
        },
      });
      const pendingPromises: Promise<unknown>[] = [];
      waitUntilMock.mockImplementation((work: Promise<unknown>) => {
        pendingPromises.push(work);
      });

      await createCreativeHarnessJob({
        ...harnessInput,
        idempotencyKey: cmoIdempotencyKey,
        harnessChain,
      });
      // Drain both the harness work and the chained nudgeCmoMonth work.
      while (pendingPromises.length > 0) {
        const batch = pendingPromises.splice(0, pendingPromises.length);
        await Promise.all(batch);
      }

      const call = runCreativeHarnessMock.mock.calls[0]?.[0];
      expect(call?.timeoutMs).toBeGreaterThanOrEqual(30_000);
      expect(call?.timeoutMs).toBeLessThanOrEqual(90_000);
      expect(startCmoProductionMock).toHaveBeenCalledWith("project-1", {
        harnessChain,
      });
    });

    it("loads namedReferenceFiles under semantic filenames, skips failed optional downloads, and passes assetDescriptions to runCreativeHarness", async () => {
      const sharpMod = (await import("sharp")).default;
      const logoBytes = await sharpMod({
        create: {
          width: 120,
          height: 40,
          channels: 4,
          background: { r: 20, g: 20, b: 20, alpha: 1 },
        },
      })
        .png()
        .toBuffer();
      const siteBytes = await sharpMod({
        create: {
          width: 400,
          height: 250,
          channels: 4,
          background: { r: 240, g: 240, b: 240, alpha: 1 },
        },
      })
        .png()
        .toBuffer();

      loadLiveResourcesMock.mockImplementation(
        async (input: { resourceIds?: string[] }) => {
          const rows: Record<string, unknown>[] = [];
          for (const id of input.resourceIds ?? []) {
            if (id === "file-logo") {
              rows.push({
                id: "file-logo",
                displayName: "logo.png",
                sourceKind: FileSourceKind.DRIVE_UPLOAD,
                sourceId: "drive/logo.png",
                mimeType: "image/png",
                sizeBytes: logoBytes.byteLength,
              });
            } else if (id === "file-site") {
              rows.push({
                id: "file-site",
                displayName: "site.jpg",
                sourceKind: FileSourceKind.DRIVE_UPLOAD,
                sourceId: "drive/site.jpg",
                mimeType: "image/jpeg",
                sizeBytes: siteBytes.byteLength,
              });
            }
          }
          return rows;
        },
      );
      driveHeadMock.mockImplementation(async (pathname: string) => ({
        pathname,
        size: 1000,
        access: "public",
        url: `https://blob.example/${pathname}`,
      }));
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async (inputUrl) => {
          const url = String(inputUrl);
          const body = url.includes("logo") ? logoBytes : siteBytes;
          return new Response(new Uint8Array(body), {
            status: 200,
            headers: { "content-type": "image/png" },
          });
        });

      const outPng = Buffer.from("fake-out-png");
      const hash = createHash("sha256").update(outPng).digest("hex");
      jobCreateMock.mockImplementation(({ data }) =>
        jobRow({ ...data, id: "job-ch-named" }),
      );
      runCreativeHarnessMock.mockResolvedValueOnce({
        png: outPng,
        html: "<div>ok</div>",
        hash,
        width: 1080,
        height: 1350,
        winningFilename: "a.png",
        rationale: "Uses logo and screenshot",
        review: "Clean",
        winningDifference: "Real proof",
        renders: 2,
        usedPhoto: false,
        totalUsd: 0.04,
        settledUsd: 0.04,
        backend: "browser",
        manifest: { renders: 2, totalUsd: 0.04 },
      });

      const pendingPromises: Promise<unknown>[] = [];
      waitUntilMock.mockImplementation((work: Promise<unknown>) => {
        pendingPromises.push(work);
      });

      expectCoreLog(
        "warn",
        "Skipped optional creative harness reference asset that failed to load",
        1,
      );
      try {
        await createCreativeHarnessJob({
          ...harnessInput,
          referenceFileIds: ["file-site"],
          namedReferenceFiles: [
            {
              name: "logo.png",
              fileId: "file-logo",
              description: "Official brand logo mark",
            },
            {
              name: "site-1.png",
              fileId: "file-site",
              description: "Real product/website capture: Homepage",
            },
            {
              name: "photo-1.png",
              fileId: "file-missing",
              description: "Real brand photo: Missing file",
            },
          ],
        });
        await Promise.all(pendingPromises);
      } finally {
        fetchSpy.mockRestore();
      }

      expect(runCreativeHarnessMock).toHaveBeenCalledWith(
        expect.objectContaining({
          assets: expect.objectContaining({
            "logo.png": expect.any(Buffer),
            "site-1.png": expect.any(Buffer),
          }),
          assetDescriptions: {
            "logo.png": "Official brand logo mark",
            "site-1.png": "Real product/website capture: Homepage",
          },
        }),
      );
      const passedAssets = runCreativeHarnessMock.mock.calls[0]?.[0]
        ?.assets as Record<string, Buffer>;
      expect(passedAssets["photo-1.png"]).toBeUndefined();
      // file-site was already loaded as site-1.png, so it must not duplicate as ref-1.png.
      expect(passedAssets["ref-1.png"]).toBeUndefined();
    });
  });
  it("persists the chosen model before submitting the model-specific payload", async () => {
    const stored = jobRow({
      model: "fal-ai/flux-2-pro",
      settings: { ...BASE_INPUT.settings, aspectRatio: "2:3" },
    });
    jobCreateMock.mockResolvedValue(stored);
    jobFindUniqueOrThrowMock.mockResolvedValue(stored);
    submitToQueueMock.mockResolvedValue({
      kind: "queued",
      requestId: "fal-123",
    });
    await createImageJob({
      ...BASE_INPUT,
      modelId: "flux-2-pro",
      settings: { ...BASE_INPUT.settings, aspectRatio: "2:3" },
    });
    expect(jobCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          model: "fal-ai/flux-2-pro",
          settings: expect.objectContaining({ aspectRatio: "2:3" }),
        }),
      }),
    );
    expect(submitToQueueMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "fal-ai/flux-2-pro",
        input: expect.objectContaining({
          image_size: { width: 672, height: 1024 },
        }),
      }),
    );
    expect(submitToQueueMock.mock.calls[0][0].input).not.toHaveProperty(
      "resolution",
    );
  });

  it("takes the edit endpoint for a job whose only reference is a library style", async () => {
    // The generate endpoint refuses the style reference it is then sent.
    // This row has no library store to read from, so sending stops early.
    expectCoreLogWhys("warn", "An image generation failed before it was sent", [
      "Preparing the request for the image provider threw",
    ]);
    const stored = jobRow({ model: "google/nano-banana-2.1/edit" });
    jobCreateMock.mockResolvedValue(stored);
    jobFindUniqueOrThrowMock.mockResolvedValue(stored);
    await createImageJob({
      ...BASE_INPUT,
      modelId: "nano-banana-2-1",
      referenceLibraryIds: ["0199c1f0-0000-7000-8000-000000000001"],
    });
    expect(jobCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          kind: "EDIT",
          model: "google/nano-banana-2.1/edit",
        }),
      }),
    );
  });

  it("sends only the provider fields the chosen endpoint declares", async () => {
    // `num_images` and `limit_generations` are Gemini's fields. Sending them to
    // a model that never declared them is a 422 on a generation that would
    // otherwise have worked.
    const stored = jobRow({ model: "fal-ai/flux-2-pro" });
    jobCreateMock.mockResolvedValue(stored);
    jobFindUniqueOrThrowMock.mockResolvedValue(stored);
    submitToQueueMock.mockResolvedValue({ kind: "queued", requestId: "fal-1" });
    await createImageJob({ ...BASE_INPUT, modelId: "flux-2-pro" });
    const input = submitToQueueMock.mock.calls[0]![0].input;
    expect(input).not.toHaveProperty("num_images");
    expect(input).not.toHaveProperty("limit_generations");
    expect(input).not.toHaveProperty("aspect_ratio");
    expect(input).toHaveProperty("image_size");
  });

  it.each([
    { modelId: "unverified-model" },
    {
      modelId: "flux-2-pro",
      settings: { ...BASE_INPUT.settings, outputFormat: "webp" },
    },
    {
      modelId: "gemini-pro",
      settings: { ...BASE_INPUT.settings, resolution: "0.5K" },
    },
  ])(
    "rejects incompatible model settings before reserving or spending",
    async (invalid) => {
      await expect(
        createImageJob({ ...BASE_INPUT, ...invalid }),
      ).rejects.toMatchObject({ status: 422 });
      expect(jobCreateMock).not.toHaveBeenCalled();
      expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
      expect(submitToQueueMock).not.toHaveBeenCalled();
      expect(uploadReferenceMock).not.toHaveBeenCalled();
    },
  );

  it("classifies a definite provider refusal as failed and therefore retryable", async () => {
    const refusals = expectCoreLogWhys(
      "warn",
      "The image provider refused a generation",
      ["fal answered the submission with a rejection"],
    );
    submitToQueueMock.mockResolvedValue({
      kind: "rejected",
      status: 422,
      message: "prompt rejected: SECRET-PROMPT-SENTINEL",
    });

    const job = await createImageJob(BASE_INPUT);

    // The provider's message can quote the prompt: only its status is logged.
    expect(refusals[0]?.event).toMatchObject({
      imageJobs: [{ id: "job-1", provider: { name: "fal", status: 422 } }],
    });
    expect(JSON.stringify(coreLogEvents())).not.toContain(
      "SECRET-PROMPT-SENTINEL",
    );

    expect(job.status).toBe("FAILED");
    expect(jobUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
  });

  it("does not send if the sweep closed the job during preparation", async () => {
    jobUpdateManyMock
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    jobFindUniqueOrThrowMock
      .mockResolvedValueOnce(jobRow())
      .mockResolvedValueOnce(
        jobRow({ status: "FAILED", failureReason: "abandoned_before_send" }),
      );

    expect((await createImageJob(BASE_INPUT)).status).toBe("FAILED");
    expect(submitToQueueMock).not.toHaveBeenCalled();
  });

  it("classifies a lost answer as uncertain, never as failed", async () => {
    expectCoreLogWhys(
      "warn",
      "Could not tell whether the image provider received a generation",
      ["The submission to fal ended without a clear answer"],
    );
    submitToQueueMock.mockImplementationOnce(async () => {
      expect(jobUpdateManyMock).toHaveBeenLastCalledWith({
        where: expect.objectContaining({
          id: "job-1",
          submitAttempts: 1,
          AND: { falRequestId: null },
        }),
        data: expect.objectContaining({
          status: "SUBMITTING",
          submittedAt: expect.any(Date),
          submitLeaseAt: expect.any(Date),
        }),
      });
      return {
        kind: "uncertain",
        message: "The operation timed out: SECRET-PROMPT-SENTINEL",
      };
    });

    const job = await createImageJob(BASE_INPUT);
    expect(JSON.stringify(coreLogEvents())).not.toContain(
      "SECRET-PROMPT-SENTINEL",
    );

    // The distinction is the whole point: a retry here could be a second
    // charge, so it must not look like an ordinary failure.
    expect(job.status).toBe("SUBMISSION_UNCERTAIN");
    const written = jobUpdateMock.mock.calls[0]![0].data;
    expect(written.status).toBe("SUBMISSION_UNCERTAIN");
    // Not settled: the row stays in the hourly spend window, because it may
    // represent money.
    expect(written).not.toHaveProperty("settledAt");
  });

  it("returns the existing job for a replayed idempotency key without calling fal", async () => {
    jobFindUniqueMock.mockResolvedValue(
      jobRow({
        status: "QUEUED",
        parentAssetId: "asset-1",
        batchSlotId: "slot-1",
      }),
    );

    const job = await createImageJob(BASE_INPUT);

    expect(job.status).toBe("QUEUED");
    expect(jobCreateMock).not.toHaveBeenCalled();
    expect(submitToQueueMock).not.toHaveBeenCalled();
    expect(snapshotUpsertMock).not.toHaveBeenCalled();
    expect(adEventCreateMock).not.toHaveBeenCalled();
  });

  it("records the refinement without replacing a batch slot before delivery", async () => {
    jobCreateMock.mockResolvedValue(
      jobRow({ parentAssetId: "asset-1", batchSlotId: "slot-1" }),
    );
    adEventCreateMock.mockRejectedValue(new Error("event store unavailable"));
    submitToQueueMock.mockResolvedValue({ kind: "queued", requestId: "fal-1" });

    await expect(createImageJob(BASE_INPUT)).resolves.toMatchObject({
      status: "QUEUED",
    });

    expect(adEventCreateMock).toHaveBeenNthCalledWith(1, {
      data: {
        workspaceId: BASE_INPUT.workspaceId,
        assetId: "asset-1",
        userId: BASE_INPUT.userId,
        type: "refined",
        meta: { jobId: "job-1" },
      },
    });
    expect(adEventCreateMock).toHaveBeenCalledTimes(1);
  });

  it("persists the selected product and batch independently of provider settings", async () => {
    jobUpdateManyMock.mockResolvedValueOnce({ count: 0 });

    await createImageJob({
      ...BASE_INPUT,
      product: { id: "product-a", name: "Clay mug" },
      batchId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    });

    expect(jobCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        productId: "product-a",
        productName: "Clay mug",
        batchId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        settings: BASE_INPUT.settings,
      }),
    });
    expect(assetFindFirstMock).not.toHaveBeenCalled();
  });

  it("inherits the product without copying prompt context from a parent image", async () => {
    assetFindFirstMock.mockResolvedValueOnce({
      job: {
        productId: "product-a",
        productName: "Clay mug",
        templateId: "social-post",
        creativeDirection: "lifestyle",
        variationIndex: 2,
      },
    });
    jobUpdateManyMock.mockResolvedValueOnce({ count: 0 });

    await createImageJob({ ...BASE_INPUT, parentAssetId: "parent-a" });

    expect(assetFindFirstMock).toHaveBeenCalledWith({
      where: { id: "parent-a", projectId: BASE_INPUT.projectId },
      select: {
        job: {
          select: {
            productId: true,
            productName: true,
            referenceFileIds: true,
          },
        },
      },
    });
    expect(jobCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        productId: "product-a",
        productName: "Clay mug",
      }),
    });
    const data = jobCreateMock.mock.lastCall?.[0]?.data;
    expect(data).not.toHaveProperty("templateId");
    expect(data).not.toHaveProperty("creativeDirection");
    expect(data).not.toHaveProperty("variationIndex");
  });

  const photoInput = {
    ...BASE_INPUT,
    modelId: "flux-2-pro",
    referenceFileIds: ["file-1"],
    referenceFileActor: {
      userId: BASE_INPUT.userId,
      organizationId: null,
      kind: "interactive",
    },
  } satisfies Parameters<typeof createImageJob>[0];

  it.each([
    { visible: true, references: ["parent-a"], expected: ["file-1"] },
    { visible: false, references: ["parent-a"], expected: [] },
    {
      visible: true,
      references: ["parent-a", "other-a", "other-b", "other-c"],
      expected: [],
    },
  ])(
    "reuses an accessible original photo only if the edit has room ($visible, $references)",
    async ({ visible, references, expected }) => {
      jobUpdateManyMock.mockResolvedValueOnce({ count: 0 });
      assetFindFirstMock.mockResolvedValueOnce({
        job: {
          productId: "product-a",
          productName: "Clay mug",
          referenceFileIds: ["file-1"],
        },
      });
      if (references.length === 1) {
        loadLiveResourcesMock.mockResolvedValueOnce(
          visible
            ? [
                {
                  id: "file-1",
                  sourceKind: FileSourceKind.DRIVE_UPLOAD,
                  mimeType: "image/jpeg",
                  sizeBytes: 2,
                },
              ]
            : [],
        );
      }

      await createImageJob({
        ...photoInput,
        referenceFileIds: undefined,
        parentAssetId: "parent-a",
        referenceAssetIds: references,
        reuseParentPhotoIfAvailable: true,
      });

      expect(jobCreateMock).toHaveBeenCalledWith({
        data: expect.objectContaining({
          referenceAssetIds: references,
          referenceFileIds: expected,
        }),
      });
      if (references.length === 1) {
        expect(loadLiveResourcesMock).toHaveBeenCalledWith(
          {
            workspaceId: BASE_INPUT.workspaceId,
            actor: photoInput.referenceFileActor,
            resourceIds: ["file-1"],
          },
          expect.any(Object),
        );
      } else {
        expect(loadLiveResourcesMock).not.toHaveBeenCalled();
      }
    },
  );

  it("refuses a new photo request when the file is not visible to the caller", async () => {
    loadLiveResourcesMock.mockResolvedValueOnce([]);

    await expect(createImageJob(photoInput)).rejects.toMatchObject({
      status: 404,
    });
    expect(loadLiveResourcesMock).toHaveBeenCalledWith(
      {
        workspaceId: BASE_INPUT.workspaceId,
        actor: photoInput.referenceFileActor,
        resourceIds: ["file-1"],
      },
      expect.any(Object),
    );
    expect(jobCreateMock).not.toHaveBeenCalled();
    expect(submitToQueueMock).not.toHaveBeenCalled();
  });

  it("applies the Studio reference cap before buying a job", async () => {
    await expect(
      createImageJob({
        ...photoInput,
        modelId: "muse-image",
        referenceAssetIds: ["asset-1", "asset-2", "asset-3", "asset-4"],
      }),
    ).rejects.toMatchObject({ status: 422 });
    expect(loadLiveResourcesMock).not.toHaveBeenCalled();
    expect(jobCreateMock).not.toHaveBeenCalled();
    expect(submitToQueueMock).not.toHaveBeenCalled();
  });

  it.each([
    { idempotencyKey: "key-abcdefgh", kind: "interactive" },
    { idempotencyKey: "soko-bot:turn-id:tool-call-id", kind: "soko_bot" },
    { idempotencyKey: "cmo-media:version-id:piece-id", kind: "soko_bot" },
  ])(
    "blocks a recovered job without photo access ($idempotencyKey)",
    async ({ idempotencyKey, kind }) => {
      expectCoreLogWhys(
        "warn",
        "An image generation failed before it was sent",
        ["Preparing the request for the image provider threw"],
      );
      const now = new Date("2026-11-10T12:00:00Z");
      const pending = jobRow({
        createdAt: new Date("2026-11-10T11:58:00Z"),
        idempotencyKey,
        kind: "EDIT",
        model: DEFAULT_IMAGE_ENDPOINT_EDIT,
        referenceFileIds: ["file-1"],
      });
      requireProjectAccessMock.mockResolvedValueOnce({
        projectId: BASE_INPUT.projectId,
        workspaceId: BASE_INPUT.workspaceId,
        userId: BASE_INPUT.userId,
        organizationId: "organization-1",
      });
      jobFindManyMock.mockResolvedValueOnce([pending]);
      jobFindUniqueOrThrowMock.mockResolvedValueOnce(pending);
      loadLiveResourcesMock.mockResolvedValueOnce([]);

      await recoverUnclaimedReservations({ now });

      expect(loadLiveResourcesMock).toHaveBeenCalledWith(
        {
          workspaceId: BASE_INPUT.workspaceId,
          actor: {
            kind,
            userId: BASE_INPUT.userId,
            organizationId: "organization-1",
          },
          resourceIds: ["file-1"],
        },
        expect.any(Object),
      );
      expect(driveHeadMock).not.toHaveBeenCalled();
      expect(uploadReferenceMock).not.toHaveBeenCalled();
      expect(submitToQueueMock).not.toHaveBeenCalled();
      expect(jobUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "FAILED",
            failureReason: "reference_not_sendable",
          }),
        }),
      );
    },
  );

  it("returns a photo job on replay after the reference is removed", async () => {
    jobFindUniqueMock.mockResolvedValue(
      jobRow({ status: "QUEUED", referenceFileIds: ["file-1"] }),
    );

    await expect(createImageJob(photoInput)).resolves.toMatchObject({
      status: "QUEUED",
      referenceFileIds: ["file-1"],
    });
    expect(loadLiveResourcesMock).not.toHaveBeenCalled();
    expect(jobCreateMock).not.toHaveBeenCalled();
    expect(submitToQueueMock).not.toHaveBeenCalled();
  });

  it("does not reach fal when another caller already holds the submission lease", async () => {
    // The conditional update matched nothing: someone else moved the row out
    // of PENDING first.
    jobUpdateManyMock.mockResolvedValue({ count: 0 });
    jobFindUniqueMock
      .mockResolvedValueOnce(null) // the idempotency lookup
      .mockResolvedValueOnce(jobRow({ status: "SUBMITTING" }));

    const job = await createImageJob(BASE_INPUT);

    expect(submitToQueueMock).not.toHaveBeenCalled();
    expect(job.status).toBe("SUBMITTING");
  });

  it("refuses to generate before spending anything when there is no private store", async () => {
    expectCoreLogWhys(
      "error",
      "Refused an image studio request, because its private storage is not configured",
      [
        "IMAGE_STUDIO_BLOB_READ_WRITE_TOKEN is unset, and the studio never falls back to the shared public store named by BLOB_READ_WRITE_TOKEN",
      ],
    );
    // Checked ahead of the reservation and the provider call, because the
    // alternative is paying fal for an image the studio is not allowed to
    // keep — which is exactly what happened when settlement was the only place
    // storage was checked. The shared public token is still set here: it is
    // not an acceptable substitute and must not be treated as one.
    getEnvMock.mockReturnValue({
      FAL_KEY: "k",
      BLOB_READ_WRITE_TOKEN: "shared-public-store-token",
    });

    const refusal = await createImageJob(BASE_INPUT).catch(
      (error: unknown) => error,
    );
    expect(refusal).toMatchObject({ status: 503 });
    // Says what happened, not how the deployment is configured: an env var
    // name is useless to the reader and useful to a prober.
    expect(String((refusal as Error).message)).not.toContain(
      "IMAGE_STUDIO_BLOB",
    );
    expect(jobCreateMock).not.toHaveBeenCalled();
    expect(submitToQueueMock).not.toHaveBeenCalled();
  });

  it("refuses a new generation past the per-project concurrency limit", async () => {
    jobCountMock.mockResolvedValue(3);

    await expect(createImageJob(BASE_INPUT)).rejects.toMatchObject({
      status: 429,
    });
    expect(jobCreateMock).not.toHaveBeenCalled();
    expect(submitToQueueMock).not.toHaveBeenCalled();
  });

  it("refuses past the per-user hourly limit", async () => {
    jobCountMock
      .mockResolvedValueOnce(0) // project in-flight
      .mockResolvedValueOnce(40); // user this hour

    await expect(createImageJob(BASE_INPUT)).rejects.toMatchObject({
      status: 429,
    });
    expect(submitToQueueMock).not.toHaveBeenCalled();
  });

  it("checks the eval registry before the reservation, never with a second client inside it", async () => {
    const inside: boolean[] = [];
    isEvalWorkspaceMock.mockImplementationOnce(async () => {
      inside.push(observation.reserving);
      return false;
    });
    jobCountMock.mockResolvedValueOnce(0).mockResolvedValueOnce(40);
    await expect(createImageJob(BASE_INPUT)).rejects.toMatchObject({
      status: 429,
    });
    expect(inside).toEqual([false]);
  });

  it("leaves the month's own pictures and other video shapes out of the owner's hourly count", async () => {
    // cmo-post-with-picture on mainnet, 2026-11-25: a month's 46 pictures
    // used the owner's 40 an hour, and the picture asked for in chat failed.
    await createImageJob(BASE_INPUT);
    expect(jobCountMock).toHaveBeenLastCalledWith({
      where: expect.objectContaining({
        requestedByUserId: "user-1",
        NOT: [
          { idempotencyKey: { startsWith: "cmo-media:" } },
          { idempotencyKey: { startsWith: "cmo-commercial:" } },
          { idempotencyKey: { startsWith: "retired:cmo-commercial:" } },
          { idempotencyKey: { startsWith: "video-shape:" } },
        ],
      }),
    });
  });

  it("leaves other video shapes out of the project's slots: they ask no provider", async () => {
    await createImageJob(BASE_INPUT);
    expect(jobCountMock).toHaveBeenCalledWith({
      where: expect.objectContaining({
        projectId: "project-1",
        NOT: { idempotencyKey: { startsWith: "video-shape:" } },
      }),
    });
  });

  it("gives Core's month media twelve at a time and no hourly cap", async () => {
    // The approved plan bounds a month; NMKR's 34 pictures in 37 minutes
    // ran into a person's 40 an hour.
    jobCountMock.mockResolvedValue(11);
    await createImageJob({ ...BASE_INPUT, forCmoMonth: true });
    expect(jobCreateMock).toHaveBeenCalledTimes(1);
    // Only the project's jobs in flight are counted, never the hour's.
    expect(jobCountMock).toHaveBeenCalledTimes(1);

    jobCreateMock.mockClear();
    jobCountMock.mockResolvedValue(12);
    await expect(
      createImageJob({ ...BASE_INPUT, forCmoMonth: true }),
    ).rejects.toMatchObject({ status: 429 });
    expect(jobCreateMock).not.toHaveBeenCalled();
  });

  it("routes a refinement to the edit endpoint with the reference attached", async () => {
    jobCreateMock.mockImplementation(async ({ data }) =>
      jobRow({
        kind: data.kind,
        model: data.model,
        referenceAssetIds: data.referenceAssetIds,
        parentAssetId: data.parentAssetId,
      }),
    );
    jobFindUniqueOrThrowMock.mockResolvedValue(
      jobRow({
        kind: "EDIT",
        model: DEFAULT_IMAGE_ENDPOINT_EDIT,
        referenceAssetIds: ["asset-1"],
        parentAssetId: "asset-1",
      }),
    );
    assetFindManyMock.mockResolvedValue([
      {
        id: "asset-1",
        blobPathname: "p",
        contentType: "image/png",
        bytes: 1000,
      },
    ]);
    readAssetBytesMock.mockResolvedValue(new Uint8Array([1, 2, 3]));
    uploadReferenceMock.mockResolvedValue("https://v3b.fal.media/files/x.png");
    submitToQueueMock.mockResolvedValue({ kind: "queued", requestId: "fal-1" });

    await createImageJob({
      ...BASE_INPUT,
      referenceAssetIds: ["asset-1"],
      parentAssetId: "asset-1",
    });

    expect(jobCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          kind: "EDIT",
          model: DEFAULT_IMAGE_ENDPOINT_EDIT,
        }),
      }),
    );
    // The base endpoint silently ignores `image_urls`, so a refinement sent
    // there would quietly become an unrelated fresh image.
    expect(submitToQueueMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: DEFAULT_IMAGE_ENDPOINT_EDIT,
        input: expect.objectContaining({
          image_urls: ["https://v3b.fal.media/files/x.png"],
        }),
      }),
    );
    expect(adEventCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({ assetId: "asset-1", type: "refined" }),
    });
    expect(adEventCreateMock).toHaveBeenCalledTimes(1);
  });

  it("tries a reference File once more when its download fails", async () => {
    jobCreateMock.mockImplementation(async ({ data }) =>
      jobRow({
        kind: data.kind,
        model: data.model,
        referenceFileIds: data.referenceFileIds,
      }),
    );
    jobFindUniqueOrThrowMock.mockResolvedValue(
      jobRow({
        kind: "EDIT",
        model: DEFAULT_IMAGE_ENDPOINT_EDIT,
        referenceFileIds: ["file-1"],
      }),
    );
    loadLiveResourcesMock.mockResolvedValueOnce([
      {
        id: "file-1",
        sourceKind: "DRIVE_UPLOAD",
        sourceId: "drive/w/dashboard.jpg",
        mimeType: "image/jpeg",
      },
    ]);
    driveHeadMock.mockResolvedValue({
      access: "public",
      url: "https://store.public.blob.vercel-storage.com/drive/w/dashboard.jpg",
      size: 1,
    });
    // Our own blob store, read without the SSRF guard its bot check refuses.
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(
        new Response(new Uint8Array([1]), {
          headers: { "content-type": "image/jpeg" },
        }),
      );
    uploadReferenceMock.mockResolvedValue("https://v3b.fal.media/files/d.jpg");
    submitToQueueMock.mockResolvedValue({ kind: "queued", requestId: "fal-4" });

    await createImageJob({ ...BASE_INPUT, referenceFileIds: ["file-1"] });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(ssrfSafeFetchMock).not.toHaveBeenCalled();
    fetchMock.mockRestore();
    expect(submitToQueueMock).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          image_urls: ["https://v3b.fal.media/files/d.jpg"],
        }),
      }),
    );
  });

  it.each([
    {
      brandReferenceCount: 0,
      guidance:
        "Use the last reference image for the advertised product's appearance. Keep its shape, colors, materials, packaging, and any legible label text",
    },
    {
      brandReferenceCount: 1,
      guidance: "Use the supplied brand images as visual references",
    },
  ])(
    "sends the uploaded reference after the source ad with the correct role ($brandReferenceCount brand images)",
    async ({ brandReferenceCount, guidance }) => {
      jobCreateMock.mockImplementation(async ({ data }) =>
        jobRow({
          kind: data.kind,
          model: data.model,
          referenceAssetIds: data.referenceAssetIds,
          referenceFileIds: data.referenceFileIds,
        }),
      );
      jobFindUniqueOrThrowMock.mockResolvedValue(
        jobRow({
          kind: "EDIT",
          brandReferenceCount,
          model: DEFAULT_IMAGE_ENDPOINT_EDIT,
          referenceAssetIds: ["asset-1"],
          referenceFileIds: ["file-1"],
        }),
      );
      assetFindManyMock.mockResolvedValueOnce([
        {
          id: "asset-1",
          blobPathname: "private/source.png",
          bytes: 2,
          contentType: "image/png",
        },
      ]);
      readAssetBytesMock.mockResolvedValueOnce(new Uint8Array([3, 4]));
      loadLiveResourcesMock.mockResolvedValueOnce([
        {
          id: "file-1",
          sourceKind: "DRIVE_UPLOAD",
          sourceId: "drive/w/leggings.jpg",
          mimeType: "image/jpeg",
        },
      ]);
      driveHeadMock.mockResolvedValue({
        access: "private",
        url: "https://store.private.blob.vercel-storage.com/drive/w/leggings.jpg",
        size: 2,
      });
      const signedUrl = "https://store.private.blob.vercel-storage.com/signed";
      driveReadUrlMock.mockResolvedValue(signedUrl);
      const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response(new Uint8Array([1, 2]), {
          headers: { "content-type": "image/jpeg" },
        }),
      );
      uploadReferenceMock
        .mockResolvedValueOnce("https://v3b.fal.media/files/source.png")
        .mockResolvedValueOnce("https://v3b.fal.media/files/l.jpg");
      submitToQueueMock.mockResolvedValue({
        kind: "queued",
        requestId: "fal-3",
      });

      await createImageJob({
        ...BASE_INPUT,
        brandReferenceCount,
        referenceAssetIds: ["asset-1"],
        referenceFileIds: ["file-1"],
      });

      expect(jobCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            kind: "EDIT",
            referenceFileIds: ["file-1"],
            prompt: BASE_INPUT.prompt,
          }),
        }),
      );
      expect(loadLiveResourcesMock).toHaveBeenCalledWith(
        {
          workspaceId: BASE_INPUT.workspaceId,
          actor: photoInput.referenceFileActor,
          resourceIds: ["file-1"],
        },
        expect.any(Object),
      );
      expect(driveReadUrlMock).toHaveBeenCalledWith("drive/w/leggings.jpg");
      expect(fetchMock).toHaveBeenCalledWith(signedUrl, expect.any(Object));
      expect(snapshotUpsertMock.mock.calls[0]![0].create.finalPrompt).toBe(
        submitToQueueMock.mock.calls[0]![0].input.prompt,
      );
      expect(submitToQueueMock).toHaveBeenCalledWith(
        expect.objectContaining({
          model: DEFAULT_IMAGE_ENDPOINT_EDIT,
          input: expect.objectContaining({
            image_urls: [
              "https://v3b.fal.media/files/source.png",
              "https://v3b.fal.media/files/l.jpg",
            ],
            prompt: expect.stringContaining(guidance),
          }),
        }),
      );
      if (brandReferenceCount)
        expect(submitToQueueMock.mock.calls[0]![0].input.prompt).not.toContain(
          "advertised product",
        );
      fetchMock.mockRestore();
    },
  );

  it("sends reference bytes to the provider's storage, not one of our URLs", async () => {
    jobFindUniqueOrThrowMock.mockResolvedValue(
      jobRow({
        kind: "EDIT",
        model: DEFAULT_IMAGE_ENDPOINT_EDIT,
        referenceAssetIds: ["asset-1"],
      }),
    );
    assetFindManyMock.mockResolvedValue([
      {
        id: "asset-1",
        blobPathname: "projects/p/image-studio/secret",
        contentType: "image/png",
        bytes: 10,
      },
    ]);
    readAssetBytesMock.mockResolvedValue(new Uint8Array([9]));
    uploadReferenceMock.mockResolvedValue("https://v3b.fal.media/files/y.png");
    submitToQueueMock.mockResolvedValue({ kind: "queued", requestId: "fal-2" });

    await createImageJob({ ...BASE_INPUT, referenceAssetIds: ["asset-1"] });

    expect(uploadReferenceMock).toHaveBeenCalledOnce();
    const submitted = submitToQueueMock.mock.calls[0]![0];
    expect(JSON.stringify(submitted)).not.toContain("blob.vercel-storage.com");
    expect(JSON.stringify(submitted)).not.toContain("image-studio/secret");
  });

  it("waits only for the decode, and returns an image whose decode found no turn in time to reservations", async () => {
    const bytes = await (await import("sharp"))
      .default({
        create: { width: 32, height: 32, channels: 3, background: "red" },
      })
      .png()
      .toBuffer();
    readReferenceImageMock.mockResolvedValue({
      bytes,
      contentType: "image/png",
    });
    uploadReferenceMock.mockResolvedValue("https://v3b.fal.media/files/b.png");
    const styled = jobRow({
      kind: "EDIT",
      model: "google/nano-banana-2.1/edit",
      styleLayoutOnly: true,
      referenceLibraryIds: ["0199c1f0-0000-7000-8000-000000000001"],
      prompt:
        "Image 1 is a block map of a layout: grey shapes mark where the headline sits.",
    });
    jobFindUniqueOrThrowMock.mockResolvedValue(styled);
    // Another preparation's decode holds the lane past the deadline.
    let finishDecode!: () => void;
    const decoding = decodeImage(
      () =>
        new Promise<void>((resolve) => {
          finishDecode = resolve;
        }),
    );

    const job = await runBefore(Date.now() + 30, () =>
      createImageJob(BASE_INPUT),
    );

    // The reference was read before the lane, not behind it.
    expect(readReferenceImageMock).toHaveBeenCalledOnce();
    expect(submitToQueueMock).not.toHaveBeenCalled();
    expect(job.status).toBe("PENDING");
    expect(jobUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { submitAttempts: 0, submitLeaseAt: expect.any(Date) },
      }),
    );
    expect(jobUpdateMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
    finishDecode();
    await decoding;
  });

  it("returns the winning row when two callers race the same key into the index", async () => {
    // Both passed the existence check; Postgres caught the loser. The answer
    // the caller wants is the row that won, not a 500.
    jobFindUniqueMock
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(jobRow({ status: "QUEUED" }));
    jobCreateMock.mockRejectedValue(
      Object.assign(new Error("unique"), { code: "P2002" }),
    );

    const job = await createImageJob(BASE_INPUT);

    expect(job.status).toBe("QUEUED");
    expect(submitToQueueMock).not.toHaveBeenCalled();
  });

  it("does not submit when the same key is replayed while the first attempt is uncertain", async () => {
    jobFindUniqueMock.mockResolvedValue(
      jobRow({ status: "SUBMISSION_UNCERTAIN", submitAttempts: 1 }),
    );

    const job = await createImageJob(BASE_INPUT);

    expect(job.status).toBe("SUBMISSION_UNCERTAIN");
    expect(submitToQueueMock).not.toHaveBeenCalled();
  });

  it("uses the project's Studio palette for a vector generation", async () => {
    const model = "fal-ai/recraft/v4.1/text-to-vector";
    const stored = jobRow({ model, prompt: "A fox icon" });
    jobCreateMock.mockResolvedValue(stored);
    jobFindUniqueOrThrowMock.mockResolvedValue(stored);
    projectFindUniqueMock.mockResolvedValue({
      studioBrandLook: { colors: ["#123"], fonts: [] },
    });
    submitToQueueMock.mockResolvedValue({
      kind: "queued",
      requestId: "vector-1",
    });
    await createImageJob({
      ...BASE_INPUT,
      prompt: "A fox icon",
      modelId: "recraft-v4-1-text-to-vector",
    });
    expect(submitToQueueMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model,
        input: expect.objectContaining({
          colors: [{ r: 17, g: 34, b: 51 }],
          prompt: expect.stringMatching(/^A fox icon\n\nFollow this project/),
        }),
      }),
    );
  });

  // A styled picture's prompt was 4,300 characters with the brand block
  // first, and the block's ad copy was lettered into it (2026-11-20).
  it("sends a picture in a library style its brief alone", async () => {
    const designMdUrl =
      "https://abc123.public.blob.vercel-storage.com/design-md/styled-brand.md";
    projectFindUniqueMock.mockResolvedValue({
      designMdUrl,
      websiteUrl: "https://styled.example",
      contextMd: "Lighting: soft daylight",
    });
    ssrfSafeFetchMock.mockResolvedValue(
      new Response("# Brand\nUse crimson.", { status: 200 }),
    );
    readReferenceImageMock.mockResolvedValue({
      bytes: Buffer.from("print"),
      contentType: "image/jpeg",
      description: "a poster",
    } as never);
    uploadReferenceMock.mockResolvedValue("https://v3b.fal.media/files/s.jpg");
    const stored = jobRow({
      model: "google/nano-banana-2.1/edit",
      kind: "EDIT",
      prompt: "Image 1 is a 1930s poster.",
      referenceLibraryIds: ["0199c1f0-0000-7000-8000-000000000001"],
    });
    jobCreateMock.mockResolvedValue(stored);
    jobFindUniqueOrThrowMock.mockResolvedValue(stored);
    submitToQueueMock.mockResolvedValue({ kind: "queued", requestId: "s-1" });
    await createImageJob({
      ...BASE_INPUT,
      prompt: "Image 1 is a 1930s poster.",
      modelId: "nano-banana-2-1",
      referenceLibraryIds: ["0199c1f0-0000-7000-8000-000000000001"],
    });
    expect(submitToQueueMock.mock.calls[0]![0].input.prompt).toBe(
      "Image 1 is a 1930s poster.",
    );
    expect(ssrfSafeFetchMock).toHaveBeenCalledExactlyOnceWith(
      designMdUrl,
      expect.any(Object),
    );
  });

  // cmo-v11: the picture borrows only the reference's layout.
  it("sends a layout-only style reference as a block map, not the print", async () => {
    const print = await (await import("sharp"))
      .default({
        create: { width: 80, height: 100, channels: 3, background: "#c33" },
      })
      .jpeg()
      .toBuffer();
    readReferenceImageMock.mockResolvedValue({
      bytes: print,
      contentType: "image/jpeg",
      description: "a poster",
    } as never);
    uploadReferenceMock.mockResolvedValue("https://v3b.fal.media/files/m.png");
    const stored = jobRow({
      model: "google/nano-banana-2.1/edit",
      kind: "EDIT",
      prompt: "Image 1 is a block map.",
      referenceLibraryIds: ["0199c1f0-0000-7000-8000-000000000001"],
      styleLayoutOnly: true,
    });
    jobCreateMock.mockResolvedValue(stored);
    jobFindUniqueOrThrowMock.mockResolvedValue(stored);
    submitToQueueMock.mockResolvedValue({ kind: "queued", requestId: "m-1" });
    await createImageJob({
      ...BASE_INPUT,
      prompt: "Image 1 is a block map.",
      modelId: "nano-banana-2-1",
      referenceLibraryIds: ["0199c1f0-0000-7000-8000-000000000001"],
      styleLayoutOnly: true,
    });
    const sent = uploadReferenceMock.mock.calls[0]![0];
    expect(sent.contentType).toBe("image/png");
    expect(sent.fileName).toBe(
      "layout-0199c1f0-0000-7000-8000-000000000001.png",
    );
    const { channels } = await (await import("sharp"))
      .default(sent.bytes)
      .stats();
    // Grey only: the print's red never reaches the model.
    expect(channels[0]!.mean).toBeCloseTo(channels[1]!.mean, 0);
  });

  it("sends Design and Memory to fal and keeps the stored prompt as the brief", async () => {
    // Own URL: readDesignMdContent caches by URL across the test process.
    const designMdUrl =
      "https://abc123.public.blob.vercel-storage.com/design-md/jobs-brand.md";
    projectFindUniqueMock.mockResolvedValue({
      designMdUrl,
      contextMd: "Lighting: soft daylight",
    });
    ssrfSafeFetchMock.mockResolvedValue(
      new Response("# Brand\nUse crimson.", { status: 200 }),
    );
    submitToQueueMock.mockResolvedValue({ kind: "queued", requestId: "fal-1" });

    await createImageJob(BASE_INPUT);

    expect(jobCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ prompt: BASE_INPUT.prompt }),
      }),
    );
    expect(submitToQueueMock.mock.calls[0]![0].input.prompt).toBe(
      [
        "Follow this project's brand.",
        "Use these as art direction. Print only copy requested by the brief.",
        "Visual direction: Lighting: soft daylight",
        "Brief:\na calm product shot",
      ].join("\n\n"),
    );
    const snapshot = snapshotUpsertMock.mock.calls[0]![0];
    expect(snapshot).toEqual({
      where: { jobId: "job-1" },
      create: {
        jobId: "job-1",
        ...snapshot.update,
      },
      update: {
        finalPrompt: submitToQueueMock.mock.calls[0]![0].input.prompt,
        brandContextHash: createHash("sha256")
          .update(
            [
              "Follow this project's brand.",
              "Use these as art direction. Print only copy requested by the brief.",
              "Visual direction: Lighting: soft daylight",
            ].join("\n\n"),
          )
          .digest("hex"),
        brandLook: Prisma.DbNull,
        route: null,
        experimentArm: null,
        assemblyVersion: STUDIO_PROMPT_ASSEMBLY_VERSION,
        templateId: null,
        creativeDirection: null,
        variationIndex: null,
      },
    });
  });

  it("keeps the original Composer brief for recovery and sends CTA guidance to the provider", async () => {
    const prompt = "Launch the new coffee collection";
    const settings = { ...BASE_INPUT.settings, composerAd: true };
    const stored = jobRow({ prompt, settings });
    jobCreateMock.mockResolvedValue(stored);
    jobFindUniqueOrThrowMock.mockResolvedValue(stored);
    submitToQueueMock.mockResolvedValue({ kind: "queued", requestId: "fal-1" });

    await createImageJob({ ...BASE_INPUT, prompt, composerAd: true });

    expect(jobCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        prompt,
        settings: expect.objectContaining({ composerAd: true }),
      }),
    });
    expect(submitToQueueMock.mock.calls[0]![0].input.prompt).toContain(
      "one clear call to action",
    );
  });

  it("persists the generation context and brand look with the exact headline guidance", async () => {
    const context = {
      templateId: "social-post",
      creativeDirection: "lifestyle",
      variationIndex: 0,
    };
    const look = { colors: ["#123456"], fonts: ["Inter"] };
    const settings = {
      ...BASE_INPUT.settings,
      route: "photo_ad" as const,
      experimentArm: "router:opus-5.5" as const,
    };
    const stored = jobRow({
      ...context,
      settings,
      exportHeadline: "Approved headline",
    });
    projectFindUniqueMock.mockResolvedValue({ studioBrandLook: look });
    jobCreateMock.mockResolvedValue(stored);
    jobFindUniqueOrThrowMock.mockResolvedValue(stored);
    submitToQueueMock.mockResolvedValue({ kind: "queued", requestId: "fal-1" });

    await createImageJob({
      ...BASE_INPUT,
      ...context,
      experimentArm: settings.experimentArm,
      route: settings.route,
    });

    expect(jobCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({ ...context, settings }),
    });
    const finalPrompt = submitToQueueMock.mock.calls[0]![0].input.prompt;
    expect(finalPrompt).toContain(
      "Studio adds the approved headline after generation.",
    );
    expect(snapshotUpsertMock).toHaveBeenCalledWith({
      where: { jobId: "job-1" },
      create: expect.objectContaining({
        ...context,
        finalPrompt,
        brandLook: look,
        experimentArm: settings.experimentArm,
        route: settings.route,
        brandContextHash: createHash("sha256")
          .update(
            [
              "Follow this project's brand.",
              "Use these as art direction. Print only copy requested by the brief.",
              "Palette: #123456",
              "Fonts: Inter",
            ].join("\n\n"),
          )
          .digest("hex"),
      }),
      update: expect.objectContaining({
        ...context,
        finalPrompt,
        brandLook: look,
        experimentArm: settings.experimentArm,
        route: settings.route,
      }),
    });
  });

  it("queues the job and logs a snapshot failure", async () => {
    const warnings = expectCoreLogWhys(
      "warn",
      "Could not save the prompt snapshot of an image generation",
      ["The database write of the snapshot failed"],
    );
    snapshotUpsertMock.mockRejectedValueOnce(
      new Error("snapshot unavailable: SECRET-PROMPT-SENTINEL"),
    );
    submitToQueueMock.mockResolvedValue({ kind: "queued", requestId: "fal-1" });

    await expect(createImageJob(BASE_INPUT)).resolves.toMatchObject({
      status: "QUEUED",
    });
    await Promise.all(waitUntilMock.mock.calls.map(([work]) => work));
    // Its own event, after the response; the write's error can quote the prompt.
    expect(warnings[0]?.event).toMatchObject({
      operation: "image_prompt_snapshot",
      imageJobs: [{ id: "job-1", failure: { errorName: "Error" } }],
    });
    expect(warnings[0]?.cause).toBeUndefined();
    expect(JSON.stringify(coreLogEvents())).not.toContain(
      "SECRET-PROMPT-SENTINEL",
    );
  });

  it("does not wait for a snapshot write before submitting or returning the job", async () => {
    // Held open while the job is created and returned, then settled, so the
    // drain after the test finishes it even when an assertion fails.
    let finishSnapshot = () => {};
    snapshotUpsertMock.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishSnapshot = resolve;
      }),
    );
    submitToQueueMock.mockResolvedValue({ kind: "queued", requestId: "fal-1" });

    try {
      await expect(createImageJob(BASE_INPUT)).resolves.toMatchObject({
        status: "QUEUED",
      });
      expect(snapshotUpsertMock).toHaveBeenCalledOnce();
      expect(waitUntilMock).toHaveBeenCalledWith(expect.any(Promise));
      expect(submitToQueueMock).toHaveBeenCalledOnce();
    } finally {
      finishSnapshot();
    }
  });

  it("still sends the brief when Design cannot be read", async () => {
    expectCoreLogWhys(
      "warn",
      "Could not read project DESIGN.md for image studio",
      ["The stored DESIGN.md blob could not be fetched"],
    );
    projectFindUniqueMock.mockResolvedValue({
      // A file no earlier test read: read files are cached by URL.
      designMdUrl:
        "https://abc123.public.blob.vercel-storage.com/design-md/unread-jobs.md",
      contextMd: null,
    });
    ssrfSafeFetchMock.mockRejectedValue(new Error("blocked"));
    submitToQueueMock.mockResolvedValue({ kind: "queued", requestId: "fal-1" });

    await createImageJob(BASE_INPUT);

    expect(submitToQueueMock.mock.calls[0]![0].input.prompt).toBe(
      BASE_INPUT.prompt,
    );
  });
});

describe("stalled submission sweep", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    jobFindManyMock.mockResolvedValue([jobRow()]);
    jobUpdateManyMock.mockResolvedValue({ count: 2 });
  });

  it("fails abandoned preparations and keeps possible sends uncertain", async () => {
    const swept = await sweepStalledSubmissions(
      new Date("2026-09-25T12:00:00.000Z"),
    );

    expect(swept).toBe(10);
    expect(jobUpdateManyMock).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        where: {
          model: "studio-draw-svg",
          status: "RUNNING",
          createdAt: { lt: new Date("2026-09-25T11:57:00.000Z") },
        },
        data: expect.objectContaining({
          status: "FAILED",
          failureReason: "invalid_vector_image",
        }),
      }),
    );
    expect(jobUpdateManyMock).toHaveBeenNthCalledWith(
      4,
      expect.objectContaining({
        where: {
          model: CREATIVE_HARNESS_MODEL,
          status: { in: ["PENDING", "SUBMITTING", "RUNNING"] },
          createdAt: { lt: new Date("2026-09-25T11:45:00.000Z") },
        },
        data: expect.objectContaining({
          status: "FAILED",
          failureReason: "creative_harness_failed",
        }),
      }),
    );
    const abandoned = jobUpdateManyMock.mock.calls[0]![0];
    expect(abandoned.where).toMatchObject({
      status: "PENDING",
      submitAttempts: 1,
      submittedAt: null,
      falRequestId: null,
    });
    expect(abandoned.data).toMatchObject({
      status: "FAILED",
      failureReason: "abandoned_before_send",
      submitLeaseAt: null,
    });
    const call = jobUpdateManyMock.mock.calls[1]![0];
    expect(call.where.status).toBe("SUBMITTING");
    expect(call.data.status).toBe("SUBMISSION_UNCERTAIN");
    // A crash between the lease and the provider's answer must never become a
    // resubmittable row: that is the duplicate charge.
    expect(call.data.status).not.toBe("PENDING");
  });

  it("scopes all stalled job sweeps to the requested Project", async () => {
    const now = new Date("2026-09-25T12:00:00.000Z");
    const swept = await sweepStalledSubmissions(now, {
      projectId: "project-1",
    });

    expect(swept).toBe(10);
    for (const [call] of jobUpdateManyMock.mock.calls) {
      expect(call.where.projectId).toBe("project-1");
    }
    expect(jobUpdateManyMock).toHaveBeenCalledWith({
      where: {
        projectId: "project-1",
        kind: "TALKING_VIDEO",
        status: "SUBMISSION_UNCERTAIN",
        falRequestId: null,
        idempotencyKey: { startsWith: "cmo-commercial:" },
        updatedAt: { lt: new Date("2026-09-25T11:15:00Z") },
      },
      data: expect.objectContaining({
        status: "FAILED",
        failureReason: "submission_uncertain",
        settledAt: now,
      }),
    });
    expect(submitToQueueMock).not.toHaveBeenCalled();
    expect(jobUpdateManyMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({
          projectId: "project-1",
          status: "PENDING",
          submitAttempts: 1,
        }),
      }),
    );
    expect(jobUpdateManyMock).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        where: {
          projectId: "project-1",
          model: "studio-draw-svg",
          status: "RUNNING",
          createdAt: { lt: new Date("2026-09-25T11:57:00.000Z") },
        },
      }),
    );
    expect(jobUpdateManyMock).toHaveBeenNthCalledWith(
      4,
      expect.objectContaining({
        where: {
          projectId: "project-1",
          model: CREATIVE_HARNESS_MODEL,
          status: { in: ["PENDING", "SUBMITTING", "RUNNING"] },
          createdAt: { lt: new Date("2026-09-25T11:45:00.000Z") },
        },
      }),
    );
  });
});

describe("settlement gating, stranded asset repair, and reconcile deferral telemetry", () => {
  const scope = { network: "mainnet" } as MainnetScope;
  let studioPutSpy: MockInstance<typeof blobStore.studioPut>;

  beforeEach(() => {
    vi.clearAllMocks();
    getEnvMock.mockReturnValue({
      FAL_KEY: "k",
      BLOB_READ_WRITE_TOKEN: "shared-public-store-token",
      IMAGE_STUDIO_BLOB_READ_WRITE_TOKEN: "studio-private-store-token",
    });
    requireProjectAccessMock.mockResolvedValue({
      projectId: "project-1",
      workspaceId: "workspace-1",
      userId: "user-1",
      organizationId: null,
    });
    createTaskEventTransactionMock.mockResolvedValue("txn-debit-1");
    jobFindFirstMock.mockResolvedValue(null);
    jobFindManyMock.mockResolvedValue([]);
    jobUpdateManyMock.mockResolvedValue({ count: 1 });
    jobUpdateMock.mockResolvedValue({
      statusUnreachableSince: null,
      resultUnreachableSince: null,
      authUnreachableSince: null,
    });
    assetFindUniqueMock.mockResolvedValue(null);
    assetFindFirstMock.mockResolvedValue(null);
    studioPutSpy = vi
      .spyOn(blobStore, "studioPut")
      .mockImplementation(async (pathname) => ({ pathname }) as never);
    downloadMediaMock.mockResolvedValue({
      bytes: pngBytes(64, 64),
      contentType: "image/png",
    });
  });

  afterEach(() => {
    studioPutSpy.mockRestore();
  });

  it("does not nudge CMO when storeMedia defers due to busy lease, download error, access error, or already-settled job", async () => {
    const cmoJob = jobRow({
      status: "RUNNING",
      falRequestId: "fal-1",
      idempotencyKey: "cmo-media:ver-1:piece-1:0:image:vis-1:1",
      asset: null,
    });

    // 1. Busy lease
    jobFindUniqueMock.mockResolvedValue(cmoJob);
    jobUpdateManyMock.mockResolvedValueOnce({ count: 0 });
    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/a.png");
    expect(waitUntilMock).not.toHaveBeenCalled();

    // 2. Already SUCCEEDED with asset
    jobFindUniqueMock.mockResolvedValue({
      ...cmoJob,
      status: "SUCCEEDED",
      asset: { id: "asset-1" },
    });
    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/a.png");
    expect(waitUntilMock).not.toHaveBeenCalled();

    // 3. Access check unavailable
    jobFindUniqueMock.mockResolvedValue(cmoJob);
    jobUpdateManyMock.mockResolvedValue({ count: 1 });
    requireProjectAccessMock.mockRejectedValueOnce(new Error("db timeout"));
    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/a.png");
    expect(waitUntilMock).not.toHaveBeenCalled();

    // 4. Download unreachable
    downloadMediaMock.mockRejectedValueOnce(new Error("socket hang up"));
    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/a.png");
    expect(waitUntilMock).not.toHaveBeenCalled();

    // 5. Control: once settlement succeeds, nudgeCmoMonth fires once.
    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/a.png");
    expect(waitUntilMock).toHaveBeenCalledTimes(1);
    await vi.waitFor(() =>
      expect(startCmoProductionMock).toHaveBeenCalledWith("project-1"),
    );
  });

  it("emits safe closed reason telemetry when reconcileJob defers settlement", async () => {
    const cmoJob = jobRow({
      status: "RUNNING",
      falRequestId: "fal-1",
      idempotencyKey: "cmo-media:ver-1:piece-1:0:image:vis-1:1",
      asset: null,
    });
    jobFindUniqueMock.mockResolvedValue(cmoJob);
    fetchQueueStatusMock.mockResolvedValue({ kind: "completed" });
    fetchQueueResultMock.mockResolvedValue({
      kind: "media",
      media: [{ url: "https://v3b.fal.media/a.png" }],
    });

    const warnings = expectCoreLog("warn", "Deferred settling an image job", 2);

    // Lease busy during reconcile
    jobUpdateManyMock.mockImplementation(async ({ data }) =>
      data.settleLeaseOwner ? { count: 0 } : { count: 1 },
    );
    await reconcileJob(scope, "job-1");
    expect(waitUntilMock).not.toHaveBeenCalled();

    // Access check unavailable during reconcile
    jobUpdateManyMock.mockResolvedValue({ count: 1 });
    requireProjectAccessMock.mockRejectedValueOnce(new Error("pool timeout"));
    await reconcileJob(scope, "job-1");
    expect(waitUntilMock).not.toHaveBeenCalled();

    expect(warnings[0]?.event).toMatchObject({
      operation: "image_job_settle",
      imageJobs: [{ id: "job-1", reason: "lease_busy" }],
    });
    expect(warnings[1]?.event).toMatchObject({
      operation: "image_job_settle",
      imageJobs: [{ id: "job-1", reason: "access_unavailable" }],
    });
  });

  it("repairs a stranded live job that already has an asset to SUCCEEDED during reconcileStaleJobs", async () => {
    const stranded = jobRow({
      id: "job-stranded",
      status: "RUNNING",
      falRequestId: "fal-stranded",
      idempotencyKey: "cmo-media:ver-1:piece-1:0:image:vis-1:1",
      asset: { id: "asset-existing" },
    });
    // recoverUnclaimedReservations -> [], finaliseCancellations -> [], stale -> [stranded]
    jobFindManyMock
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: stranded.id }]);
    jobFindUniqueMock.mockResolvedValue(stranded);
    fetchQueueStatusMock.mockResolvedValue({ kind: "completed" });
    fetchQueueResultMock.mockResolvedValue({
      kind: "media",
      media: [{ url: "https://v3b.fal.media/stranded.png" }],
    });

    const repairedLogs = expectCoreLog(
      "warn",
      "Repaired a live image job that already had an asset",
      1,
    );

    const summary = await reconcileStaleJobs({
      scope,
      olderThanMs: 60_000,
      limit: 10,
      shouldContinue: () => true,
    });

    expect(summary.reconciled).toBe(1);
    expect(jobUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "job-stranded",
          status: { in: ["QUEUED", "RUNNING", "SUBMISSION_UNCERTAIN"] },
        },
        data: expect.objectContaining({
          status: "SUCCEEDED",
          settledAt: expect.any(Date),
          settleLeaseAt: null,
          settleLeaseOwner: null,
        }),
      }),
    );
    expect(repairedLogs[0]?.event).toMatchObject({
      operation: "image_job_settle",
      imageJobs: [{ id: "job-stranded", reason: "asset_already_attached" }],
    });
    expect(prisma.projectImageAsset.create).not.toHaveBeenCalled();
    expect(waitUntilMock).toHaveBeenCalledTimes(1);
    await vi.waitFor(() =>
      expect(startCmoProductionMock).toHaveBeenCalledWith("project-1"),
    );
  });
  it("continues a project poll after a reservation throws", async () => {
    expectCoreLog("warn", "Could not reconcile a stale image job", 1);
    jobFindManyMock.mockResolvedValueOnce([
      jobRow({ id: "broken", createdAt: new Date(0) }),
      jobRow({ id: "next", createdAt: new Date(0) }),
    ]);
    jobUpdateManyMock.mockRejectedValueOnce(new Error("failed release"));
    expect(
      await recoverUnclaimedReservations({ projectId: "project-1" }),
    ).toMatchObject({ abandoned: 1 });
  });

  it("continues after both a reservation and a cancellation throw", async () => {
    const logs = expectCoreLog(
      "warn",
      "Could not reconcile a stale image job",
      2,
    );
    jobFindManyMock
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        jobRow({ id: "expired", createdAt: new Date(0) }),
      ])
      .mockResolvedValueOnce([
        jobRow({ id: "cancel", falRequestId: "fal-cancel" }),
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: "later" }]);
    jobUpdateManyMock.mockImplementation(async ({ where }) => {
      if (where.id === "expired") throw new Error("failed release");
      return { count: 0 };
    });
    fetchQueueStatusMock.mockRejectedValueOnce(
      new Error("failed cancellation"),
    );
    jobFindUniqueMock.mockResolvedValue(null);

    const summary = await reconcileStaleJobs({
      scope,
      olderThanMs: 60_000,
      limit: 10,
      shouldContinue: () => true,
      now: new Date("2026-12-14T12:00:00Z"),
    });

    expect(summary).toMatchObject({
      reconciled: 1,
      abandoned: 0,
      cancelled: 0,
    });
    expect(logs[0]?.event).toMatchObject({ imageJobs: [{ id: "expired" }] });
    expect(logs[1]?.event).toMatchObject({ imageJobs: [{ id: "cancel" }] });
  });

  it("stops reconciling stale jobs once the sync deadline has passed", async () => {
    // recoverUnclaimedReservations -> [], finaliseCancellations -> [],
    // refused -> [], stale -> three jobs
    jobFindManyMock
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: "job-a" },
        { id: "job-b" },
        { id: "job-c" },
      ]);
    // Reconciling finds nothing to do, so each job costs one row read.
    jobFindUniqueMock.mockResolvedValue(null);
    // Time for one job, then the deadline passes (SOKOSUMI-CORE-5Z).
    let checks = 0;
    const summary = await reconcileStaleJobs({
      scope,
      olderThanMs: 60_000,
      limit: 10,
      shouldContinue: () => checks++ < 1,
    });

    expect(summary.reconciled).toBe(1);
    expect(jobFindUniqueMock).toHaveBeenCalledTimes(1);
  });

  // Three sweeps in a row, five minutes apart, each with time for one job.
  async function sweepsWithTimeForOneJob(
    groups: () => void,
    passes = 3,
  ): Promise<void> {
    const start = Date.UTC(2026, 11, 14, 12, 0, 0);
    for (let pass = 0; pass < passes; pass += 1) {
      groups();
      let checks = 0;
      await reconcileStaleJobs({
        scope,
        olderThanMs: 60_000,
        limit: 2,
        shouldContinue: () => checks++ < 1,
        now: new Date(start + pass * 5 * 60 * 1000),
      });
    }
  }

  it("gives every group a turn despite unreachable cancellations and pending recoveries", async () => {
    fetchQueueStatusMock.mockResolvedValue({ kind: "unreachable" });
    jobFindUniqueMock.mockResolvedValue(null);
    jobFindFirstMock.mockResolvedValue({ id: "shape" });
    await sweepsWithTimeForOneJob(() => {
      jobFindManyMock
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          jobRow({ id: "expired", createdAt: new Date(0) }),
        ])
        .mockResolvedValueOnce([
          jobRow({ id: "cancel", falRequestId: "fal-cancel" }),
        ])
        .mockResolvedValueOnce([{ id: "refused" }])
        .mockResolvedValueOnce([{ id: "stale" }]);
    }, 5);

    expect(fetchQueueStatusMock).toHaveBeenCalledTimes(1);
    expect(jobUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "expired" }),
      }),
    );
    expect(jobFindUniqueMock).toHaveBeenCalledTimes(3);
    for (const id of ["refused", "stale", "shape"]) {
      expect(jobFindUniqueMock).toHaveBeenCalledWith({ where: { id } });
    }
  });

  it("reaches the oldest provider job past a delivery that keeps failing", async () => {
    expectCoreLog("warn", "Could not reconcile a stale image job", 3);
    jobFindUniqueMock.mockRejectedValue(
      new Error("persistent settlement dependency failure"),
    );
    await sweepsWithTimeForOneJob(() => {
      // recoveries, cancellations, refused deliveries, stale provider jobs
      jobFindManyMock
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: "broken-refused-delivery" }])
        .mockResolvedValueOnce([{ id: "oldest-provider-job" }]);
    });

    expect(jobFindUniqueMock).toHaveBeenCalledWith({
      where: { id: "oldest-provider-job" },
    });
  });

  it("reaches a video shape past provider jobs still running", async () => {
    jobFindUniqueMock.mockResolvedValue(
      jobRow({ status: "RUNNING", falRequestId: "fal-waiting" }),
    );
    fetchQueueStatusMock.mockResolvedValue({ kind: "in_progress" });
    jobFindFirstMock.mockResolvedValue({ id: "waiting-video-shape" });
    await sweepsWithTimeForOneJob(() => {
      jobFindManyMock
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: "still-running-provider-job" }]);
    });

    expect(jobFindUniqueMock).toHaveBeenCalledWith({
      where: { id: "waiting-video-shape" },
    });
  });
});

describe("readPieceHarnessOutcome", () => {
  const job = { projectId: "project-1", id: "job-1" };
  const stored = (value: string) =>
    readStoredAssetBytesMock.mockResolvedValueOnce(
      new TextEncoder().encode(value),
    );

  it("reads the record, with or without the words the job started from", async () => {
    const record = {
      mode: "still",
      archetypeUsed: "swiss_editorial_poster",
      copy: { caption: "Words." },
      extraSlides: [],
      visibleText: ["Words."],
    };
    stored(JSON.stringify(record));
    expect(await readPieceHarnessOutcome(job)).toEqual(record);
    stored(JSON.stringify({ ...record, seedCaption: null }));
    expect(await readPieceHarnessOutcome(job)).toMatchObject({
      seedCaption: null,
    });
  });

  it("is null when nothing is stored or the record is not one", async () => {
    readStoredAssetBytesMock.mockResolvedValueOnce(null);
    expect(await readPieceHarnessOutcome(job)).toBeNull();
    stored("{ not json");
    expect(await readPieceHarnessOutcome(job)).toBeNull();
    stored(JSON.stringify({ mode: "still" }));
    expect(await readPieceHarnessOutcome(job)).toBeNull();
  });

  it("throws when the store fails, so a deck is not read as a visual-only job", async () => {
    readStoredAssetBytesMock.mockRejectedValueOnce(new Error("fetch failed"));
    await expect(readPieceHarnessOutcome(job)).rejects.toThrow("fetch failed");
  });
});

describe("isHarnessOutage", () => {
  const named = (name: string) =>
    Object.assign(new Error("x"), { name }) as Error;

  it("reads a busy browser, a spent AI budget and a provider's 429 or 5xx as an outage", () => {
    expect(isHarnessOutage(named("BrowserBusy"))).toBe(true);
    expect(isHarnessOutage(named("CreativeRendererUnavailable"))).toBe(true);
    expect(
      isHarnessOutage(
        new Error("run failed", { cause: named("AiGatewayBudgetError") }),
      ),
    ).toBe(true);
    for (const status of [429, 503]) {
      expect(
        isHarnessOutage(
          new Error("run failed", {
            cause: Object.assign(new Error("x"), { status }),
          }),
        ),
      ).toBe(true);
    }
  });

  it("reads a full temp directory as an outage, not one of the piece's tries", () => {
    const enospc = Object.assign(new Error("ENOSPC: no space left on device"), {
      code: "ENOSPC",
    });
    expect(isHarnessOutage(enospc)).toBe(true);
    expect(isHarnessOutage(new Error("render failed", { cause: enospc }))).toBe(
      true,
    );
  });

  it("counts a failed review, a timeout and a refused request as a try", () => {
    expect(isHarnessOutage(new Error("stopped without a video"))).toBe(false);
    expect(isHarnessOutage(named("TimeoutError"))).toBe(false);
    expect(
      isHarnessOutage(Object.assign(new Error("x"), { status: 400 })),
    ).toBe(false);
  });
});

describe("readProviderSize", () => {
  it("takes the provider's figures when it reports them", () => {
    expect(readProviderSize({ width: 1344, height: 768 })).toEqual({
      width: 1344,
      height: 768,
    });
  });

  it("refuses a size the provider did not really give", () => {
    // fal sends nulls for endpoints that report nothing, and the shape allows
    // anything. A half-reported size must not be stored as `1024x0`.
    expect(readProviderSize(undefined)).toBeNull();
    expect(readProviderSize({ width: null, height: null })).toBeNull();
    expect(readProviderSize({ width: 1024, height: null })).toBeNull();
    expect(readProviderSize({ width: 0, height: 0 })).toBeNull();
    expect(readProviderSize({ width: -1, height: 10 })).toBeNull();
    expect(readProviderSize({ width: 10.5, height: 10 })).toBeNull();
  });
});

/**
 * Never called: `tsc` checks it. Image Studio is Mainnet only, so its
 * settlement takes a scope the type checker knows is Mainnet's: a request's
 * scope, which may name Preprod, and a Preprod scope must not compile.
 */
export function _settlementTakesOnlyMainnet(
  create: typeof createNetworkScope,
  requestScope: NetworkScope,
) {
  const mainnet: MainnetScope = create("mainnet");
  const preprod = create("preprod");
  const cancel = { jobId: "j", projectId: "p", workspaceId: "w", userId: "u" };
  const draw = {
    projectId: "p",
    workspaceId: "w",
    userId: "u",
    prompt: "Square",
    idempotencyKey: "k",
    svg: "<svg/>",
    aspectRatio: "1:1",
  };
  const stale = { olderThanMs: 1, limit: 1, shouldContinue: () => true };

  void createDrawnSvgJob({ scope: mainnet, ...draw });
  void settleWithMedia(mainnet, "j", "u");
  void failImageJob(mainnet, "j", "unknown");
  void reconcileJob(mainnet, "j");
  void reconcileProjectJobs(mainnet, "p");
  void reconcileWorkspaceJobs(mainnet, "w");
  void reconcileStaleJobs({ scope: mainnet, ...stale });
  void requestCancel({ scope: mainnet, ...cancel });

  // @ts-expect-error a request's scope may name Preprod
  void createDrawnSvgJob({ scope: requestScope, ...draw });
  // @ts-expect-error a request's scope may name Preprod
  void settleWithMedia(requestScope, "j", "u");
  // @ts-expect-error a request's scope may name Preprod
  void failImageJob(requestScope, "j", "unknown");
  // @ts-expect-error a request's scope may name Preprod
  void reconcileJob(requestScope, "j");
  // @ts-expect-error a request's scope may name Preprod
  void reconcileProjectJobs(requestScope, "p");
  // @ts-expect-error a request's scope may name Preprod
  void reconcileWorkspaceJobs(requestScope, "w");
  // @ts-expect-error a request's scope may name Preprod
  void reconcileStaleJobs({ scope: requestScope, ...stale });
  // @ts-expect-error a request's scope may name Preprod
  void requestCancel({ scope: requestScope, ...cancel });

  // @ts-expect-error a Preprod scope
  void createDrawnSvgJob({ scope: preprod, ...draw });
  // @ts-expect-error a Preprod scope
  void settleWithMedia(preprod, "j", "u");
  // @ts-expect-error a Preprod scope
  void failImageJob(preprod, "j", "unknown");
  // @ts-expect-error a Preprod scope
  void reconcileJob(preprod, "j");
  // @ts-expect-error a Preprod scope
  void reconcileProjectJobs(preprod, "p");
  // @ts-expect-error a Preprod scope
  void reconcileWorkspaceJobs(preprod, "w");
  // @ts-expect-error a Preprod scope
  void reconcileStaleJobs({ scope: preprod, ...stale });
  // @ts-expect-error a Preprod scope
  void requestCancel({ scope: preprod, ...cancel });
}
