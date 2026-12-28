import { z } from "@hono/zod-openapi";
import {
  TREND_FORMAT_ARCHETYPES,
  TREND_HOOK_TYPES,
  TREND_PLATFORMS,
  TREND_STATUSES,
} from "@sokosumi/soko-bot";
import { dateTimeSchema } from "@/helpers/datetime";

export const projectTrendsParamsSchema = z.object({
  id: z
    .string()
    .uuid()
    .openapi({ param: { name: "id", in: "path" } }),
});

export const projectTrendSourceParamsSchema = projectTrendsParamsSchema.extend({
  sourceId: z
    .string()
    .uuid()
    .openapi({ param: { name: "sourceId", in: "path" } }),
});

export const projectTrendPostParamsSchema = projectTrendsParamsSchema.extend({
  postId: z
    .string()
    .uuid()
    .openapi({ param: { name: "postId", in: "path" } }),
});

export const projectTrendPlatformSchema = z.enum(TREND_PLATFORMS);
export const projectTrendHookTypeSchema = z.enum(TREND_HOOK_TYPES);
export const projectTrendFormatArchetypeSchema = z.enum(
  TREND_FORMAT_ARCHETYPES,
);
export const projectTrendStatusSchema = z.enum(TREND_STATUSES);

export const projectTrendSourceRoleSchema = z.enum([
  "COMPETITOR",
  "CATEGORY_CREATOR",
  "NICHE_SEED",
]);

export const projectTrendAccountStatusSchema = z.enum([
  "ACTIVE",
  "NOT_FOUND",
  "PRIVATE",
  "PAUSED",
]);

export const projectTrendSourceScopeSchema = z.enum([
  "watchlist",
  "niche_peer",
  "global_platform",
]);

export const projectTrendBreakoutScopeSchema = z.enum([
  "all",
  "global",
  "market",
]);

export const projectTrendAccountSchema = z
  .object({
    id: z.string().uuid(),
    platform: projectTrendPlatformSchema,
    canonicalHandle: z.string(),
    externalAccountId: z.string().nullable(),
    displayName: z.string().nullable(),
    profileUrl: z.string().nullable(),
    followerCount: z.number().nullable(),
    status: projectTrendAccountStatusSchema,
    baselinePostCount: z.number().int(),
    medianPrimary: z.number().nullable(),
    medianSecondary: z.number().nullable(),
    baselineUpdatedAt: dateTimeSchema.nullable(),
    lastPolledAt: dateTimeSchema.nullable(),
    nextPollAt: dateTimeSchema.nullable(),
    consecutiveErrors: z.number().int(),
    nicheKeys: z.array(z.string()),
  })
  .openapi("ProjectTrendAccount");

export const projectTrendSourceSchema = z
  .object({
    id: z.string().uuid(),
    projectId: z.string().uuid(),
    trendAccountId: z.string().uuid(),
    trackedCompetitorId: z.string().uuid().nullable(),
    role: projectTrendSourceRoleSchema,
    addedBy: z.string(),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
    account: projectTrendAccountSchema,
  })
  .openapi("ProjectTrendSource");

export const projectTrendWatchlistSchema = z
  .object({
    sources: z.array(projectTrendSourceSchema),
    maxSources: z.number().int(),
    remainingSlots: z.number().int(),
  })
  .openapi("ProjectTrendWatchlist");

export const projectTrendSourceCreateSchema = z
  .object({
    platform: projectTrendPlatformSchema,
    handle: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .describe(
        "Social handle, channel ID, or profile URL on the chosen platform.",
      ),
    role: projectTrendSourceRoleSchema.optional(),
    displayName: z.string().trim().min(1).max(160).optional(),
    profileUrl: z
      .url({ protocol: /^https?$/ })
      .max(500)
      .optional(),
    nicheKey: z.string().trim().min(1).max(80).optional(),
  })
  .openapi("ProjectTrendSourceCreate");

export const projectTrendSourceRemovedSchema = z
  .object({
    id: z.string().uuid(),
    trendAccountId: z.string().uuid(),
  })
  .openapi("ProjectTrendSourceRemoved");

export const projectTrendBreakoutsQuerySchema = z.object({
  platform: projectTrendPlatformSchema.optional(),
  hookType: projectTrendHookTypeSchema.optional(),
  formatArchetype: projectTrendFormatArchetypeSchema.optional(),
  scope: projectTrendBreakoutScopeSchema.optional(),
  windowDays: z.coerce.number().int().min(1).max(90).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
  includeNichePeers: z.enum(["true", "false"]).optional(),
});

export const projectTrendPatternSchema = z
  .object({
    id: z.string().uuid(),
    patternTitle: z.string(),
    hookType: projectTrendHookTypeSchema,
    formatArchetype: projectTrendFormatArchetypeSchema,
    hookTemplate: z.string(),
    structureSteps: z.array(z.string()),
    visualMechanics: z.string(),
    ctaMechanism: z.string(),
    whyItWorked: z.string(),
    nicheTags: z.array(z.string()),
    isNonRepeatableNoise: z.boolean(),
    extractionModel: z.string(),
    createdAt: dateTimeSchema,
  })
  .openapi("ProjectTrendPattern");

export const projectTrendBreakoutAccountSchema = z
  .object({
    id: z.string().uuid(),
    platform: projectTrendPlatformSchema,
    canonicalHandle: z.string(),
    displayName: z.string().nullable(),
    profileUrl: z.string().nullable(),
    followerCount: z.number().nullable(),
    medianPrimary: z.number().nullable(),
  })
  .openapi("ProjectTrendBreakoutAccount");

export const projectTrendBreakoutSchema = z
  .object({
    id: z.string().uuid(),
    trendAccountId: z.string().uuid(),
    platform: projectTrendPlatformSchema,
    externalPostId: z.string(),
    postUrl: z.string(),
    publishedAt: dateTimeSchema,
    format: z.string(),
    caption: z.string().nullable(),
    thumbnailUrl: z.string().nullable(),
    durationSec: z.number().int().nullable(),
    views: z.number().nullable(),
    likes: z.number().int().nullable(),
    comments: z.number().int().nullable(),
    shares: z.number().int().nullable(),
    saves: z.number().int().nullable(),
    adActiveDays: z.number().int().nullable(),
    adEuReach: z.number().nullable(),
    primaryMetric: z.number().nullable(),
    secondaryMetric: z.number().nullable(),
    primaryMultiple: z.number().nullable(),
    breakoutScore: z.number().nullable(),
    isBreakout: z.boolean(),
    sourceScope: projectTrendSourceScopeSchema,
    account: projectTrendBreakoutAccountSchema,
    pattern: z.union([projectTrendPatternSchema, z.null()]),
  })
  .openapi("ProjectTrendBreakout");

export const projectTrendRisingFormatSchema = z
  .object({
    nicheKey: z.string(),
    platform: projectTrendPlatformSchema,
    formatArchetype: projectTrendFormatArchetypeSchema,
    hookType: projectTrendHookTypeSchema,
    uniqueAccounts: z.number().int(),
    breakoutCountLast14d: z.number().int(),
    breakoutCountPrev14d: z.number().int(),
    velocity: z.number(),
    medianBreakoutScore: z.number(),
    trendStatus: projectTrendStatusSchema,
  })
  .openapi("ProjectTrendRisingFormat");

export const projectTrendBreakoutsResponseSchema = z
  .object({
    breakouts: z.array(projectTrendBreakoutSchema),
    risingFormats: z.array(projectTrendRisingFormatSchema),
  })
  .openapi("ProjectTrendBreakoutsResponse");

export const projectTrendPostDetailSchema = projectTrendBreakoutSchema
  .extend({
    transcript: z.string().nullable(),
    metricsRefreshedAt: dateTimeSchema,
  })
  .openapi("ProjectTrendPostDetail");

export const projectTrendRefreshResponseSchema = z
  .object({
    claimed: z.number().int(),
    polled: z.number().int(),
    postsUpserted: z.number().int(),
    breakoutsDetected: z.number().int(),
    transcriptsFetched: z.number().int(),
    patternsExtracted: z.number().int(),
    extractionErrors: z.number().int(),
    skippedNotConfigured: z.number().int(),
    skippedCircuitOpen: z.number().int(),
    markedNotFound: z.number().int(),
    markedPrivate: z.number().int(),
    paused: z.number().int(),
    failed: z.number().int(),
    skippedCooldown: z.number().int(),
    skippedLeased: z.number().int(),
    skippedInactive: z.number().int(),
  })
  .openapi("ProjectTrendRefreshResponse");

export const projectTrendDiscoverRequestSchema = z
  .object({
    onlyIfNeverSeeded: z
      .boolean()
      .optional()
      .describe(
        "When true, only discovers accounts if this project has never had any watched account (active or removed).",
      ),
  })
  .openapi("ProjectTrendDiscoverRequest");

export const projectTrendDiscoverResponseSchema = z
  .object({
    added: z.number().int(),
    sources: z.array(projectTrendSourceSchema),
    maxSources: z.number().int(),
    remainingSlots: z.number().int(),
  })
  .openapi("ProjectTrendDiscoverResponse");
