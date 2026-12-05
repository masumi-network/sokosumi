import { z } from "zod";
import type { SokoBotVersion } from "./versions/types.js";

/** Platforms supported by CMO Trend Radar discovery, scoring, and extraction. */
export const TREND_PLATFORMS = [
  "tiktok",
  "instagram",
  "x",
  "linkedin",
  "youtube",
  "facebook",
  "meta_ads",
] as const;

export type TrendPlatform = (typeof TREND_PLATFORMS)[number];
export const trendPlatformSchema = z.enum(TREND_PLATFORMS);

/** Canonical opening hook structures extracted from breakout content. */
export const TREND_HOOK_TYPES = [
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

export type TrendHookType = (typeof TREND_HOOK_TYPES)[number];
export const trendHookTypeSchema = z.enum(TREND_HOOK_TYPES);

/** Canonical content format archetypes tracked across platforms. */
export const TREND_FORMAT_ARCHETYPES = [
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

export type TrendFormatArchetype = (typeof TREND_FORMAT_ARCHETYPES)[number];
export const trendFormatArchetypeSchema = z.enum(TREND_FORMAT_ARCHETYPES);

/** Velocity classification for a clustered format and hook pattern. */
export const TREND_STATUSES = ["rising", "steady", "emerging"] as const;
export type TrendStatus = (typeof TREND_STATUSES)[number];
export const trendStatusSchema = z.enum(TREND_STATUSES);

/** Maximum tracked accounts/sources allowed on one Project's trend watchlist. */
export const MAX_PROJECT_TREND_SOURCES = 15;

/**
 * Structured, brand-agnostic pattern extracted from one breakout post or
 * long-running ad. Never copies source brand names, claims, or verbatim text.
 * Aligns 1:1 with the Core `TrendPattern` model columns.
 */
export const trendPatternExtractionSchema = z
  .object({
    patternTitle: z.string().trim().min(1).max(160),
    hookType: trendHookTypeSchema,
    formatArchetype: trendFormatArchetypeSchema,
    hookTemplate: z.string().trim().min(1).max(300),
    structureSteps: z.array(z.string().trim().min(1).max(200)).min(1).max(8),
    visualMechanics: z.string().trim().min(1).max(300),
    ctaMechanism: z.string().trim().min(1).max(240),
    whyItWorked: z.string().trim().min(1).max(400),
    nicheTags: z.array(z.string().trim().min(1).max(48)).max(8),
    isNonRepeatableNoise: z.boolean(),
  })
  .strict();

export type TrendPatternExtraction = z.infer<
  typeof trendPatternExtractionSchema
>;

const trendHandleSchema = z.string().trim().min(1).max(120);
const trendNicheKeySchema = z.string().trim().min(1).max(80);
const trendSourceIdSchema = z.string().trim().min(1).max(120);

const trendWatchlistAddItemSchema = z
  .object({
    platform: trendPlatformSchema,
    handle: trendHandleSchema,
    label: z.string().trim().min(1).max(160).optional(),
    nicheKey: trendNicheKeySchema.optional(),
    profileUrl: z
      .url({ protocol: /^https?$/ })
      .max(500)
      .optional(),
  })
  .strict();

/** Manage one Project's watched accounts (capped at MAX_PROJECT_TREND_SOURCES). */
export const trendWatchlistInputSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("list"),
      platform: trendPlatformSchema.optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("add"),
      sources: z
        .array(trendWatchlistAddItemSchema)
        .min(1)
        .max(MAX_PROJECT_TREND_SOURCES),
    })
    .strict(),
  z
    .object({
      action: z.literal("remove"),
      sourceId: trendSourceIdSchema.optional(),
      platform: trendPlatformSchema.optional(),
      handle: trendHandleSchema.optional(),
    })
    .strict()
    .refine(
      (value) =>
        Boolean(value.sourceId) ||
        (Boolean(value.platform) && Boolean(value.handle)),
      { message: "Pass sourceId or both platform and handle" },
    ),
]);

export type TrendWatchlistInput = z.infer<typeof trendWatchlistInputSchema>;

/** Search extracted breakout patterns across platforms, formats, and niches. */
export const searchTrendPatternsInputSchema = z
  .object({
    query: z.string().trim().min(1).max(200).optional(),
    platforms: z
      .array(trendPlatformSchema)
      .min(1)
      .max(TREND_PLATFORMS.length)
      .optional(),
    hookTypes: z
      .array(trendHookTypeSchema)
      .min(1)
      .max(TREND_HOOK_TYPES.length)
      .optional(),
    formatArchetypes: z
      .array(trendFormatArchetypeSchema)
      .min(1)
      .max(TREND_FORMAT_ARCHETYPES.length)
      .optional(),
    nicheKey: trendNicheKeySchema.optional(),
    trendStatus: trendStatusSchema.optional(),
    days: z.number().int().min(1).max(90).default(30),
    minMultiple: z.number().min(1).max(100).optional(),
    includeNoise: z.boolean().default(false),
    limit: z.number().int().min(1).max(25).default(10),
  })
  .strict();

export type SearchTrendPatternsInput = z.infer<
  typeof searchTrendPatternsInputSchema
>;

/** List recent breakout posts and rising formats for the current Project. */
export const listTrendWhatsNewInputSchema = z
  .object({
    platforms: z
      .array(trendPlatformSchema)
      .min(1)
      .max(TREND_PLATFORMS.length)
      .optional(),
    days: z.number().int().min(1).max(30).default(14),
    includeWatchlist: z.boolean().default(true),
    includeNiche: z.boolean().default(true),
    limit: z.number().int().min(1).max(25).default(10),
  })
  .strict();

export type ListTrendWhatsNewInput = z.infer<
  typeof listTrendWhatsNewInputSchema
>;

/** Read one tracked trend account, its baseline medians, and recent posts. */
export const readTrendAccountInputSchema = z
  .object({
    sourceId: trendSourceIdSchema.optional(),
    platform: trendPlatformSchema.optional(),
    handle: trendHandleSchema.optional(),
    recentLimit: z.number().int().min(1).max(30).default(10),
  })
  .strict()
  .refine(
    (value) =>
      Boolean(value.sourceId) ||
      (Boolean(value.platform) && Boolean(value.handle)),
    { message: "Pass sourceId or both platform and handle" },
  );

export type ReadTrendAccountInput = z.infer<typeof readTrendAccountInputSchema>;

/** List structured breakout posts and rising format clusters for the current Project. */
export const readTrendBreakoutsInputSchema = z
  .object({
    platform: trendPlatformSchema.optional(),
    hookType: trendHookTypeSchema.optional(),
    formatArchetype: trendFormatArchetypeSchema.optional(),
    windowDays: z.number().int().min(1).max(90).default(14),
    includeNichePeers: z.boolean().default(true),
    limit: z.number().int().min(1).max(25).default(10),
  })
  .strict();

export type ReadTrendBreakoutsInput = z.infer<
  typeof readTrendBreakoutsInputSchema
>;

/** Read one recorded trend post with its metrics and extracted pattern. */
export const readTrendPostInputSchema = z
  .object({
    postId: z.uuid(),
    includeTranscript: z.boolean().default(true),
  })
  .strict();

export type ReadTrendPostInput = z.infer<typeof readTrendPostInputSchema>;

/** Whether a Cuso version opts into CMO Trend Radar and the trend-adaptation playbook. */
export function cmoUsesTrendRadar(
  version: Pick<SokoBotVersion, "profile" | "trendRadar">,
): boolean {
  return version.profile === "cmo" && version.trendRadar === true;
}

/** Whether a Cuso version opts into managing the Trend Radar watchlist from chat. */
export function cmoUsesTrendWatchlistChat(
  version: Pick<SokoBotVersion, "profile" | "trendWatchlistChat">,
): boolean {
  return version.profile === "cmo" && version.trendWatchlistChat === true;
}
