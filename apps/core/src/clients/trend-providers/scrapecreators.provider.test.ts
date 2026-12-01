import { describe, expect, it, vi } from "vitest";

import { ScrapeCreatorsTrendProvider } from "./scrapecreators.provider.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("ScrapeCreatorsTrendProvider", () => {
  it("normalizes TikTok videos (including ms duration and carousels) and passes x-api-key header", async () => {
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
              create_time: 1741564800,
              desc: "3 mistakes in onboarding",
              author: {
                uid: "u-1",
                nickname: "Acme Labs",
                follower_count: 85000,
              },
              video: {
                duration: 34500,
                cover: { url_list: ["https://cdn.example/cover1.jpg"] },
              },
              statistics: {
                play_count: 240000,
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
    expect(seenUrl).toContain("/v1/tiktok/profile/videos?handle=acmelabs");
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
      format: "short_video",
      durationSec: 35,
      views: 240000,
      likes: 14000,
      comments: 310,
      shares: 1900,
      saves: 4200,
    });
    expect(result.posts[1]).toMatchObject({
      externalPostId: "730002",
      format: "carousel",
      views: null,
      likes: 500,
      comments: null,
    });
  });

  it("normalizes Instagram reels/carousels and X legacy tweets", async () => {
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
                retweet_count: 90,
                quote_count: 15,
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
      shares: 105,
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
    expect(urls[1]).toContain("/v1/linkedin/profile/posts");
    expect(liCompany.posts[0]?.format).toBe("carousel");
    expect(liPerson.posts[0]?.likes).toBe(410);
    expect(fb.posts[0]?.externalPostId).toBe("fb-1");
    expect(yt.posts[0]).toMatchObject({
      externalPostId: "yt-fb-1",
      format: "short_video",
      views: 15000,
    });
  });

  it("fetches transcripts lazily for TikTok, Instagram, and YouTube", async () => {
    const provider = new ScrapeCreatorsTrendProvider({
      apiKey: "sc-key",
      fetchImpl: vi.fn(async (input) => {
        const url = String(input);
        if (url.includes("/v1/tiktok/video/transcript")) {
          return jsonResponse({ transcript: "Hook line then payoff" });
        }
        return jsonResponse({
          transcripts: [{ text: "First line." }, { text: "Second line." }],
        });
      }),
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
  });

  it("distinguishes private/not-found account errors from provider failures", async () => {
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

    const serverErrProvider = new ScrapeCreatorsTrendProvider({
      apiKey: "sc-key",
      fetchImpl: vi.fn(async () => jsonResponse({ error: "down" }, 503)),
    });
    await expect(
      serverErrProvider.fetchAccountPosts({
        platform: "tiktok",
        handle: "acme",
      }),
    ).rejects.toMatchObject({
      code: "upstream_error",
      status: 503,
      retryable: true,
      providerFailure: true,
    });
  });
});
