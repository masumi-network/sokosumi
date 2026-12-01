import { describe, expect, it, vi } from "vitest";

import { TrendProviderError } from "./types.js";
import { YouTubeTrendProvider } from "./youtube.provider.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("YouTubeTrendProvider", () => {
  it("resolves handle, reads uploads playlist, classifies Shorts vs long-form, and sends key via header", async () => {
    const calls: Array<{ url: string; apiKeyHeader: string | null }> = [];
    const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({ url, apiKeyHeader: headers.get("x-goog-api-key") });

      if (url.includes("/channels?")) {
        return jsonResponse({
          items: [
            {
              id: "UC_x5XG1OV2P6uZZ5FSM9Ttw",
              snippet: { title: "Acme Studio", customUrl: "@AcmeStudio" },
              contentDetails: {
                relatedPlaylists: { uploads: "UU_x5XG1OV2P6uZZ5FSM9Ttw" },
              },
              statistics: { subscriberCount: "145000" },
            },
          ],
        });
      }

      if (url.includes("/playlistItems?")) {
        return jsonResponse({
          items: [
            {
              contentDetails: {
                videoId: "vidShort1",
                videoPublishedAt: "2026-03-10T10:00:00Z",
              },
            },
            {
              contentDetails: {
                videoId: "vidLong2",
                videoPublishedAt: "2026-03-08T10:00:00Z",
              },
            },
            {
              contentDetails: {
                videoId: "vidOld3",
                videoPublishedAt: "2025-01-01T10:00:00Z",
              },
            },
          ],
        });
      }

      if (url.includes("/videos?")) {
        return jsonResponse({
          items: [
            {
              id: "vidShort1",
              snippet: {
                publishedAt: "2026-03-10T10:00:00Z",
                title: "Fast Hook",
                description: "Short breakdown",
                thumbnails: {
                  high: {
                    url: "https://i.ytimg.com/vi/vidShort1/hqdefault.jpg",
                  },
                },
              },
              contentDetails: { duration: "PT58S" },
              statistics: {
                viewCount: "52000",
                likeCount: "3100",
                commentCount: "142",
              },
            },
            {
              id: "vidLong2",
              snippet: {
                publishedAt: "2026-03-08T10:00:00Z",
                title: "Deep Dive",
                description: "",
                thumbnails: { high: { url: "javascript:alert(1)" } },
              },
              contentDetails: { duration: "PT12M5S" },
              statistics: {
                viewCount: "3500000000",
                // missing likeCount / commentCount -> null, never NaN
              },
            },
          ],
        });
      }

      return jsonResponse({}, 404);
    });

    const provider = new YouTubeTrendProvider({
      apiKey: "yt-secret-key",
      fetchImpl,
    });

    expect(provider.isConfigured()).toBe(true);
    const result = await provider.fetchAccountPosts({
      platform: "youtube",
      handle: "https://www.youtube.com/@AcmeStudio/videos",
      since: new Date("2026-03-01T00:00:00Z"),
      limit: 10,
    });

    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.apiKeyHeader).toBe("yt-secret-key");
      expect(call.url).not.toContain("yt-secret-key");
    }
    expect(calls[0]?.url).toContain("forHandle=acmestudio");
    expect(calls[2]?.url).toContain("id=vidShort1%2CvidLong2");

    expect(result.provider).toBe("youtube_official");
    expect(result.providerUnitsUsed).toBe(3);
    expect(result.account).toEqual({
      canonicalHandle: "acmestudio",
      externalAccountId: "UC_x5XG1OV2P6uZZ5FSM9Ttw",
      displayName: "Acme Studio",
      profileUrl: "https://www.youtube.com/@acmestudio",
      followerCount: 145000,
    });

    expect(result.posts).toHaveLength(2);
    expect(result.posts[0]).toMatchObject({
      externalPostId: "vidShort1",
      postUrl: "https://www.youtube.com/shorts/vidShort1",
      format: "short_video",
      durationSec: 58,
      views: 52000,
      likes: 3100,
      comments: 142,
      caption: "Fast Hook\n\nShort breakdown",
      thumbnailUrl: "https://i.ytimg.com/vi/vidShort1/hqdefault.jpg",
    });
    expect(result.posts[1]).toMatchObject({
      externalPostId: "vidLong2",
      postUrl: "https://www.youtube.com/watch?v=vidLong2",
      format: "long_video",
      durationSec: 725,
      views: 3_500_000_000,
      likes: null,
      comments: null,
      thumbnailUrl: null,
    });
  });

  it("queries by channel ID directly when given a UC... channel ID", async () => {
    const urls: string[] = [];
    const fetchImpl: typeof fetch = vi.fn(async (input) => {
      urls.push(String(input));
      return jsonResponse({
        items: [
          {
            id: "UC_x5XG1OV2P6uZZ5FSM9Ttw",
            snippet: { title: "Channel By Id" },
            contentDetails: { relatedPlaylists: {} },
          },
        ],
      });
    });

    const provider = new YouTubeTrendProvider({ apiKey: "yt-key", fetchImpl });
    const result = await provider.fetchAccountPosts({
      platform: "youtube",
      handle: "UC_x5XG1OV2P6uZZ5FSM9Ttw",
    });

    expect(urls[0]).toContain("id=UC_x5XG1OV2P6uZZ5FSM9Ttw");
    expect(result.posts).toEqual([]);
    expect(result.providerUnitsUsed).toBe(1);
  });

  it("classifies quotaExceeded 403 as rate_limited and empty items as non-provider-failure not_found", async () => {
    const quotaFetch: typeof fetch = vi.fn(async () =>
      jsonResponse(
        {
          error: {
            code: 403,
            message: "Quota exceeded",
            errors: [{ reason: "quotaExceeded" }],
          },
        },
        403,
      ),
    );
    const quotaProvider = new YouTubeTrendProvider({
      apiKey: "yt-key",
      fetchImpl: quotaFetch,
    });

    await expect(
      quotaProvider.fetchAccountPosts({
        platform: "youtube",
        handle: "@acme",
      }),
    ).rejects.toMatchObject({
      code: "rate_limited",
      retryable: true,
      providerFailure: true,
    });

    const missingFetch: typeof fetch = vi.fn(async () =>
      jsonResponse({ items: [] }, 200),
    );
    const missingProvider = new YouTubeTrendProvider({
      apiKey: "yt-key",
      fetchImpl: missingFetch,
    });

    await expect(
      missingProvider.fetchAccountPosts({
        platform: "youtube",
        handle: "@missing_channel",
      }),
    ).rejects.toMatchObject({
      code: "not_found",
      providerFailure: false,
    });
  });

  it("throws not_configured when API key is missing and invalid_response on malformed JSON", async () => {
    const unconfigured = new YouTubeTrendProvider({ apiKey: "" });
    expect(unconfigured.isConfigured()).toBe(false);
    await expect(
      unconfigured.fetchAccountPosts({ platform: "youtube", handle: "@acme" }),
    ).rejects.toBeInstanceOf(TrendProviderError);

    const badJson = new YouTubeTrendProvider({
      apiKey: "yt-key",
      fetchImpl: vi.fn(async () => new Response("not-json", { status: 200 })),
    });
    await expect(
      badJson.fetchAccountPosts({ platform: "youtube", handle: "@acme" }),
    ).rejects.toMatchObject({
      code: "invalid_response",
      providerFailure: true,
    });

    const oversized = new YouTubeTrendProvider({
      apiKey: "yt-key",
      fetchImpl: vi.fn(
        async () =>
          new Response("{}", {
            status: 200,
            headers: { "content-length": "99999999" },
          }),
      ),
    });
    await expect(
      oversized.fetchAccountPosts({ platform: "youtube", handle: "@acme" }),
    ).rejects.toMatchObject({
      code: "invalid_response",
      providerFailure: true,
    });

    const leakingErr = new YouTubeTrendProvider({
      apiKey: "yt-secret-42",
      fetchImpl: vi.fn(async () =>
        jsonResponse(
          { error: { code: 400, message: "Bad request with yt-secret-42" } },
          400,
        ),
      ),
    });
    let caught: unknown;
    try {
      await leakingErr.fetchAccountPosts({
        platform: "youtube",
        handle: "@acme",
      });
    } catch (error) {
      caught = error;
    }
    expect(caught instanceof Error ? caught.message : "").not.toContain(
      "yt-secret-42",
    );
  });
});
