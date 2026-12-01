import { z } from "@hono/zod-openapi";
import { seoIdSchema } from "./seo-page.schema";

export const seoReviewTargetSchema = z
  .strictObject({
    kind: z.enum([
      "finding",
      "plan_step",
      "page_speed",
      "discovery_action",
      "property_suggestion",
      "site_target",
      "strategy_action",
    ]),
    observationId: seoIdSchema,
    targetId: z.string().min(1).max(12_000),
  })
  .openapi("ProjectSeoReviewTarget");

export const SEO_DISMISSAL_REASON_MAX_LENGTH = 280;

export const seoDismissalReasonSchema = z
  .string()
  .trim()
  .min(1)
  .max(SEO_DISMISSAL_REASON_MAX_LENGTH)
  .describe(
    "Optional short note on why the owner dismissed this. Authorized viewers of the same audit see it when the dismissal is shared.",
  );

export const seoReviewDismissalSchema = seoReviewTargetSchema
  .extend({ reason: seoDismissalReasonSchema.optional() })
  .openapi("ProjectSeoReviewDismissal");

export type SeoReviewTarget = z.infer<typeof seoReviewTargetSchema>;
