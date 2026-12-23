import { z } from "@hono/zod-openapi";
import { socialPostHumanReviewSchema } from "@sokosumi/soko-bot";
import { dateTimeSchema } from "@/helpers/datetime";
import {
  socialPostFirstCommentSchema,
  socialPostProviderSchema,
  socialPostStatusSchema,
  socialPostTextSchema,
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
  cursor: z
    .string()
    .uuid()
    .optional()
    .openapi({
      param: { name: "cursor", in: "query" },
      description: "Post id cursor from the previous page's nextCursor.",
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
    /** Core's own count, as the network counts (X: weighted, each link 23). */
    textLength: z.number().int().min(0).openapi({
      description:
        "Length of text as the network counts it: on X weighted characters with each link counted as 23, the count Core enforces on rewrite. Use this instead of counting yourself.",
    }),
    textLimit: z.number().int().positive().nullable().openapi({
      description:
        "Most characters the post's account allows (X: 280, or 25,000 with Premium); null for an unknown network.",
    }),
    firstComment: z.string().nullable(),
    scheduledAt: dateTimeSchema.nullable(),
    status: socialPostStatusSchema,
    reviewFindings: z.array(z.string()).nullable().openapi({
      description:
        "What Studio's video reviewers still found when no cut passed. The post is held as a draft until it is approved or regenerated.",
    }),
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
    nextCursor: z.string().uuid().nullable(),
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
    text: socialPostTextSchema
      .refine((value) => value.length > 0, {
        message: "Text is required",
      })
      .optional(),
    firstComment: socialPostFirstCommentSchema.nullable().optional(),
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
    firstComment: z.string().nullable(),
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

export const adminCmoReviewRespaceRequestSchema = z
  .object({
    projectId: z.string().uuid().optional().openapi({
      description: "Only this CMO Project; every live Cuso's when left out.",
    }),
    apply: z.boolean().default(false).openapi({
      description: "Move the posts. Without it, only the plan comes back.",
    }),
  })
  .openapi("AdminCmoReviewRespaceRequest");

export const adminCmoReviewRespaceResponseSchema = z
  .object({
    checked: z.number().int().min(0),
    moves: z.array(
      z.object({
        id: z.string().uuid(),
        projectId: z.string().uuid(),
        projectName: z.string(),
        provider: z.string(),
        status: socialPostStatusSchema,
        from: dateTimeSchema,
        to: dateTimeSchema,
        reason: z.string(),
        applied: z.boolean(),
        error: z.string().nullable(),
      }),
    ),
  })
  .openapi("AdminCmoReviewRespaceResponse");
