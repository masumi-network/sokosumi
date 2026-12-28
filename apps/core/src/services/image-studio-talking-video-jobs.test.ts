import { convertCreditsToCents } from "@sokosumi/utils";
import { RetryError } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiGatewayBudgetError } from "@/lib/ai-gateway-budget";
import { BrowserBusy } from "@/lib/site-capture";
import { expectCoreLog } from "@/test/core-log";

/**
 * A talking video rides the image job's row, lease, quote and webhook. What is
 * new is that Core edits the presenter's clip before storing it, and that a
 * clip without word timings is sent on for captions on the same row.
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
  cancelQueuedMock,
  uploadReferenceMock,
  downloadMediaMock,
  requireProjectAccessMock,
  getBalanceMock,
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
  jobCreateManyMock,
  assetCreateMock,
  startCmoProductionMock,
} = vi.hoisted(() => ({
  startCmoProductionMock: vi.fn(),
  jobCreateMock: vi.fn(),
  jobFindUniqueMock: vi.fn(),
  jobFindUniqueOrThrowMock: vi.fn(),
  jobUpdateMock: vi.fn(),
  jobUpdateManyMock: vi.fn(),
  getEnvMock: vi.fn(),
  submitToQueueMock: vi.fn(),
  fetchQueueStatusMock: vi.fn(),
  cancelQueuedMock: vi.fn(async () => "accepted"),
  uploadReferenceMock: vi.fn(),
  downloadMediaMock: vi.fn(),
  requireProjectAccessMock: vi.fn(),
  getBalanceMock: vi.fn(),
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
  jobCreateManyMock: vi.fn(),
  assetCreateMock: vi.fn(),
}));

vi.mock("@vercel/blob", () => ({
  put: putMock,
  get: (pathname: string) => launchMocks.blobGet(pathname),
  del: (pathname: string) => launchMocks.blobDel(pathname),
}));
vi.mock("@/services/cmo-cuso.service", () => ({
  startCmoProductionForProject: startCmoProductionMock,
}));
vi.mock("@/helpers/task-credits", async () => ({
  ...(await vi.importActual<typeof import("@/helpers/task-credits")>(
    "@/helpers/task-credits",
  )),
  createTaskEventTransaction: vi.fn(async () => "transaction-1"),
}));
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
      findFirst: vi.fn(async () => null),
      findMany: (query: unknown) => launchMocks.jobFindMany(query),
      findUnique: jobFindUniqueMock,
      findUniqueOrThrow: jobFindUniqueOrThrowMock,
      update: jobUpdateMock,
      updateMany: jobUpdateManyMock,
      createMany: jobCreateManyMock,
    },
    project: {
      findUnique: projectFindUniqueMock,
      findUniqueOrThrow: projectFindUniqueMock,
    },
    projectImageAsset: {
      findMany: vi.fn(async () => []),
      count: vi.fn(async () => 0),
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
  serializableTransaction: async (run: (tx: unknown) => Promise<unknown>) =>
    await run((await import("@/lib/db/prisma")).default),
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
  cancelQueued: cancelQueuedMock,
  uploadReference: uploadReferenceMock,
  downloadMedia: downloadMediaMock,
  fetchQueueResult: fetchQueueResultMock,
}));
vi.mock("@/lib/image-studio/talking-video-brand", () => ({
  captureTalkingVideoSitePage: captureSitePageMock,
  loadTalkingVideoEndCard: loadEndCardMock,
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
vi.mock("@/lib/drive-blob", () => ({
  driveHead: vi.fn(async (pathname: string) => ({
    access: "public",
    url: `https://blob.test/${pathname}`,
    size: 68,
  })),
  driveReadUrl: vi.fn(
    async (pathname: string) => `https://blob.test/${pathname}`,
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
  reviewPresenterFallback: vi.fn(),
}));
vi.mock("@/services/image-studio-assets.service", () => ({
  readAssetBytes: readAssetBytesMock,
}));

import type { MainnetScope } from "@/lib/db/network-scope";
import { filmCredits, filmSchema } from "@/lib/image-studio/commercial-board";
import { commercialReviewBlocker } from "@/lib/image-studio/commercial-review";
import { MediaRefusedError } from "@/lib/image-studio/fal-client";
import {
  LAUNCH_NEVER_REACHED,
  type LaunchState,
  type LaunchStore,
  newLaunchState,
  noLaunchSpend,
  readLaunchOutcome,
} from "@/lib/image-studio/launch-film";
import { TALKING_VIDEO_PRESENTERS } from "@/lib/image-studio/talking-video";
import {
  reviewPresenterFallback,
  VideoReviewError,
} from "@/lib/image-studio/talking-video-edit";
import { type CaptureMiss, SiteShotUnavailable } from "@/lib/site-capture";
import {
  advanceLaunchFilmJob,
  advanceLaunchFilms,
  createCommercialVideoJob,
  createTalkingVideoJob,
  failImageJob,
  reconcileJob,
  requestVideoShape,
  settleWithMedia,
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
const PRESENTER = TALKING_VIDEO_PRESENTERS[0]!;
const WORDS = [
  { text: "Stop", start: 0.1, end: 0.4 },
  { text: "scrolling.", start: 0.45, end: 1 },
];

const BASE_INPUT = {
  projectId: "project-1",
  workspaceId: "workspace-1",
  userId: "user-1",
  script: SCRIPT,
  voice: "Sarah",
  languageCode: "en",
  presenter: { kind: "stock" as const, id: PRESENTER.id },
  idempotencyKey: "key-abcdefgh",
};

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
  jobCreateManyMock.mockResolvedValue({ count: 1 });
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
  jobUpdateMock.mockImplementation(async ({ data }) => ({
    ...stored,
    ...data,
  }));
  jobUpdateManyMock.mockResolvedValue({ count: 1 });
  submitToQueueMock.mockResolvedValue({ kind: "queued", requestId: "fal-1" });
  speakVoiceoverMock.mockResolvedValue({
    bytes: new Uint8Array([1, 2, 3]),
    costUsd: 0.01,
    durationSeconds: 8.4,
    sentences: [],
  });
  timeSpokenWordsMock.mockResolvedValue(WORDS);
  projectFindUniqueMock.mockResolvedValue({
    id: "project-1",
    name: "Roastery",
    logo: null,
    websiteUrl: null,
  });
  captureSitePageMock.mockRejectedValue(
    new SiteShotUnavailable({ reason: "no_response" }),
  );
  listBrandPicturesMock.mockResolvedValue([]);
  loadEndCardMock.mockResolvedValue(null);
  writeHookLineMock.mockResolvedValue("Stop the scroll");
  putMock.mockResolvedValue({
    pathname: "projects/project-1/image-studio/job-1-voice.mp3",
  });
  uploadReferenceMock.mockResolvedValue(
    "https://v3b.fal.media/files/voice.mp3",
  );
});

describe("starting a talking video that shows the site", () => {
  beforeEach(() => {
    projectFindUniqueMock.mockResolvedValue({
      websiteUrl: "https://roastery.example",
    });
  });

  it("quotes the cut-out and keeps the site's screenshot", async () => {
    captureSitePageMock.mockResolvedValue(new Uint8Array([5]));
    putMock.mockImplementation(async (pathname: string) => ({ pathname }));

    await createTalkingVideoJob(BASE_INPUT);

    expect(jobCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        settings: expect.objectContaining({ siteShots: true }),
        // 10 s: the cut-out adds about 10 cents.
        chargedCents: convertCreditsToCents(62),
      }),
    });
    expect(captureSitePageMock).toHaveBeenCalledWith(
      "https://roastery.example",
      "phone",
    );
    expect(jobUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          settings: expect.objectContaining({
            siteShots: true,
            sitePagePathname: "projects/project-1/image-studio/job-1-site.jpg",
          }),
        }),
      }),
    );
  });

  it("takes the cut-out off the charge when the site does not load", async () => {
    expectCoreLog("warn", "A video went without a picture");
    await createTalkingVideoJob(BASE_INPUT);

    expect(jobUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          settings: expect.objectContaining({
            siteShots: false,
            sitePagePathname: null,
          }),
          chargedCents: convertCreditsToCents(52),
        }),
      }),
    );
  });

  it("leaves the site out when the caller turned it off", async () => {
    await createTalkingVideoJob({ ...BASE_INPUT, siteShots: false });

    expect(jobCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        settings: expect.objectContaining({ siteShots: false }),
        chargedCents: convertCreditsToCents(52),
      }),
    });
    expect(captureSitePageMock).not.toHaveBeenCalled();
  });
});

describe("starting a talking video with extras", () => {
  /** A hook of four seconds: room for the presenter's first second and a clip. */
  const LONG_HOOK = [
    { text: "Your", start: 0.1, end: 0.6 },
    { text: "inbox", start: 0.7, end: 1.6 },
    { text: "is", start: 1.7, end: 2.4 },
    { text: "full.", start: 2.5, end: 4 },
    { text: "Stop.", start: 4.6, end: 5 },
  ];

  it("stops before paid extras when the voice lease has been swept", async () => {
    timeSpokenWordsMock.mockResolvedValue(LONG_HOOK);
    writeBrollPromptMock.mockResolvedValue("A laptop");
    jobUpdateManyMock
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    await createTalkingVideoJob({ ...BASE_INPUT, broll: true, music: true });
    expect(speakVoiceoverMock).toHaveBeenCalledOnce();
    expect(writeBrollPromptMock).toHaveBeenCalledOnce();
    expect(jobUpdateManyMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "SUBMITTING",
          submittedAt: expect.any(Date),
          submitLeaseAt: expect.any(Date),
        }),
      }),
    );
    expect(submitToQueueMock).not.toHaveBeenCalled();
  });

  it("quotes them and starts the clip and the music beside the presenter", async () => {
    timeSpokenWordsMock.mockResolvedValue(LONG_HOOK);
    writeBrollPromptMock.mockResolvedValue("Hands on a laptop at a desk.");
    submitToQueueMock.mockImplementation(
      async ({ model }: { model: string }) => ({
        kind: "queued",
        requestId: model.includes("wan")
          ? "fal-broll"
          : model.includes("lyria")
            ? "fal-music"
            : "fal-1",
      }),
    );

    await createTalkingVideoJob({ ...BASE_INPUT, broll: true, music: true });

    expect(writeBrollPromptMock).toHaveBeenCalledExactlyOnceWith({
      script: SCRIPT,
      spokenDuringShot: "inbox is full.",
      visibleSeconds: 3.06,
    });
    expect(jobCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        // 52 for the video, 50 for the clip, 10 for the music.
        chargedCents: convertCreditsToCents(112),
      }),
    });
    expect(submitToQueueMock).toHaveBeenCalledWith({
      model: "fal-ai/wan-25-preview/text-to-video",
      input: expect.objectContaining({
        prompt: "Hands on a laptop at a desk.",
        aspect_ratio: "9:16",
        resolution: "720p",
        duration: "5",
      }),
      webhookUrl: null,
    });
    expect(submitToQueueMock).toHaveBeenCalledWith(
      expect.objectContaining({ model: "fal-ai/lyria2", webhookUrl: null }),
    );
    expect(jobUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          settings: expect.objectContaining({
            brollRequestId: "fal-broll",
            musicRequestId: "fal-music",
          }),
        }),
      }),
    );
  });

  it("makes no clip for a hook too short to show one, and does not charge for it", async () => {
    writeBrollPromptMock.mockResolvedValue("Hands on a laptop at a desk.");
    submitToQueueMock.mockResolvedValue({ kind: "queued", requestId: "fal-1" });

    await createTalkingVideoJob({ ...BASE_INPUT, broll: true });

    expect(writeBrollPromptMock).not.toHaveBeenCalled();
    expect(submitToQueueMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ model: "fal-ai/wan-25-preview/text-to-video" }),
    );
    expect(jobUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          settings: expect.objectContaining({ broll: false }),
          chargedCents: convertCreditsToCents(52),
        }),
      }),
    );
  });

  it("takes an extra that could not be started off the charge", async () => {
    timeSpokenWordsMock.mockResolvedValue(LONG_HOOK);
    writeBrollPromptMock.mockResolvedValue(null);
    submitToQueueMock
      .mockResolvedValueOnce({ kind: "rejected", status: 422 })
      .mockResolvedValue({ kind: "queued", requestId: "fal-1" });

    await createTalkingVideoJob({ ...BASE_INPUT, broll: true, music: true });

    expect(jobUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          settings: expect.objectContaining({ broll: false, music: false }),
          chargedCents: convertCreditsToCents(52),
        }),
      }),
    );
  });
});

describe("starting a talking video", () => {
  it("quotes the script, keeps the voice and sends the photo with it", async () => {
    await createTalkingVideoJob(BASE_INPUT);

    expect(jobCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        kind: "TALKING_VIDEO",
        model: "heygen/avatar-6/turbo/image-to-video",
        prompt: SCRIPT,
        settings: {
          aspectRatio: "9:16",
          durationSeconds: 10,
          resolution: "1080p",
          voice: "Sarah",
          presenterId: PRESENTER.id,
          languageCode: "en",
          words: [],
          hookLine: null,
          siteShots: false,
          sitePagePathname: null,
          broll: false,
          brollRequestId: null,
          music: false,
          musicRequestId: null,
          format: null,
          picturePathnames: [],
          shape: "9:16",
          shapes: [],
          sourceJobId: null,
          siteDesktopPagePathname: null,
        },
        // 10 s at $0.05, plus the voice and timing its words.
        chargedCents: convertCreditsToCents(52),
      }),
    });
    expect(speakVoiceoverMock).toHaveBeenCalledWith({
      text: SCRIPT,
      voice: "Sarah",
      languageCode: "en",
    });
    expect(timeSpokenWordsMock).toHaveBeenCalledWith({
      audioUrl: "https://v3b.fal.media/files/voice.mp3",
      script: SCRIPT,
      languageCode: "en",
    });
    // The spoken length replaces the quoted one; the quote stays as shown.
    expect(jobUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          voiceBlobPathname: "projects/project-1/image-studio/job-1-voice.mp3",
          settings: expect.objectContaining({
            durationSeconds: 9,
            words: WORDS,
            hookLine: "Stop the scroll",
          }),
        },
      }),
    );
    expect(submitToQueueMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "heygen/avatar-6/turbo/image-to-video",
        input: {
          image_url: PRESENTER.imageUrl,
          audio_url: "https://v3b.fal.media/files/voice.mp3",
          resolution: "1080p",
        },
      }),
    );
  });

  it("records consent with a person's own photo", async () => {
    const consentAt = new Date("2026-11-18T10:00:00Z");
    jobFindUniqueOrThrowMock.mockRejectedValue(new Error("stop before send"));

    await expect(
      createTalkingVideoJob({
        ...BASE_INPUT,
        presenter: {
          kind: "file",
          fileId: "9b2f6c0e-6f0e-4b56-9d59-1d1c9c7a7b11",
          actor: { kind: "soko_bot", userId: "user-1", organizationId: null },
          consentAt,
        },
      }),
    ).rejects.toThrow("stop before send");

    expect(jobCreateMock.mock.calls[0]![0].data).toMatchObject({
      referenceFileIds: ["9b2f6c0e-6f0e-4b56-9d59-1d1c9c7a7b11"],
      presenterConsentAt: consentAt,
      settings: expect.objectContaining({ presenterId: null }),
    });
  });

  it("refuses a presenter that is not in the catalog before reserving", async () => {
    await expect(
      createTalkingVideoJob({
        ...BASE_INPUT,
        presenter: { kind: "stock", id: "nobody" },
      }),
    ).rejects.toMatchObject({ status: 422 });
    expect(jobCreateMock).not.toHaveBeenCalled();
    expect(speakVoiceoverMock).not.toHaveBeenCalled();
  });

  it("refuses a script that speaks as a customer before reserving", async () => {
    await expect(
      createTalkingVideoJob({
        ...BASE_INPUT,
        script:
          "I've been using this planner for a month and it changed my life.",
      }),
    ).rejects.toMatchObject({ status: 422 });
    expect(jobCreateMock).not.toHaveBeenCalled();
  });

  it("fails the job without sending when the voice cannot be made", async () => {
    speakVoiceoverMock.mockRejectedValue(new Error("voice service down"));
    const logged = expectCoreLog(
      "warn",
      "An image generation failed before it was sent",
    );

    await createTalkingVideoJob(BASE_INPUT);

    expect(submitToQueueMock).not.toHaveBeenCalled();
    expect(jobUpdateMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "FAILED",
          failureReason: "voice_unavailable",
        }),
      }),
    );
    expect(logged).toHaveLength(1);
  });

  it("reads the voice's length from the mp3 when it comes without timings", async () => {
    speakVoiceoverMock.mockResolvedValue({
      // 7.6 s of a 128 kbps mp3.
      bytes: new Uint8Array(121_600),
      costUsd: 0.01,
      durationSeconds: null,
      sentences: [],
    });

    await createTalkingVideoJob(BASE_INPUT);

    expect(jobUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          settings: expect.objectContaining({ durationSeconds: 8 }),
        }),
      }),
    );
  });

  it("refuses a voice that runs far longer than the quote", async () => {
    speakVoiceoverMock.mockResolvedValue({
      bytes: new Uint8Array([1]),
      costUsd: 0.01,
      durationSeconds: 21,
      sentences: [],
    });
    expectCoreLog("warn", "An image generation failed before it was sent");

    await createTalkingVideoJob(BASE_INPUT);

    expect(submitToQueueMock).not.toHaveBeenCalled();
  });
});

describe("the presenter model's video arriving", () => {
  const AVATAR_URL = "https://v3b.fal.media/files/avatar.mp4";
  const waiting = {
    kind: "TALKING_VIDEO",
    falRequestId: "fal-1",
    pendingMediaUrl: null,
    settings: { languageCode: "de" },
  };

  it("sends it on for captions when the voice's words were not timed", async () => {
    jobFindUniqueMock.mockResolvedValue(waiting);
    submitToQueueMock.mockResolvedValue({ kind: "queued", requestId: "fal-2" });

    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");

    expect(submitToQueueMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "fal-ai/workflow-utilities/auto-subtitle",
        input: expect.objectContaining({
          video_url: AVATAR_URL,
          language: "de",
        }),
      }),
    );
    // The lease is taken on the request the video answers.
    expect(jobUpdateManyMock.mock.calls[0]![0].where).toMatchObject({
      id: "job-1",
      falRequestId: "fal-1",
    });
    expect(jobUpdateManyMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          falRequestId: "fal-2",
          pendingMediaUrl: AVATAR_URL,
        }),
      }),
    );
    expect(downloadMediaMock).not.toHaveBeenCalled();
  });

  it("ignores a second delivery of the same video once captions are running", async () => {
    jobFindUniqueMock.mockResolvedValue({
      ...waiting,
      falRequestId: "fal-2",
      pendingMediaUrl: AVATAR_URL,
    });

    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");

    expect(submitToQueueMock).not.toHaveBeenCalled();
    expect(downloadMediaMock).not.toHaveBeenCalled();
  });

  it("records a caption attempt before submitting it and never sends it again", async () => {
    jobFindUniqueMock.mockResolvedValue(waiting);
    jobUpdateManyMock.mockResolvedValue({ count: 1 });
    submitToQueueMock.mockImplementation(async () => {
      expect(jobUpdateManyMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            settleLeaseOwner: expect.any(String),
          }),
          data: {
            settings: expect.objectContaining({ secondStepAttempted: true }),
          },
        }),
      );
      return { kind: "uncertain" };
    });
    downloadMediaMock.mockRejectedValue(new Error("stop at the download"));
    expectCoreLog("warn", "Delivered a talking video without its second step");

    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");

    submitToQueueMock.mockClear();
    jobFindUniqueMock.mockResolvedValue({
      ...waiting,
      settings: { ...waiting.settings, secondStepRefused: true },
    });
    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");

    expect(submitToQueueMock).not.toHaveBeenCalled();
  });

  it("warns with the request id when the lease is lost after the caption request", async () => {
    jobFindUniqueMock.mockResolvedValue(waiting);
    submitToQueueMock.mockResolvedValue({ kind: "queued", requestId: "fal-2" });
    jobUpdateManyMock
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const lost = expectCoreLog(
      "warn",
      "Lost the settlement lease after a paid fal request",
    );

    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");

    expect(submitToQueueMock).toHaveBeenCalledOnce();
    expect(downloadMediaMock).not.toHaveBeenCalled();
    expect(lost[0]!.event.imageJobs).toEqual([
      {
        id: "job-1",
        lostLease: { step: "second_step", falRequestId: "fal-2" },
      },
    ]);
  });

  it("sends no caption request when another settler holds the lease", async () => {
    jobFindUniqueMock.mockResolvedValue(waiting);
    jobUpdateManyMock.mockResolvedValue({ count: 0 });

    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");

    expect(submitToQueueMock).not.toHaveBeenCalled();
  });
});

describe("the presenter model's video arriving with word timings", () => {
  const AVATAR_URL = "https://v3b.fal.media/files/avatar.mp4";
  const row = {
    id: "job-1",
    kind: "TALKING_VIDEO",
    status: "RUNNING",
    projectId: "project-1",
    requestedByUserId: "user-1",
    falRequestId: "fal-1",
    idempotencyKey: "key-abcdefgh",
    pendingMediaUrl: null,
    settings: { durationSeconds: 9, words: WORDS, hookLine: "Stop the scroll" },
    asset: null,
  };
  // A job whose edit has been failing for longer than it is retried.
  const uncutRow = {
    ...row,
    model: "heygen/avatar-6/turbo/image-to-video",
    prompt: SCRIPT,
    settings: {
      ...row.settings,
      editFailedAt: new Date(Date.now() - 31 * 60 * 1000).toISOString(),
    },
  };
  const SITE = "projects/project-1/image-studio/job-1-site.jpg";
  const COLOUR_URL = "https://v3b.fal.media/files/cutout_color.mp4";
  const ALPHA_URL = "https://v3b.fal.media/files/cutout_alpha.mp4";

  beforeEach(() => {
    jobFindUniqueMock.mockResolvedValue(row);
    downloadMediaMock.mockResolvedValue({
      bytes: new Uint8Array([9]),
      contentType: "video/mp4",
    });
    // Stop at the upload: storing is the image job's own, tested path.
    putMock.mockRejectedValue(new Error("stop at the upload"));
    jobUpdateMock.mockResolvedValue({
      statusUnreachableSince: null,
      resultUnreachableSince: null,
      authUnreachableSince: null,
    });
  });

  it("edits the clip from its words and stores the edit, with no caption request", async () => {
    const edited = new Uint8Array([7, 7, 7]);
    editTalkingVideoMock.mockResolvedValue({
      bytes: edited,
      durationSeconds: 7.2,
    });

    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");

    expect(submitToQueueMock).not.toHaveBeenCalled();
    expect(editTalkingVideoMock).toHaveBeenCalledWith({
      withReview: expect.any(Function),
      shape: "9:16",
      clip: new Uint8Array([9]),
      words: WORDS,
      clipSeconds: 9,
      hookLine: "Stop the scroll",
    });
    expect(putMock).toHaveBeenCalledWith(
      expect.any(String),
      edited,
      expect.objectContaining({ contentType: "video/mp4" }),
    );
  });

  it("withholds a failed visual review even when the provider clip is available", async () => {
    editTalkingVideoMock.mockRejectedValueOnce(
      new VideoReviewError("Failed frames"),
    );
    expectCoreLog("warn", "Withheld a video after visual review");
    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");
    expect(putMock).not.toHaveBeenCalled();
    expect(reviewPresenterFallback).not.toHaveBeenCalled();
    expect(jobUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          settleLeaseOwner: expect.any(String),
        }),
        data: expect.objectContaining({
          status: "FAILED",
          error: "This video did not pass the final visual review.",
        }),
      }),
    );
  });

  it("checks the older CMO animation against its direction before saving the video", async () => {
    jobFindUniqueMock.mockResolvedValue({
      ...row,
      kind: "IMAGE_TO_VIDEO",
      idempotencyKey: "cmo-media:123:video",
      prompt: "A falling leaf",
    });
    const sheet = Buffer.from("sheet");
    filmMocks.inspectTake.mockResolvedValueOnce({ sheet });
    filmMocks.reviewCommercialTake.mockResolvedValueOnce({
      defect: "wrong subject",
    });
    expectCoreLog("warn", "Withheld a video after visual review");
    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");
    expect(filmMocks.reviewCommercialTake).toHaveBeenCalledWith(
      { prompt: "A falling leaf" },
      sheet,
    );
    expect(putMock).not.toHaveBeenCalled();
  });

  it("does not report a video as withheld when another worker takes the review lease", async () => {
    const judge = vi.fn();
    editTalkingVideoMock.mockImplementationOnce(async ({ withReview }) => {
      jobUpdateManyMock.mockResolvedValue({ count: 0 });
      await withReview(new Uint8Array([4]), judge);
    });
    expectCoreLog("warn", "Withheld a video after visual review", 0);

    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");

    expect(editTalkingVideoMock).toHaveBeenCalledOnce();
    expect(judge).not.toHaveBeenCalled();
    expect(putMock).not.toHaveBeenCalled();
    expect(startCmoProductionMock).not.toHaveBeenCalled();
  });

  it("reserves the last review under the lease and refuses another after a worker restart", async () => {
    jobFindUniqueMock.mockResolvedValue({
      ...row,
      settings: { ...row.settings, videoReviews: 1 },
    });
    editTalkingVideoMock.mockImplementationOnce(async ({ withReview }) => {
      await withReview(new Uint8Array([1]), async () => true);
      await withReview(new Uint8Array([2]), async () => true);
    });
    expectCoreLog("warn", "Withheld a video after visual review");
    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");
    expect(jobUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          settleLeaseOwner: expect.any(String),
          cancelRequestedAt: null,
        }),
        data: expect.objectContaining({
          settings: expect.objectContaining({
            videoReviews: 2,
            editStartedAt: expect.any(String),
          }),
        }),
      }),
    );
    expect(putMock).not.toHaveBeenCalled();
  });

  it("replays only byte-identical verdicts when a repaired master has to upload again", async () => {
    const judge = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const repaired = new Uint8Array([7]);
    const attempt = async ({
      withReview,
    }: {
      withReview: import("@/lib/image-studio/talking-video-review").ReviewMaster;
    }) => {
      expect(await withReview(new Uint8Array([4]), judge)).toBe(false);
      expect(await withReview(repaired, judge)).toBe(true);
      return { bytes: repaired, durationSeconds: 8, usedBroll: false };
    };
    editTalkingVideoMock
      .mockImplementationOnce(attempt)
      .mockImplementationOnce(attempt);
    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");
    const saved = jobUpdateManyMock.mock.calls
      .map(([write]) => write.data.settings)
      .findLast((settings) => settings?.reviewedMasters);
    expect(Object.keys(saved.reviewedMasters)).toHaveLength(2);
    jobFindUniqueMock.mockResolvedValue({ ...row, settings: saved });
    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");
    expect(judge).toHaveBeenCalledTimes(2);
    expect(putMock).toHaveBeenCalledTimes(2);
  });

  it("retries a transient read before rebuilding a previously reviewed edit", async () => {
    const settings = {
      ...row.settings,
      editStartedAt: new Date().toISOString(),
      videoReviews: 1,
      reviewedMasters: { master: { frames: [] } },
    };
    jobFindUniqueMock.mockResolvedValue({ ...row, settings });
    loadEndCardMock.mockRejectedValueOnce(new Error("Store unavailable"));
    expectCoreLog("warn", "Will retry a talking video's edit");

    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");

    expect(editTalkingVideoMock).not.toHaveBeenCalled();
    expect(reviewPresenterFallback).not.toHaveBeenCalled();
    expect(putMock).not.toHaveBeenCalled();
    expect(jobUpdateManyMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          settings: { ...settings, editFailedAt: expect.any(String) },
          settleLeaseOwner: null,
        }),
      }),
    );
  });

  it("also withholds a rejected fallback after the edit retry deadline", async () => {
    jobFindUniqueMock.mockResolvedValue(uncutRow);
    vi.mocked(reviewPresenterFallback).mockRejectedValueOnce(
      new Error("frozen"),
    );
    expectCoreLog("warn", "Delivered a talking video without its edit");
    expectCoreLog("warn", "Withheld a video after visual review");
    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");
    expect(reviewPresenterFallback).toHaveBeenCalledOnce();
    expect(putMock).not.toHaveBeenCalled();
  });

  it("sends the clip on for a cut-out when the site's screenshot is stored", async () => {
    jobFindUniqueMock.mockResolvedValue({
      ...row,
      settings: { ...row.settings, siteShots: true, sitePagePathname: SITE },
    });
    submitToQueueMock.mockResolvedValue({ kind: "queued", requestId: "fal-2" });

    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");

    expect(submitToQueueMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "veed/video-background-removal/fast",
        input: { video_url: AVATAR_URL, output_codec: "h264" },
      }),
    );
    expect(jobUpdateManyMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          falRequestId: "fal-2",
          pendingMediaUrl: AVATAR_URL,
        }),
      }),
    );
    expect(downloadMediaMock).not.toHaveBeenCalled();
  });

  it("edits the clip with its matte, the site and the end card once the cut-out is back", async () => {
    jobFindUniqueMock.mockResolvedValue({
      ...row,
      falRequestId: "fal-2",
      pendingMediaUrl: AVATAR_URL,
      settings: { ...row.settings, siteShots: true, sitePagePathname: SITE },
    });
    fetchQueueResultMock.mockResolvedValue({
      kind: "media",
      media: [{ url: COLOUR_URL }, { url: ALPHA_URL }],
    });
    downloadMediaMock.mockImplementation(async (url: string) => ({
      bytes: new Uint8Array([url === ALPHA_URL ? 2 : 9]),
      contentType: "video/mp4",
    }));
    readAssetBytesMock.mockResolvedValue(new Uint8Array([3]));
    const endCard = { logo: new Uint8Array([4]), dark: true, text: "x.com" };
    loadEndCardMock.mockResolvedValue(endCard);
    editTalkingVideoMock.mockResolvedValue({
      bytes: new Uint8Array([7]),
      durationSeconds: 8.9,
    });

    await settleWithMedia(scope, "job-1", COLOUR_URL, undefined, "fal-2");

    // The clip that is edited is the presenter's, not the cut-out's colour file.
    expect(downloadMediaMock).toHaveBeenCalledWith(
      AVATAR_URL,
      expect.any(Number),
      "video/mp4",
    );
    expect(editTalkingVideoMock).toHaveBeenCalledWith({
      withReview: expect.any(Function),
      shape: "9:16",
      clip: new Uint8Array([9]),
      words: WORDS,
      clipSeconds: 9,
      hookLine: "Stop the scroll",
      site: { alpha: new Uint8Array([2]), page: new Uint8Array([3]) },
      endCard,
    });
    expect(readAssetBytesMock).toHaveBeenCalledWith(SITE);
  });

  it("lays the clip and the music in once they are made", async () => {
    jobFindUniqueMock.mockResolvedValue({
      ...row,
      model: "heygen/avatar-6/turbo/image-to-video",
      prompt: SCRIPT,
      chargedCents: convertCreditsToCents(112),
      settings: {
        ...row.settings,
        broll: true,
        brollRequestId: "fal-broll",
        music: true,
        musicRequestId: "fal-music",
      },
    });
    fetchQueueResultMock.mockImplementation(
      async ({ requestId }: { requestId: string }) => ({
        kind: "media",
        media: [{ url: `https://v3b.fal.media/files/${requestId}` }],
      }),
    );
    downloadMediaMock.mockImplementation(async (url: string) => ({
      bytes: new Uint8Array([
        url.endsWith("broll") ? 5 : url.endsWith("music") ? 6 : 9,
      ]),
      contentType: "video/mp4",
    }));
    editTalkingVideoMock.mockResolvedValue({
      bytes: new Uint8Array([7]),
      durationSeconds: 7.2,
    });

    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");

    expect(editTalkingVideoMock).toHaveBeenCalledWith(
      expect.objectContaining({
        broll: new Uint8Array([5]),
        music: new Uint8Array([6]),
      }),
    );
    expect(jobUpdateMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ chargedCents: expect.anything() }),
      }),
    );
  });

  it("edits without an extra that failed and takes it off the charge", async () => {
    jobFindUniqueMock.mockResolvedValue({
      ...row,
      model: "heygen/avatar-6/turbo/image-to-video",
      prompt: SCRIPT,
      chargedCents: convertCreditsToCents(112),
      settings: {
        ...row.settings,
        broll: true,
        brollRequestId: "fal-broll",
        music: true,
        musicRequestId: "fal-music",
      },
    });
    fetchQueueResultMock.mockImplementation(
      async ({ requestId }: { requestId: string }) =>
        requestId === "fal-broll"
          ? { kind: "error", message: "runner crashed" }
          : {
              kind: "media",
              media: [{ url: "https://v3b.fal.media/files/music" }],
            },
    );
    editTalkingVideoMock.mockResolvedValue({
      bytes: new Uint8Array([7]),
      durationSeconds: 7.2,
    });

    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");

    expect(editTalkingVideoMock).toHaveBeenCalledWith(
      expect.not.objectContaining({ broll: expect.anything() }),
    );
    // The lower charge is taken at delivery, not written ahead of storage.
    expect(jobUpdateMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ chargedCents: expect.anything() }),
      }),
    );
  });

  it("leaves the job live for a retry when the edit first fails", async () => {
    editTalkingVideoMock.mockRejectedValue(new Error("ffmpeg exited with 1"));
    const logged = expectCoreLog("warn", "Will retry a talking video's edit");

    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");

    expect(putMock).not.toHaveBeenCalled();
    // Its own clock starts under the lease, released in the same write.
    expect(jobUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          settleLeaseOwner: expect.any(String),
        }),
        data: expect.objectContaining({
          settings: expect.objectContaining({
            editFailedAt: expect.any(String),
          }),
          settleLeaseOwner: null,
        }),
      }),
    );
    expect(jobUpdateManyMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
    expect(logged).toHaveLength(1);
  });

  it("keeps the edit's first failure time while it retries", async () => {
    const editFailedAt = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    jobFindUniqueMock.mockResolvedValue({
      ...row,
      settings: { ...row.settings, editFailedAt },
    });
    editTalkingVideoMock.mockRejectedValue(new Error("ffmpeg exited with 1"));
    expectCoreLog("warn", "Will retry a talking video's edit");

    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");

    expect(putMock).not.toHaveBeenCalled();
    // The start checkpoint writes settings on every attempt; none moves the
    // first failure.
    for (const [args] of jobUpdateManyMock.mock.calls) {
      const settings = args.data?.settings;
      if (settings) expect(settings.editFailedAt).toBe(editFailedAt);
    }
  });

  it("stores the clip once the edit kept failing past its deadline", async () => {
    jobFindUniqueMock.mockResolvedValue({
      ...uncutRow,
      // Quoted with its B-roll and music, which both arrived.
      chargedCents: convertCreditsToCents(112),
      settings: {
        ...uncutRow.settings,
        broll: true,
        brollRequestId: "fal-broll",
        music: true,
        musicRequestId: "fal-music",
      },
    });
    fetchQueueResultMock.mockResolvedValue({
      kind: "media",
      media: [{ url: "https://v3b.fal.media/files/extra" }],
    });
    editTalkingVideoMock.mockRejectedValue(new Error("ffmpeg exited with 1"));
    const logged = expectCoreLog(
      "warn",
      "Delivered a talking video without its edit",
    );

    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");

    expect(putMock).toHaveBeenCalledWith(
      expect.any(String),
      new Uint8Array([9]),
      expect.anything(),
    );
    // The debit itself is asserted against PostgreSQL in
    // image-studio-recovery.postgres.test.ts.
    expect(logged).toHaveLength(1);
  });

  // SOKOSUMI-CORE-5Z: an edit that runs the instance out of memory never
  // throws, so the give-up must be decided before the edit runs again.
  it("ships the clip without running the edit again once its retries are spent", async () => {
    jobFindUniqueMock.mockResolvedValue(uncutRow);
    const logged = expectCoreLog(
      "warn",
      "Delivered a talking video without its edit",
    );

    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");

    expect(editTalkingVideoMock).not.toHaveBeenCalled();
    expect(putMock).toHaveBeenCalledWith(
      expect.any(String),
      new Uint8Array([9]),
      expect.anything(),
    );
    expect(logged).toHaveLength(1);
  });

  it("starts the edit's retry clock before the edit runs, so a killed edit still ages out", async () => {
    let stampedBeforeEdit = false;
    editTalkingVideoMock.mockImplementation(async () => {
      stampedBeforeEdit = jobUpdateManyMock.mock.calls.some(
        ([args]) =>
          typeof args?.data?.settings?.editStartedAt === "string" &&
          args.where?.settleLeaseOwner !== undefined,
      );
      throw new Error("ffmpeg exited with null");
    });
    expectCoreLog("warn", "Will retry a talking video's edit");

    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");

    expect(stampedBeforeEdit).toBe(true);
  });

  it("ships the clip without editing when only an expired start was recorded", async () => {
    jobFindUniqueMock.mockResolvedValue({
      ...uncutRow,
      settings: {
        ...row.settings,
        editStartedAt: new Date(Date.now() - 31 * 60 * 1000).toISOString(),
      },
    });
    expectCoreLog("warn", "Delivered a talking video without its edit");

    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");

    expect(editTalkingVideoMock).not.toHaveBeenCalled();
    expect(putMock).toHaveBeenCalledWith(
      expect.any(String),
      new Uint8Array([9]),
      expect.anything(),
    );
  });

  it("gives up on an expired start even beside an unreadable failure time", async () => {
    jobFindUniqueMock.mockResolvedValue({
      ...uncutRow,
      settings: {
        ...row.settings,
        editStartedAt: new Date(Date.now() - 31 * 60 * 1000).toISOString(),
        editFailedAt: "not a date",
      },
    });
    expectCoreLog("warn", "Delivered a talking video without its edit");

    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");

    expect(editTalkingVideoMock).not.toHaveBeenCalled();
  });

  // A retry already carries its start: it must still prove its lease.
  it.each([
    ["a first attempt", undefined],
    [
      "a retry that recorded its start",
      new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    ],
  ])(
    "does not edit when %s finds its lease taken at the start checkpoint",
    async (_, editStartedAt) => {
      jobFindUniqueMock.mockResolvedValue({
        ...row,
        settings: { ...row.settings, editStartedAt },
      });
      jobUpdateManyMock.mockImplementation(
        async (args: {
          data?: { settings?: { editStartedAt?: unknown } };
        }) => ({
          count: args.data?.settings?.editStartedAt === undefined ? 1 : 0,
        }),
      );

      await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");

      expect(editTalkingVideoMock).not.toHaveBeenCalled();
      expect(putMock).not.toHaveBeenCalled();
    },
  );

  // A failed checkpoint write is not a failed edit: no failure stamp, no
  // give-up, no FAILED shape, and the job stays live for the next claim.
  it.each(["9:16", "4:5"])(
    "keeps a %s job live when its start checkpoint write throws",
    async (shape) => {
      jobFindUniqueMock.mockResolvedValue({
        ...row,
        settings: { ...row.settings, shape },
      });
      jobUpdateManyMock.mockImplementation(
        async (args: { data?: { settings?: { editStartedAt?: unknown } } }) => {
          if (args.data?.settings?.editStartedAt !== undefined)
            throw new Error("connection reset");
          return { count: 1 };
        },
      );

      await expect(
        settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1"),
      ).rejects.toThrow("connection reset");

      expect(editTalkingVideoMock).not.toHaveBeenCalled();
      expect(putMock).not.toHaveBeenCalled();
      for (const [args] of jobUpdateManyMock.mock.calls) {
        expect(args.data?.status).not.toBe("FAILED");
        expect(args.data?.settings?.editFailedAt).toBeUndefined();
      }
    },
  );

  it("keeps the recorded start when the first edit throws", async () => {
    editTalkingVideoMock.mockRejectedValue(new Error("ffmpeg exited with 1"));
    expectCoreLog("warn", "Will retry a talking video's edit");

    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");

    const writes = jobUpdateManyMock.mock.calls.map(([args]) => args);
    const started = writes.find((args) => args.data?.settings?.editStartedAt)
      ?.data.settings.editStartedAt;
    expect(started).toEqual(expect.any(String));
    expect(writes.at(-1)).toMatchObject({
      data: {
        settings: { editStartedAt: started, editFailedAt: expect.any(String) },
        settleLeaseOwner: null,
      },
    });
  });

  it("fails another shape whose edit fails, instead of storing the vertical clip", async () => {
    const shapeRow = {
      ...row,
      id: "job-2",
      falRequestId: null,
      idempotencyKey: "video-shape:job-1:16:9",
      chargedCents: 0n,
      // The presenter clip of a source that was cut out: failing must not
      // deliver it as the uncaptioned video and run the edit again.
      pendingMediaUrl: AVATAR_URL,
      settings: {
        ...row.settings,
        shape: "16:9",
        sourceJobId: "job-1",
        music: true,
        musicRequestId: "music-1",
      },
    };
    jobFindUniqueMock.mockImplementation(
      async ({ where }: { where: { id: string } }) =>
        where.id === "job-1"
          ? {
              ...row,
              status: "SUCCEEDED",
              model: "heygen/avatar-6/turbo/image-to-video",
            }
          : shapeRow,
    );
    fetchQueueResultMock.mockImplementation(
      async ({ requestId }: { requestId: string }) =>
        requestId === "fal-1"
          ? { kind: "media", media: [{ url: AVATAR_URL }] }
          : { kind: "error", message: "gone" },
    );
    editTalkingVideoMock.mockRejectedValue(new Error("ffmpeg exited with 1"));
    const logged = expectCoreLog("warn", "Could not cut a video in its shape");

    await reconcileJob(scope, "job-2");

    expect(editTalkingVideoMock).toHaveBeenCalledTimes(1);
    expect(editTalkingVideoMock).toHaveBeenCalledWith(
      expect.objectContaining({ shape: "16:9" }),
    );
    expect(putMock).not.toHaveBeenCalled();
    // A missing extra does not reprice a shape: it was never charged for one.
    expect(jobUpdateMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ chargedCents: expect.anything() }),
      }),
    );
    expect(jobUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "job-2" }),
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
    expect(logged).toHaveLength(1);
  });

  it("edits a shape whose settings carry its source's expired edit clock", async () => {
    // A shape reserved before the clock was stripped from copied settings.
    const old = new Date(Date.now() - 31 * 60 * 1000).toISOString();
    jobFindUniqueMock.mockImplementation(
      async ({ where }: { where: { id: string } }) =>
        where.id === "job-1"
          ? {
              ...row,
              status: "SUCCEEDED",
              model: "heygen/avatar-6/turbo/image-to-video",
            }
          : {
              ...row,
              id: "job-2",
              falRequestId: null,
              idempotencyKey: "video-shape:job-1:16:9",
              chargedCents: 0n,
              settings: {
                ...row.settings,
                shape: "16:9",
                sourceJobId: "job-1",
                editFailedAt: old,
              },
            },
    );
    fetchQueueResultMock.mockResolvedValue({
      kind: "media",
      media: [{ url: AVATAR_URL }],
    });
    editTalkingVideoMock.mockResolvedValue({
      bytes: new Uint8Array([7]),
      durationSeconds: 7,
    });
    putMock.mockImplementation(async (pathname: string) => ({ pathname }));

    await reconcileJob(scope, "job-2");

    expect(editTalkingVideoMock).toHaveBeenCalledWith(
      expect.objectContaining({ shape: "16:9" }),
    );
  });

  it("does not copy the source's edit clock into the shapes it reserves", async () => {
    jobFindUniqueMock.mockResolvedValue({
      ...uncutRow,
      settings: {
        ...uncutRow.settings,
        editStartedAt: uncutRow.settings.editFailedAt,
        shapes: ["16:9"],
      },
    });
    putMock.mockImplementation(async (pathname: string) => ({ pathname }));
    expectCoreLog("warn", "Delivered a talking video without its edit");

    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");

    const [{ data }] = jobCreateManyMock.mock.calls.at(-1)!;
    expect(data[0].settings).not.toHaveProperty("editFailedAt");
    expect(data[0].settings).not.toHaveProperty("editStartedAt");
  });

  it("fails a 4:5 video whose edit fails, uncharged, instead of storing the vertical clip", async () => {
    jobFindUniqueMock.mockResolvedValue({
      ...row,
      chargedCents: 5_200_000_000_000n,
      settings: { ...row.settings, shape: "4:5", shapes: ["16:9"] },
    });
    editTalkingVideoMock.mockRejectedValue(new Error("ffmpeg exited with 1"));
    const logged = expectCoreLog("warn", "Could not cut a video in its shape");

    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");

    expect(putMock).not.toHaveBeenCalled();
    expect(jobUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "job-1" }),
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
    expect(logged).toHaveLength(1);
  });

  it("keeps the other shapes of a vertical video delivered as its clip after its edit failed", async () => {
    jobFindUniqueMock.mockResolvedValue({
      ...uncutRow,
      settings: { ...uncutRow.settings, shapes: ["16:9"] },
    });
    editTalkingVideoMock.mockRejectedValue(new Error("ffmpeg exited with 1"));
    putMock.mockImplementation(async (pathname: string) => ({ pathname }));
    expectCoreLog("warn", "Delivered a talking video without its edit");

    await settleWithMedia(scope, "job-1", AVATAR_URL, undefined, "fal-1");

    expect(putMock).toHaveBeenCalledWith(
      expect.any(String),
      new Uint8Array([9]),
      expect.anything(),
    );
    expect(jobCreateManyMock).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ idempotencyKey: "video-shape:job-1:16:9" }),
      ],
      skipDuplicates: true,
    });
  });

  it("cuts a shape from the presenter clip when its source's optional cut-out failed", async () => {
    const shapeRow = {
      ...row,
      id: "job-2",
      falRequestId: null,
      idempotencyKey: "video-shape:job-1:16:9",
      chargedCents: 0n,
      pendingMediaUrl: AVATAR_URL,
      settings: {
        ...row.settings,
        shape: "16:9",
        sourceJobId: "job-1",
        sitePagePathname: SITE,
      },
    };
    jobFindUniqueMock.mockImplementation(
      async ({ where }: { where: { id: string } }) =>
        where.id === "job-1"
          ? {
              ...row,
              status: "SUCCEEDED",
              falRequestId: "cutout-1",
              idempotencyKey: "cmo-media:month-1:v1",
              pendingMediaUrl: AVATAR_URL,
              model: "heygen/avatar-6/turbo/image-to-video",
              settings: { ...row.settings, sitePagePathname: SITE },
            }
          : shapeRow,
    );
    fetchQueueResultMock.mockResolvedValue({
      kind: "error",
      message: "cut-out failed",
    });
    startCmoProductionMock.mockClear();
    editTalkingVideoMock.mockResolvedValue({
      bytes: new Uint8Array([7]),
      durationSeconds: 7,
    });
    putMock.mockImplementation(async (pathname: string) => ({ pathname }));

    await reconcileJob(scope, "job-2");

    expect(downloadMediaMock).toHaveBeenCalledWith(
      AVATAR_URL,
      expect.any(Number),
      "video/mp4",
    );
    expect(editTalkingVideoMock).toHaveBeenCalledWith(
      expect.not.objectContaining({ site: expect.anything() }),
    );
    expect(editTalkingVideoMock).toHaveBeenCalledWith(
      expect.objectContaining({ shape: "16:9" }),
    );
    expect(jobUpdateManyMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
    // The month waiting on this cut moves on.
    await vi.waitFor(() =>
      expect(startCmoProductionMock).toHaveBeenCalledWith("project-1"),
    );
  });

  it("edits a 4:5 video from its clip when its optional cut-out failed", async () => {
    jobFindUniqueMock.mockResolvedValue({
      ...row,
      falRequestId: "cutout-1",
      pendingMediaUrl: AVATAR_URL,
      settings: {
        ...row.settings,
        shape: "4:5",
        shapes: ["16:9"],
        sitePagePathname: SITE,
      },
    });
    editTalkingVideoMock.mockResolvedValue({
      bytes: new Uint8Array([7]),
      durationSeconds: 7,
    });
    putMock.mockImplementation(async (pathname: string) => ({ pathname }));
    expectCoreLog("warn", "Delivered a talking video without captions");

    await failImageJob(scope, "job-1", "provider_error");

    expect(editTalkingVideoMock).toHaveBeenCalledWith(
      expect.objectContaining({ shape: "4:5" }),
    );
    expect(putMock).toHaveBeenCalledWith(
      expect.any(String),
      new Uint8Array([7]),
      expect.anything(),
    );
    expect(jobCreateManyMock).toHaveBeenCalled();
  });

  it("expects captions on the caption provider's successful vertical master", async () => {
    jobFindUniqueMock.mockResolvedValue({
      ...row,
      prompt: SCRIPT,
      pendingMediaUrl: AVATAR_URL,
      settings: { ...row.settings, words: [] },
    });
    await settleWithMedia(
      scope,
      "job-1",
      "https://v3b.fal.media/files/captioned.mp4",
      undefined,
      "fal-1",
    );
    expect(reviewPresenterFallback).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      expect.any(Object),
      SCRIPT,
      expect.any(Function),
      true,
    );
  });

  it("fails a 4:5 video whose words were never timed: only Core's edit is that shape", async () => {
    jobFindUniqueMock.mockResolvedValue({
      ...row,
      pendingMediaUrl: AVATAR_URL,
      settings: { ...row.settings, words: [], shape: "4:5" },
    });

    await settleWithMedia(
      scope,
      "job-1",
      "https://v3b.fal.media/files/captioned.mp4",
      undefined,
      "fal-1",
    );

    expect(editTalkingVideoMock).not.toHaveBeenCalled();
    expect(putMock).not.toHaveBeenCalled();
    expect(jobUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
  });
});

describe("the caption step failing", () => {
  it("delivers the video without captions instead of failing the job", async () => {
    const pendingMediaUrl = "https://v3b.fal.media/files/avatar.mp4";
    jobFindUniqueMock.mockResolvedValue({
      id: "job-1",
      kind: "TALKING_VIDEO",
      status: "RUNNING",
      projectId: "project-1",
      requestedByUserId: "user-1",
      falRequestId: "fal-2",
      idempotencyKey: "key-abcdefgh",
      pendingMediaUrl,
      settings: {},
      asset: null,
    });
    // Stop at the download: storing is the image job's own, tested path.
    downloadMediaMock.mockRejectedValue(new Error("stop at the download"));
    jobUpdateMock.mockResolvedValue({
      statusUnreachableSince: null,
      resultUnreachableSince: null,
      authUnreachableSince: null,
    });
    const logged = expectCoreLog(
      "warn",
      "Delivered a talking video without captions",
    );

    await failImageJob(scope, "job-1", "provider_error", "runner crashed");

    expect(downloadMediaMock).toHaveBeenCalledWith(
      pendingMediaUrl,
      expect.any(Number),
      "video/mp4",
    );
    expect(jobUpdateManyMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
    expect(logged).toHaveLength(1);
  });
});

describe("a captioned video over the size limit", () => {
  it("delivers the presenter clip instead of failing the job", async () => {
    const pendingMediaUrl = "https://v3b.fal.media/files/avatar.mp4";
    const captioned = "https://v3b.fal.media/files/captioned.mp4";
    jobFindUniqueMock.mockResolvedValue({
      id: "job-1",
      kind: "TALKING_VIDEO",
      status: "RUNNING",
      projectId: "project-1",
      requestedByUserId: "user-1",
      falRequestId: "fal-2",
      idempotencyKey: "key-abcdefgh",
      pendingMediaUrl,
      settings: {},
      asset: null,
    });
    downloadMediaMock
      .mockRejectedValueOnce(
        new MediaRefusedError("image is larger than 134217728 bytes"),
      )
      // Stop at the clip's download: storing it is the tested image path.
      .mockRejectedValueOnce(new Error("stop at the download"));
    jobUpdateMock.mockResolvedValue({
      statusUnreachableSince: null,
      resultUnreachableSince: null,
      authUnreachableSince: null,
    });

    await settleWithMedia(scope, "job-1", captioned, undefined, "fal-2");

    expect(downloadMediaMock.mock.calls.map(([url]) => url)).toEqual([
      captioned,
      pendingMediaUrl,
    ]);
    expect(jobUpdateManyMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
  });
});

describe("the caption step being cancelled", () => {
  it("delivers the video the presenter model already made", async () => {
    const pendingMediaUrl = "https://v3b.fal.media/files/avatar.mp4";
    jobFindUniqueMock.mockResolvedValue({
      id: "job-1",
      kind: "TALKING_VIDEO",
      status: "RUNNING",
      model: "heygen/avatar-6/turbo/image-to-video",
      projectId: "project-1",
      requestedByUserId: "user-1",
      falRequestId: "fal-2",
      idempotencyKey: "key-abcdefgh",
      cancelRequestedAt: new Date(),
      pendingMediaUrl,
      settings: {},
      asset: null,
    });
    fetchQueueStatusMock.mockResolvedValue({ kind: "not_found" });
    // Stop at the download: storing is the image job's own, tested path.
    downloadMediaMock.mockRejectedValue(new Error("stop at the download"));
    jobUpdateMock.mockResolvedValue({
      statusUnreachableSince: null,
      resultUnreachableSince: null,
      authUnreachableSince: null,
    });
    const logged = expectCoreLog(
      "warn",
      "Delivered a talking video without captions",
    );

    await reconcileJob(scope, "job-1");

    expect(downloadMediaMock).toHaveBeenCalledWith(
      pendingMediaUrl,
      expect.any(Number),
      "video/mp4",
    );
    expect(jobUpdateManyMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "CANCELED" }),
      }),
    );
    expect(logged).toHaveLength(1);
  });
});

describe("a talking video second step that stalls in_progress", () => {
  it("cancels the stalled second step and delivers pendingMediaUrl after 15 minutes", async () => {
    const pendingMediaUrl = "https://v3b.fal.media/files/avatar.mp4";
    jobFindUniqueMock.mockResolvedValue({
      id: "job-1",
      kind: "TALKING_VIDEO",
      status: "RUNNING",
      model: "heygen/avatar-6/turbo/image-to-video",
      projectId: "project-1",
      requestedByUserId: "user-1",
      falRequestId: "fal-second-step",
      idempotencyKey: "key-abcdefgh",
      createdAt: new Date(Date.now() - 20 * 60 * 1000),
      pendingMediaUrl,
      settings: {
        secondStepAttempted: true,
        secondStepStartedAt: new Date(
          Date.now() - 16 * 60 * 1000,
        ).toISOString(),
        words: WORDS,
        sitePagePathname: "projects/project-1/site.png",
      },
      asset: null,
    });
    fetchQueueStatusMock.mockResolvedValue({ kind: "in_progress" });
    downloadMediaMock.mockRejectedValue(new Error("stop at the download"));
    jobUpdateMock.mockResolvedValue({
      statusUnreachableSince: null,
      resultUnreachableSince: null,
      authUnreachableSince: null,
    });
    const logged = expectCoreLog(
      "warn",
      "Delivered a talking video without captions",
    );

    await reconcileJob(scope, "job-1");

    expect(cancelQueuedMock).toHaveBeenCalledWith({
      model: "veed/video-background-removal/fast",
      requestId: "fal-second-step",
    });
    expect(downloadMediaMock).toHaveBeenCalledWith(
      pendingMediaUrl,
      256 * 1024 * 1024,
      "video/mp4",
    );
    expect(logged).toHaveLength(1);
    expect(logged[0]?.why).toBe(
      "The talking video's second step stayed running past 15 minutes",
    );
  });

  it("keeps waiting when the second step has been running less than 15 minutes", async () => {
    const pendingMediaUrl = "https://v3b.fal.media/files/avatar.mp4";
    jobFindUniqueMock.mockResolvedValue({
      id: "job-1",
      kind: "TALKING_VIDEO",
      status: "RUNNING",
      model: "heygen/avatar-6/turbo/image-to-video",
      projectId: "project-1",
      requestedByUserId: "user-1",
      falRequestId: "fal-second-step",
      idempotencyKey: "key-abcdefgh",
      createdAt: new Date(Date.now() - 20 * 60 * 1000),
      pendingMediaUrl,
      settings: {
        secondStepAttempted: true,
        secondStepStartedAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
        words: WORDS,
        sitePagePathname: "projects/project-1/site.png",
      },
      asset: null,
    });
    fetchQueueStatusMock.mockResolvedValue({ kind: "in_progress" });

    await reconcileJob(scope, "job-1");

    expect(cancelQueuedMock).not.toHaveBeenCalled();
    expect(downloadMediaMock).not.toHaveBeenCalled();
  });

  it("uploads large settled talking videos (>= 5 MB) with Vercel Blob multipart enabled", async () => {
    const largeVideo = new Uint8Array(5 * 1024 * 1024 + 16);
    jobFindUniqueMock.mockResolvedValue({
      id: "job-large",
      kind: "TALKING_VIDEO",
      status: "RUNNING",
      model: "heygen/avatar-6/turbo/image-to-video",
      projectId: "project-1",
      workspaceId: "workspace-1",
      requestedByUserId: "user-1",
      falRequestId: "fal-large",
      idempotencyKey: "key-large-video",
      prompt: SCRIPT,
      chargedCents: convertCreditsToCents(52),
      pendingMediaUrl: null,
      voiceBlobPathname: null,
      presenterConsentAt: null,
      sessionId: null,
      productId: null,
      productName: null,
      settings: {
        aspectRatio: "9:16",
        durationSeconds: 9,
        resolution: "1080p",
        voice: "Sarah",
        presenterId: PRESENTER.id,
        languageCode: "en",
        words: [],
        hookLine: null,
        siteShots: false,
        sitePagePathname: null,
        broll: false,
        brollRequestId: null,
        music: false,
        musicRequestId: null,
        format: null,
        picturePathnames: [],
        shape: "9:16",
        shapes: [],
        sourceJobId: null,
        siteDesktopPagePathname: null,
        secondStepAttempted: true,
      },
      asset: null,
    });
    downloadMediaMock.mockResolvedValue({
      bytes: largeVideo,
      contentType: "video/mp4",
    });

    await settleWithMedia(
      scope,
      "job-large",
      "https://v3b.fal.media/files/large.mp4",
      undefined,
      "fal-large",
    );

    expect(downloadMediaMock).toHaveBeenCalledWith(
      "https://v3b.fal.media/files/large.mp4",
      256 * 1024 * 1024,
      "video/mp4",
    );
    expect(putMock).toHaveBeenCalledTimes(1);
    const [pathname, body, options] = putMock.mock.calls[0] ?? [];
    expect(pathname).toContain("projects/project-1/image-studio/job-large-");
    expect(body).toBe(largeVideo);
    expect(options).toMatchObject({
      contentType: "video/mp4",
      multipart: true,
    });
  });
});

describe("asking for another shape of a delivered video", () => {
  const delivered = (settings: Record<string, unknown>) => ({
    id: "job-1",
    projectId: "project-1",
    workspaceId: "workspace-1",
    requestedByUserId: "user-1",
    kind: "TALKING_VIDEO",
    model: "heygen/avatar-6/turbo/image-to-video",
    prompt: SCRIPT,
    status: "SUCCEEDED",
    settings: { durationSeconds: 9, words: WORDS, ...settings },
    voiceBlobPathname: null,
    pendingMediaUrl: null,
    presenterConsentAt: null,
    sessionId: "session-1",
    productId: null,
    productName: null,
  });

  it("does not reserve a widescreen cut without its site on transient capture failure, and retries cleanly", async () => {
    expectCoreLog("warn", "A video went without a picture");
    projectFindUniqueMock.mockResolvedValue({
      websiteUrl: "https://roastery.example",
    });
    captureSitePageMock
      .mockRejectedValueOnce(new SiteShotUnavailable({ reason: "no_response" }))
      .mockResolvedValueOnce(new Uint8Array([1, 2]));
    putMock.mockImplementation(async (pathname: string) => ({ pathname }));
    jobFindUniqueMock.mockResolvedValue(
      delivered({
        shape: "9:16",
        siteShots: true,
        sitePagePathname: "mobile.jpg",
      }),
    );

    await expect(requestVideoShape("job-1", "16:9")).resolves.toBe(true);
    const rows = jobCreateManyMock.mock.calls.flatMap(([args]) => args.data);
    expect(
      rows.filter(
        (row) =>
          row.status === "RUNNING" &&
          row.settings.siteShots &&
          !row.settings.siteDesktopPagePathname,
      ),
    ).toHaveLength(0);

    await expect(requestVideoShape("job-1", "16:9")).resolves.toBe(true);
    expect(
      jobCreateManyMock.mock.calls.at(-1)?.[0].data[0].settings
        .siteDesktopPagePathname,
    ).toBeTruthy();
  });

  it("skips Playwright capture when the requested video shape job already exists", async () => {
    const prisma = (await import("@/lib/db/prisma")).default;
    vi.mocked(prisma.projectImageJob.count).mockResolvedValueOnce(1);
    jobFindUniqueMock.mockResolvedValue(
      delivered({
        shape: "9:16",
        siteShots: true,
        sitePagePathname: "mobile.jpg",
      }),
    );

    await expect(requestVideoShape("job-1", "16:9")).resolves.toBe(true);
    expect(captureSitePageMock).not.toHaveBeenCalled();
    expect(jobCreateManyMock).not.toHaveBeenCalled();
  });

  it("bounds repeated unavailable desktop captures and falls back once attempts are exhausted", async () => {
    expectCoreLog("warn", "A video went without a picture", 3);
    projectFindUniqueMock.mockResolvedValue({
      websiteUrl: "https://closed-shop.example",
    });
    captureSitePageMock.mockRejectedValue(
      new SiteShotUnavailable({ reason: "http_error", status: 500 }),
    );
    let current = delivered({
      shape: "9:16",
      siteShots: true,
      sitePagePathname: "mobile.jpg",
    });
    jobFindUniqueMock.mockImplementation(async () => current);
    jobUpdateMock.mockImplementation(
      async ({ data }: { data: { settings: typeof current.settings } }) => {
        current = { ...current, settings: data.settings };
        return { id: current.id };
      },
    );

    const outcomes: boolean[] = [];
    for (let i = 0; i < 5; i += 1) {
      outcomes.push(await requestVideoShape("job-1", "16:9"));
    }

    expect(outcomes).toEqual([true, true, false, false, false]);
    expect(captureSitePageMock).toHaveBeenCalledTimes(3);
    expect(jobUpdateMock).toHaveBeenCalledTimes(3);
    expect(jobCreateManyMock).not.toHaveBeenCalled();
  });

  it("starts one free cut, keeping the video's session", async () => {
    jobFindUniqueMock.mockResolvedValue(delivered({ shape: "9:16" }));

    await expect(requestVideoShape("job-1", "4:5")).resolves.toBe(true);

    expect(jobCreateManyMock).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          idempotencyKey: "video-shape:job-1:4:5",
          chargedCents: 0n,
          sessionId: "session-1",
        }),
      ],
      skipDuplicates: true,
    });
  });

  it("starts a cut with its own edit clock, long after its source's edit started", async () => {
    const old = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    jobFindUniqueMock.mockResolvedValue(
      delivered({ shape: "9:16", editStartedAt: old, editFailedAt: old }),
    );

    await expect(requestVideoShape("job-1", "4:5")).resolves.toBe(true);

    const [{ data }] = jobCreateManyMock.mock.calls.at(-1)!;
    expect(data[0].settings).not.toHaveProperty("editStartedAt");
    expect(data[0].settings).not.toHaveProperty("editFailedAt");
  });

  it("starts nothing for a video already in that shape, so it is posted itself", async () => {
    jobFindUniqueMock.mockResolvedValue(delivered({ shape: "4:5" }));

    await expect(requestVideoShape("job-1", "4:5")).resolves.toBe(false);

    expect(jobCreateManyMock).not.toHaveBeenCalled();
  });

  it("captures and stores the desktop screenshot when a 9:16 video with siteShots is recut to 16:9", async () => {
    projectFindUniqueMock.mockResolvedValue({
      websiteUrl: "https://roastery.example",
    });
    captureSitePageMock.mockResolvedValue(new Uint8Array([9, 8]));
    putMock.mockImplementation(async (pathname: string) => ({ pathname }));
    jobFindUniqueMock.mockResolvedValue(
      delivered({
        shape: "9:16",
        siteShots: true,
        sitePagePathname: "projects/project-1/image-studio/job-1-site.jpg",
        siteDesktopPagePathname: null,
      }),
    );

    await expect(requestVideoShape("job-1", "16:9")).resolves.toBe(true);

    expect(captureSitePageMock).toHaveBeenCalledWith(
      "https://roastery.example",
      "desktop",
    );
    const desktopPath =
      "projects/project-1/image-studio/job-1-site-desktop.jpg";
    expect(jobUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "job-1" },
        data: {
          settings: expect.objectContaining({
            siteDesktopPagePathname: desktopPath,
          }),
        },
      }),
    );
    expect(jobCreateManyMock).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          idempotencyKey: "video-shape:job-1:16:9",
          settings: expect.objectContaining({
            shape: "16:9",
            siteShots: true,
            siteDesktopPagePathname: desktopPath,
          }),
        }),
      ],
      skipDuplicates: true,
    });
  });

  it("pairs a male stock presenter with a matching male voice instead of Sarah", async () => {
    await createTalkingVideoJob({
      ...BASE_INPUT,
      presenter: { kind: "stock", id: "jonas" },
      voice: "Sarah",
    });

    expect(jobCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        settings: expect.objectContaining({
          presenterId: "jonas",
          voice: "Chris",
        }),
      }),
    });
  });

  it("honors a bright DESIGN.md accent with a neutral primary when settling a talking video", async () => {
    const design = await import("@/lib/design-md-blob");
    const read = vi
      .spyOn(design, "readDesignMdContent")
      .mockResolvedValue(
        "---\ncolors:\n  primary: '#ffffff'\n  background: '#111111'\n  accent: '#11f250'\n---",
      );
    projectFindUniqueMock.mockResolvedValue({
      id: "project-1",
      name: "Roastery",
      logo: null,
      websiteUrl: null,
      designMdUrl: "local-design",
      studioBrandLook: null,
      contextMd: null,
      brandBrain: null,
    });
    jobFindUniqueMock.mockResolvedValue({
      id: "job-1",
      kind: "TALKING_VIDEO",
      status: "RUNNING",
      model: "heygen/avatar-6/turbo/image-to-video",
      projectId: "project-1",
      workspaceId: "workspace-1",
      requestedByUserId: "user-1",
      falRequestId: "fal-1",
      idempotencyKey: "key-abcdefgh",
      prompt: SCRIPT,
      chargedCents: convertCreditsToCents(52),
      pendingMediaUrl: null,
      voiceBlobPathname: null,
      presenterConsentAt: null,
      sessionId: null,
      productId: null,
      productName: null,
      settings: {
        aspectRatio: "9:16",
        durationSeconds: 9,
        resolution: "1080p",
        voice: "Sarah",
        presenterId: PRESENTER.id,
        languageCode: "en",
        words: WORDS,
        hookLine: "Stop the scroll",
        siteShots: false,
        sitePagePathname: null,
        broll: false,
        brollRequestId: null,
        music: false,
        musicRequestId: null,
        format: null,
        picturePathnames: [],
        shape: "9:16",
        shapes: [],
        sourceJobId: null,
        siteDesktopPagePathname: null,
      },
      asset: null,
    });
    downloadMediaMock.mockResolvedValue({
      bytes: new Uint8Array([9]),
      contentType: "video/mp4",
    });
    editTalkingVideoMock.mockResolvedValue({
      bytes: new Uint8Array([7]),
      durationSeconds: 7.2,
    });

    await settleWithMedia(
      scope,
      "job-1",
      "https://v3b.fal.media/files/avatar.mp4",
      undefined,
      "fal-1",
    );

    read.mockRestore();
    expect(editTalkingVideoMock).toHaveBeenCalledWith(
      expect.objectContaining({
        accentColour: "&H0050F211",
      }),
    );
  });

  it("passes the brand's high-contrast caption accent into editTalkingVideo", async () => {
    projectFindUniqueMock.mockResolvedValue({
      id: "project-1",
      name: "Roastery",
      logo: null,
      websiteUrl: null,
      designMdUrl: null,
      studioBrandLook: { colors: ["#11f250", "#09090b"], fonts: ["Inter"] },
      contextMd: null,
      brandBrain: null,
    });
    jobFindUniqueMock.mockResolvedValue({
      id: "job-1",
      kind: "TALKING_VIDEO",
      status: "RUNNING",
      model: "heygen/avatar-6/turbo/image-to-video",
      projectId: "project-1",
      workspaceId: "workspace-1",
      requestedByUserId: "user-1",
      falRequestId: "fal-1",
      idempotencyKey: "key-abcdefgh",
      prompt: SCRIPT,
      chargedCents: convertCreditsToCents(52),
      pendingMediaUrl: null,
      voiceBlobPathname: null,
      presenterConsentAt: null,
      sessionId: null,
      productId: null,
      productName: null,
      settings: {
        aspectRatio: "9:16",
        durationSeconds: 9,
        resolution: "1080p",
        voice: "Sarah",
        presenterId: PRESENTER.id,
        languageCode: "en",
        words: WORDS,
        hookLine: "Stop the scroll",
        siteShots: false,
        sitePagePathname: null,
        broll: false,
        brollRequestId: null,
        music: false,
        musicRequestId: null,
        format: null,
        picturePathnames: [],
        shape: "9:16",
        shapes: [],
        sourceJobId: null,
        siteDesktopPagePathname: null,
      },
      asset: null,
    });
    downloadMediaMock.mockResolvedValue({
      bytes: new Uint8Array([9]),
      contentType: "video/mp4",
    });
    editTalkingVideoMock.mockResolvedValue({
      bytes: new Uint8Array([7]),
      durationSeconds: 7.2,
    });

    await settleWithMedia(
      scope,
      "job-1",
      "https://v3b.fal.media/files/avatar.mp4",
      undefined,
      "fal-1",
    );

    expect(editTalkingVideoMock).toHaveBeenCalledWith(
      expect.objectContaining({
        accentColour: "&H0050F211",
      }),
    );
  });

  it("falls back to DESIGN.md accent when Studio Brand Look saves fonts with empty colors", async () => {
    const design = await import("@/lib/design-md-blob");
    const read = vi
      .spyOn(design, "readDesignMdContent")
      .mockResolvedValue(
        "---\ncolors:\n  primary: '#ffffff'\n  background: '#111111'\n  accent: '#11f250'\n---",
      );
    projectFindUniqueMock.mockResolvedValue({
      id: "project-1",
      name: "Roastery",
      logo: null,
      websiteUrl: null,
      designMdUrl: "local-design",
      studioBrandLook: { colors: [], fonts: ["Inter"] },
      contextMd: null,
      brandBrain: null,
    });
    jobFindUniqueMock.mockResolvedValue({
      id: "job-1",
      kind: "TALKING_VIDEO",
      status: "RUNNING",
      model: "heygen/avatar-6/turbo/image-to-video",
      projectId: "project-1",
      workspaceId: "workspace-1",
      requestedByUserId: "user-1",
      falRequestId: "fal-1",
      idempotencyKey: "key-abcdefgh",
      prompt: SCRIPT,
      chargedCents: convertCreditsToCents(52),
      pendingMediaUrl: null,
      voiceBlobPathname: null,
      presenterConsentAt: null,
      sessionId: null,
      productId: null,
      productName: null,
      settings: {
        aspectRatio: "9:16",
        durationSeconds: 9,
        resolution: "1080p",
        voice: "Sarah",
        presenterId: PRESENTER.id,
        languageCode: "en",
        words: WORDS,
        hookLine: "Stop the scroll",
        siteShots: false,
        sitePagePathname: null,
        broll: false,
        brollRequestId: null,
        music: false,
        musicRequestId: null,
        format: null,
        picturePathnames: [],
        shape: "9:16",
        shapes: [],
        sourceJobId: null,
        siteDesktopPagePathname: null,
      },
      asset: null,
    });
    downloadMediaMock.mockResolvedValue({
      bytes: new Uint8Array([9]),
      contentType: "video/mp4",
    });
    editTalkingVideoMock.mockResolvedValue({
      bytes: new Uint8Array([7]),
      durationSeconds: 7.2,
    });

    try {
      await settleWithMedia(
        scope,
        "job-1",
        "https://v3b.fal.media/files/avatar.mp4",
        undefined,
        "fal-1",
      );
    } finally {
      read.mockRestore();
    }

    expect(editTalkingVideoMock).toHaveBeenCalledWith(
      expect.objectContaining({
        accentColour: "&H0050F211",
      }),
    );
  });
});

const filmMocks = vi.hoisted(() => ({
  directCommercial: vi.fn(),
  reviewCommercialTake: vi.fn(),
  inspectTake: vi.fn(),
  renderCommercial: vi.fn(),
}));
vi.mock("@/lib/image-studio/commercial-direction", () => filmMocks);
vi.mock("@/lib/image-studio/commercial-edit", () => filmMocks);
vi.mock("@/lib/image-studio/video-review", () => filmMocks);

const launchMocks = vi.hoisted(() => ({
  writeLaunchScript: vi.fn(),
  advanceLaunchFilm: vi.fn(),
  assembleLaunchFilm: vi.fn(),
  blobGet: vi.fn(),
  blobDel: vi.fn(async (_pathname: string) => undefined),
  jobFindMany: vi.fn(
    async (_query: unknown) => [] as { id: string; projectId?: string }[],
  ),
  acquireLock: vi.fn(async (key: string, _options?: unknown) => ({
    key,
    ownerToken: "owner",
  })),
  renewLock: vi.fn(async () => true),
  reviewRenderedShortVideo: vi.fn(),
}));
vi.mock("@/lib/image-studio/short-video-video-review", () => ({
  reviewRenderedShortVideo: launchMocks.reviewRenderedShortVideo,
}));
vi.mock("@/lib/image-studio/launch-film-script", () => ({
  writeLaunchScript: launchMocks.writeLaunchScript,
}));
vi.mock("@/lib/image-studio/launch-film-director", () => ({
  advanceLaunchFilm: launchMocks.advanceLaunchFilm,
}));
vi.mock("@/lib/image-studio/launch-film-render", () => ({
  assembleLaunchFilm: launchMocks.assembleLaunchFilm,
  launchAssetSet: async () => ({ assets: {}, lines: [] }),
  launchPageStrips: async () => [],
}));
vi.mock("@/services/cmo-commercial", async (original) => ({
  ...(await original<typeof import("@/services/cmo-commercial")>()),
  requireCmoCommercialSlot: async () => undefined,
}));
vi.mock("@/services/sync-lock.service", () => ({
  syncLockService: {
    acquireLock: launchMocks.acquireLock,
    renewLock: launchMocks.renewLock,
    releaseLock: async () => true,
  },
}));

describe("commercial production", () => {
  const request = {
    ...BASE_INPUT,
    prompt: "Roast coffee to order",
    idempotencyKey: "commercial:launch-01",
  };
  beforeEach(() => {
    const websiteUrl = "https://coffee.example";
    projectFindUniqueMock.mockResolvedValue({
      id: "project-1",
      name: "Roastery",
      websiteUrl,
      logo: null,
      designMdUrl: null,
      studioBrandLook: { colors: ["#eedefa"], fonts: ["Inter"] },
      contextMd: null,
      brandBrain: null,
    });
    captureSitePageMock.mockResolvedValue(new Uint8Array([1]));
    putMock.mockImplementation(async (pathname: string) => ({ pathname }));
    readAssetBytesMock.mockResolvedValue(new Uint8Array([10]));
    downloadMediaMock.mockResolvedValue({
      bytes: new Uint8Array([9]),
      contentType: "video/mp4",
    });
    filmMocks.directCommercial.mockResolvedValue({
      planningTokens: 100,
      story: {
        person: "an adult",
        unfinishedJob: "a coffee order",
        obstacle: "empty cup",
        result: "full cup",
        proof: "Roast coffee",
        motif: "steam",
        continuity: "morning light",
        hook: "Another empty cup?",
        narration: "Roast coffee to order.",
        languageCode: "en",
        cta: "Order today",
        music: "guitar",
        actions: {
          hero: "She waits",
          obstacle: "Ice melts",
          detail: "Shadow",
          payoff: "She smiles",
        },
      },
    });
    filmMocks.renderCommercial.mockResolvedValue(Buffer.from([7]));
    filmMocks.inspectTake.mockResolvedValue({
      sheet: Buffer.from([1]),
      moving: 88,
      reference: Buffer.from([2]),
    });
    filmMocks.reviewCommercialTake.mockResolvedValue({ reviewTokens: 10 });
    jobUpdateMock.mockImplementation(async ({ data }) =>
      Object.assign(stored, data),
    );
    jobUpdateManyMock.mockImplementation(async ({ where, data }) => {
      if (where.cancelRequestedAt === null && stored.cancelRequestedAt)
        return { count: 0 };
      if (
        typeof where.settleLeaseOwner === "string" &&
        stored.settleLeaseOwner !== where.settleLeaseOwner
      )
        return { count: 0 };
      Object.assign(stored, data);
      return { count: 1 };
    });
  });
  it("requires a real product source, a distinct key and room for a retry before spending", async () => {
    await expect(
      createCommercialVideoJob({ ...request, maxCredits: 191 }),
    ).rejects.toThrow("192");
    await expect(
      createCommercialVideoJob({
        ...request,
        durationSeconds: 30,
        maxCredits: 200,
      }),
    ).rejects.toThrow("234 credits including up to 3 retakes");
    await expect(
      createCommercialVideoJob({
        ...request,
        idempotencyKey: "cmo-commercial:2026-11-30:1",
      }),
    ).rejects.toThrow("reserved");
    await expect(
      createCommercialVideoJob({
        ...request,
        assetIds: ["aa1c332f-f17a-4213-b7b7-6611d84bbd84"],
      }),
    ).rejects.toThrow("distinct");
    projectFindUniqueMock.mockResolvedValue({ websiteUrl: null });
    await expect(createCommercialVideoJob(request)).rejects.toThrow(
      "product image",
    );
    expect(filmMocks.directCommercial).not.toHaveBeenCalled();
    expect(submitToQueueMock).not.toHaveBeenCalled();
  });

  describe("when the website gives no picture", () => {
    const turnedAwayBy = (miss: CaptureMiss) =>
      captureSitePageMock.mockRejectedValue(new SiteShotUnavailable(miss));
    const CHECK = { reason: "bot_check", status: 429, by: "vercel" } as const;

    it("shows the brand's saved pictures, desktop pages for a wide film, no portraits", async () => {
      turnedAwayBy(CHECK);
      listBrandPicturesMock.mockResolvedValue([
        { fileId: "home", phoneFileId: "home-phone", alt: "Home page" },
        { fileId: "ceo", alt: "Portrait of our CEO" },
        { fileId: "bag", alt: "Coffee bag" },
      ]);
      const fetched = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => {
          const { default: sharp } = await import("sharp");
          const bytes = await sharp({
            create: { width: 8, height: 8, channels: 3, background: "#333" },
          })
            .png()
            .toBuffer();
          return new Response(new Uint8Array(bytes), {
            headers: { "content-type": "image/png" },
          });
        });
      expectCoreLog("warn", "A video went without a picture");
      try {
        const out = await createCommercialVideoJob({
          ...request,
          aspectRatio: "16:9",
        });

        expect(out.status).toBe("QUEUED");
        expect(fetched.mock.calls.map(([url]) => url)).toEqual([
          "https://blob.test/home",
          "https://blob.test/bag",
        ]);
        expect(stored.settings).toMatchObject({
          siteShots: false,
          sitePagePathname: null,
          siteDesktopPagePathname: null,
          picturePathnames: [
            expect.stringContaining("job-1-picture-0"),
            expect.stringContaining("job-1-picture-1"),
          ],
        });
      } finally {
        fetched.mockRestore();
      }
    });

    it.each([
      [CHECK, "site_blocked"],
      [{ reason: "refused", status: 403 } as const, "site_blocked"],
      [{ reason: "timed_out" } as const, "no_product_pictures"],
    ])(
      "fails unpaid with %o as %s when nothing real is saved",
      async (miss, failureReason) => {
        turnedAwayBy(miss);
        const shot = expectCoreLog("warn", "A video went without a picture");
        expectCoreLog("warn", "An image generation failed before it was sent");

        const out = await createCommercialVideoJob(request);

        expect(out).toMatchObject({ status: "FAILED", failureReason });
        expect(shot[0]?.event.imageJobs).toEqual([
          { id: "job-1", siteShot: { device: "phone", ...miss } },
        ]);
        expect(filmMocks.directCommercial).not.toHaveBeenCalled();
        expect(speakVoiceoverMock).not.toHaveBeenCalled();
        expect(submitToQueueMock).not.toHaveBeenCalled();
      },
    );

    it("leaves saved pictures alone while the website can be captured", async () => {
      await createCommercialVideoJob(request);
      expect(listBrandPicturesMock).not.toHaveBeenCalled();
    });
  });

  it("reserves the retired commercial namespace from ordinary requests", async () => {
    await expect(
      createCommercialVideoJob({
        ...request,
        idempotencyKey:
          "retired:cmo-commercial:original:cmo-commercial:2026-11-30:1",
      }),
    ).rejects.toThrow("reserved");
    expect(jobCreateMock).not.toHaveBeenCalled();
  });

  it.each(["original", "unrelated", "replacement"])(
    "recognizes a true replacement after a key collision (%s)",
    async (winner) => {
      const retry = {
        ...request,
        idempotencyKey: "cmo-commercial:2026-11-30:1",
        retryCommercialJobId: "original",
        forCmoMonth: true,
      };
      jobFindUniqueMock
        .mockRejectedValueOnce(
          Object.assign(new Error("unique"), { code: "P2002" }),
        )
        .mockResolvedValueOnce({
          id: winner,
          kind: "TALKING_VIDEO",
          status: winner === "original" ? "FAILED" : "PENDING",
          settings: {
            retryCommercialJobId:
              winner === "replacement" ? "original" : "other",
          },
        });
      const replay = createCommercialVideoJob(retry);
      if (winner === "replacement")
        await expect(replay).resolves.toMatchObject({ id: winner });
      else await expect(replay).rejects.toMatchObject({ status: 409 });
      expect(submitToQueueMock).not.toHaveBeenCalled();
    },
  );

  it("accepts Drive image files as product proof even without studio assetIds or website", async () => {
    projectFindUniqueMock.mockResolvedValue({ websiteUrl: null });
    // Minimal 1x1 PNG so Sharp's keepVideoPicture succeeds in prepareCommercial.
    const png1x1 = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
      "base64",
    );
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(png1x1, {
        status: 200,
        headers: { "content-type": "image/png" },
      }),
    );
    try {
      const driveId = "22222222-2222-4222-8222-222222222222";
      const job = await createCommercialVideoJob({
        ...request,
        files: {
          ids: [driveId],
          actor: {
            userId: request.userId,
            organizationId: null,
            kind: "soko_bot",
          },
        },
      });
      expect(job.status).toBe("QUEUED");
      expect(stored.referenceFileIds).toEqual([driveId]);
      expect(stored.referenceAssetIds).toEqual([]);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("rejects more than 4 combined studio assets and Drive image files on a commercial", async () => {
    await expect(
      createCommercialVideoJob({
        ...request,
        assetIds: [
          "11111111-1111-4111-8111-111111111111",
          "11111111-1111-4111-8111-111111111112",
          "11111111-1111-4111-8111-111111111113",
        ],
        files: {
          ids: [
            "22222222-2222-4222-8222-222222222221",
            "22222222-2222-4222-8222-222222222222",
          ],
          actor: {
            userId: request.userId,
            organizationId: null,
            kind: "soko_bot",
          },
        },
      }),
    ).rejects.toThrow("Choose at most 4 distinct images.");
  });
  it("keeps a slow preview claimed without marking it sent", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    try {
      const duringRender = vi.fn();
      filmMocks.renderCommercial.mockImplementationOnce(async () => {
        await vi.advanceTimersByTimeAsync(110_000);
        duringRender({ ...stored });
        return Buffer.from([7]);
      });
      const job = await createCommercialVideoJob(request);
      const preview = duringRender.mock.calls[0]![0];
      expect(preview.status).toBe("PENDING");
      expect(preview.submittedAt).toBeUndefined();
      expect(preview.submitLeaseAt.getTime()).toBeGreaterThan(
        Date.now() - 90_000,
      );
      expect(job.status).toBe("QUEUED");
      expect(submitToQueueMock).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  async function startCommercial() {
    await createCommercialVideoJob(request);
    jobFindUniqueMock.mockImplementation(async () => ({ ...stored }));
    return () =>
      settleWithMedia(
        scope,
        "job-1",
        "https://v3b.fal.media/files/ad.mp4",
        undefined,
        "fal-1",
      );
  }

  it("cannot complete an attempt retired while its final mix was rendering", async () => {
    const deliver = await startCommercial();
    stored.model = "fal-ai/lyria2";
    filmMocks.renderCommercial.mockImplementationOnce(async () => {
      stored.settleLeaseOwner = null;
      stored.status = "FAILED";
      stored.idempotencyKey =
        "retired:cmo-commercial:job-1:cmo-commercial:2026-11-30:1";
      return Buffer.from([7]);
    });
    await deliver();
    expect(jobUpdateManyMock).toHaveBeenCalledWith({
      where: {
        id: "job-1",
        status: { in: ["QUEUED", "RUNNING", "SUBMISSION_UNCERTAIN"] },
        falRequestId: "fal-1",
        settleLeaseOwner: expect.any(String),
      },
      data: expect.objectContaining({ status: "SUCCEEDED" }),
    });
    expect(stored.status).toBe("FAILED");
  });
  it.each(["first shot", "final mix"])(
    "cancels a commercial before the %s without delivery or another purchase",
    async (stage) => {
      const deliver = await startCommercial();
      if (stage === "final mix") stored.model = "fal-ai/lyria2";
      stored.cancelRequestedAt = new Date();
      await deliver();
      expect(stored).toMatchObject({
        status: "CANCELED",
        failureReason: "cancelled",
        settleLeaseOwner: null,
        settleLeaseAt: null,
      });
      expect(downloadMediaMock).not.toHaveBeenCalled();
      expect(filmMocks.reviewCommercialTake).not.toHaveBeenCalled();
      expect(submitToQueueMock).toHaveBeenCalledOnce();
      expect(assetCreateMock).not.toHaveBeenCalled();
    },
  );
  it("honors cancellation during review before ordering another shot", async () => {
    const deliver = await startCommercial();
    filmMocks.reviewCommercialTake.mockImplementationOnce(async () => {
      stored.cancelRequestedAt = new Date();
      return { reviewTokens: 10 };
    });
    expectCoreLog("warn", "Could not complete the commercial");
    await deliver();
    expect(stored).toMatchObject({
      status: "CANCELED",
      failureReason: "cancelled",
      settleLeaseOwner: null,
      settleLeaseAt: null,
    });
    expect(submitToQueueMock).toHaveBeenCalledOnce();
    expect(assetCreateMock).not.toHaveBeenCalled();
  });
  it("never resubmits when the provider may already have the next shot", async () => {
    const deliver = await startCommercial();
    submitToQueueMock.mockResolvedValueOnce({ kind: "uncertain" });
    await deliver();
    expect(stored).toMatchObject({
      status: "SUBMISSION_UNCERTAIN",
      falRequestId: null,
      failureReason: "submission_uncertain",
    });
    await deliver();
    expect(submitToQueueMock).toHaveBeenCalledTimes(2);
    expect(assetCreateMock).not.toHaveBeenCalled();
  });
  it.each(["corrupt", "interrupted"])(
    "never delivers a raw clip on %s film state",
    async (condition) => {
      const deliver = await startCommercial();
      const settings = stored.settings as { film?: { processing: boolean } };
      if (condition === "corrupt") delete settings.film;
      else {
        settings.film!.processing = true;
        expectCoreLog("warn", "Could not complete the commercial");
      }
      await deliver();
      expect(stored.status).toBe("FAILED");
      expect(submitToQueueMock).toHaveBeenCalledOnce();
      expect(filmMocks.reviewCommercialTake).not.toHaveBeenCalled();
      expect(assetCreateMock).not.toHaveBeenCalled();
    },
  );
  it("sends a shot the provider failed again once within the quote, then fails on the second failure", async () => {
    await startCommercial();
    submitToQueueMock.mockResolvedValueOnce({
      kind: "queued",
      requestId: "fal-2",
    });
    const retried = expectCoreLog(
      "warn",
      "Sent a commercial's shot again after the provider failed it",
    );

    await failImageJob(
      scope,
      "job-1",
      "provider_error",
      "runner crashed",
      "fal-1",
    );

    expect(retried).toHaveLength(1);
    expect(submitToQueueMock).toHaveBeenCalledTimes(2);
    expect(submitToQueueMock.mock.calls[1]?.[0]).toMatchObject({
      model: submitToQueueMock.mock.calls[0]?.[0].model,
      input: submitToQueueMock.mock.calls[0]?.[0].input,
    });
    expect(stored).toMatchObject({
      status: "RUNNING",
      falRequestId: "fal-2",
      settleLeaseOwner: null,
      settleLeaseAt: null,
      chargedCents: convertCreditsToCents(192),
    });
    const { film } = stored.settings as {
      film: { takes: unknown[]; processing: boolean; providerRetries: number };
    };
    expect(film).toMatchObject({ processing: false, providerRetries: 1 });
    expect(film.takes).toHaveLength(1);

    expectCoreLog("warn", "The image provider failed a generation");
    await failImageJob(
      scope,
      "job-1",
      "provider_error",
      "runner crashed",
      "fal-2",
    );

    expect(stored).toMatchObject({
      status: "FAILED",
      failureReason: "provider_error",
    });
    expect(submitToQueueMock).toHaveBeenCalledTimes(2);
    expect(assetCreateMock).not.toHaveBeenCalled();
  });
  it("never sends a failed shot twice when the provider may already have the retry", async () => {
    await startCommercial();
    submitToQueueMock.mockResolvedValueOnce({ kind: "uncertain" });

    await failImageJob(
      scope,
      "job-1",
      "provider_error",
      "runner crashed",
      "fal-1",
    );
    await failImageJob(
      scope,
      "job-1",
      "provider_error",
      "runner crashed",
      "fal-1",
    );

    expect(stored).toMatchObject({
      status: "SUBMISSION_UNCERTAIN",
      falRequestId: null,
      failureReason: "submission_uncertain",
      settleLeaseOwner: null,
    });
    expect(submitToQueueMock).toHaveBeenCalledTimes(2);
  });
  it("logs a lost-lease warning if another worker claims the lease during retryCommercialShot", async () => {
    await startCommercial();
    const lostWarn = expectCoreLog(
      "warn",
      "Lost the settlement lease after a paid fal request",
    );
    expectCoreLog(
      "warn",
      "Sent a commercial's shot again after the provider failed it",
    );
    submitToQueueMock.mockImplementationOnce(async () => {
      // Simulate another settler taking the expired lease while fal ran.
      stored.settleLeaseOwner = "other-worker";
      return { kind: "queued", requestId: "fal-retry-lost" };
    });

    await failImageJob(
      scope,
      "job-1",
      "provider_error",
      "runner crashed",
      "fal-1",
    );

    expect(lostWarn).toHaveLength(1);
    expect(stored.falRequestId).toBe("fal-1");
  });
  it("fails a cancelled commercial's failed shot without buying another", async () => {
    await startCommercial();
    stored.cancelRequestedAt = new Date();
    expectCoreLog("warn", "The image provider failed a generation");

    await failImageJob(
      scope,
      "job-1",
      "provider_error",
      "runner crashed",
      "fal-1",
    );

    expect(stored.status).toBe("FAILED");
    expect(submitToQueueMock).toHaveBeenCalledOnce();
  });
  it("skips a shot whose retake also fails review and films the next one", async () => {
    const deliver = await startCommercial();
    filmMocks.reviewCommercialTake.mockResolvedValue({
      defect: "No visible action",
      reviewTokens: 80,
    });
    await deliver();
    await deliver();
    expect(stored.status).toBe("RUNNING");
    expect(submitToQueueMock).toHaveBeenCalledTimes(3);
    const takes = (
      stored.settings as { film: { takes: { name: string }[] } }
    ).film.takes.map((take) => take.name);
    expect(takes).toEqual(["hero", "hero", "obstacle"]);
    expect(assetCreateMock).not.toHaveBeenCalled();
  });
  it("cuts the preview first, retries only the failed shot, reuses hero and debits only on delivery", async () => {
    let id = 0;
    submitToQueueMock.mockImplementation(async () => ({
      kind: "queued",
      requestId: "request-" + ++id,
    }));
    await createCommercialVideoJob(request);
    expect(filmMocks.renderCommercial).toHaveBeenCalledBefore(
      speakVoiceoverMock,
    );
    expect(submitToQueueMock).toHaveBeenCalledTimes(1);
    expect(stored.chargedCents).toBe(convertCreditsToCents(192));
    jobFindUniqueMock.mockImplementation(async () => ({ ...stored }));
    await createCommercialVideoJob(request);
    expect(filmMocks.directCommercial).toHaveBeenCalledOnce();
    const deliver = (n: number) =>
      settleWithMedia(
        scope,
        "job-1",
        "https://v3b.fal.media/files/ad.mp4",
        undefined,
        "request-" + n,
      );
    await deliver(1);
    await deliver(1);
    expect(submitToQueueMock).toHaveBeenCalledTimes(2);
    filmMocks.inspectTake.mockResolvedValueOnce({ defect: "frozen action" });
    await deliver(2);
    expect(submitToQueueMock.mock.lastCall?.[0].input.prompt).toContain(
      "frozen action",
    );
    await deliver(3);
    expect(submitToQueueMock.mock.lastCall?.[0].model).toContain(
      "image-to-video",
    );
    expect(uploadReferenceMock.mock.lastCall?.[0].fileName).toBe("hero.png");
    await deliver(4);
    expect(submitToQueueMock.mock.lastCall?.[0].model).toBe("fal-ai/lyria2");
    // An ordinary commercial asks for its music as it always did.
    expect(submitToQueueMock.mock.lastCall?.[0].input.prompt).toMatch(
      /\. Instrumental only, space for dialogue, no vocals\.$/,
    );
    expect(submitToQueueMock.mock.lastCall?.[0].input.prompt).not.toContain(
      "BPM",
    );
    expect(assetCreateMock).not.toHaveBeenCalled();
    await deliver(5);
    expect(assetCreateMock).toHaveBeenCalledOnce();
    expect(stored).toMatchObject({
      status: "SUCCEEDED",
      chargedCents: convertCreditsToCents(131),
    });
    expect(filmMocks.renderCommercial).toHaveBeenCalledTimes(2);
    expect(submitToQueueMock).toHaveBeenCalledTimes(5);
  });

  it("logs commercialPrep stage, classified code, and safe causeErrorNames on Gateway/AI failures", async () => {
    const logged = expectCoreLog(
      "warn",
      "An image generation failed before it was sent",
    );
    const timeoutCause = Object.assign(new Error("secret prompt leaked"), {
      name: "GatewayTimeoutError",
    });
    filmMocks.directCommercial.mockRejectedValueOnce(
      new RetryError({
        message: "retry failed with secret prompt",
        reason: "maxRetriesExceeded",
        errors: [timeoutCause],
      }),
    );

    const out = await createCommercialVideoJob(request);

    expect(out).toMatchObject({ status: "FAILED" });
    expect(logged[0]?.event.imageJobs).toEqual([
      expect.objectContaining({
        id: "job-1",
        failureReason: "creative_harness_failed",
        commercialErrorCode: "prep_timeout",
        commercialPrep: {
          stage: "direction",
          code: "prep_timeout",
          causeErrorNames: ["GatewayTimeoutError"],
        },
      }),
    ]);
    expect(JSON.stringify(logged[0])).not.toContain("secret prompt");
  });

  it("classifies AiGatewayBudgetError cleanly during direction", async () => {
    const logged = expectCoreLog(
      "warn",
      "An image generation failed before it was sent",
    );
    filmMocks.directCommercial.mockRejectedValueOnce(
      new AiGatewayBudgetError(),
    );

    const out = await createCommercialVideoJob(request);

    expect(out).toMatchObject({ status: "FAILED" });
    expect(logged[0]?.event.imageJobs).toEqual([
      expect.objectContaining({
        id: "job-1",
        failureReason: "creative_harness_failed",
        commercialErrorCode: "ai_budget_exceeded",
        commercialPrep: {
          stage: "direction",
          code: "ai_budget_exceeded",
        },
      }),
    ]);
  });

  it("tracks renderCommercial stage and classifies ffmpeg setup errors", async () => {
    const logged = expectCoreLog(
      "warn",
      "An image generation failed before it was sent",
    );
    filmMocks.renderCommercial.mockImplementationOnce(
      async (_input, _master, onStage) => {
        onStage?.("render_fonts");
        throw new Error("Download of https://example.com/ffmpeg failed (503)");
      },
    );

    await createCommercialVideoJob(request);

    expect(logged[0]?.event.imageJobs).toEqual([
      expect.objectContaining({
        id: "job-1",
        failureReason: "creative_harness_failed",
        commercialErrorCode: "ffmpeg_setup",
        commercialPrep: {
          stage: "render_fonts",
          code: "ffmpeg_setup",
        },
      }),
    ]);
  });

  it("tracks render_ffmpeg stage and classifies ffmpeg runtime errors", async () => {
    const logged = expectCoreLog(
      "warn",
      "An image generation failed before it was sent",
    );
    filmMocks.renderCommercial.mockImplementationOnce(
      async (_input, _master, onStage) => {
        onStage?.("render_ffmpeg");
        throw new Error("ffmpeg exited with 1: /tmp/secret");
      },
    );

    await createCommercialVideoJob(request);

    expect(logged[0]?.event.imageJobs).toEqual([
      expect.objectContaining({
        id: "job-1",
        failureReason: "creative_harness_failed",
        commercialErrorCode: "ffmpeg_error",
        commercialPrep: {
          stage: "render_ffmpeg",
          code: "ffmpeg_error",
        },
      }),
    ]);
  });

  it("passes isCmo option only when reviewing takes of a CMO commercial", async () => {
    const deliver = await startCommercial();
    stored.idempotencyKey = "cmo-commercial:2026-12-17:1";
    await deliver();

    expect(filmMocks.reviewCommercialTake).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(Buffer),
      undefined,
      { isCmo: true },
    );

    filmMocks.reviewCommercialTake.mockClear();
    stored.idempotencyKey = "commercial-non-cmo:1";
    await deliver();

    expect(filmMocks.reviewCommercialTake).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(Buffer),
      undefined,
      undefined,
    );
  });

  it("strips the internal CMO.xyz prefix from the commercial on-screen brand", async () => {
    projectFindUniqueMock.mockResolvedValue({
      id: "project-1",
      name: "CMO.xyz · nmkr.io",
      websiteUrl: "https://nmkr.io/",
      logo: null,
      designMdUrl: null,
      studioBrandLook: { colors: ["#11f250"], fonts: ["Inter"] },
      contextMd: null,
      brandBrain: null,
    });

    await createCommercialVideoJob(request);

    expect(filmMocks.renderCommercial.mock.calls[0]?.[0]).toMatchObject({
      brand: "nmkr.io",
    });
  });

  it("derives the 30s commercial narration limit from the 21.5s payoff start", async () => {
    timeSpokenWordsMock.mockResolvedValueOnce([
      { text: "Twenty", start: 0.1, end: 20.5 },
    ]);
    speakVoiceoverMock.mockResolvedValueOnce({
      bytes: new Uint8Array([1, 2, 3]),
      costUsd: 0.01,
      durationSeconds: 20.5,
      sentences: [],
    });

    await createCommercialVideoJob({ ...request, durationSeconds: 30 });
    expect(filmMocks.renderCommercial).toHaveBeenCalledOnce();

    const logged = expectCoreLog(
      "warn",
      "An image generation failed before it was sent",
    );
    timeSpokenWordsMock.mockResolvedValueOnce([
      { text: "Too", start: 0.1, end: 21.6 },
    ]);
    speakVoiceoverMock.mockResolvedValueOnce({
      bytes: new Uint8Array([1, 2, 3]),
      costUsd: 0.01,
      durationSeconds: 21.6,
      sentences: [],
    });

    const rejected = await createCommercialVideoJob({
      ...request,
      durationSeconds: 30,
      idempotencyKey: "commercial:too-long-01",
    });
    expect(rejected).toMatchObject({
      status: "FAILED",
      failureReason: "voice_unavailable",
    });
    expect(logged[0]?.event.imageJobs).toEqual([
      expect.objectContaining({
        id: "job-1",
        failureReason: "voice_unavailable",
        commercialErrorCode: "narration_too_long",
        commercialPrep: {
          stage: "voice_limit",
          code: "narration_too_long",
        },
      }),
    ]);
  });

  describe("as a launch film", () => {
    const weekly = {
      ...request,
      idempotencyKey: "cmo-commercial:2026-12-17:1",
      durationSeconds: 30 as const,
      aspectRatio: "16:9" as const,
      forCmoMonth: true,
    };
    const plan = {
      script: {
        hook: "Coffee travels.",
        buildUp: "From bean to cup.",
        pivot: "Then the order changed.",
        problem: "Your cup is still empty.",
        convergence: "What if it was roasted for you?",
        reveal: "Roasted when you order.",
      },
      voice: new Uint8Array([4, 4]),
      words: [{ word: "Coffee", start: 0, end: 26 }],
    };
    const scenes = Array.from({ length: 20 }, (_, index) => ({
      id: `s${index}`,
      kind: "html" as const,
      durationSec: 1.5,
      html: `<b>${index}</b>`,
    }));
    const spend = { ...noLaunchSpend(), usd: 0.4, steps: 6 };
    /** What the film's store holds: its checkpoint, and bytes for anything else. */
    const checkpoint = (state: Partial<LaunchState> | null) => {
      launchMocks.blobGet.mockImplementation(async (pathname: string) => {
        const bytes = pathname.endsWith("state.json")
          ? state &&
            Buffer.from(
              JSON.stringify({
                ...newLaunchState(spend, Date.now()),
                scenes,
                ...state,
              }),
            )
          : Buffer.from([5]);
        return bytes
          ? { statusCode: 200, stream: new Response(bytes).body }
          : null;
      });
    };
    /** A weekly commercial whose shots are done and whose music has just arrived. */
    const untilMusic = async () => {
      await createCommercialVideoJob(weekly);
      await vi.waitFor(() =>
        expect(launchMocks.advanceLaunchFilm).toHaveBeenCalled(),
      );
      checkpoint({ status: "ready" });
      stored.model = "fal-ai/lyria2";
      return () =>
        settleWithMedia(
          scope,
          "job-1",
          "https://v3b.fal.media/files/music.wav",
          undefined,
          "fal-1",
        );
    };
    const film = () => (stored.settings as { film: { launch?: unknown } }).film;

    beforeEach(() => {
      getEnvMock.mockReturnValue({
        FAL_KEY: "k",
        IMAGE_STUDIO_BLOB_READ_WRITE_TOKEN: "studio-private-store-token",
        CMO_LAUNCH_FILM: "on",
        CMO_LAUNCH_FILM_MAX_USD: 5,
      });
      launchMocks.writeLaunchScript.mockReset().mockResolvedValue(plan);
      launchMocks.advanceLaunchFilm.mockReset().mockResolvedValue(null);
      launchMocks.assembleLaunchFilm
        .mockReset()
        .mockResolvedValue(new Uint8Array([8, 8]));
      checkpoint({ status: "directing" });
      stored = {};
      jobFindUniqueMock.mockImplementation(async () =>
        stored.falRequestId ? { ...stored } : null,
      );
    });

    it("plans the weekly commercial as a launch film, keeps the ordinary voice and quote, and starts its director", async () => {
      await createCommercialVideoJob(weekly);
      expect(film().launch).toMatchObject({
        script: plan.script,
        voice: "voice.mp3",
        words: plan.words,
        brief: expect.stringContaining("Film length: exactly 30 seconds."),
      });
      const puts = putMock.mock.calls.map((call) => call[0]);
      expect(puts).toContain(
        "projects/project-1/image-studio/job-1-launch/voice.mp3",
      );
      expect(puts).toContain(
        "projects/project-1/image-studio/job-1-launch/state.json",
      );
      expect(stored.voiceBlobPathname).toBe(
        "projects/project-1/image-studio/job-1-voice.mp3",
      );
      expect(stored.chargedCents).toBe(convertCreditsToCents(234));
      await vi.waitFor(() =>
        expect(launchMocks.advanceLaunchFilm).toHaveBeenCalled(),
      );
    });

    it.each([
      ["no script fits the film", () => ({ failed: "Spoken, it runs 29.0s" })],
      [
        "writing the script throws",
        () => {
          throw new Error("gateway down");
        },
      ],
    ])("makes the ordinary commercial when %s", async (_, outcome) => {
      const logged = expectCoreLog(
        "warn",
        "A weekly commercial is not a launch film",
      );
      launchMocks.writeLaunchScript.mockImplementation(async () => outcome());
      await createCommercialVideoJob(weekly);
      expect(film().launch).toBeUndefined();
      expect(stored.status).not.toBe("FAILED");
      expect(submitToQueueMock).toHaveBeenCalledOnce();
      expect(logged).toHaveLength(1);
    });

    it.each([
      [
        "it is not the weekly commercial",
        { idempotencyKey: "commercial:launch-30", forCmoMonth: undefined },
        "on",
      ],
      ["it is 15 seconds", { durationSeconds: 15 as const }, "on"],
      ["it is vertical", { aspectRatio: "9:16" as const }, "on"],
      ["launch films are switched off", {}, "off"],
    ])("leaves a commercial untouched when %s", async (_, change, flag) => {
      getEnvMock.mockReturnValue({
        FAL_KEY: "k",
        IMAGE_STUDIO_BLOB_READ_WRITE_TOKEN: "studio-private-store-token",
        CMO_LAUNCH_FILM: flag,
        CMO_LAUNCH_FILM_MAX_USD: 5,
      });
      await createCommercialVideoJob({ ...weekly, ...change });
      expect(stored.status).not.toBe("FAILED");
      expect(launchMocks.writeLaunchScript).not.toHaveBeenCalled();
      expect(film().launch).toBeUndefined();
      expect(launchMocks.blobGet).not.toHaveBeenCalled();
    });

    it("delivers the launch film from its parts, at the ordinary charge", async () => {
      const deliver = await untilMusic();
      await deliver();
      expect(launchMocks.assembleLaunchFilm).toHaveBeenCalledWith(
        expect.objectContaining({
          scenes,
          seconds: 30,
          voice: new Uint8Array([5]),
          music: new Uint8Array([9]),
        }),
      );
      // Parts are read one at a time as the cut reaches them, never all held.
      const { parts, timeoutMs } =
        launchMocks.assembleLaunchFilm.mock.calls[0]![0];
      launchMocks.blobGet.mockClear();
      expect(await parts("part-a.mp4")).toEqual(new Uint8Array([5]));
      expect(launchMocks.blobGet).toHaveBeenCalledExactlyOnceWith(
        "projects/project-1/image-studio/job-1-launch/part-a.mp4",
      );
      expect(timeoutMs).toBe(60_000);
      // The preview was cut once in preparation; the final edit was not.
      expect(filmMocks.renderCommercial).toHaveBeenCalledOnce();
      expect(stored).toMatchObject({
        status: "SUCCEEDED",
        settings: {
          launchFilm: {
            cutStartedAt: expect.any(Number),
            delivered: true,
            spend,
            scenes: 20,
          },
        },
      });
      const ordinary = convertCreditsToCents(
        filmCredits(filmSchema.parse(film())),
      );
      expect(stored.chargedCents).toBe(ordinary);
    });

    it("fits the sound to the film's spoken parts and reports a sound that failed", async () => {
      getEnvMock.mockReturnValue({
        FAL_KEY: "k",
        IMAGE_STUDIO_BLOB_READ_WRITE_TOKEN: "studio-private-store-token",
        CMO_LAUNCH_FILM: "on",
        CMO_LAUNCH_FILM_MAX_USD: 5,
        CMO_VIDEO_MUSIC: "on",
      });
      await (await untilMusic())();
      const sound = launchMocks.assembleLaunchFilm.mock.calls[0]?.[0].sound;
      expect(Object.keys(sound.spans)).toEqual([
        "hook",
        "buildUp",
        "pivot",
        "problem",
        "convergence",
        "reveal",
      ]);
      // A sound that fails is reported; the film is still delivered by the cut.
      const logged = expectCoreLog(
        "warn",
        "A launch film got the plain music mix",
      );
      sound.onFallback(new Error("ffmpeg"));
      expect(logged).toHaveLength(1);
      expect(stored.status).toBe("SUCCEEDED");
    });

    it("cuts the plain mix when video music is not on", async () => {
      await (await untilMusic())();
      expect(
        launchMocks.assembleLaunchFilm.mock.calls[0]?.[0].sound,
      ).toBeUndefined();
    });

    describe("its music", () => {
      const SCORE = "elevenlabs/music/v2.5";
      const CLIP = "fal-ai/lyria2";
      /** The script spoken so the pivot opens at 8.4s and the convergence at 15.6s. */
      const timed = {
        ...plan,
        words: [
          [2, 0.2],
          [4, 3],
          [4, 8.4],
          [5, 11],
          [7, 15.6],
          [4, 22],
        ].flatMap(([count, from]) =>
          Array.from({ length: count! }, (_, index) => ({
            word: "word",
            start: from! + index * 0.4,
            end: from! + index * 0.4 + 0.3,
          })),
        ),
      };
      const times = {
        lead: -1.5,
        pivot: 8.5,
        problem: 11.5,
        convergence: 15.5,
        logo: 28,
      };
      const musicEnv = (also: Record<string, string> = {}) =>
        getEnvMock.mockReturnValue({
          FAL_KEY: "k",
          IMAGE_STUDIO_BLOB_READ_WRITE_TOKEN: "studio-private-store-token",
          CMO_LAUNCH_FILM: "on",
          CMO_LAUNCH_FILM_MAX_USD: 5,
          CMO_VIDEO_MUSIC: "on",
          CMO_LAUNCH_FILM_MUSIC: "structured",
          ...also,
        });
      const launchMusic = () =>
        (stored.settings as { film: { launchMusic?: unknown } }).film
          .launchMusic;
      /** Delivers the film's shots until it has asked for its music; the last request. */
      const untilMusicAsked = async (
        refuse: (model: string) => boolean = () => false,
      ) => {
        let id = 0;
        submitToQueueMock.mockImplementation(async ({ model }) =>
          refuse(model)
            ? { kind: "rejected" }
            : { kind: "queued", requestId: `request-${++id}` },
        );
        await createCommercialVideoJob(weekly);
        for (let shot = 1; shot <= 6; shot += 1) {
          if (stored.model === SCORE || stored.model === CLIP) break;
          await settleWithMedia(
            scope,
            "job-1",
            "https://v3b.fal.media/files/ad.mp4",
            undefined,
            stored.falRequestId as string,
          );
        }
        return submitToQueueMock.mock.lastCall![0];
      };

      beforeEach(() => {
        musicEnv();
        launchMocks.writeLaunchScript.mockResolvedValue(timed);
      });

      it("asks the score model for music written to the film's six parts, outside the quote", async () => {
        const asked = await untilMusicAsked();
        expect(asked.model).toBe(SCORE);
        expect(
          asked.input.composition_plan.chunks.map(
            (chunk: { text: string; duration_ms: number }) => [
              chunk.text,
              chunk.duration_ms,
            ],
          ),
        ).toEqual([
          ["[Intro]", 6000],
          ["[Build]", 4000],
          ["[Drop]", 3000],
          ["[Breakdown]", 4000],
          ["[Chorus]", 12500],
          ["[Outro]", 3000],
        ]);
        expect(asked.input.prompt).toBeUndefined();
        // 32.5 seconds at fal's $0.60 a minute, kept on the film.
        expect(launchMusic()).toEqual({ kind: "score", usd: 0.325, times });
        expect(stored).toMatchObject({ status: "RUNNING", model: SCORE });
        expect(stored.chargedCents).toBe(convertCreditsToCents(234));
      });

      it("asks for the punchy clip under the default, lyria, and lays it below the bed if the ordinary edit stands in", async () => {
        musicEnv({ CMO_LAUNCH_FILM_MUSIC: "lyria" });
        const asked = await untilMusicAsked();
        expect(asked.model).toBe(CLIP);
        expect(asked.input.prompt).toContain("Exactly 120 BPM");
        expect(launchMusic()).toEqual({ kind: "clip", usd: 0.1 });

        expectCoreLog("warn", "A weekly commercial is not a launch film");
        checkpoint({ status: "failed" });
        await settleWithMedia(
          scope,
          "job-1",
          "https://v3b.fal.media/files/music.wav",
          undefined,
          stored.falRequestId as string,
        );
        expect(filmMocks.renderCommercial.mock.lastCall?.[1]).toMatchObject({
          musicVolume: 0.15,
        });
        expect(stored).toMatchObject({
          status: "SUCCEEDED",
          settings: {
            launchFilm: { delivered: false, music: { model: CLIP, usd: 0.1 } },
          },
        });
      });

      it("asks for the quiet bed, as before, when video music is off", async () => {
        musicEnv({ CMO_VIDEO_MUSIC: "off" });
        const asked = await untilMusicAsked();
        expect(asked.model).toBe(CLIP);
        expect(asked.input.prompt).toMatch(/space for dialogue, no vocals\.$/);
        expect(launchMusic()).toBeUndefined();
        // Nor is the film cut to a beat the music no longer has.
        await vi.waitFor(() =>
          expect(launchMocks.advanceLaunchFilm).toHaveBeenCalled(),
        );
        for (const [input] of launchMocks.advanceLaunchFilm.mock.calls)
          expect(input).toMatchObject({ onBeat: false });
      });

      it("asks for the clip when the film's parts make no plan for a score", async () => {
        launchMocks.writeLaunchScript.mockResolvedValue(plan);
        const asked = await untilMusicAsked();
        expect(asked.model).toBe(CLIP);
        expect(asked.input.prompt).toContain("Exactly 120 BPM");
        expect(launchMusic()).toEqual({ kind: "clip", usd: 0.1 });
      });

      it("asks for the clip at once when the score is refused", async () => {
        const logged = expectCoreLog(
          "warn",
          "A launch film's score was replaced by a music clip",
        );
        const asked = await untilMusicAsked((model) => model === SCORE);
        expect(asked.model).toBe(CLIP);
        expect(asked.input.prompt).toContain("Exactly 120 BPM");
        expect(
          submitToQueueMock.mock.calls.filter(([call]) => call.model === SCORE),
        ).toHaveLength(1);
        expect(launchMusic()).toEqual({
          kind: "clip",
          usd: 0.1,
          after: "refused",
        });
        expect(stored).toMatchObject({ status: "RUNNING", model: CLIP });
        expect(logged).toHaveLength(1);
      });

      it("asks for the clip once when the provider fails the score, and never a third piece of music", async () => {
        await untilMusicAsked();
        const sent = submitToQueueMock.mock.calls.length;
        const logged = expectCoreLog(
          "warn",
          "A launch film's score was replaced by a music clip",
        );
        const scoreRequest = stored.falRequestId as string;
        await failImageJob(
          scope,
          "job-1",
          "provider_error",
          "runner crashed",
          scoreRequest,
        );
        expect(logged).toHaveLength(1);
        expect(submitToQueueMock).toHaveBeenCalledTimes(sent + 1);
        expect(submitToQueueMock.mock.lastCall![0].model).toBe(CLIP);
        expect(stored).toMatchObject({ status: "RUNNING", model: CLIP });
        expect(stored.falRequestId).not.toBe(scoreRequest);
        expect(launchMusic()).toEqual({
          kind: "clip",
          usd: 0.1,
          after: "failed",
        });
        expect(
          (stored.settings as { film: { processing: boolean } }).film
            .processing,
        ).toBe(false);

        expectCoreLog("warn", "The image provider failed a generation");
        await failImageJob(
          scope,
          "job-1",
          "provider_error",
          "runner crashed",
          stored.falRequestId as string,
        );
        expect(stored).toMatchObject({
          status: "FAILED",
          failureReason: "provider_error",
        });
        expect(submitToQueueMock).toHaveBeenCalledTimes(sent + 1);
      });

      it("cuts the film with the score's times and records what the music cost beside the director's spend", async () => {
        await untilMusicAsked();
        checkpoint({ status: "ready" });
        const check = {
          followed: true,
          dropAt: 8.1,
          dipDb: 6,
          riseDb: 5,
          dropDb: 11,
          introDb: 0.3,
          laid: true,
        };
        launchMocks.assembleLaunchFilm.mockImplementationOnce(
          async ({ sound }) => {
            sound.onPlan({
              beat: null,
              fit: null,
              sounds: [],
              score: check,
            });
            return new Uint8Array([8, 8]);
          },
        );
        await settleWithMedia(
          scope,
          "job-1",
          "https://v3b.fal.media/files/score.mp3",
          undefined,
          stored.falRequestId as string,
        );
        expect(
          launchMocks.assembleLaunchFilm.mock.calls[0]?.[0].sound.score,
        ).toEqual(times);
        expect(stored).toMatchObject({
          status: "SUCCEEDED",
          settings: {
            launchFilm: {
              delivered: true,
              spend,
              music: { model: SCORE, usd: 0.325 },
              sound: { designed: true, score: check },
            },
          },
        });
        // The owner pays what an ordinary commercial costs, not the score.
        expect(stored.chargedCents).toBe(
          convertCreditsToCents(filmCredits(filmSchema.parse(film()))),
        );
      });

      it("cuts a film whose score was replaced like any clip, and records the clip's cost", async () => {
        const logged = expectCoreLog(
          "warn",
          "A launch film's score was replaced by a music clip",
        );
        await untilMusicAsked((model) => model === SCORE);
        checkpoint({ status: "ready" });
        await settleWithMedia(
          scope,
          "job-1",
          "https://v3b.fal.media/files/music.wav",
          undefined,
          stored.falRequestId as string,
        );
        expect(logged).toHaveLength(1);
        expect(
          launchMocks.assembleLaunchFilm.mock.calls[0]?.[0].sound.score,
        ).toBeUndefined();
        expect(stored).toMatchObject({
          status: "SUCCEEDED",
          settings: {
            launchFilm: {
              delivered: true,
              music: { model: CLIP, usd: 0.1, scoreWas: "refused" },
            },
          },
        });
      });

      it.each([
        ["the director failed", () => checkpoint({ status: "failed" })],
        [
          "cutting the film threw",
          () => {
            checkpoint({ status: "ready" });
            launchMocks.assembleLaunchFilm.mockRejectedValueOnce(
              new Error("ffmpeg"),
            );
          },
        ],
      ])(
        "lays the score under the ordinary edit below its bed when %s, and records its cost",
        async (_, fail) => {
          expectCoreLog("warn", "A weekly commercial is not a launch film");
          await untilMusicAsked();
          const edits = filmMocks.renderCommercial.mock.calls.length;
          fail();
          await settleWithMedia(
            scope,
            "job-1",
            "https://v3b.fal.media/files/score.mp3",
            undefined,
            stored.falRequestId as string,
          );
          expect(filmMocks.renderCommercial).toHaveBeenCalledTimes(edits + 1);
          expect(filmMocks.renderCommercial.mock.lastCall?.[1]).toMatchObject({
            musicVolume: 0.15,
          });
          expect(stored).toMatchObject({
            status: "SUCCEEDED",
            settings: {
              launchFilm: {
                delivered: false,
                music: { model: SCORE, usd: 0.325 },
              },
            },
          });
        },
      );

      it("lays the quiet bed at the edit's own level when video music is off", async () => {
        musicEnv({ CMO_VIDEO_MUSIC: "off" });
        expectCoreLog("warn", "A weekly commercial is not a launch film");
        await untilMusicAsked();
        checkpoint({ status: "failed" });
        await settleWithMedia(
          scope,
          "job-1",
          "https://v3b.fal.media/files/music.wav",
          undefined,
          stored.falRequestId as string,
        );
        expect(
          filmMocks.renderCommercial.mock.lastCall?.[1].musicVolume,
        ).toBeUndefined();
        expect(
          (stored.settings as { launchFilm: { music?: unknown } }).launchFilm
            .music,
        ).toBeUndefined();
      });
    });

    it.each([
      ["the director failed", { status: "failed" as const, failure: "cap" }],
      ["the checkpoint is gone", null],
    ])("falls back to the ordinary edit when %s", async (_, state) => {
      const logged = expectCoreLog(
        "warn",
        "A weekly commercial is not a launch film",
      );
      const deliver = await untilMusic();
      checkpoint(state);
      await deliver();
      expect(launchMocks.assembleLaunchFilm).not.toHaveBeenCalled();
      expect(filmMocks.renderCommercial).toHaveBeenCalledTimes(2);
      expect(stored).toMatchObject({
        status: "SUCCEEDED",
        settings: { launchFilm: { delivered: false } },
      });
      expect(logged).toHaveLength(1);
    });

    it("falls back to the ordinary edit when cutting the launch film throws", async () => {
      const logged = expectCoreLog(
        "warn",
        "A weekly commercial is not a launch film",
      );
      const deliver = await untilMusic();
      launchMocks.assembleLaunchFilm.mockRejectedValue(new Error("ffmpeg"));
      await deliver();
      expect(filmMocks.renderCommercial).toHaveBeenCalledTimes(2);
      expect(stored.status).toBe("SUCCEEDED");
      expect(logged).toHaveLength(1);
    });

    it("waits for a film still being made: keeps the music, frees the lease, delivers nothing yet", async () => {
      const deliver = await untilMusic();
      checkpoint({ status: "rendering" });
      await deliver();
      expect(filmMocks.renderCommercial).toHaveBeenCalledOnce();
      expect(launchMocks.assembleLaunchFilm).not.toHaveBeenCalled();
      expect(assetCreateMock).not.toHaveBeenCalled();
      expect(stored).toMatchObject({
        status: "QUEUED",
        settleLeaseOwner: null,
        settings: {
          launchFilmWaitingSince: expect.any(Number),
          refusedMedia: {
            requestId: "fal-1",
            url: "https://v3b.fal.media/files/music.wav",
          },
        },
      });
      // Ready by the next sweep: the kept music settles it as a launch film.
      checkpoint({ status: "ready" });
      await deliver();
      expect(launchMocks.assembleLaunchFilm).toHaveBeenCalledOnce();
      expect(stored.status).toBe("SUCCEEDED");
    });

    it("stops waiting 15 minutes after the music arrived and cuts the ordinary edit", async () => {
      const logged = expectCoreLog(
        "warn",
        "A weekly commercial is not a launch film",
      );
      const deliver = await untilMusic();
      checkpoint({ status: "directing" });
      stored.settings = {
        ...(stored.settings as object),
        launchFilmWaitingSince: Date.now() - 15 * 60_000 - 1,
      };
      await deliver();
      expect(filmMocks.renderCommercial).toHaveBeenCalledTimes(2);
      expect(stored.status).toBe("SUCCEEDED");
      expect(logged).toHaveLength(1);
    });

    it("runs one director per film at a time and leaves a film whose browser is taken for the next run", async () => {
      await untilMusic();
      checkpoint({ status: "directing" });
      launchMocks.advanceLaunchFilm.mockClear();
      launchMocks.acquireLock.mockRejectedValueOnce(
        new Error("LOCK_IS_LOCKED"),
      );
      expect(await advanceLaunchFilmJob("job-1", Date.now() + 60_000)).toBe(
        "busy",
      );
      expect(launchMocks.advanceLaunchFilm).not.toHaveBeenCalled();
      launchMocks.advanceLaunchFilm.mockRejectedValueOnce(
        new BrowserBusy("taken"),
      );
      expect(await advanceLaunchFilmJob("job-1", Date.now() + 60_000)).toBe(
        "busy",
      );
      expect(await advanceLaunchFilmJob("job-1", Date.now() + 60_000)).toBe(
        "advanced",
      );
      expect(launchMocks.advanceLaunchFilm.mock.lastCall?.[0]).toMatchObject({
        seconds: 30,
        maxUsd: 5,
        plan: { voice: "voice.mp3" },
      });
    });

    it("does not direct a film that is ready, or whose commercial was cancelled or has ended", async () => {
      await untilMusic();
      launchMocks.advanceLaunchFilm.mockClear();
      expect(await advanceLaunchFilmJob("job-1", Date.now() + 60_000)).toBe(
        "idle",
      );
      checkpoint({ status: "directing" });
      stored.cancelRequestedAt = new Date();
      expect(await advanceLaunchFilmJob("job-1", Date.now() + 60_000)).toBe(
        "idle",
      );
      stored.cancelRequestedAt = null;
      stored.status = "FAILED";
      expect(await advanceLaunchFilmJob("job-1", Date.now() + 60_000)).toBe(
        "idle",
      );
      expect(launchMocks.advanceLaunchFilm).not.toHaveBeenCalled();
    });

    it("stops the cron's pass at the sync deadline and counts what each film did", async () => {
      const logged = expectCoreLog(
        "warn",
        "A launch film's director stopped early",
      );
      await untilMusic();
      checkpoint({ status: "directing" });
      launchMocks.advanceLaunchFilm.mockClear();
      films(4);
      launchMocks.advanceLaunchFilm
        .mockResolvedValueOnce(null)
        .mockRejectedValueOnce(new BrowserBusy("taken"))
        .mockRejectedValueOnce(new Error("gateway down"));
      let left = 3;
      const result = await advanceLaunchFilms({
        msRemaining: () => 200_000,
        shouldContinue: () => left-- > 0,
      });
      expect(result).toEqual({ advanced: 1, busy: 1, failed: 1 });
      expect(launchMocks.advanceLaunchFilm).toHaveBeenCalledTimes(3);
      expect(logged).toHaveLength(1);
    });

    /** `count` live commercials with a launch plan, as the cron's query finds them. */
    const films = (count: number) => {
      const jobs = Array.from({ length: count }, (_, index) => ({
        id: `film-${index}`,
        projectId: "project-1",
      }));
      launchMocks.jobFindMany.mockImplementation(async (query: unknown) =>
        (query as { where: { status: { in?: string[] } } }).where.status.in
          ? jobs
          : [],
      );
      jobFindUniqueMock.mockImplementation(
        async ({ where }: { where: { id: string } }) => ({
          ...stored,
          id: where.id,
        }),
      );
      return jobs;
    };
    /** Each film's own checkpoint, by its place in the cron's list. */
    const checkpoints = (state: (index: number) => Partial<LaunchState>) => {
      launchMocks.blobGet.mockImplementation(async (pathname: string) => {
        const index = Number(/film-(\d+)-launch/.exec(pathname)?.[1]);
        return {
          statusCode: 200,
          stream: new Response(
            Buffer.from(
              JSON.stringify({
                ...newLaunchState(spend, Date.now()),
                ...state(index),
              }),
            ),
          ).body,
        };
      });
    };
    const directed = () =>
      launchMocks.acquireLock.mock.calls.map((call) =>
        call[0].replace("launch-film:", ""),
      );

    it("reaches every one of twelve waiting films in one pass, four at a time, each with the pass's deadline", async () => {
      await untilMusic();
      films(12);
      checkpoints(() => ({ status: "directing" }));
      launchMocks.acquireLock.mockClear();
      launchMocks.advanceLaunchFilm.mockReset();
      let running = 0;
      let most = 0;
      const deadlines: number[] = [];
      launchMocks.advanceLaunchFilm.mockImplementation(
        async (input: { deadlineMs: number }) => {
          deadlines.push(input.deadlineMs - Date.now());
          most = Math.max(most, ++running);
          await new Promise((resolve) => setTimeout(resolve, 5));
          running -= 1;
          return null;
        },
      );
      const result = await advanceLaunchFilms({
        msRemaining: () => 275_000,
        shouldContinue: () => true,
      });
      expect(result).toEqual({ advanced: 12, busy: 0, failed: 0 });
      expect(new Set(directed()).size).toBe(12);
      expect(most).toBe(4);
      // The pass's deadline less its margin, for the last film as for the first.
      for (const left of deadlines) expect(left).toBeGreaterThan(260_000);
      const query = launchMocks.jobFindMany.mock.calls.find(
        ([call]) =>
          (call as { where: { status: { in?: string[] } } }).where.status.in,
      )![0] as { take?: number };
      expect(query.take).toBeUndefined();
    });

    it("takes only films that need the director, the one left alone longest first", async () => {
      await untilMusic();
      films(5);
      const now = Date.now();
      checkpoints(
        (index) =>
          [
            { status: "ready" as const },
            { status: "directing" as const, advancedAt: now - 10_000 },
            { status: "failed" as const, failure: "cap" },
            { status: "rendering" as const, advancedAt: now - 90_000 },
            { status: "directing" as const, advancedAt: now - 30_000 },
          ][index]!,
      );
      launchMocks.acquireLock.mockClear();
      launchMocks.advanceLaunchFilm.mockReset().mockResolvedValue(null);
      const result = await advanceLaunchFilms({
        msRemaining: () => 275_000,
        shouldContinue: () => true,
      });
      expect(result.advanced).toBe(3);
      expect(directed()).toEqual(["film-3", "film-4", "film-1"]);
    });

    it("starts no film when the pass has too little time left, and leaves it for the next pass", async () => {
      await untilMusic();
      films(3);
      checkpoints(() => ({ status: "directing" }));
      launchMocks.advanceLaunchFilm.mockReset();
      const result = await advanceLaunchFilms({
        msRemaining: () => 40_000,
        shouldContinue: () => true,
      });
      expect(result).toEqual({ advanced: 0, busy: 0, failed: 0 });
      expect(launchMocks.advanceLaunchFilm).not.toHaveBeenCalled();
    });

    it("does nothing at all when launch films are switched off", async () => {
      await untilMusic();
      films(3);
      launchMocks.jobFindMany.mockClear();
      launchMocks.blobGet.mockClear();
      getEnvMock.mockReturnValue({
        FAL_KEY: "k",
        IMAGE_STUDIO_BLOB_READ_WRITE_TOKEN: "studio-private-store-token",
        CMO_LAUNCH_FILM: "off",
        CMO_LAUNCH_FILM_MAX_USD: 5,
      });
      expect(
        await advanceLaunchFilms({
          msRemaining: () => 275_000,
          shouldContinue: () => true,
        }),
      ).toEqual({ advanced: 0, busy: 0, failed: 0 });
      expect(launchMocks.jobFindMany).not.toHaveBeenCalled();
      expect(launchMocks.blobGet).not.toHaveBeenCalled();
    });

    it("logs a film that no director run reached in time", async () => {
      const logged = expectCoreLog(
        "warn",
        "A weekly commercial is not a launch film",
      );
      await untilMusic();
      checkpoint({ status: "directing" });
      launchMocks.advanceLaunchFilm.mockResolvedValueOnce({
        status: "failed",
        failure: LAUNCH_NEVER_REACHED,
        scenes: [],
        rendered: [],
      });
      await advanceLaunchFilmJob("job-1", Date.now() + 60_000);
      expect(logged[0]?.why).toBe(LAUNCH_NEVER_REACHED);
    });

    it("takes over a film whose run went silent for a minute, and renews its own lock while it runs", async () => {
      await untilMusic();
      checkpoint({ status: "directing" });
      launchMocks.acquireLock.mockClear();
      launchMocks.renewLock.mockClear();
      vi.useFakeTimers();
      try {
        launchMocks.advanceLaunchFilm.mockImplementationOnce(async () => {
          await vi.advanceTimersByTimeAsync(31_000);
          return null;
        });
        expect(await advanceLaunchFilmJob("job-1", Date.now() + 60_000)).toBe(
          "advanced",
        );
        expect(launchMocks.acquireLock).toHaveBeenCalledWith(
          "launch-film:job-1",
          { staleAfterMs: 60_000 },
        );
        expect(launchMocks.renewLock).toHaveBeenCalledTimes(2);
        // Not renewed once the run is over.
        await vi.advanceTimersByTimeAsync(60_000);
        expect(launchMocks.renewLock).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("writes nothing to a film after its lock was taken over or its run ended", async () => {
      await untilMusic();
      checkpoint({ status: "directing" });
      const put = (store: LaunchStore) =>
        store.put("state.json", new Uint8Array([1]), "application/json");
      let kept: LaunchStore | undefined;
      vi.useFakeTimers();
      try {
        launchMocks.renewLock.mockResolvedValueOnce(false);
        launchMocks.advanceLaunchFilm.mockImplementationOnce(
          async (input: { store: LaunchStore }) => {
            kept = input.store;
            await put(input.store);
            await vi.advanceTimersByTimeAsync(16_000);
            await expect(put(input.store)).rejects.toThrow(
              "The film's lock was taken over",
            );
            throw new Error("stopped");
          },
        );
        expect(await advanceLaunchFilmJob("job-1", Date.now() + 60_000)).toBe(
          "busy",
        );
      } finally {
        vi.useRealTimers();
      }
      launchMocks.advanceLaunchFilm.mockImplementationOnce(
        async (input: { store: LaunchStore }) => {
          kept = input.store;
          return null;
        },
      );
      await advanceLaunchFilmJob("job-1", Date.now() + 60_000);
      await expect(put(kept!)).rejects.toThrow("The film's run ended");
    });

    /**
     * The job row as Postgres keeps it: a settings write lands only on the
     * settings it was computed from, and is computed again from the row
     * otherwise. Without it a stale write would pass for a merged one.
     */
    const strictSettings = async () => {
      const prisma = (await import("@/lib/db/prisma")).default;
      // Only the re-read of a refused settings write; nothing else finds the job.
      vi.mocked(prisma.projectImageJob.findFirst).mockImplementation(
        (async (args: { select?: object }) =>
          Object.keys(args.select ?? {}).join() === "settings"
            ? { settings: stored.settings }
            : null) as never,
      );
      const update = jobUpdateManyMock.getMockImplementation()!;
      jobUpdateManyMock.mockImplementation(async (args) =>
        args.where?.settings &&
        JSON.stringify(args.where.settings.equals) !==
          JSON.stringify(stored.settings)
          ? { count: 0 }
          : update(args),
      );
    };
    afterEach(async () => {
      const prisma = (await import("@/lib/db/prisma")).default;
      vi.mocked(prisma.projectImageJob.findFirst).mockImplementation(
        (async () => null) as never,
      );
    });

    /** Moves the clock on by `ms` from inside a step of the flow. */
    const skipAhead = () => {
      const real = Date.now;
      let skew = 0;
      const spy = vi.spyOn(Date, "now").mockImplementation(() => real() + skew);
      return {
        by: (ms: number) => {
          skew += ms;
        },
        restore: () => spy.mockRestore(),
      };
    };

    it("writes no launch script when preparation has used its invocation, and makes the ordinary commercial", async () => {
      const logged = expectCoreLog(
        "warn",
        "A weekly commercial is not a launch film",
      );
      const clock = skipAhead();
      try {
        filmMocks.renderCommercial.mockImplementationOnce(async () => {
          clock.by(180_000);
          return new Uint8Array([7]);
        });
        await createCommercialVideoJob(weekly);
      } finally {
        clock.restore();
      }
      expect(launchMocks.writeLaunchScript).not.toHaveBeenCalled();
      expect(film().launch).toBeUndefined();
      expect(submitToQueueMock).toHaveBeenCalledOnce();
      expect(logged[0]?.why).toBe(
        "Its preparation had too little time left to write the launch script",
      );
      expect(launchMocks.advanceLaunchFilm).not.toHaveBeenCalled();
    });

    it("gives the launch script only the time preparation has left", async () => {
      const clock = skipAhead();
      let budget: number | undefined;
      try {
        filmMocks.renderCommercial.mockImplementationOnce(async () => {
          clock.by(150_000);
          return new Uint8Array([7]);
        });
        const timeout = vi.spyOn(AbortSignal, "timeout");
        launchMocks.writeLaunchScript.mockImplementationOnce(async () => {
          budget = timeout.mock.calls.at(-1)?.[0];
          return plan;
        });
        await createCommercialVideoJob(weekly);
        timeout.mockRestore();
      } finally {
        clock.restore();
      }
      // 240 s for preparation, 150 s used, 20 s kept for saving and sending.
      expect(budget).toBeGreaterThan(60_000);
      expect(budget).toBeLessThanOrEqual(70_000);
      expect(film().launch).toBeDefined();
    });

    it("starts no director after preparation when the invocation has no time left for one", async () => {
      const clock = skipAhead();
      try {
        launchMocks.writeLaunchScript.mockImplementationOnce(async () => {
          clock.by(200_000);
          return plan;
        });
        await createCommercialVideoJob(weekly);
        await new Promise((resolve) => setTimeout(resolve, 20));
      } finally {
        clock.restore();
      }
      expect(film().launch).toBeDefined();
      expect(launchMocks.advanceLaunchFilm).not.toHaveBeenCalled();
    });

    it("defers a waiting commercial before its music is downloaded or its takes are read", async () => {
      const deliver = await untilMusic();
      checkpoint({ status: "rendering" });
      downloadMediaMock.mockClear();
      readAssetBytesMock.mockClear();
      await deliver();
      expect(stored.status).toBe("QUEUED");
      expect(downloadMediaMock).not.toHaveBeenCalled();
      expect(readAssetBytesMock).not.toHaveBeenCalled();
    });

    it("marks the cut as started under a renewed lease before it cuts", async () => {
      const deliver = await untilMusic();
      let seen: unknown;
      launchMocks.assembleLaunchFilm.mockImplementationOnce(async () => {
        seen = (stored.settings as { launchFilm?: unknown }).launchFilm;
        return new Uint8Array([8, 8]);
      });
      await deliver();
      expect(seen).toEqual({ cutStartedAt: expect.any(Number) });
      const mark = jobUpdateManyMock.mock.calls.find(
        ([args]) =>
          args.data?.settings?.launchFilm?.cutStartedAt !== undefined &&
          args.data.settings.launchFilm.delivered === undefined,
      )![0];
      expect(mark.where.settleLeaseOwner).toEqual(expect.any(String));
      expect(mark.data.settleLeaseAt).toBeInstanceOf(Date);
    });

    it("never cuts a second time after a cut that died: the next settlement makes the ordinary edit", async () => {
      const logged = expectCoreLog(
        "warn",
        "A weekly commercial is not a launch film",
      );
      const deliver = await untilMusic();
      // What a cut that took its invocation down leaves: started, no outcome.
      stored.settings = {
        ...(stored.settings as object),
        launchFilm: { cutStartedAt: Date.now() - 200_000 },
      };
      await deliver();
      expect(launchMocks.assembleLaunchFilm).not.toHaveBeenCalled();
      expect(filmMocks.renderCommercial).toHaveBeenCalledTimes(2);
      expect(stored).toMatchObject({
        status: "SUCCEEDED",
        settings: {
          launchFilm: { cutStartedAt: expect.any(Number), delivered: false },
        },
      });
      expect(logged[0]?.why).toBe("An earlier cut of the film did not finish");
    });

    it("leaves the ordinary edit to the next settlement when the cut failed late, so both never share one lease", async () => {
      expectCoreLog("warn", "A weekly commercial is not a launch film");
      const deliver = await untilMusic();
      await strictSettings();
      const clock = skipAhead();
      try {
        launchMocks.assembleLaunchFilm.mockImplementationOnce(async () => {
          clock.by(59_000);
          throw new Error("ffmpeg timed out");
        });
        await deliver();
      } finally {
        clock.restore();
      }
      // Nothing delivered and no ordinary edit yet: only preparation's preview.
      expect(filmMocks.renderCommercial).toHaveBeenCalledOnce();
      expect(assetCreateMock).not.toHaveBeenCalled();
      expect(stored).toMatchObject({
        status: "QUEUED",
        settleLeaseOwner: null,
        settings: {
          launchFilm: { delivered: false },
          refusedMedia: { requestId: "fal-1" },
        },
      });
      await deliver();
      expect(launchMocks.assembleLaunchFilm).toHaveBeenCalledOnce();
      expect(filmMocks.renderCommercial).toHaveBeenCalledTimes(2);
      expect(stored.status).toBe("SUCCEEDED");
    });

    it("stops without failing the commercial when another settlement took the lease before the cut", async () => {
      const deliver = await untilMusic();
      const update = jobUpdateManyMock.getMockImplementation()!;
      jobUpdateManyMock.mockImplementation(async (args) =>
        args.data?.settings?.launchFilm?.cutStartedAt !== undefined
          ? { count: 0 }
          : update(args),
      );
      await deliver();
      expect(launchMocks.assembleLaunchFilm).not.toHaveBeenCalled();
      expect(filmMocks.renderCommercial).toHaveBeenCalledOnce();
      expect(stored.status).toBe("QUEUED");
    });

    describe("the review of the stored film", () => {
      const reviewed = async () => {
        launchMocks.reviewRenderedShortVideo.mockReset().mockResolvedValue({
          verdict: "pass",
          findings: [],
        });
        const settings = stored.settings as Record<string, unknown>;
        await commercialReviewBlocker(
          filmSchema.parse(settings.film),
          new Uint8Array([1]),
          { launchDelivered: readLaunchOutcome(settings).delivered === true },
        );
        return launchMocks.reviewRenderedShortVideo.mock.calls[0]![0] as {
          voiceover: string;
          beatSummary: string;
        };
      };

      it("is a launch film's review after the launch film was delivered", async () => {
        const deliver = await untilMusic();
        await strictSettings();
        await deliver();
        expect(stored.status).toBe("SUCCEEDED");
        const asked = await reviewed();
        expect(asked.voiceover).toBe(
          "Coffee travels. From bean to cup. Then the order changed. Your cup is still empty. What if it was roasted for you? Roasted when you order.",
        );
        expect(asked.beatSummary).toContain(
          "no subtitles or captions, by design",
        );
      });

      it("is the ordinary review after the commercial fell back to the ordinary edit", async () => {
        expectCoreLog("warn", "A weekly commercial is not a launch film");
        const deliver = await untilMusic();
        await strictSettings();
        checkpoint({ status: "failed", failure: "cap" });
        await deliver();
        expect(stored.status).toBe("SUCCEEDED");
        const asked = await reviewed();
        expect(asked.voiceover).not.toContain("Coffee travels.");
        expect(asked.beatSummary).not.toContain("by design");
      });
    });

    it("removes the film's stored parts once the commercial is delivered", async () => {
      const deliver = await untilMusic();
      await deliver();
      await vi.waitFor(() =>
        expect(
          (stored.settings as { launchFilm: { cleanedAt?: number } }).launchFilm
            .cleanedAt,
        ).toEqual(expect.any(Number)),
      );
      const removed = launchMocks.blobDel.mock.calls.map((call) => call[0]);
      expect(removed).toHaveLength(23);
      expect(removed.at(-1)).toBe(
        "projects/project-1/image-studio/job-1-launch/state.json",
      );
      // The outcome the review reads is kept beside the mark.
      expect(stored.settings).toMatchObject({
        launchFilm: { delivered: true, scenes: 20 },
      });
    });

    it("sweeps the stored parts of commercials that ended without a delivery", async () => {
      await untilMusic();
      stored.status = "FAILED";
      launchMocks.blobDel.mockClear();
      launchMocks.jobFindMany.mockImplementation(async (query: unknown) =>
        (query as { where: { status: { notIn?: string[] } } }).where.status
          .notIn
          ? [{ id: "job-1", projectId: "project-1" }]
          : [],
      );
      await advanceLaunchFilms({
        msRemaining: () => 275_000,
        shouldContinue: () => true,
      });
      expect(launchMocks.blobDel).toHaveBeenCalledTimes(23);
      expect(stored.settings).toMatchObject({
        launchFilm: { cleanedAt: expect.any(Number) },
      });
      const sweep = launchMocks.jobFindMany.mock.calls.at(-1)![0] as {
        where: { AND: { settings: { path: string[] } } };
      };
      expect(sweep.where.AND.settings.path).toEqual([
        "launchFilm",
        "cleanedAt",
      ]);
    });
  });
});
