import { describe, expect, it } from "vitest";

import {
  canonicalizeTrendHandle,
  clipCaption,
  finalizeNormalizedPosts,
  isYouTubeChannelId,
  MAX_PG_INT32,
  PLATFORM_URL_HOSTS,
  parseFlexibleDate,
  parseIsoDurationSec,
  readBoundedJson,
  sanitizeErrorDetail,
  sanitizeHttpUrl,
  toNonNegativeInt,
  toNonNegativeInt32,
} from "./normalize.js";
import type { NormalizedTrendPost } from "./types.js";

describe("canonicalizeTrendHandle", () => {
  it("normalizes plain handles, @ prefixes, and trailing slashes", () => {
    expect(canonicalizeTrendHandle("tiktok", "  @AcmeBrand  ")).toBe(
      "acmebrand",
    );
    expect(canonicalizeTrendHandle("instagram", "@@Studio.Alpha/")).toBe(
      "studio.alpha",
    );
    expect(canonicalizeTrendHandle("x", "@NorthstarLabs")).toBe(
      "northstarlabs",
    );
  });

  it("extracts handles from allowlisted full and scheme-less platform URLs", () => {
    expect(
      canonicalizeTrendHandle(
        "tiktok",
        "https://www.tiktok.com/@AcmeBrand/video/12345?is_from_webapp=1",
      ),
    ).toBe("acmebrand");
    expect(
      canonicalizeTrendHandle(
        "tiktok",
        "https://www.tiktok.com/@AcmeBrand?lang=en",
      ),
    ).toBe("acmebrand");
    expect(
      canonicalizeTrendHandle("instagram", "instagram.com/Studio.Alpha/reels/"),
    ).toBe("studio.alpha");
    expect(
      canonicalizeTrendHandle(
        "x",
        "https://twitter.com/NorthstarLabs/status/99#top",
      ),
    ).toBe("northstarlabs");
    expect(
      canonicalizeTrendHandle(
        "facebook",
        "https://www.facebook.com/profile.php?id=10008912345",
      ),
    ).toBe("10008912345");
    expect(
      canonicalizeTrendHandle(
        "meta_ads",
        "https://www.facebook.com/ads/library/?active_status=all&view_all_page_id=987654321",
      ),
    ).toBe("987654321");
    expect(
      canonicalizeTrendHandle(
        "meta_ads",
        "https://www.facebook.com/ads/library/?active_status=all&q=Northstar%20Labs",
      ),
    ).toBe("northstar labs");
    expect(
      canonicalizeTrendHandle(
        "meta_ads",
        "https://www.facebook.com/ads/library/?active_status=all",
      ),
    ).toBe("");
  });

  it("rejects mismatched hosts, non-HTTP schemes, path traversal, and forbidden chars", () => {
    expect(
      canonicalizeTrendHandle("instagram", "https://evil.example.com/foo"),
    ).toBe("");
    expect(
      canonicalizeTrendHandle(
        "tiktok",
        "http://169.254.169.254/latest/meta-data",
      ),
    ).toBe("");
    expect(
      canonicalizeTrendHandle(
        "instagram",
        "https://instagram.com/%2e%2e%2fadmin%3ffoo%3dbar",
      ),
    ).toBe("");
    expect(canonicalizeTrendHandle("tiktok", "../admin")).toBe("");
    expect(canonicalizeTrendHandle("tiktok", "..")).toBe("");
    expect(canonicalizeTrendHandle("tiktok", ".")).toBe("");
    expect(canonicalizeTrendHandle("linkedin", "company/..")).toBe("");
    expect(canonicalizeTrendHandle("linkedin", "in/..")).toBe("");
    expect(canonicalizeTrendHandle("x", "javascript:alert(1)")).toBe("");
    expect(canonicalizeTrendHandle("x", "file:///etc/passwd")).toBe("");
    expect(canonicalizeTrendHandle("tiktok", "@AcmeBrand?lang=en")).toBe("");
    expect(canonicalizeTrendHandle("x", "@NorthstarLabs#top")).toBe("");
    expect(canonicalizeTrendHandle("instagram", "user name")).toBe("");
    expect(canonicalizeTrendHandle("instagram", "user\nname")).toBe("");
    expect(canonicalizeTrendHandle("instagram", "user%20name")).toBe("");
    expect(
      canonicalizeTrendHandle("meta_ads", "https://evil.example.com/ads"),
    ).toBe("");
    expect(canonicalizeTrendHandle("meta_ads", "javascript:alert(1)")).toBe("");
    expect(canonicalizeTrendHandle("meta_ads", "../admin")).toBe("");
  });

  it("preserves LinkedIn company/ and in/ route prefixes", () => {
    expect(
      canonicalizeTrendHandle(
        "linkedin",
        "https://www.linkedin.com/company/Acme-Robotics/posts/",
      ),
    ).toBe("company/acme-robotics");
    expect(
      canonicalizeTrendHandle(
        "linkedin",
        "https://www.linkedin.com/in/Alex-Rivera/",
      ),
    ).toBe("in/alex-rivera");
    expect(canonicalizeTrendHandle("linkedin", "in/Alex-Rivera")).toBe(
      "in/alex-rivera",
    );
    expect(canonicalizeTrendHandle("linkedin", "@Acme-Robotics")).toBe(
      "acme-robotics",
    );
  });

  it("preserves YouTube UC channel ID casing while lowercasing handles", () => {
    const channelId = "UC_x5XG1OV2P6uZZ5FSM9Ttw";
    expect(isYouTubeChannelId(channelId)).toBe(true);
    expect(
      canonicalizeTrendHandle(
        "youtube",
        `https://www.youtube.com/channel/${channelId}/videos`,
      ),
    ).toBe(channelId);
    expect(canonicalizeTrendHandle("youtube", channelId)).toBe(channelId);
    expect(
      canonicalizeTrendHandle(
        "youtube",
        "https://www.youtube.com/@AcmeChannel/shorts",
      ),
    ).toBe("acmechannel");
    expect(
      canonicalizeTrendHandle("youtube", "https://www.youtube.com/c/AcmeLabs"),
    ).toBe("acmelabs");
  });

  it("returns empty string for blank input", () => {
    expect(canonicalizeTrendHandle("tiktok", "   ")).toBe("");
    expect(canonicalizeTrendHandle("x", "https://x.com/")).toBe("");
  });
});

describe("sanitizeHttpUrl", () => {
  it("accepts public HTTP(S) URLs and enforces optional host and httpsOnly rules", () => {
    expect(sanitizeHttpUrl("https://cdn.example.com/thumb.jpg")).toBe(
      "https://cdn.example.com/thumb.jpg",
    );
    expect(
      sanitizeHttpUrl("https://www.tiktok.com/@acme/video/1", {
        httpsOnly: true,
        allowedHosts: PLATFORM_URL_HOSTS.tiktok,
      }),
    ).toBe("https://www.tiktok.com/@acme/video/1");
    expect(
      sanitizeHttpUrl("http://www.tiktok.com/@acme/video/1", {
        httpsOnly: true,
        allowedHosts: PLATFORM_URL_HOSTS.tiktok,
      }),
    ).toBeNull();
    expect(
      sanitizeHttpUrl("https://evil.example.com/@acme/video/1", {
        allowedHosts: PLATFORM_URL_HOSTS.tiktok,
      }),
    ).toBeNull();
  });

  it("rejects non-HTTP schemes, embedded credentials, internal/SSRF hosts, and oversized URLs", () => {
    for (const bad of [
      "javascript:alert(1)",
      "file:///etc/passwd",
      "data:image/png;base64,AAAA",
      "https://user:pass@cdn.example.com/a.jpg",
      "http://localhost/a.jpg",
      "http://localhost./a.jpg",
      "http://metadata.google.internal./computeMetadata/v1/",
      "http://metadata/a.jpg",
      "http://169.254.169.254/latest/meta-data",
      "http://100.64.0.1/a.jpg",
      "http://[fe90::1]/a.jpg",
      `https://cdn.example.com/${"a".repeat(2_050)}`,
    ]) {
      expect(sanitizeHttpUrl(bad), bad).toBeNull();
    }
  });
});

describe("readBoundedJson and sanitizeErrorDetail", () => {
  it("rejects oversized responses via Content-Length and streamed byte ceiling", async () => {
    const bigHeader = new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-length": "99999999" },
    });
    await expect(
      readBoundedJson(bigHeader, {
        maxBytes: 1024,
        provider: "scrapecreators",
        platform: "tiktok",
      }),
    ).rejects.toMatchObject({
      code: "invalid_response",
      providerFailure: true,
    });

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(`{"data":"${"x".repeat(600)}"}`),
        );
        controller.close();
      },
    });
    const bigStream = new Response(stream, { status: 200 });
    await expect(
      readBoundedJson(bigStream, {
        maxBytes: 256,
        provider: "apify",
        platform: "instagram",
      }),
    ).rejects.toMatchObject({
      code: "invalid_response",
      providerFailure: true,
    });
  });

  it("redacts secrets, collapses whitespace, and clips error detail to 240 chars", () => {
    const raw = `Auth failed for key sc-top-secret-42  \n  ${"detail ".repeat(80)}`;
    const cleaned = sanitizeErrorDetail(raw, ["sc-top-secret-42"]);
    expect(cleaned).toBeDefined();
    expect(cleaned).not.toContain("sc-top-secret-42");
    expect(cleaned).toContain("[REDACTED]");
    expect(cleaned?.length).toBeLessThanOrEqual(240);
  });
});

describe("parseIsoDurationSec", () => {
  it("parses standard ISO-8601 video durations and clamps to PostgreSQL INT4", () => {
    expect(parseIsoDurationSec("PT58S")).toBe(58);
    expect(parseIsoDurationSec("PT1M30S")).toBe(90);
    expect(parseIsoDurationSec("PT2H4M5S")).toBe(7445);
    expect(parseIsoDurationSec("P1DT2H")).toBe(93600);
    expect(parseIsoDurationSec("PT0S")).toBe(0);
    expect(parseIsoDurationSec("P50000D")).toBe(MAX_PG_INT32);
  });

  it("returns null for empty or malformed durations", () => {
    expect(parseIsoDurationSec("")).toBeNull();
    expect(parseIsoDurationSec("PT")).toBeNull();
    expect(parseIsoDurationSec("P")).toBeNull();
    expect(parseIsoDurationSec("invalid")).toBeNull();
    expect(parseIsoDurationSec(null)).toBeNull();
  });
});

describe("toNonNegativeInt and toNonNegativeInt32", () => {
  it("preserves >2.14B BigInt counts in toNonNegativeInt and clamps Int32 counts to MAX_PG_INT32", () => {
    expect(toNonNegativeInt(0)).toBe(0);
    expect(toNonNegativeInt(42.6)).toBe(43);
    expect(toNonNegativeInt("12345")).toBe(12345);
    expect(toNonNegativeInt("3500000000")).toBe(3_500_000_000);
    expect(toNonNegativeInt32("3500000000")).toBe(MAX_PG_INT32);
    expect(toNonNegativeInt32(MAX_PG_INT32 + 999)).toBe(MAX_PG_INT32);
  });

  it("returns null for missing, negative, NaN, Infinity, or non-numeric values", () => {
    expect(toNonNegativeInt(undefined)).toBeNull();
    expect(toNonNegativeInt(null)).toBeNull();
    expect(toNonNegativeInt(-5)).toBeNull();
    expect(toNonNegativeInt(Number.NaN)).toBeNull();
    expect(toNonNegativeInt(Number.POSITIVE_INFINITY)).toBeNull();
    expect(toNonNegativeInt("12k")).toBeNull();
    expect(toNonNegativeInt("-10")).toBeNull();
    expect(toNonNegativeInt("")).toBeNull();
    expect(toNonNegativeInt32(Number.NaN)).toBeNull();
  });
});

describe("parseFlexibleDate", () => {
  it("parses Unix seconds, Unix ms, ISO strings, and Twitter RFC dates", () => {
    expect(parseFlexibleDate(1735689600)?.toISOString()).toBe(
      "2025-01-01T00:00:00.000Z",
    );
    expect(parseFlexibleDate(1735689600000)?.toISOString()).toBe(
      "2025-01-01T00:00:00.000Z",
    );
    expect(parseFlexibleDate("1735689600")?.toISOString()).toBe(
      "2025-01-01T00:00:00.000Z",
    );
    expect(parseFlexibleDate("2025-02-15T12:30:00Z")?.toISOString()).toBe(
      "2025-02-15T12:30:00.000Z",
    );
    expect(
      parseFlexibleDate("Wed Oct 10 20:19:24 +0000 2018")?.toISOString(),
    ).toBe("2018-10-10T20:19:24.000Z");
  });

  it("rejects invalid or out-of-range dates", () => {
    expect(parseFlexibleDate(0)).toBeNull();
    expect(parseFlexibleDate(-100)).toBeNull();
    expect(parseFlexibleDate("not-a-date")).toBeNull();
    expect(parseFlexibleDate(new Date("invalid"))).toBeNull();
  });
});

describe("clipCaption and finalizeNormalizedPosts", () => {
  it("clips captions cleanly and trims whitespace", () => {
    expect(clipCaption("   ")).toBeNull();
    expect(clipCaption("  hello world  ", 5)).toBe("hello");
  });

  it("deduplicates, filters by since, sorts newest-first, and clamps limit", () => {
    const makePost = (id: string, iso: string): NormalizedTrendPost => ({
      externalPostId: id,
      postUrl: `https://example.com/${id}`,
      publishedAt: new Date(iso),
      format: "short_video",
      caption: null,
      thumbnailUrl: null,
      durationSec: null,
      views: null,
      likes: null,
      comments: null,
      shares: null,
      saves: null,
      adActiveDays: null,
      adEuReach: null,
    });

    const result = finalizeNormalizedPosts(
      [
        makePost("old", "2025-01-01T00:00:00Z"),
        makePost("p1", "2025-01-10T00:00:00Z"),
        makePost("p1", "2025-01-10T00:00:00Z"),
        makePost("p3", "2025-01-20T00:00:00Z"),
        makePost("p2", "2025-01-15T00:00:00Z"),
      ],
      { since: new Date("2025-01-05T00:00:00Z"), limit: 2 },
    );

    expect(result.map((p) => p.externalPostId)).toEqual(["p3", "p2"]);
  });
});
