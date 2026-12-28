import type { Prisma } from "@sokosumi/database";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AdCampaignDailySeries } from "@/lib/ads/campaigns";
import type { CmoUpdateRecord } from "@/services/cmo-reports.service";
import { expectCoreLog } from "@/test/core-log";
import {
  buildDailySignalsPacket,
  computeDailyAdAnomalies,
  computeDailyBreakoutWinners,
  type DailyBreakoutPostInput,
  detectDailyAdAnomalies,
  detectDailyBreakoutWinners,
  formatDailySignalsPacket,
} from "./cmo-daily-signals.service";

const NOW = new Date("2026-12-14T12:00:00Z");
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

function hoursAgo(hours: number): Date {
  return new Date(NOW.getTime() - hours * HOUR_MS);
}

function makePost(
  overrides: Partial<DailyBreakoutPostInput> & { id: string },
): DailyBreakoutPostInput {
  return {
    provider: "x",
    publishedAt: hoursAgo(120),
    scheduledAt: null,
    text: "Default post copy\nSecond line",
    title: null,
    pillar: "Product",
    format: "post",
    angle: "teardown",
    source: "cmo_post",
    impressions: 400,
    views: null,
    likes: 8,
    comments: 1,
    shares: 1,
    saves: 0,
    clicks: 4,
    hasStats: true,
    statsError: null,
    ...overrides,
  };
}

function makeDailyReport(
  overrides: Partial<CmoUpdateRecord> = {},
): CmoUpdateRecord {
  return {
    id: "rep-1",
    at: hoursAgo(24).toISOString(),
    turnId: "turn-1",
    kind: "daily",
    headline: "Daily check-in",
    done: [],
    upNext: [],
    changes: [],
    ...overrides,
  };
}

function makeCampaignSeries(
  overrides: Partial<AdCampaignDailySeries> = {},
): AdCampaignDailySeries {
  return {
    campaignId: "camp-1",
    campaignName: "Search Brand",
    status: "ACTIVE",
    dailyBudget: 25,
    days: [
      {
        date: "2026-12-07",
        spend: 20,
        impressions: 400,
        clicks: 20,
        conversions: 1,
      },
      {
        date: "2026-12-08",
        spend: 20,
        impressions: 400,
        clicks: 20,
        conversions: 1,
      },
      {
        date: "2026-12-09",
        spend: 20,
        impressions: 400,
        clicks: 20,
        conversions: 1,
      },
      {
        date: "2026-12-10",
        spend: 20,
        impressions: 400,
        clicks: 20,
        conversions: 1,
      },
      {
        date: "2026-12-13",
        spend: 22,
        impressions: 420,
        clicks: 20,
        conversions: 1,
      },
    ],
    ...overrides,
  };
}

describe("computeDailyBreakoutWinners", () => {
  it("detects clicks, engagement, and reach breakouts (>=3x median) in the 24h-72h window and caps at top 2", () => {
    const baselineX = Array.from({ length: 6 }, (_, i) =>
      makePost({
        id: `x-base-${i}`,
        provider: "x",
        publishedAt: hoursAgo(120 + i * 24),
        clicks: 5,
        likes: 8,
        comments: 1,
        shares: 1,
        impressions: 300,
      }),
    );
    const baselineLi = Array.from({ length: 6 }, (_, i) =>
      makePost({
        id: `li-base-${i}`,
        provider: "linkedin",
        publishedAt: hoursAgo(120 + i * 24),
        clicks: null,
        likes: 8,
        comments: 2,
        shares: 0,
        impressions: 500,
      }),
    );
    const baselineIg = Array.from({ length: 6 }, (_, i) =>
      makePost({
        id: `ig-base-${i}`,
        provider: "instagram",
        publishedAt: hoursAgo(120 + i * 24),
        clicks: null,
        likes: 4,
        comments: 0,
        shares: 0,
        impressions: 400,
      }),
    );

    const clicksWinner = makePost({
      id: "x-win-clicks",
      provider: "x",
      publishedAt: hoursAgo(36),
      title: "Why flat pricing beats tiers",
      text: "Flat pricing cut our checkout drop-off in half.",
      clicks: 19, // 3.8x median 5 (>=15, median >=3)
      likes: 12,
      impressions: 700,
      pillar: "Pricing",
      format: "post",
      angle: "receipt",
    });
    const engWinner = makePost({
      id: "li-win-eng",
      provider: "linkedin",
      publishedAt: hoursAgo(48),
      text: "We rebuilt onboarding around one question.",
      clicks: null,
      likes: 28,
      comments: 6,
      shares: 4, // 38 engagements = 3.8x median 10 (>=25, median >=5)
      impressions: 900,
      pillar: "Onboarding",
      format: "image",
      angle: "teardown",
    });
    const reachWinner = makePost({
      id: "ig-win-reach",
      provider: "instagram",
      publishedAt: hoursAgo(60),
      text: "Behind the scenes of a 30-second reel.",
      clicks: null,
      likes: 10,
      impressions: 1_800, // 4.5x median 400 (>=1000, median >=200)
    });

    const winners = computeDailyBreakoutWinners({
      now: NOW,
      posts: [
        ...baselineX,
        ...baselineLi,
        ...baselineIg,
        clicksWinner,
        engWinner,
        reachWinner,
      ],
    });

    // Clicks > Engagements > Reach priority, capped at 2.
    expect(winners).toHaveLength(2);
    expect(winners[0]).toMatchObject({
      postId: "x-win-clicks",
      provider: "x",
      metric: "clicks",
      value: 19,
      channelMedian: 5,
      ratio: 3.8,
      title: "Why flat pricing beats tiers",
      pillar: "Pricing",
      format: "post",
      angle: "receipt",
    });
    expect(winners[0]?.metricSummary).toBe(
      "3.8x median clicks (19 vs 5 median)",
    );
    expect(winners[1]).toMatchObject({
      postId: "li-win-eng",
      provider: "linkedin",
      metric: "engagements",
      value: 38,
      channelMedian: 10,
      ratio: 3.8,
    });
  });

  it("enforces the 24h-72h candidate window, >=5 baseline posts, minimum floors, and recent-report dedupe", () => {
    const base = Array.from({ length: 5 }, (_, i) =>
      makePost({
        id: `base-${i}`,
        publishedAt: hoursAgo(120 + i * 24),
        clicks: 5,
        likes: 8,
        comments: 1,
        shares: 1,
        impressions: 300,
      }),
    );

    const tooFresh = makePost({
      id: "too-fresh",
      publishedAt: hoursAgo(12),
      clicks: 50,
    });
    const tooOld = makePost({
      id: "too-old",
      publishedAt: hoursAgo(80),
      clicks: 50,
    });
    const alreadyMentioned = makePost({
      id: "already-reported",
      publishedAt: hoursAgo(40),
      clicks: 50,
    });
    const belowFloor = makePost({
      id: "below-floor",
      publishedAt: hoursAgo(40),
      clicks: 14, // below 15 floor
      likes: 20, // total 22 below 25 floor
      impressions: 950, // below 1000 floor
    });

    const winners = computeDailyBreakoutWinners({
      now: NOW,
      posts: [...base, tooFresh, tooOld, alreadyMentioned, belowFloor],
      recentlyMentionedPostIds: new Set(["already-reported"]),
    });
    expect(winners).toEqual([]);

    // Fewer than 5 measured posts on a channel never fires.
    const smallChannel = computeDailyBreakoutWinners({
      now: NOW,
      posts: [
        ...base.slice(0, 3),
        makePost({ id: "small-win", publishedAt: hoursAgo(40), clicks: 50 }),
      ],
    });
    expect(smallChannel).toEqual([]);
  });

  it("detects views-based reach breakouts when impressions is null or 0", () => {
    const base = Array.from({ length: 5 }, (_, i) =>
      makePost({
        id: `yt-base-${i}`,
        provider: "youtube",
        publishedAt: hoursAgo(120 + i * 24),
        clicks: null,
        likes: 3,
        comments: 0,
        shares: 0,
        impressions: 0,
        views: 300,
      }),
    );
    const winner = makePost({
      id: "yt-win",
      provider: "youtube",
      publishedAt: hoursAgo(36),
      text: "60-second teardown of hidden API fees",
      clicks: null,
      likes: 10,
      comments: 1,
      shares: 0,
      impressions: 0,
      views: 1_200,
    });
    const winners = computeDailyBreakoutWinners({
      now: NOW,
      posts: [...base, winner],
    });
    expect(winners).toHaveLength(1);
    expect(winners[0]).toMatchObject({
      postId: "yt-win",
      metric: "reach",
      value: 1_200,
      channelMedian: 300,
      ratio: 4,
    });
  });
});

describe("detectDailyBreakoutWinners (DB + SocialAccountPost fallback + report dedupe)", () => {
  it("falls back to SocialAccountPost when a channel has <5 CMO posts and deduplicates against last 3d daily reports", async () => {
    const db = {
      socialPost: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: "cmo-1",
            provider: "x",
            publishedAt: hoursAgo(36),
            scheduledAt: null,
            publishedExternalId: "ext-cmo-1",
            text: "Breakout CMO post on pricing transparency",
            statistics: {
              metrics: {
                views: null,
                impressions: 2_500,
                likes: 40,
                comments: 8,
                shares: 4,
                saves: 0,
                clicks: 24,
              },
              fetchedAt: NOW.toISOString(),
              refreshAttemptedAt: null,
              error: null,
            },
            planning: {
              id: "cal-1",
              title: "Pricing transparency",
              pillar: "Trust",
              format: "post",
              angle: "receipt",
            },
          },
        ]),
      },
      projectSocialConnection: {
        findMany: vi.fn().mockResolvedValue([{ id: "conn-x", provider: "x" }]),
      },
      socialAccountPost: {
        findMany: vi.fn().mockResolvedValue([
          // Duplicate of CMO post: must be skipped so it is not double-counted.
          {
            id: "acc-dup",
            connectionId: "conn-x",
            externalId: "ext-cmo-1",
            text: "Breakout CMO post on pricing transparency",
            contentType: "text",
            publishedAt: hoursAgo(36),
            metrics: {
              views: null,
              impressions: 2_500,
              likes: 40,
              comments: 8,
              shares: 4,
              saves: 0,
              clicks: 24,
            },
            fetchedAt: NOW,
          },
          ...Array.from({ length: 5 }, (_, i) => ({
            id: `acc-${i}`,
            connectionId: "conn-x",
            externalId: `ext-acc-${i}`,
            text: `Historical post ${i}`,
            contentType: "text",
            publishedAt: new Date(NOW.getTime() - (i + 5) * DAY_MS),
            metrics: {
              views: null,
              impressions: 300,
              likes: 5,
              comments: 1,
              shares: 0,
              saves: 0,
              clicks: 5,
            },
            fetchedAt: NOW,
          })),
        ]),
      },
    } as unknown as Prisma.TransactionClient;

    const freshWinners = await detectDailyBreakoutWinners(
      {
        projectId: "proj-1",
        now: NOW,
        reports: [
          // Older than 3 days -> should NOT dedupe.
          makeDailyReport({
            at: new Date(NOW.getTime() - 4 * DAY_MS).toISOString(),
            changes: ["Queued follow-up for cmo-1"],
          }),
        ],
      },
      db,
    );
    expect(freshWinners).toHaveLength(1);
    expect(freshWinners[0]).toMatchObject({
      postId: "cmo-1",
      provider: "x",
      metric: "clicks",
      value: 24,
      channelMedian: 5,
      ratio: 4.8,
      title: "Pricing transparency",
      pillar: "Trust",
    });

    // Mentioned in a daily report within the last 3 days by plain-English title/hook (no UUID) -> deduplicated.
    const dedupedByPlainText = await detectDailyBreakoutWinners(
      {
        projectId: "proj-1",
        now: NOW,
        reports: [
          makeDailyReport({
            at: hoursAgo(20).toISOString(),
            done: [
              'Spotlit our "Pricing transparency" breakout on X (24 clicks vs 5 median).',
            ],
          }),
        ],
      },
      db,
    );
    expect(dedupedByPlainText).toEqual([]);

    // Same-day alsoOn sibling with identical title and a later skipped entry must NOT suppress the breakout winner.
    const notSuppressedBySiblingOrSkipped = await detectDailyBreakoutWinners(
      {
        projectId: "proj-1",
        now: NOW,
        strategy: {
          calendar: [
            {
              id: "cal-1",
              socialPostId: "cmo-1",
              date: "2026-12-12",
              channel: "x",
              title: "Pricing transparency",
              format: "post",
              status: "published",
            },
            {
              id: "cal-alsoon-sibling",
              socialPostId: "cmo-sibling-ig",
              date: "2026-12-12",
              channel: "instagram",
              title: "Pricing transparency",
              brief: "Breakout CMO post on pricing transparency",
              format: "reel",
              status: "published",
            },
            {
              id: "cal-skipped-followup",
              date: "2026-12-14",
              channel: "x",
              title: "Pricing transparency follow-up",
              why: "Follow-up on Pricing transparency",
              format: "post",
              status: "skipped",
            },
          ],
        } as never,
      },
      db,
    );
    expect(notSuppressedBySiblingOrSkipped).toHaveLength(1);
    expect(notSuppressedBySiblingOrSkipped[0]?.postId).toBe("cmo-1");

    // Followed up in strategy.calendar on a later day -> deduplicated without raw UUIDs.
    const dedupedByCalendar = await detectDailyBreakoutWinners(
      {
        projectId: "proj-1",
        now: NOW,
        strategy: {
          calendar: [
            {
              id: "cal-1",
              socialPostId: "cmo-1",
              date: "2026-12-12",
              channel: "x",
              title: "Pricing transparency",
              format: "post",
              status: "published",
            },
            {
              id: "cal-followup",
              date: "2026-12-14",
              channel: "x",
              title: "Pricing transparency follow-up: billing examples",
              why: "Follow-up on breakout post: Pricing transparency",
              format: "post",
              status: "idea",
            },
          ],
        } as never,
      },
      db,
    );
    expect(dedupedByCalendar).toEqual([]);
  });

  it("excludes immature (<24h) posts from the 35-day baseline median and lets SocialAccountPost fallback run when <5 mature measured CMO posts exist", async () => {
    // 5 mature baseline posts with clicks=10 -> median=10, so candidate with clicks=20 is only 2.0x (NOT >=3x).
    // Add 6 fresh (<24h) posts with clicks=1: if they leaked into the baseline, median would drop to 1 -> false breakout!
    const matureBaseline = Array.from({ length: 5 }, (_, i) =>
      makePost({
        id: `mature-${i}`,
        publishedAt: new Date(NOW.getTime() - (i + 5) * DAY_MS),
        clicks: 10,
      }),
    );
    const immatureFresh = Array.from({ length: 6 }, (_, i) =>
      makePost({
        id: `fresh-${i}`,
        publishedAt: hoursAgo(i + 1),
        clicks: 1,
      }),
    );
    const candidate = makePost({
      id: "cand-2x",
      publishedAt: hoursAgo(36),
      clicks: 20,
    });
    expect(
      computeDailyBreakoutWinners({
        now: NOW,
        posts: [...matureBaseline, ...immatureFresh, candidate],
      }),
    ).toEqual([]);

    // 5 unmeasured CMO rows should NOT block SocialAccountPost fallback.
    const accountFindMany = vi.fn().mockResolvedValue(
      Array.from({ length: 5 }, (_, i) => ({
        id: `acc-${i}`,
        connectionId: "conn-x",
        externalId: `ext-acc-${i}`,
        text: `Historical account post ${i}`,
        contentType: "text",
        publishedAt: new Date(NOW.getTime() - (i + 5) * DAY_MS),
        metrics: {
          views: null,
          impressions: 300,
          likes: 5,
          comments: 1,
          shares: 0,
          saves: 0,
          clicks: 5,
        },
        fetchedAt: NOW,
      })),
    );
    const db = {
      socialPost: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: "cmo-winner",
            provider: "x",
            publishedAt: hoursAgo(36),
            scheduledAt: hoursAgo(36),
            publishedExternalId: "ext-winner",
            text: "Measured breakout post with transparent SLA guarantees",
            statistics: {
              fetchedAt: NOW.toISOString(),
              refreshAttemptedAt: null,
              error: null,
              metrics: {
                views: null,
                impressions: 2_000,
                likes: 30,
                comments: 4,
                shares: 2,
                saves: 0,
                clicks: 25,
              },
            },
            planning: { title: "Transparent SLA guarantees" },
          },
          ...Array.from({ length: 5 }, (_, i) => ({
            id: `cmo-unmeasured-${i}`,
            provider: "x",
            publishedAt: new Date(NOW.getTime() - (i + 4) * DAY_MS),
            scheduledAt: null,
            publishedExternalId: `ext-u-${i}`,
            text: `Unmeasured post ${i}`,
            statistics: null,
            planning: null,
          })),
        ]),
      },
      projectSocialConnection: {
        findMany: vi.fn().mockResolvedValue([{ id: "conn-x", provider: "x" }]),
      },
      socialAccountPost: { findMany: accountFindMany },
    } as unknown as Prisma.TransactionClient;

    const winners = await detectDailyBreakoutWinners(
      { projectId: "proj-1", now: NOW },
      db,
    );
    expect(accountFindMany).toHaveBeenCalledTimes(1);
    expect(winners).toHaveLength(1);
    expect(winners[0]?.postId).toBe("cmo-winner");
  });
});

describe("computeDailyAdAnomalies", () => {
  it("detects spend spike (budget & prior 7d avg), CPC spike, zero-click burn, and zero-conversion burn", () => {
    const budgetSpikeCampaign = makeCampaignSeries({
      campaignId: "c-budget",
      campaignName: "Budget Spike",
      dailyBudget: 20,
      days: [
        ...makeCampaignSeries().days.slice(0, 4),
        {
          date: "2026-12-13",
          spend: 32, // 1.6x budget 20
          impressions: 600,
          clicks: 25,
          conversions: 2,
        },
      ],
    });
    const cpcSpikeCampaign = makeCampaignSeries({
      campaignId: "c-cpc",
      campaignName: "CPC Spike",
      dailyBudget: 50,
      days: [
        ...makeCampaignSeries().days.slice(0, 4), // prior CPC = 1.00, 80 clicks
        {
          date: "2026-12-13",
          spend: 24, // >=15
          impressions: 500,
          clicks: 10, // >=5, CPC = 2.40 >= 2.0x prior 1.00
          conversions: 1,
        },
      ],
    });
    const zeroClickCampaign = makeCampaignSeries({
      campaignId: "c-zero-click",
      campaignName: "Zero Click Burn",
      dailyBudget: 100,
      days: [
        ...makeCampaignSeries().days.slice(0, 4),
        {
          date: "2026-12-13",
          spend: 35, // >=30 with 0 clicks
          impressions: 400,
          clicks: 0,
          conversions: 0,
        },
      ],
    });
    const zeroConvCampaign = makeCampaignSeries({
      campaignId: "c-zero-conv",
      campaignName: "Zero Conv Burn",
      dailyBudget: 100,
      days: [
        ...makeCampaignSeries().days.slice(0, 4), // prior conversions = 4 (>=3)
        {
          date: "2026-12-13",
          spend: 55, // >=50 with 0 conversions
          impressions: 900,
          clicks: 50,
          conversions: 0,
        },
      ],
    });
    const pausedCampaign = makeCampaignSeries({
      campaignId: "c-paused",
      campaignName: "Paused",
      status: "PAUSED",
      dailyBudget: 10,
      days: [
        ...makeCampaignSeries().days.slice(0, 4),
        {
          date: "2026-12-13",
          spend: 90,
          impressions: 100,
          clicks: 0,
          conversions: 0,
        },
      ],
    });
    const tooFewPriorDays = makeCampaignSeries({
      campaignId: "c-new",
      campaignName: "New Campaign",
      dailyBudget: 10,
      days: [
        {
          date: "2026-12-11",
          spend: 10,
          impressions: 100,
          clicks: 5,
          conversions: 0,
        },
        {
          date: "2026-12-12",
          spend: 10,
          impressions: 100,
          clicks: 5,
          conversions: 0,
        },
        {
          date: "2026-12-13",
          spend: 45,
          impressions: 500,
          clicks: 0,
          conversions: 0,
        },
      ],
    });

    const alerts = computeDailyAdAnomalies({
      provider: "google_ads",
      accountId: "acc-1",
      accountName: "Main Google Ads",
      currency: "EUR",
      campaigns: [
        budgetSpikeCampaign,
        cpcSpikeCampaign,
        zeroClickCampaign,
        zeroConvCampaign,
        pausedCampaign,
        tooFewPriorDays,
      ],
      now: NOW,
    });

    const byKey = new Map(alerts.map((a) => [`${a.campaignId}:${a.kind}`, a]));
    expect(byKey.has("c-budget:spend_spike")).toBe(true);
    expect(byKey.has("c-cpc:cpc_spike")).toBe(true);
    expect(byKey.has("c-zero-click:zero_click_burn")).toBe(true);
    expect(byKey.has("c-zero-conv:zero_conversion_burn")).toBe(true);
    expect(alerts.some((a) => a.campaignId === "c-paused")).toBe(false);
    expect(alerts.some((a) => a.campaignId === "c-new")).toBe(false);
  });

  it("returns empty when campaign spend and CPC stay within normal range", () => {
    const alerts = computeDailyAdAnomalies({
      provider: "meta_ads",
      accountId: "acc-meta",
      accountName: "Meta Main",
      currency: "USD",
      campaigns: [makeCampaignSeries()],
      now: NOW,
    });
    expect(alerts).toEqual([]);
  });

  it("ignores sub-cent budgets that round to 0 (no Infinityx) and skips non-finite spend", () => {
    const subCentBudget = makeCampaignSeries({
      campaignId: "c-subcent",
      campaignName: "Subcent Budget",
      dailyBudget: 0.001,
      days: [
        ...makeCampaignSeries().days.slice(0, 4),
        {
          date: "2026-12-13",
          spend: 12, // below 2x prior7dAvgSpend (20) and below $20 min -> must NOT trigger budget spike via 0 budget
          impressions: 200,
          clicks: 12,
          conversions: 1,
        },
      ],
    });
    const nanSpend = makeCampaignSeries({
      campaignId: "c-nan",
      campaignName: "Bad Spend",
      dailyBudget: 20,
      days: [
        ...makeCampaignSeries().days.slice(0, 4),
        {
          date: "2026-12-13",
          spend: Number.NaN,
          impressions: 200,
          clicks: 0,
          conversions: 0,
        },
      ],
    });
    const alerts = computeDailyAdAnomalies({
      provider: "google_ads",
      accountId: "acc-1",
      accountName: "Main Google Ads",
      currency: "USD",
      campaigns: [subCentBudget, nanSpend],
      now: NOW,
    });
    expect(alerts).toEqual([]);
  });
});

describe("detectDailyAdAnomalies (zero-cost gate & fail-open)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns [] immediately with zero external API calls when no active ad accounts exist", async () => {
    const fetchGoogle = vi.fn();
    const fetchMeta = vi.fn();
    const db = {
      cmoManagedAds: { findUnique: vi.fn().mockResolvedValue(null) },
      projectAdAccount: {
        findMany: vi.fn().mockResolvedValue([]),
      },
    } as unknown as Prisma.TransactionClient;

    const alerts = await detectDailyAdAnomalies(
      { projectId: "proj-1", now: NOW, fetchGoogle, fetchMeta },
      db,
    );
    expect(alerts).toEqual([]);
    expect(fetchGoogle).not.toHaveBeenCalled();
    expect(fetchMeta).not.toHaveBeenCalled();
  });

  it("fails open when one ad provider throws while keeping alerts from healthy accounts", async () => {
    expectCoreLog("warn", "Could not read daily ad metrics for anomaly check");
    const fetchGoogle = vi.fn().mockRejectedValue(new Error("Zernio timeout"));
    const fetchMeta = vi.fn().mockResolvedValue([
      makeCampaignSeries({
        campaignId: "meta-1",
        campaignName: "Retargeting",
        dailyBudget: 20,
        days: [
          ...makeCampaignSeries().days.slice(0, 4),
          {
            date: "2026-12-13",
            spend: 45,
            impressions: 800,
            clicks: 0,
            conversions: 0,
          },
        ],
      }),
    ]);
    const db = {
      cmoManagedAds: {
        findUnique: vi.fn().mockResolvedValue({
          id: "managed",
          platformAdAccountId: "999",
          currency: "USD",
          status: "ready",
        }),
      },
      projectAdAccount: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: "ad-g",
            provider: "google_ads",
            externalAccountId: "111",
            name: "Google",
            currency: "USD",
            connection: { composioConnectedAccountId: "ca_g" },
          },
          {
            id: "ad-m",
            provider: "meta_ads",
            externalAccountId: "act_1",
            name: "Meta",
            currency: "USD",
            connection: { composioConnectedAccountId: "ca_m" },
          },
        ]),
      },
    } as unknown as Prisma.TransactionClient;

    const alerts = await detectDailyAdAnomalies(
      { projectId: "proj-1", now: NOW, fetchGoogle, fetchMeta },
      db,
    );
    expect(fetchGoogle).toHaveBeenCalledExactlyOnceWith("999");
    expect(fetchMeta).toHaveBeenCalledTimes(1);
    expect(alerts.length).toBeGreaterThanOrEqual(1);
    expect(alerts.some((a) => a.provider === "meta_ads")).toBe(true);
    expect(alerts.some((a) => a.kind === "zero_click_burn")).toBe(true);
  });
});

describe("formatDailySignalsPacket & buildDailySignalsPacket", () => {
  it("returns null when both winners and adAlerts are empty (zero extra prompt tokens)", async () => {
    expect(formatDailySignalsPacket([], [])).toBeNull();

    const db = {
      cmoManagedAds: { findUnique: vi.fn().mockResolvedValue(null) },
      socialPost: { findMany: vi.fn().mockResolvedValue([]) },
      projectSocialConnection: { findMany: vi.fn().mockResolvedValue([]) },
      projectAdAccount: { findMany: vi.fn().mockResolvedValue([]) },
    } as unknown as Prisma.TransactionClient;

    const packet = await buildDailySignalsPacket(
      { projectId: "proj-1", now: NOW },
      db,
    );
    expect(packet.markdown).toBeNull();
    expect(packet.winners).toEqual([]);
    expect(packet.adAlerts).toEqual([]);
  });

  it("formats tight untainted Markdown sections with exact numbers and no em dashes or sparkles", () => {
    const markdown = formatDailySignalsPacket(
      [
        {
          postId: "post-42",
          provider: "x",
          title: "Flat pricing",
          hook: "Flat pricing doubled checkout completion.",
          metric: "clicks",
          value: 38,
          channelMedian: 10,
          ratio: 3.8,
          metricSummary: "3.8x median clicks (38 vs 10 median)",
          pillar: "Pricing",
          format: "post",
          angle: "receipt",
          publishedAt: hoursAgo(36).toISOString(),
          source: "cmo_post",
        },
      ],
      [
        {
          provider: "google_ads",
          accountId: "ad-1",
          accountName: "Main Google",
          currency: "EUR",
          campaignId: "camp-1",
          campaignName: "Search Non-Brand",
          date: "2026-12-13",
          kind: "spend_spike",
          summary:
            "EUR 62.00 spent yesterday (2.5x daily budget (EUR 25.00); 3.1x prior 7d avg (EUR 20.00/day over 7 active days))",
          yesterdaySpend: 62,
          yesterdayClicks: 20,
          yesterdayConversions: 1,
          yesterdayCpc: 3.1,
          dailyBudget: 25,
          prior7dAvgSpend: 20,
          prior7dClicks: 140,
          prior7dConversions: 7,
          prior7dCpc: 1.0,
          priorActiveDays: 7,
        },
      ],
    );

    expect(markdown).not.toBeNull();
    expect(markdown).toContain("## 24h-72h Breakout Winners");
    expect(markdown).not.toContain("postId=");
    expect(markdown).toContain("3.8x median clicks (38 vs 10 median)");
    expect(markdown).toContain("## Ad-Spend & CPC Alerts");
    expect(markdown).toContain(
      "NEVER mutate, pause, or edit live ad campaigns",
    );
    expect(markdown).toContain("Results -> Ads");
    expect(markdown).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
  });

  it("sheds trailing alerts and secondary winners structurally so section Rule footers stay intact within budget", () => {
    const winners = Array.from({ length: 2 }, (_, i) => ({
      postId: `winner-${i}`,
      provider: "linkedin",
      title: `Breakout Title ${i} ${"word ".repeat(14)}`.trim(),
      hook: `Breakout Hook ${i} ${"detail ".repeat(14)}`.trim(),
      metric: "clicks" as const,
      value: 50 - i * 10,
      channelMedian: 10,
      ratio: 5 - i,
      metricSummary: `${(5 - i).toFixed(1)}x median clicks (${50 - i * 10} vs 10 median)`,
      pillar: "Product Proof",
      format: "post",
      angle: "receipt",
      publishedAt: hoursAgo(36).toISOString(),
      source: "cmo_post" as const,
    }));
    const alerts = Array.from({ length: 6 }, (_, i) => ({
      provider: "google_ads" as const,
      accountId: `ad-${i}`,
      accountName: `Primary Performance Account ${i} Enterprise Region`,
      currency: "EUR",
      campaignId: `camp-${i}`,
      campaignName: `Non-Brand High Intent Search Campaign ${i} Core Funnel`,
      date: "2026-12-13",
      kind: "spend_spike" as const,
      summary: `EUR ${(120 - i * 10).toFixed(2)} spent yesterday (3.0x daily budget (EUR 40.00); 2.8x prior 7d avg (EUR 42.00/day over 7 active days))`,
      yesterdaySpend: 120 - i * 10,
      yesterdayClicks: 25,
      yesterdayConversions: 1,
      yesterdayCpc: 4.8,
      dailyBudget: 40,
      prior7dAvgSpend: 42,
      prior7dClicks: 140,
      prior7dConversions: 7,
      prior7dCpc: 1.8,
      priorActiveDays: 7,
    }));

    const markdown = formatDailySignalsPacket(winners, alerts);
    expect(markdown).not.toBeNull();
    expect(markdown!.length).toBeLessThanOrEqual(2_400);
    expect(markdown).toContain("## 24h-72h Breakout Winners");
    expect(markdown).toContain(
      'Rule: Queue at most 1 follow-up / angle-expansion post via save_strategy (part: "pieces")',
    );
    expect(markdown).toContain("## Ad-Spend & CPC Alerts");
    expect(markdown).toContain(
      'Rule: NEVER mutate, pause, or edit live ad campaigns. Report these exact numbers in report_update (kind: "daily") and alert the owner clearly to review or pause in Results -> Ads.',
    );
    expect(markdown!.endsWith("...")).toBe(false);
  });
});
