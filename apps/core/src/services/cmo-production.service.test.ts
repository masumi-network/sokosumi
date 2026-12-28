import type {
  CmoCalendarEntry,
  MarketingStrategyPlan,
} from "@sokosumi/soko-bot";
import { waitUntil } from "@vercel/functions";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { coreEvlogMiddleware, recordCoreWarning } from "@/lib/evlog";
import { findCusoForBot } from "@/services/cmo-cuso.service";

import { cmoVisualKey } from "@/services/cmo-media-maker.service";
import type { MarketingStrategyPost } from "@/services/marketing-strategy.service";
import {
  coreLogEvents,
  expectCoreLog,
  expectCoreLogWhys,
} from "@/test/core-log";

const {
  turnFindMany,
  turnFindFirst,
  botFindUniqueOrThrow,
  botFindUnique,
  startTurn,
  isCmoSubscribed,
  listCmoChannels,
  cmoRunnerUserId,
  listCusos,
  scheduleUpdateMany,
  approvedStrategy,
  listPosts,
  listFiles,
  advanceCmoMonthReview,
  getBrandBrain,
  listMediaJobs,
  advanceMedia,
  turnCount,
  subscriptionFindFirst,
  socialConnectionFindFirst,
  toolCallFindMany,
  readCmoSitePages,
  readCmoIndustry,
} = vi.hoisted(() => ({
  readCmoSitePages: vi.fn(
    async (): Promise<{
      complete: boolean;
      pages: { url: string; title: string; facts: string[] }[];
    } | null> => null,
  ),
  readCmoIndustry: vi.fn(
    async (): Promise<{
      items: { id: string; point: string; sourceTitle: string }[];
    } | null> => null,
  ),
  toolCallFindMany: vi.fn(async () => []),
  listMediaJobs: vi.fn(),
  advanceMedia: vi.fn(),
  turnCount: vi.fn(),
  advanceCmoMonthReview: vi.fn(),
  getBrandBrain: vi.fn(),
  approvedStrategy: vi.fn(),
  listPosts: vi.fn(),
  listFiles: vi.fn(),
  cmoRunnerUserId: vi.fn(),
  listCusos: vi.fn(),
  scheduleUpdateMany: vi.fn(),
  turnFindMany: vi.fn(),
  turnFindFirst: vi.fn(),
  botFindUniqueOrThrow: vi.fn(),
  botFindUnique: vi.fn(),
  startTurn: vi.fn(),
  isCmoSubscribed: vi.fn(),
  listCmoChannels: vi.fn(),
  subscriptionFindFirst: vi.fn(),
  socialConnectionFindFirst: vi.fn(),
}));

type ScopeMarker = { key: string; cursorId: string; lastSyncedAt: Date };
const markers = vi.hoisted(() => new Map<string, ScopeMarker>());
// PostgreSQL's clock: the test clock, or the time a test sets.
const pgClock = vi.hoisted(() => ({ now: null as Date | null }));
vi.mock("@/lib/db/database-now", () => ({
  databaseNow: async () => pgClock.now ?? new Date(),
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    syncMetadata: {
      createMany: async ({ data }: { data: ScopeMarker[] }) => {
        for (const row of data) markers.set(row.key, row);
      },
      findMany: async ({
        where,
      }: {
        where: { key: { startsWith: string }; lastSyncedAt: { lte: Date } };
      }) =>
        [...markers.values()].filter(
          (row) =>
            row.key.startsWith(where.key.startsWith) &&
            row.lastSyncedAt <= where.lastSyncedAt.lte,
        ),
      deleteMany: async ({ where }: { where: { key: { in: string[] } } }) => {
        for (const key of where.key.in) markers.delete(key);
      },
    },
    sokoBotSchedule: { updateMany: scheduleUpdateMany },
    sokoBotTurn: {
      findMany: turnFindMany,
      findFirst: turnFindFirst,
      count: turnCount,
    },
    sokoBotToolCall: { findMany: toolCallFindMany },
    projectSocialConnection: { findFirst: socialConnectionFindFirst },
    sokoBot: {
      findUniqueOrThrow: botFindUniqueOrThrow,
      findUnique: botFindUnique,
    },
    polarSubscription: { findFirst: subscriptionFindFirst },
    project: {
      findUnique: async () => ({
        cmoProductionPausedAt: productionLock.pausedAt,
      }),
      updateMany: projectUpdateMany,
    },
    $transaction: async (work: (tx: unknown) => Promise<unknown>) =>
      work({
        $queryRaw: async () => [{ locked: productionLock.free }],
        project: { count: async () => (productionLock.paused ? 1 : 0) },
        sokoBotTurn: { count: turnCount },
      }),
  },
}));
const productionLock = vi.hoisted(() => ({
  free: true,
  paused: false,
  pausedAt: null as Date | null,
}));
const projectUpdateMany = vi.hoisted(() => vi.fn(async () => ({ count: 1 })));

const lastCmoAdminRestartAt = vi.hoisted(() =>
  vi.fn(async () => null as Date | null),
);

vi.mock("@/services/cmo-cuso.service", () => ({
  findCusoForBot: vi.fn(),
  listCusosWithApprovedStrategy: listCusos,
  cmoRunnerUserId,
  listCmoChannels,
  lastCmoAdminRestartAt,
}));
vi.mock("@/services/cmo-billing.service", async () => {
  const { cmoVolumeLevelForTier } = await import("@sokosumi/utils");
  return {
    isCmoSubscribed,
    cmoPlanLevel: async () =>
      cmoVolumeLevelForTier((await subscriptionFindFirst())?.tier ?? null),
  };
});
const nextCommercial = vi.hoisted(() => vi.fn());
const createCommercial = vi.hoisted(() => vi.fn());
vi.mock("@/services/cmo-commercial", () => ({
  nextCmoCommercial: nextCommercial,
}));
vi.mock("@/services/image-studio-jobs.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/image-studio-jobs.service")
  >()),
  createCommercialVideoJob: createCommercial,
}));
const settleCommercialReview = vi.hoisted(() => vi.fn());
vi.mock("@/services/cmo-commercials.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/cmo-commercials.service")
  >()),
  settleCmoCommercialReview: settleCommercialReview,
}));
const keepCusoFirstCompetitorCheck = vi.hoisted(() => vi.fn());
vi.mock("@/services/cmo-competitors.service", () => ({
  keepCusoFirstCompetitorCheck,
}));
vi.mock("@/services/marketing-strategy.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/marketing-strategy.service")
  >()),
  approvedMarketingStrategy: approvedStrategy,
  listMarketingStrategyPosts: listPosts,
  listMarketingStrategyFiles: listFiles,
}));

vi.mock("@/services/soko-bot-control-plane.service", () => ({
  sokoBotControlPlane: { startTurn, reconcileTurn: vi.fn() },
}));

vi.mock("@vercel/functions", () => ({ waitUntil: vi.fn() }));
vi.mock("@/services/cmo-month-review.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/cmo-month-review.service")
  >()),
  advanceCmoMonthReview,
}));
vi.mock("@/services/cmo-media-maker.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/cmo-media-maker.service")
  >()),
  listCmoMediaJobs: listMediaJobs,
  advanceCmoMedia: advanceMedia,
}));
vi.mock("@/services/brand-brain.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/brand-brain.service")>()),
  getBrandBrain,
}));
// The sync's steps before its Cusos; each has its own tests.
vi.mock("@/services/cmo-strategy.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/cmo-strategy.service")>()),
  resumeCmoMonthFinishes: vi.fn(async () => undefined),
}));
vi.mock("@/services/cmo-apply-changes.service", () => ({
  recoverStaleCmoApplies: vi.fn(async () => 0),
}));
vi.mock("@/services/cmo-brand-media.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/cmo-brand-media.service")
  >()),
  scheduleMissingCmoBrandIndex: vi.fn(async () => false),
}));
vi.mock("@/services/cmo-site-pages.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/cmo-site-pages.service")
  >()),
  readCmoSitePages,
  scheduleCmoSitePages: vi.fn(async () => undefined),
}));
vi.mock("@/services/cmo-industry.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/cmo-industry.service")>()),
  readCmoIndustry,
  scheduleCmoIndustry: vi.fn(async () => undefined),
}));

import { cmoPostMediaProblem } from "@/helpers/cmo-post-plan";
import { scheduleCmoIndustry } from "./cmo-industry.service";
import {
  advanceCmoProduction,
  type CmoPiece,
  cmoHiredAt,
  cmoMissingPieceBreakdown,
  cmoMixLedger,
  cmoPartitionProductionPieces,
  cmoPieceLine,
  cmoPieceNeedsProductionRun,
  cmoPieceReady,
  cmoPraiseOnly,
  cmoProductionMessage,
  cmoProductionPieces,
  cmoProductionSteps,
  cmoProofPoints,
  cmoPublishingStatus,
  cmoReadyPieceIds,
  cmoSyncOrder,
  cmoWriterPieces,
  kickCmoProduction,
  readCmoProduction,
  retryOwedCmoScopes,
  syncCmoProduction,
} from "./cmo-production.service";
import { resumeCmoMonthFinishes } from "./cmo-strategy.service";

const NOW = new Date("2026-11-02T08:00:00Z");

describe("cmoMissingPieceBreakdown", () => {
  it("hands a voiceover with a script straight to media and requests only missing scripts", () => {
    const video = piece({
      id: "source",
      channel: "instagram",
      format: "reel",
      shortFormat: "voiceover",
      draft: "Track your order.",
      script: "See where your parcel is before you call support.",
    });
    const copy = piece({
      ...video,
      id: "copy",
      channel: "youtube",
      format: "short",
      videoOf: video.id,
    });
    const missing = piece({
      ...video,
      id: "missing",
      visual: "An older generated scene",
      script: undefined,
    });
    const pieces = [video, copy, missing];
    const context = {
      connected: new Set<string>(),
      failedMedia: new Set<string>(),
      schedulesEveryPost: true,
    };
    expect(cmoWriterPieces(pieces)).toEqual([missing]);
    expect(
      pieces.filter((p) => cmoPieceNeedsProductionRun(p, context)),
    ).toEqual([missing]);
    expect(cmoPieceLine(video, false)).not.toContain("write its visual");
    expect(cmoPieceLine(copy, false)).toContain("its script stays on source");
    expect(cmoPieceLine(missing, false)).toContain("write its script");
    expect(cmoPieceLine(video, true)).toContain("write a different script");
    expect(
      cmoMissingPieceBreakdown(pieces, context.failedMedia, context.connected),
    ).toMatchObject({ making: 2, noVisual: 1 });
  });

  it("classifies missing pieces by unwritten, noVisual, failedMedia, making, unscheduled, and channel", () => {
    const breakdown = cmoMissingPieceBreakdown(
      [
        piece({ id: "u1", channel: "x", draft: undefined }),
        piece({
          id: "nv1",
          channel: "instagram",
          format: "image",
          draft: "Post copy",
          visual: undefined,
        }),
        piece({
          id: "fm1",
          channel: "instagram",
          format: "image",
          draft: "Post copy",
          visual: "Scene",
        }),
        piece({
          id: "mk1",
          channel: "tiktok",
          format: "video",
          draft: "Video copy",
          visual: "Scene",
        }),
        piece({
          id: "us1",
          channel: "x",
          format: "post",
          draft: "Written X post",
          status: "draft",
        }),
      ],
      new Set(["fm1"]),
      new Set(["x", "instagram", "tiktok"]),
    );
    expect(breakdown).toEqual({
      unwritten: 1,
      noVisual: 1,
      failedMedia: 1,
      making: 1,
      unscheduled: 1,
      byChannel: { x: 2, instagram: 2, tiktok: 1 },
    });
  });
});
const APPROVED = Date.parse("2026-11-01T09:00:00Z");
const RUN = `cmo:production:bot-1:${APPROVED}`;

function entry(patch: Partial<CmoCalendarEntry>): CmoCalendarEntry {
  return {
    id: "e1",
    date: "2026-11-05",
    time: "09:00",
    channel: "linkedin",
    format: "text",
    title: "Setup in ten minutes",
    status: "idea",
    approach: "educational",
    ...patch,
  } as CmoCalendarEntry;
}

function piece(
  patch: Partial<CmoCalendarEntry>,
  media: string[] = [],
): CmoPiece {
  return { ...entry(patch), media };
}

/** The approved version's Social post, as the strategy's posts read it. */
function post(
  patch: Partial<CmoCalendarEntry>,
  media: string[] = [],
): MarketingStrategyPost {
  const made = entry(patch);
  return {
    entry: { ...made, socialPostId: made.id },
    entryId: made.id,
    revision: 1,
    media: media.map((pathname) => ({
      pathname,
      fileUrl: `https://blob.example/${pathname}`,
      name: pathname,
      size: 1,
      mimeType: "image/png",
      kind: "image" as const,
    })),
  };
}

function strategy(calendar: CmoCalendarEntry[]): MarketingStrategyPlan {
  return {
    month: "2026-11",
    summary: "Seed recipe videos, then the first-order offer.",
    goals: ["More first orders"],
    pillars: ["Recipes"],
    channels: [{ channel: "linkedin", cadence: "3 a week" }],
    mix: [
      { approach: "educational", share: 60, why: "Teach quick dinners" },
      { approach: "promotional", share: 40, why: "The first-order offer" },
    ],
    calendar,
    previews: [],
    changes: [],
  } as unknown as MarketingStrategyPlan;
}

/** Production turns of Cuso's bot, newest first, as the runs query reads them. */
type Run = {
  clientTurnId: string;
  status: string;
  createdAt: Date;
  completedAt?: Date | null;
};

/**
 * A hire whose Project's approved version became these Social posts, and
 * whose plan holds these other pieces with the files written so far.
 */
function cuso(
  posts: MarketingStrategyPost[],
  runs: Run[] = [],
  other: {
    calendar?: CmoCalendarEntry[];
    contentLanguage?: string;
    files?: Map<string, { fileId: string; media: string[] }>;
  } = {},
) {
  approvedStrategy.mockResolvedValue({
    id: "strategy-1",
    projectId: "project-1",
    plan: {
      ...strategy(other.calendar ?? []),
      contentLanguage: other.contentLanguage,
    },
    approvedAt: new Date(APPROVED),
  });
  listPosts.mockResolvedValue(posts);
  listFiles.mockResolvedValue(other.files ?? new Map());
  turnFindMany.mockResolvedValue(
    runs.map((run) => ({ completedAt: null, ...run })),
  );
  return {
    workspaceId: "ws-1",
    sokoBotId: "bot-1",
    projectId: "project-1",
    businessName: "Acme",
  } as never;
}

const hoursAgo = (hours: number) =>
  new Date(NOW.getTime() - hours * 60 * 60 * 1_000);

describe("cmoHiredAt", () => {
  it("keeps the first approval after a later one replaced it", async () => {
    turnFindFirst.mockResolvedValueOnce({ clientTurnId: `${RUN}:1:0` });
    const later = new Date("2026-11-08T09:00:00Z");
    expect(await cmoHiredAt("bot-1", later)).toEqual(new Date(APPROVED));
  });

  it("falls back to the approval before production started", async () => {
    turnFindFirst.mockResolvedValueOnce(null);
    expect(await cmoHiredAt("bot-1", new Date(APPROVED))).toEqual(
      new Date(APPROVED),
    );
    turnFindFirst.mockResolvedValueOnce(null);
    expect(await cmoHiredAt("bot-1", null)).toBeNull();
  });

  it("ignores pre-restart production turns after an admin in-place restart", async () => {
    const restartedAt = new Date("2026-11-10T09:00:00Z");
    lastCmoAdminRestartAt.mockResolvedValueOnce(restartedAt);
    turnFindFirst.mockResolvedValueOnce(null);

    expect(await cmoHiredAt("bot-1", null)).toBeNull();
    expect(turnFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          sokoBotId: "bot-1",
          createdAt: { gte: restartedAt },
        }),
      }),
    );
  });
});

describe("planned media in production and scheduling", () => {
  const plan = { format: "images", slides: ["a", "b", "c", "d"] };
  const socialPost = {
    provider: "linkedin",
    marketingStrategyId: "v1",
    planning: plan,
  };
  const draft = post({ ...plan, draft: "Written" }, [
    "a.png",
    "b.png",
    "c.png",
    "d.png",
  ]);
  const [a, b] = draft.media;
  const adaptation = {
    ...a,
    pathname: "a-resized.png",
    transformation: {
      provider: "linkedin" as const,
      code: "resize" as const,
      original: a,
      notice: "Resized",
    },
  };
  const video = {
    ...a,
    pathname: "clip.mp4",
    kind: "video" as const,
    mimeType: "video/mp4",
  };

  it("keeps an overdue media hold in production across local midnight", () => {
    const overdue = post(
      { ...plan, date: "2026-11-01", status: "draft", draft: "Written" },
      ["a.png"],
    );
    expect(cmoProductionPieces([overdue], NOW)).toHaveLength(0);
    const held = { ...overdue, mediaHold: true };
    expect(cmoProductionPieces([held], NOW)).toMatchObject([
      { date: "2026-11-01", media: ["a.png"] },
    ]);
    const complete = { ...held, media: draft.media };
    const [ready] = cmoProductionPieces([complete], NOW);
    expect(cmoPieceReady(ready, new Set(["linkedin"]))).toBe(false);
  });

  it("counts each original image once and ignores incompatible files", () => {
    const media = [a, b, adaptation, b, video];
    expect(cmoPostMediaProblem(socialPost, media)).toContain("4 slides");
    const [production] = cmoProductionPieces([{ ...draft, media }], NOW);
    expect(production.media).toEqual(["a.png", "b.png"]);
    expect(cmoPieceReady(production, new Set())).toBe(false);
    expect(cmoProductionSteps([production]).pictured).toBe(0);
    expect(cmoPostMediaProblem(socialPost, draft.media)).toBeNull();
  });

  it("uses LinkedIn's four producible slides for a legacy five-slide plan", () => {
    const planning = { ...plan, slides: [...plan.slides, "e"] };
    expect(
      cmoPostMediaProblem({ ...socialPost, planning }, draft.media),
    ).toBeNull();
    expect(
      cmoPieceReady(
        piece(
          { ...planning, draft: "Written" },
          draft.media.map((file) => file.pathname),
        ),
        new Set(),
      ),
    ).toBe(true);
  });

  it("requires an image for a meme and gives video copies precedence over stale slides", () => {
    const meme = {
      ...socialPost,
      planning: { format: "image", angle: "industry_humor" },
    };
    expect(cmoPostMediaProblem(meme, [video])).toContain("image");
    expect(cmoPostMediaProblem(meme, [{ ...video, kind: "image" }])).toContain(
      "image",
    );
    const copy = {
      ...socialPost,
      provider: "x",
      planning: { ...plan, format: "feed_video", videoOf: "original" },
    };
    expect(cmoPostMediaProblem(copy, draft.media)).toContain("video");
    expect(cmoPostMediaProblem(copy, [video])).toBeNull();
    expect(
      cmoPostMediaProblem({ ...copy, planning: { videoOf: "original" } }, []),
    ).toContain("video");
  });
});

describe("cmoPieceReady", () => {
  const connected = new Set(["instagram"]);

  it("needs the words, the picture its format has, and a schedule on a connected network", () => {
    expect(cmoPieceReady(piece({}), connected)).toBe(false);
    expect(cmoPieceReady(piece({ draft: "Ready to post." }), connected)).toBe(
      true,
    );
    const image = { channel: "linkedin", format: "image", draft: "Words" };
    expect(cmoPieceReady(piece(image), connected)).toBe(false);
    expect(cmoPieceReady(piece(image, ["drive/a.png"]), connected)).toBe(true);
    const instagram = {
      channel: "instagram",
      format: "image",
      draft: "Words",
    };
    // A connected network's piece waits until it is scheduled.
    expect(cmoPieceReady(piece(instagram, ["drive/a.png"]), connected)).toBe(
      false,
    );
    expect(
      cmoPieceReady(
        piece({ ...instagram, status: "scheduled" }, ["drive/a.png"]),
        connected,
      ),
    ).toBe(true);
  });

  it("counts a TikTok video as made once it has its words and video: it waits for the owner, not for Cuso", () => {
    const tiktok = { channel: "tiktok", format: "video", draft: "Words" };
    const withTikTok = new Set(["tiktok"]);
    expect(cmoPieceReady(piece(tiktok), withTikTok)).toBe(false);
    expect(cmoPieceReady(piece(tiktok, ["drive/a.mp4"]), withTikTok)).toBe(
      true,
    );
  });

  it("counts published and skipped pieces as done", () => {
    expect(cmoPieceReady(piece({ status: "published" }), connected)).toBe(true);
    expect(cmoPieceReady(piece({ status: "skipped" }), connected)).toBe(true);
  });
});

describe("a piece kept in the Project's Files", () => {
  it("is made once its file is written, and an ad also needs its picture", () => {
    const article = piece({ channel: "seo", format: "article" });
    expect(cmoPieceReady(article, new Set())).toBe(false);
    expect(cmoPieceReady({ ...article, fileId: "file-1" }, new Set())).toBe(
      true,
    );
    const ad = piece({ channel: "meta_ads", format: "image_ad", fileId: "f" });
    expect(cmoPieceReady(ad, new Set())).toBe(false);
    expect(cmoPieceReady({ ...ad, media: ["image-1"] }, new Set())).toBe(true);
  });

  it("is counted with the month and briefed to be saved as a file", async () => {
    const message = cmoProductionMessage({
      businessName: "Acme",
      strategy: strategy([]),
      pending: [
        piece({ id: "seo-1", channel: "seo", format: "article" }),
        piece({ id: "x-1", channel: "x", format: "post" }),
      ],
      connected: new Set(),
      attempt: 1,
      topUp: false,
    });
    expect(message).toContain(
      "(Project file: save its words with save_strategy part pieces)",
    );
    expect(message).toContain("Core writes the file");
    expect(message).toContain("update_social_post");
  });
});

describe("cmoProductionSteps", () => {
  it("counts the words pass and the pictures pass apart", () => {
    const image = { format: "image" };
    expect(
      cmoProductionSteps([
        piece({ id: "a", draft: "Words" }),
        piece({ ...image, id: "b", draft: "Words" }),
        piece({ ...image, id: "c", draft: "Words" }, ["drive/1.png"]),
        piece({ ...image, id: "d" }, ["drive/1.png"]),
        piece({ id: "e", status: "published" }),
      ]),
    ).toEqual({ written: 4, pictured: 1, needPictures: 3 });
  });
});

describe("cmoReadyPieceIds", () => {
  it("counts a picture for the first piece that uses it, not a second", () => {
    const image = { format: "image", draft: "Words" };
    const ready = cmoReadyPieceIds(
      [
        piece({ ...image, id: "a" }, ["drive/1.png"]),
        piece({ ...image, id: "b" }, ["drive/1.png"]),
        piece({ ...image, id: "c" }, ["drive/2.png"]),
        piece({ id: "d", draft: "Text only" }),
      ],
      new Set(),
    );
    expect([...ready]).toEqual(["a", "c", "d"]);
  });

  it("finishes every post of one talking video, which share its file", () => {
    const talking = { format: "talking_video", draft: "Caption" };
    const pieces = [
      piece({ ...talking, id: "reel", channel: "instagram" }, ["drive/v.mp4"]),
      piece({ ...talking, id: "short", channel: "youtube", videoOf: "tv" }, [
        "drive/v.mp4",
      ]),
    ];
    expect([...cmoReadyPieceIds(pieces, new Set())]).toEqual(["reel", "short"]);
    expect(cmoProductionSteps(pieces)).toMatchObject({
      pictured: 2,
      needPictures: 2,
    });
  });

  it("finishes a short's Reel and TikTok, which show its file", () => {
    // entry.fyi, 2026-11-22: 46 shared Shorts never counted as made.
    const pieces = [
      piece({ id: "yt", channel: "youtube", format: "short", draft: "A" }, [
        "drive/s.mp4",
      ]),
      piece(
        {
          id: "yt@tiktok",
          channel: "tiktok",
          format: "video",
          draft: "B",
          videoOf: "yt",
        },
        ["drive/s.mp4"],
      ),
      piece(
        {
          id: "yt@instagram",
          channel: "instagram",
          format: "reel",
          draft: "C",
          videoOf: "yt",
        },
        ["drive/s.mp4"],
      ),
    ];
    expect([...cmoReadyPieceIds(pieces, new Set())]).toEqual([
      "yt",
      "yt@tiktok",
      "yt@instagram",
    ]);
    expect(cmoProductionSteps(pieces)).toMatchObject({
      pictured: 3,
      needPictures: 3,
    });
  });

  it("finishes a carousel only with its slides, none shared with another piece", () => {
    const carousel = {
      channel: "instagram",
      format: "carousel",
      draft: "Swipe for three fits",
    };
    const ready = cmoReadyPieceIds(
      [
        piece({ ...carousel, id: "two" }, ["s1", "s2"]),
        piece({ ...carousel, id: "three" }, ["s1", "s2", "s3"]),
        piece({ ...carousel, id: "shared" }, ["t1", "t2", "s3"]),
        piece(
          {
            id: "single",
            channel: "instagram",
            format: "image",
            draft: "One picture",
          },
          ["s2"],
        ),
      ],
      new Set(),
    );
    expect([...ready]).toEqual(["three"]);
  });
});

describe("cmoProductionMessage", () => {
  it("lists every piece by its Social post with its approach, and the mix as the calendar holds it", () => {
    const calendar = [
      entry({ id: "a", approach: "educational" }),
      entry({ id: "b", approach: "promotional", channel: "x" }),
    ];
    const message = cmoProductionMessage({
      businessName: "Acme",
      strategy: strategy(calendar),
      pending: calendar.map((item) => piece(item)),
      connected: new Set(["x"]),
      attempt: 1,
      topUp: false,
    });
    expect(message).toContain("- a · 2026-11-05 09:00 · linkedin/text");
    expect(message).toContain("Connected networks: x");
    expect(message).toContain("update_social_post");
    expect(message).toContain("educational 1 of 2 (planned 60%)");
    expect(message).toContain("report_update kind production");
    expect(message).toContain("DONE:");
    expect(cmoMixLedger(strategy(calendar))).toBe(
      "educational 1 of 2 (planned 60%), promotional 1 of 2 (planned 40%)",
    );
  });

  it("names the writing skills by id on a small-context version (cmo-v26)", () => {
    const calendar = [entry({ id: "a" })];
    const input = {
      businessName: "Acme",
      strategy: strategy(calendar),
      pending: calendar.map((item) => piece(item)),
      connected: new Set<string>(),
      attempt: 1,
      topUp: false,
    };
    const full = cmoProductionMessage(input);
    const byId = cmoProductionMessage({ ...input, skillsById: true });
    expect(full).toContain('<skill id="linkedin">');
    expect(byId).not.toContain("<skill id=");
    expect(byId).toMatch(/Writing skills for this month's pieces: .*linkedin/);
    expect(byId).toContain("read_skill");
    expect(byId.length).toBeLessThan(full.length / 2);
  });

  it("asks for a style on every picture, slides included, only where the reference library is set up", () => {
    const withPicture = [entry({ id: "a", format: "image" })];
    const input = {
      businessName: "Acme",
      strategy: strategy(withPicture),
      pending: withPicture.map((item) => piece(item)),
      connected: new Set<string>(),
      attempt: 1,
      topUp: false,
    };
    const brief = cmoProductionMessage({ ...input, styles: true });
    expect(brief).toContain("every piece with a picture takes the look");
    expect(brief).toContain("send visualFileIds as an empty list");
    expect(cmoProductionMessage(input)).not.toContain("find_style_references");
    const carousel = [
      entry({ id: "c", channel: "instagram", format: "carousel" }),
    ];
    expect(
      cmoProductionMessage({
        ...input,
        strategy: strategy(carousel),
        pending: carousel.map((item) => piece(item)),
        styles: true,
      }),
    ).toContain("slideHeadlines: one entry per slide");
    // Text has no picture, and a video is animated from a plain still.
    for (const patch of [
      { id: "b" },
      { id: "v", channel: "tiktok", format: "video" },
    ]) {
      const other = [entry(patch)];
      expect(
        cmoProductionMessage({
          ...input,
          strategy: strategy(other),
          pending: other.map((item) => piece(item)),
          styles: true,
        }),
      ).not.toContain("find_style_references");
    }
  });

  it("makes the whole month from a short plan: titled weeks like week one", () => {
    // The first plan writes week one in full and weeks two to four as titles.
    const calendar = Array.from({ length: 16 }, (_, index) =>
      entry({
        id: `e${index + 1}`,
        date: `2026-11-${String(5 + index).padStart(2, "0")}`,
        title: `Piece ${index + 1}`,
        ...(index < 4 ? { brief: `What piece ${index + 1} shows.` } : {}),
      }),
    );
    const message = cmoProductionMessage({
      businessName: "Acme",
      strategy: strategy(calendar),
      pending: calendar.map((item) => piece(item)),
      connected: new Set(),
      attempt: 1,
      topUp: false,
    });

    expect(message).toContain("Pieces (16):");
    for (const item of calendar) expect(message).toContain(`- ${item.id} ·`);
    expect(message).toContain("brief: What piece 1 shows.");
    expect(message).toContain(
      '"Piece 16" · (no brief: write it from its title, approach and pillar)',
    );
  });

  it("tells a top-up run the month is already made", () => {
    const message = cmoProductionMessage({
      businessName: "Acme",
      strategy: strategy([entry({})]),
      pending: [piece({})],
      connected: new Set(),
      attempt: 3,
      topUp: true,
    });
    expect(message).toContain("The month is made.");
    expect(message).toContain("Connected networks: none yet");
  });

  it("asks a talking video for its script, and its posts on other networks for a caption only", () => {
    const talking = { channel: "instagram", format: "talking_video" };
    const message = cmoProductionMessage({
      businessName: "Acme",
      strategy: strategy([]),
      pending: [
        piece({ ...talking, id: "tv" }),
        piece({
          ...talking,
          id: "written",
          script: "Stop emailing back and forth.",
        }),
        piece({
          ...talking,
          id: "yt",
          channel: "youtube",
          videoOf: "tv",
          script: "Book a demo in one click.",
        }),
      ],
      connected: new Set(),
      attempt: 1,
      topUp: false,
    });
    expect(message).toContain("(write its script)");
    expect(message).toContain(
      "(the talking video of tv on youtube: the same file, so write only this post's own caption, in youtube's own format, about what the video says: \"Book a demo in one click.\"; its script stays on tv)",
    );
    expect(message).not.toContain("(write its visual)");
  });

  it("asks Cuso to omit the optional visual when saving a voiceover script", () => {
    const message = cmoProductionMessage({
      businessName: "Roastery",
      strategy: strategy([]),
      pending: [
        piece({
          channel: "instagram",
          format: "reel",
          shortFormat: "voiceover",
        }),
      ],
      connected: new Set(),
      attempt: 1,
      topUp: true,
    });
    expect(message).toContain("omit visual");
    expect(message).not.toContain("(write its visual)");
  });

  it("asks for a visual and names the proof, and leaves the media to Core", () => {
    const message = cmoProductionMessage({
      businessName: "Acme",
      strategy: strategy([]),
      pending: [
        piece({ id: "c", channel: "instagram", format: "carousel" }),
        piece({ id: "x", channel: "x", format: "image", visual: "A shoe" }),
      ],
      connected: new Set(),
      attempt: 1,
      topUp: true,
      proof: ["Book.io sold 130,000+ NFTs across 70+ titles."],
      failedMedia: new Set(["x"]),
    });
    expect(message).toContain(
      "carousel of 3 slides: give each slide its own supporting sentence in slides and a short title in slideHeadlines · (write its visual)",
    );
    expect(message).toContain(
      "(its picture failed twice: write a different visual)",
    );
    expect(message).toContain(
      "- Book.io sold 130,000+ NFTs across 70+ titles.",
    );
    expect(message).toContain("never call generate_image or generate_video");
  });

  it("fits a full batch on every network in one background turn", () => {
    const channels = [
      ["x", "post"],
      ["linkedin", "text"],
      ["instagram", "carousel"],
      ["facebook", "post"],
      ["tiktok", "video"],
      ["youtube", "short"],
      ["seo", "article"],
      ["newsletter", "issue"],
      ["google_ads", "search"],
      ["meta_ads", "image"],
    ];
    const calendar = Array.from({ length: 60 }, (_, index) => {
      const [channel, format] = channels[index % channels.length] ?? [];
      return entry({
        id: `piece-${index}`,
        channel,
        format,
        title: "A useful report without a visitor profile behind it",
        brief:
          "Show one real report and the decision it settles, in the brand's own words.",
      } as Partial<CmoCalendarEntry>);
    });
    const message = cmoProductionMessage({
      businessName: "Acme",
      strategy: strategy(calendar),
      pending: calendar.map((item) => piece(item)),
      connected: new Set(),
      attempt: 1,
      topUp: false,
    });
    // Over a chat message's 20,000 characters, under a background turn's cap.
    expect(message.length).toBeGreaterThan(20_000);
    expect(message.length).toBeLessThan(100_000);
  });

  it("hands the run the writing skills of the batch's channels only", () => {
    const calendar = [
      entry({ id: "a" }),
      entry({ id: "b", channel: "x", format: "post" }),
    ];
    const message = cmoProductionMessage({
      businessName: "Acme",
      strategy: strategy(calendar),
      pending: calendar.map((item) => piece(item)),
      connected: new Set(),
      attempt: 1,
      topUp: false,
    });
    for (const id of [
      "brand-voice",
      "post-formatting",
      "hooks-and-endings",
      "linkedin",
      "x",
    ])
      expect(message).toContain(`<skill id="${id}">`);
    expect(message).not.toContain('<skill id="instagram">');
    expect(message).not.toContain('<skill id="newsletter">');
    expect(message.indexOf('<skill id="brand-voice">')).toBeLessThan(
      message.indexOf('<skill id="linkedin">'),
    );
  });

  it("frames scoped mid-month production runs around changed pieces and states when no non-social pieces exist for Cuso", () => {
    const socialOnly = [entry({ id: "post-new", channel: "linkedin" })];
    const noCusoWork = cmoProductionMessage({
      businessName: "Acme",
      strategy: strategy(socialOnly),
      pending: socialOnly.map((item) => piece(item)),
      connected: new Set(["linkedin"]),
      attempt: 1,
      topUp: true,
      coreWrites: true,
      scoped: true,
    });
    expect(noCusoWork).toContain(
      "Background run: make the changed pieces for Acme",
    );
    expect(
      noCusoWork.split(
        "There are no non-social pieces for you in this run; leave all other calendar entries untouched.",
      ),
    ).toHaveLength(2);
    expect(noCusoWork).not.toContain("Background run: make Acme's month");

    const filePiece = [
      entry({
        id: "ad-new",
        channel: "google_ads",
        format: "search",
        title: "Search launch ad",
      }),
    ];
    const withCusoWork = cmoProductionMessage({
      businessName: "Acme",
      strategy: strategy([...socialOnly, ...filePiece]),
      pending: [...socialOnly, ...filePiece].map((item) => piece(item)),
      connected: new Set(["linkedin"]),
      attempt: 1,
      topUp: true,
      coreWrites: true,
      scoped: true,
    });
    expect(withCusoWork).toContain(
      "Background run: make the changed pieces for Acme",
    );
    expect(withCusoWork).toContain(
      "Leave all other calendar entries untouched.",
    );
    expect(withCusoWork).toContain("Search launch ad");
  });
});

beforeEach(() => {
  markers.clear();
  pgClock.now = null;
  productionLock.free = true;
  productionLock.pausedAt = null;
});

function stubProduction() {
  isCmoSubscribed.mockResolvedValue(true);
  listCmoChannels.mockResolvedValue([]);
  turnFindFirst.mockResolvedValue({ id: "turn-0" });
  botFindUniqueOrThrow.mockResolvedValue({ sharedRoomId: "room-1" });
  botFindUnique.mockResolvedValue({ versionId: "cmo-v5" });
  cmoRunnerUserId.mockResolvedValue("user-1");
  startTurn.mockResolvedValue({ turnId: "run-1", status: "QUEUED" });
  listMediaJobs.mockResolvedValue([]);
  advanceMedia.mockResolvedValue(undefined);
  turnCount.mockResolvedValue(0);
  socialConnectionFindFirst.mockResolvedValue(null);
}

describe("advanceCmoProduction", () => {
  beforeEach(stubProduction);

  it.each(["short", "talking"])(
    "tracks the parent of an active %s harness outside a writer batch",
    async (step) => {
      const source = post({
        id: "source",
        channel: "instagram",
        format: step === "talking" ? "talking_video" : "reel",
        shortFormat: step === "short" ? "voiceover" : undefined,
        script: "Follow your order from pickup to delivery.",
        draft: "Track your package.",
      });
      listMediaJobs.mockResolvedValue([
        {
          pieceId: step === "talking" ? "video" : source.entry.id,
          slot: 0,
          step,
          visualKey: cmoVisualKey(source.entry),
          status: "RUNNING",
          rejected: false,
          attempt: "h2",
        },
      ]);
      const read = await readCmoProduction(cuso([source]), {
        connected: new Set(["instagram"]),
        subscribed: true,
        now: NOW,
      });
      expect(read.activeVideoHarnessIds).toEqual(new Set(["source"]));
    },
  );

  it.each(["talking", "short"] as const)(
    "keeps a rejected %s master and its copies out of automatic rewrites until an owner requests a remake",
    async (step) => {
      const talking = step === "talking";
      const video = post({
        id: "source",
        channel: "instagram",
        format: talking ? "talking_video" : "reel",
        shortFormat: talking ? undefined : "voiceover",
        script: "Follow your order from pickup to delivery.",
        draft: "Track your package.",
        visual: talking ? undefined : "A package on a doorstep",
      });
      const copy = post({
        ...video.entry,
        id: "copy",
        channel: "youtube",
        format: talking ? "talking_video" : "short",
        videoOf: "source",
      });
      const failed = {
        pieceId: talking ? "video" : "source",
        slot: 0,
        step,
        visualKey: cmoVisualKey(video.entry),
        status: "FAILED",
        rejected: true,
        attempt: "1",
      };
      listMediaJobs.mockResolvedValue([
        ...(talking
          ? []
          : [
              {
                ...failed,
                step: "still",
                status: "SUCCEEDED",
                rejected: false,
                assetId: "opening",
              },
            ]),
        failed,
      ]);
      const setup = cuso([video, copy, post({ id: "words", draft: "Done." })]);
      const context = {
        connected: new Set<string>(),
        subscribed: true,
        now: NOW,
      };
      const read = await readCmoProduction(setup, context);
      expect(read.pending).toEqual([]);
      expect(read.missing).toEqual([]);
      expect(read.failedMedia.size).toBe(0);
      expect(read.status.withoutPicture).toEqual(["source", "copy"]);
      await advanceCmoProduction(setup, NOW);
      expect(startTurn).not.toHaveBeenCalled();
      expect(
        advanceCmoMonthReview.mock.calls[0]?.[0].strategy.calendar,
      ).toMatchObject([{ id: "words" }]);

      const remake = post({ ...video.entry, mediaRegenVersion: 1 });
      const next = await readCmoProduction(cuso([remake]), context);
      expect(next.status.withoutPicture).toEqual([]);
      expect(next.missing.map(({ id }) => id)).toEqual(["source"]);
    },
  );

  it("does not promote a customer complaint in the production brief after a negative cmoPraiseOnly verdict", async () => {
    const point = "The handoff was delayed by three full weeks.";
    const verdict = await cmoPraiseOnly(
      [point],
      async () =>
        ({
          answers: new Map([["p0", { type: "boolean", probability: 0 }]]),
          costUsd: 0,
        }) as never,
    );
    expect(verdict.points).toEqual([]);
    const setup = cuso([post({ id: "post-a" })]);
    botFindUnique.mockResolvedValue({ versionId: "cmo-v23" });
    getBrandBrain.mockResolvedValueOnce({
      body: {
        summary: "Independent studio",
        voice: { tone: "Plain", do: [], dont: [], examples: [] },
        audience: [],
        products: [],
        competitors: [],
        channels: [],
        questions: [],
        profile: {
          customers: {
            answer: "Delivery history",
            findings: [{ point, evidence: "fact", confidence: "high" }],
            openQuestions: [],
          },
        },
      },
    });
    await advanceCmoProduction(setup, NOW);
    const message = startTurn.mock.calls[0]?.[0].message;
    expect(message).toBeTypeOf("string");
    expect(message).not.toContain(point);
  });

  it("waits until the plan is approved and paid for", async () => {
    isCmoSubscribed.mockResolvedValue(false);
    const result = await advanceCmoProduction(cuso([post({})]), NOW);
    expect(result.state).toBe("waiting");
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("never makes a draft: no approved version, no run", async () => {
    const draftOnly = cuso([post({})]);
    approvedStrategy.mockResolvedValue(null);
    const result = await advanceCmoProduction(draftOnly, NOW);
    expect(result.state).toBe("waiting");
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("starts one background run for the month's Social posts, under Cuso's newest turn", async () => {
    const result = await advanceCmoProduction(
      cuso([post({ id: "a" }), post({ id: "b" })]),
      NOW,
    );
    expect(result).toMatchObject({ state: "running", ready: 0, total: 2 });
    const started = startTurn.mock.calls[0]?.[0];
    // In Cuso's shared room, spent as his runner (ADR 0061).
    expect(started).toMatchObject({
      userId: "user-1",
      sokoBotId: "bot-1",
      source: "EVENT",
      personStarted: true,
      clientTurnId: `${RUN}:1:0w0`,
      background: { parentTurnId: "turn-0", destinationRoomId: "room-1" },
      presetRoute: { sandbox: false },
    });
  });

  it("passes the initial cmo.production.snapshot event into startTurn before runtime dispatch and propagates snapshot persistence failure", async () => {
    startTurn.mockResolvedValueOnce({
      turnId: "run-snap",
      sessionId: "sess-snap",
      status: "QUEUED",
    });
    const pA = { ...post({ id: "post-a" }), entryId: "entry-a", revision: 2 };
    const pB = { ...post({ id: "post-b" }), entryId: "entry-b", revision: 5 };
    await advanceCmoProduction(cuso([pA, pB]), NOW);
    expect(startTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        initialRuntimeEvents: [
          {
            type: "cmo.production.snapshot",
            data: {
              versionId: "strategy-1",
              approvedAtMs: APPROVED,
              postRevisions: {
                "post-a": 2,
                "entry-a": 2,
                "post-b": 5,
                "entry-b": 5,
              },
            },
          },
        ],
      }),
    );

    // If startTurn fails (e.g. DB error persisting initialRuntimeEvents),
    // advanceCmoProduction MUST reject instead of returning "running".
    startTurn.mockRejectedValueOnce(
      new Error("simulated runtime event persistence failure"),
    );
    await expect(advanceCmoProduction(cuso([pA]), NOW)).rejects.toThrow(
      /simulated runtime event persistence failure/,
    );
  });

  it("evaluates production eligibility against the project's local day instead of UTC", () => {
    // 2026-11-30T02:00:00Z is 18:00 on 2026-11-29 in America/Los_Angeles,
    // while UTC is already 2026-11-30. A 20:00 local draft on 2026-11-29 must
    // stay eligible in America/Los_Angeles.
    const laEvening = new Date("2026-11-30T02:00:00Z");
    const eveningPost = post({
      id: "la-evening",
      date: "2026-11-29",
      time: "20:00",
    });
    expect(cmoProductionPieces([eveningPost], laEvening, [], "UTC")).toEqual(
      [],
    );
    expect(
      cmoProductionPieces([eveningPost], laEvening, [], "America/Los_Angeles"),
    ).toHaveLength(1);
  });

  it("is not finished while an article has no file, and is once it has one", async () => {
    const article = entry({ id: "seo-1", channel: "seo", format: "article" });
    const missing = await advanceCmoProduction(
      cuso([post({ draft: "Done." })], [], { calendar: [article] }),
      NOW,
    );
    expect(missing).toMatchObject({ state: "running", ready: 1, total: 2 });
    expect(startTurn.mock.calls[0]?.[0].message).toContain("seo-1");

    startTurn.mockClear();
    const written = await advanceCmoProduction(
      cuso(
        [post({ draft: "Done." })],
        [
          {
            clientTurnId: `${RUN}:1:1`,
            status: "COMPLETED",
            createdAt: hoursAgo(1),
          },
        ],
        {
          calendar: [article],
          files: new Map([
            [
              "seo-1",
              { fileId: "file-1", media: [], searchAd: null, adCampaign: null },
            ],
          ]),
        },
      ),
      NOW,
    );
    expect(written).toMatchObject({ state: "ready", ready: 2, total: 2 });
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("reads the runs from Cuso's production turns", async () => {
    await advanceCmoProduction(cuso([post({})]), NOW);
    expect(turnFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          sokoBotId: "bot-1",
          clientTurnId: { startsWith: "cmo:production:" },
        }),
      }),
    );
  });

  it.each(["waiting", "planning", "running", "ready"] as const)(
    "reports publishing counts only after planning on a paid plan (%s)",
    async (state) => {
      const owner = cuso(
        [
          post({ status: "draft", draft: "Copy me" }),
          ...(state === "running"
            ? [
                post({
                  id: "next",
                  format: "image",
                  status: "draft",
                  draft: "Rendering",
                }),
              ]
            : []),
        ],
        [{ clientTurnId: `${RUN}:1:0`, status: "RUNNING", createdAt: NOW }],
      );
      const version = await approvedStrategy();
      approvedStrategy.mockResolvedValueOnce({
        ...version,
        plan: {
          ...version.plan,
          monthWriter: {
            state: "written",
            level: state === "planning" ? "steady" : "all_in",
            attempts: 1,
          },
        },
      });
      const { status } = await readCmoProduction(owner, {
        connected: new Set(),
        subscribed: state !== "waiting",
        level: "all_in",
        now: NOW,
      });
      expect(status.state).toBe(state);
      if (state === "waiting" || state === "planning") {
        expect(status).not.toHaveProperty("publishing");
      } else {
        expect(status.publishing).toMatchObject({
          scheduled: 0,
          written: 1,
          waitingChannels: ["linkedin"],
        });
      }
    },
  );

  it("says starting, not running, while no run works yet", async () => {
    pgClock.now = new Date(APPROVED + 10 * 60 * 1_000);
    const read = await readCmoProduction(cuso([post({})]), {
      connected: new Set(),
      subscribed: true,
      now: NOW,
    });
    expect(read.status).toMatchObject({ state: "starting", written: 0 });
  });

  it("says blocked when no run started for half an hour, and still tries", async () => {
    pgClock.now = new Date(APPROVED + 31 * 60 * 1_000);
    const read = await readCmoProduction(cuso([post({})]), {
      connected: new Set(),
      subscribed: true,
      now: NOW,
    });
    expect(read.status.state).toBe("blocked");
    await advanceCmoProduction(cuso([post({})]), NOW);
    expect(startTurn).toHaveBeenCalledTimes(1);
  });

  it("leaves a working run alone", async () => {
    const result = await advanceCmoProduction(
      cuso(
        [post({})],
        [{ clientTurnId: `${RUN}:1:0`, status: "RUNNING", createdAt: NOW }],
      ),
      NOW,
    );
    expect(result.state).toBe("running");
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("counts the month ready when every post is made, from when the run finished", async () => {
    const finished = hoursAgo(1);
    const result = await advanceCmoProduction(
      cuso(
        [post({ draft: "Done." }), post({ id: "old", status: "published" })],
        [
          {
            clientTurnId: `${RUN}:1:0`,
            status: "COMPLETED",
            createdAt: hoursAgo(2),
            completedAt: finished,
          },
        ],
      ),
      NOW,
    );
    expect(result).toMatchObject({
      state: "ready",
      ready: 1,
      total: 1,
      finishedAt: finished.toISOString(),
      pillars: null,
    });
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("reviews a made month with the brand voice and rewrites under its own title", async () => {
    await advanceCmoProduction(
      cuso(
        [post({ draft: "Done." })],
        [
          {
            clientTurnId: `${RUN}:1:0`,
            status: "COMPLETED",
            createdAt: hoursAgo(2),
          },
        ],
      ),
      NOW,
    );
    const [input] = advanceCmoMonthReview.mock.calls[0] ?? [];
    expect(input).toMatchObject({
      projectId: "project-1",
      version: { id: "strategy-1" },
      voice: null,
      runIdPrefix: `${RUN}:`,
      ready: 1,
      strategy: { pillars: [{ name: "Recipes", share: 100 }] },
    });
    await input.startRewrite("Rewrite these", `${RUN}:review:1`);
    expect(startTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        clientTurnId: `${RUN}:review:1`,
        message: "Rewrite these",
        background: expect.objectContaining({
          title: "Rewrite pieces that miss the strategy for Acme",
        }),
      }),
    );
  });

  it("defers month-ready email until advanceCmoMonthReview finishes and skips it while review is pending", async () => {
    const order: string[] = [];
    const setup = cuso(
      [post({ draft: "Done." })],
      [
        {
          clientTurnId: `${RUN}:1:0`,
          status: "COMPLETED",
          createdAt: hoursAgo(2),
        },
      ],
    );
    approvedStrategy.mockResolvedValue({
      id: "strategy-1",
      projectId: "project-1",
      plan: {
        ...strategy([]),
        channels: [],
        monthWriter: {
          state: "written",
          level: "all_in",
          attempts: 1,
          startedAt: NOW.toISOString(),
        },
      },
      approvedAt: new Date(APPROVED),
    });

    // While review returns "pending", notifyCmoMonthReady must not fire.
    cmoRunnerUserId.mockClear();
    advanceCmoMonthReview.mockImplementationOnce(async () => {
      order.push("review-pending");
      return "pending";
    });
    await advanceCmoProduction(setup, NOW);
    expect(order).toEqual(["review-pending"]);
    expect(cmoRunnerUserId).not.toHaveBeenCalled();

    // Once review returns "done", notifyCmoMonthReady runs strictly AFTER advanceCmoMonthReview.
    order.length = 0;
    advanceCmoMonthReview.mockImplementationOnce(async () => {
      order.push("review-done");
      return "done";
    });
    cmoRunnerUserId.mockImplementationOnce(async () => {
      order.push("notify-ready-lookup");
      return null;
    });
    await advanceCmoProduction(setup, NOW);
    expect(order).toEqual(["review-done", "notify-ready-lookup"]);
  });

  it("wires site-page and industry research into brandFacts for ready month reviews", async () => {
    getBrandBrain.mockResolvedValueOnce({
      body: {
        summary: "Acme routes inbound leads.",
        voice: { tone: "Clear", do: [], dont: [], examples: [] },
        audience: [],
        products: [],
        competitors: [],
        channels: [],
        questions: [],
        profile: {},
      },
    });
    readCmoSitePages.mockResolvedValueOnce({
      complete: true,
      pages: [
        {
          url: "https://acme.example/pricing",
          title: "Pricing",
          facts: ["Starter plan costs $29/mo with a 14-day free trial"],
        },
      ],
    });
    readCmoIndustry.mockResolvedValueOnce({
      items: [
        {
          id: "ind-1",
          point: "Buyers expect routing setup under ten minutes",
          sourceTitle: "Industry Benchmark",
        },
      ],
    });

    await advanceCmoProduction(
      cuso(
        [post({ draft: "Done." })],
        [
          {
            clientTurnId: `${RUN}:1:0`,
            status: "COMPLETED",
            createdAt: hoursAgo(2),
          },
        ],
      ),
      NOW,
    );

    const [input] = advanceCmoMonthReview.mock.calls[0] ?? [];
    expect(readCmoSitePages).toHaveBeenCalledWith("project-1");
    expect(readCmoIndustry).toHaveBeenCalledWith("project-1");
    expect(input.facts).toMatchObject({
      summary: "Acme routes inbound leads.",
      sitePages: [
        {
          url: "https://acme.example/pricing",
          title: "Pricing",
          facts: ["Starter plan costs $29/mo with a 14-day free trial"],
        },
      ],
      industryResearch: [
        {
          id: "ind-1",
          point: "Buyers expect routing setup under ten minutes",
          sourceTitle: "Industry Benchmark",
        },
      ],
    });
  });

  it("skips eager site-page and industry reads when monthReview does not need facts (round 2 or running rewrite)", async () => {
    getBrandBrain.mockResolvedValue({
      body: {
        summary: "Acme routes inbound leads.",
        voice: { tone: "Clear", do: [], dont: [], examples: [] },
        audience: [],
        products: [],
        competitors: [],
        channels: [],
        questions: [],
        profile: {},
      },
    });
    const completedRun = [
      {
        clientTurnId: `${RUN}:1:0`,
        status: "COMPLETED",
        createdAt: hoursAgo(2),
      },
    ];
    const baseCus = cuso([post({ draft: "Done." })], completedRun);
    const baseStrategy = await approvedStrategy();

    // Case 1: round 2 already complete.
    approvedStrategy.mockResolvedValueOnce({
      ...baseStrategy,
      monthReview: {
        round: 2,
        checkedAt: hoursAgo(1).toISOString(),
        pieces: { e1: "Recipes" },
      },
    });
    await advanceCmoProduction(baseCus, NOW);
    expect(readCmoSitePages).not.toHaveBeenCalled();
    expect(readCmoIndustry).not.toHaveBeenCalled();

    // Case 2: round 1 completed review with no rewriteRunId (nothing to rewrite).
    approvedStrategy.mockResolvedValueOnce({
      ...baseStrategy,
      monthReview: {
        round: 1,
        checkedAt: hoursAgo(1).toISOString(),
        pieces: { e1: "Recipes" },
      },
    });
    await advanceCmoProduction(baseCus, NOW);
    expect(readCmoSitePages).not.toHaveBeenCalled();
    expect(readCmoIndustry).not.toHaveBeenCalled();
  });

  it("shows the pillars Jev read beside the plan's", async () => {
    const owner = cuso(
      [post({ draft: "Done." })],
      [
        {
          clientTurnId: `${RUN}:review:1`,
          status: "RUNNING",
          createdAt: hoursAgo(1),
        },
      ],
    );
    approvedStrategy.mockResolvedValue({
      ...(await approvedStrategy()),
      monthReview: {
        round: 1,
        checkedAt: hoursAgo(1).toISOString(),
        pieces: { e1: "Recipes" },
        rewriteRunId: `${RUN}:review:1`,
      },
    });
    const result = await advanceCmoProduction(owner, NOW);
    expect(result.pillars).toEqual({
      shares: [{ name: "Recipes", planned: 100, made: 100, pieces: 1 }],
      rewriting: true,
    });
    expect(advanceCmoMonthReview).not.toHaveBeenCalled();
  });

  it("parses chunked review readyAtStart before chunk suffix and gates queued rewriting on an existing rewrite run", async () => {
    pgClock.now = NOW;
    const owner = cuso(
      [
        post({ id: "e1", draft: "Done.", status: "scheduled" }),
        post({ id: "e2", draft: "Also done.", status: "scheduled" }),
        post({ id: "e3" }),
      ],
      [
        {
          clientTurnId: `${RUN}:review:2:1`,
          status: "COMPLETED",
          createdAt: hoursAgo(1),
          completedAt: hoursAgo(0.5),
        },
      ],
    );
    approvedStrategy.mockResolvedValue({
      ...(await approvedStrategy()),
      monthReview: {
        round: 1,
        checkedAt: hoursAgo(2).toISOString(),
        pieces: { e1: "Recipes", e2: "Recipes" },
        rewriteRunId: `${RUN}:review:2:1`,
        rewriteQueue: [["e3"]],
      },
    });
    // ready === 2 <= readyAtStart(:review:2:1 -> 2, NOT chunk index 1), so stall detection sees no progress and waits.
    const stalledRead = await readCmoProduction(owner, {
      connected: new Set(["linkedin"]),
      subscribed: true,
      now: NOW,
    });
    expect(stalledRead.status.ready).toBe(2);
    expect(stalledRead.status.state).toBe("stuck");
    expect(stalledRead.status.retryAt).not.toBeNull();
    expect(stalledRead.status.pillars?.rewriting).toBe(true);

    // Conversely, :review:1:5 has readyAtStart === 1 (NOT chunk index 5), so ready === 2 > 1 counts as progress.
    turnFindMany.mockResolvedValue([
      {
        clientTurnId: `${RUN}:review:1:5`,
        status: "COMPLETED",
        createdAt: hoursAgo(0.4),
        completedAt: hoursAgo(0.2),
      },
    ]);
    const progressedRead = await readCmoProduction(owner, {
      connected: new Set(["linkedin"]),
      subscribed: true,
      now: NOW,
    });
    expect(progressedRead.status.ready).toBe(2);
    expect(progressedRead.status.state).toBe("starting");
    expect(progressedRead.status.retryAt).toBeNull();

    // If rewriteRunId points to a turn that was never created, rewriting does not stay stuck true.
    turnFindMany.mockResolvedValue([]);
    const orphaned = await readCmoProduction(owner, {
      connected: new Set(["linkedin"]),
      subscribed: true,
      now: NOW,
    });
    expect(orphaned.status.pillars?.rewriting).toBe(false);
  });

  it("makes what the daily watch adds after the month is made", async () => {
    listCmoChannels.mockResolvedValue([
      { provider: "LINKEDIN", status: "ACTIVE" },
    ]);
    await advanceCmoProduction(
      cuso(
        [post({ draft: "Done.", status: "scheduled" }), post({ id: "news" })],
        [
          {
            clientTurnId: `${RUN}:1:0`,
            status: "COMPLETED",
            createdAt: hoursAgo(48),
          },
        ],
      ),
      NOW,
    );
    const started = startTurn.mock.calls[0]?.[0];
    expect(started.clientTurnId).toBe(`${RUN}:2:1w1`);
    expect(started.message).toContain("The month is made.");
    expect(started.message).toContain("- news ·");
    expect(started.message).not.toContain("- e1 ·");
  });

  it("still starts the run when the pictures fail, logging no prompt", async () => {
    listCmoChannels.mockResolvedValue([
      { provider: "LINKEDIN", status: "ACTIVE" },
    ]);
    const warnings = expectCoreLogWhys(
      "warn",
      "CMO pictures did not move on this round",
      ["Advancing the month's pictures threw"],
    );
    advanceMedia.mockRejectedValue(
      new Error("Image job failed for SENTINEL-PROMPT a sunlit bookshop"),
    );
    await advanceCmoProduction(
      cuso(
        [post({ draft: "Done.", status: "scheduled" }), post({ id: "news" })],
        [
          {
            clientTurnId: `${RUN}:1:0`,
            status: "COMPLETED",
            createdAt: hoursAgo(48),
          },
        ],
      ),
      NOW,
    );
    expect(startTurn).toHaveBeenCalledTimes(1);
    expect(warnings[0]?.event).toMatchObject({
      operation: "cmo_media",
      sokoBot: { id: "bot-1" },
      failure: { errorName: "Error" },
    });
    expect(JSON.stringify(coreLogEvents())).not.toContain("SENTINEL-PROMPT");
  });

  it("logs a kicked run's warnings on their own event, not the request's", async () => {
    const warnings = expectCoreLogWhys(
      "warn",
      "CMO pictures did not move on this round",
      ["Advancing the month's pictures threw"],
    );
    advanceMedia.mockRejectedValue(new Error("image studio down"));
    vi.mocked(findCusoForBot).mockResolvedValue(
      cuso([post({ draft: "Done." })], []) as never,
    );
    const app = new Hono();
    app.use(coreEvlogMiddleware());
    app.post("/kick", async (c) => {
      await kickCmoProduction("bot-1");
      // waitUntil work can log while the request's event is still live.
      await vi.mocked(waitUntil).mock.calls[0]?.[0];
      return c.json({ ok: true });
    });
    await app.request("http://localhost/kick", { method: "POST" });
    expect(warnings[0]?.event).toMatchObject({ operation: "cmo_media" });
    expect(warnings[0]?.event.method).toBeUndefined();
    expect(warnings[0]?.event.path).toBeUndefined();
  });

  it("runs one kicked pass per Cuso at a time and joins a kick to the pass that waits", async () => {
    let running = 0;
    let most = 0;
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    advanceMedia.mockImplementation(async () => {
      running += 1;
      most = Math.max(most, running);
      await gate;
      running -= 1;
    });
    cuso([post({ draft: "Done." })], []);
    vi.mocked(findCusoForBot).mockImplementation(
      async (sokoBotId) => ({ sokoBotId }) as never,
    );

    onTestFinished(() => finish());

    await kickCmoProduction("bot-1");
    await vi.waitFor(() => expect(advanceMedia).toHaveBeenCalledTimes(1));
    await kickCmoProduction("bot-1");
    // Joins: a pass with these options has not started yet. Its invocation
    // waits for that pass too.
    await kickCmoProduction("bot-1");
    const calls = vi.mocked(waitUntil).mock.calls;
    expect(calls[2]?.[0]).toBe(calls[1]?.[0]);
    await kickCmoProduction("bot-1", { onlyForEntryIds: ["entry-1"] });
    // Another Cuso does not wait for this one.
    await kickCmoProduction("bot-2");
    expect(waitUntil).toHaveBeenCalledTimes(5);
    await vi.waitFor(() => expect(advanceMedia).toHaveBeenCalledTimes(2));
    expect(vi.mocked(findCusoForBot).mock.calls.map(([id]) => id)).toEqual([
      "bot-1",
      "bot-2",
    ]);

    finish();
    await Promise.all(calls.map(([work]) => work));
    expect(
      vi.mocked(findCusoForBot).mock.calls.filter(([id]) => id === "bot-1"),
    ).toHaveLength(3);
    // Two Cusos at once, never two passes of one.
    expect(most).toBe(2);

    // Nothing waits any more: the next kick runs.
    await kickCmoProduction("bot-1");
    await calls[5]?.[0];
    expect(
      vi.mocked(findCusoForBot).mock.calls.filter(([id]) => id === "bot-1"),
    ).toHaveLength(4);
  });

  it("runs the scopes kicked behind a pass as one pass", async () => {
    // The kick reads the clock; the fixtures are dated against NOW.
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    let finish!: () => void;
    vi.mocked(findCusoForBot).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(null);
        }),
    );
    const scopes = Array.from({ length: 9 }, (_, index) => `entry-${index}`);
    vi.mocked(findCusoForBot).mockResolvedValue(
      cuso(scopes.map((id) => post({ id }))) as never,
    );

    await kickCmoProduction("bot-1");
    await vi.waitFor(() => expect(findCusoForBot).toHaveBeenCalledTimes(1));
    for (const id of scopes)
      await kickCmoProduction("bot-1", { onlyForEntryIds: [id] });
    const calls = vi.mocked(waitUntil).mock.calls;
    // Nine invocations wait for one pass.
    expect(new Set(calls.slice(1).map(([work]) => work)).size).toBe(1);

    finish();
    await Promise.all(calls.map(([work]) => work));
    expect(findCusoForBot).toHaveBeenCalledTimes(2);
    expect(startTurn).toHaveBeenCalledTimes(1);
    expect(
      startTurn.mock.calls[0]?.[0].initialRuntimeEvents?.[0]?.data?.entryIds,
    ).toEqual(scopes);
  });

  it("holds every kicked pass back while the one before it runs, however long", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    // A pass that never exits, and so does the next one.
    const finishes: Array<() => void> = [];
    advanceMedia.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishes.push(resolve);
        }),
    );
    vi.mocked(findCusoForBot).mockResolvedValue(
      cuso([post({ draft: "Done." })], []) as never,
    );
    const passes = () => vi.mocked(findCusoForBot).mock.calls.length;

    await kickCmoProduction("bot-1");
    await vi.advanceTimersByTimeAsync(0);
    expect(advanceMedia).toHaveBeenCalledTimes(1);
    try {
      // One of each kind waits behind the pass that runs.
      await kickCmoProduction("bot-1");
      await kickCmoProduction("bot-1", { onlyIfPending: true });
      await kickCmoProduction("bot-1", { onlyForEntryIds: ["entry-1"] });
      await kickCmoProduction("bot-1", {
        onlyIfPending: true,
        onlyForEntryIds: ["entry-2"],
      });
      // Inside the invocation's limit the pass may still run: nothing starts.
      await vi.advanceTimersByTimeAsync(299_000);
      expect(passes()).toBe(1);
      // Past it, the pass has exited with its invocation: one pass starts,
      // and the other three wait for that one.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(passes()).toBe(2);
      await vi.advanceTimersByTimeAsync(299_000);
      expect(passes()).toBe(2);
      // The last three have nothing to make and run one after the other.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(passes()).toBe(5);
    } finally {
      // The drain after each test awaits every pass.
      for (const finish of finishes) finish();
    }
  });

  it("conservatively merges harnessChain when coalescing waiting kicks and clears it on a fresh kick", async () => {
    const gates: Array<() => void> = [];
    advanceMedia.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          gates.push(resolve);
        }),
    );
    vi.mocked(findCusoForBot).mockResolvedValue(
      cuso([post({ draft: "Done." })], []) as never,
    );
    onTestFinished(() => {
      for (const release of gates) release();
    });

    // Pass 1 holds the per-bot serialization lock.
    await kickCmoProduction("bot-1");
    await vi.waitFor(() => expect(advanceMedia).toHaveBeenCalledTimes(1));

    // Two chained kicks coalesce into the same waiting slot: keep the earliest startedAtMs.
    await kickCmoProduction("bot-1", {
      harnessChain: { startedAtMs: 2_000 },
    });
    await kickCmoProduction("bot-1", {
      harnessChain: { startedAtMs: 1_500 },
    });

    // Release pass 1 -> pass 2 runs with the conservatively merged harnessChain.
    gates.shift()?.();
    await vi.waitFor(() => expect(advanceMedia).toHaveBeenCalledTimes(2));
    expect(advanceMedia.mock.calls[1]?.[0]).toMatchObject({
      harnessChain: { startedAtMs: 1_500 },
    });

    // While pass 2 is in flight, a fresh kick after a chained one starts the clock again.
    const freshAt = Date.now();
    await kickCmoProduction("bot-1", {
      harnessChain: { startedAtMs: 1_500 },
    });
    await kickCmoProduction("bot-1");

    gates.shift()?.();
    await vi.waitFor(() => expect(advanceMedia).toHaveBeenCalledTimes(3));
    expect(
      advanceMedia.mock.calls[2]?.[0].harnessChain.startedAtMs,
    ).toBeGreaterThanOrEqual(freshAt);

    gates.shift()?.();
    await Promise.all(vi.mocked(waitUntil).mock.calls.map(([work]) => work));
  });

  it("retries a scoped kick in the sync when its pass threw, once its invocation is over", async () => {
    expectCoreLog("warn", "CMO production did not start");
    // The kick reads the clock; the fixtures are dated against NOW.
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    vi.mocked(findCusoForBot).mockRejectedValueOnce(new Error("down"));
    await Promise.all(
      ["entry-1", "entry-2"].map((id) =>
        kickCmoProduction("bot-1", { onlyForEntryIds: [id] }),
      ),
    );
    await Promise.all(vi.mocked(waitUntil).mock.calls.map(([work]) => work));
    expect(startTurn).not.toHaveBeenCalled();

    const subject = cuso([post({ id: "entry-1" }), post({ id: "entry-2" })]);
    // An invocation that kicked it may still run it.
    await retryOwedCmoScopes(subject, NOW.getTime() + 299_000);
    expect(startTurn).not.toHaveBeenCalled();
    await retryOwedCmoScopes(subject, NOW.getTime() + 300_000);
    expect(startTurn).toHaveBeenCalledTimes(1);
    expect(
      startTurn.mock.calls[0]?.[0].initialRuntimeEvents?.[0]?.data?.entryIds,
    ).toEqual(["entry-1", "entry-2"]);
    // Retried once: nothing is owed after it.
    await retryOwedCmoScopes(subject, NOW.getTime() + 600_000);
    expect(startTurn).toHaveBeenCalledTimes(1);
  });

  it("preserves a newer kick of the same entry when the older pass acknowledges", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    expectCoreLog("warn", "CMO production did not start");
    const gate = Promise.withResolvers<null>();
    vi.mocked(findCusoForBot)
      .mockReturnValueOnce(gate.promise)
      .mockRejectedValueOnce(new Error("second pass failed"));
    const options = { onlyForEntryIds: ["entry-1"] };
    await kickCmoProduction("bot-1", options);
    await vi.waitFor(() => expect(findCusoForBot).toHaveBeenCalledTimes(1));
    try {
      await kickCmoProduction("bot-1", options);
    } finally {
      gate.resolve(null);
    }
    await Promise.all(vi.mocked(waitUntil).mock.calls.map(([work]) => work));
    await retryOwedCmoScopes(
      cuso([post({ id: "entry-1" })]),
      Date.now() + 300_000,
    );
    expect(startTurn).toHaveBeenCalledTimes(1);
  });

  it("waits for a live pass before retrying an older scope", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    expectCoreLog("warn", "CMO production did not start");
    vi.mocked(findCusoForBot).mockRejectedValueOnce(
      new Error("first pass failed"),
    );
    await kickCmoProduction("bot-1", { onlyForEntryIds: ["entry-1"] });
    await vi.mocked(waitUntil).mock.calls[0]?.[0];
    const gate = Promise.withResolvers<null>();
    vi.mocked(findCusoForBot).mockReturnValueOnce(gate.promise);
    await kickCmoProduction("bot-1");
    await vi.waitFor(() => expect(findCusoForBot).toHaveBeenCalledTimes(2));
    const retry = retryOwedCmoScopes(
      cuso([post({ id: "entry-1" })]),
      Date.now() + 300_000,
    );
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(startTurn).not.toHaveBeenCalled();
    } finally {
      gate.resolve(null);
      await retry;
    }
    expect(startTurn).toHaveBeenCalledTimes(1);
  });

  it("owes nothing after a scoped kick's pass finished", async () => {
    // The kick reads the clock; the fixtures are dated against NOW.
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const subject = cuso([post({ id: "entry-1" })]);
    vi.mocked(findCusoForBot).mockResolvedValue(subject);
    await kickCmoProduction("bot-1", { onlyForEntryIds: ["entry-1"] });
    await Promise.all(vi.mocked(waitUntil).mock.calls.map(([work]) => work));
    expect(startTurn).toHaveBeenCalledTimes(1);
    await retryOwedCmoScopes(subject, NOW.getTime() + 300_000);
    expect(startTurn).toHaveBeenCalledTimes(1);
  });

  it("starts three runs at once, not one per Cuso", async () => {
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    onTestFinished(() => finish());
    startTurn.mockImplementation(async () => {
      await gate;
      return { turnId: "run-1", status: "QUEUED" };
    });
    const subject = cuso([post({})]) as object;
    const passes = Array.from({ length: 10 }, (_, index) =>
      advanceCmoProduction(
        { ...subject, sokoBotId: `bot-${index}` } as never,
        NOW,
      ),
    );
    await vi.waitFor(() => expect(startTurn).toHaveBeenCalledTimes(3));
    // Each start holds its lock's connection: the other seven wait in line.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(startTurn).toHaveBeenCalledTimes(3);
    finish();
    await Promise.all(passes);
    expect(startTurn).toHaveBeenCalledTimes(10);
  });

  it("keeps a kicked run's turn-start warnings off the live request", async () => {
    const warnings = expectCoreLog("warn", "Turn start cleanup stand-in");
    // Stands in for the control plane's own cleanup warning while a turn
    // starts: mixed-context code, so it follows the background marker.
    startTurn.mockImplementation(async () => {
      recordCoreWarning(
        { operation: "soko_bot_turn_start" },
        { message: "Turn start cleanup stand-in", why: "A test stand-in" },
      );
      return { turnId: "run-1", status: "QUEUED" };
    });
    // The kick reads the clock; the fixtures are dated against NOW.
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    vi.mocked(findCusoForBot).mockResolvedValue(
      cuso([post({ id: "a" }), post({ id: "b" })]) as never,
    );
    const app = new Hono();
    app.use(coreEvlogMiddleware());
    app.post("/approve", async (c) => {
      await kickCmoProduction("bot-1");
      // The work logs while the request's event is still live.
      await vi.mocked(waitUntil).mock.calls[0]?.[0];
      return c.json({ ok: true });
    });
    await app.request("http://localhost/approve", { method: "POST" });
    expect(startTurn).toHaveBeenCalledTimes(1);
    expect(warnings[0]?.event).toMatchObject({
      operation: "soko_bot_turn_start",
    });
    expect(warnings[0]?.event.method).toBeUndefined();
    expect(warnings[0]?.event.path).toBeUndefined();
  });

  it("waits three hours after four runs that made nothing, not a day", async () => {
    // CodePat's test copy, 2026-11-21: three writer timeouts, then the cap
    // held the retry past the copy's 10-hour life at 67 of 171.
    pgClock.now = NOW;
    const runs = [1, 2, 3, 4].map((n) => ({
      clientTurnId: `${RUN}:${5 - n}:0`,
      status: "FAILED",
      createdAt: hoursAgo(n / 4),
    }));
    const stuck = await advanceCmoProduction(cuso([post({})], runs), NOW);
    expect(stuck.state).toBe("stuck");
    expect(stuck.retryAt).toBe(hoursAgo(0.25 - 3).toISOString());
    expect(startTurn).not.toHaveBeenCalled();
    const alerts = expectCoreLog(
      "error",
      "A CMO month stopped and Core restarted it",
    );
    const later = hoursAgo(0.25 - 3);
    pgClock.now = later;
    await advanceCmoProduction(cuso([post({})], runs), later);
    expect(startTurn).toHaveBeenCalledTimes(1);
    expect(alerts).toHaveLength(1);
  });

  it("keeps making the month after four runs in a day that each made pieces", async () => {
    // NMKR's test copy, 2026-11-21: four runs in 11 minutes made 67 of 171
    // pieces, and the cap then held the rest for a day.
    pgClock.now = NOW;
    listCmoChannels.mockResolvedValue([
      { provider: "LINKEDIN", status: "ACTIVE" },
    ]);
    const posts = [
      post({
        id: "a",
        date: "2026-11-05",
        draft: "Done.",
        status: "scheduled",
      }),
      post({
        id: "b",
        date: "2026-11-06",
        draft: "Done.",
        status: "scheduled",
      }),
      post({
        id: "c",
        date: "2026-11-07",
        draft: "Done.",
        status: "scheduled",
      }),
      post({ id: "d", date: "2026-11-08" }),
    ];
    const runs = [
      [4, 2],
      [3, 2],
      [2, 1],
      [1, 0],
    ].map(([attempt, ready], index) => ({
      clientTurnId: `${RUN}:${attempt}:${ready}`,
      status: "COMPLETED",
      createdAt: new Date(NOW.getTime() - (index + 1) * 60_000),
    }));
    const status = await advanceCmoProduction(cuso(posts, runs), NOW);
    expect(status.state).toBe("running");
    expect(startTurn.mock.calls[0]?.[0].clientTurnId).toBe(`${RUN}:5:3w3`);
  });

  it("makes nothing while the owner has paused the month, and reads paused", async () => {
    botFindUnique.mockResolvedValue({ versionId: "cmo-v44" });
    productionLock.pausedAt = NOW;
    const status = await advanceCmoProduction(
      cuso([post({ id: "a" }), post({ id: "b" })]),
      NOW,
    );
    expect(status).toMatchObject({ state: "paused", ready: 0, total: 2 });
    expect(startTurn).not.toHaveBeenCalled();
    expect(advanceMedia).not.toHaveBeenCalled();
    expect(advanceCmoMonthReview).not.toHaveBeenCalled();
  });

  it("reads the pause fresh, not from the copy the sync loaded", async () => {
    botFindUnique.mockResolvedValue({ versionId: "cmo-v44" });
    productionLock.pausedAt = NOW;
    const loaded = { ...(cuso([post({})]) as {}), productionPausedAt: null };
    const status = await advanceCmoProduction(loaded as never, NOW);
    expect(status.state).toBe("paused");
    expect(startTurn).not.toHaveBeenCalled();
    expect(advanceMedia).not.toHaveBeenCalled();
  });

  it("lifts the pause of a Cuso moved to a version that cannot resume", async () => {
    botFindUnique.mockResolvedValue({ versionId: "cmo-v43" });
    productionLock.pausedAt = NOW;
    const status = await advanceCmoProduction(cuso([post({})]), NOW);
    expect(projectUpdateMany).toHaveBeenCalledWith({
      where: { id: "project-1", cmoProductionPausedAt: NOW },
      data: { cmoProductionPausedAt: null },
    });
    expect(status.state).not.toBe("paused");
  });

  it("starts no run when the pause lands while the start waits for its lock", async () => {
    productionLock.paused = true;
    const status = await advanceCmoProduction(cuso([post({})]), NOW);
    productionLock.paused = false;
    expect(startTurn).not.toHaveBeenCalled();
    expect(status.state).not.toBe("running");
  });

  it("starts an attempt once when a run's end and the sync race", async () => {
    // NMKR's test copy, 2026-11-21: attempt 3 started twice, 0.6 s apart.
    turnCount.mockImplementation(
      async (args: { where: { clientTurnId?: { startsWith?: string } } }) =>
        args.where.clientTurnId?.startsWith === `${RUN}:1:` ? 1 : 0,
    );
    const status = await advanceCmoProduction(cuso([post({})]), NOW);
    expect(startTurn).not.toHaveBeenCalled();
    expect(status.state).toBe("blocked");
    turnCount.mockResolvedValue(0);
    productionLock.free = false;
    await advanceCmoProduction(cuso([post({})]), NOW);
    productionLock.free = true;
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("waits three hours, not a day, when the last run made nothing ready, then restarts and alerts us", async () => {
    pgClock.now = NOW;
    const posts = [
      post({ draft: "Done." }),
      post({ id: "img", format: "image", draft: "Words" }),
    ];
    // It started with one piece ready and ended with one.
    const runs = [
      { clientTurnId: `${RUN}:1:1`, status: "COMPLETED", createdAt: NOW },
    ];
    const stalled = await advanceCmoProduction(cuso(posts, runs), NOW);
    expect(stalled.state).toBe("stuck");
    expect(stalled.retryAt).toBe(hoursAgo(-3).toISOString());
    expect(startTurn).not.toHaveBeenCalled();
    const alerts = expectCoreLog(
      "error",
      "A CMO month stopped and Core restarted it",
    );
    const later = hoursAgo(-3);
    pgClock.now = later;
    await advanceCmoProduction(cuso(posts, runs), later);
    expect(startTurn).toHaveBeenCalledTimes(1);
    expect(startTurn.mock.calls[0]?.[0].productionRecovery).toBe(true);
    expect(startTurn.mock.calls[0]?.[0].clientTurnId).toBe(`${RUN}:2:1w2`);
    expect(alerts[0]?.event).toMatchObject({
      alert: "cmo_month_unfinished",
      attempt: 2,
      ready: 1,
      total: 2,
    });
    startTurn.mockClear();
    pgClock.now = NOW;
    // A run that crashed is tried again at once.
    await advanceCmoProduction(
      cuso(posts, [{ ...runs[0]!, status: "FAILED" }]),
      NOW,
    );
    expect(startTurn).toHaveBeenCalledTimes(1);
    expect(startTurn.mock.calls[0]?.[0].productionRecovery).toBe(true);
  });

  it("starts at once, without the three-hour wait, when a network was connected after the run that made nothing", async () => {
    pgClock.now = NOW;
    const posts = [
      post({ draft: "Done." }),
      post({ id: "img", format: "image", draft: "Words" }),
    ];
    const runs = [
      { clientTurnId: `${RUN}:1:1`, status: "COMPLETED", createdAt: NOW },
    ];
    socialConnectionFindFirst.mockResolvedValue({ id: "x-connection" });

    const status = await advanceCmoProduction(cuso(posts, runs), NOW);

    expect(status.retryAt).toBeNull();
    expect(startTurn).toHaveBeenCalledTimes(1);
    expect(socialConnectionFindFirst).toHaveBeenCalledWith({
      where: {
        projectId: expect.any(String),
        status: "active",
        connectedAt: { gt: NOW },
      },
      select: { id: true },
    });
  });

  it("does not stall for three hours when a run wrote visual posts whose media is still rendering", async () => {
    pgClock.now = NOW;
    const posts = [
      post({ id: "img-1", format: "image", draft: "Words 1" }),
      post({ id: "img-2", format: "image", draft: "Words 2" }),
      post({ id: "img-3", format: "image" }),
    ];
    // Run 1 started at 0 ready, 0 written and wrote 2 visual posts (ready still 0).
    const runs = [
      {
        clientTurnId: `${RUN}:1:0w0`,
        status: "COMPLETED",
        createdAt: hoursAgo(0.2),
        completedAt: hoursAgo(0.05),
      },
    ];
    const status = await advanceCmoProduction(cuso(posts, runs), NOW);
    expect(status.state).toBe("running");
    expect(status.retryAt).toBeNull();
    expect(startTurn).toHaveBeenCalledTimes(1);
    expect(startTurn.mock.calls[0]?.[0].productionRecovery).toBe(false);
    expect(startTurn.mock.calls[0]?.[0].clientTurnId).toBe(`${RUN}:2:0w2`);

    // A run that neither increased ready nor wrote any new piece still stalls for 3 hours.
    startTurn.mockClear();
    const stagnant = await advanceCmoProduction(
      cuso(posts, [
        {
          clientTurnId: `${RUN}:2:0w2`,
          status: "COMPLETED",
          createdAt: hoursAgo(0.1),
          completedAt: NOW,
        },
      ]),
      NOW,
    );
    expect(stagnant.state).toBe("stuck");
    expect(stagnant.retryAt).toBe(hoursAgo(-3).toISOString());
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("does not count visual-only writing runs toward the four-run idle cap", async () => {
    pgClock.now = NOW;
    const posts = [
      post({ id: "v1", format: "image", draft: "One" }),
      post({ id: "v2", format: "image", draft: "Two" }),
      post({ id: "v3", format: "image", draft: "Three" }),
      post({ id: "v4", format: "image", draft: "Four" }),
      post({ id: "v5", format: "image" }),
    ];
    // Each of the 4 runs wrote 1 visual post (0w0 -> 0w1 -> 0w2 -> 0w3 -> 0w4) with ready still 0.
    const runs = [
      [4, 0, 3],
      [3, 0, 2],
      [2, 0, 1],
      [1, 0, 0],
    ].map(([attempt, ready, written], index) => ({
      clientTurnId: `${RUN}:${attempt}:${ready}w${written}`,
      status: "COMPLETED",
      createdAt: new Date(NOW.getTime() - (index + 2) * 60_000),
      completedAt: new Date(NOW.getTime() - (index + 1) * 60_000),
    }));
    const status = await advanceCmoProduction(cuso(posts, runs), NOW);
    expect(status.state).toBe("running");
    expect(status.retryAt).toBeNull();
    expect(startTurn).toHaveBeenCalledTimes(1);
    expect(startTurn.mock.calls[0]?.[0].clientTurnId).toBe(`${RUN}:5:0w4`);
  });

  it("starts afresh for a newly approved version", async () => {
    await advanceCmoProduction(
      cuso(
        [post({})],
        [
          {
            clientTurnId: "cmo:production:bot-1:1759309200000:1:0",
            status: "COMPLETED",
            createdAt: hoursAgo(30),
          },
        ],
      ),
      NOW,
    );
    expect(startTurn.mock.calls[0]?.[0].clientTurnId).toBe(`${RUN}:1:0w0`);
  });

  it("starts a newly approved version even when the version before used today's runs", async () => {
    // NMKR, 2026-11-19: three runs for the morning's version and a top-up a
    // minute before the new approval left the new month stuck until morning.
    pgClock.now = NOW;
    const earlier = [1, 2, 3, 4].map((n) => ({
      clientTurnId: `cmo:production:bot-1:1759309200000:${5 - n}:0`,
      status: "COMPLETED",
      createdAt: hoursAgo(n),
    }));
    const status = await advanceCmoProduction(cuso([post({})], earlier), NOW);
    expect(status.state).toBe("running");
    expect(startTurn.mock.calls[0]?.[0].clientTurnId).toBe(`${RUN}:1:0w0`);
  });

  it("has Core write the social pieces on cmo-v6 and lists only Cuso's own", async () => {
    botFindUnique.mockResolvedValue({ versionId: "cmo-v6" });
    await advanceCmoProduction(
      cuso([post({ id: "post-a" }), post({ id: "post-b" })]),
      NOW,
    );
    const message = startTurn.mock.calls[0]?.[0].message as string;
    expect(message).toContain(
      "Core writes 2 social pieces of the month for you: call write_month_pieces first, and again until left is 0.",
    );
    expect(message).not.toContain("- post-a");
    expect(message).not.toContain("Pieces (");
  });

  it("keeps cmo-v5's brief: every piece listed, no month writer", async () => {
    await advanceCmoProduction(cuso([post({ id: "post-a" })]), NOW);
    const message = startTurn.mock.calls[0]?.[0].message as string;
    expect(message).not.toContain("write_month_pieces");
    expect(message).toContain("- post-a");
  });

  it("waits for a run still working on the version approved before", async () => {
    const status = await advanceCmoProduction(
      cuso(
        [post({})],
        [
          {
            clientTurnId: "cmo:production:bot-1:1759309200000:1:0",
            status: "RUNNING",
            createdAt: hoursAgo(1),
          },
        ],
      ),
      NOW,
    );
    expect(status.state).toBe("running");
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("does not start a production or month-review run while a foreground CHAT turn is active", async () => {
    turnCount.mockImplementation(
      async (args: { where: { source?: string; parentTurnId?: null } }) =>
        args.where.source === "CHAT" && args.where.parentTurnId === null
          ? 1
          : 0,
    );
    const pendingStatus = await advanceCmoProduction(cuso([post({})]), NOW);
    expect(pendingStatus.state).toBe("blocked");
    expect(startTurn).not.toHaveBeenCalled();

    const readyStatus = await advanceCmoProduction(
      cuso([post({ draft: "Already drafted." })]),
      NOW,
    );
    expect(readyStatus.state).toBe("ready");
    expect(advanceCmoMonthReview).not.toHaveBeenCalled();
    expect(startTurn).not.toHaveBeenCalled();
  });

  describe("a stopped month while a turn is active", () => {
    const stalledRuns = [
      { clientTurnId: `${RUN}:1:1`, status: "COMPLETED", createdAt: NOW },
    ];
    const stalledPosts = () => [
      post({ draft: "Done." }),
      post({ id: "img", format: "image", draft: "Words" }),
    ];
    const activeTurns = (
      isActive: (where: Record<string, unknown>) => boolean,
    ) =>
      turnCount.mockImplementation(
        async (args: { where: Record<string, unknown> }) =>
          isActive(args.where) ? 1 : 0,
      );
    const readStalled = () =>
      readCmoProduction(cuso(stalledPosts(), stalledRuns), {
        connected: new Set(),
        subscribed: true,
        now: NOW,
      });

    it("stays stuck with its retry time while the owner chats, and still holds back a run", async () => {
      pgClock.now = NOW;
      activeTurns((where) => where.source === "CHAT");
      const read = await readStalled();
      expect(read.status.state).toBe("stuck");
      expect(read.status.retryAt).toBe(hoursAgo(-3).toISOString());
      expect(read.working).toBe(true);
      await advanceCmoProduction(cuso(stalledPosts(), stalledRuns), NOW);
      expect(startTurn).not.toHaveBeenCalled();
    });

    it("holds back a due restart while the owner chats", async () => {
      const due = hoursAgo(-3);
      pgClock.now = due;
      activeTurns((where) => where.source === "CHAT");
      const read = await readStalled();
      expect(read.status.state).toBe("starting");
      expect(read.working).toBe(true);
      await advanceCmoProduction(cuso(stalledPosts(), stalledRuns), due);
      expect(startTurn).not.toHaveBeenCalled();
    });

    it("reads running while a watch follow-up works", async () => {
      pgClock.now = NOW;
      activeTurns((where) =>
        JSON.stringify(where).includes(`"startsWith":"watch:"`),
      );
      const read = await readStalled();
      expect(read.status.state).toBe("running");
      expect(read.working).toBe(true);
    });
  });

  it("re-checks active foreground CHAT turns under the advisory lock in onlyOnce", async () => {
    turnCount.mockImplementation(
      async (args: { where: { source?: string; parentTurnId?: null } }) =>
        args.where.source === "CHAT" && args.where.parentTurnId === null
          ? 1
          : 0,
    );
    const status = await advanceCmoProduction(cuso([post({})]), NOW);
    expect(status.state).toBe("blocked");
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("with onlyIfPending skips production and month review when zero undrafted pieces remain, and runs once CHAT settles with pending pieces", async () => {
    // 1. All pieces already drafted (e.g. applyCmoChange only moved/canceled
    //    posts or CHAT drafted every edited post): zero EVENT turns spawned.
    const readyStatus = await advanceCmoProduction(
      cuso([post({ draft: "Drafted during chat." })]),
      NOW,
      { onlyIfPending: true },
    );
    expect(readyStatus.state).toBe("ready");
    expect(startTurn).not.toHaveBeenCalled();
    expect(advanceCmoMonthReview).not.toHaveBeenCalled();
    expect(advanceMedia).not.toHaveBeenCalled();

    // 2. Undrafted pieces still remain after CHAT settles: starts production cleanly.
    const pendingStatus = await advanceCmoProduction(cuso([post({})]), NOW, {
      onlyIfPending: true,
    });
    expect(pendingStatus.state).toBe("running");
    expect(startTurn).toHaveBeenCalledTimes(1);
    expect(startTurn.mock.calls[0]?.[0].clientTurnId).toBe(`${RUN}:1:0w0`);
  });

  it("with onlyForEntryIds ignores untouched pre-existing unmaterialized entries, scopes new runs strictly to patch entries, and keeps first-time approval unscoped", async () => {
    const untouchedSearchAd = entry({
      id: "ad-untouched",
      channel: "google_ads",
      format: "search_ad",
      title: "Pre-existing search ad",
    });
    const untouchedSocialPost: MarketingStrategyPost = {
      ...post({
        id: "post-untouched-row",
        title: "Pre-existing undrafted post",
      }),
      entryId: "entry-untouched-social",
    };
    const draftedEditedPost: MarketingStrategyPost = {
      ...post({
        id: "post-edited-row",
        title: "Edited post drafted in chat",
        draft: "Updated caption written during owner chat.",
      }),
      entryId: "entry-edited",
    };

    // 1. Mid-month patch edited entry-edited (already drafted in chat) while
    //    untouched pre-existing search ad & undrafted social post remain:
    //    zero EVENT turns, zero media kicks, zero month review.
    await advanceCmoProduction(
      cuso([draftedEditedPost, untouchedSocialPost], [], {
        calendar: [untouchedSearchAd],
      }),
      NOW,
      { onlyIfPending: true, onlyForEntryIds: ["entry-edited"] },
    );
    expect(startTurn).not.toHaveBeenCalled();
    expect(advanceMedia).not.toHaveBeenCalled();
    expect(advanceCmoMonthReview).not.toHaveBeenCalled();

    // 2. Mid-month patch added entry-new (not yet drafted) while untouched
    //    pre-existing search ad & social post remain: starts production strictly
    //    scoped to entry-new (never listing or rewriting untouched entries).
    const addedPost: MarketingStrategyPost = {
      ...post({ id: "post-new-row", title: "Brand-new launch post" }),
      entryId: "entry-new",
    };
    const scopedStatus = await advanceCmoProduction(
      cuso([draftedEditedPost, untouchedSocialPost, addedPost], [], {
        calendar: [untouchedSearchAd],
      }),
      NOW,
      { onlyIfPending: true, onlyForEntryIds: ["entry-new"] },
    );
    expect(scopedStatus.state).toBe("running");
    expect(startTurn).toHaveBeenCalledTimes(1);
    const scopedTurnInput = startTurn.mock.calls[0]?.[0];
    expect(scopedTurnInput.message).toContain(
      "Background run: make the changed pieces for",
    );
    expect(scopedTurnInput.message).toContain("Brand-new launch post");
    expect(scopedTurnInput.message).not.toContain("Pre-existing search ad");
    expect(scopedTurnInput.message).not.toContain(
      "Pre-existing undrafted post",
    );
    expect(scopedTurnInput.initialRuntimeEvents).toEqual([
      expect.objectContaining({
        type: "cmo.production.snapshot",
        data: expect.objectContaining({
          entryIds: ["entry-new"],
        }),
      }),
    ]);

    // 3. First-time strategy approval (unscoped advanceCmoProduction): still
    //    includes every unmaterialized piece (social posts + search ads) with
    //    no entryIds restriction on the snapshot.
    startTurn.mockClear();
    const initialStatus = await advanceCmoProduction(
      cuso([untouchedSocialPost, addedPost], [], {
        calendar: [untouchedSearchAd],
      }),
      NOW,
    );
    expect(initialStatus.state).toBe("running");
    expect(startTurn).toHaveBeenCalledTimes(1);
    const initialTurnInput = startTurn.mock.calls[0]?.[0];
    expect(initialTurnInput.message).toContain("Pre-existing search ad");
    expect(initialTurnInput.message).toContain("Pre-existing undrafted post");
    expect(initialTurnInput.message).toContain("Brand-new launch post");
    expect(
      initialTurnInput.initialRuntimeEvents?.[0]?.data?.entryIds,
    ).toBeUndefined();
  });

  it("with onlyForEntryIds lets Core schedule or start media for already-drafted edited posts without spawning an LLM EVENT turn", async () => {
    botFindUnique.mockResolvedValue({ versionId: "cmo-v23" });
    listCmoChannels.mockResolvedValue([
      { provider: "LINKEDIN", status: "ACTIVE" },
    ]);
    const untouchedSearchAd = entry({
      id: "ad-untouched",
      channel: "google_ads",
      format: "search_ad",
      title: "Pre-existing search ad",
    });
    const untouchedSocialPost: MarketingStrategyPost = {
      ...post({
        id: "post-untouched-row",
        title: "Pre-existing undrafted post",
      }),
      entryId: "entry-untouched-social",
    };
    const draftedConnectedPost: MarketingStrategyPost = {
      ...post({
        id: "post-edited-connected",
        channel: "linkedin",
        format: "post",
        status: "draft",
        title: "Rewritten connected LinkedIn post",
        draft: "Complete updated draft written in chat.",
      }),
      entryId: "entry-edited-connected",
    };
    const draftedImagePost: MarketingStrategyPost = {
      ...post({
        id: "post-edited-image",
        channel: "instagram",
        format: "image",
        status: "draft",
        title: "Rewritten Instagram image post",
        draft: "Complete Instagram caption written in chat.",
        visual: "Minimal studio product flatlay on warm linen",
      }),
      entryId: "entry-edited-image",
    };

    const published = post({
      id: "yesterday",
      date: "2026-11-01",
      channel: "instagram",
      format: "image",
      status: "published",
      draft: "Yesterday's launch",
    });
    await advanceCmoProduction(
      cuso(
        [
          draftedConnectedPost,
          draftedImagePost,
          untouchedSocialPost,
          published,
        ],
        [],
        {
          calendar: [untouchedSearchAd],
          contentLanguage: "German",
        },
      ),
      NOW,
      {
        onlyIfPending: true,
        onlyForEntryIds: ["entry-edited-connected", "entry-edited-image"],
      },
    );

    expect(advanceMedia).toHaveBeenCalledTimes(1);
    expect(advanceMedia.mock.calls[0]?.[0]).toMatchObject({
      strategy: { contentLanguage: "German" },
      channelHistory: [{ id: "yesterday", draft: "Yesterday's launch" }],
    });
    const mediaPieces = advanceMedia.mock.calls[0]?.[1] as Array<{
      id: string;
    }>;
    expect(mediaPieces.map((item) => item.id)).toEqual([
      "post-edited-connected",
      "post-edited-image",
    ]);
    expect(startTurn).not.toHaveBeenCalled();
    expect(advanceCmoMonthReview).not.toHaveBeenCalled();
  });

  it("evaluates visual and failed-media requirements on file pieces in cmoPieceNeedsProductionRun and scoped advanceCmoProduction", async () => {
    const metaAdMissingVisual = piece({
      id: "meta-ad-no-visual",
      channel: "meta_ads",
      format: "image_ad",
      title: "Meta image ad missing visual",
      fileId: "file-meta-1",
    });
    const metaAdFailedMedia = piece({
      id: "meta-ad-failed",
      channel: "meta_ads",
      format: "image_ad",
      title: "Meta image ad with failed media",
      fileId: "file-meta-2",
      visual: "Clean product shot on light backdrop",
    });
    const searchAdFiled = piece({
      id: "search-ad-filed",
      channel: "google_ads",
      format: "search_ad",
      title: "Filed Google search ad",
      fileId: "file-search-1",
    });

    // (a) meta_ads/image_ad with fileId + missing visual -> needs production run
    expect(
      cmoPieceNeedsProductionRun(metaAdMissingVisual, {
        connected: new Set(),
        failedMedia: new Set(),
        schedulesEveryPost: true,
      }),
    ).toBe(true);

    // (b) meta_ads/image_ad with fileId + failedMedia -> needs production run
    expect(
      cmoPieceNeedsProductionRun(metaAdFailedMedia, {
        connected: new Set(),
        failedMedia: new Set(["meta-ad-failed"]),
        schedulesEveryPost: true,
      }),
    ).toBe(true);

    // meta_ads/image_ad with fileId + visual and no failedMedia -> Core handles media
    expect(
      cmoPieceNeedsProductionRun(metaAdFailedMedia, {
        connected: new Set(),
        failedMedia: new Set(),
        schedulesEveryPost: true,
      }),
    ).toBe(false);

    // (c) google_ads/search_ad with fileId -> does not need production run (even on legacy pre-cmo-v6 bots)
    expect(
      cmoPieceNeedsProductionRun(searchAdFiled, {
        connected: new Set(["google_ads"]),
        failedMedia: new Set(),
        schedulesEveryPost: false,
      }),
    ).toBe(false);

    // End-to-end scoped advanceCmoProduction: visual file piece missing visual
    // starts a scoped run rather than being stranded once fileId exists.
    botFindUnique.mockResolvedValue({ versionId: "cmo-v23" });
    const status = await advanceCmoProduction(
      cuso([], [], {
        calendar: [
          entry({
            id: "meta-ad-no-visual",
            channel: "meta_ads",
            format: "image_ad",
            title: "Meta image ad missing visual",
          }),
          entry({
            id: "search-ad-filed",
            channel: "google_ads",
            format: "search_ad",
            title: "Filed Google search ad",
          }),
        ],
        files: new Map([
          ["meta-ad-no-visual", { fileId: "file-meta-1", media: [] }],
          ["search-ad-filed", { fileId: "file-search-1", media: [] }],
        ]),
      }),
      NOW,
      {
        onlyIfPending: true,
        onlyForEntryIds: ["meta-ad-no-visual", "search-ad-filed"],
      },
    );
    expect(status.state).toBe("running");
    expect(startTurn).toHaveBeenCalledTimes(1);
    expect(startTurn.mock.calls[0]?.[0].message).toContain(
      "Meta image ad missing visual",
    );
    expect(startTurn.mock.calls[0]?.[0].message).not.toContain(
      "Filed Google search ad",
    );
  });
});

describe("cmoSyncOrder", () => {
  const cycle = (n: number) => new Date(n * 10 * 60 * 1000);

  it("starts each cycle one Cuso further along", () => {
    expect(cmoSyncOrder(["a", "b", "c"], cycle(0))).toEqual(["a", "b", "c"]);
    expect(cmoSyncOrder(["a", "b", "c"], cycle(1))).toEqual(["b", "c", "a"]);
    expect(cmoSyncOrder(["a", "b", "c"], cycle(5))).toEqual(["c", "a", "b"]);
  });

  it("keeps an empty list empty", () => {
    expect(cmoSyncOrder([], cycle(3))).toEqual([]);
  });
});

describe("syncCmoProduction", () => {
  beforeEach(() => {
    nextCommercial.mockResolvedValue(null);
    stubProduction();
    cuso([]);
  });

  it("retries a scoped kick recorded by another function using the supplied sync time", async () => {
    expectCoreLog("warn", "CMO production did not start");
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    vi.mocked(findCusoForBot).mockRejectedValueOnce(new Error("down"));
    await kickCmoProduction("bot-1", { onlyForEntryIds: ["entry-1"] });
    await Promise.all(vi.mocked(waitUntil).mock.calls.map(([work]) => work));
    listCusos.mockResolvedValue([cuso([post({ id: "entry-1" })])]);
    const scopedRuns = () =>
      startTurn.mock.calls.filter(
        ([turn]) => turn.initialRuntimeEvents?.[0]?.data?.entryIds,
      );

    // A cold sync function shares only the database with the API invocation.
    vi.resetModules();
    const sync = (await import("./cmo-production.service")).syncCmoProduction;
    await sync(() => true, NOW);
    expect(scopedRuns()).toHaveLength(0);
    const later = new Date(NOW.getTime() + 300_000);
    await sync(() => true, later);
    expect(scopedRuns()).toHaveLength(1);
    await sync(() => true, later);
    expect(scopedRuns()).toHaveLength(1);
  });

  it("points Cuso's rhythms at his runner once the hirer left", async () => {
    listCusos.mockResolvedValue([
      {
        sokoBotId: "bot-1",
        projectId: "project-1",
        workspaceId: "ws-1",
        websiteUrl: "https://acme.io",
        businessName: "acme.io",
      },
    ]);
    cmoRunnerUserId.mockResolvedValue("owner-2");
    scheduleUpdateMany.mockResolvedValue({ count: 5 });
    await syncCmoProduction();
    expect(scheduleUpdateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        sokoBotId: "bot-1",
        systemKey: {
          in: expect.arrayContaining(["cmo-daily-run", "dreaming"]),
        },
      }),
      data: { requestedByUserId: "owner-2" },
    });
  });

  it("keeps each Cuso's first competitor check, beside his month", async () => {
    const cuso = {
      sokoBotId: "bot-1",
      projectId: "project-1",
      workspaceId: "ws-1",
      websiteUrl: "https://acme.io",
      businessName: "acme.io",
    };
    listCusos.mockResolvedValue([cuso]);
    cmoRunnerUserId.mockResolvedValue("owner-1");
    scheduleUpdateMany.mockResolvedValue({ count: 0 });
    const now = new Date("2026-11-18T21:00:00Z");
    await expect(syncCmoProduction(() => true, now)).resolves.toEqual({
      checked: 1,
      skipped: 0,
    });
    expect(keepCusoFirstCompetitorCheck).toHaveBeenCalledWith(cuso, now);
  });

  it("starts just the next weekly commercial from the approved strategy", async () => {
    const hire = {
      sokoBotId: "bot-1",
      projectId: "project-1",
      workspaceId: "ws-1",
      websiteUrl: "https://acme.io",
      businessName: "acme.io",
    };
    listCusos.mockResolvedValue([hire]);
    cmoRunnerUserId.mockResolvedValue("owner-1");
    scheduleUpdateMany.mockResolvedValue({ count: 0 });
    nextCommercial.mockResolvedValueOnce({
      idempotencyKey: "cmo-commercial:2026-11-16:2",
      week: "2026-11-16",
      index: 1,
    });
    const now = new Date("2026-11-18T21:00:00Z");
    await syncCmoProduction(() => true, now);
    await syncCmoProduction(() => true, now);
    await Promise.all(vi.mocked(waitUntil).mock.calls.map(([work]) => work));
    expect(createCommercial).toHaveBeenCalledTimes(1);
    // Every pass also picks up a delivered film nobody reviewed.
    expect(settleCommercialReview).toHaveBeenCalledWith("project-1", now);
    expect(createCommercial).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "project-1",
        workspaceId: "ws-1",
        userId: "owner-1",
        forCmoMonth: true,
        idempotencyKey: "cmo-commercial:2026-11-16:2",
        maxCredits: 234,
        durationSeconds: 30,
        aspectRatio: "16:9",
        prompt: expect.stringContaining("Recipes"),
        angle: expect.any(String),
      }),
    );
  });

  it("starts no commercial when the owner paused after the sync loaded its Cusos", async () => {
    listCusos.mockResolvedValue([
      {
        sokoBotId: "bot-1",
        projectId: "project-1",
        workspaceId: "ws-1",
        websiteUrl: "https://acme.io",
        businessName: "acme.io",
      },
    ]);
    cmoRunnerUserId.mockResolvedValue("owner-1");
    scheduleUpdateMany.mockResolvedValue({ count: 0 });
    nextCommercial.mockResolvedValue({
      idempotencyKey: "cmo-commercial:2026-11-16:2",
      week: "2026-11-16",
      index: 1,
    });
    botFindUnique.mockResolvedValue({ versionId: "cmo-v44" });
    productionLock.pausedAt = new Date("2026-11-18T20:59:00Z");
    await syncCmoProduction(() => true, new Date("2026-11-18T21:00:00Z"));
    await Promise.all(vi.mocked(waitUntil).mock.calls.map(([work]) => work));
    expect(createCommercial).not.toHaveBeenCalled();
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("advances every Cuso's month before any other step, on the invocation's clock", async () => {
    const order: string[] = [];
    const hire = (sokoBotId: string) => ({
      ...(cuso([post({ draft: "Done." })]) as object),
      sokoBotId,
    });
    listCusos.mockResolvedValue([hire("bot-1"), hire("bot-2")]);
    scheduleUpdateMany.mockImplementation(async () => {
      order.push("rhythms");
      return { count: 0 };
    });
    advanceMedia.mockImplementation(async (context) => {
      order.push(`month:${context.harnessChain?.startedAtMs}`);
    });
    vi.mocked(resumeCmoMonthFinishes).mockImplementationOnce(async () => {
      order.push("finishes");
      return 0;
    });
    vi.mocked(scheduleCmoIndustry).mockImplementationOnce(async () => {
      order.push("industry");
    });

    await syncCmoProduction(() => true, NOW, 1_234);

    // A short video starts only in the sync's first 80 s, so nothing that
    // can take minutes runs before a Cuso's month.
    expect(order).toEqual([
      "month:1234",
      "month:1234",
      "finishes",
      "industry",
      "rhythms",
      "rhythms",
    ]);
  });

  it("logs each Cuso it skipped as its own event, without the error text", async () => {
    const warnings = expectCoreLogWhys(
      "warn",
      "CMO production sync skipped a Cuso",
      [
        "Advancing this Cuso's production or one of its sync steps threw",
        "Advancing this Cuso's production or one of its sync steps threw",
      ],
    );
    const hire = (sokoBotId: string) => ({
      sokoBotId,
      projectId: `project-${sokoBotId}`,
      workspaceId: "ws-1",
      websiteUrl: "https://acme.io",
      businessName: "acme.io",
    });
    listCusos.mockResolvedValue([hire("bot-1"), hire("bot-2")]);
    cmoRunnerUserId.mockRejectedValue(
      new Error("Plan SENTINEL-PLAN launch week could not be read"),
    );
    // Skipped Cusos are the run's failed work, never its idleness.
    await expect(syncCmoProduction()).resolves.toEqual({
      checked: 0,
      skipped: 2,
    });
    expect(warnings.map((warning) => warning.event.sokoBot)).toEqual(
      expect.arrayContaining([{ id: "bot-1" }, { id: "bot-2" }]),
    );
    expect(JSON.stringify(coreLogEvents())).not.toContain("SENTINEL-PLAN");
  });
});

describe("a picture that fails on every visual", () => {
  beforeEach(() => {
    pgClock.now = NOW;
    isCmoSubscribed.mockResolvedValue(true);
    listCmoChannels.mockResolvedValue([]);
    turnCount.mockResolvedValue(0);
    advanceMedia.mockResolvedValue(undefined);
  });

  const words = post({ id: "words", draft: "Done." });
  const picture = post({
    id: "pic",
    format: "image",
    draft: "Words",
    visual: "A card on a desk",
  });
  const failedJobs = (visuals: string[]) =>
    visuals.flatMap((visualKey) =>
      ["1", "2"].map((attempt) => ({
        id: `${visualKey}-${attempt}`,
        pieceId: "pic",
        slot: 0,
        step: "image",
        visualKey,
        status: "FAILED",
        assetId: null,
        prompt: "",
        rejected: false,
        attempt,
        createdAt: NOW,
      })),
    );

  it("leaves it a draft without one after three visuals, and the month is made", async () => {
    // entry.fyi, 2026-11-22: one X post failed the brand check on four
    // visuals and the month read "stopped" for a day.
    listMediaJobs.mockResolvedValue(
      failedJobs(["old-1", "old-2", cmoVisualKey(picture.entry)]),
    );
    const { status, pending } = await readCmoProduction(
      cuso([words, picture]),
      { connected: new Set(), subscribed: true, now: NOW },
    );
    expect(status).toMatchObject({
      state: "ready",
      withoutPicture: ["pic"],
      unreadyFrom: null,
    });
    expect(pending).toEqual([]);
  });

  it("asks a run for another visual while it failed on fewer", async () => {
    listMediaJobs.mockResolvedValue(
      failedJobs(["old-1", cmoVisualKey(picture.entry)]),
    );
    const { status, pending } = await readCmoProduction(
      cuso([words, picture]),
      { connected: new Set(), subscribed: true, now: NOW },
    );
    expect(status.state).not.toBe("ready");
    expect(status.withoutPicture).toEqual([]);
    // The app quiets the month once this is past tomorrow.
    expect(status.unreadyFrom).toBe(picture.entry.date);
    expect(pending.map((piece) => piece.id)).toEqual(["pic"]);
  });
});

describe("the month the plan bought", () => {
  /** Four X posts a day for two days, and a talking video shown on YouTube too. */
  const month = [
    ...["2026-11-05", "2026-11-06"].flatMap((date) =>
      ["a", "b", "c", "d"].map((slot) =>
        post({ id: `x-${date}-${slot}`, date, channel: "x", format: "post" }),
      ),
    ),
    post({
      id: "v1",
      date: "2026-11-07",
      channel: "instagram",
      format: "talking_video",
    }),
    post({
      id: "v1@youtube",
      date: "2026-11-07",
      channel: "youtube",
      format: "talking_video",
      videoOf: "v1",
    }),
  ];
  const read = async (tier: string | null) => {
    subscriptionFindFirst.mockResolvedValueOnce(tier ? { tier } : null);
    return readCmoProduction(cuso(month), {
      connected: new Set(["x", "instagram", "youtube"]),
      subscribed: true,
      now: NOW,
    });
  };

  it("makes two X posts a day on Starter, and the rest waits for a bigger plan", async () => {
    const { status, pieces } = await read("starter");
    expect(status.level).toBe("steady");
    expect(pieces.map((piece) => piece.id)).toEqual([
      "x-2026-11-05-a",
      "x-2026-11-05-b",
      "x-2026-11-06-a",
      "x-2026-11-06-b",
      "v1",
      "v1@youtube",
    ]);
    expect(status.total).toBe(6);
    expect(status.beyondPlan).toEqual([
      "x-2026-11-05-c",
      "x-2026-11-05-d",
      "x-2026-11-06-c",
      "x-2026-11-06-d",
    ]);
  });

  it("makes more of the same month on Growth, and all of it on Scale", async () => {
    expect((await read("growth")).status).toMatchObject({
      level: "active",
      total: 8,
    });
    expect((await read("scale")).status).toMatchObject({
      level: "all_in",
      total: 10,
      beyondPlan: [],
    });
  });

  it("makes all of it on Tester credits, with no plan bought", async () => {
    expect((await read(null)).status).toMatchObject({
      level: "all_in",
      total: 10,
    });
  });
});

// cmo-v8: NMKR's month opened two posts on "One G2 review, rated 4.0/5"
// whose reviewer found the fees "somewhat high".
describe("cmoPraiseOnly", () => {
  const lukewarm =
    "One G2 review rates NMKR Studio 4.0/5 and says its percentage fees feel somewhat high.";
  const praise = "TURF says NMKR's API saved countless development hours.";
  const fact = "Book.io sold over 130,000 NFTs with NMKR.";

  it("keeps clear praise and facts and leaves out a lukewarm review", async () => {
    const evaluate = vi.fn(
      async ({ state }: { state: { points: { point: string }[] } }) => ({
        answers: new Map(
          state.points.map(({ point }, index) => [
            `p${index}`,
            { type: "boolean", probability: point === lukewarm ? 0.1 : 0.9 },
          ]),
        ),
        costUsd: 0.000_1,
      }),
    );
    const kept = await cmoPraiseOnly(
      [praise, lukewarm, fact],
      evaluate as never,
    );
    expect(kept.points).toEqual([praise, fact]);
    // Read once: the same points ask Jev nothing again.
    const again = await cmoPraiseOnly(
      [praise, lukewarm, fact],
      evaluate as never,
    );
    expect(again).toEqual({ points: [praise, fact], costUsd: 0 });
    expect(evaluate).toHaveBeenCalledTimes(1);
  });

  it("fails closed when Jev throws or omits a verdict, and retries once Jev answers", async () => {
    const fact = "Acme Studio lists an independent mint audit at 150 ADA.";
    const germanComplaint =
      "Ein Nutzer klagt auf Trustpilot über 2 Sterne und langsamen Support.";
    const failing = vi.fn(async () => {
      throw new Error("timeout");
    });
    expect(
      (await cmoPraiseOnly([fact, germanComplaint], failing as never)).points,
    ).toEqual([]);

    const omitted = vi.fn(async () => ({
      answers: new Map(),
      costUsd: 0.000_1,
    }));
    expect(
      (await cmoPraiseOnly([fact, germanComplaint], omitted as never)).points,
    ).toEqual([]);

    // Neither failed nor omitted calls are cached: a healthy Jev call answers next.
    const healthy = vi.fn(
      async ({ state }: { state: { points: { point: string }[] } }) => ({
        answers: new Map(
          state.points.map(({ point }, index) => [
            `p${index}`,
            { type: "boolean", probability: point === fact ? 0.92 : 0.08 },
          ]),
        ),
        costUsd: 0.000_1,
      }),
    );
    expect(
      (await cmoPraiseOnly([fact, germanComplaint], healthy as never)).points,
    ).toEqual([fact]);
  });
});

describe("cmoPieceLine", () => {
  it("asks the short writer to choose a script and format before any scene", () => {
    const short = piece({ channel: "instagram", format: "reel" });
    expect(cmoPieceLine(short, false, true)).toContain(
      "write its script and choose a shortFormat",
    );
    expect(cmoPieceLine(short, false)).toContain("write its visual");
    expect(
      cmoPieceLine({ ...short, shortFormat: "top_three" }, false, true),
    ).toContain("write its visual");
  });

  it("passes stage and why to the writer alongside title and claim", () => {
    const line = cmoPieceLine(
      piece({
        id: "x-stage-1",
        channel: "linkedin",
        format: "text",
        title: "Fee comparison",
        stage: "desire",
        why: "Buyers compare per-mint fees before committing to a launch tool.",
        claim: "Studio charges 3% per mint with no monthly subscription.",
      }),
      false,
    );
    expect(line).toContain("stage: desire");
    expect(line).toContain(
      "why: Buyers compare per-mint fees before committing to a launch tool.",
    );
    expect(line).toContain(
      "claim: Studio charges 3% per mint with no monthly subscription.",
    );
  });

  it("shows hydrated parent script and visual on a short-video videoOf child", () => {
    const line = cmoPieceLine(
      piece({
        id: "s1@tiktok",
        channel: "tiktok",
        format: "video",
        title: "Walkthrough",
        videoOf: "s1",
        script: "Three screens from upload to minted token.",
        visual: "Phone screen recording of Studio upload flow.",
      }),
      false,
    );
    expect(line).toContain(
      'about what the video says: "Three screens from upload to minted token."; shows: Phone screen recording of Studio upload flow.; its visual stays on s1)',
    );
  });
});

describe("cmoProofPoints", () => {
  it("keeps proof and customer facts while quarantining reputation and pain/objection quotes", () => {
    const points = cmoProofPoints({
      ownerVerified: {
        proof: ["Book.io sold over 130,000 NFT books with NMKR."],
        customers: ["TURF saved weeks of custom minting code using the API."],
      },
      profile: {
        proof: {
          answer: "Customer milestones.",
          findings: [
            {
              point: "Book.io sold over 130,000 NFT books with NMKR.",
              evidence: "fact",
              confidence: "high",
            },
            {
              point:
                "Buyers worry the 3% mint fee adds up on high-volume drops.",
              evidence: "claim",
              confidence: "high",
            },
            {
              point: "Probably converts 20% of visitors.",
              evidence: "inference",
              confidence: "low",
            },
          ],
          openQuestions: [],
        },
        customers: {
          answer: "Who uses it.",
          findings: [
            {
              point: "Unconfirmed customer result.",
              evidence: "fact",
              confidence: "high",
            },
            {
              point: "TURF saved weeks of custom minting code using the API.",
              evidence: "fact",
              confidence: "high",
            },
            {
              point: "Setup docs felt confusing on first launch.",
              evidence: "claim",
              confidence: "high",
            },
          ],
          openQuestions: [],
        },
        reputation: {
          answer: "Third-party reviews.",
          findings: [
            {
              point:
                "A Trustpilot review gave 1 star and called support unresponsive.",
              evidence: "claim",
              confidence: "high",
            },
          ],
          openQuestions: [],
        },
      },
      voiceOfCustomer: [
        {
          quote: "Buyers worry the 3% mint fee adds up on high-volume drops.",
          kind: "objection",
          source: "G2",
        },
        {
          quote: "Setup docs felt confusing on first launch.",
          kind: "pain",
          source: "Reddit",
        },
        {
          quote: "TURF saved weeks of custom minting code using the API.",
          kind: "outcome",
          source: "Case study",
        },
      ],
    } as never);

    expect(points).toEqual([
      "Book.io sold over 130,000 NFT books with NMKR.",
      "TURF saved weeks of custom minting code using the API.",
    ]);
  });
});

describe("connected-only production and parked placeholders", () => {
  it("generates only connected channels and non-social pieces, parking unconnected social slots", () => {
    const pieces = [
      piece({ id: "li-1", channel: "linkedin", date: "2026-11-05" }),
      piece({ id: "x-1", channel: "x", date: "2026-11-05" }),
      piece({ id: "ig-1", channel: "instagram", date: "2026-11-06" }),
      piece({
        id: "seo-1",
        channel: "seo",
        format: "article",
        date: "2026-11-07",
      }),
      piece({
        id: "nl-1",
        channel: "newsletter",
        format: "issue",
        date: "2026-11-08",
      }),
    ];
    const result = cmoPartitionProductionPieces(pieces, new Set(["linkedin"]), {
      manualChannels: [],
      dismissedChannels: [],
      planChannels: [
        { channel: "linkedin" },
        { channel: "x" },
        { channel: "instagram" },
      ],
    });
    expect(result.active.map((p) => p.id)).toEqual(["li-1", "seo-1", "nl-1"]);
    expect(result.parked.map((p) => p.id)).toEqual(["x-1", "ig-1"]);
  });

  it("generates 2 earliest sample posts on the top planned channel when zero channels are connected", () => {
    const pieces = [
      piece({ id: "x-1", channel: "x", date: "2026-11-04" }),
      piece({ id: "li-1", channel: "linkedin", date: "2026-11-05" }),
      piece({ id: "li-2", channel: "linkedin", date: "2026-11-07" }),
      piece({ id: "li-3", channel: "linkedin", date: "2026-11-09" }),
      piece({ id: "ig-1", channel: "instagram", date: "2026-11-06" }),
      piece({
        id: "seo-1",
        channel: "seo",
        format: "article",
        date: "2026-11-05",
      }),
    ];
    const result = cmoPartitionProductionPieces(pieces, new Set(), {
      manualChannels: [],
      dismissedChannels: [],
      planChannels: [
        { channel: "linkedin" },
        { channel: "x" },
        { channel: "instagram" },
      ],
    });
    expect(result.active.map((p) => p.id)).toEqual(["li-1", "li-2", "seo-1"]);
    expect(result.parked.map((p) => p.id)).toEqual(["x-1", "li-3", "ig-1"]);
  });

  it("activates shared parent videos when any alsoOn or videoOf sibling channel is active, leaving unconnected siblings parked", () => {
    const pieces = [
      piece({
        id: "vid-ig",
        channel: "instagram",
        format: "short_video",
        alsoOn: ["youtube", "tiktok"],
        date: "2026-11-05",
      }),
      piece({
        id: "vid-yt",
        channel: "youtube",
        format: "short_video",
        videoOf: "vid-ig",
        date: "2026-11-05",
      }),
      piece({
        id: "vid-tt",
        channel: "tiktok",
        format: "short_video",
        videoOf: "vid-ig",
        date: "2026-11-05",
      }),
    ];
    const result = cmoPartitionProductionPieces(pieces, new Set(["youtube"]), {
      manualChannels: [],
      dismissedChannels: [],
      planChannels: [
        { channel: "instagram" },
        { channel: "youtube" },
        { channel: "tiktok" },
      ],
    });
    expect(result.active.map((p) => p.id)).toEqual(["vid-ig", "vid-yt"]);
    expect(result.parked.map((p) => p.id)).toEqual(["vid-tt"]);
  });

  it("respects manualChannels and omits dismissedChannels from both active and parked lists", () => {
    const pieces = [
      piece({ id: "li-1", channel: "linkedin", date: "2026-11-05" }),
      piece({ id: "ig-1", channel: "instagram", date: "2026-11-06" }),
      piece({ id: "fb-1", channel: "facebook", date: "2026-11-07" }),
    ];
    const result = cmoPartitionProductionPieces(pieces, new Set(["linkedin"]), {
      manualChannels: ["instagram"],
      dismissedChannels: ["facebook"],
      planChannels: [
        { channel: "linkedin" },
        { channel: "instagram" },
        { channel: "facebook" },
      ],
    });
    expect(result.active.map((p) => p.id)).toEqual(["li-1", "ig-1"]);
    expect(result.parked.map((p) => p.id)).toEqual([]);
  });

  it("keeps already-made drafts active even if the channel is not connected", () => {
    const pieces = [
      piece({
        id: "ig-done",
        channel: "instagram",
        draft: "Already written.",
        date: "2026-11-05",
      }),
      piece({
        id: "ig-idea",
        channel: "instagram",
        date: "2026-11-07",
      }),
    ];
    const result = cmoPartitionProductionPieces(pieces, new Set(["linkedin"]), {
      manualChannels: [],
      dismissedChannels: [],
      planChannels: [{ channel: "linkedin" }, { channel: "instagram" }],
    });
    expect(result.active.map((p) => p.id)).toEqual(["ig-done"]);
    expect(result.parked.map((p) => p.id)).toEqual(["ig-idea"]);
  });

  it("reports parkedForChannel in readCmoProduction and excludes parked pieces from active total", async () => {
    stubProduction();
    const owner = cuso([
      post({ id: "li-1", channel: "linkedin", date: "2026-11-05" }),
      post({ id: "ig-1", channel: "instagram", date: "2026-11-06" }),
      post({ id: "ig-2", channel: "instagram", date: "2026-11-08" }),
    ]);
    const read = await readCmoProduction(owner, {
      connected: new Set(["linkedin"]),
      subscribed: true,
      now: NOW,
    });
    expect(read.pieces.map((p) => p.id)).toEqual(["li-1"]);
    expect(read.status.total).toBe(1);
    expect(read.status.parkedForChannel).toEqual(["ig-1", "ig-2"]);
  });

  it("includes editorial angle, live trend format, and structured research ids in cmoPieceLine", () => {
    const line = cmoPieceLine(
      piece({
        id: "m-x-20261209-1",
        channel: "x",
        format: "post",
        title: "Why off-chain artwork disappears after launch",
        brief:
          "Show how fragile off-chain hosts break NFT artwork after minting.",
        angle: "trend_adapted",
        trendFormat: "Side-by-side latency receipt (hook: Before vs after)",
        sourceIds: ["i112", "i42"],
      }),
      false,
    );
    expect(line).toContain("angle: trend_adapted");
    expect(line).toContain(
      "trend format: Side-by-side latency receipt (hook: Before vs after)",
    );
    expect(line).toContain("research: i112, i42");
    expect(line).toContain(
      "brief: Show how fragile off-chain hosts break NFT artwork after minting.",
    );
  });

  it("treats NEEDS_APPROVAL, FAILED, and MISSED connected posts as ready instead of launching doomed cron runs", () => {
    const connected = new Set(["linkedin"]);
    for (const socialPostStatus of [
      "NEEDS_APPROVAL",
      "FAILED",
      "MISSED",
    ] as const) {
      expect(
        cmoPieceReady(
          {
            ...piece({
              channel: "linkedin",
              format: "post",
              status: "draft",
              draft: "Written caption.",
            }),
            socialPostStatus,
          },
          connected,
        ),
      ).toBe(true);
    }
    // Plain unscheduled DRAFT on a connected network still waits to be scheduled.
    expect(
      cmoPieceReady(
        {
          ...piece({
            channel: "linkedin",
            format: "post",
            status: "draft",
            draft: "Written caption.",
          }),
          socialPostStatus: "DRAFT",
        },
        connected,
      ),
    ).toBe(false);
  });
});

describe("rolling 7-day production horizon", () => {
  it("generates only today through today + 7 days and queues Day 8+ in upcomingForHorizon", async () => {
    const pieces = [
      post({ id: "day-0", channel: "x", date: "2026-11-02" }),
      post({ id: "day-7", channel: "x", date: "2026-11-09" }),
      post({ id: "day-8", channel: "x", date: "2026-11-10" }),
      post({ id: "day-15", channel: "x", date: "2026-11-17" }),
      post({ id: "ig-day-15", channel: "instagram", date: "2026-11-17" }),
    ];
    const read = await readCmoProduction(cuso(pieces), {
      connected: new Set(["x"]),
      subscribed: true,
      now: NOW,
    });
    expect(read.pieces.map((p) => p.id)).toEqual(["day-0", "day-7"]);
    expect(read.status.total).toBe(2);
    expect(read.status.horizonDays).toBe(7);
    expect(read.status.horizonUntil).toBe("2026-11-09");
    expect(read.status.upcomingForHorizon).toEqual(["day-8", "day-15"]);
    // Unconnected channels remain parked across the full month.
    expect(read.status.parkedForChannel).toEqual(["ig-day-15"]);
  });

  it("automatically pulls Day +8 into active when the clock advances by one day", async () => {
    const pieces = [
      post({ id: "day-7", channel: "x", date: "2026-11-09" }),
      post({ id: "day-8", channel: "x", date: "2026-11-10" }),
      post({ id: "day-9", channel: "x", date: "2026-11-11" }),
    ];
    const nextDay = new Date("2026-11-03T08:00:00Z");
    const read = await readCmoProduction(cuso(pieces), {
      connected: new Set(["x"]),
      subscribed: true,
      now: nextDay,
    });
    expect(read.pieces.map((p) => p.id)).toEqual(["day-7", "day-8"]);
    expect(read.status.horizonUntil).toBe("2026-11-10");
    expect(read.status.upcomingForHorizon).toEqual(["day-9"]);
  });

  it("keeps already-started Day 8+ pieces active and lets forceActiveIds pull one forward", () => {
    const pieces = [
      piece({
        id: "started-day-12",
        channel: "x",
        date: "2026-11-14",
        status: "draft",
        draft: "Already written.",
      }),
      piece({ id: "forced-day-15", channel: "x", date: "2026-11-17" }),
      piece({ id: "later-day-20", channel: "x", date: "2026-11-22" }),
    ];
    const result = cmoPartitionProductionPieces(pieces, new Set(["x"]), {
      horizonUntil: "2026-11-09",
      forceActiveIds: new Set(["forced-day-15"]),
    });
    expect(result.active.map((p) => p.id)).toEqual([
      "started-day-12",
      "forced-day-15",
    ]);
    expect(result.upcoming.map((p) => p.id)).toEqual(["later-day-20"]);
    expect(result.parked).toEqual([]);
  });
});

describe("social publishing status", () => {
  const x = piece({
    channel: "x",
    status: "draft",
    draft: "A preview",
    format: "post",
  });
  const paused = piece({ channel: "instagram", format: "image" });
  it("matches mixed-case channels and lists each network once", () => {
    const active = [
      piece({ channel: "LinkedIn", status: "scheduled", draft: "First" }),
      piece({ channel: "linkedin", status: "scheduled", draft: "Second" }),
      piece({ channel: "X", status: "draft", draft: "Copy me" }),
      piece(
        {
          channel: "TikTok",
          format: "video",
          status: "draft",
          draft: "Review",
        },
        ["clip"],
      ),
    ];
    const connected = new Set(["LINKEDIN", "tiktok"]);
    const queue = cmoPartitionProductionPieces(
      [...active, { ...paused, channel: "Instagram" }],
      connected,
    );
    expect(
      cmoPublishingStatus(queue.active, queue.parked, connected),
    ).toMatchObject({
      scheduled: 2,
      scheduledChannels: ["linkedin"],
      written: 1,
      waitingChannels: ["x"],
      needsApproval: 1,
      pausedChannels: ["instagram"],
    });
  });

  it("separates the two samples from unwritten posts before connection", () => {
    expect(cmoPublishingStatus([x, x], [paused], new Set())).toMatchObject({
      scheduled: 0,
      written: 2,
      waitingChannels: ["x"],
      paused: 1,
      draftId: x.id,
    });
  });
  it("counts only scheduled posts on active networks, including when a connection lapses", () => {
    const active = [
      { ...x, status: "scheduled" as const },
      piece({ id: "li", status: "scheduled", draft: "Reconnect" }),
      piece({ status: "draft", draft: "Missed", notSent: "Too late" }),
      piece({
        channel: "instagram",
        format: "image",
        status: "draft",
        draft: "Still rendering",
      }),
      piece({
        channel: "newsletter",
        format: "newsletter",
        status: "draft",
        draft: "Email",
      }),
      piece(
        {
          channel: "tiktok",
          format: "video",
          status: "draft",
          draft: "Approval",
        },
        ["clip"],
      ),
    ];
    expect(
      cmoPublishingStatus(active, [paused], new Set(["x", "tiktok"])),
    ).toMatchObject({
      scheduled: 1,
      scheduledChannels: ["x"],
      written: 1,
      waitingChannels: ["linkedin"],
      paused: 1,
      needsApproval: 1,
      draftId: "li",
    });
  });
});
