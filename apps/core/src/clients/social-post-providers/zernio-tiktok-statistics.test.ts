import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchSocialAccountStatisticsPage } from "@/clients/social-post-providers/account-statistics";
import {
  fetchSocialPostStatistics,
  SocialPostStatisticsUnavailableError,
} from "@/clients/social-post-providers/statistics";
import { zernioRequest } from "@/clients/zernio.client";

vi.mock("@/clients/zernio.client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/zernio.client")>()),
  zernioRequest: vi.fn(),
}));

const connection = {
  provider: "tiktok" as const,
  connectedAccountId: "zernio:alpha",
  executorUserId: "executor",
  externalAccountId: "user",
  externalHandle: "name",
};
const row = {
  postId: "zpost",
  externalPostId: "external",
  platform: "tiktok",
  accountId: "alpha",
  syncStatus: "synced",
  metrics: { views: 7, likes: 1, comments: 0, shares: 2, saves: 0 },
};
const expectedMetrics = {
  views: 7,
  likes: 1,
  comments: 0,
  shares: 2,
  saves: null,
  impressions: null,
};

describe("Zernio TikTok statistics", () => {
  beforeEach(() => {
    vi.mocked(zernioRequest).mockReset();
  });

  it("reads a published post's synced counters for its exact connected account", async () => {
    vi.mocked(zernioRequest).mockResolvedValueOnce({
      data: [{ ...row, accountId: "other", metrics: { views: 99 } }, row],
    });
    await expect(
      fetchSocialPostStatistics({ ...connection, externalId: "zpost" }),
    ).resolves.toEqual(expectedMetrics);
    expect(zernioRequest).toHaveBeenCalledWith("/metrics/posts?postId=zpost", {
      signal: undefined,
    });
  });

  it("reports pending metrics as unavailable", async () => {
    vi.mocked(zernioRequest).mockResolvedValueOnce({
      data: [{ ...row, syncStatus: "pending" }],
    });
    await expect(
      fetchSocialPostStatistics({ ...connection, externalId: "zpost" }),
    ).rejects.toBeInstanceOf(SocialPostStatisticsUnavailableError);
  });

  it("maps follower totals and a history page with the original Zernio post id", async () => {
    vi.mocked(zernioRequest)
      .mockResolvedValueOnce({
        data: [
          {
            accountId: "alpha",
            platform: "tiktok",
            metrics: { followers: 12, following: 3, profileLikes: 40 },
          },
        ],
      })
      .mockResolvedValueOnce({
        pagination: { nextCursor: "next-page", hasMore: true },
        data: [
          {
            ...row,
            publishedAt: "2026-11-18T11:00:00Z",
            post: { content: "Hello", mediaType: "video", mediaItems: [] },
          },
          {
            ...row,
            postId: null,
            externalPostId: "otherpost",
            accountId: "other",
          },
        ],
      });
    const page = await fetchSocialAccountStatisticsPage({
      ...connection,
      cursor: null,
      includeProfile: true,
    });
    expect(page.accountMetrics).toContainEqual({
      key: "follower_count",
      value: 12,
      period: "lifetime",
      unit: "count",
    });
    expect(page.accountMetrics).toContainEqual({
      key: "likes_count",
      value: 40,
      period: "lifetime",
      unit: "count",
    });
    expect(page.posts).toMatchObject([
      {
        externalId: "zpost",
        text: "Hello",
        contentType: "video",
        metrics: expectedMetrics,
      },
    ]);
    expect(page.nextCursor).toMatch(
      /^\d{4}-\d{2}-\d{2}~\d{4}-\d{2}-\d{2}~next-page$/,
    );
    expect(zernioRequest).toHaveBeenCalledWith(
      "/metrics/accounts?accountId=alpha&metrics=followers%2Cfollowing%2CprofileLikes%2CvideoCount",
      { signal: undefined },
    );
  });

  it("continues history in the window its cursor was issued for", async () => {
    vi.mocked(zernioRequest).mockResolvedValueOnce({
      pagination: { nextCursor: null, hasMore: false },
      data: [],
    });
    const page = await fetchSocialAccountStatisticsPage({
      ...connection,
      cursor: "2025-12-09~2026-12-09~next~page~~",
      includeProfile: false,
    });
    expect(page.historyError).toBeNull();
    expect(page.nextCursor).toBeNull();
    expect(zernioRequest).toHaveBeenCalledWith(
      "/metrics/posts?accountId=alpha&fromDate=2025-12-09&toDate=2026-12-09&cursor=next%7Epage%7E%7E&include=post&limit=50",
      { signal: undefined },
    );
  });

  it.each(["bad~date~next", "2025-12-09~2026-12-09~"])(
    "rejects an invalid history cursor %s before provider access",
    async (cursor) => {
      const page = await fetchSocialAccountStatisticsPage({
        ...connection,
        cursor,
        includeProfile: false,
      });
      expect(page.historyError).toMatch(/unavailable/);
      expect(zernioRequest).not.toHaveBeenCalled();
    },
  );

  it("surfaces inaccessible analytics independently of the publishing connection", async () => {
    vi.mocked(zernioRequest).mockRejectedValue(new Error("analytics disabled"));
    const page = await fetchSocialAccountStatisticsPage({
      ...connection,
      cursor: null,
      includeProfile: true,
    });
    expect(page.accountError).toMatch(/unavailable through Zernio/);
    expect(page.historyError).toMatch(/unavailable through Zernio/);
    expect(page.posts).toEqual([]);
  });
});
