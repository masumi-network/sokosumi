import { getSokoBotVersion } from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMO_REPORT_KEY, readCmoReport } from "@/helpers/cmo-report-card";
import type { CmoUpdateRecord } from "@/services/cmo-reports.service";
import {
  connectionFindMany,
  cusoFind,
  messageFindMany,
  postFindMany,
  resetCmoServiceMocks,
  seedStrategy,
  sokoBotFindUnique,
  strategy,
  subscriptionFindFirst,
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
  formatMonthlyExperimentLedger,
  formatWeeklyPerformancePacket,
  median,
  type WeeklyMetricPostInput,
} from "./cmo-weekly-metrics.service";
import { readSkill } from "./soko-bot-runtime/read-skill";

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

  it("extracts Top 3 winners and Bottom 3 underperformers with real IDs, first-line hooks, and no overlap", () => {
    const weekly = [
      makePost({
        id: "p-1",
        impressions: 200,
        likes: 20,
        text: "First hook line 1\nBody text ignored",
      }), // 10%
      makePost({
        id: "p-2",
        impressions: 200,
        likes: 16,
        text: "First hook line 2\nBody text",
      }), // 8%
      makePost({
        id: "p-3",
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
      "p-6",
      "p-5",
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
    expect(small.bottomUnderperformers.map((item) => item.postId)).toEqual([
      "p-4",
    ]);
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

    expect(result.rollup.topWinners[0]).toMatchObject({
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
      subscriptionFindFirst.mockResolvedValue(null);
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
    expect(postFindMany).toHaveBeenCalledTimes(offWeeklyPostCalls + 1);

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
});
