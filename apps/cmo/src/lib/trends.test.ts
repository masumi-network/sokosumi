import { cmoJargonIn } from "@sokosumi/utils";
import { describe, expect, it } from "vitest";

import {
  trendBreakouts,
  trendRefreshSummary,
} from "../app/design-system/app/trends-fixture";
import {
  buildAdaptWithCusoPrompt,
  describeTrendApiError,
  formatBreakoutBadge,
  formatPostMetrics,
  formatRefreshSummary,
  formatTrendHandle,
  MAX_TREND_SOURCES,
  safeExternalUrl,
  TREND_PLATFORMS,
  TREND_ROLES,
  trendFormatLabel,
  trendHookLabel,
  trendMomentumLabel,
  trendPlatformLabel,
  trendPlatformPlaceholder,
  trendRoleLabel,
  trendStatusLabel,
} from "./trends";

const HOOK_TYPES = [
  "contrarian_claim",
  "curiosity_gap",
  "numbered_list",
  "before_after",
  "problem_agitate",
  "direct_demo",
  "pov_story",
  "social_proof",
  "myth_bust",
  "how_to_outcome",
  "comparison_vs",
  "question_challenge",
  "data_surprise",
  "behind_the_scenes",
  "other",
] as const;

const FORMAT_ARCHETYPES = [
  "talking_head",
  "screen_demo",
  "split_screen",
  "b_roll_voiceover",
  "text_on_video",
  "carousel_breakdown",
  "annotated_screenshot",
  "single_image_statement",
  "long_text_story",
  "thread_playbook",
  "podcast_clip",
  "skit_dialogue",
  "ugc_testimonial",
  "side_by_side_ad",
  "other",
] as const;

describe("trend labels and plain-English guard", () => {
  it("keeps every label, summary and error free of marketing jargon and em/en dashes", () => {
    const samples: string[] = [
      ...TREND_PLATFORMS.map(trendPlatformLabel),
      ...TREND_PLATFORMS.map(trendPlatformPlaceholder),
      ...TREND_ROLES.map(trendRoleLabel),
      ...(["ACTIVE", "NOT_FOUND", "PRIVATE", "PAUSED"] as const).map(
        trendStatusLabel,
      ),
      ...HOOK_TYPES.map(trendHookLabel),
      ...FORMAT_ARCHETYPES.map(trendFormatLabel),
      trendMomentumLabel("rising", 3.0),
      trendMomentumLabel("emerging", 1.2),
      trendMomentumLabel("steady", 1.0),
      formatRefreshSummary(trendRefreshSummary),
      describeTrendApiError("add", 409, {
        kind: "cmo_project_read_only",
        message: "CMO project is read-only in Sokosumi",
      }),
      describeTrendApiError("add", 409, { message: "Watchlist limit of 15" }),
      describeTrendApiError("breakouts", 422, {
        kind: "mainnet_only_feature",
        message: "Mainnet only",
      }),
      describeTrendApiError("add", 422, { message: "Invalid handle" }),
      describeTrendApiError("post", 404, { message: "Not found" }),
      describeTrendApiError("refresh", 409, {
        kind: "cmo_project_read_only",
        message: "Locked",
      }),
    ];

    for (const sample of samples) {
      expect(cmoJargonIn(sample), sample).toEqual([]);
      expect(sample).not.toMatch(/[—–]/);
      expect(sample.toLowerCase()).not.toContain("sokosumi");
    }
  });

  it("formats social and Meta Ads handles cleanly", () => {
    expect(formatTrendHandle("tiktok", "rocketbuilders")).toBe(
      "@rocketbuilders",
    );
    expect(formatTrendHandle("x", "@already")).toBe("@already");
    expect(formatTrendHandle("meta_ads", "northwind", "Northwind Launch")).toBe(
      "Northwind Launch",
    );
  });
});

describe("breakout badges and metrics", () => {
  it("formats social breakout multiples and Meta Ads active days", () => {
    const [tiktok, metaAd] = trendBreakouts.breakouts;
    expect(formatBreakoutBadge(tiktok)).toBe("3.4x usual");
    expect(formatBreakoutBadge(metaAd)).toBe("45d active ad");
    expect(
      formatBreakoutBadge({
        ...tiktok,
        primaryMultiple: null,
        breakoutScore: 2.8,
      }),
    ).toBe("2.8x score");
    expect(
      formatBreakoutBadge({
        ...tiktok,
        primaryMultiple: null,
        breakoutScore: null,
      }),
    ).toBe("Breakout");
  });

  it("formats post metrics for social posts and Meta Ads", () => {
    const [tiktok, metaAd] = trendBreakouts.breakouts;
    expect(formatPostMetrics(tiktok)).toEqual([
      "42.2K views",
      "2.3K likes",
      "184 comments",
      "412 shares",
      "690 saves",
    ]);
    expect(formatPostMetrics(metaAd)).toEqual([
      "45 days running",
      "118K people reached",
    ]);
  });

  it("allows only http and https external URLs", () => {
    expect(safeExternalUrl("https://www.tiktok.com/@a/video/1")).toBe(
      "https://www.tiktok.com/@a/video/1",
    );
    expect(safeExternalUrl("http://example.com/post")).toBe(
      "http://example.com/post",
    );
    expect(safeExternalUrl("javascript:alert(1)")).toBeNull();
    expect(safeExternalUrl("data:text/html,hi")).toBeNull();
    expect(safeExternalUrl("not a url")).toBeNull();
    expect(safeExternalUrl(null)).toBeNull();
  });
});

describe("formatRefreshSummary", () => {
  it("summarizes polled, breakouts and cooldown skips", () => {
    expect(formatRefreshSummary(trendRefreshSummary)).toBe(
      "Checked 2 accounts, found 1 breakout post (1 account skipped on cooldown).",
    );
  });

  it("explains when all accounts are on cooldown or feeds are unconfigured", () => {
    expect(
      formatRefreshSummary({
        ...trendRefreshSummary,
        polled: 0,
        breakoutsDetected: 0,
        skippedCooldown: 4,
      }),
    ).toBe("All 4 watched accounts were checked recently. Try again later.");

    expect(
      formatRefreshSummary({
        ...trendRefreshSummary,
        polled: 0,
        breakoutsDetected: 0,
        skippedCooldown: 0,
        skippedNotConfigured: 2,
      }),
    ).toBe(
      "No accounts could be checked right now because the data feed is not turned on yet.",
    );
  });
});

describe("buildAdaptWithCusoPrompt", () => {
  it("builds a plain-English adaptation prompt that explicitly forbids copying", () => {
    const prompt = buildAdaptWithCusoPrompt(
      trendBreakouts.breakouts[0],
      "Acme Rockets",
    );
    expect(prompt).toContain("TikTok breakout pattern from @rocketbuilders");
    expect(prompt).toContain("3.4x usual");
    expect(prompt).toContain("Split-screen stopwatch proving a faster setup");
    expect(prompt).toContain("Opening hook:");
    expect(prompt).toContain("Steps:");
    expect(prompt).toContain("Visuals:");
    expect(prompt).toContain("Closing prompt:");
    expect(prompt).toContain("Why it worked:");
    expect(prompt).toContain(trendBreakouts.breakouts[0].id);
    expect(prompt).toContain("Acme Rockets");
    expect(prompt).toContain("never copy their wording or claims");
    expect(cmoJargonIn(prompt)).toEqual([]);
    expect(prompt).not.toMatch(/[—–]/);
  });
});

describe("describeTrendApiError", () => {
  it("maps 409 watchlist cap, 409 CMO lock, 422 Preprod, 422 invalid handle, 404 and network failures", () => {
    expect(
      describeTrendApiError("add", 409, {
        message: "Project watchlist limit of 15 reached",
      }),
    ).toContain(`${MAX_TREND_SOURCES} accounts`);

    expect(
      describeTrendApiError("add", 409, {
        kind: "cmo_project_read_only",
        message: "CMO project is read-only in Sokosumi",
      }),
    ).toContain("Watchlist edits are turned off");

    expect(
      describeTrendApiError("refresh", 409, {
        kind: "cmo_project_read_only",
        message: "CMO project is read-only",
      }),
    ).toContain("Live refresh is turned off");

    expect(
      describeTrendApiError("breakouts", 422, {
        kind: "mainnet_only_feature",
        message: "Not available on Preprod",
      }),
    ).toContain("Preprod");

    expect(
      describeTrendApiError("add", 422, { message: "Invalid handle" }),
    ).toContain("valid handle or profile link");

    expect(describeTrendApiError("post", 404, {})).toBe(
      "This post is no longer available.",
    );

    expect(describeTrendApiError("breakouts", undefined, null)).toBe(
      "Could not load what's working right now. Try again.",
    );
  });
});
