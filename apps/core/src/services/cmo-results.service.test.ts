import { describe, expect, it } from "vitest";

import {
  computeCmoResults,
  parseFollowerShorthand,
} from "./cmo-results.service";

const stats = (
  metrics: Record<string, number | null>,
  error: string | null = null,
) => ({
  fetchedAt: "2026-11-20T10:00:00.000Z",
  refreshAttemptedAt: "2026-11-20T10:00:00.000Z",
  error,
  metrics: {
    impressions: null,
    views: null,
    likes: null,
    comments: null,
    shares: null,
    saves: null,
    ...metrics,
  },
});

describe("computeCmoResults", () => {
  it("rolls up 28-day social views, reactions, clicks, network breakdown, top posts, and cached Search Console", () => {
    const result = computeCmoResults({
      posts: [
        {
          id: "post-1",
          provider: "LINKEDIN",
          text: "Fallback body",
          publishedAt: new Date("2026-11-18T09:00:00Z"),
          planning: {
            id: "entry-1",
            title: "How we cut onboarding in half",
            format: "post",
          },
          statistics: stats({
            impressions: 2400,
            likes: 45,
            comments: 12,
            shares: 5,
            clicks: 38,
          }),
        },
        {
          id: "post-2",
          provider: "youtube",
          text: "60-second demo of our shipping tracker\nSecond line",
          publishedAt: new Date("2026-11-19T12:00:00Z"),
          planning: null,
          statistics: stats({
            views: 4100,
            likes: 110,
            comments: 9,
          }),
        },
        {
          id: "post-3",
          provider: "x",
          text: "No stats yet",
          publishedAt: new Date("2026-11-20T08:00:00Z"),
          planning: null,
          statistics: null,
        },
        {
          id: "post-4",
          provider: "linkedin",
          text: "Errored stats should not count as measured",
          publishedAt: new Date("2026-11-17T08:00:00Z"),
          planning: null,
          statistics: stats({ impressions: 999 }, "Provider timeout"),
        },
      ],
      searchConsole: {
        payload: {
          from: "2026-10-23",
          to: "2026-11-20",
          totals: { clicks: 412, impressions: 9850 },
          previousTotals: { clicks: 310, impressions: 7400 },
        },
        observedAt: new Date("2026-11-20T06:00:00Z"),
      },
    });

    expect(result.windowDays).toBe(28);
    expect(result.social).toEqual({
      publishedPosts: 4,
      measuredPosts: 2,
      totalViews: 6500,
      totalReactions: 181,
      totalClicks: 38,
      byNetwork: [
        {
          provider: "youtube",
          publishedPosts: 1,
          measuredPosts: 1,
          views: 4100,
          reactions: 119,
          clicks: null,
        },
        {
          provider: "linkedin",
          publishedPosts: 2,
          measuredPosts: 1,
          views: 2400,
          reactions: 62,
          clicks: 38,
        },
        {
          provider: "x",
          publishedPosts: 1,
          measuredPosts: 0,
          views: null,
          reactions: null,
          clicks: null,
        },
      ],
      topPosts: [
        {
          id: "post-1",
          provider: "linkedin",
          title: "How we cut onboarding in half",
          publishedAt: "2026-11-18T09:00:00.000Z",
          views: 2400,
          reactions: 62,
          clicks: 38,
        },
        {
          id: "post-2",
          provider: "youtube",
          title: "60-second demo of our shipping tracker",
          publishedAt: "2026-11-19T12:00:00.000Z",
          views: 4100,
          reactions: 119,
          clicks: null,
        },
      ],
    });
    expect(result.search).toEqual({
      from: "2026-10-23",
      to: "2026-11-20",
      clicks: 412,
      views: 9850,
      previousClicks: 310,
      previousViews: 7400,
      observedAt: "2026-11-20T06:00:00.000Z",
    });
  });

  it("handles empty posts and null Search Console cleanly", () => {
    const result = computeCmoResults({ posts: [], searchConsole: null });
    expect(result.social).toEqual({
      publishedPosts: 0,
      measuredPosts: 0,
      totalViews: null,
      totalReactions: null,
      totalClicks: null,
      byNetwork: [],
      topPosts: [],
    });
    expect(result.search).toBeNull();
  });

  it("parses Brand Brain follower shorthand and rejects unknown/range strings", () => {
    expect(parseFollowerShorthand("511K")).toBe(511_000);
    expect(parseFollowerShorthand("1.2M")).toBe(1_200_000);
    expect(parseFollowerShorthand("12,400")).toBe(12_400);
    expect(parseFollowerShorthand("~4.5k followers")).toBe(4_500);
    expect(parseFollowerShorthand("2B")).toBe(2_000_000_000);
    expect(parseFollowerShorthand("100-500")).toBeNull();
    expect(parseFollowerShorthand("unknown")).toBeNull();
    expect(parseFollowerShorthand("")).toBeNull();
  });

  it("builds 30d/90d daily series with SocialAccountPost deduplication, snapshot forward-fill, BrandBrain baseline, and beforeAfter", () => {
    const now = new Date("2026-12-14T12:00:00.000Z");
    const cmoStartedAt = new Date("2026-12-01T00:00:00.000Z");

    const result = computeCmoResults({
      days: 30,
      now,
      cmoStartedAt,
      posts: [
        // Already synced into SocialAccountPost (same connectionId + publishedExternalId) -> must NOT double-count!
        {
          id: "sp-1",
          provider: "x",
          text: "Synced post",
          publishedAt: new Date("2026-12-10T10:00:00.000Z"),
          socialConnectionId: "conn-x",
          publishedExternalId: "tx-after-1",
          planning: null,
          statistics: stats({
            impressions: 3000,
            likes: 80,
            comments: 10,
            clicks: 30,
          }),
        },
        // Published SocialPost NOT yet in SocialAccountPost -> must be included!
        {
          id: "sp-2",
          provider: "linkedin",
          text: "Fresh LinkedIn post",
          publishedAt: new Date("2026-12-12T10:00:00.000Z"),
          socialConnectionId: "conn-li",
          publishedExternalId: "li-fresh",
          planning: null,
          statistics: stats({
            impressions: 1200,
            likes: 40,
            comments: 5,
            clicks: 14,
          }),
        },
      ],
      accountPosts: [
        // Pre-CMO post
        {
          connectionId: "conn-x",
          externalId: "tx-before-1",
          provider: "x",
          postKind: "post",
          publishedAt: new Date("2026-11-20T10:00:00.000Z"),
          metrics: {
            impressions: 800,
            views: null,
            likes: 15,
            comments: 5,
            shares: null,
            saves: null,
            clicks: 4,
          },
        },
        // Pre-CMO repost -> excluded!
        {
          connectionId: "conn-x",
          externalId: "tx-repost-1",
          provider: "x",
          postKind: "repost",
          publishedAt: new Date("2026-11-20T11:00:00.000Z"),
          metrics: {
            impressions: 99_999,
            views: null,
            likes: 500,
            comments: null,
            shares: null,
            saves: null,
          },
        },
        // Post-CMO post matching sp-1
        {
          connectionId: "conn-x",
          externalId: "tx-after-1",
          provider: "x",
          postKind: "post",
          publishedAt: new Date("2026-12-10T10:00:00.000Z"),
          metrics: {
            impressions: 3000,
            views: null,
            likes: 80,
            comments: 10,
            shares: null,
            saves: null,
            clicks: 30,
          },
        },
      ],
      connections: [
        { id: "conn-x", provider: "x", statistics: null },
        { id: "conn-li", provider: "linkedin", statistics: null },
      ],
      snapshots: [
        // Real snapshots ONLY on Dec 10 and Dec 12 -> Dec 11 forward-filled, before Dec 10 and after Dec 12 remain null!
        {
          connectionId: "conn-x",
          date: new Date("2026-12-10T00:00:00.000Z"),
          metrics: [{ key: "followers_count", value: 1200 }],
        },
        {
          connectionId: "conn-x",
          date: new Date("2026-12-12T00:00:00.000Z"),
          metrics: [{ key: "followers_count", value: 1260 }],
        },
      ],
      brandBrain: {
        marketingToday: {
          summary: "Occasional X updates",
          channels: [
            {
              name: "X",
              followers: "1.1K",
              basis: "measured",
              formats: [],
              themes: [],
            },
            {
              name: "Instagram",
              followers: "50K",
              basis: "unknown",
              formats: [],
              themes: [],
            },
          ],
        },
      } as unknown as Parameters<typeof computeCmoResults>[0]["brandBrain"],
      brandBrainObservedAt: new Date("2026-11-28T09:00:00.000Z"),
      searchConsole: null,
    });

    expect(result.cmoStartedAt).toBe("2026-12-01T00:00:00.000Z");
    expect(result.series).toHaveLength(30);

    const nov20 = result.series?.find((p) => p.date === "2026-11-20");
    expect(nov20).toEqual({
      date: "2026-11-20",
      posts: 1,
      views: 800,
      reactions: 20,
      clicks: 4,
      followers: null,
    });

    const dec10 = result.series?.find((p) => p.date === "2026-12-10");
    // Must be 1 post / 3000 views (NOT 2 posts / 6000 views!)
    expect(dec10).toEqual({
      date: "2026-12-10",
      posts: 1,
      views: 3000,
      reactions: 90,
      clicks: 30,
      followers: 1200,
    });

    // Forward-filled strictly between Dec 10 and Dec 12
    expect(
      result.series?.find((p) => p.date === "2026-12-09")?.followers,
    ).toBeNull();
    expect(result.series?.find((p) => p.date === "2026-12-11")?.followers).toBe(
      1200,
    );
    expect(result.series?.find((p) => p.date === "2026-12-12")?.followers).toBe(
      1260,
    );
    expect(
      result.series?.find((p) => p.date === "2026-12-13")?.followers,
    ).toBeNull();

    // Baseline seeded from BrandBrain X=1.1K (Instagram ignored because basis="unknown")
    expect(result.followers?.baseline).toEqual({
      total: 1100,
      observedAt: "2026-11-28T09:00:00.000Z",
      basis: "measured",
    });
    expect(result.followers?.current).toBe(1260);
    // byNetwork delta on conn-x is 1260 - 1200 = +60 (since conn-li has no baseline)
    expect(result.followers?.delta).toBe(60);

    // Before vs After computed because both sides have measured posts
    expect(result.beforeAfter).toEqual({
      before: {
        days: 16,
        postsPerWeek: 0.4,
        avgViewsPerPost: 800,
        avgReactionsPerPost: 20,
        clicksPerWeek: 1.8,
      },
      after: {
        days: 14,
        postsPerWeek: 1,
        avgViewsPerPost: 2100,
        avgReactionsPerPost: 68,
        clicksPerWeek: 22,
      },
    });
  });

  it("returns beforeAfter as null when one side has no measured posts", () => {
    const result = computeCmoResults({
      days: 30,
      now: new Date("2026-12-14T12:00:00.000Z"),
      cmoStartedAt: new Date("2026-12-01T00:00:00.000Z"),
      posts: [
        {
          id: "sp-1",
          provider: "x",
          text: "Only after post",
          publishedAt: new Date("2026-12-10T10:00:00.000Z"),
          planning: null,
          statistics: stats({ impressions: 1000, likes: 10 }),
        },
      ],
      searchConsole: null,
    });
    expect(result.beforeAfter).toBeNull();
  });

  it("does not fabricate follower gains when a high-follower channel connects after cmoStartedAt and carries forward staggered daily syncs", () => {
    const now = new Date("2026-12-14T12:00:00.000Z");
    const result = computeCmoResults({
      days: 30,
      now,
      cmoStartedAt: new Date("2026-12-01T00:00:00.000Z"),
      posts: [],
      connections: [
        { id: "conn-x", provider: "x", statistics: null },
        { id: "conn-li", provider: "linkedin", statistics: null },
      ],
      snapshots: [
        // X connected before cmoStartedAt: baseline 1,000 -> current 1,200 (+200).
        {
          connectionId: "conn-x",
          date: new Date("2026-11-28T00:00:00.000Z"),
          metrics: [{ key: "followers_count", value: 1000 }],
        },
        {
          connectionId: "conn-x",
          date: new Date("2026-12-14T00:00:00.000Z"),
          metrics: [{ key: "followers_count", value: 1200 }],
        },
        // LinkedIn connected AFTER cmoStartedAt with 50,000 followers, last synced Dec 13 (+150).
        {
          connectionId: "conn-li",
          date: new Date("2026-12-10T00:00:00.000Z"),
          metrics: [{ key: "followers_count", value: 50_000 }],
        },
        {
          connectionId: "conn-li",
          date: new Date("2026-12-13T00:00:00.000Z"),
          metrics: [{ key: "followers_count", value: 50_150 }],
        },
      ],
      searchConsole: null,
    });

    // Current total includes both channels, but delta must sum per-connection deltas (+200 + +150 = +350),
    // never subtracting X's 1,000 baseline from the 51,350 combined total (+50,350).
    expect(result.followers?.current).toBe(51_350);
    expect(result.followers?.delta).toBe(350);

    // Staggered daily sync: X synced Dec 14 while LinkedIn last synced Dec 13.
    // Dec 14 must carry LinkedIn's Dec 13 count forward instead of dropping to 1,200.
    expect(result.series?.find((p) => p.date === "2026-12-13")?.followers).toBe(
      51_150,
    );
    expect(result.series?.find((p) => p.date === "2026-12-14")?.followers).toBe(
      51_350,
    );
  });
});
