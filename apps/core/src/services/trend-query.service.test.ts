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
  });

  it("enforces tenant scoping on getProjectTrendPostDetail (returns null for inaccessible posts)", async () => {
    projectTrendSourceFindMany.mockResolvedValue([
      {
        trendAccountId: "acct-watched",
        trendAccount: { nicheLinks: [] },
      },
    ]);

    // Post belonging to an account outside this project's watchlist/niche pool returns null.
    trendPostFindFirst.mockResolvedValueOnce(null);
    const foreign = await getProjectTrendPostDetail(
      PROJECT_ID,
      "post-other-tenant",
      { includeNichePeers: false },
    );
    expect(foreign).toBeNull();
    expect(trendPostFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "post-other-tenant",
          trendAccountId: { in: ["acct-watched"] },
        },
      }),
    );

    // Accessible post returns transcript + pattern + safe BigInt metrics.
    trendPostFindFirst.mockResolvedValueOnce({
      id: "post-owned",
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

    const detail = await getProjectTrendPostDetail(PROJECT_ID, "post-owned", {
      includeNichePeers: false,
    });
    expect(detail).toMatchObject({
      id: "post-owned",
      platform: "youtube",
      views: 150_000,
      transcript: "Full spoken script here.",
      sourceScope: "watchlist",
    });
  });
});
