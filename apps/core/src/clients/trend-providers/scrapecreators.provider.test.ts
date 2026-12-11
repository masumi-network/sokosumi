import { describe, expect, it, vi } from "vitest";

import { MAX_PG_INT32 } from "./normalize.js";
import { ScrapeCreatorsTrendProvider } from "./scrapecreators.provider.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("ScrapeCreatorsTrendProvider", () => {
  it("normalizes TikTok videos (including ms duration, carousels, and URL sanitization) and passes x-api-key header", async () => {
    let seenHeader: string | null = null;
    let seenUrl = "";
    const provider = new ScrapeCreatorsTrendProvider({
      apiKey: "sc-key-123",
      fetchImpl: vi.fn(async (input, init) => {
        seenUrl = String(input);
        seenHeader = new Headers(init?.headers).get("x-api-key");
        return jsonResponse({
          aweme_list: [
            {
              aweme_id: "730001",
              share_url: "javascript:alert(1)",
              create_time: 1741564800,
              desc: "3 mistakes in onboarding",
              author: {
                uid: "u-1",
                nickname: "Acme Labs",
                follower_count: 85000,
              },
              video: {
                duration: 34500,
                cover: { url_list: ["https://cdn.example.com/cover1.jpg"] },
              },
              statistics: {
                play_count: "3500000000",
                digg_count: 14000,
                comment_count: 310,
                share_count: 1900,
                collect_count: 4200,
              },
            },
            {
              aweme_id: "730002",
              create_time: 1741478400,
              desc: "Carousel breakdown",
              image_post_info: { images: [{}] },
              thumbnailUrl: "javascript:alert(2)",
              statistics: {
                play_count: "not-a-number",
                digg_count: 500,
              },
            },
          ],
        });
      }),
    });

    const result = await provider.fetchAccountPosts({
      platform: "tiktok",
      handle: "@AcmeLabs",
    });

    expect(seenHeader).toBe("sc-key-123");
    expect(seenUrl).toContain("/v3/tiktok/profile/videos?handle=acmelabs");
    expect(seenUrl).not.toContain("sc-key-123");
    expect(result.account).toEqual({
      canonicalHandle: "acmelabs",
      externalAccountId: "u-1",
      displayName: "Acme Labs",
      profileUrl: "https://www.tiktok.com/@acmelabs",
      followerCount: 85000,
    });
    expect(result.posts).toHaveLength(2);
    expect(result.posts[0]).toMatchObject({
      externalPostId: "730001",
      postUrl: "https://www.tiktok.com/@acmelabs/video/730001",
      format: "short_video",
      durationSec: 35,
      views: 3_500_000_000,
      likes: 14000,
      comments: 310,
      shares: 1900,
      saves: 4200,
      thumbnailUrl: "https://cdn.example.com/cover1.jpg",
    });
    expect(result.posts[1]).toMatchObject({
      externalPostId: "730002",
      format: "carousel",
      thumbnailUrl: null,
      views: null,
      likes: 500,
      comments: null,
    });
  });

  it("normalizes Instagram reels/carousels and clamps summed X shares to MAX_PG_INT32", async () => {
    const provider = new ScrapeCreatorsTrendProvider({
      apiKey: "sc-key",
      fetchImpl: vi.fn(async (input) => {
        const url = String(input);
        if (url.includes("/v2/instagram/user/posts")) {
          return jsonResponse({
            items: [
              {
                id: "ig-1",
                code: "Cxyz123",
                taken_at: 1741600000,
                product_type: "clips",
                caption: { text: "Reel caption" },
                play_count: 88000,
                like_count: 4200,
                comment_count: 95,
                save_count: 1100,
              },
              {
                id: "ig-2",
                code: "Ccar456",
                taken_at: 1741500000,
                media_type: 8,
                caption: "Carousel caption",
                like_count: 1200,
              },
            ],
          });
        }
        return jsonResponse({
          tweets: [
            {
              rest_id: "189001",
              views: { count: "91500" },
              legacy: {
                created_at: "Mon Mar 10 12:00:00 +0000 2026",
                full_text: "Ship weekly proofs",
                favorite_count: 640,
                reply_count: 42,
                retweet_count: 2_000_000_000,
                quote_count: 2_000_000_000,
                bookmark_count: 230,
              },
            },
          ],
        });
      }),
    });

    const ig = await provider.fetchAccountPosts({
      platform: "instagram",
      handle: "studio_alpha",
    });
    expect(ig.posts[0]).toMatchObject({
      externalPostId: "ig-1",
      postUrl: "https://www.instagram.com/reel/Cxyz123/",
      format: "short_video",
      views: 88000,
      saves: 1100,
    });
    expect(ig.posts[1]).toMatchObject({
      externalPostId: "ig-2",
      postUrl: "https://www.instagram.com/p/Ccar456/",
      format: "carousel",
      views: null,
    });

    const x = await provider.fetchAccountPosts({
      platform: "x",
      handle: "@Northstar",
    });
    expect(x.posts[0]).toMatchObject({
      externalPostId: "189001",
      postUrl: "https://x.com/northstar/status/189001",
      format: "text",
      views: 91500,
      likes: 640,
      comments: 42,
      shares: MAX_PG_INT32,
      saves: 230,
    });
  });

  it("routes LinkedIn company vs personal profiles, Facebook, and YouTube fallback", async () => {
    const urls: string[] = [];
    const provider = new ScrapeCreatorsTrendProvider({
      apiKey: "sc-key",
      fetchImpl: vi.fn(async (input) => {
        const url = String(input);
        urls.push(url);
        if (url.includes("/v1/linkedin/")) {
          return jsonResponse({
            posts: [
              {
                urn: "urn:li:activity:1",
                publishedAt: "2026-03-10T09:00:00Z",
                text: "B2B teardown",
                mediaType: "document",
                likes: 410,
                comments: 38,
                reposts: 27,
              },
            ],
          });
        }
        if (url.includes("/v1/facebook/")) {
          return jsonResponse({
            posts: [
              {
                id: "fb-1",
                publish_time: 1741564800,
                message: "Page update",
                reaction_count: 150,
                comment_count: 12,
                share_count: 9,
              },
            ],
          });
        }
        return jsonResponse({
          videos: [
            {
              videoId: "yt-fb-1",
              publishedAt: "2026-03-10T09:00:00Z",
              title: "Short clip",
              lengthSeconds: 45,
              viewCount: 15000,
            },
          ],
        });
      }),
    });

    const liCompany = await provider.fetchAccountPosts({
      platform: "linkedin",
      handle: "https://www.linkedin.com/company/acme-corp/posts/",
    });
    const liPerson = await provider.fetchAccountPosts({
      platform: "linkedin",
      handle: "https://www.linkedin.com/in/alex-rivera/",
    });
    const fb = await provider.fetchAccountPosts({
      platform: "facebook",
      handle: "acme.page",
    });
    const yt = await provider.fetchAccountPosts({
      platform: "youtube",
      handle: "@acmechannel",
    });

    expect(urls[0]).toContain("/v1/linkedin/company/posts");
    expect(urls[1]).toContain("/v1/linkedin/profile?url=");
    expect(urls[3]).toContain("/v1/youtube/channel-videos");
    expect(liCompany.posts[0]?.format).toBe("carousel");
    expect(liPerson.posts[0]?.likes).toBe(410);
    expect(fb.posts[0]?.externalPostId).toBe("fb-1");
    expect(yt.posts[0]).toMatchObject({
      externalPostId: "yt-fb-1",
      format: "short_video",
      views: 15000,
    });
  });

  it("parses live ScrapeCreators shapes: LinkedIn datePublished + post hydration, YouTube viewCountInt, and page-2 pagination", async () => {
    const provider = new ScrapeCreatorsTrendProvider({
      apiKey: "sc-key",
      fetchImpl: vi.fn(async (input) => {
        const url = String(input);
        if (url.includes("/v1/linkedin/company/posts")) {
          return jsonResponse({
            posts: [
              {
                id: "7534035730143117312",
                url: "https://www.linkedin.com/posts/stripe_launch-activity-7534035730143117312-CY1a",
                datePublished: "2026-12-02T23:28:13.680Z",
                text: "Launch post",
              },
            ],
          });
        }
        if (url.includes("/v1/linkedin/post?")) {
          return jsonResponse({
            likeCount: 560,
            commentCount: 31,
            images: [
              "https://media.licdn.com/a.jpg",
              "https://media.licdn.com/b.jpg",
            ],
          });
        }
        if (url.includes("/v1/youtube/channel-videos")) {
          return jsonResponse({
            videos: [
              {
                id: "A_5xGnBny0k",
                url: "https://www.youtube.com/watch?v=A_5xGnBny0k",
                title: "Deep dive",
                publishedTime: "2026-12-07T17:02:08.093Z",
                lengthSeconds: 1200,
                viewCountInt: 1467737,
                channel: {
                  id: "UCHnyfMqiRRG1u-2MsSQLbXA",
                  title: "Veritasium",
                },
              },
            ],
          });
        }
        if (url.includes("/v2/instagram/user/posts")) {
          if (url.includes("next_max_id=cursor-2")) {
            return jsonResponse({
              items: [
                {
                  id: "ig-2",
                  taken_at: 1796000000,
                  media_type: 8,
                  like_count: 500,
                  comment_count: 25,
                },
              ],
              more_available: false,
            });
          }
          return jsonResponse({
            items: [
              {
                id: "ig-1",
                taken_at: 1796100000,
                media_type: 2,
                play_count: 12000,
                like_count: 400,
              },
            ],
            more_available: true,
            next_max_id: "cursor-2",
          });
        }
        return jsonResponse({});
      }),
    });

    const li = await provider.fetchAccountPosts({
      platform: "linkedin",
      handle: "company/stripe",
    });
    expect(li.posts).toHaveLength(1);
    expect(li.posts[0]).toMatchObject({
      externalPostId: "7534035730143117312",
      format: "carousel",
      likes: 560,
      comments: 31,
    });
    expect(li.providerUnitsUsed).toBe(2);

    const yt = await provider.fetchAccountPosts({
      platform: "youtube",
      handle: "veritasium",
    });
    expect(yt.account).toMatchObject({
      externalAccountId: "UCHnyfMqiRRG1u-2MsSQLbXA",
      displayName: "Veritasium",
    });
    expect(yt.posts[0]?.views).toBe(1467737);

    const ig = await provider.fetchAccountPosts({
      platform: "instagram",
      handle: "hubspot",
      limit: 10,
    });
    expect(ig.posts).toHaveLength(2);
    expect(ig.providerUnitsUsed).toBe(2);
  });

  it("fetches transcripts for valid platform HTTPS URLs and rejects non-platform/internal URLs", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/v1/tiktok/video/transcript")) {
        return jsonResponse({ transcript: "Hook line then payoff" });
      }
      return jsonResponse({
        transcripts: [{ text: "First line." }, { text: "Second line." }],
      });
    });

    const provider = new ScrapeCreatorsTrendProvider({
      apiKey: "sc-key",
      fetchImpl: fetchMock,
    });

    const tt = await provider.fetchTranscript({
      platform: "tiktok",
      postUrl: "https://www.tiktok.com/@acme/video/1",
    });
    expect(tt).toEqual({
      provider: "scrapecreators",
      transcript: "Hook line then payoff",
      providerUnitsUsed: 1,
    });

    const yt = await provider.fetchTranscript({
      platform: "youtube",
      postUrl: "https://www.youtube.com/shorts/abc",
    });
    expect(yt).toEqual({
      provider: "scrapecreators",
      transcript: "First line. Second line.",
      providerUnitsUsed: 1,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Reject non-platform, internal, and non-HTTPS URLs without issuing any fetch.
    for (const badUrl of [
      "https://evil.example.com/video/1",
      "http://169.254.169.254/latest/meta-data",
      "http://www.tiktok.com/@acme/video/1",
      "javascript:alert(1)",
    ]) {
      await expect(
        provider.fetchTranscript({ platform: "tiktok", postUrl: badUrl }),
      ).rejects.toMatchObject({
        code: "not_found",
        providerFailure: false,
      });
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rejects unknown HTTP 200 envelopes as invalid_response and classifies 401/500/200 errors accurately", async () => {
    // Unknown HTTP 200 envelope (schema drift / maintenance page) -> invalid_response (providerFailure: true).
    const maintenanceProvider = new ScrapeCreatorsTrendProvider({
      apiKey: "sc-key",
      fetchImpl: vi.fn(async () =>
        jsonResponse({ status: "maintenance" }, 200),
      ),
    });
    await expect(
      maintenanceProvider.fetchAccountPosts({
        platform: "tiktok",
        handle: "acme",
      }),
    ).rejects.toMatchObject({
      code: "invalid_response",
      providerFailure: true,
    });

    // HTTP 401 mentioning "private" API key MUST classify as auth_failed and redact secret.
    const authErrProvider = new ScrapeCreatorsTrendProvider({
      apiKey: "sc-secret-999",
      fetchImpl: vi.fn(async () =>
        jsonResponse(
          {
            error: `Invalid private API key sc-secret-999 ${"x".repeat(300)}`,
          },
          401,
        ),
      ),
    });
    let authErr: unknown;
    try {
      await authErrProvider.fetchAccountPosts({
        platform: "instagram",
        handle: "acme",
      });
    } catch (error) {
      authErr = error;
    }
    expect(authErr).toMatchObject({
      code: "auth_failed",
      status: 401,
      providerFailure: true,
    });
    const authMessage = authErr instanceof Error ? authErr.message : "";
    expect(authMessage).not.toContain("sc-secret-999");
    expect(authMessage).toContain("[REDACTED]");
    expect(authMessage.length).toBeLessThanOrEqual(320);

    // HTTP 500 mentioning "private" proxy MUST classify as upstream_error (not private_account).
    const proxyErrProvider = new ScrapeCreatorsTrendProvider({
      apiKey: "sc-key",
      fetchImpl: vi.fn(async () =>
        jsonResponse({ message: "Upstream private proxy error" }, 500),
      ),
    });
    await expect(
      proxyErrProvider.fetchAccountPosts({
        platform: "tiktok",
        handle: "acme",
      }),
    ).rejects.toMatchObject({
      code: "upstream_error",
      status: 500,
      retryable: true,
      providerFailure: true,
    });

    // HTTP 200 { success: false } rate-limit and auth messages classify specifically.
    const rateLimit200 = new ScrapeCreatorsTrendProvider({
      apiKey: "sc-key",
      fetchImpl: vi.fn(async () =>
        jsonResponse({ success: false, message: "Rate limit exceeded" }, 200),
      ),
    });
    await expect(
      rateLimit200.fetchAccountPosts({ platform: "x", handle: "acme" }),
    ).rejects.toMatchObject({
      code: "rate_limited",
      status: 429,
      retryable: true,
      providerFailure: true,
    });

    const auth200 = new ScrapeCreatorsTrendProvider({
      apiKey: "sc-key",
      fetchImpl: vi.fn(async () =>
        jsonResponse({ success: false, message: "Invalid API key" }, 200),
      ),
    });
    await expect(
      auth200.fetchAccountPosts({ platform: "x", handle: "acme" }),
    ).rejects.toMatchObject({
      code: "auth_failed",
      status: 401,
      providerFailure: true,
    });

    // Explicit private account still classifies as non-provider-failure private_account.
    const privateProvider = new ScrapeCreatorsTrendProvider({
      apiKey: "sc-key",
      fetchImpl: vi.fn(async () =>
        jsonResponse({ success: false, private: true }, 200),
      ),
    });
    await expect(
      privateProvider.fetchAccountPosts({
        platform: "instagram",
        handle: "private_acct",
      }),
    ).rejects.toMatchObject({
      code: "private_account",
      providerFailure: false,
    });

    const private403Provider = new ScrapeCreatorsTrendProvider({
      apiKey: "sc-key",
      fetchImpl: vi.fn(async () =>
        jsonResponse({ message: "Account is private" }, 403),
      ),
    });
    await expect(
      private403Provider.fetchAccountPosts({
        platform: "instagram",
        handle: "private_acct",
      }),
    ).rejects.toMatchObject({
      code: "private_account",
      status: 403,
      providerFailure: false,
    });
  });

  it("falls through to HTTP status classification on non-JSON, empty, HTML, and oversized error bodies", async () => {
    const empty404 = new ScrapeCreatorsTrendProvider({
      apiKey: "sc-key",
      fetchImpl: vi.fn(async () => new Response("", { status: 404 })),
    });
    await expect(
      empty404.fetchAccountPosts({ platform: "tiktok", handle: "missing" }),
    ).rejects.toMatchObject({
      code: "not_found",
      status: 404,
      retryable: false,
      providerFailure: false,
    });

    const html404 = new ScrapeCreatorsTrendProvider({
      apiKey: "sc-key",
      fetchImpl: vi.fn(
        async () =>
          new Response("<html><body>Not Found</body></html>", {
            status: 404,
            headers: { "content-type": "text/html" },
          }),
      ),
    });
    await expect(
      html404.fetchAccountPosts({ platform: "instagram", handle: "missing" }),
    ).rejects.toMatchObject({
      code: "not_found",
      status: 404,
      retryable: false,
      providerFailure: false,
    });

    const plain429 = new ScrapeCreatorsTrendProvider({
      apiKey: "sc-key",
      fetchImpl: vi.fn(
        async () =>
          new Response("Too Many Requests", {
            status: 429,
            headers: { "content-type": "text/plain" },
          }),
      ),
    });
    await expect(
      plain429.fetchAccountPosts({ platform: "x", handle: "acme" }),
    ).rejects.toMatchObject({
      code: "rate_limited",
      status: 429,
      retryable: true,
      providerFailure: true,
    });

    for (const status of [502, 503]) {
      const cloudflareHtml = new ScrapeCreatorsTrendProvider({
        apiKey: "sc-key",
        fetchImpl: vi.fn(
          async () =>
            new Response("<html><title>502 Bad Gateway</title></html>", {
              status,
              headers: { "content-type": "text/html" },
            }),
        ),
      });
      await expect(
        cloudflareHtml.fetchAccountPosts({
          platform: "tiktok",
          handle: "acme",
        }),
      ).rejects.toMatchObject({
        code: "upstream_error",
        status,
        retryable: true,
        providerFailure: true,
      });
    }

    const plain401 = new ScrapeCreatorsTrendProvider({
      apiKey: "sc-key",
      fetchImpl: vi.fn(
        async () =>
          new Response("Unauthorized", {
            status: 401,
            headers: { "content-type": "text/plain" },
          }),
      ),
    });
    await expect(
      plain401.fetchAccountPosts({ platform: "linkedin", handle: "acme" }),
    ).rejects.toMatchObject({
      code: "auth_failed",
      status: 401,
      retryable: false,
      providerFailure: true,
    });

    const oversized500 = new ScrapeCreatorsTrendProvider({
      apiKey: "sc-key",
      fetchImpl: vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "x".repeat(80_000) }), {
            status: 500,
            headers: { "content-type": "application/json" },
          }),
      ),
    });
    await expect(
      oversized500.fetchAccountPosts({ platform: "tiktok", handle: "acme" }),
    ).rejects.toMatchObject({
      code: "upstream_error",
      status: 500,
      retryable: true,
      providerFailure: true,
    });
  });
});
