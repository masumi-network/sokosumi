import { z } from "@hono/zod-openapi";
import { ReferenceImageReviewStatus } from "@sokosumi/database";

import { dateTimeSchema } from "@/helpers/datetime";
import { REVIEW_FLAGS } from "@/lib/reference-library/review-priority";

export const referenceImageReviewStatusSchema = z
  .enum(ReferenceImageReviewStatus)
  .openapi("ReferenceImageReviewStatus");

export const referenceImageReviewFlagSchema = z
  .enum(REVIEW_FLAGS)
  .openapi("ReferenceImageReviewFlag");

const reviewPrioritySchema = z.coerce.number().int().min(1).max(4);

export const adminReferenceImageListQuerySchema = z.object({
  status: referenceImageReviewStatusSchema.default("PENDING").openapi({
    param: { name: "status", in: "query" },
    description:
      "Review status to list (default PENDING). Pending cards come in review order, the others newest review first.",
  }),
  priority: reviewPrioritySchema.optional().openapi({
    param: { name: "priority", in: "query" },
    description:
      "Only this review priority: 1 review first .. 4 out of the agent loop.",
  }),
  kind: z
    .string()
    .min(1)
    .max(40)
    .optional()
    .openapi({
      param: { name: "kind", in: "query" },
      description: "Only this kind of print, e.g. poster.",
    }),
  flag: referenceImageReviewFlagSchema.optional().openapi({
    param: { name: "flag", in: "query" },
    description: "Only images the priority scan flagged with this.",
  }),
  cursor: z
    .string()
    .uuid()
    .optional()
    .openapi({
      param: { name: "cursor", in: "query" },
      description: "Image id from the previous page's nextCursor.",
    }),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(24)
    .openapi({
      param: { name: "limit", in: "query" },
      description: "Images per page (default 24, max 100).",
      example: 24,
    }),
});

export const adminReferenceImageSchema = z
  .object({
    id: z.string().uuid(),
    /** A short-lived signed read URL; null where the library store is not set up. */
    imageUrl: z.string().nullable(),
    width: z.number().int(),
    height: z.number().int(),
    title: z.string(),
    maker: z.string(),
    date: z.string(),
    source: z.string(),
    credit: z.string(),
    kind: z.string(),
    era: z.string(),
    description: z.string(),
    technique: z.string(),
    textAmount: z.string(),
    usable: z.number().int(),
    reviewPriority: z.number().int(),
    reviewFlags: z.array(z.string()),
    reviewStatus: referenceImageReviewStatusSchema,
    reviewedAt: dateTimeSchema.nullable(),
    reviewedBy: z.object({ id: z.string(), name: z.string() }).nullable(),
  })
  .openapi("AdminReferenceImage");

export const adminReferenceImageListSchema = z.array(adminReferenceImageSchema);

export const adminReferenceImageClaimBodySchema = z
  .object({
    limit: z.number().int().min(1).max(50).default(20),
    priorities: z
      .array(z.number().int().min(1).max(4))
      .min(1)
      .max(4)
      .default([1, 2, 3]),
    kind: z.string().min(1).max(40).optional(),
  })
  .openapi("AdminReferenceImageClaimBody");

export const adminReferenceImageReviewBodySchema = z
  .object({
    ids: z.array(z.string().uuid()).min(1).max(100),
    status: referenceImageReviewStatusSchema,
  })
  .openapi("AdminReferenceImageReviewBody");

export const adminReferenceImageReviewResultSchema = z
  .object({
    status: referenceImageReviewStatusSchema,
    updated: z.number().int().min(0),
  })
  .openapi("AdminReferenceImageReviewResult");

const statusCountsSchema = z
  .object({
    PENDING: z.number().int(),
    KEPT: z.number().int(),
    UNSURE: z.number().int(),
    REMOVED: z.number().int(),
  })
  .openapi("ReferenceImageReviewStatusCounts");

export const adminReferenceImageSummarySchema = z
  .object({
    total: z.number().int(),
    /** Images the agent can still be offered. */
    inLoop: z.number().int(),
    byStatus: statusCountsSchema,
    byPriority: z.array(
      z.object({
        priority: z.number().int(),
        counts: statusCountsSchema,
        /** Removed out of reviewed (kept, unsure or removed); null before any review. */
        removalRate: z.number().min(0).max(1).nullable(),
      }),
    ),
  })
  .openapi("AdminReferenceImageSummary");

/** A card as the service builds it, before the response schema formats its dates. */
export type AdminReferenceImage = Omit<
  z.infer<typeof adminReferenceImageSchema>,
  "reviewedAt"
> & { reviewedAt: Date | null };
export type AdminReferenceImageSummary = z.infer<
  typeof adminReferenceImageSummarySchema
>;
