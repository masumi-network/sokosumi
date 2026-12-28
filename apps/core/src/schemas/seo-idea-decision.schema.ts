import { z } from "@hono/zod-openapi";

/** Why the SEO bot's rule recommends a keyword idea or not: the first reason that holds, "recommended" when it does. */
export const SEO_IDEA_REASONS = [
  "recommended",
  "needsAssessment",
  "medium",
  "low",
  "difficultyUnknown",
  "competition",
  "gainUnknown",
  "rankUnknown",
  "noGain",
  "smallGain",
] as const;
/** At most this many supporting keywords per content plan. */
export const SEO_CONTENT_PLAN_RELATED_MAX = 2;

/** The SEO bot's decision on one keyword idea. Core stores and shows it; it never computes one. */
export const seoIdeaRecommendationSchema = z.object({
  recommended: z.boolean(),
  reason: z.enum(SEO_IDEA_REASONS),
});
/** Set by the SEO bot on the idea that leads a content plan: whether it closes a Competitor gap, and its supporting keywords. */
export const seoContentPlanSchema = z.object({
  gap: z.boolean(),
  related: z.array(z.string().max(20_000)).max(SEO_CONTENT_PLAN_RELATED_MAX),
});
