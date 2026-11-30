import { z } from "@hono/zod-openapi";
import { seoWorkspaceQuerySchema } from "./project-seo.schema";
import { reviewKinds } from "./project-seo-action.schema";
import {
  seoDismissalReasonSchema,
  seoReviewTargetSchema,
} from "./project-seo-review-dismissal.schema";
import { seoIdSchema } from "./seo-page.schema";

export const acknowledgeSeoReviewSchema = z
  .strictObject({
    pageId: seoIdSchema,
    view: seoWorkspaceQuerySchema.optional(),
    actionId: z.string().min(1).max(200),
    kind: z.enum(reviewKinds),
    period: z
      .string()
      .regex(/^\d{4}-(?:0[1-9]|1[0-2])$/)
      .optional(),
    baselineObservationId: seoIdSchema,
    observationId: seoIdSchema,
  })
  .openapi("AcknowledgeProjectSeoReviewRequest");

export const setSeoReviewDismissedSchema = z
  .strictObject({
    ...seoReviewTargetSchema.shape,
    additionalFindingIds: z
      .array(seoReviewTargetSchema.shape.targetId)
      .min(1)
      .max(100)
      .optional()
      .describe(
        "Other findings in the same displayed issue. All device findings are updated together.",
      ),
    dismissed: z.boolean(),
    reason: seoDismissalReasonSchema.optional(),
    view: seoWorkspaceQuerySchema.optional(),
  })
  .refine(
    (body) => !body.additionalFindingIds || body.kind === "finding",
    "Only a finding can include device findings",
  )
  .openapi("SetProjectSeoReviewDismissedRequest");
