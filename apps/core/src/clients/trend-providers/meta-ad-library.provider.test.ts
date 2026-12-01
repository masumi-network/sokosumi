import { describe, expect, it, vi } from "vitest";

import {
  MetaAdLibraryError,
  MetaAdLibraryNotConfiguredError,
} from "@/clients/meta-ad-library.client";

import { MetaAdLibraryTrendProvider } from "./meta-ad-library.provider.js";

describe("MetaAdLibraryTrendProvider", () => {
  it("normalizes active and stopped ads with adActiveDays, adEuReach, and Ad Library URLs", async () => {
    const nowMs = Date.UTC(2026, 3, 15, 12, 0, 0);
    const searchAds = vi.fn(async () => [
      {
        id: "ad-active-1",
        pageId: "998877",
        pageName: "Northstar Labs",
        startedAt: "2026-04-01T12:00:00Z",
        stoppedAt: null,
        body: "Ship creative tests faster",
        title: "Try Northstar",
        platforms: ["facebook", "instagram"],
        euReach: 42000,
      },
      {
        id: "ad-stopped-2",
        pageId: "998877",
        pageName: "Northstar Labs",
        startedAt: "2026-03-01T12:00:00Z",
        stoppedAt: "2026-03-10T12:00:00Z",
        body: "Limited launch offer",
        title: null,
        platforms: ["instagram"],
        euReach: null,
      },
    ]);

    const provider = new MetaAdLibraryTrendProvider({
      deps: { isConfigured: () => true, searchAds },
      now: () => nowMs,
    });

    const result = await provider.fetchAccountPosts({
      platform: "meta_ads",
      handle: "https://www.facebook.com/NorthstarLabs/",
      displayName: "Northstar Labs",
    });

    expect(searchAds).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Northstar Labs",
        facebookHandle: "northstarlabs",
      }),
    );
    expect(result.provider).toBe("meta_ad_library");
    expect(result.providerUnitsUsed).toBe(1);
    expect(result.account).toEqual({
      canonicalHandle: "northstarlabs",
      externalAccountId: "998877",
      displayName: "Northstar Labs",
      profileUrl:
        "https://www.facebook.com/ads/library/?active_status=all&ad_type=all&country=ALL&view_all_page_id=998877",
      followerCount: null,
    });

    expect(result.posts).toHaveLength(2);
    expect(result.posts[0]).toMatchObject({
      externalPostId: "ad-active-1",
      postUrl: "https://www.facebook.com/ads/library/?id=ad-active-1",
      format: "ad",
      caption: "Try Northstar\n\nShip creative tests faster",
      adActiveDays: 15,
      adEuReach: 42000,
      views: null,
      likes: null,
    });
    expect(result.posts[1]).toMatchObject({
      externalPostId: "ad-stopped-2",
      postUrl: "https://www.facebook.com/ads/library/?id=ad-stopped-2",
      format: "ad",
      caption: "Limited launch offer",
      adActiveDays: 10,
      adEuReach: null,
    });
  });

  it("maps MetaAdLibraryError and MetaAdLibraryNotConfiguredError to TrendProviderError", async () => {
    const rateLimited = new MetaAdLibraryTrendProvider({
      deps: {
        isConfigured: () => true,
        searchAds: vi.fn(async () => {
          throw new MetaAdLibraryError(429);
        }),
      },
    });
    await expect(
      rateLimited.fetchAccountPosts({
        platform: "meta_ads",
        handle: "northstarlabs",
      }),
    ).rejects.toMatchObject({
      provider: "meta_ad_library",
      code: "rate_limited",
      status: 429,
      retryable: true,
      providerFailure: true,
    });

    const missing = new MetaAdLibraryTrendProvider({
      deps: {
        isConfigured: () => true,
        searchAds: vi.fn(async () => {
          throw new MetaAdLibraryNotConfiguredError();
        }),
      },
    });
    await expect(
      missing.fetchAccountPosts({
        platform: "meta_ads",
        handle: "northstarlabs",
      }),
    ).rejects.toMatchObject({
      code: "not_configured",
      providerFailure: false,
    });
  });
});
