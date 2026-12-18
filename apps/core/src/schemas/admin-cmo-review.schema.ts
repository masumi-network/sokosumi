import { z } from "@hono/zod-openapi";
import { socialPostHumanReviewSchema } from "@sokosumi/soko-bot";
import {
  SOCIAL_POST_FIRST_COMMENT_MAX,
  SOCIAL_POST_TEXT_MAX,
} from "@sokosumi/utils";

import { dateTimeSchema } from "@/helpers/datetime";
import {
  socialPostProviderSchema,
  socialPostStatusSchema,
} from "@/schemas/social-post.schema";

export const adminCmoReviewPostParamsSchema = z.object({
  postId: z
    .string()
    .uuid()
    .openapi({
      param: { name: "postId", in: "path" },
      example: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    }),
});

export const adminCmoReviewQueueQuerySchema = z.object({
  projectId: z
    .string()
    .uuid()
    .optional()
    .openapi({
      param: { name: "projectId", in: "query" },
      description: "Filter queue items to a single CMO Project.",
    }),
  provider: socialPostProviderSchema.optional().openapi({
    param: { name: "provider", in: "query" },
    description: "Filter queue items to a single social network.",
  }),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(50)
    .openapi({
      param: { name: "limit", in: "query" },
      description: "Maximum number of queue items to return (default 50).",
      example: 50,
    }),
  offset: z.coerce
    .number()
    .int()
    .min(0)
    .default(0)
    .openapi({
      param: { name: "offset", in: "query" },
      description:
        "Number of matching queue items to skip before returning results (default 0).",
      example: 0,
    }),
});

export const adminCmoReviewMediaItemSchema = z
  .object({
    url: z.string(),
    mimeType: z.string(),
    kind: z.enum(["image", "gif", "video"]),
  })
  .openapi("AdminCmoReviewMediaItem");

export const adminCmoReviewQueueItemSchema = z
  .object({
    id: z.string().uuid(),
    projectId: z.string().uuid(),
    businessName: z.string(),
    provider: z.string(),
    format: z.string(),
    title: z.string(),
    pillar: z.string().nullable(),
    text: z.string(),
    firstComment: z.string().nullable().optional(),
    scheduledAt: dateTimeSchema.nullable(),
    status: socialPostStatusSchema,
    media: z.array(adminCmoReviewMediaItemSchema),
  })
  .openapi("AdminCmoReviewQueueItem");

export const adminCmoReviewProjectFacetSchema = z
  .object({
    projectId: z.string().uuid(),
    businessName: z.string(),
    pendingCount: z.number().int().min(0),
  })
  .openapi("AdminCmoReviewProjectFacet");

export const adminCmoReviewQueueResponseSchema = z
  .object({
    items: z.array(adminCmoReviewQueueItemSchema),
    totalPending: z.number().int().min(0),
    projects: z.array(adminCmoReviewProjectFacetSchema),
  })
  .openapi("AdminCmoReviewQueueResponse");

export const adminCmoReviewHumanReviewSchema =
  socialPostHumanReviewSchema.openapi("AdminCmoReviewHumanReview");

export const adminCmoReviewApproveResponseSchema = z
  .object({
    id: z.string().uuid(),
    humanReview: adminCmoReviewHumanReviewSchema,
  })
  .openapi("AdminCmoReviewApproveResponse");

export const adminCmoReviewRewriteRequestSchema = z
  .object({
    text: z.string().trim().min(1).max(SOCIAL_POST_TEXT_MAX).optional(),
    firstComment: z
      .string()
      .trim()
      .max(SOCIAL_POST_FIRST_COMMENT_MAX)
      .nullable()
      .optional(),
  })
  .refine(
    (body) => body.text !== undefined || body.firstComment !== undefined,
    { message: "Provide text or firstComment" },
  )
  .openapi("AdminCmoReviewRewriteRequest");

export const adminCmoReviewRewriteResponseSchema = z
  .object({
    id: z.string().uuid(),
    text: z.string(),
    firstComment: z.string().nullable().optional(),
    status: socialPostStatusSchema,
    revision: z.number().int().min(0),
    humanReview: adminCmoReviewHumanReviewSchema,
  })
  .openapi("AdminCmoReviewRewriteResponse");

export const adminCmoReviewRegenerateRequestSchema = z
  .object({
    note: z.string().trim().max(400).optional(),
    target: z.enum(["copy", "visual", "both"]).default("both"),
  })
  .openapi("AdminCmoReviewRegenerateRequest");

export const adminCmoReviewRegenerateResponseSchema = z
  .object({
    id: z.string().uuid(),
    humanReview: adminCmoReviewHumanReviewSchema,
  })
  .openapi("AdminCmoReviewRegenerateResponse");
