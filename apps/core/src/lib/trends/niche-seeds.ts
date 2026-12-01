import type {
  CmoGtmModel,
  TrendFormatArchetype,
  TrendPlatform,
} from "@sokosumi/soko-bot";

/**
 * Curated, brand-agnostic public niche seed descriptor used to bootstrap
 * discovery and rising-format clustering for a Cuso Project's business model.
 * Contains zero customer data and zero eval-fixture names.
 */
export interface TrendNicheSeed {
  /** Stable lowercase snake_case slug matching `TrendAccountNiche.nicheKey`. */
  nicheKey: string;
  /** GTM archetype this niche maps to. */
  gtmModel: CmoGtmModel;
  /** Short plain-English niche label. */
  label: string;
  /** Public topic tags used to discover repeatable niche creator accounts. */
  nicheTags: readonly string[];
  /** Platforms where this niche produces repeatable breakout patterns. */
  platforms: readonly TrendPlatform[];
  /** Public discovery queries for finding high-signal niche accounts or ads. */
  starterQueries: readonly string[];
  /** Content formats commonly breaking out in this niche. */
  watchFormats: readonly TrendFormatArchetype[];
}

/** Curated public niche seed catalog covering 100% of CMO_GTM_MODELS. */
export const TREND_NICHE_SEED_CATALOG: readonly TrendNicheSeed[] = [
  {
    nicheKey: "b2b_enterprise_sales",
    gtmModel: "b2b_sales",
    label: "B2B enterprise sales and deal execution",
    nicheTags: [
      "b2b-sales",
      "enterprise-deals",
      "revenue-leadership",
      "sales-enablement",
    ],
    platforms: ["linkedin", "youtube", "x", "meta_ads"],
    starterQueries: [
      "enterprise sales breakdown carousel",
      "B2B buyer objection walkthrough video",
      "B2B software demo ad library",
    ],
    watchFormats: [
      "carousel_breakdown",
      "long_text_story",
      "talking_head",
      "annotated_screenshot",
    ],
  },
  {
    nicheKey: "b2b_revops_outbound",
    gtmModel: "b2b_sales",
    label: "B2B operations, procurement, and outbound systems",
    nicheTags: [
      "revops",
      "b2b-operations",
      "outbound-playbooks",
      "pipeline-reviews",
    ],
    platforms: ["linkedin", "x", "youtube"],
    starterQueries: [
      "revenue operations teardown thread",
      "B2B workflow architecture carousel",
      "sales process comparison breakdown",
    ],
    watchFormats: [
      "carousel_breakdown",
      "annotated_screenshot",
      "thread_playbook",
      "screen_demo",
    ],
  },
  {
    nicheKey: "b2b_consulting_agencies",
    gtmModel: "b2b_sales",
    label: "B2B advisory, agencies, and professional services",
    nicheTags: [
      "b2b-advisory",
      "client-case-studies",
      "service-delivery",
      "executive-briefs",
    ],
    platforms: ["linkedin", "youtube", "meta_ads"],
    starterQueries: [
      "client turnaround breakdown post",
      "founder advisory talking video",
      "B2B service case study ad",
    ],
    watchFormats: [
      "long_text_story",
      "talking_head",
      "podcast_clip",
      "side_by_side_ad",
    ],
  },
  {
    nicheKey: "plg_workflow_saas",
    gtmModel: "plg_saas",
    label: "Self-serve workflow and productivity software",
    nicheTags: [
      "product-led-saas",
      "workflow-automation",
      "saas-demos",
      "onboarding",
    ],
    platforms: ["x", "linkedin", "youtube", "tiktok", "meta_ads"],
    starterQueries: [
      "SaaS product shortcut screen recording",
      "workflow before and after comparison",
      "self-serve software demo ad",
    ],
    watchFormats: [
      "screen_demo",
      "split_screen",
      "thread_playbook",
      "side_by_side_ad",
    ],
  },
  {
    nicheKey: "plg_analytics_ops",
    gtmModel: "plg_saas",
    label: "Self-serve analytics, finance, and team operations tools",
    nicheTags: [
      "saas-analytics",
      "team-ops",
      "dashboard-workflows",
      "no-code-tools",
    ],
    platforms: ["x", "linkedin", "youtube", "meta_ads"],
    starterQueries: [
      "annotated product teardown post",
      "spreadsheet vs modern workflow demo",
      "ops tool comparison walkthrough",
    ],
    watchFormats: [
      "annotated_screenshot",
      "screen_demo",
      "carousel_breakdown",
      "talking_head",
    ],
  },
  {
    nicheKey: "devtool_cli_infra",
    gtmModel: "devtool",
    label: "Developer tools, CLIs, and cloud infrastructure",
    nicheTags: [
      "devtools",
      "cli-workflows",
      "cloud-infra",
      "engineering-productivity",
    ],
    platforms: ["x", "youtube", "linkedin"],
    starterQueries: [
      "terminal demo short video",
      "architecture benchmark breakdown thread",
      "developer tool release walkthrough",
    ],
    watchFormats: [
      "screen_demo",
      "annotated_screenshot",
      "thread_playbook",
      "talking_head",
    ],
  },
  {
    nicheKey: "devtool_apis_sdks",
    gtmModel: "devtool",
    label: "APIs, SDKs, databases, and engineering platforms",
    nicheTags: [
      "api-design",
      "sdk-examples",
      "open-source-engineering",
      "systems-design",
    ],
    platforms: ["x", "youtube", "linkedin"],
    starterQueries: [
      "code snippet before and after post",
      "systems architecture explainer video",
      "developer onboarding benchmark thread",
    ],
    watchFormats: [
      "annotated_screenshot",
      "screen_demo",
      "thread_playbook",
      "b_roll_voiceover",
    ],
  },
  {
    nicheKey: "d2c_skincare_wellness",
    gtmModel: "d2c_ecom",
    label: "Direct-to-consumer personal care, beauty, and wellness",
    nicheTags: [
      "d2c-wellness",
      "routine-demos",
      "ingredient-explainers",
      "product-proof",
    ],
    platforms: ["tiktok", "instagram", "youtube", "facebook", "meta_ads"],
    starterQueries: [
      "daily routine texture closeup video",
      "ingredient myth busting short video",
      "side by side product comparison ad",
    ],
    watchFormats: [
      "ugc_testimonial",
      "split_screen",
      "text_on_video",
      "side_by_side_ad",
    ],
  },
  {
    nicheKey: "d2c_apparel_lifestyle",
    gtmModel: "d2c_ecom",
    label: "Direct-to-consumer apparel, gear, and lifestyle goods",
    nicheTags: [
      "d2c-apparel",
      "product-styling",
      "unboxing-stories",
      "fit-comparisons",
    ],
    platforms: ["instagram", "tiktok", "facebook", "meta_ads"],
    starterQueries: [
      "three ways to wear styling reel",
      "founder fabric quality breakdown video",
      "apparel fit comparison ad",
    ],
    watchFormats: [
      "b_roll_voiceover",
      "split_screen",
      "carousel_breakdown",
      "side_by_side_ad",
    ],
  },
  {
    nicheKey: "d2c_home_hardware",
    gtmModel: "d2c_ecom",
    label: "Consumer hardware, kitchen, and home upgrades",
    nicheTags: [
      "home-goods",
      "consumer-hardware",
      "problem-solution-demo",
      "durability-tests",
    ],
    platforms: ["tiktok", "instagram", "youtube", "facebook", "meta_ads"],
    starterQueries: [
      "problem to solution hardware demo",
      "real world durability test short video",
      "home upgrade before and after ad",
    ],
    watchFormats: [
      "split_screen",
      "b_roll_voiceover",
      "ugc_testimonial",
      "side_by_side_ad",
    ],
  },
  {
    nicheKey: "local_hospitality_food",
    gtmModel: "local_service",
    label: "Local restaurants, cafes, bakeries, and hospitality",
    nicheTags: [
      "local-food",
      "behind-the-counter",
      "seasonal-menu",
      "neighborhood-stories",
    ],
    platforms: ["instagram", "tiktok", "facebook", "meta_ads"],
    starterQueries: [
      "kitchen prep behind the scenes reel",
      "owner story neighborhood cafe video",
      "local weekend special visual ad",
    ],
    watchFormats: [
      "b_roll_voiceover",
      "text_on_video",
      "talking_head",
      "carousel_breakdown",
    ],
  },
  {
    nicheKey: "local_clinics_wellness",
    gtmModel: "local_service",
    label: "Local clinics, dental, fitness studios, and personal care",
    nicheTags: [
      "local-clinics",
      "fitness-studios",
      "patient-education",
      "first-visit-tour",
    ],
    platforms: ["instagram", "facebook", "tiktok", "youtube", "meta_ads"],
    starterQueries: [
      "practitioner myth busting short video",
      "first visit walkthrough clinic reel",
      "local studio intro offer ad",
    ],
    watchFormats: [
      "talking_head",
      "b_roll_voiceover",
      "carousel_breakdown",
      "ugc_testimonial",
    ],
  },
  {
    nicheKey: "local_home_trades",
    gtmModel: "local_service",
    label: "Local home services, renovation, and skilled trades",
    nicheTags: [
      "home-services",
      "before-after-projects",
      "maintenance-tips",
      "local-craft",
    ],
    platforms: ["facebook", "instagram", "youtube", "tiktok", "meta_ads"],
    starterQueries: [
      "job site transformation time lapse",
      "homeowner inspection checklist video",
      "local renovation before and after ad",
    ],
    watchFormats: [
      "split_screen",
      "b_roll_voiceover",
      "talking_head",
      "side_by_side_ad",
    ],
  },
  {
    nicheKey: "creator_expert_newsletters",
    gtmModel: "creator_media",
    label: "Independent writers, newsletters, and solo experts",
    nicheTags: [
      "newsletters",
      "deep-dives",
      "solo-experts",
      "visual-frameworks",
    ],
    platforms: ["x", "linkedin", "instagram", "youtube"],
    starterQueries: [
      "framework breakdown carousel post",
      "research thread with annotated chart",
      "solo creator essay clip video",
    ],
    watchFormats: [
      "thread_playbook",
      "carousel_breakdown",
      "single_image_statement",
      "talking_head",
    ],
  },
  {
    nicheKey: "creator_courses_podcasts",
    gtmModel: "creator_media",
    label: "Courses, podcasts, coaching, and paid communities",
    nicheTags: [
      "podcasts",
      "online-courses",
      "creator-education",
      "interview-clips",
    ],
    platforms: ["youtube", "instagram", "tiktok", "x", "meta_ads"],
    starterQueries: [
      "podcast interview punchy clip",
      "student transformation story video",
      "workshop preview short ad",
    ],
    watchFormats: [
      "podcast_clip",
      "talking_head",
      "text_on_video",
      "skit_dialogue",
    ],
  },
];

/** Returns curated public niche seeds for a GTM model, optionally filtered by platforms. */
export function nicheSeedsForGtmModel(
  gtmModel: CmoGtmModel,
  platforms?: readonly TrendPlatform[],
): readonly TrendNicheSeed[] {
  const byModel = TREND_NICHE_SEED_CATALOG.filter(
    (seed) => seed.gtmModel === gtmModel,
  );
  if (!platforms || platforms.length === 0) {
    return byModel;
  }
  const wanted = new Set<TrendPlatform>(platforms);
  return byModel.filter((seed) =>
    seed.platforms.some((platform) => wanted.has(platform)),
  );
}

/** Looks up one curated niche seed by its stable nicheKey. */
export function trendNicheSeedByKey(
  nicheKey: string,
): TrendNicheSeed | undefined {
  return TREND_NICHE_SEED_CATALOG.find((seed) => seed.nicheKey === nicheKey);
}

/** Lists every stable nicheKey registered in the curated seed catalog. */
export function allTrendNicheKeys(): readonly string[] {
  return TREND_NICHE_SEED_CATALOG.map((seed) => seed.nicheKey);
}
