import { z } from "@hono/zod-openapi";
import {
  socialPostHumanCallSchema,
  socialPostHumanReviewSchema,
  socialPostReviewActorSchema,
  socialPostReviewHistoryEntrySchema,
} from "@sokosumi/soko-bot";
import { dateTimeSchema } from "@/helpers/datetime";
import { driveFileUploadSessionSchema } from "@/schemas/drive-file.schema";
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

export const adminCmoReviewProjectParamsSchema = z.object({
  projectId: z
    .string()
    .uuid()
    .openapi({
      param: { name: "projectId", in: "path" },
      example: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    }),
});

const reasonSchema = z.string().trim().max(400).optional().openapi({
  description:
    "Why, in a sentence: kept on the post's review history next to who acted.",
});

export const adminCmoReviewActorSchema = socialPostReviewActorSchema.openapi(
  "AdminCmoReviewActor",
);

export const adminCmoReviewHistoryEntrySchema =
  socialPostReviewHistoryEntrySchema.openapi("AdminCmoReviewHistoryEntry");

export const adminCmoReviewHumanCallSchema = socialPostHumanCallSchema.openapi(
  "AdminCmoReviewHumanCall",
);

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
    dueSoon: z.boolean().openapi({
      description: "Goes out within the next 48 hours.",
    }),
    status: socialPostStatusSchema,
    revision: z.number().int().min(0),
    reviewFindings: z.array(z.string()).nullable().openapi({
      description:
        "What Studio's video reviewers still found when no cut passed. The post is held as a draft until it is approved or regenerated.",
    }),
    media: z.array(adminCmoReviewMediaItemSchema),
    humanCall: z.union([adminCmoReviewHumanCallSchema, z.null()]).openapi({
      description:
        "The question the review agent left for a person; any review action closes it.",
    }),
    history: z.array(adminCmoReviewHistoryEntrySchema).openapi({
      description:
        "Earlier review steps, oldest first: who acted, why, and the words or media before and after.",
    }),
  })
  .openapi("AdminCmoReviewQueueItem");

export const adminCmoReviewProjectFacetSchema = z
  .object({
    projectId: z.string().uuid(),
    businessName: z.string(),
    pendingCount: z.number().int().min(0),
    dueSoonCount: z.number().int().min(0),
  })
  .openapi("AdminCmoReviewProjectFacet");

export const adminCmoReviewRemakeSchema = z
  .object({
    id: z.string().uuid(),
    projectId: z.string().uuid(),
    businessName: z.string(),
    provider: z.string(),
    title: z.string(),
    scheduledAt: dateTimeSchema.nullable(),
    target: z.enum(["copy", "visual", "both"]),
    note: z.string().nullable(),
    requestedAt: z.string(),
    requestedBy: z.union([adminCmoReviewActorSchema, z.null()]),
    job: z
      .object({
        status: z.string(),
        step: z.string(),
        active: z.boolean(),
        createdAt: dateTimeSchema,
      })
      .nullable()
      .openapi({
        description:
          "The newest picture or video job the remake started; null until production starts one (or for a words-only remake).",
      }),
  })
  .openapi("AdminCmoReviewRemake");

export const adminCmoReviewQueueResponseSchema = z
  .object({
    items: z.array(adminCmoReviewQueueItemSchema),
    totalPending: z.number().int().min(0),
    dueSoonCount: z.number().int().min(0).openapi({
      description: "Pending posts that go out within the next 48 hours.",
    }),
    laterCount: z.number().int().min(0),
    projects: z.array(adminCmoReviewProjectFacetSchema),
    nextCursor: z.string().uuid().nullable(),
    humanCalls: z.array(adminCmoReviewQueueItemSchema).openapi({
      description:
        "Posts the review agent flagged for a person, whatever their review state. Not repeated in items.",
    }),
    remaking: z.array(adminCmoReviewRemakeSchema).openapi({
      description:
        "Posts sent back to be remade. Each comes back into items once its new words and media are there.",
    }),
  })
  .openapi("AdminCmoReviewQueueResponse");

export const adminCmoReviewApproveRequestSchema = z
  .object({ reason: reasonSchema })
  .openapi("AdminCmoReviewApproveRequest");

export const adminCmoReviewFlagRequestSchema = z
  .object({
    note: z.string().trim().min(1).max(400).openapi({
      description:
        "The decision a person has to make, e.g. 'commercial due today 20:30 UTC: approve, cancel or remake?'",
    }),
  })
  .openapi("AdminCmoReviewFlagRequest");

export const adminCmoReviewFlagResponseSchema = z
  .object({
    id: z.string().uuid(),
    humanCall: adminCmoReviewHumanCallSchema,
  })
  .openapi("AdminCmoReviewFlagResponse");

export const adminCmoReviewCancelResponseSchema = z
  .object({ id: z.string().uuid(), status: socialPostStatusSchema })
  .openapi("AdminCmoReviewCancelResponse");

export const adminCmoReviewStuckResponseSchema = z
  .object({
    projects: z.array(
      z.object({
        projectId: z.string().uuid(),
        businessName: z.string(),
        total: z.number().int().min(0),
        overdueCount: z.number().int().min(0).openapi({
          description:
            "Posts past their time: what Cancel overdue cancels, and what a reconnected account would otherwise send at once.",
        }),
        reasons: z.array(
          z.object({ reason: z.string(), count: z.number().int().min(1) }),
        ),
        posts: z.array(
          z.object({
            id: z.string().uuid(),
            provider: z.string(),
            status: socialPostStatusSchema,
            scheduledAt: dateTimeSchema.nullable(),
            reason: z.string(),
            overdue: z.boolean(),
          }),
        ),
      }),
    ),
    total: z.number().int().min(0),
    truncated: z.boolean(),
    overdueBefore: dateTimeSchema.openapi({
      description:
        "Posts scheduled before this are counted overdue. Pass it to cancel-overdue as `scheduledBefore` to cancel only what this list showed.",
    }),
  })
  .openapi("AdminCmoReviewStuckResponse");

export const adminCmoReviewCancelOverdueRequestSchema = z
  .object({
    scheduledBefore: z.iso.datetime().optional().openapi({
      description:
        "Cancel only posts scheduled before this (the stuck list's `overdueBefore`). Default and latest: 15 minutes before the call.",
    }),
    count: z.number().int().min(1).max(200).optional().openapi({
      description:
        "Cancel at most this many: the count the person confirmed. Default and most: 200.",
    }),
    skipIds: z.array(z.string().uuid()).max(1000).optional().openapi({
      description:
        "Posts that failed to cancel in an earlier call; they are not tried again.",
    }),
  })
  .openapi("AdminCmoReviewCancelOverdueRequest");

export const adminCmoReviewCancelOverdueResponseSchema = z
  .object({
    projectId: z.string().uuid(),
    canceled: z.number().int().min(0),
    failed: z.array(z.object({ id: z.string().uuid(), message: z.string() })),
    scheduledBefore: dateTimeSchema.openapi({
      description: "The cutoff used; pass it again on the next call.",
    }),
    more: z.boolean().openapi({
      description:
        "This call reached its count, so more overdue posts may be left: call again with the same `scheduledBefore`, the remaining count and the failed ids in `skipIds`.",
    }),
  })
  .openapi("AdminCmoReviewCancelOverdueResponse");

export const adminCmoReviewBrandResponseSchema = z
  .object({
    projectId: z.string().uuid(),
    businessName: z.string(),
    websiteUrl: z.string().nullable(),
    briefing: z.string().nullable(),
    summary: z.string().nullable(),
    voice: z.object({
      tone: z.string().nullable(),
      do: z.array(z.string()),
      dont: z.array(z.string()),
      neverSay: z.array(z.string()),
    }),
    strategy: z
      .object({
        month: z.string(),
        summary: z.string(),
        goals: z.array(z.string()),
      })
      .nullable(),
    rules: z.array(z.string()).openapi({
      description:
        "The customer's standing decisions and preferences from Cuso's memory.",
    }),
    rulesUpdatedAt: dateTimeSchema.nullable(),
  })
  .openapi("AdminCmoReviewBrandResponse");

export const adminCmoReviewMediaUploadRequestSchema = z
  .object({
    filename: z.string().trim().min(1).max(255),
    contentType: z.string().min(1).max(255),
    size: z.number().int().positive(),
  })
  .strict()
  .openapi("AdminCmoReviewMediaUploadRequest");

export const adminCmoReviewMediaUploadResponseSchema = z
  .object({
    pathname: z.string(),
    upload: z.union([driveFileUploadSessionSchema, z.null()]).openapi({
      description:
        "Where to PUT the bytes; null when a file of that name is already in the folder.",
    }),
  })
  .openapi("AdminCmoReviewMediaUploadResponse");

export const adminCmoReviewMediaReplaceRequestSchema = z
  .object({
    pathname: z.string().min(1).max(1_000),
    index: z.number().int().min(0).max(19).optional().openapi({
      description: "Replace only this media item; all of it when left out.",
    }),
    reason: reasonSchema,
  })
  .strict()
  .openapi("AdminCmoReviewMediaReplaceRequest");

export const adminCmoReviewMediaReplaceResponseSchema = z
  .object({
    id: z.string().uuid(),
    media: z.array(adminCmoReviewMediaItemSchema),
    approved: z.boolean().openapi({
      description:
        "The post was approved and a person replaced its media, so it stays approved in their name. False: it waits in the queue for review.",
    }),
  })
  .openapi("AdminCmoReviewMediaReplaceResponse");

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
    reason: reasonSchema,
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
    note: z.string().trim().max(400).optional().openapi({
      description:
        "Direction for the remake, e.g. 'text cards only, no people'.",
    }),
    target: z.enum(["copy", "visual", "both"]).default("both"),
    pieceKind: z.enum(["image", "video", "text"]).optional().openapi({
      description:
        "Make the piece another kind on its network: one picture, one video, or words only. Words only remakes the copy; a picture or video remakes the visual.",
    }),
    reason: reasonSchema,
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
