import { describe, expect, it } from "vitest";

import {
  canonicalizeTrendHandle,
  clipCaption,
  finalizeNormalizedPosts,
  isYouTubeChannelId,
  parseFlexibleDate,
  parseIsoDurationSec,
  toNonNegativeInt,
} from "./normalize.js";
import type { NormalizedTrendPost } from "./types.js";

describe("canonicalizeTrendHandle", () => {
  it("normalizes plain handles, @ prefixes, and query strings", () => {
    expect(canonicalizeTrendHandle("tiktok", "  @AcmeBrand?lang=en  ")).toBe(
      "acmebrand",
    );
    expect(canonicalizeTrendHandle("instagram", "@@Studio.Alpha/")).toBe(
      "studio.alpha",
    );
    expect(canonicalizeTrendHandle("x", "@NorthstarLabs#top")).toBe(
      "northstarlabs",
    );
  });

  it("extracts handles from full and scheme-less platform URLs", () => {
    expect(
      canonicalizeTrendHandle(
        "tiktok",
        "https://www.tiktok.com/@AcmeBrand/video/12345?is_from_webapp=1",
      ),
    ).toBe("acmebrand");
    expect(
      canonicalizeTrendHandle("instagram", "instagram.com/Studio.Alpha/reels/"),
    ).toBe("studio.alpha");
    expect(
      canonicalizeTrendHandle(
        "x",
        "https://twitter.com/NorthstarLabs/status/99",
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

describe("parseIsoDurationSec", () => {
  it("parses standard ISO-8601 video durations", () => {
    expect(parseIsoDurationSec("PT58S")).toBe(58);
    expect(parseIsoDurationSec("PT1M30S")).toBe(90);
    expect(parseIsoDurationSec("PT2H4M5S")).toBe(7445);
    expect(parseIsoDurationSec("P1DT2H")).toBe(93600);
    expect(parseIsoDurationSec("PT0S")).toBe(0);
  });

  it("returns null for empty or malformed durations", () => {
    expect(parseIsoDurationSec("")).toBeNull();
    expect(parseIsoDurationSec("PT")).toBeNull();
    expect(parseIsoDurationSec("P")).toBeNull();
    expect(parseIsoDurationSec("invalid")).toBeNull();
    expect(parseIsoDurationSec(null)).toBeNull();
  });
});

describe("toNonNegativeInt", () => {
  it("parses valid numbers and plain numeric strings", () => {
    expect(toNonNegativeInt(0)).toBe(0);
    expect(toNonNegativeInt(42.6)).toBe(43);
    expect(toNonNegativeInt("12345")).toBe(12345);
    expect(toNonNegativeInt("99.4")).toBe(99);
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
