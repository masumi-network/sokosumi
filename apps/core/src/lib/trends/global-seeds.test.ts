import { CMO_GTM_MODELS, type TrendPlatform } from "@sokosumi/soko-bot";
import { describe, expect, it } from "vitest";
import {
  canonicalizeTrendHandle,
  PLATFORM_URL_HOSTS,
  sanitizeHttpUrl,
} from "@/clients/trend-providers/normalize";
import {
  GLOBAL_TREND_GTM_MODEL,
  GLOBAL_TREND_NICHE_KEY,
  GLOBAL_TREND_SEED_ACCOUNTS,
} from "./global-seeds.js";

const CORE_ORGANIC_PLATFORMS: readonly TrendPlatform[] = [
  "tiktok",
  "x",
  "instagram",
  "youtube",
  "linkedin",
];

describe("global-seeds", () => {
  it("uses a global GTM sentinel distinct from all CMO_GTM_MODELS", () => {
    expect(
      (CMO_GTM_MODELS as readonly string[]).includes(GLOBAL_TREND_GTM_MODEL),
    ).toBe(false);
    expect(GLOBAL_TREND_NICHE_KEY).toBe("global_platform");
  });

  it("covers every core organic platform with >= 6 unique canonical accounts", () => {
    const seen = new Set<string>();
    const counts = new Map<TrendPlatform, number>();

    for (const seed of GLOBAL_TREND_SEED_ACCOUNTS) {
      const canonical = canonicalizeTrendHandle(seed.platform, seed.handle);
      expect(canonical).toBe(seed.handle);

      const url = sanitizeHttpUrl(seed.profileUrl, {
        allowedHosts: PLATFORM_URL_HOSTS[seed.platform],
        httpsOnly: true,
      });
      expect(url).toBeTruthy();
      expect(seed.displayName.trim().length).toBeGreaterThan(0);

      const key = `${seed.platform}:${seed.handle}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);

      counts.set(seed.platform, (counts.get(seed.platform) ?? 0) + 1);
    }

    for (const platform of CORE_ORGANIC_PLATFORMS) {
      expect(counts.get(platform) ?? 0).toBeGreaterThanOrEqual(6);
    }
  });
});
