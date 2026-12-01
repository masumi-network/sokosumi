import { describe, expect, it } from "vitest";
import {
  BASELINE_WINDOW_DAYS,
  BREAKOUT_WINDOW_DAYS,
  computeAccountBaseline,
  computePostMetrics,
  detectRisingFormats,
  isLikelyEngagementBait,
  MAX_BASELINE_POSTS,
  META_AD_HIGH_REACH_FLOOR,
  META_AD_HIGH_REACH_MIN_DAYS,
  META_AD_MIN_ACTIVE_DAYS,
  MIN_BASELINE_POSTS,
  PLATFORM_ABSOLUTE_FLOOR,
  PLATFORM_MIN_MEDIAN,
  PLATFORM_MIN_MULTIPLE,
  SETTLE_AGE_MS,
  scoreTrendPost,
  TREND_POST_FORMATS,
  type TrendPostInput,
} from "./scoring";

const NOW = new Date("2026-11-30T12:00:00.000Z");
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

function daysAgo(days: number): Date {
  return new Date(NOW.getTime() - days * DAY_MS);
}

function hoursAgo(hours: number): Date {
  return new Date(NOW.getTime() - hours * HOUR_MS);
}

function makeTiktokBaseline(
  viewsList: readonly number[],
  extra?: Partial<TrendPostInput>,
): TrendPostInput[] {
  return viewsList.map((views, index) => ({
    id: `post-${index}`,
    platform: "tiktok" as const,
    format: "short_video" as const,
    publishedAt: daysAgo(5 + index * 2),
    views,
    likes: Math.round(views * 0.04),
    comments: Math.round(views * 0.003),
    shares: Math.round(views * 0.004),
    saves: Math.round(views * 0.005),
    ...extra,
  }));
}

describe("CMO Trend Radar deterministic breakout scoring engine", () => {
  it("exports the exact calibrated threshold constants and aligned post formats", () => {
    expect(MIN_BASELINE_POSTS).toBe(8);
    expect(SETTLE_AGE_MS).toBe(48 * HOUR_MS);
    expect(BASELINE_WINDOW_DAYS).toBe(90);
    expect(MAX_BASELINE_POSTS).toBe(30);
    expect(BREAKOUT_WINDOW_DAYS).toBe(30);
    expect(TREND_POST_FORMATS).toEqual([
      "short_video",
      "long_video",
      "slideshow",
      "carousel",
      "image",
      "text",
      "thread",
      "ad",
    ]);
    expect(PLATFORM_MIN_MULTIPLE).toMatchObject({
      tiktok: 3.0,
      instagram: 3.0,
      youtube: 3.0,
      x: 3.0,
      linkedin: 2.5,
      facebook: 2.5,
    });
    expect(PLATFORM_ABSOLUTE_FLOOR).toMatchObject({
      tiktok: 5_000,
      instagram: 5_000,
      youtube: 5_000,
      x: 5_000,
      linkedin: 75,
      facebook: 75,
    });
    expect(PLATFORM_MIN_MEDIAN.tiktok).toBe(1_000);
    expect(PLATFORM_MIN_MEDIAN.linkedin).toBe(25);
    expect(META_AD_MIN_ACTIVE_DAYS).toBe(30);
    expect(META_AD_HIGH_REACH_MIN_DAYS).toBe(14);
    expect(META_AD_HIGH_REACH_FLOOR).toBe(50_000);
  });

  it("uses medians so a single viral outlier never skews the account baseline", () => {
    const posts = makeTiktokBaseline([
      4_000, 4_200, 3_900, 4_100, 4_000, 3_800, 4_300, 4_100, 2_500_000,
    ]);
    const baseline = computeAccountBaseline(posts, "tiktok", NOW);
    expect(baseline.status).toBe("ready");
    expect(baseline.baselinePostCount).toBe(9);
    // Median stays at 4_100 instead of jumping to ~281k mean.
    expect(baseline.medianPrimary).toBe(4_100);

    const breakout = scoreTrendPost(
      {
        platform: "tiktok",
        format: "short_video",
        publishedAt: daysAgo(4),
        views: 20_500,
        likes: 900,
        comments: 75,
        shares: 110,
        saves: 140,
      },
      baseline,
      NOW,
    );
    expect(breakout.isBreakout).toBe(true);
    expect(breakout.primaryMultiple).toBe(5);
    expect(breakout.disqualifyReason).toBeNull();
    expect(breakout.breakoutScore).toBeGreaterThan(4);
  });

  it("guards accounts with fewer than 8 settled baseline posts and caps baseline at 30 most recent", () => {
    const tooFew = makeTiktokBaseline([
      3_000, 3_500, 4_000, 3_800, 3_900, 4_100, 3_700,
    ]);
    const insufficient = computeAccountBaseline(tooFew, "tiktok", NOW);
    expect(insufficient.status).toBe("insufficient");
    expect(insufficient.baselinePostCount).toBe(7);

    const scored = scoreTrendPost(
      {
        platform: "tiktok",
        publishedAt: daysAgo(5),
        views: 50_000,
        likes: 2_000,
      },
      insufficient,
      NOW,
    );
    expect(scored.isBreakout).toBe(false);
    expect(scored.disqualifyReason).toBe("insufficient_baseline");
    expect(scored.breakoutScore).toBe(0);

    // 40 posts -> keeps only the 30 most recent inside the 90-day window.
    const fortyPosts: TrendPostInput[] = Array.from({ length: 40 }, (_, i) => ({
      id: `p-${i}`,
      platform: "tiktok",
      publishedAt: daysAgo(3 + i),
      views: i < 30 ? 3_000 : 100_000,
    }));
    const capped = computeAccountBaseline(fortyPosts, "tiktok", NOW);
    expect(capped.status).toBe("ready");
    expect(capped.baselinePostCount).toBe(30);
    expect(capped.medianPrimary).toBe(3_000);
  });

  it("excludes unsettled (< 48h), pinned, and stale (> 30d) posts from breakouts and baselines", () => {
    const settled = makeTiktokBaseline([
      4_000, 4_000, 4_000, 4_000, 4_000, 4_000, 4_000, 4_000,
    ]);
    const unsettledAndPinned: TrendPostInput[] = [
      ...settled,
      {
        platform: "tiktok",
        publishedAt: hoursAgo(24),
        views: 500_000,
      },
      {
        platform: "tiktok",
        publishedAt: daysAgo(10),
        isPinned: true,
        views: 800_000,
      },
      {
        platform: "tiktok",
        publishedAt: daysAgo(95),
        views: 900_000,
      },
    ];
    const baseline = computeAccountBaseline(unsettledAndPinned, "tiktok", NOW);
    expect(baseline.baselinePostCount).toBe(8);
    expect(baseline.medianPrimary).toBe(4_000);

    // < 48h post rejected as unsettled.
    expect(
      scoreTrendPost(
        { platform: "tiktok", publishedAt: hoursAgo(47), views: 80_000 },
        baseline,
        NOW,
      ),
    ).toMatchObject({ isBreakout: false, disqualifyReason: "unsettled" });

    // Pinned post rejected.
    expect(
      scoreTrendPost(
        {
          platform: "tiktok",
          publishedAt: daysAgo(10),
          isPinned: true,
          views: 80_000,
        },
        baseline,
        NOW,
      ),
    ).toMatchObject({ isBreakout: false, disqualifyReason: "pinned_post" });

    // > 30d post rejected as outside_breakout_window.
    expect(
      scoreTrendPost(
        { platform: "tiktok", publishedAt: daysAgo(31), views: 80_000 },
        baseline,
        NOW,
      ),
    ).toMatchObject({
      isBreakout: false,
      disqualifyReason: "outside_breakout_window",
    });
  });

  it("clamps tiny-account denominators so 20 -> 200 views is NEVER flagged as a 10x breakout", () => {
    const tinyAccountPosts = makeTiktokBaseline([
      20, 18, 22, 19, 21, 20, 25, 17, 20, 23,
    ]);
    const baseline = computeAccountBaseline(tinyAccountPosts, "tiktok", NOW);
    expect(baseline.status).toBe("ready");
    expect(baseline.medianPrimary).toBe(20);

    const scored = scoreTrendPost(
      {
        platform: "tiktok",
        format: "short_video",
        publishedAt: daysAgo(4),
        views: 200,
        likes: 10,
      },
      baseline,
      NOW,
    );
    expect(scored.isBreakout).toBe(false);
    // Clamped denominator = 1_000 -> 200 / 1_000 = 0.2 (not 10x).
    expect(scored.primaryMultiple).toBe(0.2);
    expect(scored.disqualifyReason).toBe("below_absolute_floor");
    expect(scored.breakoutScore).toBe(0);
  });

  it("routes IG short_video to views mode, groups mixed IG modes before the 30-post cap, and forbids cross-mode fallback", () => {
    const linkedinPosts: TrendPostInput[] = Array.from(
      { length: 10 },
      (_, i) => ({
        platform: "linkedin",
        format: "text",
        publishedAt: daysAgo(4 + i * 2),
        likes: 20,
        comments: 4, // 12
        shares: 2, // 10 -> total weighted = 42
      }),
    );
    const liBaseline = computeAccountBaseline(linkedinPosts, "linkedin", NOW);
    expect(liBaseline.status).toBe("ready");
    expect(liBaseline.medianPrimary).toBe(42);

    const liWinner = scoreTrendPost(
      {
        platform: "linkedin",
        format: "text",
        publishedAt: daysAgo(3),
        likes: 50,
        comments: 15, // 45
        shares: 8, // 40 -> total = 135 (3.21x >= 2.5x, >= 75)
      },
      liBaseline,
      NOW,
    );
    expect(liWinner.metricMode).toBe("weighted_engagement");
    expect(liWinner.isBreakout).toBe(true);
    expect(liWinner.primaryMultiple).toBe(3.21);

    // IG short_video with views === 0 and likes > 0 MUST stay in views mode (never weighted_engagement).
    const shortVideoMetrics = computePostMetrics(
      {
        platform: "instagram",
        format: "short_video",
        publishedAt: daysAgo(3),
        views: 0,
        likes: 250,
      },
      NOW,
    );
    expect(shortVideoMetrics.metricMode).toBe("views");

    // Reel-heavy Instagram account: 30 recent short_video posts (days 3..32) + 8 earlier carousels (days 35..42).
    // Grouping by mode BEFORE MAX_BASELINE_POSTS=30 prevents Reels from starving the Carousel baseline!
    const reelHeavyIgPosts: TrendPostInput[] = [
      ...Array.from({ length: 30 }, (_, i) => ({
        platform: "instagram" as const,
        format: "short_video" as const,
        publishedAt: daysAgo(3 + i),
        views: 3_000,
        likes: 100,
      })),
      ...Array.from({ length: 8 }, (_, i) => ({
        platform: "instagram" as const,
        format: "carousel" as const,
        publishedAt: daysAgo(35 + i),
        views: 0,
        likes: 20,
        comments: 2,
        saves: 5, // 20 + 6 + 20 = 46
      })),
    ];
    const igBaseline = computeAccountBaseline(
      reelHeavyIgPosts,
      "instagram",
      NOW,
    );
    expect(igBaseline.status).toBe("ready");
    expect(igBaseline.byMetricMode?.views?.count).toBe(30);
    expect(igBaseline.byMetricMode?.weighted_engagement?.count).toBe(8);

    const igCarouselWinner = scoreTrendPost(
      {
        platform: "instagram",
        format: "carousel",
        publishedAt: daysAgo(3),
        likes: 60,
        comments: 10, // 30
        saves: 20, // 80 -> total = 170 (170 / 46 = 3.7x >= 2.5x, >= 75)
      },
      igBaseline,
      NOW,
    );
    expect(igCarouselWinner.metricMode).toBe("weighted_engagement");
    expect(igCarouselWinner.isBreakout).toBe(true);
    expect(igCarouselWinner.primaryMultiple).toBe(3.7);

    const igShortVideoTooSmall = scoreTrendPost(
      {
        platform: "instagram",
        format: "short_video",
        publishedAt: daysAgo(3),
        views: 8_000, // 8_000 / 3_000 = 2.67x < 3.0x
      },
      igBaseline,
      NOW,
    );
    expect(igShortVideoTooSmall.metricMode).toBe("views");
    expect(igShortVideoTooSmall.isBreakout).toBe(false);
    expect(igShortVideoTooSmall.disqualifyReason).toBe(
      "below_multiple_threshold",
    );

    // Reels-only account MUST reject a Carousel as insufficient_baseline rather than dividing by views median.
    const reelsOnlyBaseline = computeAccountBaseline(
      reelHeavyIgPosts.filter((p) => p.format === "short_video"),
      "instagram",
      NOW,
    );
    const crossModeCarousel = scoreTrendPost(
      {
        platform: "instagram",
        format: "carousel",
        publishedAt: daysAgo(3),
        likes: 500,
        saves: 100,
      },
      reelsOnlyBaseline,
      NOW,
    );
    expect(crossModeCarousel.isBreakout).toBe(false);
    expect(crossModeCarousel.disqualifyReason).toBe("insufficient_baseline");
  });

  it("flags giveaway and comment-bait spam in linear time without false positives", () => {
    expect(
      isLikelyEngagementBait("Comment 'FREE' to win a year of our Pro plan!"),
    ).toBe(true);
    expect(
      isLikelyEngagementBait("Tag 3 friends to enter our studio giveaway!"),
    ).toBe(true);
    expect(
      isLikelyEngagementBait("Comment TEMPLATE and I'll DM you the checklist."),
    ).toBe(true);
    expect(
      isLikelyEngagementBait("Follow, like, and repost to win $500 cash."),
    ).toBe(true);

    // Legitimate educational / discussion posts are not flagged.
    expect(
      isLikelyEngagementBait(
        "Three onboarding mistakes that doubled churn for our SaaS customers.",
      ),
    ).toBe(false);
    expect(
      isLikelyEngagementBait(
        "Comment below with the pricing bottleneck you hit this quarter.",
      ),
    ).toBe(false);

    // Adversarial 50k-character input finishes in milliseconds (zero ReDoS).
    const adversarial = `${"comment ".repeat(6_250)}!`;
    const started = performance.now();
    expect(isLikelyEngagementBait(adversarial)).toBe(false);
    expect(performance.now() - started).toBeLessThan(50);

    // Engagement bait disqualifies even a huge organic spike.
    const baseline = computeAccountBaseline(
      makeTiktokBaseline([
        3_000, 3_000, 3_000, 3_000, 3_000, 3_000, 3_000, 3_000,
      ]),
      "tiktok",
      NOW,
    );
    expect(
      scoreTrendPost(
        {
          platform: "tiktok",
          publishedAt: daysAgo(3),
          views: 150_000,
          caption: "Tag 2 friends and comment FREE to win!",
        },
        baseline,
        NOW,
      ),
    ).toMatchObject({
      isBreakout: false,
      disqualifyReason: "engagement_bait",
      breakoutScore: 0,
    });
  });

  it("scores Meta Ads by active longevity (>= 30d or >= 14d with >= 50k reach) and rejects stale stopped ads (> 30d ago)", () => {
    const emptyBaseline = computeAccountBaseline([], "meta_ads", NOW);
    expect(emptyBaseline.status).toBe("ready");

    // >= 30d active longevity winner.
    const longRunner = scoreTrendPost(
      {
        platform: "meta_ads",
        format: "ad",
        adStartedAt: daysAgo(35),
        adLastSeenAt: NOW,
      },
      emptyBaseline,
      NOW,
    );
    expect(longRunner.metricMode).toBe("ad_longevity");
    expect(longRunner.isBreakout).toBe(true);
    expect(longRunner.disqualifyReason).toBeNull();
    expect(longRunner.primaryMetric).toBe(35);

    // >= 14d + >= 50k EU reach winner (aligned with TrendPost.adEuReach).
    const highReach = scoreTrendPost(
      {
        platform: "meta_ads",
        format: "ad",
        publishedAt: daysAgo(14),
        adActiveDays: 14,
        adEuReach: 65_000,
      },
      emptyBaseline,
      NOW,
    );
    expect(highReach.isBreakout).toBe(true);
    expect(highReach.disqualifyReason).toBeNull();

    // Stopped Meta Ad that ended 45 days ago -> rejected as outside_breakout_window!
    const staleStoppedExplicit = scoreTrendPost(
      {
        platform: "meta_ads",
        format: "ad",
        adStartedAt: daysAgo(90),
        adLastSeenAt: daysAgo(45),
        adReach: 120_000,
      },
      emptyBaseline,
      NOW,
    );
    expect(staleStoppedExplicit.isBreakout).toBe(false);
    expect(staleStoppedExplicit.disqualifyReason).toBe(
      "outside_breakout_window",
    );

    // Stopped TrendPost row without adLastSeenAt: started 90d ago, ran 35d -> ended 55d ago -> outside_breakout_window!
    const staleStoppedInferred = scoreTrendPost(
      {
        platform: "meta_ads",
        format: "ad",
        publishedAt: daysAgo(90),
        adActiveDays: 35,
        adEuReach: 80_000,
      },
      emptyBaseline,
      NOW,
    );
    expect(staleStoppedInferred.isBreakout).toBe(false);
    expect(staleStoppedInferred.disqualifyReason).toBe(
      "outside_breakout_window",
    );

    // 14d with < 50k reach fails threshold.
    const lowReachShort = scoreTrendPost(
      {
        platform: "meta_ads",
        adActiveDays: 14,
        adReach: 12_000,
      },
      emptyBaseline,
      NOW,
    );
    expect(lowReachShort.isBreakout).toBe(false);
    expect(lowReachShort.disqualifyReason).toBe("below_meta_ad_threshold");

    // 10d even with 100k reach fails minimum 14d duration.
    const tooYoung = scoreTrendPost(
      {
        platform: "meta_ads",
        adActiveDays: 10,
        adReach: 100_000,
      },
      emptyBaseline,
      NOW,
    );
    expect(tooYoung.isBreakout).toBe(false);
    expect(tooYoung.disqualifyReason).toBe("below_meta_ad_threshold");
  });

  it("sanitizes NaN, Infinity, and negative metrics cleanly", () => {
    const metrics = computePostMetrics(
      {
        platform: "x",
        views: Number.NaN,
        impressions: Number.POSITIVE_INFINITY,
        likes: -50,
        comments: Number.NEGATIVE_INFINITY,
        shares: Number.NaN,
        saves: -10,
        bookmarks: 5,
      },
      NOW,
    );
    expect(metrics.primary).toBe(0);
    expect(metrics.secondary).toBe(20); // 4 * 5 bookmarks
    expect(Number.isFinite(metrics.weightedEngagement)).toBe(true);

    const score = scoreTrendPost(
      {
        platform: "x",
        publishedAt: daysAgo(4),
        views: Number.NaN,
        likes: Number.POSITIVE_INFINITY,
      },
      {
        status: "ready",
        baselinePostCount: 10,
        medianPrimary: Number.NaN,
        medianSecondary: Number.POSITIVE_INFINITY,
      },
      NOW,
    );
    expect(score.isBreakout).toBe(false);
    expect(Number.isFinite(score.primaryMultiple)).toBe(true);
    expect(Number.isFinite(score.secondaryMultiple)).toBe(true);
    expect(Number.isFinite(score.breakoutScore)).toBe(true);
  });

  it("clusters rising formats across >= 3 unique accounts with velocity >= 1.5, lowercases nicheKey, and excludes noise", () => {
    const clusters = detectRisingFormats(
      [
        // Rising cluster with mixed-case nicheKeys that must collapse into one normalized bucket.
        {
          nicheKey: "B2B_Saas_Founders",
          platform: "linkedin",
          formatArchetype: "carousel_breakdown",
          hookType: "contrarian_claim",
          accountKey: "acct-a",
          observedAt: daysAgo(2),
          breakoutScore: 4.5,
        },
        {
          nicheKey: "b2b_saas_founders",
          platform: "linkedin",
          formatArchetype: "carousel_breakdown",
          hookType: "contrarian_claim",
          accountKey: "acct-b",
          observedAt: daysAgo(5),
          breakoutScore: 5.1,
        },
        {
          nicheKey: "  B2B_SAAS_FOUNDERS ",
          platform: "linkedin",
          formatArchetype: "carousel_breakdown",
          hookType: "contrarian_claim",
          accountKey: "acct-c",
          observedAt: daysAgo(9),
          breakoutScore: 3.9,
        },
        {
          nicheKey: "b2b_saas_founders",
          platform: "linkedin",
          formatArchetype: "carousel_breakdown",
          hookType: "contrarian_claim",
          accountKey: "acct-a",
          observedAt: daysAgo(11),
          breakoutScore: 4.1,
        },
        {
          nicheKey: "b2b_saas_founders",
          platform: "linkedin",
          formatArchetype: "carousel_breakdown",
          hookType: "contrarian_claim",
          accountKey: "acct-d",
          observedAt: daysAgo(18),
          breakoutScore: 3.5,
        },
        {
          nicheKey: "B2B_Saas_Founders",
          platform: "linkedin",
          formatArchetype: "carousel_breakdown",
          hookType: "contrarian_claim",
          accountKey: "acct-e",
          observedAt: daysAgo(22),
          breakoutScore: 3.8,
        },
        // Single account spamming 5 times in last 14d -> only 1 unique account -> emerging, NOT rising!
        ...Array.from({ length: 5 }, (_, i) => ({
          nicheKey: "d2c_skincare",
          platform: "tiktok" as const,
          formatArchetype: "split_screen" as const,
          hookType: "before_after" as const,
          accountKey: "same-account",
          observedAt: daysAgo(2 + i),
          breakoutScore: 6.0,
        })),
        // Steady cluster: 3 accounts last 14d vs 3 prior 14d (velocity = 1.0 < 1.5 -> steady).
        {
          nicheKey: "devtool_cli",
          platform: "x",
          formatArchetype: "screen_demo",
          hookType: "direct_demo",
          accountKey: "dev-1",
          observedAt: daysAgo(3),
          breakoutScore: 4.0,
        },
        {
          nicheKey: "devtool_cli",
          platform: "x",
          formatArchetype: "screen_demo",
          hookType: "direct_demo",
          accountKey: "dev-2",
          observedAt: daysAgo(6),
          breakoutScore: 4.2,
        },
        {
          nicheKey: "devtool_cli",
          platform: "x",
          formatArchetype: "screen_demo",
          hookType: "direct_demo",
          accountKey: "dev-3",
          observedAt: daysAgo(8),
          breakoutScore: 4.4,
        },
        {
          nicheKey: "devtool_cli",
          platform: "x",
          formatArchetype: "screen_demo",
          hookType: "direct_demo",
          accountKey: "dev-1",
          observedAt: daysAgo(16),
          breakoutScore: 3.9,
        },
        {
          nicheKey: "devtool_cli",
          platform: "x",
          formatArchetype: "screen_demo",
          hookType: "direct_demo",
          accountKey: "dev-2",
          observedAt: daysAgo(20),
          breakoutScore: 4.1,
        },
        {
          nicheKey: "devtool_cli",
          platform: "x",
          formatArchetype: "screen_demo",
          hookType: "direct_demo",
          accountKey: "dev-3",
          observedAt: daysAgo(25),
          breakoutScore: 3.7,
        },
        // Non-repeatable noise entries must be ignored completely.
        {
          nicheKey: "noise_niche",
          platform: "instagram",
          formatArchetype: "single_image_statement",
          hookType: "other",
          accountKey: "n-1",
          observedAt: daysAgo(2),
          isNonRepeatableNoise: true,
        },
        {
          nicheKey: "noise_niche",
          platform: "instagram",
          formatArchetype: "single_image_statement",
          hookType: "other",
          accountKey: "n-2",
          observedAt: daysAgo(3),
          isNonRepeatableNoise: true,
        },
        {
          nicheKey: "noise_niche",
          platform: "instagram",
          formatArchetype: "single_image_statement",
          hookType: "other",
          accountKey: "n-3",
          observedAt: daysAgo(4),
          isNonRepeatableNoise: true,
        },
      ],
      NOW,
    );

    expect(clusters).toHaveLength(3);
    expect(clusters[0]).toMatchObject({
      nicheKey: "b2b_saas_founders",
      platform: "linkedin",
      formatArchetype: "carousel_breakdown",
      hookType: "contrarian_claim",
      uniqueAccounts: 3,
      breakoutCountLast14d: 4,
      breakoutCountPrev14d: 2,
      velocity: 2,
      trendStatus: "rising",
    });
    expect(clusters[1]).toMatchObject({
      nicheKey: "devtool_cli",
      uniqueAccounts: 3,
      velocity: 1,
      trendStatus: "steady",
    });
    expect(clusters[2]).toMatchObject({
      nicheKey: "d2c_skincare",
      uniqueAccounts: 1,
      breakoutCountLast14d: 5,
      trendStatus: "emerging",
    });
  });
});
