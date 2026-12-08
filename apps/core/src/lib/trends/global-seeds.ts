import type { TrendPlatform } from "@sokosumi/soko-bot";

/**
 * Shared GTM model sentinel for the platform-wide Trend Radar pool stored in
 * `TrendAccountNiche`. Kept distinct from every `CmoGtmModel` value so global
 * platform format-setters never leak into a Project's niche-peer pool.
 */
export const GLOBAL_TREND_GTM_MODEL = "global" as const;

/**
 * Shared niche key for the central platform-wide format-setter pool stored in
 * `TrendAccountNiche` (`isCuratedSeed: true`).
 */
export const GLOBAL_TREND_NICHE_KEY = "global_platform" as const;

export interface GlobalTrendSeedAccount {
  readonly platform: TrendPlatform;
  /** Canonical handle matching `canonicalizeTrendHandle(platform, handle)`. */
  readonly handle: string;
  readonly displayName: string;
  readonly profileUrl: string;
}

/**
 * Curated, brand-agnostic public format-setter catalog polled once centrally
 * and shared across every Cuso on CMO.XYZ.
 *
 * Each platform includes 8 active, high-craft public accounts that regularly
 * pioneer repeatable opening hooks, short-form pacing, carousels, and
 * framework posts so cross-account rising formats (`>= 3` unique accounts)
 * fire reliably across every major organic network from day 0.
 *
 * Contains zero customer data and zero eval-fixture names.
 */
export const GLOBAL_TREND_SEED_ACCOUNTS: readonly GlobalTrendSeedAccount[] = [
  // TikTok (8)
  {
    platform: "tiktok",
    handle: "duolingo",
    displayName: "Duolingo",
    profileUrl: "https://www.tiktok.com/@duolingo",
  },
  {
    platform: "tiktok",
    handle: "shopify",
    displayName: "Shopify",
    profileUrl: "https://www.tiktok.com/@shopify",
  },
  {
    platform: "tiktok",
    handle: "morningbrew",
    displayName: "Morning Brew",
    profileUrl: "https://www.tiktok.com/@morningbrew",
  },
  {
    platform: "tiktok",
    handle: "canva",
    displayName: "Canva",
    profileUrl: "https://www.tiktok.com/@canva",
  },
  {
    platform: "tiktok",
    handle: "figma",
    displayName: "Figma",
    profileUrl: "https://www.tiktok.com/@figma",
  },
  {
    platform: "tiktok",
    handle: "notionhq",
    displayName: "Notion",
    profileUrl: "https://www.tiktok.com/@notionhq",
  },
  {
    platform: "tiktok",
    handle: "ryanair",
    displayName: "Ryanair",
    profileUrl: "https://www.tiktok.com/@ryanair",
  },
  {
    platform: "tiktok",
    handle: "hubspot",
    displayName: "HubSpot",
    profileUrl: "https://www.tiktok.com/@hubspot",
  },

  // X (8 — verified active public accounts with fresh chronological feeds)
  {
    platform: "x",
    handle: "stripe",
    displayName: "Stripe",
    profileUrl: "https://x.com/stripe",
  },
  {
    platform: "x",
    handle: "linear",
    displayName: "Linear",
    profileUrl: "https://x.com/linear",
  },
  {
    platform: "x",
    handle: "vercel",
    displayName: "Vercel",
    profileUrl: "https://x.com/vercel",
  },
  {
    platform: "x",
    handle: "figma",
    displayName: "Figma",
    profileUrl: "https://x.com/figma",
  },
  {
    platform: "x",
    handle: "notionhq",
    displayName: "Notion",
    profileUrl: "https://x.com/notionhq",
  },
  {
    platform: "x",
    handle: "supabase",
    displayName: "Supabase",
    profileUrl: "https://x.com/supabase",
  },
  {
    platform: "x",
    handle: "shopify",
    displayName: "Shopify",
    profileUrl: "https://x.com/shopify",
  },
  {
    platform: "x",
    handle: "canva",
    displayName: "Canva",
    profileUrl: "https://x.com/canva",
  },

  // Instagram (8)
  {
    platform: "instagram",
    handle: "thefutur",
    displayName: "The Futur",
    profileUrl: "https://www.instagram.com/thefutur/",
  },
  {
    platform: "instagram",
    handle: "hubspot",
    displayName: "HubSpot",
    profileUrl: "https://www.instagram.com/hubspot/",
  },
  {
    platform: "instagram",
    handle: "duolingo",
    displayName: "Duolingo",
    profileUrl: "https://www.instagram.com/duolingo/",
  },
  {
    platform: "instagram",
    handle: "notionhq",
    displayName: "Notion",
    profileUrl: "https://www.instagram.com/notionhq/",
  },
  {
    platform: "instagram",
    handle: "canva",
    displayName: "Canva",
    profileUrl: "https://www.instagram.com/canva/",
  },
  {
    platform: "instagram",
    handle: "airbnb",
    displayName: "Airbnb",
    profileUrl: "https://www.instagram.com/airbnb/",
  },
  {
    platform: "instagram",
    handle: "figma",
    displayName: "Figma",
    profileUrl: "https://www.instagram.com/figma/",
  },
  {
    platform: "instagram",
    handle: "morningbrew",
    displayName: "Morning Brew",
    profileUrl: "https://www.instagram.com/morningbrew/",
  },

  // YouTube (8)
  {
    platform: "youtube",
    handle: "veritasium",
    displayName: "Veritasium",
    profileUrl: "https://www.youtube.com/@veritasium",
  },
  {
    platform: "youtube",
    handle: "mkbhd",
    displayName: "Marques Brownlee",
    profileUrl: "https://www.youtube.com/@mkbhd",
  },
  {
    platform: "youtube",
    handle: "aliabdaal",
    displayName: "Ali Abdaal",
    profileUrl: "https://www.youtube.com/@aliabdaal",
  },
  {
    platform: "youtube",
    handle: "ycombinator",
    displayName: "Y Combinator",
    profileUrl: "https://www.youtube.com/@ycombinator",
  },
  {
    platform: "youtube",
    handle: "fireship",
    displayName: "Fireship",
    profileUrl: "https://www.youtube.com/@fireship",
  },
  {
    platform: "youtube",
    handle: "colinandsamir",
    displayName: "Colin and Samir",
    profileUrl: "https://www.youtube.com/@colinandsamir",
  },
  {
    platform: "youtube",
    handle: "thefutur",
    displayName: "The Futur",
    profileUrl: "https://www.youtube.com/@thefutur",
  },
  {
    platform: "youtube",
    handle: "shopify",
    displayName: "Shopify",
    profileUrl: "https://www.youtube.com/@shopify",
  },

  // LinkedIn (8)
  {
    platform: "linkedin",
    handle: "company/stripe",
    displayName: "Stripe",
    profileUrl: "https://www.linkedin.com/company/stripe/",
  },
  {
    platform: "linkedin",
    handle: "company/hubspot",
    displayName: "HubSpot",
    profileUrl: "https://www.linkedin.com/company/hubspot/",
  },
  {
    platform: "linkedin",
    handle: "company/figma",
    displayName: "Figma",
    profileUrl: "https://www.linkedin.com/company/figma/",
  },
  {
    platform: "linkedin",
    handle: "company/notionhq",
    displayName: "Notion",
    profileUrl: "https://www.linkedin.com/company/notionhq/",
  },
  {
    platform: "linkedin",
    handle: "company/canva",
    displayName: "Canva",
    profileUrl: "https://www.linkedin.com/company/canva/",
  },
  {
    platform: "linkedin",
    handle: "company/y-combinator",
    displayName: "Y Combinator",
    profileUrl: "https://www.linkedin.com/company/y-combinator/",
  },
  {
    platform: "linkedin",
    handle: "company/linearapp",
    displayName: "Linear",
    profileUrl: "https://www.linkedin.com/company/linearapp/",
  },
  {
    platform: "linkedin",
    handle: "company/shopify",
    displayName: "Shopify",
    profileUrl: "https://www.linkedin.com/company/shopify/",
  },
];

/** Returns global platform format-setter seeds, optionally filtered by platforms. */
export function globalTrendSeedAccountsForPlatforms(
  platforms?: readonly TrendPlatform[],
): readonly GlobalTrendSeedAccount[] {
  if (!platforms || platforms.length === 0) {
    return GLOBAL_TREND_SEED_ACCOUNTS;
  }
  const wanted = new Set<TrendPlatform>(platforms);
  return GLOBAL_TREND_SEED_ACCOUNTS.filter((seed) => wanted.has(seed.platform));
}
