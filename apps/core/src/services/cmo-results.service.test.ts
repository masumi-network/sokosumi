import { describe, expect, it } from "vitest";

import { computeCmoResults } from "./cmo-results.service";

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
});
