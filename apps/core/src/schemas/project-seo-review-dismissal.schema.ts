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

export type SeoReviewTarget = z.infer<typeof seoReviewTargetSchema>;
