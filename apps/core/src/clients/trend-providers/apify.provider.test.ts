import { describe, expect, it, vi } from "vitest";

import { ApifyTrendProvider } from "./apify.provider.js";
import { MAX_PG_INT32 } from "./normalize.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("ApifyTrendProvider", () => {
  it("invokes platform actor with Bearer token header, sanitizes URLs, preserves >2.14B views, and clamps Int32 shares", async () => {
    let seenUrl = "";
    let seenAuth: string | null = null;
    let seenBody = "";

    const provider = new ApifyTrendProvider({
      apiToken: "apify-secret-token",
      actorIds: { tiktok: "custom~tiktok-actor" },
      fetchImpl: vi.fn(async (input, init) => {
        seenUrl = String(input);
        seenAuth = new Headers(init?.headers).get("authorization");
        seenBody = typeof init?.body === "string" ? init.body : "";
        return jsonResponse([
          {
            id: "tt-900",
            webVideoUrl: "https://www.tiktok.com/@acme/video/tt-900",
            createTimeISO: "2026-03-11T15:00:00Z",
            text: "Walkthrough hook",
            playCount: 3_500_000_000,
            diggCount: 6200,
            commentCount: 180,
            retweetCount: 2_000_000_000,
            quoteCount: 2_000_000_000,
            collectCount: 1500,
            duration: 28000,
            thumbnailUrl: "javascript:alert(1)",
            authorMeta: { id: "a-9", nickName: "Acme", fans: 54000 },
          },
          {
            id: "tt-901",
            webVideoUrl: "https://evil.example.com/phish",
            createTime: 1741564800,
            text: "Missing metrics stay null",
            playCount: "bad",
          },
        ]);
      }),
    });

    expect(provider.isConfigured()).toBe(true);
    const result = await provider.fetchAccountPosts({
      platform: "tiktok",
      handle: "@Acme",
      limit: 15,
    });

    expect(seenUrl).toContain(
      "/acts/custom~tiktok-actor/run-sync-get-dataset-items",
    );
    expect(seenUrl).not.toContain("apify-secret-token");
    expect(seenAuth).toBe("Bearer apify-secret-token");
    expect(JSON.parse(seenBody)).toEqual({
      profiles: ["acme"],
      resultsPerPage: 15,
    });

    expect(result.provider).toBe("apify");
    expect(result.account).toEqual({
      canonicalHandle: "acme",
      externalAccountId: "a-9",
      displayName: "Acme",
      profileUrl: "https://www.tiktok.com/@acme",
      followerCount: 54000,
    });
    expect(result.posts).toHaveLength(2);
    expect(result.posts[0]).toMatchObject({
      externalPostId: "tt-900",
      postUrl: "https://www.tiktok.com/@acme/video/tt-900",
      thumbnailUrl: null,
      format: "short_video",
      durationSec: 28,
      views: 3_500_000_000,
      likes: 6200,
      comments: 180,
      shares: MAX_PG_INT32,
      saves: 1500,
    });
    expect(result.posts[1]).toMatchObject({
      externalPostId: "tt-901",
      postUrl: "https://www.tiktok.com/@acme/video/tt-901",
      views: null,
      likes: null,
    });
  });

  it("rejects non-array payloads, oversized responses, and scrubs token from HTTP errors", async () => {
    const badShape = new ApifyTrendProvider({
      apiToken: "apify-tok",
      fetchImpl: vi.fn(async () => jsonResponse({ not: "an-array" }, 200)),
    });
    await expect(
      badShape.fetchAccountPosts({ platform: "instagram", handle: "acme" }),
    ).rejects.toMatchObject({
      code: "invalid_response",
      providerFailure: true,
    });

    const oversized = new ApifyTrendProvider({
      apiToken: "apify-tok",
      fetchImpl: vi.fn(
        async () =>
          new Response("[]", {
            status: 200,
            headers: { "content-length": "99999999" },
          }),
      ),
    });
    await expect(
      oversized.fetchAccountPosts({ platform: "x", handle: "acme" }),
    ).rejects.toMatchObject({
      code: "invalid_response",
      providerFailure: true,
    });

    const authErr = new ApifyTrendProvider({
      apiToken: "apify-secret-xyz",
      fetchImpl: vi.fn(async () =>
        jsonResponse(
          { error: { message: "Invalid token apify-secret-xyz" } },
          401,
        ),
      ),
    });
    let caught: unknown;
    try {
      await authErr.fetchAccountPosts({ platform: "x", handle: "acme" });
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({
      code: "auth_failed",
      status: 401,
      providerFailure: true,
    });
    expect(caught instanceof Error ? caught.message : "").not.toContain(
      "apify-secret-xyz",
    );

    const unconfigured = new ApifyTrendProvider({ apiToken: "" });
    expect(unconfigured.isConfigured()).toBe(false);
    await expect(
      unconfigured.fetchAccountPosts({ platform: "linkedin", handle: "acme" }),
    ).rejects.toMatchObject({
      code: "not_configured",
      providerFailure: false,
    });
  });
});
