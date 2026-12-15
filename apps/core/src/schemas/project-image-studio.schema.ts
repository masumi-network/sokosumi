import { z } from "@hono/zod-openapi";
import {
  commercialVideoBriefSchema,
  SOKO_BOT_VOICEOVER_VOICES,
} from "@sokosumi/soko-bot";
import {
  MAX_STUDIO_HEADLINE_LENGTH,
  SHORT_VIDEO_FORMATS,
  SHORT_VIDEO_LAUNCH_DATE_MAX_LENGTH,
  SHORT_VIDEO_MAX_PICTURES,
  studioImageIntentSchema,
  studioPlacementRatios,
  studioPlacementSchema,
  TALKING_VIDEO_SCRIPT_MAX_LENGTH,
  TALKING_VIDEO_SCRIPT_MIN_LENGTH,
  VIDEO_SHAPES,
} from "@sokosumi/utils";
import { LIMITS } from "@/config/constants";
import { dateTimeSchema } from "@/helpers/datetime";
import { IMAGE_JOB_FAILURE_REASONS } from "@/lib/image-studio/failure-reason";
import {
  IMAGE_ASPECT_RATIOS,
  IMAGE_OUTPUT_FORMATS,
  IMAGE_PROVIDER_FIELDS,
  IMAGE_RESOLUTIONS,
} from "@/lib/image-studio/image-model";
import { IMAGE_PROMPT_MAX_LENGTH } from "@/lib/image-studio/request-validation";
import { DEFAULT_TALKING_VIDEO_VOICE } from "@/lib/image-studio/talking-video";
import {
  VIDEO_ASPECT_RATIOS,
  VIDEO_DURATIONS_SECONDS,
} from "@/lib/image-studio/video-model";
import {
  imageStudioRouteSchema,
  studioRouterArmSchema,
} from "./image-studio-route.schema";
import { studioLogoPositionSchema } from "./studio-logo-position.schema";
import { studioProductIdentitySchema } from "./studio-product.schema";

export const IMAGE_JOB_STATUSES = [
  "PENDING",
  "SUBMITTING",
  "QUEUED",
  "RUNNING",
  "SUCCEEDED",
  "FAILED",
  "CANCELED",
  "SUBMISSION_UNCERTAIN",
  "ORPHANED",
] as const;

export const imageStudioProjectParamsSchema = z.object({
  id: z
    .string()
    .uuid()
    .openapi({
      param: { name: "id", in: "path" },
      example: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
    }),
});

export const imageStudioAssetParamsSchema =
  imageStudioProjectParamsSchema.extend({
    assetId: z
      .string()
      .uuid()
      .openapi({
        param: { name: "assetId", in: "path" },
        example: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      }),
  });

export const studioAdPlacementRatioSchema = z
  .enum(["1:1", "4:5", "9:16", "16:9"])
  .openapi("StudioAdPlacementRatio");

export const imageStudioAssetContentQuerySchema = z.object({
  logo: studioLogoPositionSchema.optional(),
  placement: studioAdPlacementRatioSchema.optional(),
  download: z.enum(["true"]).optional(),
});

export type StudioAdPlacementRatio = z.infer<
  typeof studioAdPlacementRatioSchema
>;
export type StudioLogoPosition = z.infer<typeof studioLogoPositionSchema>;

export const imageStudioCaptionSchema = z
  .object({
    text: z.string().min(1).max(500),
  })
  .openapi("ProjectImageStudioCaption");

export const imageStudioJobParamsSchema = imageStudioProjectParamsSchema.extend(
  {
    jobId: z
      .string()
      .uuid()
      .openapi({
        param: { name: "jobId", in: "path" },
        example: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      }),
  },
);

export const imageStudioSettingsSchema = z
  .object({
    aspectRatio: z.enum(IMAGE_ASPECT_RATIOS).default("1:1"),
    resolution: z.enum(IMAGE_RESOLUTIONS).default("1K"),
    outputFormat: z.enum(IMAGE_OUTPUT_FORMATS).default("png"),
    seed: z.number().int().min(0).max(2_147_483_647).nullable().default(null),
  })
  .openapi("ProjectImageSettings");

/** What a video was made with. The video counterpart of `settings`. */
export const imageStudioVideoSettingsSchema = z
  .object({
    aspectRatio: z.string(),
    durationSeconds: z.number().int().min(1),
    /** The provider's own resolution value, e.g. `768P` or `720p`. */
    resolution: z.string(),
  })
  .openapi("ProjectVideoSettings");

/** Who speaks a talking video. A null presenter is the requester's own photo. */
export const imageStudioTalkingVideoSchema = z
  .object({
    voice: z.string(),
    presenterId: z.string().nullable(),
    languageCode: z.string(),
    /** The middle of the video shows the Project's website. */
    siteShots: z.boolean(),
    /** A generated clip plays in the hook. */
    broll: z.boolean(),
    /** Generated music plays under the voice. */
    music: z.boolean(),
    /** A short without a presenter, in this format. Null for a presenter video. */
    format: z.union([z.enum(SHORT_VIDEO_FORMATS), z.null()]),
    /** The shape this video is cut in. */
    shape: z.enum(VIDEO_SHAPES),
    /**
     * The job this shape was cut from, or null for the first shape of a
     * video. Each other shape is its own job, made once the first is
     * delivered, from the same paid parts, at no extra cost.
     */
    sourceJobId: z.string().nullable(),
  })
  .openapi("ProjectTalkingVideo");

/**
 * The shapes to cut a video in: 9:16 (TikTok, Reels, Shorts), 4:5
 * (Instagram and Facebook feed), 1:1 (square) or 16:9 (YouTube, LinkedIn and
 * X on a desktop). Omitted, 9:16 alone. The first in that order is made and
 * charged; each other shape is its own job, cut from the same voice,
 * presenter, B-roll and music once the first is delivered, at no extra cost.
 * A shape the kind of video does not read well in (a website tour in 1:1) is
 * left out.
 */
const videoShapesSchema = z
  .array(z.enum(VIDEO_SHAPES))
  .min(1)
  .max(VIDEO_SHAPES.length)
  .optional();

export const IMAGE_STUDIO_MEDIA_TYPES = ["IMAGE", "VIDEO"] as const;

export const studioHeadlineTextSchema = z
  .string()
  .min(1)
  .max(MAX_STUDIO_HEADLINE_LENGTH)
  .refine((value) => value.trim().length > 0);

export const saveStudioAdHeadlineSchema = z
  .object({ text: studioHeadlineTextSchema.nullable() })
  .openapi("SaveStudioAdHeadline");

export const studioAdHeadlineSchema = saveStudioAdHeadlineSchema
  .extend({ revision: z.number().int().nonnegative() })
  .openapi("StudioAdHeadline");

export type StudioAdHeadline = z.infer<typeof studioAdHeadlineSchema>;

export const studioFeedbackReasonSchema = z.enum([
  "off-brand",
  "bad text",
  "wrong product",
  "ugly",
  "great",
]);

export type StudioFeedbackReason = z.infer<typeof studioFeedbackReasonSchema>;

export const setStudioAssetFeedbackSchema = z
  .object({
    thumb: z.union([z.literal(1), z.literal(-1), z.null()]),
    reasons: z.array(studioFeedbackReasonSchema).max(5).optional(),
    comment: z.string().trim().max(500).nullable().optional(),
  })
  .openapi("SetStudioAssetFeedback");

export const studioAssetRatingSchema = z
  .object({
    myThumb: z.union([z.literal(1), z.literal(-1), z.null()]),
    myReasons: z.array(studioFeedbackReasonSchema),
    myComment: z.string().nullable(),
    thumbsUp: z.number().int().nonnegative(),
    thumbsDown: z.number().int().nonnegative(),
    score: z.number(),
  })
  .openapi("StudioAssetRating");

export type StudioAssetRating = z.infer<typeof studioAssetRatingSchema>;

export const recordStudioAssetEventSchema = z
  .object({ type: z.literal("viewed_lightbox") })
  .openapi("RecordStudioAssetEvent");

export const imageStudioAssetSchema = z
  .object({
    id: z.string().uuid(),
    projectId: z.string().uuid(),
    /** The owning project's name, so a workspace-wide gallery can label it. */
    projectName: z.string(),
    product: studioProductIdentitySchema.optional(),
    batchId: z.uuid().optional(),
    headline: studioAdHeadlineSchema.optional(),
    lettering: z.enum(["overlay", "ideogram"]).default("overlay"),
    rootId: z.string().uuid(),
    parentId: z.string().uuid().nullable(),
    version: z.number().int().min(1),
    prompt: z.string(),
    model: z.string(),
    width: z.number().int().min(0),
    height: z.number().int().min(0),
    bytes: z.number().int().min(0),
    contentType: z.string(),
    /** A video plays in place and attaches to Social as a video. */
    mediaType: z.enum(IMAGE_STUDIO_MEDIA_TYPES),
    /** How the video was made. Null for an image. */
    video: z.union([imageStudioVideoSettingsSchema, z.null()]),
    /** Shows a lifelike generated person, so publishing it carries an AI label. */
    aiGenerated: z.boolean().optional(),
    createdAt: dateTimeSchema,
    jobId: z.string().uuid(),
    /**
     * The provider input this version was made with, so a variation can be
     * asked for on the same terms. Without it the client had to guess, and a
     * landscape 2K original quietly came back square and 1K.
     */
    settings: imageStudioSettingsSchema,
    /**
     * Where the bytes are served from. Always a Core route: the stored object
     * is private and has no URL a client could fetch directly.
     */
    contentPath: z.string(),
  })
  .extend(studioAssetRatingSchema.shape)
  .openapi("ProjectImageAsset");

export const imageStudioJobSchema = z
  .object({
    id: z.string().uuid(),
    projectId: z.string().uuid(),
    status: z.enum(IMAGE_JOB_STATUSES),
    kind: z.enum([
      "GENERATE",
      "EDIT",
      "TEXT_TO_VIDEO",
      "IMAGE_TO_VIDEO",
      "TALKING_VIDEO",
    ]),
    model: z.string(),
    prompt: z.string(),
    templateId: z.string().optional(),
    creativeDirection: z.string().optional(),
    variationIndex: z.number().int().nonnegative().max(2147483647).optional(),
    /**
     * What this job asked the provider for, so a retry can ask the same. For a
     * video only `aspectRatio` is meaningful; read `video` instead.
     */
    settings: imageStudioSettingsSchema,
    /** A video job's own settings. Null for an image job. */
    video: z.union([imageStudioVideoSettingsSchema, z.null()]),
    /** Who speaks a talking video, and how. Its script is `prompt`. */
    talkingVideo: imageStudioTalkingVideoSchema.optional(),
    /** The versions it referenced, so a retry keeps every one of them. */
    referenceAssetIds: z.array(z.string().uuid()),
    brandReferenceCount: z
      .number()
      .int()
      .min(0)
      .max(LIMITS.IMAGE_STUDIO_MAX_REFERENCES_PER_JOB)
      .optional(),
    referenceFileIds: z.array(z.string().uuid()).optional(),
    exportHeadline: studioHeadlineTextSchema.optional(),
    useProductCutout: z.boolean().optional(),
    lettering: z.enum(["overlay", "ideogram"]).default("overlay"),
    product: studioProductIdentitySchema.optional(),
    /**
     * One sentence a person can read, written by the studio. Never the
     * provider's own words: a raw transport string is not something anybody can
     * act on, so it goes to the server log instead.
     */
    error: z.string().nullable(),
    /**
     * The stable reason a client should branch on and translate. Prefer it over
     * `error`, which is an English fallback.
     *
     * Null for a job that failed before the studio recorded a reason, and for the
     * one outage case whose own wording says more than a code could — fall back
     * to `error` there. `unknown` means this API saw a code it does not know,
     * which is how a newer Core stays readable by an older client.
     */
    failureReason: z.enum(IMAGE_JOB_FAILURE_REASONS).nullable(),
    parentAssetId: z.string().uuid().nullable(),
    assetId: z.string().uuid().nullable(),
    createdAt: dateTimeSchema,
    submittedAt: dateTimeSchema.nullable(),
    settledAt: dateTimeSchema.nullable(),
    /**
     * Set once the provider accepted a cancellation request. Not the same as
     * the job being over: fal may accept a cancellation and finish anyway, so
     * a job can carry this and still produce a version.
     */
    cancelRequestedAt: dateTimeSchema.nullable(),
    /**
     * True only for a submission whose outcome is unknown. A client must not
     * offer a one-click retry for these without saying that it may be charged
     * a second time.
     */
    retryMayDuplicateCharge: z.boolean(),
    /**
     * What this generation cost, in the same user-facing decimal the rest of the
     * API uses.
     *
     * The studio charges on delivery, so this is **null until there is an image**
     * — including for a job that failed, which costs nothing. A client that wants
     * to show a price before then computes it from the catalog with
     * `creditsPerImageCents`, the same way the composer's estimate does.
     */
    credits: z.number().nullable(),
    /**
     * @deprecated Always false. The studio charges on delivery, so a failed
     * generation moves no money and there is nothing to refund. Kept for one
     * release so clients can drop their refunded branch; read `credits` instead.
     */
    refunded: z.boolean(),
  })
  .openapi("ProjectImageJob");

export const imageStudioSessionSchema = z
  .object({
    id: z.string().uuid(),
    eveSessionId: z.string(),
    title: z.string().nullable(),
    createdByUserId: z.string(),
    lastActivityAt: dateTimeSchema,
    createdAt: dateTimeSchema,
  })
  .openapi("ProjectImageSession");

export const createImageJobRequestSchema = z
  .object({
    /** Repeat the approved lettering step on an existing backdrop. */
    letterExistingBackdrop: z.boolean().optional(),
    prompt: z.string().trim().min(1).max(IMAGE_PROMPT_MAX_LENGTH),
    templateId: z.string().trim().min(1).max(100).optional(),
    creativeDirection: z.string().trim().min(1).max(100).optional(),
    /** Zero-based index of the ad variation guidance included in the prompt. */
    variationIndex: z.number().int().nonnegative().max(2147483647).optional(),
    product: studioProductIdentitySchema.optional(),
    batchId: z.uuid().optional(),
    exportHeadline: studioHeadlineTextSchema.optional(),
    useProductCutout: z.boolean().optional(),
    lettering: z.enum(["overlay", "ideogram"]).optional(),
    settings: imageStudioSettingsSchema.optional(),
    referenceAssetIds: z.array(z.string().uuid()).max(4).default([]),
    brandReferenceCount: z
      .number()
      .int()
      .min(0)
      .max(LIMITS.IMAGE_STUDIO_MAX_REFERENCES_PER_JOB)
      .optional(),
    referenceFileIds: z
      .array(z.string().uuid())
      .max(LIMITS.IMAGE_STUDIO_MAX_REFERENCES_PER_JOB)
      .optional(),
    parentAssetId: z.string().uuid().nullable().default(null),
    sessionId: z.string().uuid().nullable().default(null),
    /**
     * Replay guard. The same key in the same project always returns the same
     * job, so a client that never saw the response can retry safely.
     */
    idempotencyKey: z.string().trim().min(8).max(200),
  })
  .openapi("CreateProjectImageJobRequest");

export const createVideoJobRequestSchema = z
  .object({
    prompt: z.string().trim().min(1).max(IMAGE_PROMPT_MAX_LENGTH),
    /** Missing fields take the model's defaults: 9:16, 5 seconds, its first resolution. */
    settings: z
      .object({
        aspectRatio: z.enum(VIDEO_ASPECT_RATIOS).optional(),
        durationSeconds: z
          .number()
          .int()
          .refine(
            (value) =>
              (VIDEO_DURATIONS_SECONDS as readonly number[]).includes(value),
            { message: "Choose 5, 10 or 15 seconds." },
          )
          .optional(),
        resolution: z.string().trim().min(1).max(20).optional(),
      })
      .default({}),
    /** A gallery image to animate. Null or omitted makes a video from the prompt. */
    sourceAssetId: z.string().uuid().nullable().default(null),
    sessionId: z.string().uuid().nullable().default(null),
    idempotencyKey: z.string().trim().min(8).max(200),
  })
  .openapi("CreateProjectVideoJobRequest");

export const createTalkingVideoJobRequestSchema = z
  .object({
    /** A talking video catalog model id. Omitted, the lower-priced default. */
    modelId: z.string().trim().min(1).max(200).optional(),
    /** The words the presenter speaks. Its length sets the video's length. */
    script: z
      .string()
      .trim()
      .min(TALKING_VIDEO_SCRIPT_MIN_LENGTH)
      .max(TALKING_VIDEO_SCRIPT_MAX_LENGTH),
    voice: z
      .enum(SOKO_BOT_VOICEOVER_VOICES)
      .default(DEFAULT_TALKING_VIDEO_VOICE),
    /** ISO 639-1 language of the script. */
    languageCode: z
      .string()
      .trim()
      .regex(/^[a-z]{2}$/)
      .default("en"),
    /**
     * A stock presenter from the catalog, or the caller's own photo in Files.
     * A photo of a person needs their say-so: `consent` records that the
     * caller confirmed they may use it.
     */
    presenter: z
      .discriminatedUnion("kind", [
        z.object({
          kind: z.literal("stock"),
          id: z.string().trim().min(1).max(100),
        }),
        z.object({
          kind: z.literal("file"),
          fileId: z.string().uuid(),
          consent: z.literal(true),
        }),
      ])
      .openapi({
        description:
          'A stock presenter, `{"kind": "stock", "id": "<presenter id from the catalog>"}`, or the caller\'s own photo in Files, `{"kind": "file", "fileId": "<Drive file id>", "consent": true}`. Only a person can start a video of their own photo: an agent gets 403 `person_approval_required` with the Studio link to send the person to.',
      }),
    /**
     * Show the Project's website behind the presenter in the middle of the
     * video. Omitted, it is shown when the Project has a website; it never is
     * when the Project has none.
     */
    siteShots: z.boolean().optional(),
    /** Open on a generated B-roll clip under the first sentence. Off by default. */
    broll: z.boolean().default(false),
    /** Lay generated instrumental music under the voice. Off by default. */
    music: z.boolean().default(false),
    shapes: videoShapesSchema,
    idempotencyKey: z.string().trim().min(8).max(200),
  })
  .openapi("CreateProjectTalkingVideoJobRequest");

export const createCommercialVideoJobRequestSchema = z
  .strictObject({
    ...commercialVideoBriefSchema.shape,
    maxCredits: z.number().positive().max(10_000).optional(),
    idempotencyKey: z.string().trim().min(8).max(180),
  })
  .openapi("CreateProjectCommercialVideoJobRequest");

export const createShortVideoJobRequestSchema = z
  .object({
    /**
     * How the short tells it: a voice over the brand's pictures and site
     * (`voiceover`), a voice walking through the site (`site_tour`), a voice
     * giving three numbered points (`top_three`), or pictures to music with
     * a line on each (`slideshow`).
     */
    format: z.enum(SHORT_VIDEO_FORMATS),
    /**
     * What the voice says, in sentences. A `top_three` script is a first
     * sentence naming the list, one sentence per point, then the next step.
     * A `slideshow` script is its lines, one per picture, one per row.
     */
    script: z
      .string()
      .trim()
      .min(TALKING_VIDEO_SCRIPT_MIN_LENGTH)
      .max(TALKING_VIDEO_SCRIPT_MAX_LENGTH),
    /** The words over the first seconds. Omitted, they are written from the script. */
    hookLine: z.string().trim().min(1).max(48).optional(),
    voice: z
      .enum(SOKO_BOT_VOICEOVER_VOICES)
      .default(DEFAULT_TALKING_VIDEO_VOICE),
    /** ISO 639-1 language of the script. */
    languageCode: z
      .string()
      .trim()
      .regex(/^[a-z]{2}$/)
      .default("en"),
    /** Studio pictures to show, in order. */
    pictureAssetIds: z
      .array(z.string().uuid())
      .max(SHORT_VIDEO_MAX_PICTURES)
      .default([]),
    /** Images in Files to show, after the studio pictures. */
    pictureFileIds: z
      .array(z.string().uuid())
      .max(SHORT_VIDEO_MAX_PICTURES)
      .default([]),
    /**
     * When a `launch` short's new thing arrives, as the card shows it
     * ("3 December", "Saturday at 10"). Required for a launch, and only
     * the owner's real date: it is never written for them.
     */
    launchDate: z
      .string()
      .trim()
      .min(1)
      .max(SHORT_VIDEO_LAUNCH_DATE_MAX_LENGTH)
      .optional(),
    shapes: videoShapesSchema,
    idempotencyKey: z.string().trim().min(8).max(200),
  })
  .refine((request) => request.format !== "launch" || request.launchDate, {
    message: "A launch needs the date of what it announces.",
    path: ["launchDate"],
  })
  .openapi("CreateProjectShortVideoJobRequest");

export const imageStudioStateQuerySchema = z.object({
  sort: z.enum(["newest", "best"]).default("newest"),
  /**
   * A version the caller is looking at. It is returned whatever its age, so a
   * selection older than the newest page does not vanish from the client.
   */
  assetId: z.string().uuid().optional(),
  /** `createdAt` of the oldest asset the caller already has, for older pages. */
  before: z.string().datetime().optional(),
  /**
   * `id` of that same asset. Paired with `before` so versions sharing a
   * timestamp are not stepped over — which a timestamp-only cursor does.
   */
  beforeId: z.string().uuid().optional(),
});

/** A Project's talking videos: its jobs, newest first, and their videos. */
export const imageStudioTalkingVideosSchema = z
  .object({
    jobs: z.array(imageStudioJobSchema),
    assets: z.array(imageStudioAssetSchema),
  })
  .openapi("ProjectTalkingVideos");

export const writeTalkingVideoScriptsRequestSchema = z
  .object({
    /** What the videos should be about. Omitted, the brand picks. */
    topic: z.string().trim().min(1).max(500).optional(),
    /** Write for a short in this format. Omitted, for a presenter to speak. */
    format: z.enum(SHORT_VIDEO_FORMATS).optional(),
    /** ISO 639-1 language to write in. */
    languageCode: z
      .string()
      .trim()
      .regex(/^[a-z]{2}$/)
      .default("en"),
  })
  .openapi("WriteProjectTalkingVideoScriptsRequest");

export const talkingVideoScriptsSchema = z
  .object({
    scripts: z.array(
      z.object({
        /** The first sentence, which has to stop the scroll. */
        hook: z.string(),
        /** The whole script, hook included, as it is spoken. */
        script: z.string(),
        /** A short's words on screen over its first seconds. */
        hookLine: z.string().optional(),
      }),
    ),
  })
  .openapi("ProjectTalkingVideoScripts");

/**
 * One catalog row, and the whole contract a client has about a model.
 *
 * Lean on purpose: this ships about a hundred and fifty times, so nothing is
 * repeated here that a client does not read. It used to ride inside every poll
 * of the studio state; it now has its own cached route for exactly that reason.
 */
export const imageStudioCatalogModelSchema = z
  .object({
    id: z.string(),
    label: z.string(),
    description: z.string(),
    generateEndpoint: z.string(),
    /**
     * Null when fal lists no `/edit` variant. Such a model generates and cannot
     * refine: a client must offer no refine, no references, and no "make a
     * variation of this" for it. `maxReferences` is 0 for the same models.
     */
    editEndpoint: z.string().nullable(),
    aspectRatios: z.array(z.string()),
    resolutions: z.array(z.string()),
    /** Empty means the model chooses its own format and none is sent. */
    outputFormats: z.array(z.string()),
    supportsSeed: z.boolean(),
    maxReferences: z.number().int(),
    dimensionMode: z.enum(["aspect-ratio", "image-size"]),
    /** The provider input properties this endpoint declares. */
    providerFields: z.array(z.enum(IMAGE_PROVIDER_FIELDS)),
    /** 1-5 for the curated shortlist, in order. Null for everything else. */
    curatedRank: z.number().int().nullable(),
    notes: z.string(),
    /**
     * fal's published list price, and the inputs to the credits figure.
     *
     * A client computes credits with `creditsPerImageCents` from
     * `@sokosumi/utils`, the same function Core charges with, so the estimate the
     * composer shows and the debit the reservation takes cannot disagree.
     */
    price: z.object({
      /** fal's own unit, e.g. `images` or `megapixels`. */
      unit: z.string(),
      unitPriceUsd: z.number(),
      /**
       * Hand-verified USD per image by resolution tier, where fal's unit alone
       * does not describe one image. `partialRecord`, not `record`: a plain
       * record over an enum is exhaustive in Zod 4, and no model offers every
       * tier.
       */
      perImageUsd: z
        .partialRecord(z.enum(IMAGE_RESOLUTIONS), z.number())
        .optional(),
      basis: z.string(),
      sourceUrl: z.string(),
      verifiedAt: z.string(),
    }),
    sourceUrls: z.array(z.string()),
    verifiedAt: z.string(),
  })
  .openapi("ProjectImageStudioCatalogModel");

/** One video catalog row: everything a client needs to offer and price it. */
export const imageStudioVideoCatalogModelSchema = z
  .object({
    id: z.string(),
    label: z.string(),
    description: z.string(),
    endpoint: z.string(),
    /** `text` makes a video from a prompt; `image` animates a gallery image. */
    input: z.enum(["text", "image"]),
    /** Empty means the frame follows the image and no ratio is offered. */
    aspectRatios: z.array(z.string()),
    durations: z.array(z.number().int()),
    /** First is the default. */
    resolutions: z.array(z.string()),
    curatedRank: z.number().int().nullable(),
    notes: z.string(),
    /**
     * A client computes credits with `creditsPerVideoCents` from
     * `@sokosumi/utils`, the same function Core charges with.
     */
    price: z.object({
      unit: z.string(),
      unitPriceUsd: z.number(),
      /** Hand-verified USD per second by resolution: the figure billed. */
      perSecondUsd: z.record(z.string(), z.number()),
      basis: z.string(),
      sourceUrl: z.string(),
      verifiedAt: z.string(),
    }),
  })
  .openapi("ProjectImageStudioVideoCatalogModel");

const talkingVideoPriceSchema = z.object({
  /** USD per started second of video. */
  perSecondUsd: z.number(),
  /** USD per 1,000 characters of script, for the voice. */
  voicePer1000CharactersUsd: z.number(),
  /** USD per minute of video, for the captions. */
  captionsPerMinuteUsd: z.number(),
  /** USD per second of video, for cutting the presenter out over the site. */
  cutoutPerSecondUsd: z.number(),
  /** USD for the optional B-roll clip in the hook. */
  brollUsd: z.number(),
  /** USD for the optional music bed. */
  musicUsd: z.number(),
  basis: z.string(),
  sourceUrl: z.string(),
  verifiedAt: z.string(),
});

/**
 * What a talking video can be made with. A client computes credits with
 * `creditsPerTalkingVideoCents` from `@sokosumi/utils`, the same function
 * Core quotes with.
 */
export const imageStudioTalkingVideoCatalogSchema = z
  .object({
    defaultModelId: z.string(),
    models: z.array(
      z.object({
        id: z.string(),
        label: z.string(),
        description: z.string(),
        endpoint: z.string(),
        price: talkingVideoPriceSchema,
      }),
    ),
    /** Generated portraits. No presenter is a real person. */
    presenters: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        description: z.string(),
        imageUrl: z.string(),
        /** The stock voice that sounds like this presenter. */
        voice: z.string(),
      }),
    ),
    defaultVoice: z.string(),
    voices: z.array(z.string()),
    scriptMinLength: z.number().int(),
    scriptMaxLength: z.number().int(),
  })
  .openapi("ProjectImageStudioTalkingVideoCatalog");

export const imageStudioCatalogSchema = z
  .object({
    defaultModelId: z.string(),
    models: z.array(imageStudioCatalogModelSchema),
    /** The text-to-video default. */
    defaultVideoModelId: z.string(),
    /** The image-to-video default, for "animate this image". */
    defaultAnimateModelId: z.string(),
    videoModels: z.array(imageStudioVideoCatalogModelSchema),
    talkingVideo: imageStudioTalkingVideoCatalogSchema,
    /** When the committed cold-start snapshot behind this catalog was captured. */
    snapshotDate: z.string(),
    /** When this instance last refreshed from fal. Null on a cold start. */
    refreshedAt: z.string().nullable(),
  })
  .openapi("ProjectImageStudioCatalog");

export const imageStudioListSchema = z
  .object({
    assets: z.array(imageStudioAssetSchema),
    jobs: z.array(imageStudioJobSchema),
    sessions: z.array(imageStudioSessionSchema),
    /**
     * Pass back as `before` and `beforeId` to fetch the next, older page. Null
     * when the caller has reached the beginning.
     */
    nextCursor: z
      .object({ createdAt: dateTimeSchema, id: z.string().uuid() })
      .nullable(),
  })
  .openapi("ProjectImageStudioState");

/**
 * The studio across every project in the workspace. The project state without
 * `sessions`: conversations are bound to one project and mean nothing here.
 */
export const imageStudioWorkspaceStateSchema = imageStudioListSchema
  .omit({ sessions: true })
  .openapi("ImageStudioWorkspaceState");

/** Up to three projects with Studio images, most recently used first. */
export const imageStudioRecentProjectsSchema = z
  .object({
    projects: z.array(
      z.object({
        projectId: z.string().uuid(),
        projectName: z.string(),
        /** Image versions in the project. Videos are not counted. */
        imageCount: z.number().int().min(1),
        /** When the newest image was made. */
        latestAt: dateTimeSchema,
        /** The newest image, to show on the card. */
        latestImageId: z.string().uuid(),
      }),
    ),
  })
  .openapi("ImageStudioRecentProjects");

export function assetContentPath(projectId: string, assetId: string): string {
  return `/v1/projects/${projectId}/image-studio/assets/${assetId}/content`;
}

/** What is known about a conversation's first message. */
export const imageStudioInitialTurnSchema = z.enum([
  "NONE",
  "PENDING",
  "CLAIMED",
  "DELIVERING",
  "DELIVERED",
  "UNCERTAIN",
]);

/** Body of the agent's session registration call. */
export const registerImageStudioSessionRequestSchema = z.object({
  /** The id eve minted for the session the agent has just created. */
  eveSessionId: z.string().min(1).max(200),
  title: z.string().max(200).nullish(),
  /**
   * The caller's stable name for this creation, repeated by every retry of it.
   * Conversations are matched on this, so a retry lands on the conversation
   * its first attempt created rather than starting a second one.
   */
  clientIntentId: z.string().min(1).max(200).nullish(),
  /** True when a first message is owed once the conversation is recorded. */
  expectsInitialTurn: z.boolean().optional(),
});

/** What the agent needs back to decide whether to deliver the first message. */
export const registerImageStudioSessionSchema = z.object({
  sessionId: z.string().uuid(),
  /**
   * The conversation this creation belongs to. Not necessarily the id in the
   * request: a retry of a known intent is answered with the conversation the
   * first attempt created, and the id this attempt minted is abandoned.
   */
  eveSessionId: z.string(),
  /**
   * True when this call inserted the record. Says nothing about whether the
   * first message was delivered — that is `initialTurn`, and confusing the two
   * is what dropped first messages on retry.
   */
  created: z.boolean(),
  initialTurn: imageStudioInitialTurnSchema,
  /**
   * True only for the one caller holding the delivery lease. Every other
   * caller must not dispatch, whatever else it knows.
   */
  mayDeliver: z.boolean(),
  /**
   * The lease granted to this caller. Presented again when announcing the
   * dispatch and reporting its outcome, so an attempt whose lease was taken
   * over cannot deliver after the fact.
   */
  deliveryToken: z.string().nullable(),
});

/** Body of the agent's initial-turn transition call. */
export const recordImageStudioInitialTurnRequestSchema = z.object({
  /**
   * What the caller wants to do, or observed. `claim` asks for the right to
   * deliver — the way every first-message path, creation and an ordinary send
   * into a conversation that still owes one, enters this decision.
   * `dispatching` is announced before the send, so a crashed attempt can be
   * told from one that never started. `undelivered` means the runtime refused,
   * so the message is owed again; `uncertain` means the outcome could not be
   * read and nothing may redeliver it automatically.
   */
  transition: z.enum([
    "claim",
    "dispatching",
    "delivered",
    "undelivered",
    "uncertain",
  ]),
  /** The lease the caller holds. Required to announce a dispatch. */
  deliveryToken: z.string().min(1).max(200).nullish(),
});

/** The conversation's first-message state after the transition. */
export const recordImageStudioInitialTurnSchema = z.object({
  sessionId: z.string().uuid(),
  eveSessionId: z.string(),
  initialTurn: imageStudioInitialTurnSchema,
  /**
   * False when the transition was refused: another attempt holds the lease, or
   * the state does not allow it. Such a caller must not send.
   */
  accepted: z.boolean(),
  /** True only for a `claim` that granted the lease. */
  mayDeliver: z.boolean(),
  /** The lease granted by a `claim`, presented on every later transition. */
  deliveryToken: z.string().nullable(),
});

export const createAgentImageJobSchema = createImageJobRequestSchema
  .omit({
    brandReferenceCount: true,
    exportHeadline: true,
    letterExistingBackdrop: true,
  })
  .extend({
    route: imageStudioRouteSchema.optional(),
    experimentArm: studioRouterArmSchema.optional(),
    placementId: studioPlacementSchema.nullish(),
    intent: studioImageIntentSchema.optional(),
    settings: imageStudioSettingsSchema
      .extend({ aspectRatio: z.enum(IMAGE_ASPECT_RATIOS).optional() })
      .optional(),
    brandAssetIds: z
      .array(z.uuid())
      .max(LIMITS.IMAGE_STUDIO_MAX_REFERENCES_PER_JOB)
      .optional(),
    catalogProductId: z.string().uuid().optional(),
    groundedProduct: z.boolean().optional(),
    backdropPrompt: z
      .string()
      .trim()
      .min(1)
      .max(IMAGE_PROMPT_MAX_LENGTH)
      .optional(),
    modelId: z
      .enum([
        "gemini-pro",
        "ideogram-v3",
        "muse-image",
        "recraft-v4-1-text-to-vector",
      ])
      .default("gemini-pro"),
  })
  .transform((input, ctx) => {
    const placed =
      input.placementId && studioPlacementRatios[input.placementId];
    const explicit = input.settings?.aspectRatio;
    if (placed && explicit && placed !== explicit) {
      ctx.addIssue({
        code: "custom",
        path: ["placementId"],
        message: `Placement ${input.placementId} requires ${placed}, but the requested canvas is ${explicit}.`,
      });
      return z.NEVER;
    }
    return {
      ...input,
      settings: {
        ...input.settings,
        aspectRatio: explicit ?? (placed || "1:1"),
      },
    };
  });
