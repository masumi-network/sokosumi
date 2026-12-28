import { convertCreditsToCents } from "@sokosumi/utils";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { expectCoreLog } from "@/test/core-log";

/**
 * A short rides the talking video's row: its one paid request is its music,
 * and Core puts the video together around it from the voice, the brand's
 * pictures and its site when the music comes back.
 */

const {
  jobCreateMock,
  jobFindUniqueMock,
  jobFindUniqueOrThrowMock,
  jobUpdateMock,
  jobUpdateManyMock,
  getEnvMock,
  submitToQueueMock,
  fetchQueueStatusMock,
  uploadReferenceMock,
  downloadMediaMock,
  requireProjectAccessMock,
  getBalanceMock,
  directVoiceoverMock,
  speakVoiceoverMock,
  writeHookLineMock,
  writeBrollPromptMock,
  timeSpokenWordsMock,
  editTalkingVideoMock,
  projectFindUniqueMock,
  captureSitePageMock,
  listBrandPicturesMock,
  loadEndCardMock,
  fetchQueueResultMock,
  readAssetBytesMock,
  putMock,
  assetCountMock,
  assetFindManyMock,
  editShortVideoMock,
  loadStudioBrandMock,
  jobCreateManyMock,
  assetCreateMock,
  jobFindManyMock,
  transaction,
} = vi.hoisted(() => ({
  jobCreateMock: vi.fn(),
  jobFindManyMock: vi.fn(),
  jobFindUniqueMock: vi.fn(),
  jobFindUniqueOrThrowMock: vi.fn(),
  jobUpdateMock: vi.fn(),
  jobUpdateManyMock: vi.fn(),
  getEnvMock: vi.fn(),
  submitToQueueMock: vi.fn(),
  fetchQueueStatusMock: vi.fn(),
  uploadReferenceMock: vi.fn(),
  downloadMediaMock: vi.fn(),
  requireProjectAccessMock: vi.fn(),
  getBalanceMock: vi.fn(),
  directVoiceoverMock: vi.fn(),
  speakVoiceoverMock: vi.fn(),
  writeHookLineMock: vi.fn(),
  writeBrollPromptMock: vi.fn(),
  timeSpokenWordsMock: vi.fn(),
  projectFindUniqueMock: vi.fn(),
  captureSitePageMock: vi.fn(),
  listBrandPicturesMock: vi.fn(),
  loadEndCardMock: vi.fn(),
  fetchQueueResultMock: vi.fn(),
  readAssetBytesMock: vi.fn(),
  editTalkingVideoMock: vi.fn(),
  putMock: vi.fn(),
  assetCountMock: vi.fn(),
  assetFindManyMock: vi.fn(),
  editShortVideoMock: vi.fn(),
  loadStudioBrandMock: vi.fn(),
  jobCreateManyMock: vi.fn(),
  assetCreateMock: vi.fn(),
  transaction: { open: false },
}));

vi.mock("@/helpers/task-credits", async () => ({
  ...(await vi.importActual<typeof import("@/helpers/task-credits")>(
    "@/helpers/task-credits",
  )),
  createTaskEventTransaction: vi.fn(async () => "transaction-1"),
}));

vi.mock("@vercel/blob", () => ({ put: putMock }));
vi.mock("@/services/image-studio-drive.service", () => ({
  publishStudioAssetToFiles: vi.fn(),
}));
vi.mock("@sokosumi/database/repositories", () => ({
  creditBucketRepository: { getNetworkBalance: getBalanceMock },
}));
vi.mock("@/config/env", () => ({
  getEnv: getEnvMock,
  getBetterAuthPublicBaseUrl: () => "http://localhost:3001",
}));
vi.mock("@/lib/db/prisma", () => {
  const client = {
    projectImageJob: {
      aggregate: projectImageJobAggregateMock,
      count: projectImageJobCountMock,
      create: jobCreateMock,
      findUnique: jobFindUniqueMock,
      findUniqueOrThrow: jobFindUniqueOrThrowMock,
      update: jobUpdateMock,
      updateMany: jobUpdateManyMock,
      createMany: jobCreateManyMock,
      findMany: jobFindManyMock,
    },
    project: { findUnique: projectFindUniqueMock },
    projectImageAsset: {
      count: assetCountMock,
      findMany: assetFindManyMock,
      findUnique: projectImageAssetFindUniqueMock,
      findFirst: projectImageAssetFindFirstMock,
      create: assetCreateMock,
    },
  };
  return { default: client };
});
vi.mock("@/lib/db/transaction", async () => ({
  ...(await vi.importActual<typeof import("@/lib/db/transaction")>(
    "@/lib/db/transaction",
  )),
  serializableTransaction: async (run: (tx: unknown) => Promise<unknown>) => {
    transaction.open = true;
    try {
      return await run((await import("@/lib/db/prisma")).default);
    } finally {
      transaction.open = false;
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
  uploadReference: uploadReferenceMock,
  downloadMedia: downloadMediaMock,
  fetchQueueResult: fetchQueueResultMock,
}));
vi.mock("@/lib/image-studio/talking-video-brand", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/image-studio/talking-video-brand")
  >()),
  captureTalkingVideoSitePage: captureSitePageMock,
  loadTalkingVideoEndCard: loadEndCardMock,
}));
vi.mock("@/lib/image-studio/voiceover-story", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/image-studio/voiceover-story")
  >()),
  directVoiceover: directVoiceoverMock,
}));
vi.mock("@/services/cmo-brand-media.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/cmo-brand-media.service")
  >()),
  listCmoBrandPictures: listBrandPicturesMock,
}));
vi.mock("@/lib/image-studio/reference-files", () => ({
  requireStudioReferenceFiles: vi.fn(
    async ({ resourceIds }: { resourceIds: string[] }) => resourceIds,
  ),
}));
vi.mock("@/lib/soko-bot/voiceover", () => ({
  speakVoiceover: speakVoiceoverMock,
}));
vi.mock("@/services/talking-video-scripts.service", () => ({
  writeTalkingVideoHookLine: writeHookLineMock,
  writeTalkingVideoBrollPrompt: writeBrollPromptMock,
}));
vi.mock("@/lib/image-studio/talking-video-words", () => ({
  timeSpokenWords: timeSpokenWordsMock,
}));
vi.mock("@/lib/image-studio/talking-video-edit", async () => ({
  ...(await vi.importActual<
    typeof import("@/lib/image-studio/talking-video-edit")
  >("@/lib/image-studio/talking-video-edit")),
  editTalkingVideo: editTalkingVideoMock,
  editShortVideo: editShortVideoMock,
}));
vi.mock("@/lib/image-studio/talking-video", async () => ({
  ...(await vi.importActual<typeof import("@/lib/image-studio/talking-video")>(
    "@/lib/image-studio/talking-video",
  )),
  frameTalkingVideoPresenter: vi.fn(async () => new Uint8Array([9])),
  keepVideoPicture: vi.fn(async () => new Uint8Array([9])),
  fitVideoPicture: vi.fn(async (bytes: Uint8Array) => ({ bytes })),
}));
vi.mock("@/lib/image-studio/studio-brand", async () => ({
  ...(await vi.importActual<typeof import("@/lib/image-studio/studio-brand")>(
    "@/lib/image-studio/studio-brand",
  )),
  loadStudioBrand: loadStudioBrandMock,
}));
vi.mock("@/services/image-studio-assets.service", () => ({
  readAssetBytes: readAssetBytesMock,
}));

import type { MainnetScope } from "@/lib/db/network-scope";
import { fitVideoPicture } from "@/lib/image-studio/talking-video";
import { BrowserBusy, SiteShotUnavailable } from "@/lib/site-capture";
import {
  createShortVideoJob,
  reconcileJob,
  recoverUnclaimedReservations,
  requestVideoShape,
  settleWithMedia,
  sweepShare,
} from "@/services/image-studio-jobs.service";

const {
  projectImageJobAggregateMock,
  projectImageJobCountMock,
  projectImageAssetFindUniqueMock,
  projectImageAssetFindFirstMock,
} = vi.hoisted(() => ({
  projectImageJobAggregateMock: vi.fn(),
  projectImageJobCountMock: vi.fn(),
  projectImageAssetFindUniqueMock: vi.fn(),
  projectImageAssetFindFirstMock: vi.fn(),
}));

/** The charge's Network, handed down as the entry point would. */
const scope = { network: "mainnet" } as MainnetScope;

/** 130 characters: quoted at 10 seconds. */
const SCRIPT = `${"Stop scrolling. ".repeat(8)}ok`;
const WORDS = [
  { text: "Stop", start: 0.1, end: 0.4 },
  { text: "scrolling.", start: 0.45, end: 1 },
];
const PICTURE = "4b8f6f1e-1c1a-4a5e-9a51-1b9d5f6f2a01";
const STORY = {
  beats: [
    {
      kind: "hook",
      title: "Stop scrolling.",
      kicker: "",
      detail: "",
      source: 0,
      focus: 50,
    },
  ],
  cta: "",
};

const BASE_INPUT = {
  projectId: "project-1",
  workspaceId: "workspace-1",
  userId: "user-1",
  format: "voiceover" as const,
  script: SCRIPT,
  voice: "Sarah",
  languageCode: "en",
  pictures: {
    assetIds: [PICTURE],
    fileIds: [],
    actor: {
      kind: "interactive" as const,
      userId: "user-1",
      organizationId: null,
    },
  },
  idempotencyKey: "key-abcdefgh",
};
const CMO_INPUT = { ...BASE_INPUT, forCmoMonth: true };

let stored: Record<string, unknown> = {};

beforeEach(() => {
  projectImageJobAggregateMock.mockResolvedValue({
    _sum: { chargedCents: null },
  });
  projectImageJobCountMock.mockResolvedValue(0);
  projectImageAssetFindUniqueMock.mockResolvedValue(null);
  projectImageAssetFindFirstMock.mockResolvedValue(null);
  vi.clearAllMocks();
  assetCreateMock.mockImplementation(async ({ data }) => ({
    id: "asset-1",
    ...data,
  }));
  jobCreateManyMock.mockImplementation(async () => ({ count: 1 }));
  getEnvMock.mockReturnValue({
    FAL_KEY: "k",
    IMAGE_STUDIO_BLOB_READ_WRITE_TOKEN: "studio-private-store-token",
  });
  requireProjectAccessMock.mockResolvedValue({
    projectId: "project-1",
    workspaceId: "workspace-1",
    userId: "user-1",
    organizationId: null,
  });
  getBalanceMock.mockResolvedValue(10_000_000_000_000n);
  jobFindUniqueMock.mockResolvedValue(null);
  jobCreateMock.mockImplementation(async ({ data }) => {
    stored = {
      id: "job-1",
      status: "PENDING",
      submitAttempts: 0,
      pendingMediaUrl: null,
      createdAt: new Date(),
      ...data,
    };
    return stored;
  });
  jobFindUniqueOrThrowMock.mockImplementation(async () => stored);
  jobUpdateMock.mockImplementation(async ({ data }) => {
    stored = { ...stored, ...data };
    return stored;
  });
  jobUpdateManyMock.mockResolvedValue({ count: 1 });
  submitToQueueMock.mockResolvedValue({ kind: "queued", requestId: "fal-1" });
  speakVoiceoverMock.mockResolvedValue({
    bytes: new Uint8Array([1, 2, 3]),
    costUsd: 0.01,
    durationSeconds: 8.4,
    sentences: [],
  });
  timeSpokenWordsMock.mockResolvedValue(WORDS);
  directVoiceoverMock.mockResolvedValue(STORY);
  projectFindUniqueMock.mockResolvedValue({
    id: "project-1",
    name: "Roastery",
    logo: null,
    websiteUrl: "https://roastery.example",
  });
  captureSitePageMock.mockResolvedValue(new Uint8Array([5]));
  loadEndCardMock.mockResolvedValue(null);
  writeHookLineMock.mockResolvedValue("Stop the scroll");
  putMock.mockImplementation(async (pathname: string) => ({ pathname }));
  uploadReferenceMock.mockResolvedValue(
    "https://v3b.fal.media/files/voice.mp3",
  );
  assetCountMock.mockResolvedValue(1);
  assetFindManyMock.mockResolvedValue([
    { id: PICTURE, blobPathname: "projects/project-1/image-studio/pic.png" },
  ]);
  readAssetBytesMock.mockResolvedValue(new Uint8Array([7]));
  loadStudioBrandMock.mockResolvedValue({ designColors: ["#123456"] });
});

describe("starting a short", () => {
  it("keeps the voice lease current through a slow storyboard", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    try {
      const duringStoryboard = vi.fn();
      directVoiceoverMock.mockImplementationOnce(async () => {
        await vi.advanceTimersByTimeAsync(110_000);
        duringStoryboard(jobUpdateManyMock.mock.calls.at(-1)![0]);
        return STORY;
      });
      const job = await createShortVideoJob(CMO_INPUT);
      const { where, data } = duringStoryboard.mock.calls[0]![0];
      expect(where).toMatchObject({
        id: "job-1",
        submitAttempts: 1,
        status: { in: ["PENDING", "SUBMITTING"] },
      });
      expect(data).toEqual({ submitLeaseAt: expect.any(Date) });
      expect(data.submitLeaseAt.getTime()).toBeGreaterThan(Date.now() - 90_000);
      expect(job.status).toBe("QUEUED");
      expect(submitToQueueMock).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("hands a second short back to reservation recovery while one prepares", async () => {
    let finishStoryboard = () => {};
    directVoiceoverMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishStoryboard = () => resolve(STORY);
        }),
    );
    const first = createShortVideoJob(CMO_INPUT);
    await vi.waitFor(() => expect(directVoiceoverMock).toHaveBeenCalledOnce());

    const second: Record<string, unknown> = {};
    jobCreateMock.mockImplementationOnce(async ({ data }) =>
      Object.assign(second, {
        id: "job-2",
        status: "PENDING",
        submitAttempts: 0,
        pendingMediaUrl: null,
        createdAt: new Date(),
        ...data,
      }),
    );
    jobFindUniqueOrThrowMock.mockImplementation(async ({ where }) =>
      where.id === "job-2" ? second : stored,
    );
    const refused = await createShortVideoJob({
      ...CMO_INPUT,
      idempotencyKey: "key-second-short",
    });

    expect(refused).toBe(second);
    expect(speakVoiceoverMock).toHaveBeenCalledOnce();
    expect(jobUpdateManyMock).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: "job-2",
        submitAttempts: 1,
        status: "PENDING",
        submittedAt: null,
        AND: { falRequestId: null },
      }),
      data: { submitAttempts: 0, submitLeaseAt: expect.any(Date) },
    });

    finishStoryboard();
    expect((await first).status).toBe("QUEUED");
    expect(submitToQueueMock).toHaveBeenCalledOnce();

    // The slot is free again: the next short prepares.
    jobFindUniqueOrThrowMock.mockImplementation(async () => stored);
    await createShortVideoJob({
      ...CMO_INPUT,
      idempotencyKey: "key-third-short",
    });
    expect(speakVoiceoverMock).toHaveBeenCalledTimes(2);
  });

  it("defers a short unpaid when the instance's temp directory is full, instead of failing it", async () => {
    captureSitePageMock.mockRejectedValue(
      Object.assign(new Error("ENOSPC: no space left on device, write"), {
        code: "ENOSPC",
      }),
    );

    const deferred = await createShortVideoJob({
      ...CMO_INPUT,
      format: "site_tour" as const,
      pictures: { assetIds: [], fileIds: [] },
    });

    expect(speakVoiceoverMock).not.toHaveBeenCalled();
    expect(submitToQueueMock).not.toHaveBeenCalled();
    expect(deferred.status).toBe("PENDING");
    expect(jobUpdateManyMock).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "job-1", status: "PENDING" }),
      data: { submitAttempts: 0, submitLeaseAt: expect.any(Date) },
    });
  });

  it("fails a short with nothing real to show before any voice, and asks a site that turned us away once", async () => {
    expectCoreLog("warn", "A video went without a picture");
    expectCoreLog("warn", "An image generation failed before it was sent");
    captureSitePageMock.mockRejectedValue(
      new SiteShotUnavailable({ reason: "bot_check", by: "cloudflare" }),
    );
    listBrandPicturesMock.mockResolvedValue([]);

    const out = await createShortVideoJob({
      ...BASE_INPUT,
      format: "site_tour" as const,
      shapes: ["9:16", "16:9"],
      pictures: { assetIds: [], fileIds: [] },
    });

    expect(out).toMatchObject({
      status: "FAILED",
      failureReason: "site_blocked",
    });
    expect(captureSitePageMock).toHaveBeenCalledOnce();
    expect(speakVoiceoverMock).not.toHaveBeenCalled();
    expect(submitToQueueMock).not.toHaveBeenCalled();
  });

  it("defers a site-only short unpaid when no browser comes free, and recovery sends it once one does", async () => {
    const siteOnly = {
      ...CMO_INPUT,
      format: "site_tour" as const,
      pictures: { assetIds: [], fileIds: [] },
    };
    captureSitePageMock.mockRejectedValue(new BrowserBusy("queue timeout"));

    const deferred = await createShortVideoJob(siteOnly);

    // Capacity, not a missing site: nothing bought, nothing failed.
    expect(speakVoiceoverMock).not.toHaveBeenCalled();
    expect(submitToQueueMock).not.toHaveBeenCalled();
    expect(deferred.status).toBe("PENDING");
    expect(jobUpdateManyMock).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: "job-1",
        status: "PENDING",
        submitAttempts: 1,
        submittedAt: null,
      }),
      data: { submitAttempts: 0, submitLeaseAt: expect.any(Date) },
    });

    // Past the 30-minute limit for a dead process, a deferred video still
    // gets its attempt. Deferred again, it is not counted as sent.
    const row = {
      id: "job-1",
      createdAt: new Date(Date.now() - 45 * 60_000),
      submitLeaseAt: new Date(Date.now() - 5 * 60_000),
      projectId: "project-1",
      requestedByUserId: "user-1",
      kind: "TALKING_VIDEO",
      settings: stored.settings,
    };
    jobFindManyMock.mockImplementation(async ({ where }) =>
      where.status === "PENDING" && where.submitLeaseAt?.not === null
        ? [row]
        : [],
    );
    stored = { ...stored, status: "PENDING", submitAttempts: 0 };
    expect(await recoverUnclaimedReservations()).toEqual({
      submitted: 0,
      abandoned: 0,
      denied: 0,
    });
    expect(jobFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ submitLeaseAt: { not: null } }),
        orderBy: [{ submitLeaseAt: "asc" }, { id: "asc" }],
      }),
    );
    expect(speakVoiceoverMock).not.toHaveBeenCalled();

    captureSitePageMock.mockResolvedValue(new Uint8Array([5]));
    stored = { ...stored, status: "PENDING", submitAttempts: 0 };
    expect(await recoverUnclaimedReservations()).toMatchObject({
      submitted: 1,
      abandoned: 0,
    });
    expect(speakVoiceoverMock).toHaveBeenCalledOnce();
    expect(submitToQueueMock).toHaveBeenCalledOnce();
  });

  it("keeps half of every sweep for deferred videos, and gives either side what the other leaves", () => {
    const rows = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, index) => `${prefix}${index}`);

    const full = sweepShare(rows("d", 30), rows("f", 30));
    expect(full).toHaveLength(20);
    expect(full.filter((id) => id.startsWith("d"))).toEqual(rows("d", 10));
    expect(full.slice(0, 4)).toEqual(["d0", "f0", "d1", "f1"]);

    expect(sweepShare(rows("d", 30), rows("f", 3))).toHaveLength(20);
    expect(sweepShare(rows("d", 2), rows("f", 30))).toHaveLength(20);
    expect(sweepShare([], rows("f", 30))).toEqual(rows("f", 20));
  });

  it("quotes music, voice and timing, and sends the music as its one request", async () => {
    await createShortVideoJob(CMO_INPUT);

    expect(jobCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        kind: "TALKING_VIDEO",
        model: "fal-ai/lyria2",
        referenceAssetIds: [PICTURE],
        settings: expect.objectContaining({
          format: "voiceover",
          presenterId: null,
          music: true,
          broll: false,
          siteShots: false,
        }),
        // $0.10 music, 130 characters of voice and 10 s of timing.
        chargedCents: convertCreditsToCents(12),
      }),
    });
    expect(jobUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          voiceBlobPathname: "projects/project-1/image-studio/job-1-voice.mp3",
          settings: expect.objectContaining({
            words: WORDS,
            hookLine: "Stop scrolling.",
            storyboard: STORY,
            sitePagePathname: null,
            picturePathnames: [
              "projects/project-1/image-studio/job-1-picture-0.jpg",
            ],
          }),
        },
      }),
    );
    expect(directVoiceoverMock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        words: WORDS,
        seconds: 9,
        pictures: [new Uint8Array([9])],
      }),
    );
    expect(readAssetBytesMock).toHaveBeenCalledTimes(1);
    expect(writeHookLineMock).not.toHaveBeenCalled();
    expect(captureSitePageMock).not.toHaveBeenCalled();
    expect(submitToQueueMock).toHaveBeenCalledTimes(1);
    expect(submitToQueueMock).toHaveBeenCalledWith(
      expect.objectContaining({ model: "fal-ai/lyria2" }),
    );
  });

  it("respects a manual Studio voiceover's supplied hook and gallery at 9:16", async () => {
    await createShortVideoJob({
      ...BASE_INPUT,
      shapes: ["9:16"],
      hookLine: "Fresh this week",
    });
    expect(stored.settings).toMatchObject({
      hookLine: "Fresh this week",
      sitePagePathname: "projects/project-1/image-studio/job-1-site.jpg",
      picturePathnames: ["projects/project-1/image-studio/job-1-picture-0.jpg"],
    });
    expect(stored.settings).not.toHaveProperty("storyboard");
    expect(directVoiceoverMock).not.toHaveBeenCalled();
    expect(writeHookLineMock).not.toHaveBeenCalled();
  });

  it("keeps a supplied hook on a non-vertical CMO short", async () => {
    await createShortVideoJob({
      ...CMO_INPUT,
      shapes: ["4:5"],
      hookLine: "Fresh this week",
    });

    expect(writeHookLineMock).not.toHaveBeenCalled();
    expect(directVoiceoverMock).not.toHaveBeenCalled();
    expect(stored.settings).toMatchObject({ hookLine: "Fresh this week" });
  });

  it("makes a vertical voiceover with no site or pictures and replays the saved story without a second call", async () => {
    projectFindUniqueMock.mockResolvedValue({
      name: "Roastery",
      websiteUrl: null,
    });
    const input = {
      ...CMO_INPUT,
      pictures: { assetIds: [], fileIds: [] },
      direction: "Keep the opening dark.",
      hookLine: "A different promise",
    };
    await createShortVideoJob(input);
    jobFindUniqueMock.mockResolvedValue(stored);
    await createShortVideoJob(input);
    expect(jobCreateMock.mock.calls[0]?.[0].data.settings).toMatchObject({
      storyboardPending: true,
      hookLine: input.hookLine,
    });
    expect(stored.settings).not.toHaveProperty("storyboardPending");
    expect(stored.settings).toMatchObject({
      direction: input.direction,
      storyboard: STORY,
      hookLine: "Stop scrolling.",
      picturePathnames: [],
    });
    expect(directVoiceoverMock).toHaveBeenCalledExactlyOnceWith({
      words: WORDS,
      seconds: 9,
      pictures: [],
      proposedHook: input.hookLine,
      direction: input.direction,
    });
    expect(speakVoiceoverMock).toHaveBeenCalledTimes(1);
    expect(submitToQueueMock).toHaveBeenCalledTimes(1);
    expect(captureSitePageMock).not.toHaveBeenCalled();
    expect(writeHookLineMock).not.toHaveBeenCalled();
  });

  it("times a slideshow's lines for reading and speaks nothing", async () => {
    await createShortVideoJob({
      ...BASE_INPUT,
      format: "slideshow",
      script: "Shipped the code?\nNow ship the page.\nTry it free today",
    });

    expect(speakVoiceoverMock).not.toHaveBeenCalled();
    expect(jobCreateMock.mock.calls[0]![0].data.chargedCents).toBe(
      convertCreditsToCents(10),
    );
    const settings = stored.settings as { words: { text: string }[] };
    expect(settings.words.map((word) => word.text).at(-1)).toBe("today.");
  });

  it("spreads the words over the voice when they could not be timed", async () => {
    timeSpokenWordsMock.mockResolvedValue([]);

    await createShortVideoJob(CMO_INPUT);

    const settings = stored.settings as {
      words: { end: number }[];
      durationSeconds: number;
    };
    expect(settings.words).toHaveLength(17);
    expect(settings.words.at(-1)!.end).toBeCloseTo(settings.durationSeconds);
  });

  it("refuses a website tour for a Project without a website", async () => {
    projectFindUniqueMock.mockResolvedValue({ websiteUrl: null });

    await expect(
      createShortVideoJob({ ...BASE_INPUT, format: "site_tour" }),
    ).rejects.toMatchObject({ status: 422 });
    expect(jobCreateMock).not.toHaveBeenCalled();
  });

  it("refuses a launch without the date of what it announces", async () => {
    await expect(
      createShortVideoJob({ ...BASE_INPUT, format: "launch", launchDate: " " }),
    ).rejects.toMatchObject({ status: 422 });
    expect(jobCreateMock).not.toHaveBeenCalled();
  });

  it("keeps a launch's date, and no date on any other short", async () => {
    await createShortVideoJob({
      ...BASE_INPUT,
      format: "launch",
      launchDate: "3 December",
    });
    expect(stored.settings).toMatchObject({
      format: "launch",
      launchDate: "3 December",
    });

    await createShortVideoJob({
      ...BASE_INPUT,
      idempotencyKey: "short-other-1",
      launchDate: "3 December",
    });
    expect(stored.settings).not.toHaveProperty("launchDate");
  });

  it("still requires a source for a non-vertical shape", async () => {
    projectFindUniqueMock.mockResolvedValue({ websiteUrl: null });

    await expect(
      createShortVideoJob({
        ...CMO_INPUT,
        shapes: ["9:16", "16:9"],
        pictures: { ...BASE_INPUT.pictures, assetIds: [] },
      }),
    ).rejects.toMatchObject({ status: 422 });
  });

  it("still requires a picture or a site for a vertical Studio voiceover", async () => {
    projectFindUniqueMock.mockResolvedValue({ websiteUrl: null });
    await expect(
      createShortVideoJob({
        ...BASE_INPUT,
        shapes: ["9:16"],
        pictures: { assetIds: [], fileIds: [] },
      }),
    ).rejects.toMatchObject({ status: 422 });
    expect(speakVoiceoverMock).not.toHaveBeenCalled();
  });

  it("refuses a picture that is not in the Project", async () => {
    assetCountMock.mockResolvedValue(0);

    await expect(createShortVideoJob(BASE_INPUT)).rejects.toMatchObject({
      status: 404,
    });
  });

  it("refuses a script that speaks as a customer", async () => {
    await expect(
      createShortVideoJob({
        ...BASE_INPUT,
        script:
          "I've been using this planner for a month and it changed my life.",
      }),
    ).rejects.toMatchObject({ status: 422 });
  });
});

describe("a short's music arriving", () => {
  beforeEach(async () => {
    await createShortVideoJob(CMO_INPUT);
    stored = { ...stored, status: "RUNNING", falRequestId: "fal-1" };
    jobFindUniqueMock.mockImplementation(async () => ({
      ...stored,
      asset: null,
    }));
    downloadMediaMock.mockResolvedValue({
      bytes: new Uint8Array([4]),
      contentType: "audio/wav",
    });
    // Stop at the upload: storing is the image job's own, tested path.
    putMock.mockRejectedValue(new Error("stop at the upload"));
  });

  it("reuses the vertical storyboard and uncropped pictures on storage retries without a logo", async () => {
    editShortVideoMock.mockResolvedValue({
      bytes: new Uint8Array([8]),
      durationSeconds: 9.2,
    });

    await settleWithMedia(
      scope,
      "job-1",
      "https://v3b.fal.media/files/music.wav",
    );
    await settleWithMedia(
      scope,
      "job-1",
      "https://v3b.fal.media/files/music.wav",
    );

    expect(downloadMediaMock).toHaveBeenCalledWith(
      "https://v3b.fal.media/files/music.wav",
      expect.any(Number),
      "audio/wav",
    );
    expect(editShortVideoMock).toHaveBeenCalledTimes(2);
    expect(editShortVideoMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        format: "voiceover",
        words: WORDS,
        hookLine: "Stop scrolling.",
        storyboard: {
          story: STORY,
          colors: ["#123456"],
          brandName: "roastery.example",
        },
        music: new Uint8Array([4]),
        voice: new Uint8Array([7]),
        pictures: [{ bytes: new Uint8Array([7]) }],
        cardColour: "0x123456",
      }),
    );
    expect(editShortVideoMock.mock.calls[0]?.[0]).not.toHaveProperty("page");
    expect(fitVideoPicture).not.toHaveBeenCalled();
    expect(directVoiceoverMock).toHaveBeenCalledTimes(1);
    expect(speakVoiceoverMock).toHaveBeenCalledTimes(1);
    // No cut-out or caption request: a short has no presenter clip.
    expect(submitToQueueMock).toHaveBeenCalledTimes(1);
    expect(putMock).toHaveBeenLastCalledWith(
      expect.any(String),
      new Uint8Array([8]),
      expect.objectContaining({ contentType: "video/mp4" }),
    );
  });

  it("uses the project name for a brand without a website, logo or pictures", async () => {
    projectFindUniqueMock.mockResolvedValue({
      name: "Roastery",
      websiteUrl: null,
    });
    stored = {
      ...stored,
      settings: { ...(stored.settings as object), picturePathnames: [] },
    };
    editShortVideoMock.mockResolvedValue({
      bytes: new Uint8Array([8]),
      durationSeconds: 9.2,
    });
    await settleWithMedia(
      scope,
      "job-1",
      "https://v3b.fal.media/files/music.wav",
    );
    expect(editShortVideoMock).toHaveBeenCalledWith(
      expect.objectContaining({
        storyboard: expect.objectContaining({ brandName: "Roastery" }),
        pictures: [],
      }),
    );

    editShortVideoMock.mockClear();
    projectFindUniqueMock.mockResolvedValue({
      name: "CMO.xyz · nmkr.io",
      websiteUrl: null,
    });
    await settleWithMedia(
      scope,
      "job-1",
      "https://v3b.fal.media/files/music.wav",
    );
    expect(editShortVideoMock).toHaveBeenCalledWith(
      expect.objectContaining({
        storyboard: expect.objectContaining({ brandName: "nmkr.io" }),
        pictures: [],
      }),
    );
  });

  it("keeps the original fitted images and page for an older short with no storyboard", async () => {
    stored = {
      ...stored,
      settings: {
        ...(stored.settings as object),
        storyboard: undefined,
        siteShots: true,
        sitePagePathname: "old-home.jpg",
        hookLine: "Old hook",
      },
    };
    editShortVideoMock.mockResolvedValue({
      bytes: new Uint8Array([8]),
      durationSeconds: 9.2,
    });
    await settleWithMedia(
      scope,
      "job-1",
      "https://v3b.fal.media/files/music.wav",
    );
    expect(editShortVideoMock.mock.calls[0]?.[0]).not.toHaveProperty(
      "storyboard",
    );
    expect(editShortVideoMock).toHaveBeenCalledWith(
      expect.objectContaining({
        hookLine: "Old hook",
        page: new Uint8Array([7]),
      }),
    );
    expect(fitVideoPicture).toHaveBeenCalledWith(new Uint8Array([7]), "9:16", {
      opening: true,
    });
  });

  it("gives a launch its date and the brand's colours and font for its card", async () => {
    stored = {
      ...stored,
      settings: {
        ...(stored.settings as object),
        format: "launch",
        launchDate: "3 December",
      },
    };
    loadStudioBrandMock.mockResolvedValue({
      look: { colors: ["#6400FF", "#FFFFFF"], fonts: ["Inter"] },
    });
    editShortVideoMock.mockResolvedValue({
      bytes: new Uint8Array([8]),
      durationSeconds: 9.2,
    });

    await settleWithMedia(
      scope,
      "job-1",
      "https://v3b.fal.media/files/music.wav",
    );

    expect(editShortVideoMock).toHaveBeenCalledWith(
      expect.objectContaining({
        format: "launch",
        launch: {
          date: "3 December",
          brand: { colors: ["#6400FF", "#FFFFFF"], font: "Inter" },
        },
      }),
    );
  });

  it("falls back to DESIGN.md colors when Studio Brand Look saves fonts without palette colors", async () => {
    loadStudioBrandMock.mockResolvedValue({
      look: { colors: [], fonts: ["Inter"] },
      designColors: ["#ffffff", "#111111", "#11f250"],
    });
    editShortVideoMock.mockResolvedValue({
      bytes: new Uint8Array([8]),
      durationSeconds: 9.2,
    });

    await settleWithMedia(
      scope,
      "job-1",
      "https://v3b.fal.media/files/music.wav",
    );

    expect(editShortVideoMock).toHaveBeenCalledWith(
      expect.objectContaining({
        accentColour: "&H0050F211",
      }),
    );
  });

  it("derives the short's caption accent colour from the brand palette", async () => {
    loadStudioBrandMock.mockResolvedValue({
      look: { colors: ["#ff6a00", "#111111"], fonts: ["Inter"] },
    });
    editShortVideoMock.mockResolvedValue({
      bytes: new Uint8Array([8]),
      durationSeconds: 9.2,
    });

    await settleWithMedia(
      scope,
      "job-1",
      "https://v3b.fal.media/files/music.wav",
    );

    expect(editShortVideoMock).toHaveBeenCalledWith(
      expect.objectContaining({
        accentColour: "&H00006AFF",
      }),
    );
  });

  it("fails the job, uncharged, when the short cannot be put together", async () => {
    editShortVideoMock.mockRejectedValue(new Error("ffmpeg exited 1"));
    const logged = expectCoreLog("warn", "Could not put a short together");

    await settleWithMedia(
      scope,
      "job-1",
      "https://v3b.fal.media/files/music.wav",
    );

    expect(jobUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "FAILED",
          failureReason: "unknown",
        }),
      }),
    );
    expect(logged).toHaveLength(1);
  });
});

describe("delivering a short with other shapes", () => {
  beforeEach(async () => {
    await createShortVideoJob({ ...BASE_INPUT, shapes: ["4:5", "16:9"] });
    stored = { ...stored, status: "RUNNING", falRequestId: "fal-1" };
    jobFindUniqueMock.mockImplementation(async () => ({
      ...stored,
      asset: null,
    }));
    downloadMediaMock.mockResolvedValue({
      bytes: new Uint8Array([4]),
      contentType: "audio/wav",
    });
    editShortVideoMock.mockResolvedValue({
      bytes: new Uint8Array([8]),
      durationSeconds: 9.2,
    });
    putMock.mockImplementation(async (pathname: string) => ({ pathname }));
  });

  it("reserves the other shapes in the transaction that stores and charges the first", async () => {
    let reservedInTransaction = false;
    jobCreateManyMock.mockImplementation(async () => {
      reservedInTransaction = transaction.open;
      return { count: 1 };
    });

    await settleWithMedia(
      scope,
      "job-1",
      "https://v3b.fal.media/files/music.wav",
      {
        // What a provider reports is the clip's size, not the edit's.
        width: 1080,
        height: 1920,
      },
    );

    expect(assetCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ width: 1080, height: 1350 }),
      }),
    );
    expect(jobCreateManyMock).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          idempotencyKey: "video-shape:job-1:16:9",
          chargedCents: 0n,
          settings: expect.objectContaining({
            shape: "16:9",
            sourceJobId: "job-1",
          }),
        }),
      ],
      skipDuplicates: true,
    });
    expect(reservedInTransaction).toBe(true);
  });

  it("stores nothing when the other shapes cannot be reserved, so the retry makes them", async () => {
    jobCreateManyMock.mockRejectedValue(new Error("connection reset"));

    await expect(
      settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/music.wav"),
    ).rejects.toThrow("connection reset");
    // The asset and its charge were in the same transaction, which rolled back:
    // the job has no asset, so the next reconcile settles it again.
    expect(jobCreateManyMock).toHaveBeenCalledTimes(1);
    expect(assetCreateMock).toHaveBeenCalledTimes(1);
  });
});

describe("a short in several shapes", () => {
  it("only reserves a later widescreen cut of a pictureless voiceover when its page is available", async () => {
    await createShortVideoJob({
      ...CMO_INPUT,
      pictures: { assetIds: [], fileIds: [] },
      direction: "Larger type.",
    });
    jobFindUniqueMock.mockResolvedValue({ ...stored, status: "SUCCEEDED" });
    projectFindUniqueMock.mockResolvedValueOnce({ websiteUrl: null });
    await expect(requestVideoShape("job-1", "16:9")).resolves.toBe(false);
    expect(jobCreateManyMock).not.toHaveBeenCalled();
    await expect(requestVideoShape("job-1", "16:9")).resolves.toBe(true);
    expect(captureSitePageMock).toHaveBeenCalledExactlyOnceWith(
      "https://roastery.example",
      "desktop",
    );
    const settings = jobCreateManyMock.mock.calls[0]?.[0].data[0].settings;
    expect(settings).toMatchObject({
      shape: "16:9",
      siteDesktopPagePathname:
        "projects/project-1/image-studio/job-1-site-desktop.jpg",
    });
    expect(settings).not.toHaveProperty("storyboard");
    expect(settings).not.toHaveProperty("direction");
    expect(directVoiceoverMock).toHaveBeenCalledTimes(1);
  });

  it("makes the first shape it reads well in and keeps the rest for later", async () => {
    await createShortVideoJob({
      ...BASE_INPUT,
      format: "site_tour",
      shapes: ["16:9", "1:1", "9:16"],
    });

    expect(jobCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        settings: expect.objectContaining({
          aspectRatio: "9:16",
          shape: "9:16",
          // A website tour reads badly in a square.
          shapes: ["16:9"],
        }),
        // Only the first shape is quoted: the others cost nothing more.
        chargedCents: convertCreditsToCents(12),
      }),
    });
    // A phone's page for the upright shape, a desktop's for widescreen.
    expect(captureSitePageMock).toHaveBeenCalledWith(
      "https://roastery.example",
      "phone",
    );
    expect(captureSitePageMock).toHaveBeenCalledWith(
      "https://roastery.example",
      "desktop",
    );
    expect(jobUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          settings: expect.objectContaining({
            sitePagePathname: "projects/project-1/image-studio/job-1-site.jpg",
            siteDesktopPagePathname:
              "projects/project-1/image-studio/job-1-site-desktop.jpg",
          }),
        }),
      }),
    );
  });

  it("cuts another shape from the delivered short's music, uncharged", async () => {
    await createShortVideoJob({ ...CMO_INPUT, shapes: ["9:16", "16:9"] });
    expect(directVoiceoverMock).toHaveBeenCalledTimes(1);
    expect(captureSitePageMock).toHaveBeenCalledExactlyOnceWith(
      "https://roastery.example",
      "desktop",
    );
    const source = {
      ...stored,
      status: "SUCCEEDED",
      falRequestId: "fal-1",
    };
    const shape = {
      ...stored,
      id: "job-2",
      idempotencyKey: "video-shape:job-1:16:9",
      status: "RUNNING",
      falRequestId: null,
      chargedCents: 0n,
      settings: {
        ...(stored.settings as object),
        aspectRatio: "16:9",
        shape: "16:9",
        shapes: [],
        sourceJobId: "job-1",
        siteDesktopPagePathname: "desktop-page.jpg",
      },
      asset: null,
    };
    jobFindUniqueMock.mockImplementation(
      async ({ where }: { where: { id: string } }) =>
        where.id === "job-1" ? source : shape,
    );
    fetchQueueResultMock.mockResolvedValue({
      kind: "media",
      media: [{ url: "https://v3b.fal.media/files/music.wav" }],
    });
    downloadMediaMock.mockResolvedValue({
      bytes: new Uint8Array([4]),
      contentType: "audio/wav",
    });
    editShortVideoMock.mockResolvedValue({
      bytes: new Uint8Array([8]),
      durationSeconds: 9.2,
    });
    putMock.mockRejectedValue(new Error("stop at the upload"));
    const deferred = expectCoreLog("warn", "Deferred settling an image job");

    await reconcileJob(scope, "job-2");

    expect(deferred[0]?.event).toMatchObject({
      imageJobs: [{ id: "job-2", reason: "storage_unreachable" }],
    });

    expect(fetchQueueResultMock).toHaveBeenCalledWith({
      model: "fal-ai/lyria2",
      requestId: "fal-1",
    });
    expect(readAssetBytesMock).toHaveBeenCalledWith("desktop-page.jpg");
    expect(editShortVideoMock).toHaveBeenCalledWith(
      expect.objectContaining({ shape: "16:9", music: new Uint8Array([4]) }),
    );
    expect(editShortVideoMock.mock.calls[0]?.[0]).not.toHaveProperty(
      "storyboard",
    );
    // Nothing new is asked of the provider.
    expect(submitToQueueMock).toHaveBeenCalledTimes(1);
  });

  it("drops a shape whose source failed", async () => {
    jobFindUniqueMock.mockImplementation(
      async ({ where }: { where: { id: string } }) =>
        where.id === "job-1"
          ? { status: "FAILED", falRequestId: "fal-1", settings: {} }
          : {
              id: "job-2",
              kind: "TALKING_VIDEO",
              idempotencyKey: "video-shape:job-1:4:5",
              falRequestId: null,
              status: "RUNNING",
              settings: { shape: "4:5", sourceJobId: "job-1" },
            },
    );

    await reconcileJob(scope, "job-2");

    expect(fetchQueueResultMock).not.toHaveBeenCalled();
    expect(jobUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "job-2" }),
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
  });
});
