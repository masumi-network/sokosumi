import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  projectTrendSourceFindMany,
  trendAccountNicheFindMany,
  trendPostFindMany,
  trendPostFindFirst,
  trendPatternFindMany,
  getBrandBrainMock,
} = vi.hoisted(() => ({
  projectTrendSourceFindMany: vi.fn(),
  trendAccountNicheFindMany: vi.fn(),
  trendPostFindMany: vi.fn(),
  trendPostFindFirst: vi.fn(),
  trendPatternFindMany: vi.fn(),
  getBrandBrainMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    projectTrendSource: {
      findMany: projectTrendSourceFindMany,
    },
    trendAccountNiche: {
      findMany: trendAccountNicheFindMany,
    },
    trendPost: {
      findMany: trendPostFindMany,
      findFirst: trendPostFindFirst,
    },
    trendPattern: {
      findMany: trendPatternFindMany,
    },
  },
}));

vi.mock("@/services/brand-brain.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/brand-brain.service")>();
  return {
    ...actual,
    getBrandBrain: getBrandBrainMock,
  };
});

import {
  getProjectTrendPostDetail,
  listProjectBreakouts,
  listProjectRisingFormats,
} from "./trend-query.service.js";

const PROJECT_ID = "01960001-0001-7001-8001-000000000001";
const NOW = new Date("2026-04-15T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1_000;

function daysAgo(days: number): Date {
  return new Date(NOW.getTime() - days * DAY_MS);
}

describe("trend-query.service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getBrandBrainMock.mockResolvedValue(null);
    trendAccountNicheFindMany.mockResolvedValue([]);
  });

  it("fails closed when a project has no watchlist and no Brand Brain GTM model", async () => {
    projectTrendSourceFindMany.mockResolvedValue([]);

    expect(await listProjectBreakouts(PROJECT_ID, { now: NOW })).toEqual([]);
    expect(await listProjectRisingFormats(PROJECT_ID, { now: NOW })).toEqual(
      [],
    );
    expect(
      await getProjectTrendPostDetail(PROJECT_ID, "post-other"),
    ).toBeNull();
    expect(trendPostFindMany).not.toHaveBeenCalled();
    expect(trendPostFindFirst).not.toHaveBeenCalled();
  });

  it("lists project breakouts excluding noise, applies filters, and serializes BigInt metrics safely", async () => {
    projectTrendSourceFindMany.mockResolvedValue([
      {
        trendAccountId: "acct-watched",
        trendAccount: {
          nicheLinks: [
            { gtmModel: "d2c_ecom", nicheKey: "d2c_skincare_wellness" },
          ],
        },
      },
    ]);
    trendAccountNicheFindMany.mockResolvedValue([
      { trendAccountId: "acct-peer", nicheKey: "d2c_skincare_wellness" },
    ]);

    trendPostFindMany.mockResolvedValue([
      {
        id: "post-1",
        trendAccountId: "acct-watched",
        platform: "TIKTOK",
        externalPostId: "ext-1",
        postUrl: "https://www.tiktok.com/@acme/video/ext-1",
        publishedAt: daysAgo(3),
        format: "short_video",
        caption: "Texture comparison hook",
        thumbnailUrl: "https://cdn.example.com/thumb1.jpg",
        durationSec: 29,
        views: 3_200_000_000n,
        likes: 90_000,
        comments: 1_500,
        shares: 4_000,
        saves: 8_500,
        adActiveDays: null,
        adEuReach: null,
        primaryMetric: 3_200_000_000,
        secondaryMetric: 145_000,
        primaryMultiple: 8.4,
        breakoutScore: 9.1,
        isBreakout: true,
        trendAccount: {
          id: "acct-watched",
          platform: "TIKTOK",
          canonicalHandle: "acme",
          displayName: "Acme",
          profileUrl: "https://www.tiktok.com/@acme",
          followerCount: 2_500_000_000n,
          medianPrimary: 50_000,
        },
        pattern: {
          id: "pat-1",
          createdAt: daysAgo(2),
          patternTitle: "Split-screen texture proof",
          hookType: "before_after",
          formatArchetype: "split_screen",
          hookTemplate: "Watch [problem] change in [timeframe].",
          structureSteps: ["Hook", "Demo", "Proof"],
          visualMechanics: "Vertical split screen",
          ctaMechanism: "Save for routine",
          whyItWorked: "Immediate visual contrast.",
          nicheTags: ["skincare", "routine"],
          isNonRepeatableNoise: false,
          extractionModel: "google/gemini-3.8-flash",
        },
      },
    ]);

    const results = await listProjectBreakouts(PROJECT_ID, {
      platform: "tiktok",
      hookType: "before_after",
      windowDays: 14,
      limit: 10,
      now: NOW,
    });

    expect(trendPostFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          trendAccountId: { in: ["acct-watched", "acct-peer"] },
          isBreakout: true,
          AND: [
            {
              platform: "TIKTOK",
              publishedAt: { gte: daysAgo(14) },
            },
            {
              pattern: {
                is: {
                  isNonRepeatableNoise: false,
                  hookType: "before_after",
                },
              },
            },
          ],
        }),
        orderBy: [{ breakoutScore: "desc" }, { publishedAt: "desc" }],
        take: 10,
      }),
    );

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      id: "post-1",
      platform: "tiktok",
      views: 3_200_000_000,
      sourceScope: "watchlist",
      account: {
        followerCount: 2_500_000_000,
      },
      pattern: {
        hookType: "before_after",
        formatArchetype: "split_screen",
        structureSteps: ["Hook", "Demo", "Proof"],
      },
    });
    expect(() => JSON.stringify(results)).not.toThrow();

    // Evergreen Meta Ads (30+ days old) filter by metricsRefreshedAt rather than publishedAt.
    trendPostFindMany.mockClear();
    trendPostFindMany.mockResolvedValue([]);
    await listProjectBreakouts(PROJECT_ID, {
      platform: "meta_ads",
      windowDays: 14,
      now: NOW,
    });
    expect(trendPostFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: expect.arrayContaining([
            { platform: "META_ADS", metricsRefreshedAt: { gte: daysAgo(14) } },
          ]),
        }),
      }),
    );
  });

  it("clusters rising formats across >= 3 unique accounts via detectRisingFormats", async () => {
    projectTrendSourceFindMany.mockResolvedValue([
      {
        trendAccountId: "acct-1",
        trendAccount: {
          nicheLinks: [{ gtmModel: "plg_saas", nicheKey: "plg_workflow_saas" }],
        },
      },
    ]);
    trendAccountNicheFindMany.mockResolvedValue([
      { trendAccountId: "acct-2", nicheKey: "plg_workflow_saas" },
      { trendAccountId: "acct-3", nicheKey: "plg_workflow_saas" },
    ]);

    trendPatternFindMany.mockResolvedValue([
      {
        createdAt: daysAgo(2),
        platform: "X",
        formatArchetype: "screen_demo",
        hookType: "contrarian_claim",
        nicheTags: ["workflow"],
        trendPost: {
          trendAccountId: "acct-1",
          publishedAt: daysAgo(2),
          breakoutScore: 6.5,
        },
      },
      {
        createdAt: daysAgo(4),
        platform: "X",
        formatArchetype: "screen_demo",
        hookType: "contrarian_claim",
        nicheTags: ["workflow"],
        trendPost: {
          trendAccountId: "acct-2",
          publishedAt: daysAgo(4),
          breakoutScore: 7.2,
        },
      },
      {
        createdAt: daysAgo(6),
        platform: "X",
        formatArchetype: "screen_demo",
        hookType: "contrarian_claim",
        nicheTags: ["workflow"],
        trendPost: {
          trendAccountId: "acct-3",
          publishedAt: daysAgo(6),
          breakoutScore: 5.8,
        },
      },
      {
        createdAt: daysAgo(20),
        platform: "X",
        formatArchetype: "screen_demo",
        hookType: "contrarian_claim",
        nicheTags: ["workflow"],
        trendPost: {
          trendAccountId: "acct-1",
          publishedAt: daysAgo(20),
          breakoutScore: 4.5,
        },
      },
    ]);

    const clusters = await listProjectRisingFormats(PROJECT_ID, { now: NOW });

    expect(clusters).toHaveLength(1);
    expect(clusters[0]).toMatchObject({
      nicheKey: "plg_workflow_saas",
      platform: "x",
      formatArchetype: "screen_demo",
      hookType: "contrarian_claim",
      uniqueAccounts: 3,
      breakoutCountLast14d: 3,
      breakoutCountPrev14d: 1,
      velocity: 3,
      trendStatus: "rising",
    });

    // P1 #2: 30+ day evergreen META_ADS filter on TrendPattern.createdAt (not publishedAt)
    // and pass row.createdAt as observedAt so evergreen ads cluster into rising formats.
    trendPatternFindMany.mockClear();
    trendPatternFindMany.mockResolvedValue([
      {
        createdAt: daysAgo(2),
        platform: "META_ADS",
        formatArchetype: "before_after",
        hookType: "before_after",
        nicheTags: ["workflow"],
        trendPost: {
          trendAccountId: "acct-1",
          publishedAt: daysAgo(65),
          breakoutScore: 7.5,
        },
      },
      {
        createdAt: daysAgo(5),
        platform: "META_ADS",
        formatArchetype: "before_after",
        hookType: "before_after",
        nicheTags: ["workflow"],
        trendPost: {
          trendAccountId: "acct-2",
          publishedAt: daysAgo(52),
          breakoutScore: 8.1,
        },
      },
      {
        createdAt: daysAgo(8),
        platform: "META_ADS",
        formatArchetype: "before_after",
        hookType: "before_after",
        nicheTags: ["workflow"],
        trendPost: {
          trendAccountId: "acct-3",
          publishedAt: daysAgo(45),
          breakoutScore: 6.9,
        },
      },
      {
        createdAt: daysAgo(20),
        platform: "META_ADS",
        formatArchetype: "before_after",
        hookType: "before_after",
        nicheTags: ["workflow"],
        trendPost: {
          trendAccountId: "acct-1",
          publishedAt: daysAgo(80),
          breakoutScore: 6.0,
        },
      },
    ]);

    const adClusters = await listProjectRisingFormats(PROJECT_ID, {
      platform: "meta_ads",
      now: NOW,
    });
    expect(trendPatternFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          isNonRepeatableNoise: false,
          AND: [
            {
              platform: "META_ADS",
              createdAt: { gte: daysAgo(28) },
              trendPost: {
                trendAccountId: { in: ["acct-1", "acct-2", "acct-3"] },
                isBreakout: true,
              },
            },
          ],
        }),
      }),
    );
    expect(adClusters).toHaveLength(1);
    expect(adClusters[0]).toMatchObject({
      platform: "meta_ads",
      uniqueAccounts: 3,
      breakoutCountLast14d: 3,
      breakoutCountPrev14d: 1,
      trendStatus: "rising",
    });
  });

  it("scopes niche peer lookups strictly to watched niches (or text-ranked Brand Brain niche fallback) with deterministic ordering", async () => {
    // 1. Watched accounts already carry niche tags -> does NOT union every niche in Brand Brain gtmModel.
    projectTrendSourceFindMany.mockResolvedValue([
      {
        trendAccountId: "acct-watched-1",
        trendAccount: {
          nicheLinks: [
            { gtmModel: "d2c_ecom", nicheKey: "d2c_skincare_wellness" },
          ],
        },
      },
    ]);
    trendAccountNicheFindMany.mockResolvedValue([]);
    trendPostFindMany.mockResolvedValue([]);

    await listProjectBreakouts(PROJECT_ID, { now: NOW });

    expect(getBrandBrainMock).not.toHaveBeenCalled();
    expect(trendAccountNicheFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: [{ gtmModel: "d2c_ecom", nicheKey: "d2c_skincare_wellness" }],
          trendAccountId: { notIn: ["acct-watched-1"] },
          trendAccount: { status: "ACTIVE" },
        },
        orderBy: [
          { isCuratedSeed: "desc" },
          { trendAccountId: "asc" },
          { nicheKey: "asc" },
        ],
      }),
    );

    // 2. Empty watchlist -> falls back to Brand Brain text-ranked niche(s) ONLY, not every niche in gtmModel.
    vi.clearAllMocks();
    projectTrendSourceFindMany.mockResolvedValue([]);
    getBrandBrainMock.mockResolvedValue({
      body: {
        gtmModel: "d2c_ecom",
        summary: "Skincare and daily wellness routine products",
        voice: {
          tone: "Clear",
          do: ["Show texture"],
          dont: ["Use hype"],
          examples: ["Simple barrier serum."],
        },
        audience: ["Skincare buyers"],
        products: ["Barrier Serum"],
        competitors: [],
        channels: [],
      },
    });
    trendAccountNicheFindMany.mockResolvedValue([
      {
        trendAccountId: "acct-seed-skincare",
        nicheKey: "d2c_skincare_wellness",
      },
    ]);
    trendPostFindMany.mockResolvedValue([]);

    await listProjectBreakouts(PROJECT_ID, { now: NOW });

    expect(trendAccountNicheFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: [{ gtmModel: "d2c_ecom", nicheKey: "d2c_skincare_wellness" }],
          trendAccount: { status: "ACTIVE" },
        },
        orderBy: [
          { isCuratedSeed: "desc" },
          { trendAccountId: "asc" },
          { nicheKey: "asc" },
        ],
      }),
    );
  });

  it("enforces tenant scoping on getProjectTrendPostDetail (returns null for inaccessible posts)", async () => {
    projectTrendSourceFindMany.mockResolvedValue([
      {
        trendAccountId: "acct-watched",
        trendAccount: { nicheLinks: [] },
      },
    ]);

    // Non-UUID postId returns null immediately without hitting Prisma.
    expect(
      await getProjectTrendPostDetail(PROJECT_ID, "not-a-uuid"),
    ).toBeNull();
    expect(trendPostFindFirst).not.toHaveBeenCalled();

    // Post belonging to an account outside this project's watchlist/niche pool returns null.
    const foreignPostId = "01960001-0001-7001-8001-000000000099";
    trendPostFindFirst.mockResolvedValueOnce(null);
    const foreign = await getProjectTrendPostDetail(PROJECT_ID, foreignPostId, {
      includeNichePeers: false,
    });
    expect(foreign).toBeNull();
    expect(trendPostFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: foreignPostId,
          trendAccountId: { in: ["acct-watched"] },
        },
      }),
    );

    // Accessible post returns transcript + pattern + safe BigInt metrics.
    const ownedPostId = "01960001-0001-7001-8001-000000000088";
    trendPostFindFirst.mockResolvedValueOnce({
      id: ownedPostId,
      trendAccountId: "acct-watched",
      platform: "YOUTUBE",
      externalPostId: "yt-1",
      postUrl: "https://www.youtube.com/shorts/yt-1",
      publishedAt: daysAgo(3),
      format: "short_video",
      caption: "Demo breakdown",
      thumbnailUrl: "https://i.ytimg.com/vi/yt-1/hqdefault.jpg",
      durationSec: 45,
      views: 150_000n,
      likes: 6_000,
      comments: 210,
      shares: null,
      saves: null,
      adActiveDays: null,
      adEuReach: null,
      primaryMetric: 150_000,
      secondaryMetric: 6_630,
      primaryMultiple: 5.0,
      breakoutScore: 5.5,
      isBreakout: true,
      transcript: "Full spoken script here.",
      metricsRefreshedAt: NOW,
      trendAccount: {
        id: "acct-watched",
        platform: "YOUTUBE",
        canonicalHandle: "acmechannel",
        displayName: "Acme Channel",
        profileUrl: "https://www.youtube.com/@acmechannel",
        followerCount: 80_000n,
        medianPrimary: 30_000,
      },
      pattern: null,
    });

    const detail = await getProjectTrendPostDetail(PROJECT_ID, ownedPostId, {
      includeNichePeers: false,
    });
    expect(detail).toMatchObject({
      id: ownedPostId,
      platform: "youtube",
      views: 150_000,
      transcript: "Full spoken script here.",
      sourceScope: "watchlist",
    });
  });

  it("filters out unextracted pattern:null rows in SQL when requirePattern is true", async () => {
    projectTrendSourceFindMany.mockResolvedValue([
      {
        trendAccountId: "acct-watched",
        trendAccount: { nicheLinks: [] },
      },
    ]);
    trendPostFindMany.mockResolvedValue([]);

    await listProjectBreakouts(PROJECT_ID, {
      requirePattern: true,
      includeNichePeers: false,
      limit: 5,
      now: NOW,
    });

    expect(trendPostFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 5,
        where: expect.objectContaining({
          trendAccountId: { in: ["acct-watched"] },
          isBreakout: true,
          AND: expect.arrayContaining([
            {
              pattern: {
                is: {
                  isNonRepeatableNoise: false,
                },
              },
            },
          ]),
        }),
      }),
    );
  });

  it("includes global_platform seed breakouts by default and supports global vs market scope lenses", async () => {
    projectTrendSourceFindMany.mockResolvedValue([
      {
        trendAccountId: "acct-watched",
        trendAccount: {
          nicheLinks: [{ gtmModel: "plg_saas", nicheKey: "plg_workflow_saas" }],
        },
      },
    ]);
    // 1st call: niche peers, 2nd call: global_platform seeds
    trendAccountNicheFindMany
      .mockResolvedValueOnce([
        { trendAccountId: "acct-peer", nicheKey: "plg_workflow_saas" },
      ])
      .mockResolvedValueOnce([
        { trendAccountId: "acct-global-1", nicheKey: "global_platform" },
      ]);
    trendPostFindMany.mockResolvedValueOnce([
      {
        id: "post-global-1",
        trendAccountId: "acct-global-1",
        platform: "TIKTOK",
        externalPostId: "ext-g1",
        postUrl: "https://www.tiktok.com/@duolingo/video/ext-g1",
        publishedAt: daysAgo(1),
        format: "short_video",
        caption: "POV hook",
        thumbnailUrl: null,
        durationSec: 18,
        views: 1_200_000n,
        likes: 110_000,
        comments: 1_800,
        shares: 9_000,
        saves: 14_000,
        adActiveDays: null,
        adEuReach: null,
        primaryMetric: 1_200_000,
        secondaryMetric: 0.11,
        primaryMultiple: 6.4,
        breakoutScore: 8.8,
        isBreakout: true,
        trendAccount: {
          id: "acct-global-1",
          platform: "TIKTOK",
          canonicalHandle: "duolingo",
          displayName: "Duolingo",
          profileUrl: "https://www.tiktok.com/@duolingo",
          followerCount: 15_000_000n,
          medianPrimary: 200_000,
        },
        pattern: null,
      },
    ]);

    const combined = await listProjectBreakouts(PROJECT_ID, { now: NOW });
    expect(combined).toHaveLength(1);
    expect(combined[0]?.sourceScope).toBe("global_platform");
    expect(trendPostFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          trendAccountId: {
            in: ["acct-watched", "acct-peer", "acct-global-1"],
          },
        }),
      }),
    );

    // scope: "global" skips project watchlist lookup completely
    vi.clearAllMocks();
    trendAccountNicheFindMany.mockResolvedValueOnce([
      { trendAccountId: "acct-global-1", nicheKey: "global_platform" },
    ]);
    trendPostFindMany.mockResolvedValueOnce([]);
    await listProjectBreakouts(PROJECT_ID, { scope: "global", now: NOW });
    expect(projectTrendSourceFindMany).not.toHaveBeenCalled();
    expect(trendPostFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          trendAccountId: { in: ["acct-global-1"] },
        }),
      }),
    );

    // scope: "market" excludes global_platform seeds
    vi.clearAllMocks();
    projectTrendSourceFindMany.mockResolvedValueOnce([
      {
        trendAccountId: "acct-watched",
        trendAccount: { nicheLinks: [] },
      },
    ]);
    trendPostFindMany.mockResolvedValueOnce([]);
    await listProjectBreakouts(PROJECT_ID, { scope: "market", now: NOW });
    expect(trendAccountNicheFindMany).not.toHaveBeenCalled();
    expect(trendPostFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          trendAccountId: { in: ["acct-watched"] },
        }),
      }),
    );
  });
});
