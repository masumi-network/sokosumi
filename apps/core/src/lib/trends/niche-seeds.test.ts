import {
  CMO_GTM_MODELS,
  TREND_FORMAT_ARCHETYPES,
  TREND_PLATFORMS,
} from "@sokosumi/soko-bot";
import { describe, expect, it } from "vitest";
import {
  allTrendNicheKeys,
  nicheSeedsForGtmModel,
  TREND_NICHE_SEED_CATALOG,
  trendNicheSeedByKey,
} from "./niche-seeds";

describe("CMO Trend Radar curated niche seed catalog", () => {
  it("covers 100% of all 6 CMO_GTM_MODELS with non-empty public niche seeds", () => {
    for (const model of CMO_GTM_MODELS) {
      const seeds = nicheSeedsForGtmModel(model);
      expect(seeds.length, model).toBeGreaterThanOrEqual(2);
      for (const seed of seeds) {
        expect(seed.gtmModel).toBe(model);
        expect(seed.nicheKey).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)+$/);
        expect(seed.label.length).toBeGreaterThan(5);
        expect(seed.nicheTags.length).toBeGreaterThanOrEqual(3);
        expect(seed.platforms.length).toBeGreaterThanOrEqual(2);
        expect(seed.starterQueries.length).toBeGreaterThanOrEqual(2);
        expect(seed.watchFormats.length).toBeGreaterThanOrEqual(2);
      }
    }
  });

  it("keeps nicheKeys unique, uses only canonical platforms and formats, and covers all 7 platforms", () => {
    const keys = allTrendNicheKeys();
    expect(new Set(keys).size).toBe(keys.length);

    const validPlatforms = new Set<string>(TREND_PLATFORMS);
    const validFormats = new Set<string>(TREND_FORMAT_ARCHETYPES);
    const coveredPlatforms = new Set<string>();

    for (const seed of TREND_NICHE_SEED_CATALOG) {
      expect(trendNicheSeedByKey(seed.nicheKey)).toEqual(seed);
      for (const platform of seed.platforms) {
        expect(validPlatforms.has(platform), platform).toBe(true);
        coveredPlatforms.add(platform);
      }
      for (const format of seed.watchFormats) {
        expect(validFormats.has(format), format).toBe(true);
      }
    }

    for (const platform of TREND_PLATFORMS) {
      expect(coveredPlatforms.has(platform), platform).toBe(true);
    }
  });

  it("filters niche seeds cleanly by optional platforms list", () => {
    const allD2c = nicheSeedsForGtmModel("d2c_ecom");
    expect(nicheSeedsForGtmModel("d2c_ecom", [])).toEqual(allD2c);

    const d2cMetaAds = nicheSeedsForGtmModel("d2c_ecom", ["meta_ads"]);
    expect(d2cMetaAds.length).toBeGreaterThan(0);
    expect(
      d2cMetaAds.every((seed) => seed.platforms.includes("meta_ads")),
    ).toBe(true);

    const devtoolMetaAds = nicheSeedsForGtmModel("devtool", ["meta_ads"]);
    expect(devtoolMetaAds).toEqual([]);
  });

  it("contains zero em-dashes, en-dashes, sparkles, or private customer contact data", () => {
    const serialized = JSON.stringify(TREND_NICHE_SEED_CATALOG);
    expect(serialized).not.toContain("\u2014");
    expect(serialized).not.toContain("\u2013");
    expect(serialized).not.toContain(String.fromCodePoint(0x2728));
    expect(serialized).not.toContain("@");
  });
});
