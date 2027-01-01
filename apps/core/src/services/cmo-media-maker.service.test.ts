import { createHash } from "node:crypto";

import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  jobFindMany,
  jobCount,
  postFindUnique,
  postFindMany,
  postUpdateMany,
  connectionFindMany,
  fileUpdateMany,
  createImageJob,
  createCreativeHarnessJob,
  readPieceHarnessOutcome,
  createVideoJob,
  createTalkingVideoJob,
  createShortVideoJob,
  ensureDriveFile,
  updateSocialPost,
  scheduleSocialPost,
  brandPictures,
  brandVideos,
  jobs,
  checkStyledPicture,
  brandLogo,
  styleTraits,
  picks,
  pickBest,
  requestVideoShape,
  readAssetBytesMock,
  queryRaw,
} = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  requestVideoShape: vi.fn(async () => true),
  readAssetBytesMock: vi.fn<(pathname: string) => Promise<Uint8Array>>(),
  jobFindMany: vi.fn(),
  jobCount: vi.fn(),
  postFindUnique: vi.fn(),
  postFindMany: vi.fn(async (): Promise<unknown[]> => []),
  postUpdateMany: vi.fn(),
  connectionFindMany: vi.fn(
    async (): Promise<{ id: string; provider: string }[]> => [],
  ),
  fileUpdateMany: vi.fn(),
  createImageJob: vi.fn(),
  createCreativeHarnessJob: vi.fn(),
  readPieceHarnessOutcome: vi.fn(async (): Promise<unknown> => null),
  createVideoJob: vi.fn(),
  createTalkingVideoJob: vi.fn(),
  createShortVideoJob: vi.fn(),
  ensureDriveFile: vi.fn(),
  updateSocialPost: vi.fn(),
  scheduleSocialPost: vi.fn(),
  brandPictures: vi.fn(),
  brandVideos: vi.fn(async (): Promise<CmoBrandVideo[]> => []),
  jobs: {
    findUnique: vi.fn(),
    create: vi.fn(
      async (_args?: {
        data: {
          idempotencyKey: string;
          status: string;
          prompt: string;
          error?: string | null;
        };
      }) => ({ id: "failed-job" }),
    ),
    updateMany: vi.fn(),
    update: vi.fn(),
  },
  checkStyledPicture: vi.fn(),
  brandLogo: vi.fn(
    async (): Promise<{
      logo: Uint8Array | null;
      dark: Uint8Array | null;
      fileId: string | null;
    }> => ({ logo: null, dark: null, fileId: null }),
  ),
  styleTraits: vi.fn(async (): Promise<Record<string, string> | null> => null),
  picks: {
    findMany: vi.fn(async (): Promise<unknown[]> => []),
    createMany: vi.fn(),
    findUnique: vi.fn(),
    updateMany: vi.fn(),
  },
  pickBest: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $queryRaw: queryRaw,
    project: { findUnique: async () => null },
    projectImageJob: { findMany: jobFindMany, count: jobCount, ...jobs },
    projectImageAsset: {
      findUniqueOrThrow: async () => ({
        blobPathname: "studio/photo.png",
        contentType: "image/png",
      }),
      findUnique: async () => ({
        blobPathname: "studio/asset-1.png",
        contentType: "image/png",
      }),
    },
    socialPost: {
      findUnique: postFindUnique,
      findMany: postFindMany,
      updateMany: postUpdateMany,
    },
    projectSocialConnection: { findMany: connectionFindMany },
    marketingStrategyFile: { updateMany: fileUpdateMany },
    cmoPicturePick: picks,
  },
}));
vi.mock("@/services/cmo-picture-style.service", () => ({
  cmoPictureStyle: async () => ({ text: "Flat brand look.", costUsd: 0 }),
  referenceComposition: async () => ({
    text: "Headline band on top.",
    costUsd: 0,
  }),
}));
vi.mock("@/lib/reference-library/layout", () => ({
  layoutBlockMap: async (bytes: Uint8Array) => Buffer.from(bytes),
  pickBestPicture: pickBest,
}));
vi.mock("@/lib/image-studio/catalog", () => ({
  imageModel: (id?: string) => ({
    id: id ?? "image-model",
    outputFormats: ["jpeg", "png"],
  }),
}));
vi.mock("@/lib/image-studio/fal-catalog-refresh", () => ({
  ensureImageCatalogFresh: vi.fn(),
}));
vi.mock("@/services/image-studio-jobs.service", () => ({
  CMO_MONTH_JOB_KEY_PREFIX: "cmo-media",
  CREATIVE_HARNESS_LAMBDA_BUDGET_MS: 240_000,
  CREATIVE_HARNESS_SYNC_LAMBDA_BUDGET_MS: 680_000,
  createCreativeHarnessJob,
  createShortVideoHarnessJob: createShortVideoJob,
  readPieceHarnessOutcome,
  createImageJob,
  createVideoJob,
  createTalkingVideoJob,
  createShortVideoJob,
  requestVideoShape,
  NOT_A_VIDEO_SHAPE_JOB: {
    NOT: { idempotencyKey: { startsWith: "video-shape:" } },
  },
  videoShapeJobKey: (sourceJobId: string, shape: string) =>
    `video-shape:${sourceJobId}:${shape}`,
  downloadStudioFileReference: vi.fn(async () => ({
    bytes: await (await import("sharp"))
      .default({
        create: { width: 390, height: 844, channels: 3, background: "#0f0" },
      })
      .png()
      .toBuffer(),
  })),
  DEFAULT_SETTINGS: {
    aspectRatio: "1:1",
    resolution: "1K",
    outputFormat: "png",
    seed: null,
  },
}));
vi.mock("@/services/image-studio-drive.service", () => ({
  ensureStudioAssetDriveFile: ensureDriveFile,
  ownerDrivePathname: ({ name }: { name: string }) => "drive/" + name,
  studioFileSuffix: (id: string) => id.slice(-8),
}));
vi.mock("@/services/social-posts.service", () => ({
  botSocialPostUpdateProblems: vi.fn(async () => []),
  updateSocialPost,
  scheduleSocialPost,
}));
const hasOwnerPresenter = vi.hoisted(() => vi.fn(async () => false));
vi.mock("@/services/cmo-presenter.service", () => ({
  hasConsentedCmoPresenter: hasOwnerPresenter,
  talkingVideoPresenter: async ({ presenter }: { presenter: string }) =>
    presenter === "owner"
      ? {
          kind: "file" as const,
          fileId: "selfie-file-1",
          consentAt: new Date("2026-11-18T08:06:45Z"),
          actor: {
            kind: "soko_bot" as const,
            userId: "user-1",
            organizationId: "org-1",
          },
        }
      : {
          kind: "stock" as const,
          id: presenter || "maya",
        },
}));
vi.mock("@/services/cmo-brand-media.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/cmo-brand-media.service")
  >()),
  listCmoBrandPictures: brandPictures,
  listCmoBrandVideos: brandVideos,
  readCmoBrandLogo: brandLogo,
}));
vi.mock("@/services/cuso-project-files.service", () => ({
  cusoDrive: async () => ({
    workspaceId: "ws-1",
    organizationId: "org-1",
    userId: "runner-1",
    projectId: "project-1",
  }),
  saveCusoProjectFile: vi.fn(async () => true),
}));
vi.mock("@/services/reference-library.service", () => ({
  referenceLibraryAvailable: () => true,
  readStyleTraits: styleTraits,
  readReferenceImage: vi.fn(async () => ({
    bytes: Buffer.from("reference"),
    contentType: "image/jpeg",
    description: "an old poster",
  })),
}));
vi.mock("@/lib/reference-library/style-check", () => ({
  checkStyledPicture,
}));
vi.mock("@/services/image-studio-assets.service", () => ({
  readAssetBytes: async (pathname: string) => {
    const custom = await readAssetBytesMock(pathname);
    if (custom) return custom;
    return (await import("sharp"))
      .default({
        create: { width: 100, height: 125, channels: 3, background: "#fff" },
      })
      .png()
      .toBuffer();
  },
}));
vi.mock("@/services/soko-bot-billing.service", () => ({
  recordSokoBotCheckUsage: vi.fn(),
}));
vi.mock("@/services/cmo-brand-visual.service", () => ({
  brandLookFromDesignMd: () => ({ colors: [], fonts: [], siteName: null }),
  cmoBrandVisual: async () => null,
  designMdDescription: () => null,
  designMdIsDarkSurface: () => false,
}));
vi.mock("@vercel/blob", () => ({
  head: async (pathname: string) => ({ url: `https://blob/${pathname}` }),
}));

import {
  HELD_FOR_REVIEW_MESSAGE,
  heldForHumanReview,
  requireNotHeldForReview,
} from "@/helpers/cmo-post-plan";
import { coreEvlogMiddleware } from "@/lib/evlog";
import { enterShortVideoRun } from "@/lib/heavy-work";
import { VIDEO_REVIEW_FAILED } from "@/lib/image-studio/talking-video";
import {
  type CmoBrandVideo,
  cmoBrandVideoStills,
} from "@/services/cmo-brand-media.service";
import * as feedImages from "@/services/cmo-feed-images.service";
import { recordSokoBotCheckUsage } from "@/services/soko-bot-billing.service";
import {
  coreLogEvents,
  expectCoreLog,
  expectCoreLogWhys,
} from "@/test/core-log";
import {
  advanceCmoMedia,
  brandBrainFacts,
  buildCmoHarnessBrand,
  buildCmoHarnessNamedReferences,
  CMO_ATTACH_FAILED,
  CMO_STYLE_REJECTED,
  type CmoMediaJob,
  type CmoMediaPiece,
  cmoAllowedKinds,
  cmoFailedVisuals,
  cmoImagePrompt,
  cmoInfographicCap,
  cmoLayoutPrompt,
  cmoMakesVariedMonth,
  cmoMediaState,
  cmoNeighbourlyKind,
  cmoPassedLogo,
  cmoPickModel,
  cmoPictureOutdated,
  cmoPictureStyleProblem,
  cmoPieceHarnessModeOf,
  cmoPieceIsTalking,
  cmoPieceSlides,
  cmoRetryFeedback,
  cmoReviewStamp,
  cmoSceneVisualProblem,
  cmoShortPictures,
  cmoShotForPiece,
  cmoSlotAction,
  cmoSoonestFirst,
  cmoStyleHeadline,
  cmoStyleInks,
  cmoStylePrompt,
  cmoVideoSitePages,
  cmoVisualKey,
  cmoVisualLookWords,
  cmoWritesSceneVisuals,
  finishCmoChatPicture,
  isCmoCreativeHarnessPiece,
  isCmoMediaJobLive,
  isCmoPieceHarnessEligible,
  isCmoShortVideoHarnessEligible,
  isCmoTextPieceHarnessEligible,
  listCmoMediaJobs,
  loadStyleBrand,
  logoForPicture,
  PLACED_SCREEN_NOTE,
  REFERENCE_STYLE_MODELS,
  sanitizeCmoSceneVisual,
  selectCmoCreativeHarnessPieceIds,
  unscheduleHeldVideo,
  videoHumanReview,
  withStyleRetryFeedback,
} from "./cmo-media-maker.service";

describe("videoHumanReview", () => {
  const now = new Date("2026-12-22T00:00:00.000Z");
  const approved = {
    status: "approved" as const,
    reviewerName: "Alexa",
    reviewedAt: now.toISOString(),
  };

  it("holds a video that no cut passed for a person, with the findings", () => {
    const review = videoHumanReview(
      { reviewFindings: ["[gemini video p0 @9.4s visual_glitch] Frozen"] },
      approved,
      now,
    );
    expect(review).toEqual({
      status: "flagged",
      reviewerName: "Studio review",
      reviewedAt: now.toISOString(),
      findings: ["[gemini video p0 @9.4s visual_glitch] Frozen"],
    });
    expect(heldForHumanReview({ title: "Reel", humanReview: review })).toBe(
      true,
    );
  });

  it("keeps where a remade post stood when its new video is flagged", () => {
    const review = videoHumanReview(
      { reviewFindings: ["Frozen"] },
      {
        status: "regenerating",
        reviewerName: "Alexa",
        reviewedAt: now.toISOString(),
        previousStatus: "NEEDS_APPROVAL",
      },
      now,
    );
    expect(review).toMatchObject({
      status: "flagged",
      previousStatus: "NEEDS_APPROVAL",
    });
  });

  it("clears an older hold once a video passed, and keeps any other review", () => {
    const held = videoHumanReview({ reviewFindings: ["Frozen"] }, null, now);
    expect(videoHumanReview({}, held, now)).toBeNull();
    expect(videoHumanReview({}, approved, now)).toBe(approved);
    expect(heldForHumanReview({ humanReview: approved })).toBe(false);
    expect(heldForHumanReview(null)).toBe(false);
  });

  it("keeps a remake Alexa asked for waiting for her even when the new video passed", () => {
    const asked = {
      status: "regenerating" as const,
      reviewerName: "Alexa",
      reviewedAt: now.toISOString(),
      requestedTarget: "visual" as const,
    };
    expect(heldForHumanReview({ humanReview: asked })).toBe(true);
    expect(videoHumanReview({}, asked, now)).toEqual(asked);
    expect(
      videoHumanReview({}, { ...asked, findings: ["Frozen"] }, now),
    ).toEqual(asked);
  });

  it("keeps a video held while only its words are made again, and refuses to send it", () => {
    const regenerating = {
      humanReview: {
        status: "regenerating" as const,
        reviewerName: "Alexa",
        reviewedAt: now.toISOString(),
        requestedTarget: "copy" as const,
        findings: ["Frozen"],
      },
    };
    expect(heldForHumanReview(regenerating)).toBe(true);
    expect(() => requireNotHeldForReview({ planning: regenerating })).toThrow(
      HELD_FOR_REVIEW_MESSAGE,
    );
    expect(() =>
      requireNotHeldForReview({ planning: { humanReview: approved } }),
    ).not.toThrow();
  });

  it("puts a scheduled post back to a draft when its new video is held", async () => {
    postUpdateMany.mockResolvedValueOnce({ count: 1 });
    await unscheduleHeldVideo({ id: "post-1", revision: 4 });
    expect(postUpdateMany).toHaveBeenCalledWith({
      where: { id: "post-1", revision: 4, status: "SCHEDULED" },
      data: expect.objectContaining({
        status: "DRAFT",
        revision: { increment: 1 },
      }),
    });
  });
});

function piece(patch: Partial<CmoMediaPiece> = {}): CmoMediaPiece {
  return {
    id: "post-1",
    channel: "x",
    format: "image",
    status: "draft",
    title: "Book.io's 130,000 NFT books",
    visual: "A reader holding a phone with a Book.io NFT cover",
    socialPostId: "post-1",
    media: [],
    ...patch,
  };
}

function carouselRow(piece: CmoMediaPiece, version = "version-1") {
  return {
    id: piece.socialPostId,
    provider: piece.channel,
    marketingStrategyId: version,
    text: piece.draft ?? piece.title,
    revision: 1,
    status: "DRAFT",
    scheduledAt: null,
    planning: { ...piece },
    media: piece.media.map((pathname) => ({
      pathname,
      fileUrl: `https://blob/${pathname}`,
      name: "cover.png",
      mimeType: "image/png",
      kind: "image",
      size: 20,
    })),
  };
}

function mockCarousel(
  piece: CmoMediaPiece,
  version = "version-1",
  text?: string,
  planning = {},
) {
  const row = carouselRow(piece, version);
  const prior = updateSocialPost.mock.calls.length;
  postFindUnique.mockImplementation(async () => ({
    ...row,
    planning: { ...row.planning, ...planning },
    text: text ?? row.text,
    media:
      updateSocialPost.mock.calls.length > prior
        ? (updateSocialPost.mock.calls.at(-1)?.[0]?.media ?? row.media)
        : row.media,
  }));
}

function job(patch: Partial<CmoMediaJob>): CmoMediaJob {
  return {
    id: "job-1",
    pieceId: "post-1",
    slot: 0,
    step: "image",
    visualKey: cmoVisualKey(piece()),
    status: "SUCCEEDED",
    assetId: "asset-1",
    prompt: "prompt",
    rejected: false,
    attempt: "1",
    createdAt: new Date(0),
    ...patch,
  };
}

describe("cmoShotForPiece", () => {
  const pictures = [
    {
      fileId: "home",
      alt: "Home page screenshot",
      phoneFileId: "home-phone",
      wideFileIds: ["home", "home-hero", "home-pricing"],
    },
    { fileId: "photo", alt: "red sneaker" },
  ];

  it("shows a page on a phone in a tall short, reel or story", () => {
    for (const patch of [
      { channel: "tiktok", format: "short" },
      { channel: "instagram", format: "story" },
      { channel: "instagram", format: "reel" },
    ])
      expect(cmoShotForPiece(piece(patch), "home", pictures)).toBe(
        "home-phone",
      );
  });

  it("shows the desktop page or one of its sections in a feed picture, another per piece", () => {
    const shots = new Set(
      ["a", "b", "c", "d", "e", "f"].map((id) =>
        cmoShotForPiece(
          piece({ id, channel: "linkedin", format: "image" }),
          "home",
          pictures,
        ),
      ),
    );
    expect(shots.size).toBeGreaterThan(1);
    for (const shot of shots)
      expect(["home", "home-hero", "home-pricing"]).toContain(shot);
  });

  it("keeps a picture that is not a page shot, and a page without a twin", () => {
    expect(cmoShotForPiece(piece({ format: "short" }), "photo", pictures)).toBe(
      "photo",
    );
    expect(
      cmoShotForPiece(piece({ format: "short" }), "phone-only", [
        { fileId: "phone-only", alt: "Home on a phone page screenshot" },
      ]),
    ).toBe("phone-only");
  });
});

describe("cmoSoonestFirst", () => {
  it("orders pieces by when they post and keeps undated ones last", () => {
    const at = (id: string, date?: string, time?: string) => ({
      id,
      date,
      time,
    });
    expect(
      cmoSoonestFirst([
        at("undated"),
        at("25th", "2026-12-25", "07:16"),
        at("19th-late", "2026-12-19", "21:00"),
        at("19th-no-time", "2026-12-19"),
        at("19th-early", "2026-12-19", "07:22"),
      ]).map(({ id }) => id),
    ).toEqual(["19th-early", "19th-late", "19th-no-time", "25th", "undated"]);
  });
});

describe("cmoSlotAction", () => {
  it("starts a picture, waits for it, attaches it, and gives up after two failures", () => {
    expect(cmoSlotAction(piece(), [])).toEqual({
      kind: "start",
      step: "image",
      attempt: 1,
      sourceAssetId: null,
    });
    expect(
      cmoSlotAction(piece(), [job({ status: "QUEUED", assetId: null })]),
    ).toEqual({ kind: "wait" });
    expect(cmoSlotAction(piece(), [job({})])).toEqual({
      kind: "attach",
      job: job({}),
    });
    const failed = job({ status: "FAILED", assetId: null });
    expect(cmoSlotAction(piece(), [failed])).toMatchObject({
      kind: "start",
      attempt: 2,
    });
    expect(cmoSlotAction(piece(), [failed, failed])).toEqual({
      kind: "failed",
    });
  });

  it("makes a video by animating a still made first", () => {
    const short = piece({ channel: "youtube", format: "short" });
    expect(cmoSlotAction(short, [])).toMatchObject({
      kind: "start",
      step: "still",
    });
    const still = job({ step: "still", assetId: "still-asset" });
    expect(cmoSlotAction(short, [still])).toEqual({
      kind: "start",
      step: "video",
      attempt: 1,
      sourceAssetId: "still-asset",
    });
    const video = job({ id: "job-2", step: "video", assetId: "video-asset" });
    expect(cmoSlotAction(short, [still, video])).toEqual({
      kind: "attach",
      job: video,
    });
  });

  it.each(["talking", "short", "video"] as const)(
    "stops after a rejected %s master, while a transient failure still retries",
    (step) => {
      const video = piece({
        channel: "instagram",
        format: step === "talking" ? "talking_video" : "reel",
        shortFormat: step === "short" ? "voiceover" : undefined,
        script: "Follow your order from pickup to delivery.",
      });
      const still = job({ step: "still" });
      const failed = job({ step, status: "FAILED", assetId: null });
      expect(cmoSlotAction(video, [still, failed])).toMatchObject({
        kind: "start",
        step,
        attempt: 2,
      });
      expect(
        cmoSlotAction(video, [still, { ...failed, rejected: true }]),
      ).toEqual({ kind: "failed", reason: "video_review" });
    },
  );
});

describe("a cmo-v20 short video piece", () => {
  const short = (patch: Partial<CmoMediaPiece> = {}) =>
    piece({
      channel: "tiktok",
      format: "video",
      visual: "A developer's desk at night, warm lamp light.",
      shortFormat: "site_tour",
      script:
        "This is Entry. Paste your GitHub and it drafts one page from what is public. Try it free.",
      hookLine: "One page from your GitHub",
      ...patch,
    });

  it("skips the unused still on a site tour and reuses a completed edit", () => {
    expect(cmoSlotAction(short(), [])).toEqual({
      kind: "start",
      step: "short",
      attempt: 1,
      sourceAssetId: null,
    });
    const made = job({ step: "short", assetId: "tour" });
    expect(cmoSlotAction(short(), [made])).toEqual({
      kind: "attach",
      job: made,
    });
  });

  it("cuts a voiceover from its script and preserves earlier short attempts", () => {
    const story = short({ shortFormat: "voiceover", visual: undefined });
    expect(cmoMediaState(story, [])).toBe("making");
    expect(cmoMediaState({ ...story, script: undefined }, [])).toBe(
      "no_visual",
    );
    const old = job({ step: "still", status: "RUNNING", assetId: null });
    const start = {
      kind: "start",
      step: "short",
      attempt: 1,
      sourceAssetId: null,
    };
    expect(cmoSlotAction(story, [])).toEqual(start);
    expect(cmoSlotAction(story, [old])).toEqual(start);
    const live = job({ step: "short", status: "RUNNING", assetId: null });
    expect(cmoSlotAction(story, [old, live])).toEqual({ kind: "wait" });
    const failed = job({ step: "short", status: "FAILED", assetId: null });
    expect(cmoSlotAction(story, [failed])).toEqual({ ...start, attempt: 2 });
    expect(cmoSlotAction(story, [failed, failed])).toEqual({ kind: "failed" });
    const made = job({ step: "short", assetId: "video-asset" });
    expect(cmoSlotAction(story, [old, made])).toEqual({
      kind: "attach",
      job: made,
    });
  });

  it("cuts a slideshow from a still of its scene, not an animation", () => {
    const story = short({ shortFormat: "slideshow" });
    expect(cmoSlotAction(story, [])).toMatchObject({ step: "still" });
    const still = job({ step: "still", assetId: "still-asset" });
    expect(cmoSlotAction(story, [still])).toEqual({
      kind: "start",
      step: "short",
      attempt: 1,
      sourceAssetId: "still-asset",
    });
    const made = job({ id: "job-2", step: "short", assetId: "video-asset" });
    expect(cmoSlotAction(story, [still, made])).toEqual({
      kind: "attach",
      job: made,
    });
  });

  it("still animates a short of a version before cmo-v20", () => {
    const still = job({ step: "still", assetId: "still-asset" });
    expect(
      cmoSlotAction(short({ shortFormat: undefined, script: undefined }), [
        still,
      ]),
    ).toMatchObject({ step: "video" });
  });

  it("starts over when its kind, script, hook line, spoken language or scene changes", () => {
    const before = cmoVisualKey(short());
    expect(cmoVisualKey(short({ languageCode: "en" }))).toBe(before);
    for (const patch of [
      { shortFormat: "voiceover" as const },
      { script: `${short().script} Now.` },
      { hookLine: "Another line" },
      { languageCode: "es" },
      { visual: "Another scene." },
    ])
      expect(cmoVisualKey(short(patch))).not.toBe(before);
  });

  it("shows the site's section crops and photos as they are, never a whole page", () => {
    const pictures = [
      { fileId: "home", alt: "Home page screenshot", kind: "page" as const },
      { fileId: "hero", alt: "Hero, Home page", kind: "section" as const },
      { fileId: "team", alt: "team at work", kind: "photo" as const },
      { fileId: "desk", alt: "desk", kind: "photo" as const },
      { fileId: "cup", alt: "cup", kind: "photo" as const },
    ];
    const chosen = cmoShortPictures({ id: "p1" }, pictures);
    expect(chosen).toHaveLength(3);
    expect(chosen).not.toContain("home");
    expect(new Set(chosen).size).toBe(3);
  });

  it("honors explicit visualFileIds on shorts without padding with random brand pictures", () => {
    const pictures = [
      { fileId: "home", alt: "Home page screenshot", kind: "page" as const },
      {
        fileId: "studio",
        alt: "Product shot, Product page: Studio",
        kind: "section" as const,
      },
      {
        fileId: "pricing",
        alt: "Pricing cards, Pricing page",
        kind: "section" as const,
      },
      { fileId: "ceo", alt: "Patrick Tobler, CEO", kind: "photo" as const },
    ];
    expect(
      cmoShortPictures(
        { id: "p1", visualFileIds: ["home", "studio"] },
        pictures,
      ),
    ).toEqual(["studio"]);
  });

  it("uses the spoken evidence in story order across piece IDs, without unrelated padding", () => {
    const pictures = [
      { fileId: "logo", alt: "Partner logos", kind: "photo" as const },
      { fileId: "order", alt: "Paid orders", kind: "photo" as const },
      { fileId: "blog", alt: "Blog thumbnail", kind: "photo" as const },
      { fileId: "file", alt: "Metadata editor", kind: "section" as const },
      { fileId: "desk", alt: "Desk lamp", kind: "photo" as const },
    ];
    const script =
      "A file is missing. Open the metadata editor. Check paid orders.";
    for (const id of ["one", "two"]) {
      expect(cmoShortPictures(short({ id, script }), pictures)).toEqual([
        "file",
        "order",
      ]);
    }
    expect(
      cmoShortPictures(short({ script, visualFileIds: ["order"] }), pictures),
    ).toEqual(["order"]);
    expect(
      cmoShortPictures(short({ script, visualFileIds: [] }), pictures),
    ).toEqual([]);
  });

  it("offers a short the still of a site video its script talks about", () => {
    const video = (
      fileId: string,
      title: string,
      posterFileId: string | null,
    ): CmoBrandVideo => ({
      fileId,
      name: `${fileId}.mp4`,
      title,
      pageUrl: "https://acme.io/",
      contentType: "video/mp4",
      durationSec: 20,
      width: 1280,
      height: 720,
      posterFileId,
      frameFileId: null,
    });
    const stills = cmoBrandVideoStills([
      video("v-editor", "Metadata editor walkthrough", "still-editor"),
      // A video without a still has nothing a short can show.
      video("v-bare", "Checkout flow", null),
    ]);
    expect(stills).toEqual([
      {
        fileId: "still-editor",
        alt: "Metadata editor walkthrough",
        kind: "video",
      },
    ]);
    const pictures = [
      { fileId: "home", alt: "Home page screenshot", kind: "page" as const },
      { fileId: "desk", alt: "Desk lamp", kind: "photo" as const },
      ...stills,
    ];
    expect(
      cmoShortPictures(
        short({ script: "Open the metadata editor walkthrough." }),
        pictures,
      ),
    ).toEqual(["still-editor"]);
  });

  it("names two videos' stills and every video to the harness, and none twice", () => {
    const video = (index: number, poster: boolean): CmoBrandVideo => ({
      fileId: `v${index}`,
      name: `0${index}-clip.${index === 2 ? "webm" : "mp4"}`,
      title: `Clip ${index}`,
      pageUrl: "https://acme.io/",
      contentType: "video/mp4",
      durationSec: null,
      width: null,
      height: null,
      posterFileId: poster ? `p${index}` : null,
      frameFileId: `f${index}`,
    });
    const videos = [
      video(1, false),
      video(2, true),
      video(3, true),
      video(4, true),
    ];
    expect(
      buildCmoHarnessNamedReferences({
        brandVideos: videos,
        explicitReferenceIds: ["p2", "other"],
      }),
    ).toEqual({
      namedReferenceFiles: [
        {
          name: "video-poster-1.png",
          fileId: "p2",
          description:
            "Still from the website's product video video-2.webm: Clip 2",
        },
        {
          name: "video-poster-2.png",
          fileId: "p3",
          description:
            "Still from the website's product video video-3.mp4: Clip 3",
        },
      ],
      extraReferenceFileIds: ["other"],
    });
    expect(
      buildCmoHarnessBrand({
        cuso: { businessName: "Acme" },
        colours: [],
        brandVideos: videos,
      }).brandVideos?.map((entry) => entry.name),
    ).toEqual(["video-1.mp4", "video-2.webm", "video-3.mp4", "video-4.mp4"]);
    expect(
      buildCmoHarnessBrand({
        cuso: { businessName: "Acme" },
        colours: ["#11f250"],
        darkSurface: false,
        designDirection:
          "  Clean light Swiss layout with electric green accents. ",
      }),
    ).toMatchObject({
      darkSurface: false,
      designDirection: "Clean light Swiss layout with electric green accents.",
    });
    expect(
      buildCmoHarnessBrand({ cuso: { businessName: "Acme" }, colours: [] }),
    ).not.toHaveProperty("brandVideos");
  });

  it("keeps unrelated brand pictures out of a scripted short when no descriptions match", () => {
    const pictures = [
      { fileId: "logo", alt: "Partner logos", kind: "photo" as const },
      { fileId: "blog", alt: "Blog thumbnail", kind: "section" as const },
      { fileId: "unknown", alt: "", kind: "photo" as const },
    ];
    const story = short({
      shortFormat: "voiceover",
      script: "Which orders have been paid? Check the receipt.",
      visual: "An empty mailbox.",
    });
    expect(cmoShortPictures(story, pictures)).toEqual([]);
  });

  it("matches accented scene words and unspaced script words", () => {
    const photos = [
      { fileId: "1", alt: "", kind: "photo" as const },
      { fileId: "2", alt: "café molido", kind: "photo" as const },
      { fileId: "3", alt: "焙煎", kind: "photo" as const },
    ];
    expect(
      cmoShortPictures({ id: "one", visual: "Cafe molido" }, photos),
    ).toEqual(["2"]);
    expect(
      cmoShortPictures(
        { id: "two", script: "生豆を選ぶ。焙煎が始まる。" },
        photos,
      ),
    ).toEqual(["3"]);
    expect(
      cmoShortPictures({ id: "three", script: "No match." }, photos),
    ).toEqual([]);
  });

  it("excludes team headshots and prefers product UI sections for software brands", () => {
    const pictures = [
      { fileId: "home", alt: "Home page screenshot", kind: "page" as const },
      { fileId: "hero", alt: "Hero, Home page", kind: "section" as const },
      {
        fileId: "pricing",
        alt: "Pricing cards, Pricing page",
        kind: "section" as const,
      },
      {
        fileId: "features",
        alt: "Feature section, Product page",
        kind: "section" as const,
      },
      {
        fileId: "about-sec",
        alt: "Section, About page: Meet our team",
        kind: "section" as const,
      },
      { fileId: "ceo", alt: "Patrick Tobler, CEO", kind: "photo" as const },
      {
        fileId: "random-photo",
        alt: "conference stage",
        kind: "photo" as const,
      },
    ];
    const chosen = cmoShortPictures({ id: "p1" }, pictures);
    expect(chosen).toHaveLength(3);
    expect(new Set(chosen)).toEqual(new Set(["hero", "pricing", "features"]));
    expect(chosen).not.toContain("ceo");
    expect(chosen).not.toContain("about-sec");
    expect(chosen).not.toContain("random-photo");
  });

  it("drops team headshots even for physical brands where product photos lead", () => {
    const pictures = [
      { fileId: "ceo", alt: "Founder headshot", kind: "photo" as const },
      { fileId: "dish-1", alt: "Grilled salmon plate", kind: "photo" as const },
      { fileId: "dish-2", alt: "Sourdough bread", kind: "photo" as const },
      { fileId: "dish-3", alt: "Espresso pour", kind: "photo" as const },
      { fileId: "home", alt: "Home page screenshot", kind: "page" as const },
    ];
    const chosen = cmoShortPictures({ id: "p1" }, pictures);
    expect(chosen).toHaveLength(3);
    expect(new Set(chosen)).toEqual(new Set(["dish-1", "dish-2", "dish-3"]));
    expect(chosen).not.toContain("ceo");
  });

  it("asks for a scene with no screen in it, since the site is shown for real", () => {
    const prompt = cmoImagePrompt({
      piece: short(),
      slot: 0,
      businessName: "Entry",
      references: 1,
    });
    expect(prompt).toContain("no screen, phone or laptop showing anything");
    expect(prompt).not.toContain("its screens");
    expect(prompt).not.toContain("five-second");
  });

  it.each([
    [
      "voiceover",
      "豆が弾ける。焙煎の日です。",
      "豆が弾ける。",
      "焙煎の日です。",
    ],
    [
      "slideshow",
      "The first crack\nFresh from the roaster",
      "The first crack",
      "Fresh from the roaster",
    ],
  ] as const)(
    "grounds the %s opening photo in the first beat only",
    (shortFormat, script, opening, next) => {
      const prompt = cmoImagePrompt({
        piece: short({
          shortFormat,
          script,
          visual: "A close-up of roasting beans. Then show the order form.",
        }),
        slot: 0,
        businessName: "Roastery",
        references: 0,
      });
      expect(prompt).toContain(opening);
      expect(prompt).not.toContain(next);
      expect(prompt).toContain("roasting beans");
      expect(prompt).not.toContain("order form");
    },
  );
});

describe("a talking video piece", () => {
  const talking = (patch: Partial<CmoMediaPiece> = {}) =>
    piece({
      channel: "instagram",
      format: "talking_video",
      visual: undefined,
      script:
        "Stop emailing back and forth. Send one booking link and let people pick a time. Try it on your next call.",
      presenter: "maya",
      voice: "Sarah",
      ...patch,
    });

  it("is made in one talking step from its script, not from a visual", () => {
    expect(cmoSlotAction(talking(), [])).toEqual({
      kind: "start",
      step: "talking",
      attempt: 1,
      sourceAssetId: null,
    });
    const made = job({ step: "talking", assetId: "video-asset" });
    expect(cmoSlotAction(talking(), [made])).toEqual({
      kind: "attach",
      job: made,
    });
  });

  it("waits for a script before anything is made", () => {
    expect(cmoMediaState(talking({ script: undefined }), [])).toBe("no_visual");
    expect(cmoMediaState(talking(), [])).toBe("making");
  });

  it("starts over when its script or presenter changes", () => {
    const before = cmoVisualKey(talking());
    expect(cmoVisualKey(talking({ languageCode: "en" }))).toBe(before);
    expect(cmoVisualKey(talking({ languageCode: "de" }))).toBe(before);
    expect(cmoVisualKey(talking({ presenter: "jonas" }))).not.toBe(before);
    expect(
      cmoVisualKey(talking({ script: `${talking().script} Now.` })),
    ).not.toBe(before);
  });
});

describe("a picture in a reference library style", () => {
  const styled = (patch: Partial<CmoMediaPiece> = {}) =>
    piece({
      styleReferenceId: "01a1e700-0000-7000-8000-000000000001",
      headline: "Fresh minted",
      ...patch,
    });

  it("keeps the key of a piece without a style, and changes it with one", () => {
    expect(cmoVisualKey(piece())).toBe(cmoVisualKey(piece({ headline: "x" })));
    expect(cmoVisualKey(styled())).not.toBe(cmoVisualKey(piece()));
    expect(cmoVisualKey(styled())).not.toBe(
      cmoVisualKey(styled({ headline: "Other words" })),
    );
  });

  it("borrows only the style, letters the headline, uses the brand colours and leaves the logo corner", () => {
    const prompt = cmoStylePrompt({
      piece: styled(),
      slot: 0,
      businessName: "NMKR",
      colours: ["#11F250", "#021205"],
    });
    expect(prompt).toContain("ONLY as a style reference");
    expect(prompt).toContain("Copy none of its words");
    expect(prompt).toContain('"Fresh minted"');
    expect(prompt).toContain("#11F250 as the accent, #021205 as the ink");
    // The logo once covered the end of a headline set along the bottom.
    expect(prompt).toContain(
      "Keep one corner plain and every word clear of it",
    );
    // Infographic references lettered every step: 33 of 56 production tries
    // were turned down for words besides the headline.
    expect(prompt).toContain(
      "Show any steps, stages or panels with pictures alone: no numbers, step labels",
    );
    expect(
      cmoStylePrompt({
        piece: styled({ headline: undefined }),
        slot: 0,
        businessName: "NMKR",
        colours: [],
      }),
    ).toContain("No words, letters or numbers");
  });

  it("sets the brand's own picture inside the style, and letters each slide with its own words", () => {
    const withSite = cmoStylePrompt({
      piece: styled(),
      slot: 0,
      businessName: "NMKR",
      colours: [],
      brandPictures: 1,
    });
    expect(withSite).toContain("Image 2 is NMKR's own picture");
    expect(withSite).toContain("Invent no price, number, plan");
    expect(withSite).toContain(
      "besides what stands in the brand's own picture",
    );
    const carousel = styled({
      channel: "linkedin",
      format: "images",
      slides: ["A draft board", "An approval gate"],
      slideHeadlines: ["Review the drafts", "Then it goes live"],
    });
    const second = cmoStylePrompt({
      piece: carousel,
      slot: 1,
      businessName: "NMKR",
      colours: [],
    });
    // Naming the slide made Muse Image letter "SLIDE 2 OF 2" into it.
    expect(second).not.toMatch(/slide \d of \d/i);
    expect(second).toContain("Draw no slide number");
    expect(second).toContain('"Then it goes live"');
    expect(second).not.toContain("Fresh minted");
    expect(cmoStyleHeadline(carousel, 0)).toBe("Review the drafts");
    expect(cmoVisualKey(carousel)).not.toBe(
      cmoVisualKey({ ...carousel, slideHeadlines: ["Other", "Words"] }),
    );
  });

  it("asks for a style on every picture and slide, once per reference", () => {
    const one = { ...styled({ id: "a" }), visual: "A desk" };
    expect(cmoPictureStyleProblem([one], [])).toBeNull();
    expect(
      cmoPictureStyleProblem([{ ...one, styleReferenceId: undefined }], []),
    ).toContain("a has a picture and no style");
    // Text, a video and a piece whose visual is not written yet need none.
    expect(
      cmoPictureStyleProblem(
        [
          piece({ id: "t", format: "post", styleReferenceId: undefined }),
          piece({ id: "v", format: "video", styleReferenceId: undefined }),
          piece({ id: "n", visual: undefined }),
        ],
        [],
      ),
    ).toBeNull();
    expect(
      cmoPictureStyleProblem(
        [one],
        [{ id: "b", styleReferenceId: one.styleReferenceId }],
      ),
    ).toContain("a and b use the same style reference");
    expect(
      cmoPictureStyleProblem(
        [
          {
            ...one,
            channel: "linkedin",
            format: "images",
            slides: ["One", "Two"],
            slideHeadlines: ["Only one"],
          },
        ],
        [],
      ),
    ).toContain("needs slideHeadlines, one entry per slide (2)");
  });

  it("allows cross-post siblings to share a style reference while rejecting unrelated duplicates", () => {
    const refA = "01a1e700-0000-7000-8000-000000000001";
    const refB = "01a1e700-0000-7000-8000-000000000002";
    const entry = (
      id: string,
      styleReferenceId = refA,
      extra: { videoOf?: string; channel?: string; date?: string } = {},
    ) => ({
      ...styled({ id, styleReferenceId }),
      visual: "A crane lifting a crate.",
      ...extra,
    });

    // Parent and @channel copy sharing a style reference pass in every split.
    expect(
      cmoPictureStyleProblem(
        [
          entry("m-tiktok-20261214-1", refA),
          entry("m-tiktok-20261214-1@instagram", refA),
        ],
        [],
      ),
    ).toBeNull();
    expect(
      cmoPictureStyleProblem(
        [entry("m-tiktok-20261214-1@instagram", refA)],
        [{ id: "m-tiktok-20261214-1", styleReferenceId: refA }],
      ),
    ).toBeNull();
    // Pre-existing cross-post pair in others never blocks an unrelated save.
    expect(
      cmoPictureStyleProblem(
        [entry("m-linkedin-20261215-1", refB)],
        [
          { id: "m-tiktok-20261214-1", styleReferenceId: refA },
          { id: "m-tiktok-20261214-1@instagram", styleReferenceId: refA },
        ],
      ),
    ).toBeNull();

    // Two cross-post siblings of the same base share one style reference.
    expect(
      cmoPictureStyleProblem(
        [entry("base@instagram", refA), entry("base@facebook", refA)],
        [],
      ),
    ).toBeNull();
    expect(
      cmoPictureStyleProblem(
        [entry("base@facebook", refA)],
        [{ id: "base@instagram", styleReferenceId: refA }],
      ),
    ).toBeNull();

    // Long (>64 char) hashed cross-post ids match via explicit videoOf.
    const longParent = `m-tiktok-20261214-${"x".repeat(48)}`;
    const hashedCopy = `${longParent.slice(0, 45)}-a1b2c3d4@instagram`;
    expect(
      cmoPictureStyleProblem(
        [entry(hashedCopy, refA, { videoOf: longParent })],
        [{ id: longParent, styleReferenceId: refA }],
      ),
    ).toBeNull();

    // Unrelated pieces (including different bases with @channel) are still rejected.
    expect(
      cmoPictureStyleProblem(
        [
          entry("m-tiktok-20261214-1", refA),
          entry("m-tiktok-20261214-2", refA),
        ],
        [],
      ),
    ).toBe(
      "Nothing was saved: m-tiktok-20261214-2 and m-tiktok-20261214-1 use the same style reference. Each piece takes its own: pick another result of find_style_references for one of them and save again.",
    );
    expect(
      cmoPictureStyleProblem(
        [entry("base-a@instagram", refA), entry("base-b@instagram", refA)],
        [],
      ),
    ).toBe(
      "Nothing was saved: base-b@instagram and base-a@instagram use the same style reference. Each piece takes its own: pick another result of find_style_references for one of them and save again.",
    );
    expect(
      cmoPictureStyleProblem(
        [entry("m-linkedin-20261215-1", refA)],
        [
          { id: "m-tiktok-20261214-1", styleReferenceId: refA },
          { id: "m-tiktok-20261214-1@instagram", styleReferenceId: refA },
        ],
      ),
    ).toBe(
      "Nothing was saved: m-linkedin-20261215-1 and m-tiktok-20261214-1 use the same style reference. Each piece takes its own: pick another result of find_style_references for one of them and save again.",
    );

    // Malformed @ ids with empty base or empty channel never collapse together.
    expect(
      cmoPictureStyleProblem(
        [entry("@instagram", refA), entry("@facebook", refA)],
        [],
      ),
    ).toContain("@facebook and @instagram use the same style reference");
    expect(
      cmoPictureStyleProblem(
        [entry("  @instagram", refA), entry("  @facebook", refA)],
        [],
      ),
    ).toContain("  @facebook and   @instagram use the same style reference");
    expect(
      cmoPictureStyleProblem([entry("base@", refA), entry("base", refA)], []),
    ).toContain("base and base@ use the same style reference");
    expect(
      cmoPictureStyleProblem([entry("base@ ", refA), entry("base", refA)], []),
    ).toContain("base and base@  use the same style reference");

    // Cross-post siblings do not double-count infographics or trip same-channel neighbour checks.
    const kindOf = new Map([
      [refA, "infographic"],
      [refB, "poster"],
    ]);
    expect(
      cmoPictureStyleProblem(
        [
          entry("base@instagram_feed", refA, {
            channel: "instagram",
            date: "2026-12-14",
          }),
        ],
        [
          {
            id: "base@instagram",
            styleReferenceId: refA,
            channel: "instagram",
            date: "2026-12-14",
          },
        ],
        { kindOf, planned: 4 },
      ),
    ).toBeNull();
  });

  it("tries each style model once, and a picture the check turned down counts as a try", () => {
    const tried = (count: number, patch: Partial<CmoMediaJob> = {}) =>
      Array.from({ length: count }, (_, at) =>
        job({ id: `job-${at}`, rejected: true, ...patch }),
      );
    expect(cmoSlotAction(styled(), tried(1))).toMatchObject({
      kind: "start",
      attempt: 2,
    });
    expect(cmoSlotAction(styled(), [job({ rejected: false })])).toMatchObject({
      kind: "attach",
    });
    expect(
      cmoSlotAction(styled(), tried(REFERENCE_STYLE_MODELS.length)),
    ).toEqual({ kind: "failed" });
    // A picture without a style still gets two tries.
    expect(
      cmoSlotAction(piece(), [
        job({ status: "FAILED" }),
        job({ id: "job-2", status: "FAILED" }),
      ]),
    ).toEqual({ kind: "failed" });
  });
});

describe("cmoMediaState", () => {
  it("asks Cuso for a visual, makes it, and hands back one that failed twice", () => {
    expect(cmoMediaState(piece({ visual: undefined }), [])).toBe("no_visual");
    expect(cmoMediaState(piece(), [])).toBe("making");
    expect(cmoMediaState(piece({ media: ["drive/a.jpg"] }), [])).toBe("made");
    const failed = job({ status: "FAILED", assetId: null });
    expect(cmoMediaState(piece(), [failed, failed])).toBe("failed");
    // A new visual starts over.
    expect(
      cmoMediaState(piece({ visual: "Another moment" }), [failed, failed]),
    ).toBe("making");
    expect(cmoMediaState(piece({ format: "post" }), [])).toBe("made");
  });
});

describe("cmoImagePrompt", () => {
  it("names the slide and keeps what the brand pictures show", () => {
    const prompt = cmoImagePrompt({
      piece: piece({ channel: "instagram", format: "carousel" }),
      slot: 1,
      businessName: "NMKR",
      references: 2,
    });
    expect(prompt).toContain("Slide 2 of 3 of one Instagram carousel");
    expect(prompt).toContain("keep what they show of the brand");
    expect(prompt).toContain("Never a real, named person.");
  });

  it("makes as many slides as Cuso described, each from its own line", () => {
    const slides = [
      "The hook",
      "Step 1: upload",
      "Step 2: price",
      "Step 3: mint",
    ];
    const carousel = piece({
      channel: "instagram",
      format: "carousel",
      slides,
    });
    expect(cmoPieceSlides(carousel)).toBe(4);
    expect(cmoPieceSlides({ ...carousel, slides: undefined })).toBe(3);
    expect(
      cmoImagePrompt({
        piece: carousel,
        slot: 2,
        businessName: "NMKR",
        references: 0,
      }),
    ).toContain("Slide 3 of 4 of one Instagram carousel");
    expect(
      cmoImagePrompt({
        piece: carousel,
        slot: 2,
        businessName: "NMKR",
        references: 0,
      }),
    ).toContain("This slide: Step 2: price");
    expect(cmoVisualKey(carousel)).not.toBe(
      cmoVisualKey({ ...carousel, slides: undefined }),
    );
  });
});

describe("advanceCmoMedia", () => {
  const context = {
    cuso: {
      projectId: "project-1",
      workspaceId: "ws-1",
      sokoBotId: "bot-1",
      businessName: "NMKR",
    },
    versionId: "version-1",
    connected: new Set(["x"]),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    connectionFindMany.mockResolvedValue([]);
    jobCount.mockResolvedValue(1);
    brandPictures.mockResolvedValue([
      { fileId: "f-home", alt: "Home page screenshot" },
      { fileId: "f-photo", alt: "studio dashboard" },
    ]);
    createImageJob.mockResolvedValue({ id: "new" });
    scheduleSocialPost.mockResolvedValue({});
  });

  describe("monthly feed treatments", () => {
    const feedCopy: NonNullable<CmoMediaPiece["feedCopy"]> = {
      kind: "insight",
      kicker: "Print process",
      takeaway: "Every edition starts with a custom ink blend.",
      items: [],
    };
    const photo = piece({
      imageTreatment: "photo",
      feedCopy,
      styleReferenceId: "ref",
      headline: "Meet the maker",
      visual: "A printer mixing inks",
      draft: "Every edition starts with a custom ink blend.",
    });
    const product = piece({
      imageTreatment: "card",
      styleReferenceId: "ref",
      headline: "Check the delivery date",
      visualFileIds: ["checkout"],
    });
    const delivery = {
      draft: "Allow 12 days for delivery.",
      feedCopy: {
        kind: "stat" as const,
        kicker: "Shipping",
        takeaway: "Leave time for delivery.",
        items: [{ label: "12", text: "Days until delivery" }],
      },
    };
    const picked = {
      ...context,
      picksPictures: true,
      connected: new Set<string>(),
    };
    beforeEach(() => {
      jobFindMany.mockResolvedValue([]);
      picks.findMany.mockResolvedValue([]);
      brandLogo.mockResolvedValue({ logo: null, dark: null, fileId: null });
      postFindUnique.mockResolvedValue({
        id: "post-1",
        provider: "x",
        text: "Test post",
        revision: 1,
        status: "DRAFT",
        media: [],
        scheduledAt: null,
        planning: {},
      });
      updateSocialPost.mockResolvedValue({ revision: 2, media: [{}] });
    });
    it("waits for the caption before starting a photo with structured lettering", async () => {
      await advanceCmoMedia(picked, [{ ...photo, draft: "" }]);
      expect(createImageJob).not.toHaveBeenCalled();
      await advanceCmoMedia(picked, [photo]);
      expect(createImageJob).toHaveBeenCalledTimes(1);
    });
    it("leaves attached cards alone until the caption is ready", async () => {
      const card = piece({
        ...delivery,
        imageTreatment: "card",
        headline: "Check the delivery date",
      });
      await advanceCmoMedia(picked, [card]);
      const { pathname } = updateSocialPost.mock.calls[0]![0].media[0];
      await advanceCmoMedia(context, [
        { ...card, draft: undefined, media: [pathname] },
      ]);
      expect(postUpdateMany).not.toHaveBeenCalled();
      expect(scheduleSocialPost).not.toHaveBeenCalled();
    });
    it("starts one text-free photo job even with a saved reference", async () => {
      await advanceCmoMedia(picked, [photo]);
      expect(createImageJob).toHaveBeenCalledTimes(1);
      expect(createImageJob).toHaveBeenCalledWith(
        expect.objectContaining({
          modelId: "muse-image",
          settings: expect.objectContaining({ aspectRatio: "1:1" }),
          referenceFileIds: [],
          referenceLibraryIds: [],
          prompt: expect.stringContaining("No text"),
        }),
      );
      expect(createImageJob.mock.calls[0]?.[0].prompt).not.toContain(
        photo.headline,
      );
      expect(cmoVisualKey(photo)).not.toBe(
        cmoVisualKey({ ...photo, imageTreatment: "template" }),
      );
    });
    it("checks the actual overlay before attaching and reuses the verdict on retry", async () => {
      const compose = vi.spyOn(feedImages, "composeFeedPhoto");
      const { saveCusoProjectFile } = await import(
        "@/services/cuso-project-files.service"
      );
      jobFindMany.mockResolvedValue([
        {
          id: "photo",
          idempotencyKey: `cmo-media:version-1:post-1:0:image:${cmoVisualKey(photo)}:1`,
          status: "SUCCEEDED",
          prompt: "Scene",
          error: null,
          asset: { id: "asset-1" },
        },
      ]);
      const image = (background: string) =>
        sharp({
          create: { width: 64, height: 64, channels: 3, background },
        })
          .png()
          .toBuffer();
      const darkLogo = await image("white");
      brandLogo.mockResolvedValue({
        logo: await image("black"),
        dark: darkLogo,
        fileId: "logo",
      });
      readAssetBytesMock.mockResolvedValue(await image("#778899"));
      let stored: string | null = null;
      jobs.findUnique.mockImplementation(async () => ({ error: stored }));
      jobs.updateMany.mockImplementation(async ({ data }) => {
        stored = data.error;
        return { count: 1 };
      });
      checkStyledPicture.mockResolvedValueOnce({
        costUsd: 0.001,
        passes: true,
        verdict: { problems: [], logo: "correct", plainCorner: null },
      });
      ensureDriveFile.mockResolvedValueOnce({
        id: "file-1",
        pathname: "drive/test.png",
        name: "test.png",
        size: 5,
        mimeType: "image/png",
      });
      await advanceCmoMedia(picked, [photo]);
      expect(createImageJob).not.toHaveBeenCalled();
      expect(compose.mock.calls[0]?.[1]).toMatchObject({
        aspectRatio: "1:1",
        kicker: feedCopy.kicker,
      });
      expect(checkStyledPicture).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          feedPost: photo.draft,
          reference: null,
          scene: photo.visual,
          headline: photo.headline,
          lines: [context.cuso.businessName, feedCopy.kicker],
          logo: darkLogo,
          picture: vi.mocked(saveCusoProjectFile).mock.calls[0]![2],
        }),
      );
      expect(stored).toBe("Style passed");
      expect(pickBest).not.toHaveBeenCalled();
      const media = updateSocialPost.mock.calls[0]?.[0].media;
      expect(media[0].size).toBeGreaterThan(5000);
      ensureDriveFile.mockResolvedValueOnce(null);
      await advanceCmoMedia(picked, [photo]);
      expect(checkStyledPicture).toHaveBeenCalledTimes(1);
      expect(recordSokoBotCheckUsage).toHaveBeenCalledExactlyOnceWith({
        sokoBotId: "bot-1",
        key: "cmo-style-check:photo",
        costUsd: 0.001,
      });
    });
    it("replaces a rejected scene using the same post's structured copy and draft within two attempts", async () => {
      const save = vi.spyOn(feedImages, "saveFeedCard");
      const row = {
        id: "photo-1",
        idempotencyKey: `cmo-media:version-1:post-1:0:image:${cmoVisualKey(photo)}:1`,
        status: "SUCCEEDED",
        error: null as string | null,
        asset: { id: "asset-1" },
      };
      jobFindMany.mockResolvedValue([row]);
      jobs.findUnique.mockImplementation(async () => row);
      jobs.updateMany.mockImplementation(async ({ data }) => {
        row.error = data.error;
        return { count: 1 };
      });
      checkStyledPicture.mockResolvedValueOnce({
        passes: false,
        costUsd: 0.002,
        verdict: { problems: ["No ink or printer in the photo"] },
      });
      await advanceCmoMedia(picked, [photo]);
      expect(row.error).toBe("Style check: No ink or printer in the photo");
      expect(updateSocialPost).not.toHaveBeenCalled();
      await advanceCmoMedia(picked, [photo]);
      expect(createImageJob).not.toHaveBeenCalled();
      expect(checkStyledPicture).toHaveBeenCalledTimes(1);
      expect(save.mock.calls[0]?.[2]).toMatchObject({
        aspectRatio: "1:1",
        draft: photo.draft,
        title: photo.title,
        headline: photo.headline,
        feedCopy,
        layoutSeed: expect.any(Number),
      });
      const { pathname } = updateSocialPost.mock.calls[0]![0].media[0];
      expect(pathname).toContain("cmo-card-");
      expect(cmoPictureOutdated({ ...photo, media: [pathname] }, [])).toBe(
        false,
      );
      expect(
        cmoPictureOutdated(
          { ...photo, imageTreatment: "card", media: [pathname] },
          [],
        ),
      ).toBe(true);
      expect(
        cmoPictureOutdated(
          { ...photo, media: [pathname], headline: "Changed" },
          [],
        ),
      ).toBe(true);
      for (const change of [
        { draft: "Another blend" },
        { feedCopy: { ...feedCopy, takeaway: "A different takeaway" } },
      ]) {
        const edited = { ...photo, ...change };
        expect(cmoVisualKey(edited)).toBe(cmoVisualKey(photo));
        expect(cmoPictureOutdated({ ...edited, media: [pathname] }, [])).toBe(
          true,
        );
      }
      expect(
        cmoVisualKey({ ...photo, feedCopy: { ...feedCopy, kicker: "Studio" } }),
      ).not.toBe(cmoVisualKey(photo));
    });
    it.each([
      ["photo", false],
      ["brand_check", false],
      ["brand_check", true],
    ] as const)(
      "bounds photo failures at %s with lost verdict = %s",
      async (stage, lostVerdict) => {
        const rows: Array<{
          id: string;
          idempotencyKey: string;
          status: string;
          settings: Record<string, unknown>;
          error: string | null;
          asset: { id: string };
        }> = [];
        jobFindMany.mockImplementation(async () => rows);
        jobs.findUnique.mockImplementation(async ({ where }) =>
          rows.find((row) => row.id === where.id),
        );
        jobs.updateMany.mockImplementation(async ({ where, data }) => {
          if (lostVerdict && where.error === null) return { count: 0 };
          const row = rows.find((entry) => entry.id === where.id);
          if (row) Object.assign(row, data);
          return { count: row ? 1 : 0 };
        });
        if (stage === "photo")
          readAssetBytesMock.mockRejectedValue(new Error("Corrupt photo"));
        if (lostVerdict)
          checkStyledPicture.mockResolvedValue({
            passes: true,
            costUsd: 0.002,
            verdict: { problems: [] },
          });
        else if (stage === "brand_check")
          checkStyledPicture.mockRejectedValue(new Error("Malformed answer"));
        const warnings = expectCoreLog(
          "warn",
          "Skipped a CMO piece whose media step threw",
          6,
        );
        for (const attempt of [1, 2]) {
          await advanceCmoMedia(picked, [photo]);
          const request = createImageJob.mock.calls[attempt - 1]![0];
          expect(request.modelId).toBe("muse-image");
          expect(request.idempotencyKey).toMatch(
            new RegExp(":" + attempt + "$"),
          );
          rows.push({
            id: "photo-" + attempt,
            idempotencyKey: request.idempotencyKey,
            status: "SUCCEEDED",
            settings: {},
            error: null,
            asset: { id: "asset-" + attempt },
          });
          for (let count = 1; count <= 3; count++) {
            await advanceCmoMedia(picked, [photo]);
            expect(rows.at(-1)?.settings.cmoAttachFailures).toBe(count);
          }
          expect(rows.at(-1)?.error).toBe(CMO_ATTACH_FAILED + stage);
        }
        await advanceCmoMedia(picked, [photo]);
        expect(warnings[0]?.event).toMatchObject({ stage });
        expect(checkStyledPicture).toHaveBeenCalledTimes(
          stage === "photo" ? 0 : 6,
        );
        expect(ensureDriveFile).not.toHaveBeenCalled();
        expect(createImageJob).toHaveBeenCalledTimes(2);
        expect(updateSocialPost).not.toHaveBeenCalled();
        expect(
          cmoMediaState(
            photo,
            await listCmoMediaJobs("project-1", "version-1"),
          ),
        ).toBe("failed");
      },
    );
    it("reuses the capture card after a caption rewrite but refreshes a changed selection", () => {
      expect(cmoVisualKey({ ...product, draft: "New caption" })).toBe(
        cmoVisualKey(product),
      );
      expect(cmoVisualKey({ ...product, visualFileIds: ["another"] })).not.toBe(
        cmoVisualKey(product),
      );
    });
    it("only rekeys photos and captures for figures in the visible kicker", () => {
      for (const base of [photo, product]) {
        const image = { ...base, ...delivery };
        const edited = { ...image, draft: "Ask us about delivery times." };
        expect(cmoVisualKey(edited)).toBe(cmoVisualKey(image));
        const numbered = { ...delivery.feedCopy, kicker: "12 days" };
        expect(cmoVisualKey({ ...edited, feedCopy: numbered })).not.toBe(
          cmoVisualKey({ ...image, feedCopy: numbered }),
        );
      }
    });
    it("rekeys a legacy poster when its title badge changes", () => {
      const card = piece({
        imageTreatment: "card",
        title: "Delivery",
        headline: "Check the delivery date",
        draft: delivery.draft,
      });
      expect(cmoVisualKey({ ...card, title: "Shipping" })).not.toBe(
        cmoVisualKey(card),
      );
    });
    it("rekeys a carousel when the caption supplies a changed support line", () => {
      const card = piece({
        imageTreatment: "card",
        channel: "linkedin",
        format: "images",
        slides: ["Mix the ink.", "Print a proof."],
        slideHeadlines: ["Mix the ink.", "Second"],
        draft: "Blend the pigments.",
      });
      expect(cmoVisualKey({ ...card, draft: "Select the pigments." })).not.toBe(
        cmoVisualKey(card),
      );
    });
    it("refreshes a stat card after a caption edit removes the number", async () => {
      const save = vi.spyOn(feedImages, "saveFeedCard");
      const card = piece({
        imageTreatment: "card",
        headline: "Check the delivery date",
        ...delivery,
      });
      const edited = { ...card, draft: "Ask us about delivery times." };
      await advanceCmoMedia(picked, [card]);
      await advanceCmoMedia(picked, [edited]);
      const [, firstPath, first] = save.mock.calls[0]!;
      const [, nextPath, next] = save.mock.calls[1]!;
      expect(first.feedCopy).toEqual(card.feedCopy);
      expect(next.feedCopy).toBeUndefined();
      expect(next.draft).toBe(edited.draft);
      expect(next.layoutSeed).toBe(first.layoutSeed);
      expect(nextPath).not.toBe(firstPath);
      expect(createImageJob).not.toHaveBeenCalled();
    });
    it("places the exact project capture in a card without a generation or a substituted section", async () => {
      const save = vi.spyOn(feedImages, "saveFeedCard");
      const { downloadStudioFileReference } = await import(
        "@/services/image-studio-jobs.service"
      );
      const { saveCusoProjectFile } = await import(
        "@/services/cuso-project-files.service"
      );
      brandPictures.mockResolvedValue([
        { fileId: "checkout", kind: "page", wideFileIds: ["another-section"] },
      ]);
      jobCount.mockResolvedValue(1000);
      await advanceCmoMedia(picked, [{ ...product, ...delivery }]);
      expect(save.mock.calls[0]?.[2].kicker).toBe(delivery.feedCopy.kicker);
      expect(brandPictures).toHaveBeenCalledExactlyOnceWith("project-1");
      expect(downloadStudioFileReference).toHaveBeenCalledExactlyOnceWith(
        "ws-1",
        "checkout",
        { kind: "soko_bot", organizationId: "org-1", userId: "runner-1" },
      );
      const [, , bytes] = vi.mocked(saveCusoProjectFile).mock.calls[0]!;
      expect(await sharp(bytes).metadata()).toMatchObject({
        width: 1080,
        height: 1080,
      });
      const pixels = await sharp(bytes).resize(64).raw().toBuffer();
      let green = 0;
      for (let i = 0; i < pixels.length; i += 3) {
        if (pixels[i]! < 30 && pixels[i + 1]! > 220 && pixels[i + 2]! < 30)
          green++;
      }
      expect(green).toBeGreaterThan(50);
      expect(updateSocialPost).toHaveBeenCalledTimes(1);
      expect(createImageJob).not.toHaveBeenCalled();
      expect(pickBest).not.toHaveBeenCalled();
    });
    it("counts a vanished capture as a card failure instead of attaching a replacement", async () => {
      const { downloadStudioFileReference } = await import(
        "@/services/image-studio-jobs.service"
      );
      brandPictures.mockResolvedValue([{ fileId: "other", kind: "page" }]);
      expectCoreLog("warn", "Skipped a CMO piece whose media step threw");
      await advanceCmoMedia(picked, [product]);
      expect(jobs.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          status: "FAILED",
          error: "Card failed",
          idempotencyKey: `cmo-media:version-1:post-1:0:image:${cmoVisualKey(product)}:1`,
        }),
      });
      expect(downloadStudioFileReference).not.toHaveBeenCalled();
      expect(updateSocialPost).not.toHaveBeenCalled();
      expect(createImageJob).not.toHaveBeenCalled();
    });
    it.each([
      ["card", "cmo-card-38ba61681706177105d4-0-9b440987b6.jpg"],
      ["photo", "cmo-card-38ba61681706177105d4-0-b3807c1e4a.jpg"],
    ] as const)(
      "keeps a scheduled %s attachment saved before structured lettering",
      (imageTreatment, file) => {
        const scheduled = piece({
          status: "scheduled",
          imageTreatment,
          headline: "Before printing",
          visual: "A printer mixing inks",
          draft: "Review the proof.",
          media: [file],
        });
        expect(cmoPictureOutdated(scheduled, [])).toBe(false);
        expect(
          cmoPictureOutdated({ ...scheduled, headline: "New proof" }, []),
        ).toBe(true);
        expect(cmoPictureOutdated({ ...scheduled, feedCopy }, [])).toBe(true);
      },
    );
    it("attaches a publishable Instagram JPEG and recognizes historical PNGs and converted copies", async () => {
      const { saveCusoProjectFile } = await import(
        "@/services/cuso-project-files.service"
      );
      const { prepareSocialPostImage } = await import(
        "@/helpers/social-post-image"
      );
      const card = piece({
        channel: "instagram",
        imageTreatment: "card",
        headline: "The handoff",
        draft: "Before: Waiting\nAfter: Ready",
      });
      await advanceCmoMedia(picked, [card]);
      const file = updateSocialPost.mock.calls[0]![0].media[0];
      expect(file).toMatchObject({
        mimeType: "image/jpeg",
        pathname: expect.stringMatching(/-0-\w+\.jpg$/),
      });
      const [, , bytes, mime] = vi.mocked(saveCusoProjectFile).mock.calls[0]!;
      expect(mime).toBe("image/jpeg");
      expect(await sharp(bytes).metadata()).toMatchObject({
        format: "jpeg",
        width: 1080,
        height: 1350,
      });
      expect(
        (await prepareSocialPostImage("instagram", bytes, mime)).bytes,
      ).toBe(bytes);
      for (const suffix of [
        ".jpg",
        ".png",
        "-instagram-0123456789abcdef.jpg",
      ]) {
        const media = [file.pathname.replace(/\.jpg$/, suffix)];
        expect(cmoPictureOutdated({ ...card, media }, [])).toBe(false);
        expect(
          cmoPictureOutdated({ ...card, media, draft: "Different" }, []),
        ).toBe(true);
        expect(
          cmoPictureOutdated({ ...card, media, mediaRegenVersion: 1 }, []),
        ).toBe(true);
      }
    });
    it.each([".jpg", "-instagram-0123456789abcdef.jpg"])(
      "deduplicates an Instagram card on a 409 reread with %s",
      async (suffix) => {
        const card = piece({
          channel: "instagram",
          imageTreatment: "card",
          headline: "One copy",
        });
        updateSocialPost.mockImplementationOnce(async ({ media }) => {
          const file = media[0];
          postFindUnique.mockResolvedValueOnce({
            id: card.id,
            provider: "instagram",
            revision: 2,
            status: "DRAFT",
            media: [
              { ...file, pathname: file.pathname.replace(/\.jpg$/, suffix) },
            ],
          });
          throw new HTTPException(409, { message: "Concurrent attachment" });
        });
        await advanceCmoMedia(picked, [card]);
        expect(postFindUnique).toHaveBeenCalledTimes(2);
        expect(updateSocialPost).toHaveBeenCalledTimes(1);
        expect(jobs.create).not.toHaveBeenCalled();
      },
    );
    it("renders a carousel in order at zero generation capacity and detects changed copy", async () => {
      const save = vi.spyOn(feedImages, "saveFeedCard");
      jobCount.mockResolvedValue(1000);
      const card = piece({
        imageTreatment: "card",
        styleReferenceId: "01a1e700-0000-7000-8000-000000000001",
        channel: "linkedin",
        format: "images",
        slides: ["Mix the ink.", "Print a proof."],
        slideHeadlines: ["First", "Second"],
      });
      mockCarousel(card);
      await advanceCmoMedia(picked, [card]);
      expect(save.mock.calls.map(([, , image]) => image.slide)).toEqual([
        { index: 0, total: 2, body: "Mix the ink." },
        { index: 1, total: 2, body: "Print a proof." },
      ]);
      const paths = updateSocialPost.mock.calls.map(
        ([request]) => request.media.at(-1).pathname,
      );
      expect(paths).toEqual([
        expect.stringMatching(/-0-\w+\.jpg$/),
        expect.stringMatching(/-1-\w+\.jpg$/),
      ]);
      expect(cmoPictureOutdated({ ...card, media: paths }, [])).toBe(false);
      expect(
        cmoPictureOutdated(
          {
            ...card,
            media: paths,
            slides: ["Mix the ink.", "Inspect the colour."],
          },
          [],
        ),
      ).toBe(true);
      expect(
        cmoPictureOutdated(
          { ...card, draft: "Revised caption", media: paths },
          [],
        ),
      ).toBe(false);
      expect(
        cmoPictureOutdated(
          {
            ...card,
            media: paths.slice(0, 1),
            slideHeadlines: ["New", "Second"],
          },
          [],
        ),
      ).toBe(true);
      expect(
        cmoPictureOutdated(
          { ...card, socialPostId: "another", media: paths },
          [],
        ),
      ).toBe(false);
      expect(
        cmoPictureOutdated(
          { ...card, draft: "Edited", media: [...paths, "drive/owner.png"] },
          [],
        ),
      ).toBe(false);
      expect(
        cmoPictureOutdated(
          { ...card, media: paths, slideHeadlines: ["New", "Second"] },
          [],
        ),
      ).toBe(true);
      expect(createImageJob).not.toHaveBeenCalled();
      expect(pickBest).not.toHaveBeenCalled();
    });
    it("stops on a failed cover save and resumes without starting a generation", async () => {
      const { saveCusoProjectFile } = await import(
        "@/services/cuso-project-files.service"
      );
      vi.mocked(saveCusoProjectFile).mockResolvedValueOnce(null);
      expectCoreLog("warn", "Skipped a CMO piece whose media step threw");
      const card = piece({
        imageTreatment: "card",
        channel: "linkedin",
        format: "images",
        slides: ["one", "two"],
        slideHeadlines: ["One", "Two"],
      });
      mockCarousel(card);
      await advanceCmoMedia(picked, [card]);
      expect(saveCusoProjectFile).toHaveBeenCalledTimes(1);
      expect(updateSocialPost).not.toHaveBeenCalled();
      await advanceCmoMedia(picked, [card]);
      expect(updateSocialPost).toHaveBeenCalledTimes(2);
      expect(createImageJob).not.toHaveBeenCalled();
    });
    it("bounds null saves, refused attachments and throws per coded slide and visual", async () => {
      const { saveCusoProjectFile } = await import(
        "@/services/cuso-project-files.service"
      );
      const card = piece({
        imageTreatment: "card",
        styleReferenceId: "01a1e700-0000-7000-8000-000000000001",
        channel: "linkedin",
        format: "images",
        slides: ["one", "two", "three"],
        slideHeadlines: ["One", "Two", "Three"],
        media: ["drive/cover.png"],
      });
      jobCount.mockResolvedValue(1000);
      jobFindMany.mockImplementation(async () =>
        jobs.create.mock.calls.map(([request], index) => ({
          ...request!.data,
          id: String(index),
          createdAt: new Date(index),
          asset: null,
        })),
      );
      vi.mocked(saveCusoProjectFile).mockResolvedValueOnce(null);
      mockCarousel(card);
      postFindUnique.mockResolvedValueOnce(null);
      updateSocialPost.mockRejectedValueOnce(
        new Error("private storage failure"),
      );
      const warnings = expectCoreLog(
        "warn",
        "Skipped a CMO piece whose media step threw",
        3,
      );
      const readJobs = () => listCmoMediaJobs("project-1", "version-1");
      for (let attempt = 1; attempt <= 3; attempt++) {
        await advanceCmoMedia(picked, [card]);
        expect(jobs.create).toHaveBeenNthCalledWith(attempt, {
          data: expect.objectContaining({
            status: "FAILED",
            model: "cmo-failed",
            error: "Card failed",
            idempotencyKey: `cmo-media:version-1:post-1:1:image:${cmoVisualKey(card)}:${attempt}`,
          }),
        });
        expect(cmoMediaState(card, await readJobs())).toBe(
          attempt < 3 ? "making" : "failed",
        );
      }
      await advanceCmoMedia(picked, [card]);
      expect(saveCusoProjectFile).toHaveBeenCalledTimes(3);
      expect(jobs.create).toHaveBeenCalledTimes(3);
      expect(updateSocialPost).toHaveBeenCalledTimes(1);
      expect(warnings[0]?.event).toMatchObject({ stage: "card" });
      expect(JSON.stringify(coreLogEvents())).not.toContain(
        "private storage failure",
      );
      expect(cmoFailedVisuals(card, await readJobs())).toBe(1);
      const revised = { ...card, slideHeadlines: ["One", "Revised", "Three"] };
      expect(cmoMediaState(revised, await readJobs())).toBe("making");
      mockCarousel(revised);
      await advanceCmoMedia(picked, [revised]);
      expect(updateSocialPost).toHaveBeenCalledTimes(3);
      expect(createImageJob).not.toHaveBeenCalled();
    });
    it("keeps owner remakes, photo references and multiple assets on the styled route", () => {
      for (const request of [
        { ...photo, visualFileIds: ["product"] },
        { ...photo, mediaRegenNote: "Use a diagram" },
        { ...photo, mediaRegenVersion: 1 },
        { ...product, mediaRegenNote: "Use a diagram" },
        { ...product, mediaRegenVersion: 1 },
        { ...product, visualFileIds: ["checkout", "other"] },
      ]) {
        expect(cmoSlotAction(request, [], { picker: true })).toMatchObject({
          kind: "start",
          attempt: "p1",
        });
      }
    });
  });

  it.each(["strategy", "visual", "regeneration", "slot"])(
    "checks the carousel %s again after losing the attachment revision",
    async (changed) => {
      const carousel = piece({
        channel: "linkedin",
        format: "images",
        slides: ["Cover", "Second"],
        media: ["drive/cover.png"],
      });
      const row = carouselRow(carousel);
      jobFindMany.mockResolvedValue([
        {
          id: "job-2",
          idempotencyKey: `cmo-media:version-1:post-1:1:image:${cmoVisualKey(carousel)}:1`,
          status: "SUCCEEDED",
          prompt: "Second",
          error: null,
          asset: { id: "asset-2" },
        },
      ]);
      ensureDriveFile.mockResolvedValueOnce({
        id: "file-2",
        name: "second.png",
        pathname: "drive/second.png",
        mimeType: "image/png",
        size: 20,
      });
      postFindUnique.mockResolvedValueOnce(row).mockResolvedValueOnce({
        ...row,
        revision: 2,
        ...(changed === "strategy" ? { marketingStrategyId: "version-2" } : {}),
        ...(changed === "visual"
          ? { planning: { ...row.planning, visual: "Another scene" } }
          : {}),
        ...(changed === "regeneration"
          ? { planning: { ...row.planning, mediaRegenVersion: 1 } }
          : {}),
        ...(changed === "slot" ? { media: [] } : {}),
      });
      updateSocialPost.mockRejectedValueOnce(new HTTPException(409));
      await advanceCmoMedia(context, [carousel]);
      expect(postFindUnique).toHaveBeenCalledTimes(2);
      expect(updateSocialPost).toHaveBeenCalledTimes(1);
      expect(updateSocialPost.mock.calls[0]?.[0]).toMatchObject({
        expectedMarketingStrategyId: "version-1",
      });
      expect(scheduleSocialPost).not.toHaveBeenCalled();
    },
  );

  it("retries media attach once on 409 conflict with fresh revision instead of aborting the month", async () => {
    const p1 = piece({ id: "post-1", socialPostId: "post-1" });
    const p2 = piece({ id: "post-2", socialPostId: "post-2" });
    jobFindMany.mockResolvedValue([
      {
        id: "job-1",
        idempotencyKey: `cmo-media:version-1:post-1:0:image:${cmoVisualKey(p1)}:1`,
        status: "SUCCEEDED",
        prompt: "prompt",
        error: null,
        asset: { id: "asset-1" },
      },
      {
        id: "job-2",
        idempotencyKey: `cmo-media:version-1:post-2:0:image:${cmoVisualKey(p2)}:1`,
        status: "SUCCEEDED",
        prompt: "prompt",
        error: null,
        asset: { id: "asset-2" },
      },
    ]);
    ensureDriveFile
      .mockResolvedValueOnce({
        id: "file-1",
        name: "asset-1.png",
        pathname: "drive/asset-1.png",
        mimeType: "image/png",
        size: 10,
      })
      .mockResolvedValueOnce({
        id: "file-2",
        name: "asset-2.png",
        pathname: "drive/asset-2.png",
        mimeType: "image/png",
        size: 10,
      });
    postFindUnique
      .mockResolvedValueOnce({
        id: "post-1",
        provider: "x",
        text: "Post one",
        media: [],
        revision: 1,
        status: "DRAFT",
        scheduledAt: new Date(Date.now() + 86_400_000),
        planning: { textAuthored: true },
      })
      .mockResolvedValueOnce({
        id: "post-1",
        provider: "x",
        text: "Post one",
        media: [],
        revision: 2,
        status: "DRAFT",
        scheduledAt: new Date(Date.now() + 86_400_000),
        planning: { textAuthored: true },
      })
      .mockResolvedValueOnce({
        id: "post-2",
        provider: "x",
        text: "Post two",
        media: [],
        revision: 1,
        status: "DRAFT",
        scheduledAt: new Date(Date.now() + 86_400_000),
        planning: { textAuthored: true },
      });
    updateSocialPost
      .mockRejectedValueOnce(
        new HTTPException(409, { message: "Stale revision" }),
      )
      .mockResolvedValueOnce({
        id: "post-1",
        revision: 3,
        media: [{ pathname: "drive/asset-1.png" }],
      })
      .mockResolvedValueOnce({
        id: "post-2",
        revision: 2,
        media: [{ pathname: "drive/asset-2.png" }],
      });

    await advanceCmoMedia(context, [p1, p2]);

    expect(updateSocialPost).toHaveBeenCalledTimes(3);
    expect(updateSocialPost.mock.calls[1]?.[0]).toMatchObject({
      postId: "post-1",
      revision: 2,
    });
    expect(updateSocialPost.mock.calls[2]?.[0]).toMatchObject({
      postId: "post-2",
      revision: 1,
    });
  });

  it("reschedules a past-due same-day draft into a near-future slot instead of leaving it unready", async () => {
    const p1 = piece({
      id: "post-1",
      socialPostId: "post-1",
      format: "post",
      status: "draft",
      media: [],
    });
    postFindUnique.mockResolvedValue({
      id: "post-1",
      provider: "x",
      text: "Already written post",
      media: [],
      revision: 4,
      status: "DRAFT",
      scheduledAt: new Date(Date.now() - 3_600_000),
      planning: { textAuthored: true },
    });
    const before = Date.now();
    await advanceCmoMedia({ ...context, schedulesEveryPost: true }, [p1]);

    expect(scheduleSocialPost).toHaveBeenCalledTimes(1);
    const scheduledAt = scheduleSocialPost.mock.calls[0]?.[0]
      ?.scheduledAt as Date;
    expect(scheduledAt.getTime()).toBeGreaterThanOrEqual(before + 14 * 60_000);
  });

  it("attaches finished media to NEEDS_APPROVAL posts without scheduling them", async () => {
    const p1 = piece({ id: "post-1", socialPostId: "post-1" });
    jobFindMany.mockResolvedValue([
      {
        id: "job-1",
        idempotencyKey: `cmo-media:version-1:post-1:0:image:${cmoVisualKey(p1)}:1`,
        status: "SUCCEEDED",
        prompt: "prompt",
        error: null,
        asset: { id: "asset-1" },
      },
    ]);
    ensureDriveFile.mockResolvedValueOnce({
      id: "file-1",
      name: "asset-1.png",
      pathname: "drive/asset-1.png",
      mimeType: "image/png",
      size: 1234,
    });
    postFindUnique.mockResolvedValueOnce({
      id: "post-1",
      provider: "x",
      text: "Edited caption awaiting approval",
      media: [],
      revision: 3,
      status: "NEEDS_APPROVAL",
      scheduledAt: new Date(Date.now() + 86_400_000),
      planning: { textAuthored: true },
    });
    updateSocialPost.mockResolvedValueOnce({
      id: "post-1",
      revision: 4,
      media: [{ pathname: "drive/asset-1.png" }],
    });

    await advanceCmoMedia(context, [p1]);

    expect(updateSocialPost).toHaveBeenCalledWith(
      expect.objectContaining({
        postId: "post-1",
        revision: 3,
      }),
    );
    expect(updateSocialPost.mock.calls[0]?.[0]).not.toHaveProperty("agent");
    expect(scheduleSocialPost).not.toHaveBeenCalled();
  });

  it("does not attach a remake's result once review replaced the media by hand", async () => {
    const p1 = piece({ id: "post-1", socialPostId: "post-1" });
    jobFindMany.mockResolvedValue([
      {
        id: "job-1",
        idempotencyKey: `cmo-media:version-1:post-1:0:image:${cmoVisualKey(p1)}:1`,
        status: "SUCCEEDED",
        prompt: "prompt",
        error: null,
        asset: { id: "asset-1" },
      },
    ]);
    ensureDriveFile.mockResolvedValueOnce({
      id: "file-1",
      name: "asset-1.png",
      pathname: "drive/asset-1.png",
      mimeType: "image/png",
      size: 1234,
    });
    postFindUnique.mockResolvedValue({
      id: "post-1",
      provider: "x",
      text: "Caption",
      media: [],
      revision: 3,
      status: "DRAFT",
      scheduledAt: new Date(Date.now() + 86_400_000),
      planning: { textAuthored: true, reviewMediaRegenVersion: 0 },
    });

    await advanceCmoMedia(context, [p1]);

    expect(updateSocialPost).not.toHaveBeenCalled();
    expect(scheduleSocialPost).not.toHaveBeenCalled();
  });

  it("skips a piece on deterministic 422 (recording a FAILED attempt) without starving later pieces, while stopping on 429", async () => {
    const p1 = piece({ id: "post-1", socialPostId: "post-1" });
    const p2 = piece({ id: "post-2", socialPostId: "post-2" });
    const p3 = piece({ id: "post-3", socialPostId: "post-3" });
    const p4 = piece({ id: "post-4", socialPostId: "post-4" });
    jobFindMany.mockResolvedValue([]);
    jobs.create.mockClear();
    expectCoreLog("warn", "The image studio refused to start a CMO picture", 2);
    createImageJob
      .mockRejectedValueOnce(new HTTPException(422, { message: "Bad prompt" }))
      .mockResolvedValueOnce({ id: "job-2" })
      .mockRejectedValueOnce(
        new HTTPException(429, { message: "Rate limited" }),
      );

    await advanceCmoMedia(context, [p1, p2, p3, p4]);

    // p1's 422 skipped only p1 and recorded a FAILED attempt row; p2 started; p3's 429 stopped p4.
    expect(createImageJob).toHaveBeenCalledTimes(3);
    expect(jobs.create).toHaveBeenCalledTimes(1);
    expect(jobs.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "FAILED",
          error: "HTTP 422",
        }),
      }),
    );
  });

  it("sends a voiceover to the editor once across all networks, with only selected photos and sections", async () => {
    jobFindMany.mockResolvedValue([]);
    const photos = [
      { fileId: "original", alt: "Coffee bag", kind: "photo" as const },
      { fileId: "home", alt: "Home", kind: "page" as const },
      { fileId: "pricing", alt: "Roast prices", kind: "section" as const },
      { fileId: "legacy", alt: "Unclassified" },
    ];
    brandPictures.mockResolvedValue(photos);
    const short = piece({
      channel: "tiktok",
      format: "video",
      shortFormat: "voiceover",
      visual: "Coffee on the counter.",
      styleReferenceId: "poster",
      script: "The beans are stale. Try the roast of the week.",
      hookLine: "Taste the difference",
      visualFileIds: [
        "original",
        "home",
        "missing",
        "legacy",
        "pricing",
        "original",
      ],
    });
    await advanceCmoMedia({ ...context, connected: new Set(["tiktok"]) }, [
      short,
      piece({
        ...short,
        id: "reel",
        channel: "instagram",
        format: "reel",
        videoOf: short.id,
      }),
      piece({
        ...short,
        id: "copy",
        channel: "youtube",
        format: "short",
        videoOf: short.id,
      }),
    ]);
    expect(createImageJob).not.toHaveBeenCalled();
    expect(createShortVideoJob).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        format: "voiceover",
        script: short.script,
        pictures: { assetIds: [], fileIds: ["original", "pricing"] },
      }),
    );
  });

  it("makes a voiceover without an image brief, references or a brand media lookup", async () => {
    jobFindMany.mockResolvedValue([]);
    brandPictures.mockResolvedValue([
      { fileId: "home", alt: "Home page screenshot", kind: "page" },
      { fileId: "team", alt: "conference booth", kind: "photo" },
    ]);
    await advanceCmoMedia({ ...context, connected: new Set(["tiktok"]) }, [
      piece({
        channel: "tiktok",
        format: "video",
        shortFormat: "voiceover",
        visual: undefined,
        script: "A blank screen? Start with one example.",
        hookLine: "Pick your first example",
      }),
    ]);
    expect(brandPictures).not.toHaveBeenCalled();
    expect(createImageJob).not.toHaveBeenCalled();
    expect(createShortVideoJob).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        format: "voiceover",
        pictures: { assetIds: [], fileIds: [] },
      }),
    );
    expect(createShortVideoJob.mock.calls[0]?.[0]).not.toHaveProperty(
      "direction",
    );
  });

  it("passes owner remake direction only to voiceovers and keeps it out of the script", async () => {
    jobFindMany.mockResolvedValue([]);
    const video = piece({
      channel: "instagram",
      format: "reel",
      shortFormat: "voiceover",
      script: "See each fee before you pay.",
      visual: undefined,
      mediaRegenVersion: 1,
      mediaRegenNote: "  Emphasize the total.  ",
    });
    await advanceCmoMedia(context, [
      video,
      { ...video, id: "tour", shortFormat: "site_tour" },
      { ...video, id: "blank", mediaRegenNote: " " },
    ]);
    expect(createShortVideoJob).toHaveBeenCalledTimes(3);
    expect(createShortVideoJob.mock.calls[0]?.[0]).toMatchObject({
      format: "voiceover",
      script: video.script,
      direction: "Emphasize the total.",
    });
    for (const [job] of createShortVideoJob.mock.calls.slice(1))
      expect(job).not.toHaveProperty("direction");
  });

  it("gets a site tour directly from the page with the real hero as backup", async () => {
    jobFindMany.mockResolvedValue([]);
    brandPictures.mockResolvedValue([
      { fileId: "home", alt: "Home page screenshot", kind: "page" },
      { fileId: "hero", alt: "Hero, Home page", kind: "section" },
      { fileId: "ceo", alt: "Patrick Tobler, CEO", kind: "photo" },
      { fileId: "team-photo", alt: "conference booth", kind: "photo" },
    ]);
    await advanceCmoMedia({ ...context, connected: new Set(["tiktok"]) }, [
      piece({
        channel: "tiktok",
        format: "video",
        shortFormat: "site_tour",
        visual: undefined,
        visualFileIds: ["hero"],
        script:
          "This is NMKR. Mint your first token without writing a smart contract. Open a free account.",
        hookLine: "Mint without writing contracts",
      }),
    ]);
    expect(createImageJob).not.toHaveBeenCalled();
    expect(createShortVideoJob).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        format: "site_tour",
        pictures: { assetIds: [], fileIds: ["hero"] },
      }),
    );
  });

  it("ignores a legacy opening and avoids pulling unselected pictures into a voiceover", async () => {
    const short = piece({
      channel: "tiktok",
      format: "video",
      shortFormat: "voiceover",
      script: "One package is missing. Open paid orders to find the receipt.",
      visual: "Empty mailbox at a front door.",
    });
    jobFindMany.mockResolvedValue([
      {
        id: "still",
        idempotencyKey: `cmo-media:version-1:post-1:0:still:${cmoVisualKey(short)}:1`,
        status: "SUCCEEDED",
        asset: { id: "opening" },
      },
    ]);
    brandPictures.mockResolvedValue([
      { fileId: "logo", alt: "Partner logos", kind: "photo" },
      { fileId: "receipt", alt: "Paid orders", kind: "section" },
    ]);
    await advanceCmoMedia({ ...context, connected: new Set(["tiktok"]) }, [
      short,
    ]);
    expect(createShortVideoJob).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        script: short.script,
        pictures: { assetIds: [], fileIds: [] },
      }),
    );
  });

  describe("a styled picture whose headline changed after it went on", () => {
    const made = (headline: string) =>
      piece({
        styleReferenceId: "01a1e700-0000-7000-8000-000000000001",
        headline,
        status: "scheduled",
        media: ["drive/old.jpg"],
      });
    const oldJob = job({
      visualKey: cmoVisualKey(made("A good token answers")),
    });

    it("is outdated, and stops being so once its new picture is under way", () => {
      const now = made("What does the token grant?");
      expect(cmoPictureOutdated(now, [oldJob])).toBe(true);
      expect(cmoPictureOutdated(made("A good token answers"), [oldJob])).toBe(
        false,
      );
      expect(
        cmoPictureOutdated(now, [
          oldJob,
          job({ id: "job-2", status: "RUNNING", visualKey: cmoVisualKey(now) }),
        ]),
      ).toBe(false);
      // A picture the owner put on, with no job of Core's, stays.
      expect(cmoPictureOutdated(now, [])).toBe(false);
    });

    it("comes off its post, which goes back to a draft at its time, and is made again", async () => {
      jobFindMany.mockResolvedValue([
        {
          id: "job-1",
          idempotencyKey: `cmo-media:version-1:post-1:0:image:${oldJob.visualKey}:1`,
          status: "SUCCEEDED",
          prompt: "prompt",
          error: null,
          asset: { id: "asset-1" },
        },
      ]);
      postUpdateMany.mockResolvedValue({ count: 1 });
      jobCount.mockResolvedValue(0);
      const now = made("What does the token grant?");
      postFindUnique.mockResolvedValueOnce({
        status: "SCHEDULED",
        revision: 1,
        planning: now,
      });
      await advanceCmoMedia(context, [now]);
      expect(postUpdateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: "post-1" }),
          data: expect.objectContaining({ media: [], status: "DRAFT" }),
        }),
      );
      expect(postUpdateMany.mock.calls[0]?.[0].data).not.toHaveProperty(
        "scheduledAt",
      );
      expect(createImageJob).toHaveBeenCalledTimes(1);
      expect(createImageJob.mock.calls[0]?.[0]).toMatchObject({
        idempotencyKey: `cmo-media:version-1:post-1:0:image:${cmoVisualKey(now)}:1`,
      });
      expect(createImageJob.mock.calls[0]?.[0].prompt).toContain(
        '"What does the token grant?"',
      );
    });
  });

  it("tells the check that Core placed the brand's page itself", async () => {
    const shows = piece({
      styleReferenceId: "01a1e700-0000-7000-8000-000000000001",
      headline: "Fresh minted",
      visual: "Hands holding a phone that shows the homepage",
      visualFileIds: ["f-home"],
    });
    jobFindMany.mockResolvedValue([
      {
        id: "job-1",
        idempotencyKey: `cmo-media:version-1:post-1:0:image:${cmoVisualKey(shows)}:1`,
        status: "SUCCEEDED",
        // Legacy in-flight job that explicitly asked the model to leave a panel.
        prompt:
          "Leave one plain, light, empty panel: the brand's real screen is placed there afterwards.",
        error: null,
        asset: { id: "asset-1" },
      },
    ]);
    jobs.findUnique.mockResolvedValue({ error: null });
    jobs.updateMany.mockResolvedValue({ count: 1 });
    checkStyledPicture.mockResolvedValue({
      passes: false,
      costUsd: 0.01,
      verdict: { problems: ["anything"] },
    });
    await advanceCmoMedia(context, [shows]);
    const input = checkStyledPicture.mock.calls[0]?.[0];
    // Legacy in-flight panel jobs still tell QA that Core placed the screen.
    expect(input.scene).toContain("Hands holding a phone");
    expect(input.scene).toContain(PLACED_SCREEN_NOTE);
    expect(input.brandPictures).toHaveLength(1);
  });

  it("does not stamp a browser-frame screen overlay onto new styled pictures without the legacy panel marker", async () => {
    const shows = piece({
      styleReferenceId: "01a1e700-0000-7000-8000-000000000001",
      headline: "Live in minutes",
      visual: "Clean diagram of a token mint flow",
      visualFileIds: ["f-home"],
    });
    jobFindMany.mockResolvedValue([
      {
        id: "job-new",
        idempotencyKey: `cmo-media:version-1:post-1:0:image:${cmoVisualKey(shows)}:1`,
        status: "SUCCEEDED",
        prompt: "Make an original ad for NMKR.",
        error: null,
        asset: { id: "asset-1" },
      },
    ]);
    jobs.findUnique.mockResolvedValue({ error: null });
    jobs.updateMany.mockResolvedValue({ count: 1 });
    checkStyledPicture.mockResolvedValue({
      passes: false,
      costUsd: 0.01,
      verdict: { problems: ["anything"] },
    });
    await advanceCmoMedia(context, [shows]);
    const input = checkStyledPicture.mock.calls[0]?.[0];
    expect(input.scene).not.toContain(PLACED_SCREEN_NOTE);
    expect(input.brandPictures).toHaveLength(0);
  });

  it.each(["print", "product", "panel"])(
    "counts a missing %s toward the feed job's processing limit",
    async (missing) => {
      const { downloadStudioFileReference } = await import(
        "@/services/image-studio-jobs.service"
      );
      if (missing === "print") {
        const { readReferenceImage } = await import(
          "@/services/reference-library.service"
        );
        vi.mocked(readReferenceImage).mockResolvedValueOnce(null);
      } else if (missing === "product") {
        vi.mocked(downloadStudioFileReference).mockRejectedValueOnce(
          new Error("Missing product capture"),
        );
      }
      const styled = piece({ styleReferenceId: "print" });
      jobFindMany.mockResolvedValue([
        {
          id: "missing-reference",
          idempotencyKey: `cmo-media:version-1:post-1:0:image:${cmoVisualKey(styled)}:1`,
          prompt:
            missing === "panel"
              ? "Leave one plain, light, empty panel: the brand's real screen is placed there afterwards."
              : "Show this product",
          status: "SUCCEEDED",
          error: null,
          asset: { id: "asset" },
        },
      ]);
      jobs.findUnique.mockResolvedValue({
        settings: { cmoAttachFailures: 2 },
        workspaceId: "ws-1",
        requestedByUserId: "runner-1",
        workspace: { organizationId: "org-1" },
        referenceFileIds: missing === "product" ? ["checkout"] : [],
      });
      expectCoreLog("warn", "Skipped a CMO piece whose media step threw");
      await advanceCmoMedia(context, [styled]);
      expect(jobs.updateMany).toHaveBeenCalledWith({
        where: { id: "missing-reference" },
        data: {
          error: CMO_ATTACH_FAILED + "brand_check",
          settings: { cmoAttachFailures: 3 },
        },
      });
      if (missing === "product")
        expect(downloadStudioFileReference).toHaveBeenCalledOnce();
      expect(checkStyledPicture).not.toHaveBeenCalled();
      expect(ensureDriveFile).not.toHaveBeenCalled();
    },
  );

  it("keeps one verdict per picture when two passes check it at once", async () => {
    const styledPiece = piece({
      styleReferenceId: "01a1e700-0000-7000-8000-000000000001",
      headline: "Fresh minted",
    });
    jobFindMany.mockResolvedValue([
      {
        id: "job-1",
        idempotencyKey: `cmo-media:version-1:post-1:0:image:${cmoVisualKey(styledPiece)}:1`,
        status: "SUCCEEDED",
        prompt: "prompt",
        error: null,
        asset: { id: "asset-1" },
      },
    ]);
    // The job row: a verdict is written once, where none is stored yet.
    let stored: string | null = null;
    jobs.findUnique.mockImplementation(async () => ({
      error: stored,
      workspaceId: "ws-1",
      requestedByUserId: "runner-1",
      referenceFileIds: [],
      workspace: { organizationId: "org-1" },
    }));
    jobs.updateMany.mockImplementation(async ({ where, data }) => {
      if (where.error === null && stored !== null) return { count: 0 };
      stored = data.error;
      return { count: 1 };
    });
    jobs.update.mockImplementation(async ({ data }) => {
      stored = data.error;
      return { id: "job-1" };
    });
    // Both passes read the job before either decides; the first check
    // passes, the second refuses a moment later.
    let release: () => void = () => {};
    const bothChecking = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    checkStyledPicture.mockImplementation(async () => {
      calls += 1;
      const passes = calls === 1;
      if (calls === 2) release();
      await bothChecking;
      if (!passes) await new Promise((resolve) => setTimeout(resolve, 5));
      return {
        passes,
        costUsd: 0.01,
        verdict: { problems: passes ? [] : ["Extra words"] },
      };
    });
    ensureDriveFile.mockResolvedValue({
      id: "file-1",
      name: "fresh.png",
      pathname: "drive/fresh.png",
      mimeType: "image/png",
      size: 10,
    });
    postFindUnique.mockResolvedValue({
      id: "post-1",
      provider: "x",
      text: "Fresh minted",
      media: [],
      revision: 1,
      status: "DRAFT",
      scheduledAt: null,
      planning: { title: "Fresh minted" },
    });
    updateSocialPost.mockResolvedValue({
      media: [{ pathname: "drive/fresh.png" }],
      revision: 2,
    });

    await Promise.all([
      advanceCmoMedia(context, [styledPiece]),
      advanceCmoMedia(context, [styledPiece]),
    ]);

    // The picture went on its post, and the job says it passed.
    expect(updateSocialPost).toHaveBeenCalled();
    expect(stored).toBe("Style passed: logo bottom-right");
  });

  it("starts each piece's picture once, within the month's limit, from the brand's pictures", async () => {
    jobFindMany.mockResolvedValue([]);
    jobCount.mockResolvedValue(10);
    await advanceCmoMedia(context, [
      piece({ id: "a", socialPostId: "a" }),
      piece({ id: "b", socialPostId: "b", visualFileIds: ["f-photo"] }),
      piece({ id: "c", socialPostId: "c" }),
      piece({ id: "d", socialPostId: "d", visual: undefined }),
    ]);
    // Ten jobs already run in the Project: two more fit of the month's twelve.
    expect(createImageJob).toHaveBeenCalledTimes(2);
    expect(createImageJob.mock.calls[0]?.[0]).toMatchObject({
      userId: "runner-1",
      forCmoMonth: true,
      referenceFileIds: ["f-photo", "f-home"],
      settings: { aspectRatio: "16:9", outputFormat: "jpeg" },
      idempotencyKey: expect.stringMatching(
        /^cmo-media:version-1:a:0:image:[0-9a-f]{10}:1$/,
      ),
    });
    expect(createImageJob.mock.calls[1]?.[0]).toMatchObject({
      referenceFileIds: ["f-photo"],
    });
  });

  it("starts each piece without named pictures at another of the brand's own", async () => {
    jobFindMany.mockResolvedValue([]);
    jobCount.mockResolvedValue(0);
    brandPictures.mockResolvedValue([
      { fileId: "f-home", alt: "Home page screenshot" },
      { fileId: "f-pricing", alt: "Pricing cards, Home page: plans" },
      { fileId: "f-quotes", alt: "Testimonials, Home page: what they say" },
      { fileId: "f-photo", alt: "studio dashboard" },
    ]);
    await advanceCmoMedia(context, [
      piece({ id: "a", socialPostId: "a" }),
      piece({ id: "b", socialPostId: "b" }),
      piece({ id: "c", socialPostId: "c" }),
    ]);
    const used = createImageJob.mock.calls.map(([job]) => job.referenceFileIds);
    expect(used).toEqual([
      ["f-quotes", "f-home"],
      ["f-photo", "f-home"],
      ["f-pricing", "f-home"],
    ]);
  });

  it("makes a styled picture on Muse Image twice before the dearer models", async () => {
    const styled = piece({
      styleReferenceId: "01a1eb53-3608-720e-8fa1-84dcd2eb5ec9",
      headline: "Mint in minutes",
    });
    const models: string[] = [];
    for (let tried = 0; tried < REFERENCE_STYLE_MODELS.length; tried += 1) {
      createImageJob.mockClear();
      jobFindMany.mockResolvedValue(
        Array.from({ length: tried }, (_, at) => ({
          id: `job-${at}`,
          idempotencyKey: `cmo-media:version-1:post-1:0:image:${cmoVisualKey(styled)}:${at + 1}`,
          status: "SUCCEEDED",
          prompt: "prompt",
          error: "Style check: extra words",
          asset: { id: `asset-${at}` },
        })),
      );
      await advanceCmoMedia(context, [styled]);
      models.push(createImageJob.mock.calls[0]?.[0].modelId);
    }
    expect(models).toEqual([
      "muse-image",
      "muse-image",
      "nano-banana-2-1",
      "nano-banana-2-1",
    ]);
  });

  it("never sends a styled picture's screen to the model, and leaves it a panel", async () => {
    jobFindMany.mockResolvedValue([]);
    jobCount.mockResolvedValue(0);
    const style = "01a1eb53-3608-720e-8fa1-84dcd2eb5ec9";
    await advanceCmoMedia(context, [
      piece({ id: "a", socialPostId: "a", styleReferenceId: style }),
      piece({
        id: "b",
        socialPostId: "b",
        styleReferenceId: "01a1eb55-a767-7259-af74-b1d86f203752",
        visualFileIds: ["f-home", "f-unknown"],
      }),
    ]);
    expect(createImageJob.mock.calls[0]?.[0]).toMatchObject({
      referenceLibraryIds: [style],
      referenceFileIds: [],
    });
    expect(createImageJob.mock.calls[0]?.[0].prompt).not.toContain(
      "own picture",
    );
    // Asked to redraw the real homepage, the models cropped or changed it in
    // 8 of 8 tries; stamping it in a grey browser-frame overlay later covered
    // headlines and fee tables on both NMKR and CMO.xyz (2026-12-10). Keep
    // website screenshots out of references AND omit the empty panel while
    // still banning fabricated screens/browsers.
    expect(createImageJob.mock.calls[1]?.[0]).toMatchObject({
      referenceFileIds: [],
    });
    expect(createImageJob.mock.calls[1]?.[0].prompt).not.toContain(
      "Leave one plain, light, empty panel",
    );
    expect(createImageJob.mock.calls[1]?.[0].prompt).not.toContain(
      "own picture",
    );
    // Told only to leave the panel, the models drew their own pages with
    // invented words around it, and ran the headline behind the phone.
    expect(createImageJob.mock.calls[1]?.[0].prompt).toContain(
      "Draw no screen, browser, phone, laptop, monitor or web page",
    );
    expect(createImageJob.mock.calls[0]?.[0].prompt).not.toContain("panel");
  });

  it("keeps attaching finished pictures after the studio refuses a start", async () => {
    const warnings = expectCoreLogWhys(
      "warn",
      "The image studio refused to start a CMO picture",
      ["Image studio refused the generation"],
    );
    const { HTTPException } = await import("hono/http-exception");
    createImageJob.mockRejectedValue(
      new HTTPException(429, {
        message: "Refused: SENTINEL-PROMPT a sunlit bookshop",
      }),
    );
    jobFindMany.mockResolvedValue([
      {
        id: "job-b",
        idempotencyKey: `cmo-media:version-1:b:0:image:${cmoVisualKey(piece())}:1`,
        status: "SUCCEEDED",
        prompt: "prompt",
        asset: { id: "asset-b" },
      },
    ]);
    ensureDriveFile.mockResolvedValue({
      id: "file-b",
      name: "b.jpg",
      pathname: "drive/b.jpg",
      mimeType: "image/jpeg",
      size: 10,
    });
    postFindUnique.mockResolvedValue({
      id: "b",
      provider: "x",
      text: "Written words.",
      media: [],
      revision: 1,
      status: "DRAFT",
      scheduledAt: null,
      planning: {},
    });
    updateSocialPost.mockResolvedValue({ media: [{}], revision: 2 });
    await advanceCmoMedia(context, [
      piece({ id: "a", socialPostId: "a" }),
      piece({ id: "b", socialPostId: "b" }),
    ]);
    expect(createImageJob).toHaveBeenCalledTimes(1);
    expect(updateSocialPost).toHaveBeenCalledWith(
      expect.objectContaining({ postId: "b" }),
    );
    expect(warnings[0]?.event).toMatchObject({
      operation: "cmo_media",
      cmoPieces: [{ id: "a", failure: { errorName: "Error", status: 429 } }],
    });
    // The refusal can quote the prompt; none of it reaches the drain.
    expect(JSON.stringify(coreLogEvents())).not.toContain("SENTINEL-PROMPT");
  });

  it("puts a finished picture on a post Cuso already scheduled, keeping its time", async () => {
    jobFindMany.mockResolvedValue([
      {
        id: "job-b",
        idempotencyKey: `cmo-media:version-1:b:0:image:${cmoVisualKey(piece())}:1`,
        status: "SUCCEEDED",
        prompt: "prompt",
        asset: { id: "asset-b" },
      },
    ]);
    ensureDriveFile.mockResolvedValue({
      id: "file-b",
      name: "b.jpg",
      pathname: "drive/b.jpg",
      mimeType: "image/jpeg",
      size: 10,
    });
    postFindUnique.mockResolvedValue({
      id: "b",
      provider: "x",
      text: "Written words.",
      media: [],
      revision: 3,
      status: "SCHEDULED",
      scheduledAt: new Date(Date.now() + 86_400_000),
      planning: {},
    });
    updateSocialPost.mockResolvedValue({ media: [{}], revision: 4 });
    await advanceCmoMedia(context, [
      piece({ id: "b", socialPostId: "b", status: "scheduled" }),
    ]);
    expect(updateSocialPost).toHaveBeenCalledWith(
      expect.objectContaining({ postId: "b", revision: 3 }),
    );
    expect(updateSocialPost.mock.calls[0]?.[0]).not.toHaveProperty(
      "scheduledAt",
    );
    expect(scheduleSocialPost).not.toHaveBeenCalled();
  });

  it("logs a refused schedule without the post's text", async () => {
    const warnings = expectCoreLogWhys(
      "warn",
      "Could not schedule a CMO Social post",
      ["Social publishing refused the schedule"],
    );
    const { HTTPException } = await import("hono/http-exception");
    scheduleSocialPost.mockRejectedValue(
      new HTTPException(409, { message: "Refused: SENTINEL-POST words" }),
    );
    postFindUnique.mockResolvedValue({
      id: "post-1",
      provider: "x",
      text: "Rewritten words after the picture.",
      revision: 10,
      status: "DRAFT",
      scheduledAt: new Date(Date.now() + 86_400_000),
      planning: {},
    });
    await advanceCmoMedia(context, [piece({ media: ["file-1"] })]);
    expect(warnings[0]?.event).toMatchObject({
      socialPosts: [
        { id: "post-1", failure: { errorName: "Error", status: 409 } },
      ],
    });
    expect(JSON.stringify(coreLogEvents())).not.toContain("SENTINEL-POST");
  });

  it("keeps each refused schedule with its own post on one request", async () => {
    const warnings = expectCoreLog(
      "warn",
      "Could not schedule a CMO Social post",
      2,
    );
    const { HTTPException } = await import("hono/http-exception");
    scheduleSocialPost
      .mockRejectedValueOnce(new HTTPException(409, { message: "Refused" }))
      .mockRejectedValueOnce(new HTTPException(423, { message: "Refused" }));
    postFindUnique.mockImplementation(({ where }: { where: { id: string } }) =>
      Promise.resolve({
        id: where.id,
        provider: "x",
        text: "Rewritten words after the picture.",
        revision: 10,
        status: "DRAFT",
        scheduledAt: new Date(Date.now() + 86_400_000),
        planning: {},
      }),
    );
    const app = new Hono();
    app.use(coreEvlogMiddleware());
    app.post("/cmo/month", async (c) => {
      await advanceCmoMedia(context, [
        piece({ id: "a", socialPostId: "post-a", media: ["file-1"] }),
        piece({ id: "b", socialPostId: "post-b", media: ["file-1"] }),
      ]);
      return c.json({ ok: true });
    });

    await app.request("http://localhost/cmo/month", { method: "POST" });

    expect(warnings[1]?.event.socialPosts).toEqual([
      { id: "post-a", failure: { errorName: "Error", status: 409 } },
      { id: "post-b", failure: { errorName: "Error", status: 423 } },
    ]);
  });

  it("logs a closed reason code for known schedule refusals without copying the error message", async () => {
    const warnings = expectCoreLog(
      "warn",
      "Could not schedule a CMO Social post",
      2,
    );
    scheduleSocialPost
      .mockRejectedValueOnce(
        new HTTPException(400, {
          message: "A social connection is required to schedule a post",
        }),
      )
      .mockRejectedValueOnce(
        new HTTPException(400, {
          message: "Text must be at most 280 characters for X",
        }),
      );
    postFindUnique.mockImplementation(({ where }: { where: { id: string } }) =>
      Promise.resolve({
        id: where.id,
        provider: "x",
        socialConnectionId: null,
        text: "Rewritten words after the picture.",
        revision: 10,
        status: "DRAFT",
        scheduledAt: new Date(Date.now() + 86_400_000),
        planning: {},
      }),
    );
    await advanceCmoMedia(context, [
      piece({ id: "a", socialPostId: "post-a", media: ["file-1"] }),
      piece({ id: "b", socialPostId: "post-b", media: ["file-1"] }),
    ]);

    expect(warnings[0]?.event).toMatchObject({
      socialPosts: [
        {
          id: "post-a",
          failure: { errorName: "Error", status: 400 },
          reason: "missing_connection",
        },
      ],
    });
    expect(warnings[1]?.event).toMatchObject({
      socialPosts: [
        {
          id: "post-b",
          failure: { errorName: "Error", status: 400 },
          reason: "text_too_long",
        },
      ],
    });
  });

  it("attaches the Project's active socialConnectionId when scheduling written drafts that have socialConnectionId: null", async () => {
    const at = new Date(Date.now() + 86_400_000);
    connectionFindMany.mockResolvedValue([
      { id: "conn-x-active", provider: "x" },
      { id: "conn-li-active", provider: "linkedin" },
    ]);
    postFindUnique
      .mockResolvedValueOnce({
        id: "post-x",
        provider: "x",
        socialConnectionId: null,
        text: "Written X post planned before connect.",
        revision: 3,
        status: "DRAFT",
        scheduledAt: at,
        planning: { textAuthored: true },
      })
      .mockResolvedValueOnce({
        id: "post-li",
        provider: "linkedin",
        socialConnectionId: null,
        text: "Written LinkedIn post planned before connect.",
        revision: 5,
        status: "DRAFT",
        scheduledAt: at,
        planning: { textAuthored: true },
      });

    await advanceCmoMedia(
      {
        ...context,
        connected: new Set(["x", "linkedin"]),
        schedulesEveryPost: true,
      },
      [
        piece({
          id: "x-1",
          socialPostId: "post-x",
          channel: "x",
          format: "post",
          visual: undefined,
        }),
        piece({
          id: "li-1",
          socialPostId: "post-li",
          channel: "linkedin",
          format: "post",
          visual: undefined,
        }),
      ],
    );

    expect(connectionFindMany).toHaveBeenCalledTimes(1);
    expect(connectionFindMany).toHaveBeenCalledWith({
      where: { projectId: "project-1", status: "active" },
      orderBy: { createdAt: "asc" },
      select: { id: true, provider: true },
    });
    expect(scheduleSocialPost).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        postId: "post-x",
        revision: 3,
        scheduledAt: at,
        socialConnectionId: "conn-x-active",
      }),
    );
    expect(scheduleSocialPost).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        postId: "post-li",
        revision: 5,
        scheduledAt: at,
        socialConnectionId: "conn-li-active",
      }),
    );
  });

  it("replaces an inactive socialConnectionId with the newest active connection for that provider and preserves an already-active one", async () => {
    const at = new Date(Date.now() + 86_400_000);
    connectionFindMany.mockResolvedValue([
      { id: "conn-x-older-active", provider: "x" },
      { id: "conn-x-newest-active", provider: "x" },
    ]);
    postFindUnique
      .mockResolvedValueOnce({
        id: "post-retired",
        provider: "x",
        socialConnectionId: "conn-x-disconnected",
        text: "Draft bound to an inactive connection.",
        revision: 7,
        status: "DRAFT",
        scheduledAt: at,
        planning: { textAuthored: true },
      })
      .mockResolvedValueOnce({
        id: "post-bound",
        provider: "x",
        socialConnectionId: "conn-x-older-active",
        text: "Draft already bound to an active connection.",
        revision: 9,
        status: "DRAFT",
        scheduledAt: at,
        planning: { textAuthored: true },
      });

    await advanceCmoMedia({ ...context, schedulesEveryPost: true }, [
      piece({
        id: "retired",
        socialPostId: "post-retired",
        format: "post",
        visual: undefined,
      }),
      piece({
        id: "bound",
        socialPostId: "post-bound",
        format: "post",
        visual: undefined,
      }),
    ]);

    expect(scheduleSocialPost).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        postId: "post-retired",
        revision: 7,
        socialConnectionId: "conn-x-newest-active",
      }),
    );
    expect(scheduleSocialPost.mock.calls[1]?.[0]).toMatchObject({
      postId: "post-bound",
      revision: 9,
    });
    expect(scheduleSocialPost.mock.calls[1]?.[0]).not.toHaveProperty(
      "socialConnectionId",
    );
  });

  it("attaches the active TikTok connection when handing a null-connection draft to the owner", async () => {
    connectionFindMany.mockResolvedValue([
      { id: "conn-tt-active", provider: "tiktok" },
    ]);
    postFindUnique.mockResolvedValue({
      id: "post-tt",
      provider: "tiktok",
      socialConnectionId: null,
      text: "Three things nobody tells you about minting.",
      revision: 4,
      status: "DRAFT",
      scheduledAt: new Date(Date.now() + 86_400_000),
      planning: { title: "Minting myths" },
    });
    await advanceCmoMedia(
      { ...context, connected: new Set([...context.connected, "tiktok"]) },
      [
        piece({
          id: "tt-1",
          socialPostId: "post-tt",
          channel: "tiktok",
          format: "video",
          media: ["file-1"],
        }),
      ],
    );
    expect(scheduleSocialPost).not.toHaveBeenCalled();
    expect(postUpdateMany).toHaveBeenCalledWith({
      where: { id: "post-tt", status: "DRAFT", revision: 4 },
      data: {
        status: "NEEDS_APPROVAL",
        revision: { increment: 1 },
        socialConnectionId: "conn-tt-active",
      },
    });
  });

  it("schedules a post that went back to a draft after its picture went on", async () => {
    const at = new Date(Date.now() + 86_400_000);
    postFindUnique.mockResolvedValue({
      id: "post-1",
      provider: "x",
      text: "Rewritten words after the picture.",
      revision: 10,
      status: "DRAFT",
      scheduledAt: at,
      planning: { title: "Book.io's 130,000 NFT books" },
    });
    await advanceCmoMedia(context, [piece({ media: ["file-1"] })]);
    expect(scheduleSocialPost).toHaveBeenCalledWith(
      expect.objectContaining({
        postId: "post-1",
        revision: 10,
        scheduledAt: at,
      }),
    );
    expect(createImageJob).not.toHaveBeenCalled();
  });

  it("schedules a finished words-only post only where Core schedules every post (cmo-v6)", async () => {
    const at = new Date(Date.now() + 86_400_000);
    postFindUnique.mockResolvedValue({
      id: "post-1",
      provider: "x",
      text: "Words that need no picture.",
      revision: 4,
      status: "DRAFT",
      scheduledAt: at,
      planning: { title: "A words-only post" },
    });
    const words = piece({ format: "post", visual: undefined });
    await advanceCmoMedia(context, [words]);
    expect(scheduleSocialPost).not.toHaveBeenCalled();
    await advanceCmoMedia({ ...context, schedulesEveryPost: true }, [words]);
    expect(scheduleSocialPost).toHaveBeenCalledWith(
      expect.objectContaining({ postId: "post-1", revision: 4 }),
    );
    expect(createImageJob).not.toHaveBeenCalled();
  });

  it("hands a finished TikTok video to the owner instead of scheduling it", async () => {
    postFindUnique.mockResolvedValue({
      id: "post-1",
      provider: "tiktok",
      text: "Three things nobody tells you about minting.",
      revision: 4,
      status: "DRAFT",
      scheduledAt: new Date(Date.now() + 86_400_000),
      planning: { title: "Minting myths" },
    });
    await advanceCmoMedia(
      { ...context, connected: new Set([...context.connected, "tiktok"]) },
      [piece({ channel: "tiktok", format: "video", media: ["file-1"] })],
    );
    expect(scheduleSocialPost).not.toHaveBeenCalled();
    expect(postUpdateMany).toHaveBeenCalledWith({
      where: { id: "post-1", status: "DRAFT", revision: 4 },
      data: { status: "NEEDS_APPROVAL", revision: { increment: 1 } },
    });
  });

  it("does not schedule an unwritten draft whose placeholder matches its updated brief or has textAuthored: false", async () => {
    const words = piece({
      channel: "x",
      format: "text",
      media: [],
      visual: undefined,
    });
    postFindUnique.mockResolvedValueOnce({
      id: "post-1",
      provider: "x",
      text: "Updated brief added later",
      revision: 4,
      status: "DRAFT",
      scheduledAt: new Date(Date.now() + 86_400_000),
      planning: {
        title: "Old title placeholder",
        brief: "Updated brief added later",
      },
    });
    await advanceCmoMedia({ ...context, schedulesEveryPost: true }, [words]);
    expect(scheduleSocialPost).not.toHaveBeenCalled();

    postFindUnique.mockResolvedValueOnce({
      id: "post-1",
      provider: "x",
      text: "Old title placeholder",
      revision: 4,
      status: "DRAFT",
      scheduledAt: new Date(Date.now() + 86_400_000),
      planning: {
        title: "Old title placeholder",
        brief: "Updated brief added later",
        textAuthored: false,
      },
    });
    await advanceCmoMedia({ ...context, schedulesEveryPost: true }, [words]);
    expect(scheduleSocialPost).not.toHaveBeenCalled();

    // Legacy stored row: title left in text after brief was added, no textAuthored flag.
    postFindUnique.mockResolvedValueOnce({
      id: "post-1",
      provider: "x",
      text: "Old title placeholder",
      revision: 4,
      status: "DRAFT",
      scheduledAt: new Date(Date.now() + 86_400_000),
      planning: {
        title: "Old title placeholder",
        brief: "Updated brief added later",
      },
    });
    await advanceCmoMedia({ ...context, schedulesEveryPost: true }, [words]);
    expect(scheduleSocialPost).not.toHaveBeenCalled();

    // Explicitly authored caption matching title verbatim IS scheduled.
    const scheduledAt = new Date(Date.now() + 86_400_000);
    postFindUnique.mockResolvedValueOnce({
      id: "post-1",
      provider: "x",
      text: "Old title placeholder",
      revision: 4,
      status: "DRAFT",
      scheduledAt,
      planning: {
        title: "Old title placeholder",
        brief: "Updated brief added later",
        textAuthored: true,
      },
    });
    await advanceCmoMedia({ ...context, schedulesEveryPost: true }, [words]);
    expect(scheduleSocialPost).toHaveBeenCalledWith(
      expect.objectContaining({ postId: "post-1", revision: 4, scheduledAt }),
    );
  });

  it("puts slides on in order and hands back a carousel whose cover failed twice", async () => {
    const carousel = piece({
      channel: "instagram",
      format: "carousel",
      slides: ["Cover", "Step one", "Step two"],
    });
    const key = cmoVisualKey(carousel);
    const row = (slot: number, attempt: number, status: string) => ({
      id: `job-${slot}-${attempt}`,
      idempotencyKey: `cmo-media:version-1:post-1:${slot}:image:${key}:${attempt}`,
      status,
      prompt: "prompt",
      asset: status === "SUCCEEDED" ? { id: `asset-${slot}` } : null,
    });
    jobFindMany.mockResolvedValue([
      row(0, 1, "FAILED"),
      row(1, 1, "SUCCEEDED"),
      row(2, 1, "SUCCEEDED"),
      row(0, 2, "FAILED"),
    ]);
    await advanceCmoMedia(context, [carousel]);
    // Slides 2 and 3 wait for the cover; nothing goes on out of order.
    expect(updateSocialPost).not.toHaveBeenCalled();
    expect(
      cmoMediaState(carousel, [
        job({ visualKey: key, status: "FAILED", assetId: null }),
        job({ visualKey: key, status: "FAILED", assetId: null }),
        job({ visualKey: key, slot: 1 }),
        job({ visualKey: key, slot: 2 }),
      ]),
    ).toBe("failed");
  });

  describe("a talking video on several networks", () => {
    const script =
      "Stop emailing back and forth. Send one booking link and let people pick a time. Try it on your next call.";
    const reel = piece({
      id: "reel",
      socialPostId: "reel",
      channel: "instagram",
      format: "talking_video",
      visual: undefined,
      script,
      presenter: "maya",
      voice: "Sarah",
    });
    const short = {
      ...reel,
      id: "short",
      socialPostId: "short",
      channel: "youtube",
    };
    const key = cmoVisualKey(reel);

    it("is made once for all its posts", async () => {
      jobFindMany.mockResolvedValue([]);
      await advanceCmoMedia(context, [reel, short]);
      expect(createTalkingVideoJob).toHaveBeenCalledTimes(1);
      expect(createTalkingVideoJob.mock.calls[0]?.[0]).toMatchObject({
        script,
        music: true,
        broll: true,
        idempotencyKey: `cmo-media:version-1:video:0:talking:${key}:1`,
      });
    });

    it("waits on every post while the one job runs", async () => {
      jobFindMany.mockResolvedValue([
        {
          id: "job-1",
          idempotencyKey: `cmo-media:version-1:video:0:talking:${key}:1`,
          status: "RUNNING",
          prompt: script,
          asset: null,
        },
      ]);
      await advanceCmoMedia(context, [
        { ...reel, languageCode: "de" },
        { ...short, languageCode: "de" },
      ]);
      expect(createTalkingVideoJob).not.toHaveBeenCalled();
    });

    it("starts a fresh paid job only after an explicit remake of a rejected master", async () => {
      jobFindMany.mockResolvedValue([
        {
          id: "job-1",
          idempotencyKey: `cmo-media:version-1:video:0:talking:${key}:1`,
          status: "FAILED",
          error: VIDEO_REVIEW_FAILED,
          prompt: script,
          asset: null,
        },
      ]);
      await advanceCmoMedia(context, [reel, short]);
      expect(createTalkingVideoJob).not.toHaveBeenCalled();
      const remake = { ...reel, mediaRegenVersion: 1 };
      await advanceCmoMedia(context, [remake]);
      expect(createTalkingVideoJob).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          idempotencyKey: `cmo-media:version-1:video:0:talking:${cmoVisualKey(remake)}:1`,
        }),
      );
    });

    it.each([
      ["the shared job", "video"],
      ["a job started for one post before posts shared it", "reel"],
    ])("goes on every post from %s", async (_name, pieceId) => {
      jobFindMany.mockResolvedValue([
        {
          id: "job-1",
          idempotencyKey: `cmo-media:version-1:${pieceId}:0:talking:${key}:1`,
          status: "SUCCEEDED",
          prompt: script,
          asset: { id: "asset-1" },
        },
      ]);
      ensureDriveFile.mockResolvedValue({
        id: "file-1",
        name: "booking-link.mp4",
        pathname: "drive/booking-link.mp4",
        mimeType: "video/mp4",
        size: 10,
      });
      postFindUnique.mockImplementation(async ({ where }) => ({
        id: where.id,
        provider: where.id === "reel" ? "instagram" : "youtube",
        text: "One link instead of five emails.",
        media: [],
        revision: 1,
        status: "DRAFT",
        scheduledAt: null,
        planning: { title: "Booking link" },
      }));
      updateSocialPost.mockResolvedValue({
        media: [{ pathname: "drive/booking-link.mp4" }],
        revision: 2,
      });
      await advanceCmoMedia(context, [reel, short]);
      expect(createTalkingVideoJob).not.toHaveBeenCalled();
      expect(
        updateSocialPost.mock.calls.map(([input]) => input.postId),
      ).toEqual(["reel", "short"]);
      expect(updateSocialPost.mock.calls[1]?.[0].media).toEqual([
        expect.objectContaining({
          pathname: "drive/booking-link.mp4",
          kind: "video",
        }),
      ]);
    });

    describe("in each network's shape", () => {
      const linkedin = {
        ...reel,
        id: "linkedin",
        socialPostId: "linkedin",
        channel: "linkedin",
      };
      const x = {
        ...reel,
        id: "reel@x",
        socialPostId: "reel@x",
        channel: "x",
        format: "video",
        videoOf: "reel",
        videoOfTalking: true,
      };

      beforeEach(() => {
        jobFindMany.mockResolvedValue([
          {
            id: "job-1",
            idempotencyKey: `cmo-media:version-1:video:0:talking:${key}:1`,
            status: "SUCCEEDED",
            prompt: script,
            asset: { id: "asset-vertical" },
          },
        ]);
        ensureDriveFile.mockImplementation(async ({ assetId }) => ({
          id: `file-${assetId}`,
          name: `${assetId}.mp4`,
          pathname: `drive/${assetId}.mp4`,
          mimeType: "video/mp4",
          size: 10,
        }));
        postFindUnique.mockImplementation(async ({ where }) => ({
          id: where.id,
          provider: "linkedin",
          text: "One link instead of five emails.",
          media: [],
          revision: 1,
          status: "DRAFT",
          scheduledAt: null,
          planning: { title: "Booking link" },
        }));
        updateSocialPost.mockResolvedValue({
          media: [{ pathname: "drive/x.mp4" }],
          revision: 2,
        });
      });

      it("asks Core to cut the shapes it lacks and waits, while the Reel takes the vertical video", async () => {
        jobs.findUnique.mockResolvedValue(null);

        await advanceCmoMedia(context, [reel, linkedin, x]);

        expect(requestVideoShape.mock.calls).toEqual([
          ["job-1", "4:5"],
          ["job-1", "16:9"],
        ]);
        expect(
          updateSocialPost.mock.calls.map(([input]) => input.postId),
        ).toEqual(["reel"]);
      });

      it("keeps the vertical source on every network for referenceShortVideos", async () => {
        await advanceCmoMedia({ ...context, referenceShortVideos: true }, [
          reel,
          linkedin,
          x,
        ]);
        expect(requestVideoShape).not.toHaveBeenCalled();
        expect(
          ensureDriveFile.mock.calls.map(([input]) => input.assetId),
        ).toEqual(["asset-vertical", "asset-vertical", "asset-vertical"]);
      });

      it("puts each finished shape on its own post", async () => {
        jobs.findUnique.mockImplementation(async ({ where }) => {
          const shape = where.projectId_idempotencyKey.idempotencyKey
            .split(":")
            .slice(2)
            .join(":");
          return {
            id: `cut-${shape}`,
            status: "SUCCEEDED",
            asset: { id: `asset-${shape}` },
          };
        });

        await advanceCmoMedia(context, [reel, linkedin, x]);

        expect(requestVideoShape).not.toHaveBeenCalled();
        expect(
          ensureDriveFile.mock.calls.map(([input]) => input.assetId),
        ).toEqual(["asset-vertical", "asset-4:5", "asset-16:9"]);
      });

      it("posts the vertical video when its shape could not be cut", async () => {
        jobs.findUnique.mockResolvedValue({
          id: "cut",
          status: "FAILED",
          asset: null,
        });

        await advanceCmoMedia(context, [linkedin]);

        expect(ensureDriveFile.mock.calls[0]?.[0].assetId).toBe(
          "asset-vertical",
        );
      });

      it("posts the video itself when Core says it needs no cut", async () => {
        jobs.findUnique.mockResolvedValue(null);
        requestVideoShape.mockResolvedValueOnce(false);

        await advanceCmoMedia(context, [linkedin]);

        expect(ensureDriveFile.mock.calls[0]?.[0].assetId).toBe(
          "asset-vertical",
        );
      });

      it("leaves free shape cuts out of the month's job slots", async () => {
        jobs.findUnique.mockResolvedValue(null);

        await advanceCmoMedia(context, [linkedin]);

        expect(jobCount).toHaveBeenCalledWith({
          where: expect.objectContaining({
            NOT: { idempotencyKey: { startsWith: "video-shape:" } },
          }),
        });
      });
    });
  });

  it("takes a video's other shapes for its source's kind, not its own format", () => {
    const xVideo = { channel: "x", format: "video" };
    expect(cmoPieceIsTalking({ ...xVideo, videoOfTalking: true })).toBe(true);
    // A short's or an animated picture's copy, also before shortFormat is set.
    expect(cmoPieceIsTalking({ ...xVideo, videoOfTalking: false })).toBe(false);
    expect(cmoPieceIsTalking(xVideo)).toBe(false);
  });

  it("puts a TikTok's one video on its Reel and Short, starting nothing of their own", async () => {
    const tiktok = piece({
      id: "tt-1",
      socialPostId: "tt-1",
      channel: "tiktok",
      format: "video",
      visual: "A phone screen minting an NFT in three taps",
    });
    const copy = (network: string, format: string) =>
      piece({
        ...tiktok,
        id: `tt-1@${network}`,
        socialPostId: `tt-1@${network}`,
        channel: network,
        format,
        videoOf: "tt-1",
      });
    const key = cmoVisualKey(tiktok);
    jobFindMany.mockResolvedValue([
      {
        id: "job-still",
        idempotencyKey: `cmo-media:version-1:tt-1:0:still:${key}:1`,
        status: "SUCCEEDED",
        prompt: "still",
        asset: { id: "still-asset" },
      },
      {
        id: "job-video",
        idempotencyKey: `cmo-media:version-1:tt-1:0:video:${key}:1`,
        status: "SUCCEEDED",
        prompt: "video",
        asset: { id: "video-asset" },
      },
    ]);
    ensureDriveFile.mockResolvedValue({
      id: "file-1",
      name: "mint.mp4",
      pathname: "drive/mint.mp4",
      mimeType: "video/mp4",
      size: 10,
    });
    postFindUnique.mockImplementation(async ({ where }) => ({
      id: where.id,
      provider: where.id.split("@")[1] ?? "tiktok",
      text: "Mint in three taps.",
      media: [],
      revision: 1,
      status: "DRAFT",
      scheduledAt: null,
      planning: { title: "Mint in three taps" },
    }));
    updateSocialPost.mockResolvedValue({
      media: [{ pathname: "drive/mint.mp4" }],
      revision: 2,
    });
    await advanceCmoMedia(context, [
      copy("instagram", "reel"),
      copy("youtube", "short"),
    ]);
    expect(createImageJob).not.toHaveBeenCalled();
    expect(updateSocialPost.mock.calls.map(([input]) => input.postId)).toEqual([
      "tt-1@instagram",
      "tt-1@youtube",
    ]);
  });

  it("puts a finished picture on its post and schedules it on a connected network", async () => {
    jobFindMany.mockResolvedValue([
      {
        id: "job-1",
        idempotencyKey: `cmo-media:version-1:post-1:0:image:${cmoVisualKey(piece())}:1`,
        status: "SUCCEEDED",
        prompt: "prompt",
        asset: { id: "asset-1" },
      },
    ]);
    ensureDriveFile.mockResolvedValue({
      id: "file-1",
      name: "reader.jpg",
      pathname: "drive/reader.jpg",
      mimeType: "image/jpeg",
      size: 10,
    });
    const at = new Date(Date.now() + 86_400_000);
    postFindUnique.mockResolvedValue({
      id: "post-1",
      provider: "x",
      text: "Book.io sold 130,000 NFT books with Studio.",
      media: [],
      revision: 3,
      status: "DRAFT",
      scheduledAt: at,
      planning: { title: "Book.io's 130,000 NFT books" },
    });
    updateSocialPost.mockResolvedValue({
      media: [{ pathname: "drive/reader.jpg" }],
      revision: 4,
    });
    await advanceCmoMedia(context, [piece()]);
    expect(updateSocialPost).toHaveBeenCalledWith(
      expect.objectContaining({
        postId: "post-1",
        revision: 3,
        media: [
          expect.objectContaining({
            pathname: "drive/reader.jpg",
            kind: "image",
          }),
        ],
      }),
    );
    expect(scheduleSocialPost).toHaveBeenCalledWith(
      expect.objectContaining({ revision: 4, scheduledAt: at }),
    );
    expect(createImageJob).not.toHaveBeenCalled();
  });
});

describe("logoForPicture", () => {
  const plain = (background: string) =>
    sharp({ create: { width: 400, height: 300, channels: 3, background } })
      .jpeg()
      .toBuffer();
  const logo = new Uint8Array([1]);
  const darkLogo = new Uint8Array([2]);

  it("puts the light logo on a dark corner and the dark one on a light corner", async () => {
    expect(
      await logoForPicture(await plain("#0c0c0c"), { logo, darkLogo }),
    ).toBe(darkLogo);
    expect(
      await logoForPicture(await plain("#f4f4f4"), { logo, darkLogo }),
    ).toBe(logo);
  });

  it("keeps the one logo a site has", async () => {
    expect(
      await logoForPicture(await plain("#0c0c0c"), { logo, darkLogo: null }),
    ).toBe(logo);
  });
});

// NMKR's how-to month (2026-11-20): 56 of 69 pictures took an infographic.
describe("a cmo-v8 month's kinds of print", () => {
  const kindOf = new Map([
    ["ref-info-1", "infographic"],
    ["ref-info-2", "infographic"],
    ["ref-poster", "poster"],
    ["ref-poster-2", "poster"],
    ["ref-poster-3", "poster"],
    ["ref-ad", "ad"],
    ["ref-label", "label"],
  ]);
  const at = (
    id: string,
    date: string,
    styleReferenceId: string,
    channel = "x",
  ) => ({
    ...piece({ id, channel, styleReferenceId }),
    date,
    time: "09:00",
  });

  it("are kept only by a cmo-v8 Cuso", () => {
    expect(cmoMakesVariedMonth("cmo-v8")).toBe(true);
    expect(cmoMakesVariedMonth("cmo-v7")).toBe(false);
    expect(cmoMakesVariedMonth(null)).toBe(false);
  });

  it("hold at most one infographic in four pictures", () => {
    expect(cmoInfographicCap(8)).toBe(2);
    expect(cmoInfographicCap(3)).toBe(1);
    const others = [at("a", "2026-11-02", "ref-info-1", "linkedin")];
    const second = at("b", "2026-11-03", "ref-info-2");
    expect(
      cmoPictureStyleProblem([second], others, { kindOf, planned: 4 }),
    ).toContain("b would make 2 infographics in a month of 4 pictures");
    // Eight pictures make room for two; without kinds nothing is counted.
    expect(
      cmoPictureStyleProblem([second], others, { kindOf, planned: 8 }),
    ).toBeNull();
    expect(cmoPictureStyleProblem([second], others)).toBeNull();
  });

  it("give neighbouring pieces on one network different kinds", () => {
    const others = [
      at("a", "2026-11-02", "ref-ad"),
      at("c", "2026-11-04", "ref-poster"),
    ];
    expect(
      cmoPictureStyleProblem([at("b", "2026-11-03", "ref-poster-2")], others, {
        kindOf,
        planned: 12,
      }),
    ).toContain("b and c follow each other on x in one kind of print (poster)");
    // Another network is no neighbour, and a month that already broke the
    // rule keeps it: only what the save brings is refused.
    expect(
      cmoPictureStyleProblem(
        [at("b", "2026-11-03", "ref-poster-2", "linkedin")],
        [...others, at("e", "2026-11-05", "ref-poster-3")],
        { kindOf, planned: 12 },
      ),
    ).toBeNull();
  });

  it("leave a pick the kinds that keep the rules", () => {
    const month = [
      { id: "a", channel: "x", date: "2026-11-02", time: "09:00", kind: "ad" },
      {
        id: "c",
        channel: "x",
        date: "2026-11-04",
        time: "09:00",
        kind: "poster",
      },
      { id: "i", channel: "linkedin", date: "2026-11-02", kind: "infographic" },
    ];
    const piece = { id: "b", channel: "x", date: "2026-11-03", time: "09:00" };
    const howTo = cmoAllowedKinds({
      piece,
      month,
      infographicSuits: false,
      planned: 12,
    });
    expect(howTo).not.toContain("ad");
    expect(howTo).not.toContain("poster");
    expect(howTo).not.toContain("infographic");
    expect(howTo).toContain("label");
    // Numbers may take one while the month is under its cap.
    expect(
      cmoAllowedKinds({ piece, month, infographicSuits: true, planned: 12 }),
    ).toContain("infographic");
    expect(
      cmoAllowedKinds({ piece, month, infographicSuits: true, planned: 4 }),
    ).not.toContain("infographic");
  });
});

// The 16 Nov reference test Patrick picked against production (2026-11-20):
// production's prompt named no trait of the print, sent no logo and five
// colours, and its pictures came out as the same green-on-cream icon diagram.
describe("a styled picture made the way the 16 Nov test made them", () => {
  const traits = {
    kind: "poster",
    era: "1930s",
    technique: "silkscreen, flat colour areas",
    layout: "big figure in the middle, headline band at the foot",
    lettering: "bold condensed sans capitals",
  };
  const poster = (patch: Partial<CmoMediaPiece> = {}) =>
    piece({
      styleReferenceId: "01a1e700-0000-7000-8000-000000000001",
      title: "Tokens and NFTs for everyone",
      headline: "Mint now",
      visual: "A worker stamping a large round token at a press",
      ...patch,
    });

  it("names the print's own traits, draws the logo in, and letters a print's lines", () => {
    const prompt = cmoStylePrompt({
      piece: poster(),
      slot: 0,
      businessName: "nmkr.io",
      colours: ["#11f250", "#37483b", "#1378d1", "#fffefa", "#021205"],
      traits,
      logo: true,
    });
    expect(prompt).toContain(
      "Image 1 is a 1930s poster, used ONLY as a style reference. Copy its technique (silkscreen, flat colour areas) and its lettering (bold condensed sans capitals), and keep its paper and print texture. Compose a new picture around the scene below: none of its figures, objects or drawings.",
    );
    expect(prompt).toContain(
      "Image 2 is nmkr.io's logo. Place it exactly as drawn, exactly once, as part of the design (in a masthead, a footer or a sign)",
    );
    expect(prompt).toContain(
      'Letter "Mint now" large in the reference\'s lettering, spelled exactly, the second line "Tokens and NFTs for everyone" smaller, and "nmkr.io" small at the foot.',
    );
    expect(prompt).toContain(
      "Recolour it in the brand's inks instead of the reference's own colours: #11f250 as the accent, #021205 as the ink, on #fffefa paper.",
    );
    expect(prompt).not.toContain("#1378d1");
    expect(prompt).not.toContain("corner plain");
    expect(prompt.length).toBeLessThan(1300);
  });

  it("letters only the headline on an illustration, and no second line that repeats it", () => {
    const illustration = cmoStylePrompt({
      piece: poster(),
      slot: 0,
      businessName: "nmkr.io",
      colours: [],
      traits: {
        ...traits,
        kind: "illustration",
        era: "unknown",
        lettering: "none",
      },
    });
    expect(illustration).toContain("Image 1 is an illustration, used ONLY");
    expect(illustration).not.toContain("its lettering (");
    expect(illustration).toContain(
      "Signs, papers, screens and objects carry no words; no date, issue number, price, printer's credit, caption, signature or seal.",
    );
    expect(illustration).not.toContain("second line");
    expect(
      cmoStylePrompt({
        piece: poster({ title: "Mint Now, today" }),
        slot: 0,
        businessName: "nmkr.io",
        colours: [],
        traits,
      }),
    ).not.toContain("second line");
  });

  it("picks the accent, ink and paper by role", () => {
    expect(
      cmoStyleInks(["#11f250", "#37483b", "#1378d1", "#fffefa", "#021205"]),
    ).toEqual({ accent: "#11f250", ink: "#021205", paper: "#fffefa" });
    expect(cmoStyleInks(["#ff51ff", "#000000", "#ffffff"])).toEqual({
      accent: "#ff51ff",
      ink: "#000000",
      paper: "#ffffff",
    });
  });

  describe("in a month", () => {
    const context = {
      cuso: {
        projectId: "project-1",
        workspaceId: "ws-1",
        sokoBotId: "bot-1",
        businessName: "nmkr.io",
      },
      versionId: "version-1",
      connected: new Set(["x"]),
    };
    const logoPng = () =>
      sharp({
        create: { width: 40, height: 10, channels: 4, background: "#021205" },
      })
        .png()
        .toBuffer();

    beforeEach(async () => {
      vi.clearAllMocks();
      jobCount.mockResolvedValue(0);
      brandPictures.mockResolvedValue([]);
      createImageJob.mockResolvedValue({ id: "new" });
      styleTraits.mockResolvedValue(traits);
      brandLogo.mockResolvedValue({
        logo: new Uint8Array(await logoPng()),
        dark: null,
        fileId: "f-logo",
      });
    });

    it("sends the reference first and the brand's logo second", async () => {
      jobFindMany.mockResolvedValue([]);
      await advanceCmoMedia(context, [poster()]);
      const input = createImageJob.mock.calls[0]?.[0];
      expect(input.referenceLibraryIds).toEqual([
        "01a1e700-0000-7000-8000-000000000001",
      ]);
      expect(input.referenceFileIds).toEqual(["f-logo"]);
      expect(input.prompt).toContain("Image 1 is a 1930s poster");
      expect(input.prompt).toContain("Image 2 is nmkr.io's logo");
    });

    const finished = (made: CmoMediaPiece) => {
      jobFindMany.mockResolvedValue([
        {
          id: "job-1",
          idempotencyKey: `cmo-media:version-1:post-1:0:image:${cmoVisualKey(made)}:1`,
          status: "SUCCEEDED",
          prompt: "prompt",
          error: null,
          asset: { id: "asset-1" },
        },
      ]);
      let stored: string | null = null;
      jobs.findUnique.mockImplementation(async () => ({
        error: stored,
        workspaceId: "ws-1",
        requestedByUserId: "runner-1",
        referenceFileIds: ["f-logo"],
        workspace: { organizationId: "org-1" },
      }));
      jobs.updateMany.mockImplementation(async ({ data }) => {
        stored = data.error;
        return { count: 1 };
      });
      ensureDriveFile.mockResolvedValue(null);
      return () => stored;
    };

    it("keeps a logo the model drew, and is shown it and the allowed lines", async () => {
      const stored = finished(poster());
      checkStyledPicture.mockResolvedValue({
        passes: true,
        costUsd: 0.01,
        verdict: { problems: [], logo: "correct", plainCorner: null },
      });
      await advanceCmoMedia(context, [poster()]);
      const input = checkStyledPicture.mock.calls[0]?.[0];
      expect(input.logo).toBeInstanceOf(Uint8Array);
      // The logo is not one of the brand's own pictures of its site.
      expect(input.brandPictures).toEqual([]);
      expect(input.lines).toEqual(["Tokens and NFTs for everyone", "nmkr.io"]);
      expect(stored()).toBe("Style passed: logo drawn");
    });

    it("places a missing logo on the plain corner the check found", async () => {
      const stored = finished(poster());
      checkStyledPicture.mockResolvedValue({
        passes: true,
        costUsd: 0.01,
        verdict: { problems: [], logo: "absent", plainCorner: "top-left" },
      });
      await advanceCmoMedia(context, [poster()]);
      expect(stored()).toBe("Style passed: logo top-left");
      expect(cmoPassedLogo("Style passed: logo top-left")).toBe("top-left");
      // A pass stored before this change keeps its lower-right logo.
      expect(cmoPassedLogo("Style passed")).toBe("bottom-right");
      expect(cmoPassedLogo("Style passed: logo drawn")).toBe("drawn");
    });
  });
});

describe("cmo-v9's scene visuals", () => {
  it("are cmo-v9's alone, which keeps cmo-v8's varied month", () => {
    expect(cmoWritesSceneVisuals("cmo-v9")).toBe(true);
    expect(cmoMakesVariedMonth("cmo-v9")).toBe(true);
    expect(cmoWritesSceneVisuals("cmo-v8")).toBe(false);
  });
});

// cmo-v11 (owner, 2026-11-21): the reference lends only its layout, Core
// makes three alternatives of every picture (trimmed from five) and the check
// model picks one.
describe("a cmo-v11 picture", () => {
  const styledPiece = (patch: Partial<CmoMediaPiece> = {}) =>
    piece({
      channel: "instagram",
      styleReferenceId: "01a1e700-0000-7000-8000-000000000001",
      headline: "Mint now",
      title: "Tokens for everyone",
      ...patch,
    });
  const alt = (n: number, patch: Partial<CmoMediaJob> = {}) =>
    job({
      id: `alt-${n}`,
      attempt: `p${n}`,
      visualKey: cmoVisualKey(styledPiece()),
      createdAt: new Date(1000 + n),
      ...patch,
    });

  it("starts three alternatives, waits for all, then asks for a pick", () => {
    const one = styledPiece();
    expect(cmoSlotAction(one, [], { picker: true })).toMatchObject({
      kind: "start",
      attempt: "p1",
    });
    expect(
      cmoSlotAction(one, [alt(1), alt(2)], { picker: true }),
    ).toMatchObject({ kind: "start", attempt: "p3" });
    const three = [1, 2, 3].map((n) => alt(n));
    expect(
      cmoSlotAction(one, [...three.slice(0, 2), alt(3, { status: "RUNNING" })]),
    ).toEqual({ kind: "wait" });
    // Picker mode is read from the jobs themselves, so every caller agrees.
    expect(cmoSlotAction(one, three)).toEqual({ kind: "pick", jobs: three });
    expect(
      cmoSlotAction(one, three, { pick: { chosenJobId: "alt-3" } }),
    ).toEqual({ kind: "attach", job: three[2] });
    // None passed: one remake, then the piece goes back to Cuso.
    expect(
      cmoSlotAction(one, three, { pick: { chosenJobId: null } }),
    ).toMatchObject({ kind: "start", attempt: "r1" });
    const remake = job({
      id: "r",
      attempt: "r1",
      rejected: true,
      visualKey: cmoVisualKey(one),
    });
    expect(
      cmoSlotAction(one, [...three, remake], { pick: { chosenJobId: null } }),
    ).toEqual({ kind: "failed" });
    expect(cmoMediaState(one, three)).toBe("making");
    // The state reads no pick: a remake only starts after one, so a rejected
    // remake still fails the piece and the month moves on to its review.
    expect(cmoMediaState(one, [...three, remake])).toBe("failed");
  });

  it("handles in-flight pieces with legacy 4 or 5 picker alternatives without starting more or crashing", () => {
    const one = styledPiece();
    const five = [1, 2, 3, 4, 5].map((n) => alt(n));
    expect(
      cmoSlotAction(one, [...five.slice(0, 4), alt(5, { status: "RUNNING" })]),
    ).toEqual({ kind: "wait" });
    expect(cmoSlotAction(one, five)).toEqual({ kind: "pick", jobs: five });
    expect(
      cmoSlotAction(one, five, { pick: { chosenJobId: "alt-5" } }),
    ).toEqual({ kind: "attach", job: five[4] });
    expect(cmoPickModel("p4", "4:5")).toBe("muse-image");
    expect(cmoPickModel("p5", "4:5")).toBe("muse-image");
  });

  it("makes all three alternatives on Muse and remakes on Nano Banana 2.1, never Seedream", () => {
    expect(["p1", "p2", "p3"].map((a) => cmoPickModel(a, "4:5"))).toEqual([
      "muse-image",
      "muse-image",
      "muse-image",
    ]);
    expect(cmoPickModel("p3", "16:9")).toBe("muse-image");
    expect(cmoPickModel("r1", "16:9")).toBe("nano-banana-2-1");
  });

  it("borrows the layout as a block map, in the brand's look, with clean headline + brand slots only", () => {
    const prompt = cmoLayoutPrompt({
      piece: styledPiece({ pictureKind: "bold graphic" }),
      slot: 0,
      businessName: "nmkr.io",
      composition: "Headline band on top.",
      pictureStyle: "Flat brand look.",
      logo: true,
    });
    expect(prompt).toContain("Image 1 is a block map of a layout");
    expect(prompt).toContain("Composition: Headline band on top.");
    expect(prompt).toContain("Draw it as a bold graphic. Flat brand look.");
    expect(prompt).toContain("Image 2 is nmkr.io's logo.");
    expect(prompt).toContain(
      'Its text slots take only these words: "Mint now" in the largest slot, spelled exactly, and "nmkr.io" in one small slot; leave every other text slot, label, tagline, number or caption out besides the logo.',
    );
    expect(prompt).not.toContain("Tokens for everyone");
    expect(prompt).not.toMatch(/technique|paper texture|era/);

    const withScreen = cmoLayoutPrompt({
      piece: styledPiece(),
      slot: 0,
      businessName: "nmkr.io",
      composition: "Headline band on top.",
      pictureStyle: "Flat brand look.",
      screen: true,
    });
    expect(withScreen).toContain(
      "Keep the headline in the top quarter, above the panel.",
    );
  });

  it("keeps neighbouring pieces on a network in different picture kinds", () => {
    const calendar = [
      {
        id: "a",
        channel: "x",
        date: "2026-12-01",
        time: "09:00",
        pictureKind: "flat illustration" as const,
      },
      {
        id: "c",
        channel: "x",
        date: "2026-12-03",
        time: "09:00",
        pictureKind: "bold graphic" as const,
      },
      {
        id: "z",
        channel: "linkedin",
        date: "2026-12-02",
        time: "09:00",
        pictureKind: "photographic scene" as const,
      },
    ];
    const b = { id: "b", channel: "x", date: "2026-12-02", time: "09:00" };
    expect(cmoNeighbourlyKind("flat illustration", b, calendar as never)).toBe(
      "photographic scene",
    );
    expect(
      cmoNeighbourlyKind("isometric illustration", b, calendar as never),
    ).toBe("isometric illustration");
  });

  describe("in a month", () => {
    const context = {
      cuso: {
        projectId: "project-1",
        workspaceId: "ws-1",
        sokoBotId: "bot-1",
        businessName: "nmkr.io",
      },
      versionId: "version-1",
      connected: new Set(["instagram"]),
      picksPictures: true,
    };

    beforeEach(() => {
      vi.clearAllMocks();
      jobCount.mockResolvedValue(0);
      brandPictures.mockResolvedValue([]);
      createImageJob.mockResolvedValue({ id: "new" });
      picks.findMany.mockResolvedValue([]);
      brandLogo.mockResolvedValue({ logo: null, dark: null, fileId: null });
    });

    function pendingPicture(
      made: CmoMediaPiece,
      prompt: string,
      refs: string[],
      verdict: string | null,
    ) {
      const key = cmoVisualKey(made);
      jobFindMany.mockResolvedValue([
        {
          id: "legacy-job",
          idempotencyKey: `cmo-media:version-1:post-1:0:image:${key}:p1`,
          status: "SUCCEEDED",
          prompt,
          error: verdict,
          styleLayoutOnly: true,
          createdAt: new Date(1000),
          asset: { id: "legacy-asset" },
        },
      ]);
      picks.findMany.mockResolvedValue([
        {
          pieceId: made.id,
          slot: 0,
          visualKey: key,
          chosenJobId: "legacy-job",
        },
      ]);
      jobs.findUnique.mockResolvedValue({
        error: verdict,
        workspaceId: "ws-1",
        requestedByUserId: "runner-1",
        referenceFileIds: refs,
        workspace: { organizationId: "org-1" },
      });
      jobs.updateMany.mockResolvedValue({ count: 1 });
      checkStyledPicture.mockResolvedValue({
        passes: true,
        costUsd: 0,
        verdict: { problems: [], logo: "absent", plainCorner: "bottom-right" },
      });
      ensureDriveFile.mockResolvedValue({
        id: "delivered",
        name: "post.png",
        pathname: "post.png",
        mimeType: "image/png",
      });
    }

    it("preserves legacy composited product photos on outstanding approved artwork", async () => {
      const made = styledPiece({
        visualFileIds: ["photo-id"],
        socialPostId: undefined,
      });
      brandPictures.mockResolvedValue([
        { fileId: "photo-id", kind: "photo", alt: "Product" },
      ]);
      const oldPrompt = cmoLayoutPrompt({
        piece: made,
        slot: 0,
        screen: true,
        businessName: "nmkr.io",
        composition: null,
        pictureStyle: "Studio",
      });
      pendingPicture(made, oldPrompt, [], "Style passed: logo drawn");
      await advanceCmoMedia(context, [made]);
      const { saveCusoProjectFile } = await import(
        "@/services/cuso-project-files.service"
      );
      const saved = vi.mocked(saveCusoProjectFile).mock.calls.at(-1);
      expect(saved).toBeDefined();
      const center = await sharp(saved![2])
        .extract({ left: 50, top: 65, width: 1, height: 1 })
        .removeAlpha()
        .raw()
        .toBuffer();
      expect([...center]).toEqual([0, 255, 0]);
    });

    it("honors a second line explicitly requested in a stored layout generation during QA", async () => {
      const made = styledPiece({
        headline: "Mint now",
        title: "Tokens for everyone",
      });
      const oldPrompt = cmoLayoutPrompt({
        piece: made,
        slot: 0,
        businessName: "nmkr.io",
        composition: null,
        pictureStyle: "Studio",
      }).replace(
        "spelled exactly, and",
        'spelled exactly, "Tokens for everyone" in a smaller slot and',
      );
      expect(oldPrompt).toContain('"Tokens for everyone" in a smaller slot');
      pendingPicture(made, oldPrompt, [], null);
      ensureDriveFile.mockResolvedValue(null);
      await advanceCmoMedia(context, [made]);
      expect(checkStyledPicture.mock.calls[0]?.[0].lines).toContain(
        "Tokens for everyone",
      );
    });

    it("judges a pending image against its submitted logo after the Project logo changes mid-job", async () => {
      const made = styledPiece({ visualFileIds: ["product"] });
      brandPictures.mockResolvedValue([
        { fileId: "product", kind: "photo", alt: "Bag" },
      ]);
      const replacement = await sharp({
        create: { width: 4, height: 4, channels: 4, background: "#ffffff" },
      })
        .png()
        .toBuffer();
      brandLogo.mockResolvedValue({
        logo: null,
        dark: replacement,
        fileId: "replacement-logo",
      });
      pendingPicture(
        made,
        cmoLayoutPrompt({
          piece: made,
          slot: 0,
          businessName: "nmkr.io",
          composition: null,
          pictureStyle: "Studio",
          logo: true,
          brandPictures: 1,
        }),
        ["original-logo", "product"],
        null,
      );
      ensureDriveFile.mockResolvedValue(null);
      await advanceCmoMedia(context, [made]);
      const input = checkStyledPicture.mock.calls[0]?.[0];
      expect(input.brandPictures).toHaveLength(1);
      expect(input.logo).not.toEqual(replacement);
    });

    it("preserves internal quotation marks in a stored legacy second line during QA", async () => {
      const title = 'Say "yes" to summer';
      const made = styledPiece({ headline: "Summer opens", title });
      const layoutPrompt = cmoLayoutPrompt({
        piece: made,
        slot: 0,
        businessName: "Shop",
        composition: null,
        pictureStyle: "Studio",
      }).replace(
        "spelled exactly, and",
        `spelled exactly, "${title}" in a smaller slot and`,
      );
      pendingPicture(made, layoutPrompt, [], null);
      ensureDriveFile.mockResolvedValue(null);
      await advanceCmoMedia(context, [made]);
      expect(checkStyledPicture.mock.calls[0]?.[0].lines).toContain(title);

      checkStyledPicture.mockClear();
      const stylePrompt = cmoStylePrompt({
        piece: made,
        slot: 0,
        businessName: "Shop",
        colours: [],
        darkSurface: false,
        traits: {
          kind: "poster",
          technique: "screenprint",
          lettering: "bold",
          palette: [],
          composition: "centered",
        } as never,
      });
      pendingPicture(made, stylePrompt, [], null);
      await advanceCmoMedia(context, [made]);
      expect(checkStyledPicture.mock.calls[0]?.[0].lines).toContain(title);
    });

    it("grades against the pinned submission logo snapshot even if logo.png is overwritten under the same Drive ID", async () => {
      const made = styledPiece({});
      const png = async (background: string) =>
        sharp({
          create: { width: 4, height: 4, channels: 4, background },
        })
          .png()
          .toBuffer();
      const original = await png("#ff0000");
      const replacement = await png("#0000ff");
      const snapshotPath =
        "projects/project-1/image-studio/legacy-job-logo.png";
      brandLogo.mockResolvedValue({
        logo: replacement,
        dark: null,
        fileId: "stable-logo",
      });
      readAssetBytesMock.mockImplementation(async (pathname: string) =>
        pathname === snapshotPath ? original : (undefined as never),
      );
      try {
        const prompt = cmoLayoutPrompt({
          piece: made,
          slot: 0,
          businessName: "Store",
          composition: null,
          pictureStyle: "Studio",
          logo: true,
        });
        pendingPicture(made, prompt, ["stable-logo"], null);
        jobs.findUnique.mockResolvedValue({
          error: null,
          workspaceId: "ws-1",
          requestedByUserId: "runner-1",
          prompt,
          settings: { submittedLogoPathname: snapshotPath },
          referenceFileIds: ["stable-logo"],
          brandReferenceCount: 1,
          workspace: { organizationId: "org-1" },
        });
        ensureDriveFile.mockResolvedValue(null);
        await advanceCmoMedia(context, [made]);
        const input = checkStyledPicture.mock.calls[0]?.[0];
        expect(input.logo).toEqual(original);
        expect(input.brandPictures).toEqual([]);
      } finally {
        readAssetBytesMock.mockReset();
      }
    });

    it("loads DESIGN.md only once in loadStyleBrand", async () => {
      const prisma = (await import("@/lib/db/prisma")).default;
      const design = await import("@/lib/design-md-blob");
      const readSpy = vi
        .spyOn(design, "readDesignMdContent")
        .mockResolvedValue("---\ncolors:\n  primary: '#ff6a00'\n---");
      const projectSpy = vi
        .spyOn(prisma.project, "findUnique")
        .mockResolvedValueOnce({
          logo: null,
          designMdUrl: "https://blob.example/DESIGN.md",
        } as never);
      try {
        await loadStyleBrand("project-1");
        expect(readSpy).toHaveBeenCalledTimes(1);
      } finally {
        readSpy.mockRestore();
        projectSpy.mockRestore();
      }
    });

    it("returns null qaProblems from finishCmoChatPicture on Drive save failure and non-null on QA rejection", async () => {
      const qaFail = await finishCmoChatPicture({
        cuso: context.cuso,
        drive: {
          workspaceId: "ws-1",
          organizationId: "org-1",
          userId: "runner-1",
        },
        job: {
          id: "chat-job-1",
          assetId: "asset-1",
          prompt: "layout",
          error: "Style check: extra words beyond the headline",
        },
        styleReferenceId: "01a1e700-0000-7000-8000-000000000001",
        headline: "Mint now",
      });
      expect(qaFail).toEqual({
        passed: false,
        problems: "extra words beyond the headline",
        qaProblems: "extra words beyond the headline",
      });

      ensureDriveFile.mockResolvedValueOnce(null);
      const saveFail = await finishCmoChatPicture({
        cuso: context.cuso,
        drive: {
          workspaceId: "ws-1",
          organizationId: "org-1",
          userId: "runner-1",
        },
        job: {
          id: "chat-job-2",
          assetId: "asset-2",
          prompt: "layout",
          error: "Style passed: logo drawn",
        },
        styleReferenceId: "01a1e700-0000-7000-8000-000000000001",
        headline: "Mint now",
      });
      expect(saveFail).toEqual({
        passed: false,
        problems: "its file could not be saved",
        qaProblems: null,
      });
    });

    it("starts all three alternatives at once, layout only", async () => {
      jobFindMany.mockResolvedValue([]);
      await advanceCmoMedia(context, [styledPiece()]);
      expect(createImageJob).toHaveBeenCalledTimes(3);
      const calls = createImageJob.mock.calls.map(([input]) => input);
      expect(calls.map((input) => input.modelId)).toEqual([
        "muse-image",
        "muse-image",
        "muse-image",
      ]);
      expect(calls.every((input) => input.styleLayoutOnly)).toBe(true);
      expect(calls[0].idempotencyKey).toMatch(/:image:[0-9a-f]{10}:p1$/);
      expect(calls[0].prompt).toContain("Image 1 is a block map of a layout");
      expect(calls[0].monthConcurrency).toBe(25);
    });

    it("checks each alternative, picks among those that passed, records why, and posts the winner", async () => {
      const made = styledPiece({ draft: "Issue a token directly to a buyer." });
      jobFindMany.mockResolvedValue(
        [1, 2, 3].map((n) => ({
          id: `alt-${n}`,
          idempotencyKey: `cmo-media:version-1:post-1:0:image:${cmoVisualKey(made)}:p${n}`,
          status: "SUCCEEDED",
          prompt: "prompt",
          error: null,
          createdAt: new Date(1000 + n),
          asset: { id: `asset-${n}` },
        })),
      );
      const verdicts = new Map<string, string>();
      jobs.findUnique.mockImplementation(async ({ where }) => ({
        error: verdicts.get(where.id) ?? null,
        workspaceId: "ws-1",
        requestedByUserId: "runner-1",
        referenceFileIds: [],
        workspace: { organizationId: "org-1" },
      }));
      jobs.updateMany.mockImplementation(async ({ where, data }) => {
        verdicts.set(where.id, data.error);
        return { count: 1 };
      });
      const passing = new Set(["alt-1", "alt-3"]);
      checkStyledPicture.mockImplementation(async () => ({
        passes: true,
        costUsd: 0.01,
        verdict: { problems: [], logo: "absent", plainCorner: "bottom-right" },
      }));
      // Each job's own verdict: two of the three pass.
      jobs.updateMany.mockImplementation(async ({ where, data }) => {
        verdicts.set(
          where.id,
          passing.has(where.id) ? data.error : "Style check: Extra words",
        );
        return { count: 1 };
      });
      pickBest.mockResolvedValue({
        index: 1,
        reason: "Clearest headline",
        costUsd: 0.02,
      });
      let stored: { chosenJobId: string | null } | null = null;
      picks.createMany.mockImplementation(async ({ data }) => {
        stored ??= data[0];
        return { count: 1 };
      });
      picks.findUnique.mockImplementation(async () => ({
        id: "pick-1",
        ...stored,
      }));
      ensureDriveFile.mockResolvedValue(null);

      await advanceCmoMedia(context, [made]);

      expect(checkStyledPicture).toHaveBeenCalledTimes(3);
      for (const [input] of checkStyledPicture.mock.calls) {
        expect(input.feedPost).toBe(made.draft);
      }
      expect(checkStyledPicture.mock.calls[0]?.[0].layoutOnly).toBe(true);
      expect(pickBest).toHaveBeenCalledTimes(1);
      expect(pickBest.mock.calls[0]?.[0].candidates).toHaveLength(2);
      const row = picks.createMany.mock.calls[0]?.[0].data[0];
      expect(row).toMatchObject({
        pieceId: "post-1",
        slot: 0,
        candidateJobIds: ["alt-1", "alt-2", "alt-3"],
        chosenJobId: "alt-3",
        reason: "Clearest headline",
        costUsd: 0.02,
      });
      // The winner goes to its post.
      expect(ensureDriveFile).toHaveBeenCalledWith(
        expect.objectContaining({ jobId: "alt-3" }),
      );
    });

    it("picks across all 5 legacy in-flight alternatives without starting more jobs", async () => {
      const made = styledPiece();
      jobFindMany.mockResolvedValue(
        [1, 2, 3, 4, 5].map((n) => ({
          id: `alt-${n}`,
          idempotencyKey: `cmo-media:version-1:post-1:0:image:${cmoVisualKey(made)}:p${n}`,
          status: "SUCCEEDED",
          prompt: "prompt",
          error: "Style passed: logo bottom-right",
          styleLayoutOnly: true,
          createdAt: new Date(1000 + n),
          asset: { id: `asset-${n}` },
        })),
      );
      jobs.findUnique.mockResolvedValue({
        error: "Style passed: logo bottom-right",
        workspaceId: "ws-1",
        requestedByUserId: "runner-1",
        referenceFileIds: [],
        workspace: { organizationId: "org-1" },
      });
      pickBest.mockResolvedValue({
        index: 4,
        reason: "Legacy fifth alternative won",
        costUsd: 0.02,
      });
      let stored: { chosenJobId: string | null } | null = null;
      picks.createMany.mockImplementation(async ({ data }) => {
        stored ??= data[0];
        return { count: 1 };
      });
      picks.findUnique.mockImplementation(async () => ({
        id: "pick-legacy",
        ...stored,
      }));
      ensureDriveFile.mockResolvedValue(null);

      await advanceCmoMedia(context, [made]);

      expect(createImageJob).not.toHaveBeenCalled();
      expect(pickBest).toHaveBeenCalledTimes(1);
      expect(pickBest.mock.calls[0]?.[0].candidates).toHaveLength(5);
      expect(picks.createMany.mock.calls[0]?.[0].data[0]).toMatchObject({
        candidateJobIds: ["alt-1", "alt-2", "alt-3", "alt-4", "alt-5"],
        chosenJobId: "alt-5",
      });
      expect(ensureDriveFile).toHaveBeenCalledWith(
        expect.objectContaining({ jobId: "alt-5" }),
      );
    });

    it("judges an r1 remake with layoutOnly: true and passes prior QA failure reasons into its prompt", async () => {
      const made = styledPiece();
      const alts = [1, 2, 3].map((n) => ({
        id: `alt-${n}`,
        idempotencyKey: `cmo-media:version-1:post-1:0:image:${cmoVisualKey(made)}:p${n}`,
        status: "SUCCEEDED",
        prompt: "prompt",
        error: null,
        styleLayoutOnly: true,
        createdAt: new Date(1000 + n),
        asset: { id: `asset-${n}` },
      }));
      jobFindMany.mockResolvedValue(alts);
      const verdicts = new Map<string, string>();
      jobs.findUnique.mockImplementation(async ({ where }) => ({
        error: verdicts.get(where.id) ?? null,
        workspaceId: "ws-1",
        requestedByUserId: "runner-1",
        referenceFileIds: [],
        workspace: { organizationId: "org-1" },
      }));
      jobs.updateMany.mockImplementation(async ({ where, data }) => {
        verdicts.set(where.id, data.error);
        return { count: 1 };
      });
      checkStyledPicture.mockResolvedValue({
        passes: false,
        costUsd: 0.01,
        verdict: {
          problems: ["Extra words beyond headline", "Headline faint"],
          logo: "absent",
          plainCorner: "bottom-right",
        },
      });
      picks.createMany.mockResolvedValue({ count: 1 });
      picks.findUnique.mockResolvedValue({ id: "pick-1", chosenJobId: null });

      await advanceCmoMedia(context, [made]);

      // All 3 failed: the r1 remake starts on Nano Banana 2.1 with the failure feedback.
      expect(createImageJob).toHaveBeenCalledTimes(1);
      expect(createImageJob.mock.calls[0]?.[0]).toMatchObject({
        modelId: "nano-banana-2-1",
        styleLayoutOnly: true,
        idempotencyKey: expect.stringMatching(/:r1$/),
      });
      expect(createImageJob.mock.calls[0]?.[0].prompt).toContain(
        "Previous attempt failed QA for: Extra words beyond headline; Headline faint. Fix those issues while keeping every rule above.",
      );

      // Now when the r1 remake finishes, attachFile checks it with layoutOnly: true!
      checkStyledPicture.mockClear();
      checkStyledPicture.mockResolvedValue({
        passes: true,
        costUsd: 0.01,
        verdict: { problems: [], logo: "absent", plainCorner: "bottom-right" },
      });
      picks.findMany.mockResolvedValue([
        {
          pieceId: made.id,
          slot: 0,
          visualKey: cmoVisualKey(made),
          chosenJobId: null,
        },
      ]);
      jobFindMany.mockResolvedValue([
        ...alts.map((row) => ({ ...row, error: "Style check: Extra words" })),
        {
          id: "remake-1",
          idempotencyKey: `cmo-media:version-1:post-1:0:image:${cmoVisualKey(made)}:r1`,
          status: "SUCCEEDED",
          prompt: "remake prompt",
          error: null,
          styleLayoutOnly: true,
          createdAt: new Date(9000),
          asset: { id: "asset-r1" },
        },
      ]);
      ensureDriveFile.mockResolvedValue(null);

      await advanceCmoMedia(context, [made]);

      expect(checkStyledPicture).toHaveBeenCalledTimes(1);
      expect(checkStyledPicture.mock.calls[0]?.[0]).toMatchObject({
        layoutOnly: true,
        lines: ["nmkr.io"],
      });
    });

    it("passes the carousel slide's own visual (not the piece cover visual) to pickBestPicture", async () => {
      const carousel = styledPiece({
        format: "carousel",
        visual: "Cover hero visual",
        slides: ["Cover scene", "Slide two approval flow"],
        slideHeadlines: ["Cover headline", "Approve in one click"],
        media: ["drive/slide-0.jpg"],
      });
      jobFindMany.mockResolvedValue(
        [1, 2, 3].map((n) => ({
          id: `alt-${n}`,
          idempotencyKey: `cmo-media:version-1:post-1:1:image:${cmoVisualKey(carousel)}:p${n}`,
          status: "SUCCEEDED",
          prompt: "prompt",
          error: "Style passed: logo bottom-right",
          styleLayoutOnly: true,
          createdAt: new Date(1000 + n),
          asset: { id: `asset-${n}` },
        })),
      );
      jobs.findUnique.mockResolvedValue({
        error: "Style passed: logo bottom-right",
        workspaceId: "ws-1",
        requestedByUserId: "runner-1",
        referenceFileIds: [],
        workspace: { organizationId: "org-1" },
      });
      pickBest.mockResolvedValue({
        index: 0,
        reason: "Best slide two visual",
        costUsd: 0.01,
      });
      picks.createMany.mockResolvedValue({ count: 1 });
      picks.findUnique.mockResolvedValue({
        id: "pick-s1",
        chosenJobId: "alt-1",
      });
      ensureDriveFile.mockResolvedValue(null);

      await advanceCmoMedia(context, [carousel]);

      expect(pickBest).toHaveBeenCalledWith(
        expect.objectContaining({
          brief: expect.objectContaining({
            scene: "Slide two approval flow",
            headline: "Approve in one click",
          }),
        }),
      );
    });

    it("sends brand photos (kind: 'photo') as references instead of trapping them in placeScreen", async () => {
      brandPictures.mockResolvedValue([
        { fileId: "f-photo", alt: "espresso pour", kind: "photo" },
        { fileId: "f-home", alt: "Home page screenshot", kind: "page" },
      ]);
      jobFindMany.mockResolvedValue([]);
      const photoPiece = styledPiece({
        visualFileIds: ["f-photo"],
      });

      await advanceCmoMedia(context, [photoPiece]);

      expect(createImageJob).toHaveBeenCalledTimes(3);
      const input = createImageJob.mock.calls[0]?.[0];
      expect(input.referenceFileIds).toEqual(["f-photo"]);
      expect(input.prompt).toContain("Image 2 is nmkr.io's own picture");
      expect(input.prompt).not.toContain("empty panel");
    });

    it("preserves white-only darkLogo for dark-mode brands in logoForPicture, checkStyledPicture, and cmoStyleInks", async () => {
      const darkLogo = new Uint8Array([9, 8, 7]);
      const canvas = await sharp({
        create: { width: 100, height: 100, channels: 3, background: "#09090b" },
      })
        .jpeg()
        .toBuffer();
      expect(await logoForPicture(canvas, { logo: null, darkLogo })).toBe(
        darkLogo,
      );

      expect(
        cmoStyleInks(["#11f250", "#09090b", "#ffffff"], { darkSurface: true }),
      ).toEqual({
        accent: "#11f250",
        ink: "#ffffff",
        paper: "#09090b",
      });
      expect(
        cmoStylePrompt({
          piece: styledPiece(),
          slot: 0,
          businessName: "nmkr.io",
          colours: ["#11f250", "#09090b", "#ffffff"],
          darkSurface: true,
        }),
      ).toContain("on a #09090b dark background");

      // White-only dark logo saved by research is passed to checkStyledPicture.
      const whitePng = await sharp(
        Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="10"><rect width="40" height="10" fill="#ffffff"/></svg>',
        ),
      )
        .png()
        .toBuffer();
      brandLogo.mockResolvedValue({
        logo: null,
        dark: new Uint8Array(whitePng),
        fileId: "f-dark-logo",
      });
      const made = styledPiece();
      jobFindMany.mockResolvedValue([
        {
          id: "job-dark",
          idempotencyKey: `cmo-media:version-1:post-1:0:image:${cmoVisualKey(made)}:r1`,
          status: "SUCCEEDED",
          prompt: "prompt",
          error: null,
          styleLayoutOnly: true,
          createdAt: new Date(1000),
          asset: { id: "asset-dark" },
        },
      ]);
      picks.findMany.mockResolvedValue([
        {
          pieceId: made.id,
          slot: 0,
          visualKey: cmoVisualKey(made),
          chosenJobId: "job-dark",
        },
      ]);
      jobs.findUnique.mockResolvedValue({
        error: null,
        workspaceId: "ws-1",
        requestedByUserId: "runner-1",
        referenceFileIds: ["f-dark-logo"],
        workspace: { organizationId: "org-1" },
      });
      jobs.updateMany.mockResolvedValue({ count: 1 });
      checkStyledPicture.mockResolvedValue({
        passes: true,
        costUsd: 0.01,
        verdict: { problems: [], logo: "correct", plainCorner: null },
      });
      ensureDriveFile.mockResolvedValue(null);

      await advanceCmoMedia(context, [made]);

      expect(checkStyledPicture.mock.calls[0]?.[0].logo).toEqual(
        new Uint8Array(whitePng),
      );
    });

    it("pairs male stock presenter with matching male voice on CMO talking videos", async () => {
      jobFindMany.mockResolvedValue([]);
      const talking = piece({
        id: "reel-jonas",
        socialPostId: "reel-jonas",
        channel: "instagram",
        format: "talking_video",
        visual: undefined,
        script:
          "Stop emailing back and forth. Send one link and let people book a time today.",
        presenter: "jonas",
        voice: "Sarah",
      });

      await advanceCmoMedia(context, [talking]);

      expect(createTalkingVideoJob).toHaveBeenCalledWith(
        expect.objectContaining({
          presenter: { kind: "stock", id: "jonas" },
          voice: "Chris",
        }),
      );
    });

    it("uses the consented owner selfie when set on the project even if a script named a stock presenter", async () => {
      jobFindMany.mockResolvedValue([]);
      hasOwnerPresenter.mockResolvedValueOnce(true);
      const talking = piece({
        id: "reel-owner",
        socialPostId: "reel-owner",
        channel: "instagram",
        format: "talking_video",
        visual: undefined,
        script:
          "Stop emailing back and forth. Send one link and let people book a time today.",
        presenter: "maya",
        voice: "Sarah",
      });

      await advanceCmoMedia(context, [talking]);

      expect(createTalkingVideoJob).toHaveBeenCalledWith(
        expect.objectContaining({
          presenter: expect.objectContaining({
            kind: "file",
            fileId: "selfie-file-1",
          }),
        }),
      );
    });

    it("replaces rather than duplicates retry QA feedback across multiple retries", () => {
      const base = "Draw a bold graphic.";
      const once = withStyleRetryFeedback(base, "Extra words; Headline faint");
      const twice = withStyleRetryFeedback(once, "Logo missing");
      expect(once).toBe(
        "Draw a bold graphic. Previous attempt failed QA for: Extra words; Headline faint. Fix those issues while keeping every rule above.",
      );
      expect(twice).toBe(
        "Draw a bold graphic. Previous attempt failed QA for: Logo missing. Fix those issues while keeping every rule above.",
      );
      expect(
        cmoRetryFeedback(["did not pass", "Extra words", "Extra words"]),
      ).toBe("Extra words");
    });

    it("keeps cmoVisualKey identical for default videoSettings and differentiates non-default settings or regen versions", () => {
      const talking = piece({
        id: "reel-settings",
        channel: "instagram",
        format: "talking_video",
        visual: undefined,
        script: "Stop emailing back and forth.",
        presenter: "maya",
        voice: "Sarah",
      });

      const baseline = cmoVisualKey(talking);
      expect(
        cmoVisualKey({
          ...talking,
          mediaRegenVersion: 0,
          videoSettings: {
            music: true,
            broll: true,
            defaultPresenter: null,
            defaultVoice: null,
          },
        }),
      ).toBe(baseline);
      expect(
        cmoVisualKey({
          ...talking,
          videoSettings: {
            music: false,
            broll: true,
            defaultPresenter: null,
            defaultVoice: null,
          },
        }),
      ).not.toBe(baseline);
      expect(
        cmoVisualKey({
          ...talking,
          mediaRegenVersion: 1,
        }),
      ).not.toBe(baseline);

      const withNote = cmoVisualKey({
        ...talking,
        mediaRegenVersion: 1,
        mediaRegenNote: "Darker background, less text",
      });
      expect(withNote).not.toBe(
        cmoVisualKey({ ...talking, mediaRegenVersion: 1 }),
      );
      expect(
        cmoImagePrompt({
          piece: {
            id: "p1",
            status: "draft",
            channel: "linkedin",
            format: "image_post",
            title: "Launch day",
            visual: "A clean desk with a laptop",
            mediaRegenNote: "Darker background, less text",
            media: [],
          },
          slot: 0,
          businessName: "Acme",
          references: 0,
        }),
      ).toContain(
        "Owner direction for this remake: Darker background, less text.",
      );
    });
  });

  describe("listCmoMediaJobs", () => {
    it("only marks the exact final video review error as rejected in both media reads", async () => {
      const row = {
        id: "job-1",
        idempotencyKey: "cmo-media:ver-1:piece-1:0:short:vis-1:1",
        status: "FAILED",
        error: VIDEO_REVIEW_FAILED,
        prompt: "",
        createdAt: new Date(0),
      };
      jobFindMany.mockResolvedValueOnce([
        row,
        { ...row, error: `${VIDEO_REVIEW_FAILED} Timeout` },
      ]);
      const jobs = await listCmoMediaJobs("proj-1", "ver-1");
      expect(jobs.map((entry) => entry.rejected)).toEqual([true, false]);
      queryRaw.mockResolvedValueOnce([{ ...row, rejected: true }]);
      const compact = await listCmoMediaJobs("proj-1", "ver-1", {
        includePrompts: false,
      });
      expect(queryRaw.mock.calls[0]).toContain(VIDEO_REVIEW_FAILED);
      expect(compact).toEqual(jobs.slice(0, 1));
    });

    it("omits prompts and joins assets in one query when includePrompts is false", async () => {
      const createdAt = new Date("2026-12-06T10:00:00Z");
      queryRaw.mockResolvedValueOnce([
        {
          id: "job-1",
          idempotencyKey: "cmo-media:ver-1:piece-1:0:image:vis-1:p1",
          status: "SUCCEEDED",
          rejected: false,
          styleLayoutOnly: true,
          createdAt,
          assetId: "asset-1",
        },
        {
          id: "job-2",
          idempotencyKey: "cmo-media:ver-1:piece-1:0:image:vis-1:p2",
          status: "SUCCEEDED",
          rejected: true,
          styleLayoutOnly: false,
          createdAt,
          assetId: null,
        },
        {
          id: "job-bad",
          idempotencyKey: "cmo-media:ver-1:piece-1:0:unknown:vis-1:1",
          status: "FAILED",
          rejected: false,
          styleLayoutOnly: false,
          createdAt,
          assetId: null,
        },
        {
          id: "job-cut",
          idempotencyKey: "cmo-media:ver-1:reel-1:0:short:vis-2:h1",
          status: "FAILED",
          rejected: false,
          styleLayoutOnly: false,
          outage: false,
          createdAt,
          settledAt: new Date(createdAt.getTime() + 210_000),
          assetId: null,
        },
        {
          id: "job-judged",
          idempotencyKey: "cmo-media:ver-1:reel-1:0:short:vis-2:h2",
          status: "FAILED",
          rejected: false,
          styleLayoutOnly: false,
          outage: false,
          createdAt,
          settledAt: new Date(createdAt.getTime() + 520_000),
          assetId: null,
        },
      ]);
      const result = await listCmoMediaJobs("proj-1", "ver-1", {
        includePrompts: false,
      });
      expect(jobFindMany).not.toHaveBeenCalled();
      expect(queryRaw).toHaveBeenCalledTimes(1);
      expect(
        result
          .filter((row) => row.step === "short")
          .map(({ id, cutShort }) => ({ id, cutShort })),
      ).toEqual([
        { id: "job-cut", cutShort: true },
        { id: "job-judged", cutShort: false },
      ]);
      expect(result.filter((row) => row.step === "image")).toEqual([
        {
          id: "job-1",
          pieceId: "piece-1",
          slot: 0,
          step: "image",
          visualKey: "vis-1",
          status: "SUCCEEDED",
          assetId: "asset-1",
          falRequestId: null,
          prompt: "",
          rejected: false,
          rejectionReason: null,
          styleLayoutOnly: true,
          outage: false,
          cutShort: false,
          attempt: "p1",
          createdAt,
        },
        {
          id: "job-2",
          pieceId: "piece-1",
          slot: 0,
          step: "image",
          visualKey: "vis-1",
          status: "SUCCEEDED",
          assetId: null,
          falRequestId: null,
          prompt: "",
          rejected: true,
          rejectionReason: null,
          styleLayoutOnly: false,
          outage: false,
          cutShort: false,
          attempt: "p2",
          createdAt,
        },
      ]);
    });
  });

  describe("sanitizeCmoSceneVisual", () => {
    it("applies print look restrictions only to the template, not the editorial photograph", () => {
      const scene = piece({
        visual: "An illustrator inspects a proof with no screens visible.",
        imageTreatment: "photo",
      });
      expect(cmoSceneVisualProblem([scene])).toBeNull();
      expect(
        cmoSceneVisualProblem([{ ...scene, imageTreatment: "template" }]),
      ).toContain("illustrator");
    });
    it("leaves clean scene descriptions untouched", () => {
      const clean =
        "A founder sitting at a wooden workbench holding a brass key";
      expect(sanitizeCmoSceneVisual(clean)).toBe(clean);
    });

    it("strips stray look adjectives and negative text/number clauses while keeping the scene", () => {
      const cases: [string, string][] = [
        [
          "Editorial wide shot of a founder staring at a blank whiteboard covered in half-erased arrows, no numbers, no axis labels.",
          "Wide shot of a founder staring at a blank whiteboard covered in half-erased arrows.",
        ],
        [
          "A sunlit workshop table with a brass compass next to an open leather notebook (no text, no logos).",
          "A sunlit workshop table with a brass compass next to an open leather notebook.",
        ],
        [
          "A clean minimalist editorial illustration of two hands passing a brass key",
          "Two hands passing a brass key",
        ],
        [
          "A split-screen desk: tangled cables on the left, one braided cord on the right; avoid cluttered screens or UI text.",
          "A split-screen desk: tangled cables on the left, one braided cord on the right.",
        ],
      ];

      for (const [input, expected] of cases) {
        const cleaned = sanitizeCmoSceneVisual(input);
        expect(cleaned).toBe(expected);
        expect(cmoVisualLookWords(cleaned)).toEqual([]);
      }
    });

    it("keeps style-only visuals untouched so cmoSceneVisualProblem still rejects empty scenes", () => {
      const styleOnly =
        "Minimalist vintage lithograph on cream paper, dark ink, no text";
      expect(sanitizeCmoSceneVisual(styleOnly)).toBe(styleOnly);
      expect(cmoVisualLookWords(styleOnly).length).toBeGreaterThan(0);
    });
  });

  describe("bounded failure handling for non-HTTPException throws", () => {
    const context = {
      cuso: {
        projectId: "project-1",
        workspaceId: "ws-1",
        sokoBotId: "bot-1",
        businessName: "nmkr.io",
      },
      versionId: "version-1",
      connected: new Set(["x", "instagram"]),
    };

    beforeEach(() => {
      vi.clearAllMocks();
      jobCount.mockResolvedValue(0);
      brandPictures.mockResolvedValue([]);
      brandLogo.mockResolvedValue({ logo: null, dark: null, fileId: null });
      styleTraits.mockResolvedValue(null);
      picks.findMany.mockResolvedValue([]);
      jobs.create.mockResolvedValue({ id: "failed-job" });
      jobs.findUnique.mockResolvedValue(null);
      jobs.updateMany.mockResolvedValue({ count: 1 });
      readAssetBytesMock.mockResolvedValue(undefined as never);
    });

    it("logs safe stage and records FAILED attempts when start throws a plain Error so cmoMediaState converges", async () => {
      const talking = piece({
        id: "reel-missing-photo",
        socialPostId: "reel-missing-photo",
        channel: "instagram",
        format: "talking_video",
        visual: undefined,
        script: "Stop emailing back and forth. Book a time in one click.",
        presenter: "owner",
      });
      const storedRows: Array<{
        id: string;
        idempotencyKey: string;
        status: string;
        prompt: string;
        error: string | null;
        styleLayoutOnly: boolean;
        createdAt: Date;
        asset: { id: string } | null;
      }> = [];
      jobFindMany.mockImplementation(async () => storedRows);
      jobs.create.mockImplementation(async (args) => {
        const data = args?.data;
        const created = {
          id: `failed-${storedRows.length + 1}`,
          idempotencyKey: data?.idempotencyKey ?? "",
          status: data?.status ?? "FAILED",
          prompt: data?.prompt ?? "",
          error: data?.error ?? null,
          styleLayoutOnly: false,
          createdAt: new Date(1000 + storedRows.length),
          asset: null,
        };
        storedRows.push(created);
        return created;
      });
      createTalkingVideoJob.mockRejectedValue(
        new Error("The talking video has no presenter photo: SENTINEL-SCRIPT"),
      );

      const warnings = expectCoreLog(
        "warn",
        "Skipped a CMO piece whose media step threw",
        2,
      );

      // Sync 1 & Sync 2: each throws and records a FAILED attempt row.
      await advanceCmoMedia(context, [talking]);
      await advanceCmoMedia(context, [talking]);
      // Sync 3: attempts exhausted, cmoMediaState is "failed", no further start or warning.
      await advanceCmoMedia(context, [talking]);

      expect(createTalkingVideoJob).toHaveBeenCalledTimes(2);
      expect(storedRows).toHaveLength(2);
      expect(storedRows[0]).toMatchObject({
        status: "FAILED",
        error: "Start failed",
      });
      expect(warnings[0]?.event).toMatchObject({
        pieceId: "reel-missing-photo",
        stage: "start",
        failure: { errorName: "Error" },
      });
      expect(JSON.stringify(coreLogEvents())).not.toContain("SENTINEL-SCRIPT");

      const parsedJobs = await listCmoMediaJobs("project-1", "version-1");
      expect(cmoMediaState(talking, parsedJobs)).toBe("failed");
    });

    it("ignores Prisma unique violation when recording a failed start attempt whose row already exists", async () => {
      const p1 = piece({ id: "post-dup", socialPostId: "post-dup" });
      jobFindMany.mockResolvedValue([]);
      createImageJob.mockRejectedValue(new Error("boom"));
      jobs.create.mockRejectedValue({ code: "P2002" });

      const warnings = expectCoreLog(
        "warn",
        "Skipped a CMO piece whose media step threw",
        1,
      );

      await advanceCmoMedia(context, [p1]);

      expect(warnings[0]?.event).toMatchObject({
        pieceId: "post-dup",
        stage: "start",
      });
    });

    it("logs stage 'meme', retries bounded times, and marks a meme job rejected so cmoMediaState and cmoFailedVisuals converge", async () => {
      const meme = piece({
        id: "post-meme",
        socialPostId: "post-meme",
        angle: "industry_humor",
        headline: "When prod ships on Friday",
        visual: "A developer watching a glowing deploy bar",
      });
      const vKey = cmoVisualKey(meme);
      const dbJobs = [
        {
          id: "job-meme-1",
          idempotencyKey: `cmo-media:version-1:post-meme:0:image:${vKey}:1`,
          status: "SUCCEEDED",
          prompt: "meme prompt",
          error: null as string | null,
          settings: {} as Record<string, unknown>,
          styleLayoutOnly: false,
          createdAt: new Date(1000),
          asset: { id: "asset-meme-1" } as { id: string } | null,
        },
      ];
      jobFindMany.mockImplementation(async () => dbJobs);
      jobs.findUnique.mockImplementation(async ({ where }) => {
        const match = dbJobs.find((entry) => entry.id === where.id);
        return match ? { settings: match.settings, error: match.error } : null;
      });
      jobs.updateMany.mockImplementation(async ({ where, data }) => {
        const match = dbJobs.find((entry) => entry.id === where.id);
        if (match) {
          if (data.settings) match.settings = data.settings;
          if (data.error !== undefined) match.error = data.error;
        }
        return { count: match ? 1 : 0 };
      });
      readAssetBytesMock.mockRejectedValue(
        new Error("Corrupt meme asset: SENTINEL-MEME"),
      );

      const warnings = expectCoreLog(
        "warn",
        "Skipped a CMO piece whose media step threw",
        3,
      );

      // Failures 1 and 2 increment cmoAttachFailures without rejecting yet.
      await advanceCmoMedia(context, [meme]);
      expect(dbJobs[0]?.settings).toEqual({ cmoAttachFailures: 1 });
      expect(dbJobs[0]?.error).toBeNull();

      await advanceCmoMedia(context, [meme]);
      expect(dbJobs[0]?.settings).toEqual({ cmoAttachFailures: 2 });
      expect(dbJobs[0]?.error).toBeNull();

      // Failure 3 marks the job rejected with CMO_ATTACH_FAILED.
      await advanceCmoMedia(context, [meme]);
      expect(dbJobs[0]?.settings).toEqual({ cmoAttachFailures: 3 });
      expect(dbJobs[0]?.error).toBe(`${CMO_ATTACH_FAILED}meme`);

      expect(warnings[0]?.event).toMatchObject({
        pieceId: "post-meme",
        stage: "meme",
        failure: { errorName: "Error" },
      });
      expect(JSON.stringify(coreLogEvents())).not.toContain("SENTINEL-MEME");

      // Next sync starts attempt 2 instead of retrying the broken job-meme-1.
      createImageJob.mockResolvedValueOnce({ id: "job-meme-2" });
      await advanceCmoMedia(context, [meme]);
      expect(createImageJob).toHaveBeenCalledTimes(1);
      expect(createImageJob.mock.calls[0]?.[0].idempotencyKey).toBe(
        `cmo-media:version-1:post-meme:0:image:${vKey}:2`,
      );

      // Once attempt 2 also fails, cmoMediaState is "failed" and cmoFailedVisuals counts it.
      dbJobs.push({
        id: "job-meme-2",
        idempotencyKey: `cmo-media:version-1:post-meme:0:image:${vKey}:2`,
        status: "FAILED",
        prompt: "meme prompt",
        error: "Start failed",
        settings: {},
        styleLayoutOnly: false,
        createdAt: new Date(2000),
        asset: null,
      });
      const parsedJobs = await listCmoMediaJobs("project-1", "version-1");
      expect(parsedJobs[0]?.rejected).toBe(true);
      expect(parsedJobs[0]?.rejectionReason).toBeNull();
      expect(cmoMediaState(meme, parsedJobs)).toBe("failed");
      expect(cmoFailedVisuals(meme, parsedJobs)).toBe(1);
    });

    it("logs stage 'attach' and marks a SUCCEEDED job rejected after 3 attach throws", async () => {
      const p1 = piece({ id: "post-attach", socialPostId: "post-attach" });
      const vKey = cmoVisualKey(p1);
      const dbJob = {
        id: "job-attach-1",
        idempotencyKey: `cmo-media:version-1:post-attach:0:image:${vKey}:1`,
        status: "SUCCEEDED",
        prompt: "prompt",
        error: null as string | null,
        settings: {} as Record<string, unknown>,
        styleLayoutOnly: false,
        createdAt: new Date(1000),
        asset: { id: "asset-attach-1" },
      };
      jobFindMany.mockResolvedValue([dbJob]);
      jobs.findUnique.mockImplementation(async () => ({
        settings: dbJob.settings,
      }));
      jobs.updateMany.mockImplementation(async ({ data }) => {
        if (data.settings) dbJob.settings = data.settings;
        if (data.error !== undefined) dbJob.error = data.error;
        return { count: 1 };
      });
      ensureDriveFile.mockResolvedValue({
        id: "file-1",
        name: "a.jpg",
        pathname: "drive/a.jpg",
        mimeType: "image/jpeg",
        size: 100,
      });
      postFindUnique.mockResolvedValue({
        id: "post-attach",
        provider: "x",
        text: "Hello",
        media: [],
        revision: 1,
        status: "DRAFT",
        scheduledAt: null,
        planning: {},
      });
      updateSocialPost.mockRejectedValue(
        new Error("Unexpected storage failure"),
      );

      const warnings = expectCoreLog(
        "warn",
        "Skipped a CMO piece whose media step threw",
        3,
      );

      await advanceCmoMedia(context, [p1]);
      await advanceCmoMedia(context, [p1]);
      await advanceCmoMedia(context, [p1]);

      expect(warnings[2]?.event).toMatchObject({
        pieceId: "post-attach",
        stage: "attach",
        failure: { errorName: "Error" },
      });
      expect(dbJob.error).toBe(`${CMO_ATTACH_FAILED}attach`);
    });

    it("isolates a repeatedly throwing picker alternative after 3 failures and picks from healthy alternatives", async () => {
      const styled = piece({
        id: "post-pick",
        socialPostId: "post-pick",
        styleReferenceId: "01a1e700-0000-7000-8000-000000000001",
        headline: "Ship faster",
      });
      const vKey = cmoVisualKey(styled);
      const alts = [1, 2, 3].map((n) => ({
        id: `alt-${n}`,
        idempotencyKey: `cmo-media:version-1:post-pick:0:image:${vKey}:p${n}`,
        status: "SUCCEEDED",
        prompt: "prompt",
        error: (n === 1 ? null : "Style passed: logo bottom-right") as
          | string
          | null,
        settings: {} as Record<string, unknown>,
        styleLayoutOnly: true,
        createdAt: new Date(1000 + n),
        asset: { id: `asset-${n}` },
      }));
      jobFindMany.mockImplementation(async () => alts);
      jobs.findUnique.mockImplementation(async ({ where }) => {
        const match = alts.find((entry) => entry.id === where.id);
        return match
          ? {
              error: match.error,
              settings: match.settings,
              workspaceId: "ws-1",
              requestedByUserId: "runner-1",
              referenceFileIds: [],
              workspace: { organizationId: "org-1" },
            }
          : null;
      });
      jobs.updateMany.mockImplementation(async ({ where, data }) => {
        const match = alts.find((entry) => entry.id === where.id);
        if (match) {
          if (data.settings) match.settings = data.settings;
          if (data.error !== undefined) match.error = data.error;
        }
        return { count: match ? 1 : 0 };
      });
      checkStyledPicture.mockRejectedValue(new Error("vision judge crashed"));
      pickBest.mockResolvedValue({
        index: 0,
        reason: "alt-2 won",
        costUsd: 0.01,
      });
      picks.createMany.mockResolvedValue({ count: 1 });
      picks.findUnique.mockResolvedValue({
        id: "pick-1",
        chosenJobId: "alt-2",
      });
      ensureDriveFile.mockResolvedValue(null);

      const warnings = expectCoreLog(
        "warn",
        "Skipped a CMO piece whose media step threw",
        3,
      );
      const pickContext = { ...context, picksPictures: true };

      // 3 failures isolate alt-1 without touching healthy alt-2 and alt-3.
      await advanceCmoMedia(pickContext, [styled]);
      await advanceCmoMedia(pickContext, [styled]);
      await advanceCmoMedia(pickContext, [styled]);

      expect(warnings[0]?.event).toMatchObject({
        pieceId: "post-pick",
        stage: "brand_check",
        part: "style_check",
      });
      expect(JSON.stringify(warnings[0]?.event)).not.toContain(
        "vision judge crashed",
      );
      expect(alts[0]?.error).toBe(`${CMO_ATTACH_FAILED}brand_check`);
      expect(alts[1]?.settings).toEqual({});
      expect(alts[2]?.settings).toEqual({});

      // Pass 4 skips rejected alt-1 and picks cleanly from alt-2 and alt-3.
      await advanceCmoMedia(pickContext, [styled]);
      expect(pickBest).toHaveBeenCalledTimes(1);
      expect(pickBest.mock.calls[0]?.[0].candidates).toHaveLength(2);
      expect(ensureDriveFile).toHaveBeenCalledWith(
        expect.objectContaining({ jobId: "alt-2" }),
      );
    });
  });

  describe("cmo-v38 Stage 5 scheduling and approval safety", () => {
    const stage5Context = {
      cuso: {
        projectId: "project-1",
        workspaceId: "ws-1",
        sokoBotId: "bot-1",
        businessName: "Northwind",
      },
      versionId: "version-1",
      connected: new Set(["x"]),
    };

    it("preserves NEEDS_APPROVAL status when clearing outdated pictures and scopes updates by marketingStrategyId", async () => {
      const oldPiece = piece({
        id: "post-approval",
        socialPostId: "post-approval",
        format: "image",
        styleReferenceId: "01a1e700-0000-7000-8000-000000000001",
        headline: "Old headline",
        media: ["studio/old-image.png"],
        status: "draft",
      });
      const outdated = {
        ...oldPiece,
        headline: "Updated headline that invalidates previous picture",
      };
      jobFindMany.mockResolvedValue([
        {
          id: "old-job",
          idempotencyKey: `cmo-media:version-1:post-approval:0:image:${cmoVisualKey(oldPiece)}:1`,
          status: "SUCCEEDED",
          prompt: "old scene",
          error: null,
          asset: { id: "asset-old" },
        },
      ]);
      postFindUnique.mockResolvedValueOnce({
        status: "NEEDS_APPROVAL",
        revision: 7,
        planning: { ...outdated, humanReview: { status: "approved" } },
      });
      postUpdateMany.mockResolvedValueOnce({ count: 1 });
      // Cap concurrent jobs so advanceCmoMedia stops cleanly right after clearing outdated media.
      jobCount.mockResolvedValue(100);

      await advanceCmoMedia(stage5Context, [outdated]);

      expect(postUpdateMany).toHaveBeenCalledTimes(1);
      expect(postUpdateMany.mock.calls[0]?.[0]).toMatchObject({
        where: {
          id: "post-approval",
          marketingStrategyId: "version-1",
          status: "NEEDS_APPROVAL",
          revision: 7,
        },
        data: {
          status: "NEEDS_APPROVAL",
          media: [],
          planning: { humanReview: null },
        },
      });
    });

    describe("a post a reviewer rewrote and approved", () => {
      const was =
        "Traders swapped 540M last month.\n\nhttps://northwind.example/p";
      const words =
        "Traders swapped 480M in May.\n\nhttps://northwind.example/p";
      const figures = {
        kind: "insight" as const,
        kicker: "540M swapped",
        takeaway: "Volume is not your quote.",
        items: [],
      };
      const made = piece({
        id: "post-reviewed",
        socialPostId: "post-reviewed",
        channel: "linkedin",
        format: "image",
        styleReferenceId: "01a1e700-0000-7000-8000-000000000001",
        imageTreatment: "card",
        headline: "Who can change the price?",
        visual: "A printed order sheet",
        draft: was,
        status: "scheduled",
      });
      const cardsOf = (source: CmoMediaPiece, slots = 1) => {
        const post = createHash("sha256")
          .update("post-reviewed")
          .digest("hex")
          .slice(0, 20);
        const key = cmoVisualKey(source, { card: "fallback" });
        return Array.from(
          { length: slots },
          (_, slot) => `drive/cmo-card-${post}-${slot}-${key}.jpg`,
        );
      };
      const carded = (patch: Partial<CmoMediaPiece> = {}, slots = 1) => {
        const card = { ...made, ...patch };
        return { ...card, media: cardsOf(card, slots) };
      };
      const harnessMade = { ...made, media: ["drive/cmo-h1.jpg"] };
      const deck = {
        format: "images",
        slides: ["First", "Second"],
        slideHeadlines: ["First", "Second"],
      };
      const lettered: [string, CmoMediaPiece][] = [
        ["a card", carded()],
        ["a photo's fallback card", carded({ imageTreatment: "photo" })],
        ["a card with figures in its copy", carded({ feedCopy: figures })],
        ["a carousel", carded(deck, 2)],
      ];

      const postOf = (current: CmoMediaPiece, reviewed: object = {}) => {
        const { media, draft, ...planning } = current;
        return {
          id: "post-reviewed",
          projectId: "project-1",
          marketingStrategyId: "version-1",
          provider: current.channel,
          status: "SCHEDULED" as const,
          revision: 7,
          text: draft ?? "",
          planning: { ...planning, textAuthored: true, ...reviewed },
          media: media.map((pathname) => ({
            pathname,
            fileUrl: `https://blob/${pathname}`,
            name: "picture.jpg",
            mimeType: "image/jpeg",
            kind: "image",
            size: 20,
          })),
        };
      };

      /** The approval of `before` with `text`, as the review stores it. */
      async function approve(
        before: CmoMediaPiece,
        text = words,
        attempt = "h1",
        madeFrom = before,
      ) {
        jobFindMany.mockResolvedValue([
          {
            id: "job-of-the-photo-0a1b2c3d",
            idempotencyKey: `cmo-media:version-1:post-reviewed:0:image:${cmoVisualKey(madeFrom)}:${attempt}`,
            status: "SUCCEEDED",
            prompt: "scene",
            error: null,
            asset: { id: "asset-h1" },
          },
        ]);
        const review = {
          humanReview: {
            status: "approved",
            reviewerName: "Alexa",
            reviewedAt: "2026-12-30T08:32:00.000Z",
            edited: true,
          },
        };
        const { default: db } = await import("@/lib/db/prisma");
        const stamp = await cmoReviewStamp(
          postOf(before),
          { text, planning: postOf(before, review).planning },
          db as never,
        );
        return { ...review, ...stamp };
      }

      /** One production pass over the approved post; its writes to the post. */
      async function produce(now: CmoMediaPiece, reviewed: object, count = 1) {
        postFindUnique.mockResolvedValue(postOf(now, reviewed));
        postUpdateMany.mockReset().mockResolvedValue({ count });
        jobCount.mockResolvedValue(100);
        await advanceCmoMedia(stage5Context, [now]);
        expect(createImageJob).not.toHaveBeenCalled();
        expect(createCreativeHarnessJob).not.toHaveBeenCalled();
        return postUpdateMany.mock.calls.map(([args]) => args.data);
      }

      beforeEach(() => {
        createImageJob.mockClear();
        createCreativeHarnessJob.mockClear();
      });

      it.each(lettered)(
        "letters the reviewer's words on %s in place",
        async (_name, before) => {
          const save = vi.spyOn(feedImages, "saveFeedCard").mockClear();
          const now = { ...before, draft: words };
          const writes = await produce(now, await approve(before));
          expect(writes).toHaveLength(1);
          const [write] = writes;
          expect(Object.keys(write).sort()).toEqual([
            "media",
            "planning",
            "revision",
          ]);
          expect(
            write.media.map((item: { pathname: string }) =>
              item.pathname.split("/").pop(),
            ),
          ).toEqual(
            cardsOf(now, before.media.length).map((path) =>
              path.split("/").pop(),
            ),
          );
          expect(write.planning).toMatchObject({
            humanReview: { status: "approved" },
          });
          expect(write.planning).not.toHaveProperty("reviewedLetteringStale");
          const drawn = save.mock.calls.map(([, , card]) => card);
          expect(drawn.every((card) => card.draft === words)).toBe(true);
          expect(
            JSON.stringify(drawn.map((card) => card.feedCopy)),
          ).not.toContain("540M");
          save.mockRestore();
        },
      );

      it("takes a corrected figure off a photo's label without a new photo", async () => {
        const photo = {
          ...made,
          imageTreatment: "photo" as const,
          feedCopy: figures,
          media: ["drive/scene-0a1b2c3d.jpg"],
        };
        const compose = vi.spyOn(feedImages, "composeFeedPhoto").mockClear();
        const now = { ...photo, draft: words };
        const [write, ...rest] = await produce(
          now,
          await approve(photo, words, "1"),
        );
        expect(rest).toEqual([]);
        expect(compose).toHaveBeenCalledExactlyOnceWith(
          "asset-h1",
          expect.objectContaining({ kicker: undefined }),
        );
        expect(write.media[0].pathname).toMatch(
          /cmo-photo-\w{10}-0a1b2c3d\.png$/,
        );
        expect(checkStyledPicture).not.toHaveBeenCalled();
        compose.mockRestore();
      });

      const unlettered = { ...figures, kicker: "Before you swap" };
      it.each([
        ["a card", carded({ feedCopy: unlettered })],
        [
          "a carousel",
          carded(
            {
              ...deck,
              feedCopy: unlettered,
              slides: ["Mix the ink.", "Print a proof."],
            },
            2,
          ),
        ],
        ["a harness picture", harnessMade],
        [
          "a harness picture on another network",
          { ...harnessMade, channel: "facebook" },
        ],
      ])(
        "keeps %s whose lettering the edit left alone",
        async (_name, before) => {
          const now = { ...before, draft: words };
          expect(await produce(now, await approve(before))).toEqual([]);
        },
      );

      it("keeps it once scheduling tagged its links", async () => {
        const reviewed = await approve(harnessMade);
        const draft = `${words}?utm_source=linkedin&utm_medium=social`;
        expect(await produce({ ...harnessMade, draft }, reviewed)).toEqual([]);
      });

      it("still remakes a picture that was outdated before the approval", async () => {
        const edited = { ...harnessMade, headline: "The owner's headline" };
        const reviewed = await approve(edited, was, "h1", harnessMade);
        expect(reviewed).toMatchObject({ reviewedVisualKey: undefined });
        expect(await produce(edited, reviewed, 0)).toMatchObject([
          { media: [], planning: { humanReview: null } },
        ]);
      });

      const edits: [string, Partial<CmoMediaPiece>][] = [
        ["copy", { draft: "The owner's own words." }],
        ["headline", { headline: "The owner's headline" }],
        ["visual", { visual: "The owner's scene" }],
        ["remake request", { mediaRegenVersion: 1 }],
      ];
      it.each(
        [...lettered, ["a harness picture", harnessMade] as const].flatMap(
          ([name, before]) =>
            edits.map(([edit, later]) => [name, edit, before, later] as const),
        ),
      )("remakes %s after a later %s", async (_name, _edit, before, later) => {
        const reviewed = await approve(before);
        postFindUnique.mockResolvedValue(
          postOf({ ...before, draft: words, ...later }, reviewed),
        );
        postUpdateMany.mockReset().mockResolvedValue({ count: 0 });
        jobCount.mockResolvedValue(100);
        await advanceCmoMedia(stage5Context, [
          { ...before, draft: words, ...later },
        ]);
        expect(postUpdateMany.mock.calls[0]?.[0].data).toMatchObject({
          media: [],
          status: "DRAFT",
          planning: { humanReview: null },
        });
      });
    });

    it("spaces overdue rescheduled posts on the same provider and connection by at least 3 hours", async () => {
      const pastDate = new Date(Date.now() - 60 * 60_000);
      const p1 = piece({
        id: "overdue-1",
        socialPostId: "overdue-1",
        channel: "x",
        format: "post",
        draft: "First overdue post.",
        visual: undefined,
        media: [],
      });
      const p2 = piece({
        id: "overdue-2",
        socialPostId: "overdue-2",
        channel: "x",
        format: "post",
        draft: "Second overdue post.",
        visual: undefined,
        media: [],
      });
      connectionFindMany.mockResolvedValueOnce([
        { id: "conn-x-1", provider: "x" },
      ]);
      postFindUnique
        .mockResolvedValueOnce({
          id: "overdue-1",
          status: "DRAFT",
          revision: 1,
          provider: "x",
          text: "First overdue post.",
          socialConnectionId: "conn-x-1",
          scheduledAt: pastDate,
          media: [],
          planning: {},
        })
        .mockResolvedValueOnce({
          id: "overdue-2",
          status: "DRAFT",
          revision: 1,
          provider: "x",
          text: "Second overdue post.",
          socialConnectionId: "conn-x-1",
          scheduledAt: pastDate,
          media: [],
          planning: {},
        });
      scheduleSocialPost.mockResolvedValue(undefined);

      await advanceCmoMedia(
        {
          ...stage5Context,
          connected: new Set(["x"]),
          schedulesEveryPost: true,
        },
        [p1, p2],
      );

      expect(scheduleSocialPost).toHaveBeenCalledTimes(2);
      const firstAt = scheduleSocialPost.mock.calls[0]?.[0].scheduledAt as Date;
      const secondAt = scheduleSocialPost.mock.calls[1]?.[0]
        .scheduledAt as Date;
      expect(secondAt.getTime() - firstAt.getTime()).toBeGreaterThanOrEqual(
        3 * 60 * 60_000,
      );
    });
  });

  describe("Piece Harness routing", () => {
    const context = {
      cuso: {
        projectId: "project-1",
        workspaceId: "ws-1",
        sokoBotId: "bot-1",
        businessName: "Acme",
      },
      versionId: "version-1",
      connected: new Set<string>(),
    };
    const strategy = {
      contentLanguage: "German",
      offer: {
        what: "Probemonat",
        why: "Ohne Risiko",
        proof: [],
        action: "Jetzt testen",
      },
    };
    const brandBrain = {
      summary: "Bücher online lesen",
      voice: {
        tone: "Direkt",
        examples: ["Dein nächstes Buch wartet."],
        neverSay: ["Jetzt kaufen"],
        do: [],
        dont: [],
      },
      products: [],
      competitors: [],
      audience: [],
      channels: [],
    };

    const videoFile = {
      id: "video-file",
      name: "reel.mp4",
      pathname: "drive/reel.mp4",
      mimeType: "video/mp4",
      size: 10_000,
    };

    it("saves the final narration on a Reel and its copies and reuses the job after the script changes", async () => {
      const reel = piece({
        id: "reel",
        socialPostId: "reel",
        channel: "instagram",
        format: "reel",
        shortFormat: "voiceover",
        hookLine: "Old hook",
        script: "Original narration for the month.",
        draft: "Old caption",
      });
      const rows = [
        reel,
        ...["youtube", "tiktok", "facebook"].map((channel) =>
          piece({
            ...reel,
            channel,
            format:
              channel === "youtube"
                ? "short"
                : channel === "facebook"
                  ? "reel"
                  : "video",
            id: channel,
            socialPostId: channel,
            videoOf: "reel",
            draft: `Old ${channel}`,
          }),
        ),
      ];
      const sourceVisualKey = cmoVisualKey(reel);
      const videoJob = {
        id: "video-1",
        idempotencyKey: `cmo-media:version-1:reel:0:short:${sourceVisualKey}:h1`,
        status: "SUCCEEDED",
        prompt: "A reader",
        error: null,
        createdAt: new Date(0),
        asset: { id: "asset-1" },
      };
      const script =
        "Readers can now take their whole shelf on the train. Here's how to start.";
      const hookLine = "A shelf in your pocket";
      const caption = "Take your library along.";
      jobCount.mockResolvedValue(0);
      jobFindMany.mockResolvedValue([videoJob]);
      readPieceHarnessOutcome.mockResolvedValue({
        mode: "still",
        archetypeUsed: "short_video_harness",
        script,
        hookLine,
        copy: { caption, headline: hookLine },
        seedCaption: reel.draft,
        crossPostCaptions: {
          reel: reel.draft,
          youtube: "Old youtube",
          facebook: "Old facebook",
          tiktok: "Old tiktok",
        },
        visibleText: [hookLine],
        extraSlides: [],
      });
      postFindUnique.mockImplementation(async ({ where }) => {
        const row = rows.find((entry) => entry.id === where.id)!;
        return {
          id: row.id,
          provider: row.channel,
          status: "DRAFT",
          media: [],
          text: row.draft,
          revision: 1,
          planning: row,
        };
      });
      postUpdateMany.mockResolvedValue({ count: 1 });
      updateSocialPost.mockImplementation(async (input) => ({
        ...input,
        revision: 2,
      }));
      ensureDriveFile.mockResolvedValue(videoFile);
      await withHarnessMode("all", () => advanceCmoMedia(context, rows));
      expect(readPieceHarnessOutcome).toHaveBeenCalledOnce();
      expect(postUpdateMany).not.toHaveBeenCalled();
      for (const row of rows) {
        const saved = updateSocialPost.mock.calls.find(
          ([input]) => input.postId === row.id,
        )?.[0];
        if (row.channel === "youtube") {
          expect(saved.text).toMatch(/^.{40,70}\n/);
          expect(saved.text).toContain(caption);
        } else {
          expect(saved.text).toBe(caption);
        }
        expect(saved.media).toMatchObject([{ pathname: videoFile.pathname }]);
        const planning = saved.coAuthoredPlanning(saved.text);
        expect(planning).toMatchObject({
          script,
          hookLine,
          headline: hookLine,
          coAuthored: {
            sourceVisualKey,
            visualKey: cmoVisualKey({ ...row, script, hookLine }),
          },
        });
        expect(planning.coAuthored.visualKey).not.toBe(sourceVisualKey);
        Object.assign(row, {
          script,
          hookLine,
          coAuthored: planning.coAuthored,
          draft: saved.text,
        });
      }
      ensureDriveFile.mockClear();
      ensureDriveFile.mockResolvedValue(null);
      await withHarnessMode("all", () => advanceCmoMedia(context, rows));
      expect(ensureDriveFile).toHaveBeenCalledTimes(4);
      expect(createShortVideoJob).not.toHaveBeenCalled();
      expect(updateSocialPost).toHaveBeenCalledTimes(4);
    });

    const videoCopy = piece({
      id: "copy",
      socialPostId: "copy",
      channel: "tiktok",
      format: "video",
      videoOf: "reel",
      shortFormat: "voiceover",
      script: "Original narration for the month.",
      draft: "Edited by the owner",
    });
    const videoOutcome = {
      mode: "still",
      archetypeUsed: "short_video_harness",
      script: "Final narration for the month.",
      hookLine: "Final hook",
      copy: { caption: "New caption" },
      seedCaption: "Original",
      visibleText: ["Final hook"],
      extraSlides: [],
    };

    function finishedVideo(
      copy = videoCopy,
      step: "short" | "talking" = "short",
    ) {
      jobCount.mockResolvedValue(0);
      jobFindMany.mockResolvedValue([
        {
          id: "video-1",
          idempotencyKey: `cmo-media:version-1:${step === "talking" ? "video" : "reel"}:0:${step}:${cmoVisualKey(copy)}:h1`,
          status: "SUCCEEDED",
          prompt: "A reader",
          error: null,
          createdAt: new Date(0),
          asset: { id: "asset-1" },
        },
      ]);
      postFindUnique.mockResolvedValue({
        id: copy.id,
        provider: copy.channel,
        text: copy.draft,
        status: "DRAFT",
        planning: copy,
        media: [],
        revision: 2,
      });
      ensureDriveFile.mockResolvedValue(videoFile);
      updateSocialPost.mockImplementation(async (input) => ({
        ...input,
        revision: input.revision + 1,
      }));
    }

    it.each([
      { copy: "Original on TikTok" },
      { copy: null },
      { reel: "Original" },
      undefined,
    ])(
      "preserves an edited caption but stamps the video with snapshot %j",
      async (crossPostCaptions) => {
        finishedVideo();
        readPieceHarnessOutcome.mockResolvedValueOnce({
          ...videoOutcome,
          crossPostCaptions,
        });
        await withHarnessMode("all", () =>
          advanceCmoMedia(context, [videoCopy]),
        );
        expect(updateSocialPost).toHaveBeenCalledOnce();
        const [update] = updateSocialPost.mock.calls[0]!;
        expect(update).not.toHaveProperty("text");
        expect(update.media).toMatchObject([{ pathname: videoFile.pathname }]);
        expect(update.coAuthoredPlanning(videoCopy.draft)).toMatchObject({
          script: videoOutcome.script,
          hookLine: videoOutcome.hookLine,
          coAuthored: {
            sourceVisualKey: cmoVisualKey(videoCopy),
            visualKey: cmoVisualKey({ ...videoCopy, ...videoOutcome }),
          },
        });
      },
    );

    it("fills an explicitly empty parent caption on a shared talking video", async () => {
      const parent = piece({
        channel: "instagram",
        format: "talking_video",
        socialPostId: "parent",
        id: "parent",
        script: "Original narration for the month.",
        draft: "",
      });
      finishedVideo(parent, "talking");
      readPieceHarnessOutcome.mockResolvedValueOnce({
        ...videoOutcome,
        crossPostCaptions: { parent: null },
      });
      await withHarnessMode("all", () => advanceCmoMedia(context, [parent]));
      expect(updateSocialPost).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          postId: "parent",
          text: videoOutcome.copy.caption,
          coAuthoredPlanning: expect.any(Function),
          media: [expect.objectContaining({ pathname: videoFile.pathname })],
        }),
      );
    });

    it("rechecks ownership after a conflict and still attaches the sibling", async () => {
      const sibling = { ...videoCopy, id: "other", socialPostId: "other" };
      finishedVideo();
      readPieceHarnessOutcome.mockResolvedValueOnce({
        ...videoOutcome,
        crossPostCaptions: { copy: "Seed", other: "Seed" },
      });
      postFindUnique.mockImplementation(async ({ where }) => ({
        id: where.id,
        provider: videoCopy.channel,
        text:
          where.id === "copy" && updateSocialPost.mock.calls.length
            ? "Owner edit during save"
            : "Seed",
        revision: updateSocialPost.mock.calls.length + 1,
        status: "DRAFT",
        media: [],
        planning: videoCopy,
      }));
      updateSocialPost.mockRejectedValueOnce(new HTTPException(409));
      await withHarnessMode("all", () =>
        advanceCmoMedia(context, [videoCopy, sibling]),
      );
      const writes = updateSocialPost.mock.calls.map(([input]) => input);
      expect(writes).toHaveLength(3);
      expect(writes[0]).toMatchObject({ revision: 1, text: "New caption" });
      expect(writes[1]).toMatchObject({
        postId: "copy",
        revision: 2,
        coAuthoredPlanning: expect.any(Function),
      });
      expect(writes[1]).not.toHaveProperty("text");
      expect(writes[2]).toMatchObject({ postId: "other", text: "New caption" });
      expect(jobs.updateMany).not.toHaveBeenCalled();
    });

    it.each([null, { ...videoOutcome, script: undefined }])(
      "retries missing or incomplete video outcomes once per sync and then rejects the source",
      async (outcome) => {
        finishedVideo();
        readPieceHarnessOutcome.mockResolvedValue(outcome);
        for (let failures = 0; failures < 3; failures++) {
          jobs.findUnique.mockResolvedValueOnce({
            settings: { cmoAttachFailures: failures },
          });
          await withHarnessMode("all", () =>
            advanceCmoMedia(context, [
              videoCopy,
              { ...videoCopy, id: "other", socialPostId: "other" },
            ]),
          );
        }
        expect(readPieceHarnessOutcome).toHaveBeenCalledTimes(3);
        expect(jobs.updateMany).toHaveBeenCalledTimes(3);
        expect(jobs.updateMany.mock.calls[0]?.[0].data).not.toHaveProperty(
          "error",
        );
        expect(jobs.updateMany.mock.calls[2]?.[0]).toMatchObject({
          where: { id: "video-1" },
          data: { error: "Attach failed: video_outcome" },
        });
        expect(ensureDriveFile).not.toHaveBeenCalled();
        expect(updateSocialPost).not.toHaveBeenCalled();
      },
    );

    it("rejects newly prohibited lettering on a later beat before attachment", async () => {
      finishedVideo();
      readPieceHarnessOutcome.mockResolvedValueOnce({
        ...videoOutcome,
        visibleText: [videoOutcome.hookLine, "Jetzt kaufen"],
      });
      await withHarnessMode("all", () =>
        advanceCmoMedia({ ...context, cuso: { ...context.cuso, brandBrain } }, [
          videoCopy,
        ]),
      );
      expect(updateSocialPost).not.toHaveBeenCalled();
      expect(jobs.updateMany.mock.calls[0]?.[0].data.error).toMatch(
        /Jetzt kaufen/i,
      );
    });

    it.each(["image", "reel"])(
      "passes the brand and recent same-channel work into a scoped %s job",
      async (format) => {
        const current = piece({
          channel: "instagram",
          format,
          draft: "Dieser Entwurf",
          date: "2026-12-18",
          ...(format === "reel"
            ? {
                shortFormat: "voiceover",
                script: "So findest du ein neues Buch.",
                languageCode: "en",
              }
            : {}),
        });
        const previous = piece({
          ...current,
          id: "previous",
          status: "scheduled",
          draft: "Dein altes Buch",
          date: "2026-12-16",
        });
        const recent = piece({
          ...previous,
          id: "ready",
          status: "draft",
          draft: "Dein neues Buch",
          media: ["cover.jpg"],
          date: "2026-12-17",
        });
        jobCount.mockResolvedValue(0);
        jobFindMany.mockResolvedValueOnce([]);
        if (format === "reel") {
          postFindMany.mockResolvedValueOnce([
            { id: current.id, provider: "instagram", text: current.draft },
            { id: "parked", provider: "tiktok", text: "Mein Entwurf" },
            { id: "empty", provider: "youtube", text: "" },
          ]);
        }
        await withHarnessMode("all", () =>
          advanceCmoMedia(
            {
              ...context,
              cuso: { ...context.cuso, brandBrain },
              strategy,
              // A short video starts only where its whole run fits: a sync.
              harnessChain: {
                startedAtMs: Date.now(),
                lambdaBudgetMs: 680_000,
              },
              pieceEntryIds: new Map([[current.id, "calendar-1"]]),
              channelHistory: [
                {
                  ...previous,
                  id: "published",
                  status: "published",
                  draft: "Gestern",
                },
                { ...previous, draft: "Duplicate record" },
              ],
              allPieces: [
                current,
                previous,
                recent,
                { ...previous, id: "skipped", status: "skipped" },
                { ...previous, id: "future", date: "2026-12-30" },
                { ...previous, id: "elsewhere", channel: "facebook" },
                {
                  ...previous,
                  id: "unwritten",
                  status: "idea",
                  draft: undefined,
                },
              ],
            },
            [current],
          ),
        );
        const [input] = (
          format === "image" ? createCreativeHarnessJob : createShortVideoJob
        ).mock.calls[0]!;
        expect(input.brand).toMatchObject({
          contentLanguage: "German",
          voiceNeverSay: ["Jetzt kaufen"],
          voiceExamples: brandBrain.voice.examples,
          offer: strategy.offer,
        });
        expect((input.piece ?? input).recentPieces).toEqual([
          expect.stringContaining("Dein neues Buch"),
          expect.stringContaining("Gestern"),
          expect.stringContaining("Dein altes Buch"),
        ]);
        if (format === "reel") {
          expect(input.languageCode).toBe("de");
          expect(postFindMany).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
              where: {
                projectId: context.cuso.projectId,
                marketingStrategyId: context.versionId,
                OR: expect.arrayContaining([
                  { id: current.id },
                  { planning: { path: ["videoOf"], equals: "calendar-1" } },
                ]),
              },
            }),
          );
          expect(input.crossPostCaptions).toEqual({
            [current.id]: current.draft,
            parked: "Mein Entwurf",
            empty: null,
          });
        }
      },
    );

    it("passes the approved short format and owner preferences to the reference director", async () => {
      jobCount.mockResolvedValue(0);
      jobFindMany.mockResolvedValueOnce([]);
      postFindMany.mockResolvedValue([]);
      await withHarnessMode("all", () =>
        advanceCmoMedia(
          {
            ...context,
            referenceShortVideos: true,
            connected: new Set(["instagram"]),
            harnessChain: { startedAtMs: Date.now(), lambdaBudgetMs: 680_000 },
          },
          [
            piece({
              channel: "instagram",
              format: "reel",
              shortFormat: "voiceover",
              script: "Your morning in colour.",
              videoSettings: {
                music: false,
                broll: false,
                defaultVoice: "Lily",
                defaultPresenter: null,
              },
            }),
          ],
        ),
      );
      expect(createShortVideoJob).toHaveBeenCalledWith(
        expect.objectContaining({
          direction: expect.objectContaining({
            talking: false,
            music: false,
            broll: false,
            voice: "Lily",
          }),
        }),
      );
    });

    it("makes a remake Alexa asked for at the platform's cost, and only that one", async () => {
      const reel = piece({
        id: "post-1",
        socialPostId: "post-1",
        channel: "instagram",
        format: "reel",
        shortFormat: "voiceover",
        script: "Your morning in colour.",
      });
      const run = (humanReview: unknown) => {
        jobCount.mockResolvedValue(0);
        jobFindMany.mockResolvedValueOnce([]);
        postFindMany.mockResolvedValue([
          {
            id: "post-1",
            provider: "instagram",
            text: "",
            planning: { humanReview },
          },
        ]);
        return withHarnessMode("all", () =>
          advanceCmoMedia(
            {
              ...context,
              connected: new Set(["instagram"]),
              harnessChain: {
                startedAtMs: Date.now(),
                lambdaBudgetMs: 680_000,
              },
            },
            [reel],
          ),
        );
      };
      await run({
        status: "regenerating",
        reviewerName: "Alexa",
        reviewedAt: "2026-12-22T00:00:00.000Z",
        requestedTarget: "visual",
      });
      expect(createShortVideoJob).toHaveBeenLastCalledWith(
        expect.objectContaining({ platformPaid: true }),
      );
      createShortVideoJob.mockClear();
      await run(null);
      expect(createShortVideoJob).toHaveBeenCalledOnce();
      expect(createShortVideoJob.mock.calls[0]![0]).not.toHaveProperty(
        "platformPaid",
      );
    });

    it("starts a short video only where its whole run fits, soonest post first", async () => {
      const reel = (id: string, date: string, time: string) =>
        piece({
          id,
          socialPostId: id,
          channel: "instagram",
          format: "reel",
          draft: `Reel ${id}`,
          date,
          time,
          shortFormat: "voiceover",
          script: "So findest du ein neues Buch.",
        });
      const later = reel("later", "2026-12-25", "07:16");
      const soonest = reel("soonest", "2026-12-19", "07:22");
      const run = (harnessChain?: {
        startedAtMs: number;
        lambdaBudgetMs?: number;
      }) => {
        jobCount.mockResolvedValue(0);
        jobFindMany.mockResolvedValueOnce([]);
        postFindMany.mockResolvedValue([]);
        return withHarnessMode("all", () =>
          advanceCmoMedia(
            {
              ...context,
              cuso: { ...context.cuso, brandBrain },
              strategy,
              ...(harnessChain ? { harnessChain } : {}),
            },
            [later, soonest],
          ),
        );
      };

      // A webhook or owner request has a 300 s invocation: no full run fits.
      await run();
      expect(createShortVideoJob).not.toHaveBeenCalled();

      // A sync that already spent 100 s of its 680 s has 580 s left: too little.
      await run({
        startedAtMs: Date.now() - 100_000,
        lambdaBudgetMs: 680_000,
      });
      expect(createShortVideoJob).not.toHaveBeenCalled();

      // Two runs of other Projects already encode in this instance.
      const others = [enterShortVideoRun(), enterShortVideoRun()];
      await run({
        startedAtMs: Date.now(),
        lambdaBudgetMs: 680_000,
      });
      expect(createShortVideoJob).not.toHaveBeenCalled();
      for (const leave of others) leave();

      // A fresh sync starts a Project's next video beside the first, soonest
      // post first: one at a time made NMKR's week of videos take over three
      // hours.
      await run({
        startedAtMs: Date.now(),
        lambdaBudgetMs: 680_000,
      });
      expect(
        createShortVideoJob.mock.calls.map(
          ([job]) => job.idempotencyKey.split(":")[2],
        ),
      ).toEqual(["soonest", "later"]);
    });

    beforeEach(() => {
      vi.clearAllMocks();
      readPieceHarnessOutcome.mockReset();
      brandPictures.mockResolvedValue([]);
      picks.findMany.mockResolvedValue([]);
      connectionFindMany.mockResolvedValue([]);
      scheduleSocialPost.mockResolvedValue({});
    });

    async function withHarnessMode<T>(
      mode: "off" | "flagship" | "stills_and_decks" | "all" | undefined,
      run: () => T | Promise<T>,
    ): Promise<T> {
      const envMod = await import("@/config/env");
      const envSpy = vi.spyOn(envMod, "getEnv").mockReturnValue({
        ...envMod.getEnv(),
        CMO_CREATIVE_HARNESS_ENABLED: true,
        CMO_PIECE_HARNESS_MODE: mode,
        CMO_CREATIVE_HARNESS_MAX_PER_MONTH: 12,
      });
      try {
        return await run();
      } finally {
        envSpy.mockRestore();
      }
    }

    type Candidate = Pick<
      CmoMediaPiece,
      "channel" | "format" | "slides" | "angle" | "shortFormat" | "script"
    >;
    const still: Candidate = {
      channel: "x",
      format: "image",
      slides: undefined,
      angle: undefined,
      shortFormat: undefined,
      script: undefined,
    };
    const meme: Candidate = { ...still, angle: "industry_humor" };
    const deck: Candidate = {
      ...still,
      channel: "instagram",
      format: "carousel",
      slides: ["One", "Two", "Three"],
    };
    const talking: Candidate = {
      ...still,
      channel: "tiktok",
      format: "talking_video",
      script: "Hello",
    };

    it("takes every still, meme and carousel when the mode is stills_and_decks or all, and none in flagship or off", async () => {
      for (const mode of ["stills_and_decks", "all", undefined] as const) {
        await withHarnessMode(mode, () => {
          expect(isCmoPieceHarnessEligible(still)).toBe(true);
          expect(isCmoPieceHarnessEligible(meme)).toBe(true);
          expect(isCmoPieceHarnessEligible(deck)).toBe(true);
          expect(isCmoPieceHarnessEligible(talking)).toBe(false);
          expect(
            isCmoPieceHarnessEligible({ ...still, shortFormat: "slideshow" }),
          ).toBe(false);
        });
      }
      for (const mode of ["flagship", "off"] as const) {
        await withHarnessMode(mode, () => {
          expect(isCmoPieceHarnessEligible(still)).toBe(false);
          expect(isCmoPieceHarnessEligible(deck)).toBe(false);
        });
      }
      await withHarnessMode("off", () => {
        expect(isCmoCreativeHarnessPiece(still)).toBe(false);
      });
    });

    it("names the mode a piece is made in", () => {
      expect(cmoPieceHarnessModeOf(still)).toBe("still");
      expect(cmoPieceHarnessModeOf(meme)).toBe("meme");
      expect(cmoPieceHarnessModeOf(deck)).toBe("carousel");
    });

    it("routes text-only X posts and replies to the text piece harness when stills_and_decks or all is active", async () => {
      const xPost = { channel: "x", format: "post" };
      const xReply = { channel: "x", format: "reply" };
      const xImage = { channel: "x", format: "image" };
      const linkedinPost = { channel: "linkedin", format: "post" };
      for (const mode of ["stills_and_decks", "all", undefined] as const) {
        await withHarnessMode(mode, () => {
          expect(isCmoTextPieceHarnessEligible(xPost)).toBe(true);
          expect(isCmoTextPieceHarnessEligible(xReply)).toBe(true);
          expect(isCmoTextPieceHarnessEligible(xImage)).toBe(false);
          expect(isCmoTextPieceHarnessEligible(linkedinPost)).toBe(false);
        });
      }
      for (const mode of ["flagship", "off"] as const) {
        await withHarnessMode(mode, () => {
          expect(isCmoTextPieceHarnessEligible(xPost)).toBe(false);
          expect(isCmoTextPieceHarnessEligible(xReply)).toBe(false);
        });
      }
    });

    it("routes short and talking videos to the Short Video Piece Harness in mode all and falls back cleanly on failure", async () => {
      const reel: CmoMediaPiece = {
        id: "reel-1",
        channel: "instagram",
        format: "reel",
        shortFormat: "voiceover",
        script: "Stop wasting Tuesday afternoon guessing what to post.",
        title: "Stop guessing",
        visual: "Founder at desk",
        status: "draft",
        media: [],
      };
      const talkingPiece: CmoMediaPiece = {
        id: "talk-1",
        channel: "tiktok",
        format: "talking_video",
        script: "Stop wasting Tuesday afternoon guessing what to post.",
        title: "Stop guessing",
        status: "draft",
        media: [],
      };
      const crossPost: CmoMediaPiece = {
        ...reel,
        id: "reel-2",
        videoOf: "reel-1",
      };

      await withHarnessMode("all", () => {
        expect(isCmoShortVideoHarnessEligible(reel)).toBe(true);
        expect(isCmoShortVideoHarnessEligible(talkingPiece)).toBe(true);
        expect(isCmoShortVideoHarnessEligible(crossPost)).toBe(false);
        expect(isCmoShortVideoHarnessEligible(still)).toBe(false);
      });
      await withHarnessMode("stills_and_decks", () => {
        expect(isCmoShortVideoHarnessEligible(reel)).toBe(false);
        expect(isCmoShortVideoHarnessEligible(talkingPiece)).toBe(false);
      });

      expect(cmoSlotAction(reel, [], { shortVideoHarness: true })).toEqual({
        kind: "start",
        step: "short",
        attempt: "h1",
        sourceAssetId: null,
      });
      expect(
        cmoSlotAction(talkingPiece, [], { shortVideoHarness: true }),
      ).toEqual({
        kind: "start",
        step: "talking",
        attempt: "h1",
        sourceAssetId: null,
      });

      // Failed h1 short harness retries h2 once before falling through to legacy short attempt 1.
      const failedShortH1: CmoMediaJob = {
        id: "j-sv-fail",
        pieceId: reel.id,
        slot: 0,
        step: "short",
        visualKey: cmoVisualKey(reel),
        attempt: "h1",
        status: "FAILED",
        assetId: null,
        prompt: "p",
        rejected: false,
        createdAt: new Date(),
      };
      expect(
        cmoSlotAction(reel, [failedShortH1], { shortVideoHarness: true }),
      ).toEqual({
        kind: "start",
        step: "short",
        attempt: "h2",
        sourceAssetId: null,
      });

      // A cross-post waits for its parent's h2 retry after h1 fails instead of launching legacy attempt 1.
      await withHarnessMode("all", () => {
        expect(
          cmoSlotAction(crossPost, [failedShortH1], {
            shortVideoHarness: false,
          }),
        ).toEqual({ kind: "wait" });
      });

      // A harness video rejected at attach still gets its h2 retry.
      expect(
        cmoSlotAction(reel, [{ ...failedShortH1, rejected: true }], {
          shortVideoHarness: true,
        }),
      ).toEqual({
        kind: "start",
        step: "short",
        attempt: "h2",
        sourceAssetId: null,
      });

      // With the harness off, its old failed attempts fall through to legacy short attempt 1.
      const failedShortH2: CmoMediaJob = {
        ...failedShortH1,
        id: "j-sv-fail-2",
        attempt: "h2",
      };
      expect(
        cmoSlotAction(reel, [failedShortH1, failedShortH2], {
          shortVideoHarness: true,
        }),
      ).toEqual({
        kind: "start",
        step: "short",
        attempt: 1,
        sourceAssetId: null,
      });
      // In mode all, both attempts failing fails the piece: no legacy card slides.
      await withHarnessMode("all", () => {
        const failed = { kind: "failed", reason: "video_review" };
        expect(
          cmoSlotAction(reel, [failedShortH1, failedShortH2], {
            shortVideoHarness: true,
          }),
        ).toEqual(failed);
        expect(
          cmoSlotAction(crossPost, [failedShortH1, failedShortH2], {
            shortVideoHarness: false,
          }),
        ).toEqual(failed);
        expect(cmoMediaState(reel, [failedShortH1, failedShortH2])).toBe(
          "review_failed",
        );
        // An outage judged nothing, so it is not one of the two tries.
        const outage = { ...failedShortH2, outage: true };
        expect(
          cmoSlotAction(reel, [failedShortH1, outage], {
            shortVideoHarness: true,
          }),
        ).toMatchObject({ kind: "start", attempt: "h3" });
        const third = { ...failedShortH1, id: "j-sv-fail-3", attempt: "h3" };
        expect(
          cmoSlotAction(reel, [failedShortH1, outage, third], {
            shortVideoHarness: true,
          }),
        ).toEqual(failed);
        // A run its invocation cut short judged nothing either: the piece
        // still has its two tries, within the four-job cap.
        const cutShort = { ...failedShortH1, cutShort: true };
        expect(
          cmoSlotAction(reel, [cutShort, failedShortH2], {
            shortVideoHarness: true,
          }),
        ).toMatchObject({ kind: "start", attempt: "h3" });
        expect(
          cmoSlotAction(
            reel,
            [
              cutShort,
              { ...cutShort, id: "c2", attempt: "h2" },
              { ...cutShort, id: "c3", attempt: "h3" },
              { ...cutShort, id: "c4", attempt: "h4" },
            ],
            { shortVideoHarness: true },
          ),
        ).toEqual(failed);
        // A long outage stops after four jobs.
        const outages = ["h1", "h2", "h3", "h4"].map((attempt) => ({
          ...outage,
          id: attempt,
          attempt,
        }));
        expect(
          cmoSlotAction(reel, outages.slice(0, 3), { shortVideoHarness: true }),
        ).toMatchObject({ kind: "start", attempt: "h4" });
        expect(
          cmoSlotAction(reel, outages, { shortVideoHarness: true }),
        ).toEqual(failed);
      });
    });

    it("drops the monthly cap in stills_and_decks", async () => {
      const month = Array.from({ length: 20 }, (_, index) => ({
        ...(index % 5 === 0 ? deck : index % 7 === 0 ? meme : still),
        id: `piece-${index}`,
        date: "2026-12-01",
      }));
      await withHarnessMode("stills_and_decks", () => {
        expect(selectCmoCreativeHarnessPieceIds(month, 12).size).toBe(20);
      });
      await withHarnessMode("flagship", () => {
        expect(
          selectCmoCreativeHarnessPieceIds(month, 12).size,
        ).toBeLessThanOrEqual(12);
      });
    });

    it("hands a video the site pages its post is about first", () => {
      const sitePage = (name: string, title: string, summary: string) => ({
        url: `https://nmkr.io/${name}`,
        title,
        summary,
        facts: [],
        name,
        readAt: "2026-12-20T00:00:00Z",
        desktopFileId: `${name}-desk`,
        phoneFileId: `${name}-phone`,
        noteFileId: null,
      });
      const topic =
        "Free to claim, 0.2 ADA to deliver: what LiDonations' NFT claim fees cost.";
      const { sitePages, topicPictures } = cmoVideoSitePages(
        [
          sitePage("", "NMKR", "Mint NFTs on Cardano"),
          sitePage("pricing", "Pricing", "Plans for teams"),
          sitePage("claim", "Claim pages", "Let buyers claim an NFT for free"),
        ],
        topic,
      );
      expect(sitePages.map((page) => page.url)).toEqual([
        "https://nmkr.io/claim",
        "https://nmkr.io/",
        "https://nmkr.io/pricing",
      ]);
      expect(topicPictures.map((picture) => picture.phoneFileId)).toEqual([
        "claim-phone",
        "-phone",
      ]);

      const { namedReferenceFiles } = buildCmoHarnessNamedReferences({
        brandPictures: [
          { fileId: "home", kind: "page", alt: "Home page screenshot" },
          { fileId: "about", kind: "page", alt: "About page screenshot" },
          { fileId: "fees", kind: "page", alt: "Claim fees page screenshot" },
          { fileId: "blog", kind: "page", alt: "Blog page screenshot" },
        ],
        topic,
      });
      expect(namedReferenceFiles[0]).toMatchObject({
        name: "site-1.png",
        fileId: "fees",
      });
    });

    it("names both logos, three site captures and up to four brand photos", () => {
      const picture = (fileId: string, kind: "page" | "photo") => ({
        fileId,
        kind,
        alt: fileId,
      });
      const { namedReferenceFiles } = buildCmoHarnessNamedReferences({
        logoFileId: "logo-main",
        onLightLogoFileId: "logo-main",
        onDarkLogoFileId: "logo-white",
        brandPictures: [
          picture("page-1", "page"),
          picture("page-2", "page"),
          picture("page-3", "page"),
          picture("page-4", "page"),
          picture("photo-a", "photo"),
          picture("photo-b", "photo"),
          picture("photo-c", "photo"),
          picture("photo-d", "photo"),
          picture("photo-e", "photo"),
        ] as Parameters<
          typeof buildCmoHarnessNamedReferences
        >[0]["brandPictures"],
      });
      expect(namedReferenceFiles.map((file) => file.name)).toEqual([
        "logo.png",
        "logo-dark.png",
        "logo-light.png",
        "site-1.png",
        "site-2.png",
        "site-3.png",
        "photo-1.png",
        "photo-2.png",
        "photo-3.png",
        "photo-4.png",
      ]);
      expect(
        namedReferenceFiles.find((file) => file.name === "logo-light.png")
          ?.fileId,
      ).toBe("logo-white");

      const withoutPeople = buildCmoHarnessNamedReferences({
        brandPictures: [
          {
            fileId: "photo-portrait",
            kind: "photo",
            alt: "Founder portrait headshot",
          },
          {
            fileId: "photo-product",
            kind: "photo",
            alt: "Hardware desk unit",
          },
        ] as Parameters<
          typeof buildCmoHarnessNamedReferences
        >[0]["brandPictures"],
        excludePeoplePhotos: true,
      });
      expect(withoutPeople.namedReferenceFiles).toEqual([
        {
          name: "photo-1.png",
          fileId: "photo-product",
          description: "Real brand photo: Hardware desk unit",
        },
      ]);

      const withMobile = buildCmoHarnessNamedReferences({
        brandPictures: [
          {
            fileId: "section-1",
            kind: "section",
            alt: "Desktop section 1",
          },
          {
            fileId: "section-2",
            kind: "section",
            alt: "Desktop section 2",
          },
          {
            fileId: "section-3",
            kind: "section",
            alt: "Desktop section 3",
          },
          {
            fileId: "home-desktop",
            phoneFileId: "home-mobile",
            kind: "page",
            alt: "Home page screenshot",
          },
          {
            fileId: "pricing-desktop",
            phoneFileId: "pricing-mobile",
            kind: "page",
            alt: "Pricing page screenshot",
          },
        ] as Parameters<
          typeof buildCmoHarnessNamedReferences
        >[0]["brandPictures"],
        explicitReferenceIds: ["pricing-mobile"],
        includeMobileSites: true,
      });
      expect(withMobile.namedReferenceFiles).toEqual([
        {
          name: "mobile-site-1.png",
          fileId: "pricing-mobile",
          description:
            "Portrait mobile UI capture (phone-readable in 9:16): Pricing page screenshot",
        },
        {
          name: "site-1.png",
          fileId: "pricing-desktop",
          description: "Real product/website capture: Pricing page screenshot",
        },
        {
          name: "mobile-site-2.png",
          fileId: "home-mobile",
          description:
            "Portrait mobile UI capture (phone-readable in 9:16): Home page screenshot",
        },
        {
          name: "site-2.png",
          fileId: "home-desktop",
          description: "Real product/website capture: Home page screenshot",
        },
        {
          name: "site-3.png",
          fileId: "section-1",
          description: "Real product/website capture: Desktop section 1",
        },
      ]);

      // A tall phone capture replaces the one-screen shot for a video.
      const tall = buildCmoHarnessNamedReferences({
        brandPictures: [
          {
            fileId: "home-desktop",
            phoneFileId: "home-mobile",
            phoneScrollFileId: "home-scroll",
            kind: "page",
            alt: "Home page screenshot",
          },
        ],
        includeMobileSites: true,
      });
      expect(tall.namedReferenceFiles[0]).toEqual({
        name: "mobile-site-1.png",
        fileId: "home-scroll",
        description: expect.stringContaining("scrolls like a screen recording"),
      });
      expect(
        tall.namedReferenceFiles.some((file) => file.fileId === "home-mobile"),
      ).toBe(false);
    });

    it("keeps a picture whose words the harness wrote with it, until the piece is edited", () => {
      const attached = piece({
        styleReferenceId: "ref-1",
        draft: "The harness caption.",
        media: ["drive/cmo-h1.jpg"],
      });
      const made: CmoMediaJob = {
        id: "job-h1",
        pieceId: attached.id,
        slot: 0,
        step: "image",
        visualKey: "before-the-harness-wrote",
        attempt: "h1",
        status: "SUCCEEDED",
        assetId: "asset-h1",
        prompt: "",
        error: null,
        rejected: false,
        createdAt: new Date("2026-12-14T10:00:00Z"),
      } as CmoMediaJob;
      expect(cmoPictureOutdated(attached, [made])).toBe(true);
      const stamped = {
        ...attached,
        coAuthored: {
          archetypeUsed: "swiss_editorial_poster",
          sourceVisualKey: "before-the-harness-wrote",
          visualKey: cmoVisualKey(attached),
        },
      };
      expect(cmoPictureOutdated(stamped, [made])).toBe(false);
      expect(
        cmoPictureOutdated({ ...stamped, visual: "The owner's new scene" }, [
          made,
        ]),
      ).toBe(true);
    });

    it("starts a Piece Harness job for a carousel and attaches its slides with the co-authored words", async () => {
      const { saveCusoProjectFile } = await import(
        "@/services/cuso-project-files.service"
      );
      const carousel: CmoMediaPiece = {
        id: "ig-deck-1",
        channel: "instagram",
        format: "carousel",
        status: "draft",
        title: "Three steps",
        visual: "A three slide walkthrough",
        styleReferenceId: "01a1e700-0000-7000-8000-000000000001",
        slides: ["One", "Two", "Three"],
        draft: "Seed caption.",
        socialPostId: "post-deck-1",
        date: "2026-12-14",
        media: [],
      };
      const ctx = {
        cuso: {
          sokoBotId: "bot-1",
          projectId: "project-1",
          workspaceId: "ws-1",
          businessName: "Acme",
        },
        versionId: "v-p1",
        connected: new Set(["instagram"]),
        picksPictures: true,
      };
      await withHarnessMode("stills_and_decks", async () => {
        jobCount.mockResolvedValue(0);
        jobFindMany.mockResolvedValueOnce([]);
        createCreativeHarnessJob.mockResolvedValueOnce({ id: "job-deck" });

        await advanceCmoMedia(ctx, [carousel]);

        expect(createCreativeHarnessJob).toHaveBeenCalledTimes(1);
        expect(createCreativeHarnessJob).toHaveBeenCalledWith(
          expect.objectContaining({
            piece: expect.objectContaining({
              mode: "carousel",
              slideCount: 3,
            }),
          }),
        );
        expect(createImageJob).not.toHaveBeenCalled();

        const vKey = cmoVisualKey(carousel);
        jobFindMany.mockResolvedValueOnce([
          {
            id: "job-deck",
            idempotencyKey: `cmo-media:v-p1:ig-deck-1:0:image:${vKey}:h1`,
            status: "SUCCEEDED",
            prompt: carousel.visual,
            error: null,
            styleLayoutOnly: false,
            createdAt: new Date("2026-12-14T10:00:00Z"),
            asset: { id: "asset-deck" },
          },
        ]);
        readPieceHarnessOutcome.mockResolvedValue({
          mode: "carousel",
          archetypeUsed: "carousel_story_arc",
          copy: {
            caption: "The caption written with the deck.",
            slideCopy: ["Step one", "Step two", "Step three"],
          },
          extraSlides: [
            { blobPathname: "studio/job-deck-slide-2.png" },
            { blobPathname: "studio/job-deck-slide-3.png" },
          ],
          visibleText: ["Step one", "Step two", "Step three"],
        });
        ensureDriveFile.mockResolvedValue({
          id: "drive-png-1",
          pathname: "drive/cmo-deck.png",
          name: "cmo-deck.png",
          size: 1000,
          mimeType: "image/png",
        });
        (saveCusoProjectFile as ReturnType<typeof vi.fn>).mockResolvedValue(
          "drive-jpg",
        );
        mockCarousel(carousel, ctx.versionId);
        updateSocialPost.mockResolvedValue({
          id: "post-deck-1",
          revision: 2,
          status: "DRAFT",
          text: "The caption written with the deck.",
          media: [],
        });
        postUpdateMany.mockResolvedValue({ count: 1 });

        await advanceCmoMedia(ctx, [carousel]);

        expect(checkStyledPicture).not.toHaveBeenCalled();
        expect(updateSocialPost).toHaveBeenCalledWith(
          expect.objectContaining({
            postId: "post-deck-1",
            text: "The caption written with the deck.",
          }),
        );
        const [words] = updateSocialPost.mock.calls[0]!;
        const planned = words.coAuthoredPlanning(words.text);
        expect(planned).toMatchObject({
          slideHeadlines: ["Step one", "Step two", "Step three"],
          coAuthored: {
            archetypeUsed: "carousel_story_arc",
            sourceVisualKey: vKey,
          },
        });
        expect(
          (saveCusoProjectFile as ReturnType<typeof vi.fn>).mock.calls.map(
            ([, target]) => target.filename,
          ),
        ).toEqual([
          "cmo-deck.jpg",
          "cmo-deck-slide-2.jpg",
          "cmo-deck-slide-3.jpg",
        ]);
        // The update marked the words as written; the stamp keeps that, and
        // goes only onto the revision the update left.
        expect(planned).toMatchObject({ textAuthored: true });
        expect(words).toMatchObject({ postId: "post-deck-1", revision: 1 });
        expect(postUpdateMany).not.toHaveBeenCalled();
        // The words go on before any slide is stored in the Drive.
        expect(updateSocialPost.mock.invocationCallOrder[0]).toBeLessThan(
          (saveCusoProjectFile as ReturnType<typeof vi.fn>).mock
            .invocationCallOrder[0]!,
        );
      });
    });

    describe("attaching a finished deck", () => {
      const deck: CmoMediaPiece = {
        id: "ig-deck-1",
        channel: "instagram",
        format: "carousel",
        status: "draft",
        title: "Three steps",
        visual: "A three slide walkthrough",
        styleReferenceId: "01a1e700-0000-7000-8000-000000000001",
        slides: ["One", "Two", "Three"],
        draft: "Seed caption.",
        socialPostId: "post-deck-1",
        date: "2026-12-14",
        media: [],
      };
      const ctx = {
        cuso: {
          sokoBotId: "bot-1",
          projectId: "project-1",
          workspaceId: "ws-1",
          businessName: "Acme",
        },
        versionId: "v-p1",
        connected: new Set(["instagram"]),
        picksPictures: true,
      };
      const outcome = {
        mode: "carousel",
        archetypeUsed: "carousel_story_arc",
        copy: {
          caption: "The caption written with the deck.",
          slideCopy: ["Step one", "Step two", "Step three"],
        },
        seedCaption: "Seed caption.",
        extraSlides: [
          { blobPathname: "studio/job-deck-slide-2.png" },
          { blobPathname: "studio/job-deck-slide-3.png" },
        ],
        visibleText: ["Step one", "Step two", "Step three"],
      };

      /** One sync over a deck whose Piece Harness job has finished. */
      async function attachDeck(postText: string, planning = {}) {
        const { saveCusoProjectFile } = await import(
          "@/services/cuso-project-files.service"
        );
        const save = vi.mocked(saveCusoProjectFile);
        await withHarnessMode("stills_and_decks", async () => {
          jobCount.mockResolvedValue(0);
          jobFindMany.mockResolvedValueOnce([
            {
              id: "job-deck",
              idempotencyKey: `cmo-media:v-p1:ig-deck-1:0:image:${cmoVisualKey(deck)}:h1`,
              status: "SUCCEEDED",
              prompt: deck.visual,
              error: null,
              styleLayoutOnly: false,
              createdAt: new Date("2026-12-14T10:00:00Z"),
              asset: { id: "asset-deck" },
            },
          ]);
          ensureDriveFile.mockResolvedValue({
            id: "drive-png-1",
            pathname: "drive/cmo-deck.png",
            name: "cmo-deck.png",
            size: 1000,
            mimeType: "image/png",
          });
          save.mockResolvedValue("drive-jpg" as never);
          mockCarousel(deck, ctx.versionId, postText, planning);
          updateSocialPost.mockResolvedValue({
            id: "post-deck-1",
            revision: 2,
            status: "DRAFT",
            text: "The caption written with the deck.",
            media: [],
          });
          await advanceCmoMedia({ ...ctx, cuso: { ...ctx.cuso, brandBrain } }, [
            deck,
          ]);
        });
        return {
          save,
          wroteWords: updateSocialPost.mock.calls.some(
            ([input]) => input.text !== undefined,
          ),
          rejection: jobs.updateMany.mock.calls
            .map(([args]) => args?.data?.error)
            .find((error) => typeof error === "string"),
        };
      }

      beforeEach(() => {
        postUpdateMany.mockResolvedValue({ count: 1 });
        jobs.updateMany.mockResolvedValue({ count: 1 });
        updateSocialPost.mockReset();
        readPieceHarnessOutcome.mockReset();
      });

      it("keeps a caption the owner wrote while the job ran", async () => {
        readPieceHarnessOutcome.mockResolvedValue(outcome);
        const { wroteWords, save } = await attachDeck("The owner's own words.");
        expect(wroteWords).toBe(false);
        expect(
          postUpdateMany.mock.calls.some(
            ([args]) => args?.data?.planning?.coAuthored,
          ),
        ).toBe(false);
        // Its slides state nothing the post does not, so they still go on.
        expect(save).toHaveBeenCalledTimes(3);
      });

      it("keeps slides that letter a figure only the kept caption states", async () => {
        readPieceHarnessOutcome.mockResolvedValue({
          ...outcome,
          visibleText: ["7,341 prints", "Step two", "Step three"],
        });
        const { wroteWords, save, rejection } = await attachDeck(
          "The owner sold 7,341 prints.",
        );
        expect(wroteWords).toBe(false);
        expect(rejection).toBeUndefined();
        expect(save).toHaveBeenCalledTimes(3);
      });

      it("rejects a stored outcome that violates the current brand's banned phrases", async () => {
        readPieceHarnessOutcome.mockResolvedValue({
          ...outcome,
          copy: { ...outcome.copy, firstComment: "JETZT kaufen!" },
        });
        const { wroteWords, save, rejection } =
          await attachDeck("Seed caption.");
        expect(wroteWords).toBe(false);
        expect(save).not.toHaveBeenCalled();
        expect(rejection).toMatch(/Jetzt kaufen/i);
      });

      it("writes the words when the post still reads as the job found it", async () => {
        readPieceHarnessOutcome.mockResolvedValue(outcome);
        const { wroteWords } = await attachDeck("Seed caption.");
        expect(wroteWords).toBe(true);
      });

      it.each([
        ["visual", false],
        ["both", true],
      ])(
        "writes the words of a remake Alexa asked for as %s: %s",
        async (requestedTarget, wrote) => {
          readPieceHarnessOutcome.mockResolvedValue(outcome);
          const { wroteWords, save } = await attachDeck("Seed caption.", {
            textAuthored: true,
            humanReview: {
              status: "regenerating",
              reviewerName: "Alexa",
              reviewedAt: "2026-12-30T08:10:00.000Z",
              requestedTarget,
            },
          });
          expect(wroteWords).toBe(wrote);
          expect(save).toHaveBeenCalledTimes(3);
        },
      );

      it("leaves the job available after a revision conflict during the atomic save", async () => {
        readPieceHarnessOutcome.mockResolvedValue(outcome);
        updateSocialPost.mockRejectedValueOnce(new HTTPException(409));
        const { rejection, save } = await attachDeck("Seed caption.");
        expect(rejection).toBeUndefined();
        expect(save).not.toHaveBeenCalled();
      });

      it("leaves the deck for the next sync when its record cannot be read", async () => {
        readPieceHarnessOutcome.mockRejectedValue(new Error("blob store 503"));
        expectCoreLog("warn", "Skipped a CMO piece whose media step threw");
        const { rejection, save } = await attachDeck("Seed caption.");
        // Not handed to the template path, and nothing posted or stored.
        expect(String(rejection ?? "")).not.toContain(CMO_STYLE_REJECTED);
        expect(save).not.toHaveBeenCalled();
        expect(updateSocialPost).not.toHaveBeenCalled();
      });

      it("rejects a deck with no slide record instead of posting its cover alone", async () => {
        readPieceHarnessOutcome.mockResolvedValue(null);
        const { rejection, save } = await attachDeck("Seed caption.");
        expect(rejection).toContain("slide record is missing");
        expect(save).not.toHaveBeenCalled();
        expect(updateSocialPost).not.toHaveBeenCalled();
      });
    });

    it("keeps approved offer evidence separate from prohibited or example claims", () => {
      const facts = brandBrainFacts(
        {
          voice: {
            neverSay: ["Guaranteed 87% savings"],
            examples: ["Save 90%"],
            tone: "Use 2 words",
          },
        },
        { ...strategy.offer, proof: ["Save 15%"] },
      ).join(" ");
      expect(facts).toContain("15%");
      expect(facts).not.toMatch(/87%|90%|2 words/);
    });

    it("splits the Brand Brain into facts of 1,200 characters, proof first", () => {
      const long = (lead: string) =>
        Array.from(
          { length: 40 },
          (_, at) => `${lead} ${at} ${"x".repeat(60)}`,
        );
      const facts = brandBrainFacts({
        summary: "A studio for NFT creators.",
        products: long("Product"),
        offers: ["Launch plan at $40 a month"],
        profile: {
          company: { findings: long("Company") },
          proof: { findings: [{ point: "Creators sold 130,000 NFTs" }] },
          customers: { findings: [{ point: "40 customers in Europe" }] },
        },
        questions: [],
      });
      expect(facts.slice(0, 3).map((fact) => fact.split(":")[0])).toEqual([
        "proof",
        "customers",
        "offers",
      ]);
      expect(facts[0]).toContain("130,000");
      expect(facts.every((fact) => fact.length <= 1_200)).toBe(true);
      // A long section becomes several facts instead of one cut-off string.
      expect(facts.filter((fact) => fact.startsWith("products")).length).toBe(
        40,
      );
      expect(facts.some((fact) => fact.startsWith("questions"))).toBe(false);
      expect(brandBrainFacts(null)).toEqual([]);
    });
  });

  describe("Creative Sandbox Harness v1 calendar integration", () => {
    beforeEach(() => {
      vi.clearAllMocks();
      brandPictures.mockResolvedValue([]);
      picks.findMany.mockResolvedValue([]);
      connectionFindMany.mockResolvedValue([]);
      scheduleSocialPost.mockResolvedValue({});
    });

    it("gates isCmoCreativeHarnessPiece on CMO_CREATIVE_HARNESS_ENABLED and eligible single-frame formats", async () => {
      const envMod = await import("@/config/env");
      const baseEnv = envMod.getEnv();
      const envSpy = vi.spyOn(envMod, "getEnv");
      const base = {
        channel: "x",
        format: "image",
        slides: undefined,
        angle: undefined,
        shortFormat: undefined,
        script: undefined,
      };
      try {
        envSpy.mockReturnValue({
          ...baseEnv,
          CMO_CREATIVE_HARNESS_ENABLED: false,
        });
        expect(isCmoCreativeHarnessPiece(base)).toBe(false);

        envSpy.mockReturnValue({
          ...baseEnv,
          CMO_CREATIVE_HARNESS_ENABLED: true,
          CMO_PIECE_HARNESS_MODE: "flagship",
        });
        expect(isCmoCreativeHarnessPiece(base)).toBe(true);
        expect(
          isCmoCreativeHarnessPiece({ ...base, channel: "linkedin" }),
        ).toBe(true);
        expect(
          isCmoCreativeHarnessPiece({
            ...base,
            channel: "instagram",
            format: "quote_card",
          }),
        ).toBe(true);
        // Excludes memes, videos, talking videos, and carousels.
        expect(
          isCmoCreativeHarnessPiece({ ...base, angle: "industry_humor" }),
        ).toBe(false);
        expect(
          isCmoCreativeHarnessPiece({
            ...base,
            channel: "instagram",
            format: "carousel",
            slides: ["s1", "s2"],
          }),
        ).toBe(false);
        expect(
          isCmoCreativeHarnessPiece({
            ...base,
            channel: "tiktok",
            format: "talking_video",
            script: "Hello",
          }),
        ).toBe(false);
      } finally {
        envSpy.mockRestore();
      }
    });

    it("spreads selectCmoCreativeHarnessPieceIds deterministically round-robin across weeks and channels up to cap", async () => {
      const envMod = await import("@/config/env");
      const envSpy = vi.spyOn(envMod, "getEnv").mockReturnValue({
        ...envMod.getEnv(),
        CMO_CREATIVE_HARNESS_ENABLED: true,
        CMO_PIECE_HARNESS_MODE: "flagship",
      });
      try {
        const monthPieces = [
          { id: "w1-x-1", channel: "x", format: "image", date: "2026-12-01" },
          { id: "w1-x-2", channel: "x", format: "image", date: "2026-12-02" },
          {
            id: "w1-li-1",
            channel: "linkedin",
            format: "image",
            date: "2026-12-01",
          },
          {
            id: "w1-ig-1",
            channel: "instagram",
            format: "quote_card",
            date: "2026-12-03",
          },
          { id: "w2-x-1", channel: "x", format: "image", date: "2026-12-08" },
          {
            id: "w2-li-1",
            channel: "linkedin",
            format: "image",
            date: "2026-12-09",
          },
          {
            id: "w2-ig-1",
            channel: "instagram",
            format: "image",
            date: "2026-12-10",
          },
        ];
        const picked = selectCmoCreativeHarnessPieceIds(monthPieces, 6);
        expect([...picked]).toEqual([
          "w1-x-1",
          "w1-li-1",
          "w1-ig-1",
          "w2-x-1",
          "w2-li-1",
          "w2-ig-1",
        ]);
      } finally {
        envSpy.mockRestore();
      }
    });

    it("handles h1 lifecycle in cmoSlotAction and falls through transparently on failure", () => {
      const styled = {
        id: "flagship-1",
        channel: "x",
        format: "image",
        status: "draft" as const,
        title: "Launch day",
        visual: "Bold geometric architecture diagram",
        styleReferenceId: "ref-1",
        headline: "Ship faster",
        media: [],
      };
      // None -> start h1
      expect(
        cmoSlotAction(styled, [], { picker: true, creativeHarness: true }),
      ).toEqual({
        kind: "start",
        step: "image",
        attempt: "h1",
        sourceAssetId: null,
      });

      const baseJob: CmoMediaJob = {
        id: "h1-job",
        pieceId: "flagship-1",
        slot: 0,
        step: "image",
        visualKey: cmoVisualKey(styled),
        status: "RUNNING",
        assetId: null,
        prompt: styled.visual,
        rejected: false,
        attempt: "h1",
        createdAt: new Date("2026-12-14T10:00:00Z"),
      };
      // Live -> wait
      expect(
        cmoSlotAction(styled, [baseJob], {
          picker: true,
          creativeHarness: true,
        }),
      ).toEqual({ kind: "wait" });

      // Succeeded -> attach
      const doneJob: CmoMediaJob = {
        ...baseJob,
        status: "SUCCEEDED",
        assetId: "asset-h1",
      };
      expect(
        cmoSlotAction(styled, [doneJob], {
          picker: true,
          creativeHarness: true,
        }),
      ).toEqual({ kind: "attach", job: doneJob });

      // Failed -> fall through transparently to pickerAction (p1)
      const failedJob: CmoMediaJob = {
        ...baseJob,
        status: "FAILED",
      };
      expect(
        cmoSlotAction(styled, [failedJob], {
          picker: true,
          creativeHarness: true,
        }),
      ).toEqual({
        kind: "start",
        step: "image",
        attempt: "p1",
        sourceAssetId: null,
      });
    });

    it("starts h1 via createCreativeHarnessJob and converts Instagram h1 PNG to JPEG on attach without checkAndBrand", async () => {
      const envMod = await import("@/config/env");
      const envSpy = vi.spyOn(envMod, "getEnv").mockReturnValue({
        ...envMod.getEnv(),
        CMO_CREATIVE_HARNESS_ENABLED: true,
        CMO_PIECE_HARNESS_MODE: "flagship",
        CMO_CREATIVE_HARNESS_MAX_PER_MONTH: 12,
      });
      const { saveCusoProjectFile } = await import(
        "@/services/cuso-project-files.service"
      );

      try {
        const igPiece: CmoMediaPiece = {
          id: "ig-flagship-1",
          channel: "instagram",
          format: "image",
          status: "draft",
          title: "Product milestone",
          visual: "Editorial stat poster",
          styleReferenceId: "ref-1",
          headline: "Zero manual sync",
          socialPostId: "post-ig-1",
          date: "2026-12-14",
          media: [],
        };
        const ctx = {
          cuso: {
            sokoBotId: "bot-1",
            projectId: "project-1",
            workspaceId: "ws-1",
            businessName: "Acme",
          },
          versionId: "v-h1",
          connected: new Set(["instagram"]),
          picksPictures: true,
        };
        jobCount.mockResolvedValue(0);
        jobFindMany.mockResolvedValueOnce([]);
        createCreativeHarnessJob.mockResolvedValueOnce({ id: "job-h1" });

        await advanceCmoMedia(ctx, [igPiece]);
        expect(createCreativeHarnessJob).toHaveBeenCalledTimes(1);
        expect(createCreativeHarnessJob).toHaveBeenCalledWith(
          expect.objectContaining({
            projectId: "project-1",
            channel: "instagram",
            aspectRatio: "4:5",
            forCmoMonth: true,
            monthConcurrency: 25,
          }),
        );
        expect(createImageJob).not.toHaveBeenCalled();

        // Now simulate h1 SUCCEEDED -> attach skips checkAndBrand and converts PNG to JPEG.
        const vKey = cmoVisualKey(igPiece);
        jobFindMany.mockResolvedValueOnce([
          {
            id: "job-h1",
            idempotencyKey: `cmo-media:v-h1:ig-flagship-1:0:image:${vKey}:h1`,
            status: "SUCCEEDED",
            prompt: igPiece.visual,
            error: null,
            styleLayoutOnly: false,
            createdAt: new Date("2026-12-14T10:00:00Z"),
            asset: { id: "asset-h1" },
          },
        ]);
        ensureDriveFile.mockResolvedValueOnce({
          id: "drive-png-1",
          pathname: "drive/cmo-h1.png",
          name: "cmo-h1.png",
          size: 1000,
          mimeType: "image/png",
        });
        (saveCusoProjectFile as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
          "drive-jpg-1",
        );
        postFindUnique.mockResolvedValueOnce({
          id: "post-ig-1",
          provider: "instagram",
          socialConnectionId: "conn-1",
          text: "Milestone post",
          media: [],
          revision: 1,
          status: "DRAFT",
          scheduledAt: new Date("2026-12-20T12:00:00Z"),
          planning: null,
        });
        updateSocialPost.mockResolvedValueOnce({
          id: "post-ig-1",
          revision: 2,
          status: "DRAFT",
          media: [{ pathname: "drive/cmo-h1.jpg" }],
        });

        await advanceCmoMedia(ctx, [igPiece]);

        expect(checkStyledPicture).not.toHaveBeenCalled();
        expect(pickBest).not.toHaveBeenCalled();
        expect(saveCusoProjectFile).toHaveBeenCalledWith(
          expect.anything(),
          { pathname: "drive/cmo-h1.jpg", filename: "cmo-h1.jpg" },
          expect.any(Buffer),
          "image/jpeg",
        );
        const jpegBuf = (
          saveCusoProjectFile as ReturnType<typeof vi.fn>
        ).mock.calls.at(-1)?.[2] as Buffer;
        const meta = await sharp(jpegBuf).metadata();
        expect(meta.format).toBe("jpeg");
      } finally {
        envSpy.mockRestore();
      }
    });

    it("passes logo.png, site captures, brand photo, the site's video stills and Brand Brain context into createCreativeHarnessJob", async () => {
      brandVideos.mockResolvedValueOnce([
        {
          fileId: "video-demo-id",
          name: "01-product-demo.mp4",
          title: "Product demo",
          pageUrl: "https://acme.example/",
          contentType: "video/mp4",
          durationSec: 12.4,
          width: 1280,
          height: 720,
          posterFileId: "video-demo-poster-id",
          frameFileId: "video-demo-frame-id",
        },
      ]);
      const envMod = await import("@/config/env");
      const envSpy = vi.spyOn(envMod, "getEnv").mockReturnValue({
        ...envMod.getEnv(),
        CMO_CREATIVE_HARNESS_ENABLED: true,
        CMO_PIECE_HARNESS_MODE: "flagship",
        CMO_CREATIVE_HARNESS_MAX_PER_MONTH: 12,
      });
      brandPictures.mockResolvedValueOnce([
        { fileId: "site-home-id", alt: "Home page screenshot", kind: "page" },
        {
          fileId: "site-pricing-id",
          alt: "Pricing cards section",
          kind: "section",
        },
        {
          fileId: "site-extra-id",
          alt: "Docs page screenshot",
          kind: "page",
        },
        {
          fileId: "brand-photo-id",
          alt: "Founder reviewing campaign metrics",
          kind: "photo",
        },
      ]);
      brandLogo.mockResolvedValueOnce({
        logo: Buffer.from("logo-bytes"),
        fileId: "brand-logo-id",
        dark: null,
      });

      try {
        const xPiece: CmoMediaPiece = {
          id: "x-flagship-brand",
          channel: "x",
          format: "image",
          status: "draft",
          title: "Two minutes to approve",
          visual: "Product approval queue graphic",
          headline: "Two minutes, then posts ready to approve",
          socialPostId: "post-x-brand",
          date: "2026-12-14",
          media: [],
        };
        const ctx = {
          cuso: {
            sokoBotId: "bot-1",
            projectId: "project-1",
            workspaceId: "ws-1",
            businessName: "Acme",
            websiteUrl: "https://acme.example",
            brandBrain: {
              summary: "Automated marketing workspace for small teams.",
              voice: { tone: "Direct and calm", style: "Plainspoken" },
            },
          },
          versionId: "v-h1-brand",
          connected: new Set(["x"]),
          picksPictures: true,
        };
        jobCount.mockResolvedValue(0);
        jobFindMany.mockResolvedValueOnce([]);
        createCreativeHarnessJob.mockResolvedValueOnce({ id: "job-h1-brand" });

        await advanceCmoMedia(ctx, [xPiece]);

        expect(createCreativeHarnessJob).toHaveBeenCalledWith(
          expect.objectContaining({
            namedReferenceFiles: [
              {
                name: "logo.png",
                fileId: "brand-logo-id",
                description: "Official brand logo mark",
              },
              {
                name: "logo-dark.png",
                fileId: "brand-logo-id",
                description:
                  "Official brand logo in dark ink, for light backgrounds",
              },
              {
                name: "site-1.png",
                fileId: "site-home-id",
                description:
                  "Real product/website capture: Home page screenshot",
              },
              {
                name: "site-2.png",
                fileId: "site-pricing-id",
                description:
                  "Real product/website capture: Pricing cards section",
              },
              {
                name: "site-3.png",
                fileId: "site-extra-id",
                description:
                  "Real product/website capture: Docs page screenshot",
              },
              {
                name: "photo-1.png",
                fileId: "brand-photo-id",
                description:
                  "Real brand photo: Founder reviewing campaign metrics",
              },
              // The site's only video gives both of its stills.
              {
                name: "video-poster-1.png",
                fileId: "video-demo-poster-id",
                description:
                  "Still from the website's product video video-1.mp4, 12s: Product demo",
              },
              {
                name: "video-poster-2.png",
                fileId: "video-demo-frame-id",
                description:
                  "Still from the website's product video video-1.mp4, 12s: Product demo",
              },
            ],
            brand: expect.objectContaining({
              brandVideos: [
                {
                  name: "video-1.mp4",
                  title: "Product demo",
                  fileId: "video-demo-id",
                  durationSec: 12.4,
                  width: 1280,
                  height: 720,
                  pageUrl: "https://acme.example/",
                },
              ],
              businessName: "Acme",
              website: "https://acme.example",
              voiceTone: "Direct and calm, Plainspoken",
              brandSummary: "Automated marketing workspace for small teams.",
            }),
          }),
        );
      } finally {
        envSpy.mockRestore();
      }
    });

    it("forwards piece.mediaRegenNote into buildMemeScenePrompt on meme remakes", async () => {
      const memePiece: CmoMediaPiece = {
        id: "x-meme-regen",
        channel: "x",
        format: "image",
        status: "draft",
        title: "Deploy Friday meme",
        angle: "industry_humor",
        visual: "Developer watching production logs calmly over coffee",
        mediaRegenVersion: 1,
        mediaRegenNote:
          "Use warm daylight studio setting with a cat on the desk",
        headline: "When the Friday deploy stays green",
        socialPostId: "post-meme-regen",
        date: "2026-12-14",
        media: [],
      };
      jobCount.mockResolvedValue(0);
      jobFindMany.mockResolvedValueOnce([]);
      createImageJob.mockResolvedValueOnce({ id: "job-meme-regen" });
      await advanceCmoMedia(
        {
          cuso: {
            sokoBotId: "bot-1",
            projectId: "project-1",
            workspaceId: "ws-1",
            businessName: "Acme",
            websiteUrl: "https://acme.example",
            brandBrain: null,
          },
          versionId: "v-meme-regen",
          month: "2026-12",
          level: "active",
          connected: new Set(["x"]),
          now: new Date("2026-12-10T10:00:00Z"),
          channels: [{ channel: "x", cadence: "3 a day" }],
        } as unknown as Parameters<typeof advanceCmoMedia>[0],
        [memePiece],
      );
      expect(createImageJob).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: expect.stringContaining(
            "Use warm daylight studio setting with a cat on the desk",
          ),
        }),
      );
    });

    it("tracks harness concurrency separately so hitting the 2-job harness cap does not starve non-harness pieces", async () => {
      const envMod = await import("@/config/env");
      const envSpy = vi.spyOn(envMod, "getEnv").mockReturnValue({
        ...envMod.getEnv(),
        CMO_CREATIVE_HARNESS_ENABLED: true,
        CMO_PIECE_HARNESS_MODE: "flagship",
        CMO_CREATIVE_HARNESS_MAX_PER_MONTH: 12,
        CMO_CREATIVE_RENDER_SNAPSHOT_ID: "snap_creative_v1",
      });
      try {
        const harness1: CmoMediaPiece = {
          id: "h-piece-1",
          channel: "x",
          format: "image",
          status: "draft",
          title: "Flagship 1",
          visual: "Clean diagram 1",
          socialPostId: "post-h1",
          date: "2026-12-14",
          media: [],
        };
        const harness2: CmoMediaPiece = {
          id: "h-piece-2",
          channel: "linkedin",
          format: "image",
          status: "draft",
          title: "Flagship 2",
          visual: "Clean diagram 2",
          socialPostId: "post-h2",
          date: "2026-12-15",
          media: [],
        };
        const harness3: CmoMediaPiece = {
          id: "h-piece-3",
          channel: "instagram",
          format: "image",
          status: "draft",
          title: "Flagship 3",
          visual: "Clean diagram 3",
          socialPostId: "post-h3",
          date: "2026-12-16",
          media: [],
        };
        const nonHarness: CmoMediaPiece = {
          id: "meme-non-harness-1",
          channel: "x",
          format: "image",
          angle: "industry_humor",
          status: "draft",
          title: "Ops humor",
          visual: "Busy ops desk at 5pm Friday",
          headline: "Friday deploy",
          socialPostId: "post-m1",
          date: "2026-12-17",
          media: [],
        };
        const ctx = {
          cuso: {
            sokoBotId: "bot-1",
            projectId: "project-1",
            workspaceId: "ws-1",
            businessName: "Acme",
          },
          versionId: "v-cap",
          connected: new Set(["x", "linkedin", "instagram"]),
          picksPictures: true,
        };
        jobCount.mockResolvedValue(0);
        jobFindMany.mockResolvedValueOnce([]);
        createCreativeHarnessJob.mockResolvedValue({ id: "job-h" });
        createImageJob.mockResolvedValue({ id: "job-img" });

        await advanceCmoMedia(ctx, [harness1, harness2, harness3, nonHarness]);

        // Only 2 harness jobs started (harness3 skipped cleanly without 429);
        // non-harness meme piece STILL started with remaining general capacity!
        expect(createCreativeHarnessJob).toHaveBeenCalledTimes(2);
        expect(createImageJob).toHaveBeenCalledTimes(1);
      } finally {
        envSpy.mockRestore();
      }
    });

    it("keeps general capacity alive when a harness start returns HTTP 429", async () => {
      const { HTTPException } = await import("hono/http-exception");
      const envMod = await import("@/config/env");
      const envSpy = vi.spyOn(envMod, "getEnv").mockReturnValue({
        ...envMod.getEnv(),
        CMO_CREATIVE_HARNESS_ENABLED: true,
        CMO_PIECE_HARNESS_MODE: "flagship",
        CMO_CREATIVE_HARNESS_MAX_PER_MONTH: 12,
      });
      try {
        const harness1: CmoMediaPiece = {
          id: "h-race-1",
          channel: "x",
          format: "image",
          status: "draft",
          title: "Flagship race",
          visual: "Diagram",
          socialPostId: "post-r1",
          date: "2026-12-14",
          media: [],
        };
        const nonHarness: CmoMediaPiece = {
          id: "meme-race-1",
          channel: "x",
          format: "image",
          angle: "industry_humor",
          status: "draft",
          title: "Ops humor",
          visual: "Busy ops desk",
          headline: "Monday standup",
          socialPostId: "post-rc1",
          date: "2026-12-15",
          media: [],
        };
        const ctx = {
          cuso: {
            sokoBotId: "bot-1",
            projectId: "project-1",
            workspaceId: "ws-1",
            businessName: "Acme",
          },
          versionId: "v-race",
          connected: new Set(["x", "linkedin"]),
        };
        jobCount.mockResolvedValue(0);
        jobFindMany.mockResolvedValueOnce([]);
        createCreativeHarnessJob.mockRejectedValueOnce(
          new HTTPException(429, { message: "already has 2 creative designs" }),
        );
        createImageJob.mockResolvedValue({ id: "job-img" });
        expectCoreLog(
          "warn",
          "The image studio refused to start a CMO picture",
          1,
        );

        await advanceCmoMedia(ctx, [harness1, nonHarness]);

        expect(createCreativeHarnessJob).toHaveBeenCalledTimes(1);
        expect(createImageJob).toHaveBeenCalledTimes(1);
      } finally {
        envSpy.mockRestore();
      }
    });

    it("uses context.allPieces for flagship selection when advanceCmoMedia runs on a scoped slice", async () => {
      const envMod = await import("@/config/env");
      const envSpy = vi.spyOn(envMod, "getEnv").mockReturnValue({
        ...envMod.getEnv(),
        CMO_CREATIVE_HARNESS_ENABLED: true,
        CMO_PIECE_HARNESS_MODE: "flagship",
        CMO_CREATIVE_HARNESS_MAX_PER_MONTH: 1,
      });
      try {
        const flagship: CmoMediaPiece = {
          id: "x-day-1",
          channel: "x",
          format: "image",
          status: "draft",
          title: "Day 1",
          visual: "Day 1 visual",
          socialPostId: "post-1",
          date: "2026-12-01",
          media: [],
        };
        const overflow: CmoMediaPiece = {
          id: "x-day-2",
          channel: "x",
          format: "image",
          status: "draft",
          title: "Day 2",
          visual: "Day 2 visual",
          socialPostId: "post-2",
          date: "2026-12-02",
          media: [],
        };
        const ctx = {
          cuso: {
            sokoBotId: "bot-1",
            projectId: "project-1",
            workspaceId: "ws-1",
            businessName: "Acme",
          },
          versionId: "v-slice",
          connected: new Set(["x"]),
          allPieces: [flagship, overflow],
        };
        jobCount.mockResolvedValue(0);
        jobFindMany.mockResolvedValueOnce([]);
        createImageJob.mockResolvedValue({ id: "job-plain" });

        // Running scoped to only `overflow` must respect the full-month cap of 1
        // (owned by `flagship`) and use standard image generation, not harness h1.
        await advanceCmoMedia(ctx, [overflow]);

        expect(createCreativeHarnessJob).not.toHaveBeenCalled();
        expect(createImageJob).toHaveBeenCalledTimes(1);
      } finally {
        envSpy.mockRestore();
      }
    });

    it("attaches a succeeded h1 Creative Sandbox Harness job on an imageTreatment card piece instead of breaking early", async () => {
      const envMod = await import("@/config/env");
      const envSpy = vi.spyOn(envMod, "getEnv").mockReturnValue({
        ...envMod.getEnv(),
        CMO_CREATIVE_HARNESS_ENABLED: true,
        CMO_PIECE_HARNESS_MODE: "flagship",
        CMO_CREATIVE_HARNESS_MAX_PER_MONTH: 12,
      });
      try {
        const cardPiece: CmoMediaPiece = {
          id: "x-card-flagship-1",
          channel: "x",
          format: "image",
          imageTreatment: "card",
          status: "draft",
          title: "Benchmark card",
          visual: "Clean comparison visual",
          headline: "Half the review time",
          socialPostId: "post-x-card-1",
          date: "2026-12-14",
          media: [],
        };
        const ctx = {
          cuso: {
            sokoBotId: "bot-1",
            projectId: "project-1",
            workspaceId: "ws-1",
            businessName: "Acme",
          },
          versionId: "v-h1-card",
          connected: new Set(["x"]),
          picksPictures: true,
        };
        const vKey = cmoVisualKey(cardPiece);
        jobCount.mockResolvedValue(0);
        jobFindMany.mockResolvedValueOnce([
          {
            id: "job-h1-card",
            idempotencyKey: `cmo-media:v-h1-card:x-card-flagship-1:0:image:${vKey}:h1`,
            status: "SUCCEEDED",
            prompt: cardPiece.visual,
            error: null,
            styleLayoutOnly: false,
            createdAt: new Date("2026-12-14T10:00:00Z"),
            asset: { id: "asset-h1-card" },
          },
        ]);
        ensureDriveFile.mockResolvedValueOnce({
          id: "drive-card-png-1",
          pathname: "drive/cmo-h1-card.png",
          name: "cmo-h1-card.png",
          size: 1200,
          mimeType: "image/png",
        });
        postFindUnique.mockResolvedValueOnce({
          id: "post-x-card-1",
          provider: "x",
          socialConnectionId: "conn-x-1",
          text: "Benchmark comparison",
          media: [],
          revision: 1,
          status: "DRAFT",
          scheduledAt: new Date("2026-12-20T12:00:00Z"),
          planning: null,
        });
        updateSocialPost.mockResolvedValueOnce({
          id: "post-x-card-1",
          revision: 2,
          status: "DRAFT",
          media: [{ pathname: "drive/cmo-h1-card.png" }],
        });

        await advanceCmoMedia(ctx, [cardPiece]);

        expect(ensureDriveFile).toHaveBeenCalledWith(
          expect.objectContaining({ jobId: "job-h1-card" }),
        );
        expect(updateSocialPost).toHaveBeenCalledWith(
          expect.objectContaining({
            postId: "post-x-card-1",
            media: [
              expect.objectContaining({
                pathname: "drive/cmo-h1-card.png",
              }),
            ],
          }),
        );
      } finally {
        envSpy.mockRestore();
      }
    });

    it("stops chaining new creative harness jobs past CMO_CREATIVE_HARNESS_CHAIN_CUTOFF_MS even with a remote sandbox snapshot", async () => {
      const envMod = await import("@/config/env");
      const envSpy = vi.spyOn(envMod, "getEnv").mockReturnValue({
        ...envMod.getEnv(),
        CMO_CREATIVE_HARNESS_ENABLED: true,
        CMO_CREATIVE_HARNESS_MAX_PER_MONTH: 12,
        CMO_CREATIVE_RENDER_SNAPSHOT_ID: "snap_creative_v1",
      });
      try {
        const nextHarness: CmoMediaPiece = {
          id: "h-aged-1",
          channel: "x",
          format: "image",
          status: "draft",
          title: "Aged flagship",
          visual: "Clean diagram",
          socialPostId: "post-aged-1",
          date: "2026-12-14",
          media: [],
        };
        jobCount.mockResolvedValue(0);
        jobFindMany.mockResolvedValueOnce([]);

        await advanceCmoMedia(
          {
            cuso: {
              sokoBotId: "bot-1",
              projectId: "project-1",
              workspaceId: "ws-1",
              businessName: "Acme",
            },
            versionId: "v-aged",
            connected: new Set(["x"]),
            picksPictures: true,
            harnessChain: {
              startedAtMs: Date.now() - 70_000,
            },
          },
          [nextHarness],
        );

        expect(createCreativeHarnessJob).not.toHaveBeenCalled();
      } finally {
        envSpy.mockRestore();
      }
    });

    it.each([
      [430_000, 1],
      [450_000, 0],
    ])("starts a picture %i ms into a 740 s sync: %i", async (age, started) => {
      const envMod = await import("@/config/env");
      const envSpy = vi.spyOn(envMod, "getEnv").mockReturnValue({
        ...envMod.getEnv(),
        CMO_CREATIVE_HARNESS_ENABLED: true,
        CMO_CREATIVE_HARNESS_MAX_PER_MONTH: 12,
        CMO_CREATIVE_RENDER_SNAPSHOT_ID: "snap_creative_v1",
      });
      try {
        const nextHarness: CmoMediaPiece = {
          id: "h-aged-1",
          channel: "x",
          format: "image",
          status: "draft",
          title: "Aged flagship",
          visual: "Clean diagram",
          socialPostId: "post-aged-1",
          date: "2026-12-14",
          media: [],
        };
        jobCount.mockResolvedValue(0);
        jobFindMany.mockResolvedValueOnce([]);

        await advanceCmoMedia(
          {
            cuso: {
              sokoBotId: "bot-1",
              projectId: "project-1",
              workspaceId: "ws-1",
              businessName: "Acme",
            },
            versionId: "v-aged",
            connected: new Set(["x"]),
            picksPictures: true,
            harnessChain: {
              startedAtMs: Date.now() - age,
              lambdaBudgetMs: 740_000,
            },
          },
          [nextHarness],
        );

        expect(createCreativeHarnessJob).toHaveBeenCalledTimes(started);
      } finally {
        envSpy.mockRestore();
      }
    });
  });

  describe("isCmoMediaJobLive for SUBMISSION_UNCERTAIN", () => {
    it("waits on fresh uncertain rows and stops waiting on aged unreconcilable rows without falRequestId", () => {
      const now = Date.now();
      const freshUncertain = job({
        status: "SUBMISSION_UNCERTAIN",
        assetId: null,
        falRequestId: null,
        createdAt: new Date(now - 5 * 60_000),
      });
      const agedNoRequest = job({
        status: "SUBMISSION_UNCERTAIN",
        assetId: null,
        falRequestId: null,
        createdAt: new Date(now - 50 * 60_000),
      });
      const agedWithRequestUnderSixHours = job({
        status: "SUBMISSION_UNCERTAIN",
        assetId: null,
        falRequestId: "fal-req-123",
        createdAt: new Date(now - 50 * 60_000),
      });
      const agedWithRequestOverSixHours = job({
        status: "SUBMISSION_UNCERTAIN",
        assetId: null,
        falRequestId: "fal-req-456",
        createdAt: new Date(now - 7 * 60 * 60_000),
      });

      expect(isCmoMediaJobLive(freshUncertain, now)).toBe(true);
      expect(cmoSlotAction(piece(), [freshUncertain])).toEqual({
        kind: "wait",
      });

      expect(isCmoMediaJobLive(agedNoRequest, now)).toBe(false);
      expect(cmoSlotAction(piece(), [agedNoRequest])).toMatchObject({
        kind: "start",
        step: "image",
        attempt: 2,
      });

      expect(isCmoMediaJobLive(agedWithRequestUnderSixHours, now)).toBe(true);
      expect(isCmoMediaJobLive(agedWithRequestOverSixHours, now)).toBe(false);
    });
  });
});
