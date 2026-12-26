import { getSokoBotVersion } from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMO_REPORT_KEY, readCmoReport } from "@/helpers/cmo-report-card";
import type { CmoUpdateRecord } from "@/services/cmo-reports.service";
import {
  connectionFindMany,
  cusoFind,
  messageFindMany,
  polarSubscriptionFindFirst,
  postFindMany,
  resetCmoServiceMocks,
  seedStrategy,
  sokoBotFindUnique,
  strategy,
} from "@/test-fixtures/cmo-service";

const getSokoBotVersionOverride = vi.hoisted(() => ({
  value: null as ReturnType<typeof getSokoBotVersion> | null,
}));
const resolveSokoBotVersionMock = vi.hoisted(() => vi.fn());

vi.mock("@sokosumi/soko-bot", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sokosumi/soko-bot")>();
  return {
    ...actual,
    getSokoBotVersion: (id: string | null | undefined) =>
      getSokoBotVersionOverride.value ?? actual.getSokoBotVersion(id),
  };
});
vi.mock("@/services/soko-bot-version.service", () => ({
  resolveSokoBotVersion: resolveSokoBotVersionMock,
}));
vi.mock("@/services/competitor-feed.service", () => ({
  recentCompetitorMoves: vi.fn(async () => []),
}));
vi.mock("@/lib/design-md-blob", () => ({
  readDesignMdContent: vi.fn(async () => null),
  uploadDesignMdContent: vi.fn(),
}));
vi.mock(
  "@/lib/db/prisma",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks.prisma,
);
vi.mock(
  "@/services/social-posts.service",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks.socialPosts,
);
vi.mock(
  "@/services/soko-bot-shared-create.service",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks.sharedCreate,
);
vi.mock(
  "@/services/soko-bot-control-plane.service",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks.controlPlane,
);
vi.mock(
  "@/helpers/organization-workspace",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks
      .organizationWorkspace,
);
vi.mock(
  "@/helpers/user-workspaces",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks
      .userWorkspaces,
);
vi.mock(
  "@/lib/credits/funding",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks.subscription,
);
vi.mock(
  "@/services/soko-bot-billing.service",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks.billing,
);
vi.mock(
  "@vercel/functions",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks
      .vercelFunctions,
);
vi.mock(
  "@/services/soko-bot-integration-connection.service",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks
      .integrationConnection,
);
vi.mock("@/config/env", async (importOriginal) =>
  (await import("@/test-fixtures/cmo-service")).cmoServiceMocks.env(
    await importOriginal<typeof import("@/config/env")>(),
  ),
);

import { buildCmoBeatPacket } from "./cmo-context.service";
import {
  buildMonthlyExperimentLedger,
  buildWeeklyPerformancePacket,
  computeWeeklyPerformanceRollup,
  extractPriorWeeklyExperiment,
  extractWeeklyExperimentLedger,
  formatMonthlyExperimentLedger,
  formatWeeklyPerformancePacket,
  MAX_MONTHLY_LEDGER_CHARS,
  MAX_SEGMENT_KEY_CHARS,
  MAX_SIGNALS,
  MAX_WEEKLY_PACKET_CHARS,
  median,
  type WeeklyMetricPostInput,
} from "./cmo-weekly-metrics.service";
import { dispatchReadWritingSkill } from "./soko-bot-runtime/dispatch-social";
import { readSkill, readSkillAgain } from "./soko-bot-runtime/read-skill";

const NOW = new Date("2026-11-23T08:00:00Z");

function makePost(
  overrides: Partial<WeeklyMetricPostInput> & { id: string },
): WeeklyMetricPostInput {
  return {
    provider: "linkedin",
    status: "PUBLISHED",
    publishedAt: new Date("2026-11-18T10:00:00Z"),
    scheduledAt: new Date("2026-11-18T10:00:00Z"),
    text: `Hook for ${overrides.id}\nSecond line body.`,
    impressions: 200,
    views: null,
    likes: 4,
    comments: 0,
    shares: 0,
    saves: 0,
    clicks: null,
    hasStats: true,
    statsError: null,
    format: "post",
    pillar: "Core",
    stage: "awareness",
    ...overrides,
  };
}

function makeBaselinePosts(
  count: number,
  overrides?: Partial<WeeklyMetricPostInput>,
): WeeklyMetricPostInput[] {
  return Array.from({ length: count }, (_, index) =>
    makePost({
      id: `base-${index + 1}`,
      publishedAt: new Date(
        new Date("2026-11-01T10:00:00Z").getTime() + index * 86_400_000,
      ),
      scheduledAt: new Date(
        new Date("2026-11-01T10:00:00Z").getTime() + index * 86_400_000,
      ),
      impressions: 200,
      likes: 4,
      ...overrides,
    }),
  );
}

function makeWeeklyReport(
  overrides: Partial<CmoUpdateRecord> & { id: string; at: string },
): CmoUpdateRecord {
  return {
    kind: "weekly",
    headline: "Weekly review",
    done: [],
    upNext: [],
    changes: [],
    turnId: "turn-1",
    ...overrides,
  };
}

beforeEach(() => {
  resetCmoServiceMocks();
  getSokoBotVersionOverride.value = null;
  resolveSokoBotVersionMock.mockReset();
});

describe("cmo-weekly-metrics.service", () => {
  it("computes exact medians and handles zero data with forced hold", () => {
    expect(median([])).toBeNull();
    expect(median([10, 50, 20])).toBe(20);
    expect(median([10, 20, 40, 100])).toBe(30);

    const rollup = computeWeeklyPerformanceRollup({
      now: NOW,
      posts: [],
    });

    expect(rollup.weekFrom).toBe("2026-11-16");
    expect(rollup.weekTo).toBe("2026-11-22");
    expect(rollup.baselineFrom).toBe("2026-10-19");
    expect(rollup.sampleStatus).toBe("insufficient_sample");
    expect(rollup.recommendedVerdict).toBe("hold");
    expect(rollup.channels).toEqual([]);
    expect(rollup.signals).toEqual([]);
    expect(rollup.topWinners).toEqual([]);
    expect(rollup.bottomUnderperformers).toEqual([]);
    expect(rollup.priorExperiment).toBeNull();

    const markdown = formatWeeklyPerformancePacket(rollup);
    expect(markdown).toContain("sampleStatus: insufficient_sample");
    expect(markdown).toContain("recommendedVerdict: hold");
    expect(markdown).not.toContain("\u2014");
    expect(markdown).not.toContain("\u2013");
    expect(markdown).not.toContain(String.fromCodePoint(0x2728));
  });

  it("enforces sample-size and noise guard when < 10 posts or < 500 weekly impressions", () => {
    // 9 posts total (< 10) even with 9,000 weekly impressions and wild ER skew.
    const fewPosts = Array.from({ length: 9 }, (_, i) =>
      makePost({
        id: `w-${i + 1}`,
        impressions: i === 0 ? 5_000 : 500,
        likes: i === 0 ? 5 : 25,
        pillar: i < 4 ? "Story" : "Tips",
      }),
    );
    const rollupFew = computeWeeklyPerformanceRollup({
      now: NOW,
      posts: fewPosts,
    });
    expect(rollupFew.sampleStatus).toBe("insufficient_sample");
    expect(rollupFew.recommendedVerdict).toBe("hold");
    expect(rollupFew.channels[0]?.sampleGuardReasons).toContain(
      "published_posts_below_10",
    );
    expect(rollupFew.signals).toEqual([]);

    // 12 published posts (>= 10), but only 499 total weekly impressions (< 500).
    const lowReachPosts: WeeklyMetricPostInput[] = [
      ...makeBaselinePosts(9, { impressions: 200, likes: 4 }),
      makePost({ id: "w-1", impressions: 200, likes: 1 }),
      makePost({ id: "w-2", impressions: 200, likes: 1 }),
      makePost({ id: "w-3", impressions: 99, likes: 15 }),
    ];
    const rollupLowReach = computeWeeklyPerformanceRollup({
      now: NOW,
      posts: lowReachPosts,
    });
    expect(rollupLowReach.sampleStatus).toBe("insufficient_sample");
    expect(rollupLowReach.recommendedVerdict).toBe("hold");
    expect(rollupLowReach.channels[0]?.totalWeekImpressions).toBe(499);
    expect(rollupLowReach.channels[0]?.sampleGuardReasons).toContain(
      "weekly_impressions_below_500",
    );
    expect(rollupLowReach.signals).toEqual([]);

    // Insufficient sample WITH a failed post still recommends hold on strategy
    // while surfacing publishing_failures so operational bugs can be repaired.
    const lowWithFailure = computeWeeklyPerformanceRollup({
      now: NOW,
      posts: [
        ...lowReachPosts,
        makePost({
          id: "w-fail",
          status: "FAILED",
          publishedAt: null,
          scheduledAt: new Date("2026-11-19T12:00:00Z"),
          impressions: null,
          likes: null,
          hasStats: false,
        }),
      ],
    });
    expect(lowWithFailure.sampleStatus).toBe("insufficient_sample");
    expect(lowWithFailure.recommendedVerdict).toBe("hold");
    expect(lowWithFailure.hasPublishingIssues).toBe(true);
    expect(lowWithFailure.signals.map((signal) => signal.code)).toEqual([
      "publishing_failures",
    ]);
  });

  it("uses medians so a single viral outlier does not skew channel baseline", () => {
    const baseline = [
      ...makeBaselinePosts(9, { impressions: 100, likes: 2 }), // 2% ER
      makePost({
        id: "base-viral",
        publishedAt: new Date("2026-11-12T10:00:00Z"),
        scheduledAt: new Date("2026-11-12T10:00:00Z"),
        impressions: 100_000,
        likes: 50_000, // 50% ER, mean impressions would be 10,090
      }),
    ];
    const weekly = [
      makePost({ id: "w-1", impressions: 250, likes: 5 }),
      makePost({ id: "w-2", impressions: 300, likes: 6 }),
    ];

    const rollup = computeWeeklyPerformanceRollup({
      now: NOW,
      posts: [...baseline, ...weekly],
    });
    const channel = rollup.channels[0];
    expect(channel?.sampleStatus).toBe("sufficient");
    expect(channel?.baselineMedianImpressions).toBe(100);
    expect(channel?.baselineMedianEngagementRate).toBeCloseTo(0.02, 6);
  });

  it("emits all six deterministic diagnostic signals with exact numbers and ratios", () => {
    // Baseline: 9 LinkedIn posts at 200 impressions, 4 likes (2.0% ER)
    // spread across neutral pillar/format so baseline medians are 200 & 0.02.
    const baseline = makeBaselinePosts(9, {
      impressions: 200,
      likes: 4,
      clicks: null,
      format: "post",
      pillar: "Baseline",
      stage: "awareness",
    });

    const weekly: WeeklyMetricPostInput[] = [
      // 1. high_reach_low_er: impressions 300 (1.5x >= 1.3x), ER 0.33% (0.17x < 0.5x)
      makePost({
        id: "w-high-reach-low-er",
        impressions: 300,
        likes: 1,
        format: "post",
        pillar: "WeakPillar",
      }),
      // 2. low_reach_high_er: impressions 100 (0.5x < 0.7x), ER 6.0% (3.0x > 1.5x)
      makePost({
        id: "w-low-reach-high-er",
        impressions: 100,
        likes: 6,
        clicks: 0,
        format: "carousel",
        pillar: "WinnerPillar",
      }),
      // 3. winning_segment (pillar "WinnerPillar" + format "carousel", 3 posts at 5%+ ER >= 1.8x * 2%)
      // AND high_er_zero_clicks (3 tracked posts with ER >= 2% and clicks === 0)
      makePost({
        id: "w-win-2",
        impressions: 200,
        likes: 10,
        clicks: 0,
        format: "carousel",
        pillar: "WinnerPillar",
      }),
      makePost({
        id: "w-win-3",
        impressions: 200,
        likes: 12,
        clicks: 0,
        format: "carousel",
        pillar: "WinnerPillar",
      }),
      // 4. underperforming_segment (pillar "WeakPillar", 3 posts total at <= 0.5% ER < 0.5x * 2%)
      makePost({
        id: "w-weak-2",
        impressions: 200,
        likes: 1,
        format: "post",
        pillar: "WeakPillar",
      }),
      makePost({
        id: "w-weak-3",
        impressions: 200,
        likes: 0,
        format: "post",
        pillar: "WeakPillar",
      }),
      // 5. publishing_failures: 1 FAILED post + 1 published post missing stats
      makePost({
        id: "w-failed",
        status: "FAILED",
        publishedAt: null,
        scheduledAt: new Date("2026-11-20T11:00:00Z"),
        impressions: null,
        likes: null,
        hasStats: false,
      }),
      makePost({
        id: "w-missing-stats",
        impressions: null,
        likes: null,
        hasStats: false,
        statsError: "Provider timeout",
      }),
    ];

    const rollup = computeWeeklyPerformanceRollup({
      now: NOW,
      posts: [...baseline, ...weekly],
    });

    expect(rollup.sampleStatus).toBe("sufficient");
    expect(rollup.recommendedVerdict).toBe("fix");

    const byCode = (code: string) =>
      rollup.signals.filter((signal) => signal.code === code);

    const highReach = byCode("high_reach_low_er");
    expect(highReach).toHaveLength(1);
    expect(highReach[0]?.postIds).toEqual(["w-high-reach-low-er"]);
    expect(highReach[0]?.metrics.reachRatio).toBe(1.5);
    expect(highReach[0]?.metrics.erRatio).toBe(0.17);

    const lowReach = byCode("low_reach_high_er");
    expect(lowReach).toHaveLength(1);
    expect(lowReach[0]?.postIds).toEqual(["w-low-reach-high-er"]);
    expect(lowReach[0]?.metrics.reachRatio).toBe(0.5);
    expect(lowReach[0]?.metrics.erRatio).toBe(3);

    const winning = byCode("winning_segment");
    expect(winning.map((s) => `${s.dimension}:${s.segment}`)).toEqual(
      expect.arrayContaining(["pillar:WinnerPillar", "format:carousel"]),
    );
    expect(winning[0]?.metrics.erRatio).toBe(3);

    const underperforming = byCode("underperforming_segment");
    expect(underperforming.map((s) => `${s.dimension}:${s.segment}`)).toContain(
      "pillar:WeakPillar",
    );
    expect(underperforming[0]?.metrics.erRatio).toBe(0.17);

    const zeroClicks = byCode("high_er_zero_clicks");
    expect(zeroClicks).toHaveLength(1);
    expect(zeroClicks[0]?.postIds).toEqual([
      "w-low-reach-high-er",
      "w-win-2",
      "w-win-3",
    ]);
    expect(zeroClicks[0]?.metrics.clicks).toBe(0);

    const failures = byCode("publishing_failures");
    expect(failures).toHaveLength(1);
    expect(failures[0]?.postIds).toEqual(["w-failed", "w-missing-stats"]);
    expect(failures[0]?.metrics.failedOrMissedCount).toBe(1);
    expect(failures[0]?.metrics.missingStatsCount).toBe(1);

    // Without operational failures, sufficient performance signals recommend "test".
    const withoutFailures = computeWeeklyPerformanceRollup({
      now: NOW,
      posts: [
        ...baseline,
        ...weekly.filter(
          (p) => p.id !== "w-failed" && p.id !== "w-missing-stats",
        ),
      ],
    });
    expect(withoutFailures.recommendedVerdict).toBe("test");
  });

  it("does not emit high_er_zero_clicks when click tracking is absent (clicks null)", () => {
    const baseline = makeBaselinePosts(10, {
      impressions: 200,
      likes: 4,
      clicks: null,
    });
    const weekly = [
      makePost({ id: "w-1", impressions: 200, likes: 8, clicks: null }),
      makePost({ id: "w-2", impressions: 200, likes: 10, clicks: null }),
      makePost({ id: "w-3", impressions: 200, likes: 12, clicks: null }),
    ];
    const rollup = computeWeeklyPerformanceRollup({
      now: NOW,
      posts: [...baseline, ...weekly],
    });
    expect(
      rollup.signals.some((signal) => signal.code === "high_er_zero_clicks"),
    ).toBe(false);
  });

  it("ignores stale clicks when ranking conversions with failed statistics", () => {
    const rollup = computeWeeklyPerformanceRollup({
      now: NOW,
      posts: [
        makePost({
          id: "stale",
          statsError: "Refresh failed",
          clicks: 100,
          signups: 1,
          likes: 1,
          impressions: 100,
        }),
        makePost({
          id: "other",
          clicks: 0,
          signups: 1,
          likes: 10,
          impressions: 100,
        }),
      ],
    });
    expect(rollup.conversionsWithoutClicks.map((item) => item.postId)).toEqual([
      "other",
      "stale",
    ]);
  });

  it("keeps conversions without clicks separate and never crowns a zero-click or missing-click post", () => {
    const rollup = computeWeeklyPerformanceRollup({
      now: NOW,
      posts: [
        makePost({ id: "reach", impressions: 50000, likes: 23000, clicks: 0 }),
        makePost({ id: "click", impressions: null, likes: null, clicks: 12 }),
        makePost({ id: "sale", clicks: 1, revenue: 19, currency: "EUR" }),
        makePost({ id: "no-click", clicks: 0, signups: 2 }),
        makePost({ id: "unknown", clicks: null }),
      ],
    });
    expect(rollup.topWinners.map((p) => p.postId)).toEqual(["sale", "click"]);
    expect(
      rollup.signals.some(
        (signal) =>
          signal.code === "publishing_failures" &&
          signal.postIds.includes("click"),
      ),
    ).toBe(false);
    expect(rollup.conversionsWithoutClicks.map((p) => p.postId)).toEqual([
      "no-click",
    ]);
    expect(rollup.reachStandouts.map((p) => p.postId)).toEqual([
      "reach",
      "unknown",
    ]);
    const packet = formatWeeklyPerformancePacket(rollup);
    expect(packet).toContain("reach without clicks yet");
    expect(packet).toContain("clicks=unknown");
    expect(packet).toContain("signups=2");
  });

  it("extracts Top 3 winners and Bottom 3 underperformers with real IDs, first-line hooks, and no overlap", () => {
    const weekly = [
      makePost({
        id: "p-1",
        clicks: 3,
        impressions: 200,
        likes: 20,
        text: "First hook line 1\nBody text ignored",
      }), // 10%
      makePost({
        id: "p-2",
        clicks: 2,
        impressions: 200,
        likes: 16,
        text: "First hook line 2\nBody text",
      }), // 8%
      makePost({
        id: "p-3",
        clicks: 1,
        impressions: 200,
        likes: 12,
        text: "First hook line 3\nBody text",
      }), // 6%
      makePost({
        id: "p-4",
        impressions: 200,
        likes: 8,
        text: "Middle post",
      }), // 4%
      makePost({
        id: "p-5",
        impressions: 200,
        likes: 4,
        text: "Bottom C",
      }), // 2%
      makePost({
        id: "p-6",
        impressions: 200,
        likes: 2,
        text: "Bottom B",
      }), // 1%
      makePost({
        id: "p-7",
        impressions: 200,
        likes: 0,
        text: "Bottom A",
      }), // 0%
    ];
    const rollup = computeWeeklyPerformanceRollup({
      now: NOW,
      posts: weekly,
    });
    expect(rollup.topWinners.map((item) => item.postId)).toEqual([
      "p-1",
      "p-2",
      "p-3",
    ]);
    expect(rollup.topWinners[0]?.hook).toBe("First hook line 1");
    expect(rollup.bottomUnderperformers.map((item) => item.postId)).toEqual([
      "p-7",
    ]);

    // When only 4 posts exist, Top 3 and Bottom 1 stay disjoint.
    const small = computeWeeklyPerformanceRollup({
      now: NOW,
      posts: weekly.slice(0, 4),
    });
    expect(small.topWinners.map((item) => item.postId)).toEqual([
      "p-1",
      "p-2",
      "p-3",
    ]);
    expect(small.bottomUnderperformers).toEqual([]);
    expect(small.reachStandouts[0]?.postId).toBe("p-4");
  });

  it("carries forward the latest prior weekly experiment and formats monthly ledger", async () => {
    const reports: CmoUpdateRecord[] = [
      makeWeeklyReport({
        id: "daily-1",
        kind: "daily",
        at: "2026-11-22T09:00:00Z",
      }),
      makeWeeklyReport({
        id: "weekly-no-exp",
        at: "2026-11-20T09:00:00Z",
        verdict: "hold",
      }),
      makeWeeklyReport({
        id: "weekly-latest",
        at: "2026-11-16T09:00:00Z",
        verdict: "test",
        learnings: ["Short first lines outperformed long openings."],
        experiment: {
          priorOutcome: "won",
          hypothesis: "Carousel walkthroughs lift saves on LinkedIn.",
          change: "Move 2 LinkedIn posts from text to 4-slide carousels.",
          successMetric: "LinkedIn median ER >= 4.5% across week.",
        },
      }),
      makeWeeklyReport({
        id: "weekly-older",
        at: "2026-11-09T09:00:00Z",
        verdict: "test",
        experiment: {
          priorOutcome: "none",
          hypothesis: "Morning posts get higher reach.",
          change: "Move X posts from 17:00 to 09:00 UTC.",
          successMetric: "X median impressions >= 300.",
        },
      }),
    ];

    const prior = extractPriorWeeklyExperiment(reports);
    expect(prior?.reportId).toBe("weekly-latest");
    expect(prior?.experiment.change).toContain("4-slide carousels");

    const ledger = await buildMonthlyExperimentLedger({
      sokoBotId: "bot-1",
      reports,
    });
    expect(ledger.entries.map((entry) => entry.reportId)).toEqual([
      "weekly-latest",
      "weekly-older",
    ]);
    expect(ledger.markdown).toContain("## Weekly experiment ledger");
    expect(ledger.markdown).toContain("priorOutcome=won");
    expect(ledger.markdown).toContain("priorOutcome=none");
    expect(ledger.markdown).not.toContain("\u2014");
    expect(ledger.markdown).not.toContain("\u2013");
    expect(formatMonthlyExperimentLedger([])).toContain("none recorded yet");
  });

  it("joins strategy calendar metadata and parses SocialPost statistics in buildWeeklyPerformancePacket", async () => {
    const plan = {
      calendar: [
        {
          id: "cal-1",
          socialPostId: "post-cal-join",
          format: "carousel",
          pillar: "Founder lessons",
          stage: "interest" as const,
        },
      ],
    };
    postFindMany.mockResolvedValue([
      {
        id: "post-cal-join",
        provider: "linkedin",
        status: "PUBLISHED",
        publishedAt: new Date("2026-11-18T10:00:00Z"),
        scheduledAt: new Date("2026-11-18T10:00:00Z"),
        text: "Why we cut our onboarding to 2 steps\nFull breakdown.",
        statistics: {
          metrics: {
            views: 600,
            impressions: 620,
            likes: 20,
            comments: 5,
            shares: 3,
            saves: 2,
            clicks: 0,
          },
          fetchedAt: "2026-11-22T00:00:00Z",
          refreshAttemptedAt: "2026-11-22T00:00:00Z",
          error: null,
        },
        planning: null,
      },
    ]);

    const result = await buildWeeklyPerformancePacket({
      sokoBotId: "bot-1",
      projectId: "project-1",
      now: NOW,
      strategy: plan,
      reports: [],
    });

    expect(result.rollup.topWinners).toEqual([]);
    expect(result.rollup.reachStandouts[0]).toMatchObject({
      postId: "post-cal-join",
      impressions: 620,
      engagements: 30,
      clicks: 0,
      format: "carousel",
      pillar: "Founder lessons",
      stage: "interest",
      hook: "Why we cut our onboarding to 2 steps",
    });
    expect(result.markdown).toContain("Founder lessons");
    expect(result.markdown).toContain("post-cal-join");
  });

  it("round-trips optional experiment on report_update cards while preserving legacy cards", () => {
    const legacy = readCmoReport({
      [CMO_REPORT_KEY]: {
        kind: "weekly",
        headline: "Legacy weekly card",
        done: [],
        upNext: [],
        changes: [],
        verdict: "hold",
      },
    });
    expect(legacy?.experiment).toBeUndefined();

    const withExperiment = readCmoReport({
      [CMO_REPORT_KEY]: {
        kind: "weekly",
        headline: "Weekly test card",
        done: [],
        upNext: [],
        changes: [],
        verdict: "test",
        experiment: {
          priorOutcome: "inconclusive",
          hypothesis: "Short video hooks improve reach.",
          change: "Lead Reels with the concrete number in line 1.",
          successMetric: "Instagram median views >= 800.",
        },
      },
    });
    expect(withExperiment?.experiment).toEqual({
      priorOutcome: "inconclusive",
      hypothesis: "Short video hooks improve reach.",
      change: "Lead Reels with the concrete number in line 1.",
      successMetric: "Instagram median views >= 800.",
    });
  });

  it("gates beat-packet injection and read_skill strictly on weeklyMetricsAdaptation (0 extra queries when off)", async () => {
    const seedBeatFixture = () => {
      cusoFind.mockResolvedValue({
        userId: "user-1",
        workspaceId: "ws-1",
        projectId: "project-1",
        businessName: "Acme",
        websiteUrl: "https://acme.io",
        goals: "More leads",
        brandBrain: { summary: "Acme" },
        updates: [],
      });
      seedStrategy(strategy, { approvedAt: new Date("2026-11-01T09:00:00Z") });
      polarSubscriptionFindFirst.mockResolvedValue({ id: "sub-1" });
      connectionFindMany.mockResolvedValue([]);
      sokoBotFindUnique.mockResolvedValue({ versionId: "cmo-v29" });
      messageFindMany.mockResolvedValue([
        {
          id: "rep-1",
          createdAt: new Date("2026-11-16T09:00:00Z"),
          metadata: {
            [CMO_REPORT_KEY]: {
              kind: "weekly",
              headline: "Last week",
              done: [],
              upNext: [],
              changes: [],
              verdict: "test",
              experiment: {
                priorOutcome: "none",
                hypothesis: "Carousels beat single images.",
                change: "Publish 2 LinkedIn carousels.",
                successMetric: "Median ER >= 4%.",
              },
            },
          },
        },
      ]);
      postFindMany.mockResolvedValue([]);
    };

    // Flag OFF (live cmo-v29): 0 extra socialPost queries, no rollup/ledger injected.
    seedBeatFixture();
    const offWeekly = await buildCmoBeatPacket(
      "bot-1",
      NOW,
      "cmo-weekly-review",
    );
    expect(offWeekly.skip).toBe(false);
    expect(offWeekly.packet).not.toContain("## Weekly performance rollup");
    const offWeeklyPostCalls = postFindMany.mock.calls.length;
    expect(
      postFindMany.mock.calls.some(
        ([args]) =>
          typeof args === "object" &&
          args !== null &&
          "where" in args &&
          typeof args.where === "object" &&
          args.where !== null &&
          "status" in args.where &&
          typeof args.where.status === "object",
      ),
    ).toBe(false);

    postFindMany.mockClear();
    const offMonthly = await buildCmoBeatPacket(
      "bot-1",
      NOW,
      "cmo-monthly-strategy",
    );
    expect(offMonthly.packet).not.toContain("## Weekly experiment ledger");
    const offMonthlyPostCalls = postFindMany.mock.calls.length;

    // read_skill refuses weekly-adaptation when flag is OFF.
    resolveSokoBotVersionMock.mockResolvedValue(getSokoBotVersion("cmo-v29"));
    await expect(
      readSkill(
        { turn: { versionId: "cmo-v29" } },
        { skill: "weekly-adaptation" },
      ),
    ).rejects.toThrow(/No skill "weekly-adaptation"/);

    // Flag ON (opted-in CMO version): injects weekly rollup & monthly ledger, enables read_skill.
    const optedInVersion = {
      ...getSokoBotVersion("cmo-v29"),
      weeklyMetricsAdaptation: true as const,
    };
    getSokoBotVersionOverride.value = optedInVersion;
    postFindMany.mockClear();

    const onWeekly = await buildCmoBeatPacket(
      "bot-1",
      NOW,
      "cmo-weekly-review",
    );
    expect(onWeekly.packet).toContain("## Weekly performance rollup");
    expect(onWeekly.packet).toContain("Carousels beat single images.");
    expect(postFindMany).toHaveBeenCalledTimes(offWeeklyPostCalls + 3);

    postFindMany.mockClear();
    const onMonthly = await buildCmoBeatPacket(
      "bot-1",
      NOW,
      "cmo-monthly-strategy",
    );
    expect(onMonthly.packet).toContain("## Weekly experiment ledger");
    expect(onMonthly.packet).toContain("Publish 2 LinkedIn carousels.");
    // Monthly ledger reuses sources.reports with 0 extra DB queries.
    expect(postFindMany).toHaveBeenCalledTimes(offMonthlyPostCalls);

    resolveSokoBotVersionMock.mockResolvedValue(optedInVersion);
    const skillResult = await readSkill(
      { turn: { versionId: "cmo-v29" } },
      { skill: "weekly-adaptation" },
    );
    expect(skillResult.skill).toBe("weekly-adaptation");
    expect(skillResult.content).toContain("# Weekly adaptation");
  });

  it("P1 #1: runs 3 bounded parallel project-scoped queries newest-first with 7d-only failures and deduplicates rows", async () => {
    const sharedPost = {
      id: "post-week-1",
      provider: "linkedin",
      status: "PUBLISHED",
      publishedAt: new Date("2026-11-18T10:00:00Z"),
      scheduledAt: new Date("2026-11-18T10:00:00Z"),
      text: "Review-week published post",
      statistics: {
        metrics: {
          views: null,
          impressions: 600,
          likes: 24,
          comments: 0,
          shares: 0,
          saves: 0,
        },
        fetchedAt: "2026-11-22T00:00:00Z",
        refreshAttemptedAt: "2026-11-22T00:00:00Z",
        error: null,
      },
      planning: null,
    };
    const failedPost = {
      id: "post-fail-1",
      provider: "linkedin",
      status: "FAILED",
      publishedAt: null,
      scheduledAt: new Date("2026-11-19T12:00:00Z"),
      text: "Failed post in review week",
      statistics: null,
      planning: null,
    };

    postFindMany
      .mockResolvedValueOnce([sharedPost])
      .mockResolvedValueOnce([failedPost])
      .mockResolvedValueOnce([sharedPost]);

    const result = await buildWeeklyPerformancePacket({
      sokoBotId: "bot-1",
      projectId: "project-scoped",
      now: NOW,
      strategy: null,
      reports: [],
    });

    expect(postFindMany).toHaveBeenCalledTimes(3);
    const [weekPublishedArgs, weekFailuresArgs, baselineArgs] =
      postFindMany.mock.calls.map(([arg]) => arg);

    expect(weekPublishedArgs).toMatchObject({
      where: {
        projectId: "project-scoped",
        status: "PUBLISHED",
        OR: [
          {
            publishedAt: {
              gte: new Date("2026-11-16T00:00:00Z"),
              lt: new Date("2026-11-23T00:00:00Z"),
            },
          },
          {
            publishedAt: null,
            scheduledAt: {
              gte: new Date("2026-11-16T00:00:00Z"),
              lt: new Date("2026-11-23T00:00:00Z"),
            },
          },
        ],
      },
      orderBy: [{ publishedAt: "desc" }, { scheduledAt: "desc" }],
      take: 500,
    });
    expect(weekFailuresArgs).toMatchObject({
      where: {
        projectId: "project-scoped",
        status: { in: ["FAILED", "MISSED"] },
        scheduledAt: {
          gte: new Date("2026-11-16T00:00:00Z"),
          lt: new Date("2026-11-23T00:00:00Z"),
        },
      },
      orderBy: [{ scheduledAt: "desc" }],
      take: 200,
    });
    expect(baselineArgs).toMatchObject({
      where: {
        projectId: "project-scoped",
        status: "PUBLISHED",
        OR: [
          {
            publishedAt: {
              gte: new Date("2026-10-19T00:00:00Z"),
              lt: new Date("2026-11-16T00:00:00Z"),
            },
          },
          {
            publishedAt: null,
            scheduledAt: {
              gte: new Date("2026-10-19T00:00:00Z"),
              lt: new Date("2026-11-16T00:00:00Z"),
            },
          },
        ],
      },
      orderBy: [{ publishedAt: "desc" }, { scheduledAt: "desc" }],
      take: 1_500,
    });
    // Deduplication prevents double-counting sharedPost.
    expect(result.rollup.totalPublishedWeekPosts).toBe(1);
    expect(result.rollup.signals.map((signal) => signal.code)).toEqual([
      "publishing_failures",
    ]);
  });

  it("P1 #2: gates winning_segment and underperforming_segment on measuredPostCount instead of total postCount", () => {
    const baseline = makeBaselinePosts(9, {
      impressions: 200,
      likes: 4, // 2% ER
      pillar: "Baseline",
      format: "post",
    });
    const weekly = [
      // 1 high-ER post + 2 unmeasured/zero-reach posts in "SparseWinner" (postCount=3, measuredPostCount=1)
      makePost({
        id: "w-sparse-1",
        impressions: 300,
        likes: 30, // 10% ER (5x median)
        pillar: "SparseWinner",
        format: "post",
      }),
      makePost({
        id: "w-sparse-2",
        impressions: null,
        likes: null,
        hasStats: false,
        pillar: "SparseWinner",
        format: "post",
      }),
      makePost({
        id: "w-sparse-3",
        impressions: 0,
        likes: 0,
        hasStats: true,
        pillar: "SparseWinner",
        format: "post",
      }),
      // Neutral weekly post to keep total weekly impressions >= 500
      makePost({
        id: "w-neutral",
        impressions: 300,
        likes: 6,
        pillar: "Baseline",
        format: "post",
      }),
    ];

    const rollup = computeWeeklyPerformanceRollup({
      now: NOW,
      posts: [...baseline, ...weekly],
    });
    const sparsePillar = rollup.channels[0]?.byPillar.find(
      (seg) => seg.key === "SparseWinner",
    );
    expect(sparsePillar?.postCount).toBe(3);
    expect(sparsePillar?.measuredPostCount).toBe(1);
    expect(
      rollup.signals.some(
        (signal) =>
          (signal.code === "winning_segment" ||
            signal.code === "underperforming_segment") &&
          signal.segment === "SparseWinner",
      ),
    ).toBe(false);
  });

  it("P1 #3: clips segment keys, caps signals at 16 with publishing_failures first, enforces char caps, and uses tool-neutral playbook hint", () => {
    const channels = ["linkedin", "x", "instagram", "facebook"] as const;
    const posts: WeeklyMetricPostInput[] = [];
    for (const provider of channels) {
      posts.push(
        ...makeBaselinePosts(6, {
          provider,
          impressions: 200,
          likes: 4, // 2% ER
          pillar: "Neutral",
          format: "post",
        }),
      );
      // 6 distinct winning pillars per channel (24 segment signals across 4 channels)
      for (let p = 0; p < 6; p += 1) {
        const longPillar = `Pillar-${provider}-${p}-${"detail-".repeat(20)}`;
        for (let i = 0; i < 3; i += 1) {
          posts.push(
            makePost({
              id: `${provider}-p${p}-w${i}`,
              provider,
              impressions: 200,
              likes: 10 + p * 2, // 5%+ ER >= 1.8x * 2%
              pillar: longPillar,
              format: "post",
            }),
          );
        }
      }
      // Add one failed post per channel so publishing_failures must rank first.
      posts.push(
        makePost({
          id: `${provider}-failed`,
          provider,
          status: "FAILED",
          publishedAt: null,
          scheduledAt: new Date("2026-11-19T12:00:00Z"),
          impressions: null,
          likes: null,
          hasStats: false,
        }),
      );
    }

    const rollup = computeWeeklyPerformanceRollup({ now: NOW, posts });

    expect(rollup.signals.length).toBeLessThanOrEqual(MAX_SIGNALS);
    expect(rollup.signals.length).toBe(MAX_SIGNALS);
    // All 4 publishing_failures signals are prioritized ahead of segment signals.
    expect(rollup.signals.slice(0, 4).map((signal) => signal.code)).toEqual([
      "publishing_failures",
      "publishing_failures",
      "publishing_failures",
      "publishing_failures",
    ]);
    // Every segment key is clipped to <= 80 chars.
    for (const channel of rollup.channels) {
      for (const seg of channel.byPillar) {
        expect(seg.key.length).toBeLessThanOrEqual(MAX_SEGMENT_KEY_CHARS);
      }
    }

    const weeklyMarkdown = formatWeeklyPerformancePacket(rollup);
    expect(weeklyMarkdown.length).toBeLessThanOrEqual(MAX_WEEKLY_PACKET_CHARS);
    expect(weeklyMarkdown).toContain(
      "Read the weekly-adaptation playbook before deciding changes.",
    );
    expect(weeklyMarkdown).not.toContain("read_skill weekly-adaptation");

    const hugeLedgerEntries = Array.from({ length: 12 }, (_, index) => ({
      reportId: `rep-${index}`,
      date: `2026-11-${String(index + 1).padStart(2, "0")}`,
      verdict: "test" as const,
      experiment: {
        priorOutcome: "won" as const,
        hypothesis: `Hypothesis ${index}: ${"h".repeat(200)}`,
        change: `Change ${index}: ${"c".repeat(200)}`,
        successMetric: `Metric ${index}: ${"m".repeat(200)}`,
      },
      learnings: [`Learning ${index}: ${"l".repeat(200)}`],
    }));
    const ledgerMarkdown = formatMonthlyExperimentLedger(hugeLedgerEntries);
    expect(ledgerMarkdown.length).toBeLessThanOrEqual(MAX_MONTHLY_LEDGER_CHARS);
    expect(ledgerMarkdown).toContain("truncated to fit turn packet budget");
  });

  it("P1 #4: dispatch-social read_writing_skill and readSkillAgain allow weekly-adaptation only when opted in on CMO", async () => {
    const cmoOff = getSokoBotVersion("cmo-v23");
    const cmoOn = { ...cmoOff, weeklyMetricsAdaptation: true as const };
    const nonCmoOn = {
      ...getSokoBotVersion("v40"),
      weeklyMetricsAdaptation: true as const,
    };

    // Flag omitted on CMO -> rejected by schema validation.
    resolveSokoBotVersionMock.mockResolvedValue(cmoOff);
    await expect(
      dispatchReadWritingSkill(
        { turn: { versionId: "cmo-v23" } },
        { skill: "weekly-adaptation" },
      ),
    ).rejects.toThrow();
    await expect(
      readSkillAgain({ turn: { versionId: "cmo-v23" } }, "read_writing_skill", {
        skill: "weekly-adaptation",
      }),
    ).rejects.toThrow();

    // Non-CMO even with flag -> rejected fail-closed.
    resolveSokoBotVersionMock.mockResolvedValue(nonCmoOn);
    await expect(
      dispatchReadWritingSkill(
        { turn: { versionId: "v40" } },
        { skill: "weekly-adaptation" },
      ),
    ).rejects.toThrow();

    // Opted-in CMO -> succeeds through both dispatch-social and readSkillAgain.
    resolveSokoBotVersionMock.mockResolvedValue(cmoOn);
    const dispatched = await dispatchReadWritingSkill(
      { turn: { versionId: "cmo-v23" } },
      { skill: "weekly-adaptation" },
    );
    expect(dispatched.skill).toBe("weekly-adaptation");
    expect(dispatched.content).toContain("# Weekly adaptation");

    const replayed = await readSkillAgain(
      { turn: { versionId: "cmo-v23" } },
      "read_writing_skill",
      { skill: "weekly-adaptation" },
    );
    expect(replayed.skill).toBe("weekly-adaptation");
    expect(replayed.content).toContain("# Weekly adaptation");
  });

  it("P2 #1: requires >= 3 measured prior-28d posts for prior_28d baseline and never mixes windows", () => {
    // 1 viral prior-28d post (< 3) + 9 normal weekly posts -> combined_window baseline.
    const singleViralPrior = computeWeeklyPerformanceRollup({
      now: NOW,
      posts: [
        makePost({
          id: "prior-viral",
          publishedAt: new Date("2026-11-10T10:00:00Z"),
          scheduledAt: new Date("2026-11-10T10:00:00Z"),
          impressions: 50_000,
          likes: 10_000,
        }),
        ...Array.from({ length: 9 }, (_, i) =>
          makePost({
            id: `w-${i + 1}`,
            impressions: 200,
            likes: 4, // 2% ER
          }),
        ),
      ],
    });
    expect(singleViralPrior.channels[0]?.baselineSource).toBe(
      "combined_window",
    );
    expect(singleViralPrior.channels[0]?.baselineMedianImpressions).toBe(200);
    expect(
      singleViralPrior.channels[0]?.baselineMedianEngagementRate,
    ).toBeCloseTo(0.02, 6);

    // 4 prior-28d posts with zero reach (0 ER entries) + 6 measured weekly posts ->
    // falls back both reach and ER together to combined_window.
    const zeroReachPrior = computeWeeklyPerformanceRollup({
      now: NOW,
      posts: [
        ...makeBaselinePosts(4, { impressions: 0, likes: 0 }),
        ...Array.from({ length: 6 }, (_, i) =>
          makePost({
            id: `w-measured-${i + 1}`,
            impressions: 200,
            likes: 4,
          }),
        ),
      ],
    });
    expect(zeroReachPrior.channels[0]?.baselineSource).toBe("combined_window");
    expect(zeroReachPrior.channels[0]?.baselineMedianImpressions).toBe(200);
    expect(
      zeroReachPrior.channels[0]?.baselineMedianEngagementRate,
    ).toBeCloseTo(0.02, 6);
  });

  it("P2 #2: sanitizes NaN/Infinity inputs and uses positive views when impressions is 0", () => {
    const poisoned = computeWeeklyPerformanceRollup({
      now: NOW,
      posts: Array.from({ length: 12 }, (_, i) =>
        makePost({
          id: `poison-${i + 1}`,
          impressions: i % 2 === 0 ? Number.NaN : Number.POSITIVE_INFINITY,
          views: Number.NEGATIVE_INFINITY,
          likes: Number.NaN,
          clicks: Number.POSITIVE_INFINITY,
        }),
      ),
    });
    expect(poisoned.sampleStatus).toBe("insufficient_sample");
    expect(poisoned.totalWeekImpressions).toBe(0);
    expect(poisoned.recommendedVerdict).toBe("hold");

    const videoRollup = computeWeeklyPerformanceRollup({
      now: NOW,
      posts: [
        ...makeBaselinePosts(9, {
          provider: "youtube",
          impressions: 0,
          views: 1_000,
          likes: 20, // 2% ER
        }),
        makePost({
          id: "yt-week-1",
          provider: "youtube",
          impressions: 0,
          views: 1_200,
          likes: 60, // 5% ER
        }),
      ],
    });
    expect(videoRollup.sampleStatus).toBe("sufficient");
    expect(videoRollup.totalWeekImpressions).toBe(1_200);
    expect(videoRollup.reachStandouts[0]).toMatchObject({
      postId: "yt-week-1",
      impressions: 1_200,
      engagements: 60,
    });
    expect(videoRollup.reachStandouts[0]?.engagementRate).toBeCloseTo(0.05, 6);
  });

  it("P2 #3: requires >= 1 current-week post for segment and high_er_zero_clicks signals", () => {
    const baseline: WeeklyMetricPostInput[] = [
      ...makeBaselinePosts(6, {
        impressions: 200,
        likes: 4, // 2% ER
        pillar: "Active",
        format: "post",
      }),
      // Retired pillar with 5 high-ER zero-click posts strictly in prior 28d, 0 in review week.
      ...Array.from({ length: 5 }, (_, i) =>
        makePost({
          id: `retired-${i + 1}`,
          publishedAt: new Date(
            new Date("2026-11-01T10:00:00Z").getTime() + i * 86_400_000,
          ),
          scheduledAt: new Date(
            new Date("2026-11-01T10:00:00Z").getTime() + i * 86_400_000,
          ),
          impressions: 200,
          likes: 16, // 8% ER (4x median)
          clicks: 0,
          pillar: "RetiredPillar",
          format: "retired_format",
        }),
      ),
    ];
    const weekly = [
      makePost({
        id: "active-w1",
        impressions: 300,
        likes: 6,
        pillar: "Active",
        format: "post",
      }),
      makePost({
        id: "active-w2",
        impressions: 300,
        likes: 6,
        pillar: "Active",
        format: "post",
      }),
    ];

    const rollup = computeWeeklyPerformanceRollup({
      now: NOW,
      posts: [...baseline, ...weekly],
    });
    expect(rollup.sampleStatus).toBe("sufficient");
    expect(
      rollup.signals.some(
        (signal) =>
          signal.segment === "RetiredPillar" ||
          signal.segment === "retired_format" ||
          signal.code === "high_er_zero_clicks",
      ),
    ).toBe(false);
  });

  it("P2 #4: skips owner-reverted weekly reports in prior experiment grading and monthly ledger", () => {
    const reports: CmoUpdateRecord[] = [
      makeWeeklyReport({
        id: "weekly-reverted",
        at: "2026-11-20T09:00:00Z",
        verdict: "test",
        revertedAt: "2026-11-20T12:00:00Z",
        experiment: {
          priorOutcome: "none",
          hypothesis: "Reverted hypothesis that should be skipped.",
          change: "Reverted change.",
          successMetric: "Reverted metric.",
        },
      }),
      makeWeeklyReport({
        id: "weekly-active",
        at: "2026-11-13T09:00:00Z",
        verdict: "test",
        experiment: {
          priorOutcome: "won",
          hypothesis: "Active kept hypothesis.",
          change: "Active kept change.",
          successMetric: "Active metric.",
        },
      }),
    ];

    const prior = extractPriorWeeklyExperiment(reports);
    expect(prior?.reportId).toBe("weekly-active");

    const ledger = extractWeeklyExperimentLedger(reports);
    expect(ledger.map((entry) => entry.reportId)).toEqual(["weekly-active"]);
  });
});
