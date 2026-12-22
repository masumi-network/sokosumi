import { z } from "@hono/zod-openapi";
import {
  CMO_BRAND_SECTION_KEYS,
  CMO_GTM_MODELS,
  cmoCalendarEntrySchema,
  cmoReportUpdateInputSchema,
  cmoVideoSettingsSchema,
  marketingStrategyPlanSchema,
  storedBrandBrainSchema,
} from "@sokosumi/soko-bot";

import { dateTimeSchema } from "@/helpers/datetime";
import { errorResponseWithExtensionsSchema } from "@/helpers/error";
import {
  cmoSeoOutcomeSchema,
  cmoSeoSuggestionSchema,
} from "@/schemas/cmo-seo.schema";
import { marketingStrategyVersionSchema } from "@/schemas/marketing-strategy.schema";
import { socialAccountChoiceSchema } from "@/schemas/project-social-connection.schema";
import { tikTokPostSettingsSchema } from "@/schemas/social-post.schema";
import { CMO_COMMERCIAL_SCHEDULE_CHANNELS } from "@/services/cmo-commercials.service";
import {
  CMO_ONBOARDING_STEPS,
  parseCmoCommentCursor,
} from "@/services/cmo-overview.service";

/** An IANA time zone this server knows, such as "America/New_York". */
export const cmoVideoSettingsResponseSchema =
  cmoVideoSettingsSchema.openapi("CmoVideoSettings");

export const cmoVideoSettingsUpdateSchema = z
  .object({
    music: z.boolean().optional(),
    broll: z.boolean().optional(),
    defaultPresenter: z.string().trim().min(1).max(40).nullable().optional(),
    defaultVoice: z.string().trim().min(1).max(40).nullable().optional(),
  })
  .openapi("CmoVideoSettingsUpdate");

export const cmoPieceTextUpdateSchema = z
  .object({
    text: z.string().trim().min(1).max(50_000),
  })
  .openapi("CmoPieceTextUpdate");

export const cmoRegenerateMediaBodySchema = z
  .object({
    feedback: z.string().trim().max(400).optional(),
  })
  .openapi("CmoRegenerateMediaBody");

export const cmoRegenerateMediaResponseSchema = z
  .object({
    regenVersion: z.number().int().min(1),
    affectedEntryIds: z.array(z.string()),
  })
  .openapi("CmoRegenerateMediaResponse");

export const cmoGenerateCalendarEntryResponseSchema = z
  .object({
    queued: z.boolean(),
    affectedEntryIds: z.array(z.string()),
  })
  .openapi("CmoGenerateCalendarEntryResponse");

export const cmoTimeZoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(
    (value) => {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: value });
        return true;
      } catch {
        return false;
      }
    },
    { message: "Not a time zone" },
  );

export const cmoOnboardingRequestSchema = z
  .object({
    websiteUrl: z
      .string()
      .trim()
      .url()
      .max(500)
      .describe("The business's website, which names the new Project."),
    organizationId: z
      .string()
      .min(1)
      .optional()
      .describe(
        "An organization the caller belongs to, to hire Cuso into a new Project there. Without it, Cuso is hired into a new organization named after the website.",
      ),
    timeZone: cmoTimeZoneSchema
      .optional()
      .describe(
        "The owner's time zone, from their browser: Cuso's routines run at their local times in it. Without it he works on Europe/Berlin time.",
      ),
    testCopyOfProjectId: z
      .uuid()
      .optional()
      .describe(
        "Hire a test copy of this Project's Cuso (ADR 0073), into his organization: `organizationId` may be left out and must match when given. The caller is one of its owners or admins, or a tester who belongs to it. The copy's Social connections are links to the source's connected accounts.",
      ),
  })
  .openapi("CmoOnboardingRequest");

/** A refused hire; `unpaidCuso` comes with `kind: cmo_unpaid_cuso`. */
export const cmoOnboardingConflictSchema = errorResponseWithExtensionsSchema(
  {
    unpaidCuso: z
      .object({
        projectId: z.string().uuid(),
        businessName: z.string(),
      })
      .optional()
      .describe(
        "The person's live Cuso that nobody paid for yet, to continue there instead.",
      ),
  },
  "CmoOnboardingConflictError",
);

/** One Cuso of the caller's, as CMO's Cuso picker lists him. */
export const cmoCusoSchema = z
  .object({
    projectId: z.string(),
    businessName: z.string(),
    websiteUrl: z.string(),
    projectLogo: z.union([z.string(), z.null()]),
    organizationId: z.string(),
    organizationName: z.string(),
    hiring: z
      .boolean()
      .describe("No plan of his is approved yet: he is still being hired."),
    createdAt: dateTimeSchema,
  })
  .openapi("CmoCuso");

/** The caller's Cusos, and whether they may hire another (CMO is invite-only). */
export const cmoCusoListSchema = z
  .object({
    cusos: z.array(cmoCusoSchema),
    mayHire: z
      .boolean()
      .describe("The caller is on Core's hire allowlist (CMO_HIRE_ALLOWLIST)."),
  })
  .openapi("CmoCusoList");

export const cmoMeasurementSchema = z
  .object({
    provider: z.enum(["google_analytics", "google_search_console", "shopify"]),
    name: z.string(),
    measures: z.string(),
    status: z.enum(["connected", "pending", "none"]),
    readOnly: z
      .boolean()
      .optional()
      .describe(
        "A test copy uses the original Cuso’s accounts and cannot connect its own.",
      ),
  })
  .openapi("CmoMeasurement");

const trackedLinkSchema = z.object({
  url: z.string(),
  utmContent: z.string(),
  placement: z.string(),
});
const outcomeSchema = z.object({
  sessions: z.number().nonnegative().optional(),
  keyEvents: z.number().nonnegative().optional(),
  signups: z.number().int().nonnegative().optional(),
  leads: z.number().int().nonnegative().optional(),
  qualifiedLeads: z.number().int().nonnegative().optional(),
  orders: z.number().int().nonnegative().optional(),
  revenue: z.number().nonnegative().optional(),
  currency: z.string().optional(),
});

/** A plan, named once: the overview carries the newest and the approved one. */
export const cmoPlanSchema = marketingStrategyPlanSchema
  .extend({
    calendar: z.array(
      cmoCalendarEntrySchema.extend({
        trackedLinks: z.array(trackedLinkSchema).optional(),
        delivery: z
          .object({
            status: z.enum(["SCHEDULED", "NEEDS_APPROVAL"]),
            scheduledAt: z.iso.datetime(),
            connectionId: z.string(),
          })
          .optional(),
        firstCommentStatus: z
          .enum(["sent", "failed", "unknown", "manual"])
          .optional()
          .describe(
            "Delivery of the first comment on a live post. Only a confirmed failure can be retried.",
          ),
        publishedUrl: z.string().optional(),
        firstComment: z
          .string()
          .optional()
          .describe(
            "The first comment saved with the social post, including any offer or source link.",
          ),
      }),
    ),
  })
  .openapi("CmoPlan");

export const cmoPublishingSchema = z
  .object({
    scheduled: z.number().int(),
    scheduledChannels: z.array(z.string()),
    written: z.number().int(),
    waitingChannels: z.array(z.string()),
    needsApproval: z.number().int(),
    draftId: z.string().nullable(),
    paused: z.number().int(),
    pausedChannels: z.array(z.string()),
  })
  .openapi("CmoPublishing");

export type CmoPublishing = z.infer<typeof cmoPublishingSchema>;

export const cmoProductionSchema = z
  .object({
    state: z
      .enum([
        "waiting",
        "planning",
        "starting",
        "running",
        "ready",
        "stuck",
        "blocked",
        "paused",
      ])
      .describe(
        "planning: paid, and Core is writing the month's calendar (cmo-v22). starting: approved, but no run is working yet; the next sync starts one. stuck: the last run made nothing ready; the next starts at retryAt. blocked: no run could start for half an hour; Core keeps trying. paused: the owner paused the month in chat; nothing new is made until he resumes it, and scheduled posts still go out.",
      ),
    publishing: cmoPublishingSchema
      .optional()
      .describe(
        "Upcoming social posts on the approved plan. Scheduled requires an active connection. Written drafts can be copied. Paused posts have not been written.",
      ),
    ready: z.number().int(),
    total: z.number().int(),
    written: z.number().int().describe("Pieces whose words are written."),
    pictured: z
      .number()
      .int()
      .describe("Pieces with every picture they need, of needPictures."),
    needPictures: z.number().int(),
    finishedAt: z.union([z.string(), z.null()]),
    pillars: z
      .union([
        z.object({
          shares: z.array(
            z.object({
              name: z.string(),
              planned: z.number().int(),
              made: z.number().int(),
              pieces: z.number().int(),
            }),
          ),
          rewriting: z.boolean(),
        }),
        z.null(),
      ])
      .describe(
        "Once the made month was read: each pillar's planned share beside the share its pieces really have, and whether Cuso is rewriting pieces off their pillar.",
      ),
    level: z
      .enum(["steady", "active", "all_in"])
      .describe(
        "How much of the month the CMO plan bought makes: Starter steady, Growth active, Scale all_in; all_in on Tester credits.",
      ),
    beyondPlan: z
      .array(z.string())
      .describe(
        "Calendar entries the plan bought does not make. A bigger plan makes them.",
      ),
    parkedForChannel: z
      .array(z.string())
      .default([])
      .describe(
        "Upcoming social entries parked as placeholders until their network is connected or opted into manual drafts.",
      ),
    upcomingForHorizon: z
      .array(z.string())
      .default([])
      .describe(
        "Planned entries on active channels dated beyond the rolling 7-day generation window. They generate automatically as each day enters the window.",
      ),
    horizonDays: z
      .number()
      .int()
      .default(7)
      .describe("Rolling generation window length in local days."),
    horizonUntil: z
      .union([z.string(), z.null()])
      .default(null)
      .describe(
        "Inclusive YYYY-MM-DD local date through which pieces generate right away; null when waiting.",
      ),
    withoutPicture: z
      .array(z.string())
      .describe(
        "Written entries whose picture failed the brand check on every visual Cuso wrote. They stay drafts without a picture and no longer hold the month back.",
      ),
    unreadyFrom: z
      .union([z.string(), z.null()])
      .default(null)
      .describe(
        "Local date (YYYY-MM-DD) of the soonest entry in the window that is not ready yet; null when every entry is.",
      ),
    retryAt: z
      .union([z.string(), z.null()])
      .describe(
        "When a stuck month's next production run starts, or when Core next tries to write a month it is still planning after tries that added no post. Null otherwise.",
      ),
    writerFailed: z
      .boolean()
      .describe(
        "A stuck month stopped because Core's month writer wrote nothing in the last run: a fault on our side, not Cuso's.",
      ),
    floor: z
      .union([
        z.object({
          promised: z.number().int(),
          made: z.number().int(),
        }),
        z.null(),
      ])
      .describe(
        "cmo-v22: the posts the plan promises at least, and the month's posts made, gone out or paused by the owner. Null for a month Cuso wrote himself.",
      ),
  })
  .openapi("CmoProduction");

export const cmoAdBudgetRequestSchema = z
  .object({
    monthly: z.number().min(0).max(10_000_000),
    currency: z
      .string()
      .trim()
      .regex(/^[A-Za-z]{3}$/)
      .refine((currency) => currency.toUpperCase() === "USD", {
        message:
          "The managed ad budget is in US dollars. Reload CMO and set it again.",
      })
      .optional()
      .describe(
        "Optional, and only USD: the managed ad budget is always US dollars. A Meta ad account has its own budget.",
      ),
  })
  .openapi("CmoAdBudgetRequest");

export const cmoChannelParamsSchema = z.object({
  channel: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .describe("Social channel key, such as instagram, youtube, or tiktok."),
});

export const cmoChannelModeRequestSchema = z
  .object({
    mode: z
      .enum(["manual", "dismissed", "parked", "review", "review-week", "auto"])
      .describe(
        "manual: generate drafts without OAuth; dismissed: hide unconnected placeholders; parked: return to default connected-only placeholders. Owners and admins can require review always (review), for posts due within seven days (review-week), or auto-publish new posts (auto).",
      ),
  })
  .openapi("CmoChannelModeRequest");

export const cmoStrategyRequestSchema = z
  .object({ note: z.string().trim().max(1_000).optional() })
  .openapi("CmoStrategyRequest");

/** A CMO plan as Polar sells it (ADR 0068); not the marketing plan above. */
export const cmoSubscriptionPlanSchema = z
  .object({
    maxAdBudgetCents: z
      .int()
      .positive()
      .optional()
      .describe(
        "Maximum optional monthly Google Ads budget in USD cents. Choose $0 or whole dollars starting at $5.",
      ),
    tier: z
      .string()
      .min(1)
      .describe("The plan's tier, as its Polar product names it."),
    name: z.string(),
    interval: z.enum(["month", "year"]),
    credits: z
      .number()
      .int()
      .describe("Credits granted every month, on a yearly plan too."),
    priceAmount: z
      .number()
      .int()
      .describe("Price per interval in the currency's minor unit."),
    currency: z.string(),
  })
  .openapi("CmoSubscriptionPlan");

/**
 * CMO.xyz's GA4 ids for a checkout, sent only when the person allowed
 * analytics: the paid order is reported to GA4 with them.
 */
export const cmoCheckoutAnalyticsSchema = z
  .object({
    clientId: z.string().regex(/^\d+\.\d+$/),
    sessionId: z.string().regex(/^\d+$/).optional(),
  })
  .optional()
  .describe(
    "GA4 client and session id, only with the person's analytics consent; the paid order is reported to GA4 with them.",
  );

/** The Project of the Cuso a CMO route acts on. */
export const cmoProjectParamsSchema = z.object({
  projectId: z
    .string()
    .uuid()
    .openapi({
      param: { name: "projectId", in: "path" },
      example: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
    }),
});

export const cmoSocialConnectionParamsSchema = cmoProjectParamsSchema.extend({
  connectionId: z
    .string()
    .uuid()
    .openapi({
      param: { name: "connectionId", in: "path" },
      example: "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb",
    }),
});

export const cmoBrandFixRequestSchema = z
  .object({
    section: z.enum(CMO_BRAND_SECTION_KEYS),
    note: z
      .string()
      .trim()
      .min(1)
      .max(400)
      .describe("What is true instead, in the owner's words."),
  })
  .openapi("CmoBrandFixRequest");

export const cmoBrandFixStartedSchema = z
  .object({
    turnId: z.union([z.string(), z.null()]),
    queued: z
      .boolean()
      .describe(
        "Cuso is busy: the fix is kept on its section and starts when his current turn ends.",
      ),
  })
  .openapi("CmoBrandFixStarted");

export const cmoAdBudgetStartedSchema = z
  .object({
    turnId: z.union([z.string(), z.null()]),
    queued: z
      .boolean()
      .describe(
        "Cuso is busy with the strategy: the budget is kept and he plans it when his current turn ends.",
      ),
  })
  .openapi("CmoAdBudgetStarted");

/** A version of the plan of the Cuso a CMO route acts on. */
export const cmoTestCopyCheckSchema = z
  .object({
    projectId: z.string().uuid(),
    sourceProjectId: z
      .string()
      .uuid()
      .describe("The Project whose connected accounts the copy uses."),
    tornDownAt: z.date().nullable(),
    clean: z
      .boolean()
      .describe(
        "Nothing is left: no unsent post, linked account, run or Cuso.",
      ),
    left: z.object({
      unsentPosts: z.number().int(),
      linkedAccounts: z.number().int(),
      activeTurns: z.number().int(),
      liveCuso: z.boolean(),
    }),
    publishedPosts: z
      .number()
      .int()
      .describe("Posts of the copy that went out. Always 0."),
    providerRevocations: z
      .number()
      .int()
      .describe("Accounts ended at the provider through the copy. Always 0."),
  })
  .openapi("CmoTestCopyCheck");

export const cmoTestCopyTeardownSchema = z
  .object({
    removed: z.object({
      canceledPosts: z.number().int(),
      unlinkedAccounts: z.number().int(),
      stoppedTurns: z.number().int(),
      archivedCuso: z.boolean(),
    }),
    check: cmoTestCopyCheckSchema,
  })
  .openapi("CmoTestCopyTeardown");

export const cmoStrategyParamsSchema = cmoProjectParamsSchema.extend({
  strategyId: z
    .string()
    .uuid()
    .openapi({ param: { name: "strategyId", in: "path" } }),
});

export const cmoUpdateIdParamsSchema = z.object({
  id: z.string().min(1).max(64),
});

/** The words of a piece that lives in the Project's Files. */
export const cmoPieceTextSchema = z
  .object({ text: z.string() })
  .openapi("CmoPieceText");

export const cmoChatTableSchema = z
  .object({
    columns: z.array(z.string()),
    rows: z.array(z.array(z.string())),
    total: z.number().int().describe("Every row the table holds."),
  })
  .openapi("CmoChatTable");

export const cmoChatSeoSuggestionSchema = cmoSeoSuggestionSchema
  .partial({
    source: true,
    body: true,
    draft: true,
    sources: true,
    evidence: true,
    status: true,
    createdAt: true,
    doneAt: true,
    verifiedAt: true,
  })
  .extend({
    hasDraft: z
      .boolean()
      .optional()
      .describe(
        "Whether Cuso has already written a full article draft for this suggestion. Included in the slim projection.",
      ),
  })
  .openapi("CmoChatSeoSuggestion");
export type CmoChatSeoSuggestion = z.infer<typeof cmoChatSeoSuggestionSchema>;

export const cmoChatWorkItemSchema = z
  .object({
    id: z
      .string()
      .describe("The tool call that started it; a weekly audit's own id."),
    kind: z
      .enum([
        "image",
        "video",
        "audio",
        "file",
        "task",
        "agent",
        "table",
        "contacts",
        "run",
        "question",
        "seo",
        "audit",
        "seo_saved",
      ])
      .describe(
        "A picture, video or voice-over Cuso made, a file he wrote, work he handed to a Coworker (task) or to a hired Agent (agent), a table, a contact list or lookup (contacts), a background run, a question to a Coworker, a check he asked of the SEO specialist (seo), the SEO specialist's weekly audit of the site (audit), or the page changes and articles he saved to the SEO page (seo_saved).",
      ),
    state: z
      .enum(["making", "waiting", "ready", "failed", "stopped"])
      .describe(
        "making until it is done; waiting when handed work needs the owner; failed when it never will be done; stopped when a background run was called off.",
      ),
    at: dateTimeSchema.describe("When Cuso started it."),
    title: z
      .string()
      .describe(
        "What it is: the prompt, the words spoken, the file's or the work's name.",
      ),
    url: z
      .union([z.string(), z.null()])
      .describe("Where the finished file plays or downloads from."),
    by: z
      .union([z.string(), z.null()])
      .describe("Who does handed work: the Coworker or the Agent."),
    text: z
      .union([z.string(), z.null()])
      .describe(
        "Handed work: what is asked while it waits, the start of the result once done.",
      ),
    readable: z
      .boolean()
      .describe("Its full words are at /chat-work/{id}/text."),
    files: z
      .array(z.object({ name: z.string(), url: z.string() }))
      .describe("Files handed work came back with."),
    table: z
      .union([cmoChatTableSchema, z.null()])
      .describe("A table's columns and first rows."),
    people: z
      .array(
        z.object({
          name: z.string(),
          detail: z.union([z.string(), z.null()]),
        }),
      )
      .describe("The first people of a contact list or a lookup."),
    total: z
      .union([z.number().int(), z.null()])
      .describe("Everyone that list or lookup holds, shown or not."),
    steps: z
      .array(
        z.object({
          label: z.string(),
          state: z.enum(["done", "now", "next"]),
        }),
      )
      .describe("A running background run's plan."),
    turnId: z
      .union([z.string(), z.null()])
      .describe(
        "A background run's own turn: its report in the room is this card.",
      ),
    sourceTurnId: z
      .union([z.string(), z.null()])
      .optional()
      .describe(
        "The turn that created this work item, when tied to a turn in Cuso's room.",
      ),
    suggestions: z
      .array(cmoChatSeoSuggestionSchema)
      .optional()
      .describe(
        "seo_saved: what Cuso saved to the SEO page. The slim projection omits article drafts and evidence.",
      ),
    commercialId: z
      .string()
      .optional()
      .describe(
        "Weekly commercial job id when this work item is a weekly commercial shown on the Calendar.",
      ),
  })
  .openapi("CmoChatWorkItem");

export const cmoChatWorkTableSchema = z
  .object({ title: z.string(), table: cmoChatTableSchema })
  .openapi("CmoChatWorkTable");

export const cmoChatWorkSchema = z
  .object({ items: z.array(cmoChatWorkItemSchema) })
  .openapi("CmoChatWork");

export const cmoChatWorkIdParamsSchema = cmoProjectParamsSchema.extend({
  id: z
    .string()
    .uuid()
    .openapi({ param: { name: "id", in: "path" } }),
});

/** A report is its card's message in Cuso's shared room. */
export const cmoReportIdParamsSchema = z.object({ id: z.string().uuid() });

export const cmoMediaItemSchema = z
  .object({
    kind: z.enum(["image", "video"]),
    url: z.string(),
    name: z.string(),
  })
  .openapi("CmoMediaItem");

export const cmoDraftSchema = z
  .object({
    id: z.string(),
    provider: z.string(),
    text: z.string(),
    status: z
      .string()
      .describe(
        "The Social post's status. NEEDS_APPROVAL waits for the owner; SCHEDULED goes out at scheduledAt.",
      ),
    revision: z.number().int(),
    scheduledAt: z.union([dateTimeSchema, z.null()]),
    publishedUrl: z.union([z.string(), z.null()]),
    media: z.array(cmoMediaItemSchema),
    heldForReview: z
      .boolean()
      .describe(
        "The post waits for a human reviewer (Alexa): she sent it back to be remade, or no cut of its video passed review. It cannot be approved or posted until she approves it.",
      ),
    askedIfPosted: z
      .boolean()
      .optional()
      .describe(
        "The owner posted by hand and connected an account before marking this post of today or earlier: it waits for him instead of going out, asking whether he already posted it. Approve sends it; decline keeps it off.",
      ),
  })
  .openapi("CmoDraft");

export const cmoDraftParamsSchema = cmoProjectParamsSchema.extend({
  postId: z
    .string()
    .uuid()
    .openapi({ param: { name: "postId", in: "path" } }),
});

export const cmoDraftRevisionSchema = z
  .object({
    revision: z
      .number()
      .int()
      .describe("The draft's revision as shown; a changed draft is refused."),
  })
  .openapi("CmoDraftRevision");

export const cmoDraftApproveSchema = cmoDraftRevisionSchema
  .extend({
    tikTokSettings: tikTokPostSettingsSchema
      .optional()
      .describe(
        "A TikTok video only: who sees it, what viewers may do, and the owner's confirmation of this video (`previewConsent`) and of TikTok's Music Usage Confirmation. Required for TikTok, which posts the video at once.",
      ),
  })
  .openapi("CmoDraftApprove");

export const cmoPostPostedSchema = z
  .object({
    posted: z
      .boolean()
      .describe(
        "true: the owner put the post on its network himself. false: undo a mark the owner made.",
      ),
    url: z
      .string()
      .trim()
      .max(2000)
      .nullable()
      .optional()
      .describe(
        "The post's own link on its network, so Results can find it. Refused when it points at another site.",
      ),
  })
  .openapi("CmoPostPosted");

export const cmoPostingModeSchema = z
  .object({
    mode: z
      .enum(["cuso", "self"])
      .describe(
        "cuso: Cuso posts on connected accounts. self: the owner posts by hand; Core makes every post of the plan's networks for the next seven days and never sends them.",
      ),
  })
  .openapi("CmoPostingModeChoice");

export const cmoTikTokCreatorSchema = z
  .object({
    creator_nickname: z.string(),
    privacy_level_options: z
      .array(z.string())
      .describe(
        "The audiences TikTok allows now. Empty: no post is possible right now.",
      ),
    comment_disabled: z.boolean(),
    duet_disabled: z.boolean(),
    stitch_disabled: z.boolean(),
    max_video_post_duration_sec: z.number().int(),
  })
  .openapi("CmoTikTokCreator");

export const cmoDraftEditSchema = cmoDraftRevisionSchema
  .extend({ text: z.string().trim().min(1).max(25_000) })
  .openapi("CmoDraftEdit");

export const cmoUpdateSchema = cmoReportUpdateInputSchema
  .extend({
    id: z.string(),
    at: dateTimeSchema,
    revertible: z.boolean(),
    revertedAt: z.union([dateTimeSchema, z.null()]),
    posts: z
      .array(cmoDraftSchema)
      .describe("The Social posts the report's turn made, as they are now."),
    media: z
      .array(cmoMediaItemSchema)
      .describe(
        "Pictures and videos the report's turn made that are on none of its posts.",
      ),
  })
  .openapi("CmoUpdate");

export const cmoChannelSchema = z
  .object({
    id: z.string(),
    provider: z.string(),
    handle: z.union([z.string(), z.null()]),
    displayName: z.union([z.string(), z.null()]),
    status: z.string(),
    personalProfile: z
      .boolean()
      .describe(
        "A LinkedIn connection that posts as the person, not as a company Page.",
      ),
  })
  .openapi("CmoChannel");

export const cmoSocialConnectionFinalizedSchema = z
  .object({
    state: z
      .enum(["connected", "choose"])
      .describe(
        "`choose`: the sign-in reaches several accounts; finalize again with the owner's pick.",
      ),
    choices: z.array(socialAccountChoiceSchema),
  })
  .openapi("CmoSocialConnectionFinalized");

export const cmoUpNextItemSchema = z
  .object({
    id: z.string(),
    date: z.string(),
    channel: z.string(),
    title: z.string(),
    status: z.string(),
  })
  .openapi("CmoUpNextItem");

export const cmoWorkStepSchema = z
  .object({
    id: z.string(),
    kind: z.enum(["search", "read", "study", "brain", "strategy", "other"]),
    label: z.string(),
    url: z.union([z.string(), z.null()]),
    status: z.enum(["running", "done", "failed"]),
    at: dateTimeSchema,
  })
  .openapi("CmoWorkStep");

export const cmoActivitySchema = z
  .object({
    step: z
      .union([z.string(), z.null()])
      .describe(
        'The step Cuso is on, in CMO\'s words ("Looking for a picture style"); null before his first one.',
      ),
    reasoning: z
      .union([z.string(), z.null()])
      .describe(
        "The model's latest summary of its reasoning in this turn; null when it gave none.",
      ),
  })
  .openapi("CmoActivity");

export const cmoWorkSchema = z
  .object({
    kind: z.enum(["research", "strategy"]),
    change: z
      .union([z.enum(["fix", "patch"]), z.null()])
      .optional()
      .describe(
        "A strategy turn that fixes Brand Brain sections or patches the plan's entries; null for a whole plan.",
      ),
    status: z.enum(["running", "failed", "done"]),
    startedAt: dateTimeSchema,
    steps: z.array(cmoWorkStepSchema),
    /** Each profile section stored so far, in profile order. */
    sections: z
      .array(
        z.object({
          key: z.enum(CMO_BRAND_SECTION_KEYS),
          headline: z.string().describe("The section's answer at a glance."),
        }),
      )
      .describe("Brand Brain sections Cuso has saved, in profile order."),
    /** Brand Brain profile sections stored so far, of `sectionsTotal`. */
    sectionsSaved: z.number().int().min(0),
    sectionsTotal: z.number().int().min(0),
  })
  .openapi("CmoWork");

export const cmoBrandVisualSchema = z
  .object({
    logoUrl: z.union([z.string(), z.null()]),
    colors: z.array(z.string()),
    fonts: z.array(z.string()),
    siteName: z.union([z.string(), z.null()]),
    designMdUrl: z.union([z.string(), z.null()]),
    images: z
      .array(z.string())
      .describe(
        "The brand's pictures from the Project's Brand research files, for post previews.",
      ),
  })
  .describe(
    "The brand's look, read from the Project's logo and DESIGN.md (colours, fonts and name).",
  )
  .openapi("CmoBrandVisual");

const cmoMediaFileSchema = z.object({
  /** Public Blob address the CMO app shows; never handed to anyone else. */
  url: z.string(),
  fileId: z.union([z.string(), z.null()]),
});

export const cmoBrandMediaSchema = z
  .object({
    capturedAt: z.string(),
    pages: z
      .array(
        cmoMediaFileSchema.extend({
          label: z.string(),
          pageUrl: z.string(),
          device: z.enum(["desktop", "mobile"]),
          fullUrl: z
            .union([z.string(), z.null()])
            .describe("The page from the top, several screens down."),
        }),
      )
      .describe(
        "The brand's own pages Cuso read, home first, each on a desktop and then on a phone.",
      ),
    sections: z
      .array(
        cmoMediaFileSchema.extend({
          kind: z.enum([
            "hero",
            "pricing",
            "testimonials",
            "customers",
            "faq",
            "product",
            "features",
            "cta",
            "section",
          ]),
          /** The section's heading, or its first words. */
          title: z.string(),
          pageLabel: z.string(),
          pageUrl: z.string(),
        }),
      )
      .describe(
        "Each page cut into its sections, in page order: the hero, pricing cards, testimonials, customer logos, product shots, feature grids, the closing call to action.",
      ),
    competitors: z
      .array(
        cmoMediaFileSchema.extend({ name: z.string(), pageUrl: z.string() }),
      )
      .describe("Each competitor's homepage, in the Brand Brain's order."),
    pictures: z
      .array(
        cmoMediaFileSchema.extend({
          /** Read from the file name; empty when the site gave none. */
          alt: z.string(),
        }),
      )
      .describe(
        "The large pictures on the brand's pages: products, screens, people.",
      ),
    videos: z
      .array(
        cmoMediaFileSchema.extend({
          /** Its heading or caption on the page; empty when the site gave none. */
          title: z.string(),
          pageUrl: z.string(),
          contentType: z.string(),
          durationSec: z.union([z.number(), z.null()]),
          poster: z
            .union([cmoMediaFileSchema, z.null()])
            .describe("A still of the video, a JPEG."),
        }),
      )
      .optional()
      .describe(
        "The video files the brand's pages play (product demos, hero loops), each with a still. Absent when the site has none or the capture predates them.",
      ),
    logos: z
      .object({
        logo: z.union([cmoMediaFileSchema, z.null()]),
        dark: z.union([cmoMediaFileSchema, z.null()]),
        mark: z.union([cmoMediaFileSchema, z.null()]),
      })
      .describe(
        "The brand's logo as its site shows it, read from its DESIGN.md: the full logo, its version for a dark background and the square mark, each a PNG. Null where the site gave none.",
      ),
    site: z
      .object({
        pages: z.array(
          z.object({
            url: z.string(),
            title: z.string(),
            summary: z.string(),
            facts: z.array(z.string()),
            desktop: z.union([cmoMediaFileSchema, z.null()]),
            phone: z.union([cmoMediaFileSchema, z.null()]),
          }),
        ),
        complete: z.boolean(),
      })
      .optional()
      .describe(
        "Every page of the brand's site Cuso read, home first: what it says and how it looks on a desktop and a phone. complete is false while pages are still to be read. Absent before the first page was read.",
      ),
  })
  .openapi("CmoBrandMedia");
export type CmoBrandMedia = z.infer<typeof cmoBrandMediaSchema>;

export const cmoRoutineSchema = z
  .object({
    key: z.string(),
    name: z.string(),
    when: z.string(),
    description: z.string(),
    nextRunAt: z.union([dateTimeSchema, z.null()]),
    timezone: z.union([z.string(), z.null()]),
  })
  .openapi("CmoRoutine");

export const cmoCreditUsageSchema = z
  .object({
    since: dateTimeSchema.describe(
      "Start of the usage window: the active subscription's current period start, or 30 days ago.",
    ),
    period: z
      .enum(["billing_period", "last_30_days"])
      .describe(
        "Whether usage covers the active billing period or the last 30 days.",
      ),
    allowanceCredits: z
      .union([z.number(), z.null()])
      .describe(
        "Monthly credits included in the active CMO plan, or null when there is no active plan.",
      ),
    usedCredits: z
      .number()
      .describe(
        "Total credits charged on this Cuso's Project during the window.",
      ),
    writingCredits: z
      .number()
      .describe(
        "Credits charged for Cuso's turns: strategy, writing, reviews, and chat.",
      ),
    picturesCredits: z
      .number()
      .describe("Credits charged for generated or edited pictures."),
    picturesCount: z
      .number()
      .int()
      .nonnegative()
      .describe("Charged pictures made during the window."),
    shortVideosCredits: z
      .number()
      .describe("Credits charged for short videos."),
    shortVideosCount: z
      .number()
      .int()
      .nonnegative()
      .describe("Charged short videos made during the window."),
    talkingVideosCredits: z
      .number()
      .describe("Credits charged for talking presenter videos."),
    talkingVideosCount: z
      .number()
      .int()
      .nonnegative()
      .describe("Charged talking videos made during the window."),
    seoCredits: z
      .number()
      .describe("Credits charged for completed SEO audits and search checks."),
    seoCount: z
      .number()
      .int()
      .nonnegative()
      .describe("Charged SEO audits and checks during the window."),
    otherCredits: z
      .number()
      .describe(
        "Credits charged for other helper tasks or agents on this Project.",
      ),
  })
  .openapi("CmoCreditUsage");

export const cmoCommentSchema = z
  .object({
    id: z.string(),
    network: z.string(),
    status: z.enum(["replied", "owner"]),
    author: z.union([z.string(), z.null()]),
    text: z.string(),
    reply: z.union([z.string(), z.null()]),
    note: z.union([z.string(), z.null()]),
    handledAt: z.string(),
    postUrl: z.union([z.string(), z.null()]),
    commentUrl: z.union([z.string(), z.null()]).optional(),
    replyUrl: z.union([z.string(), z.null()]).optional(),
    postText: z.union([z.string(), z.null()]).optional(),
  })
  .openapi("CmoComment");

export const cmoCommercialLinkedPostSchema = z
  .object({
    id: z.string(),
    provider: z.string(),
    status: z.string(),
    scheduledAt: z.union([dateTimeSchema, z.null()]),
    publishedUrl: z.union([z.string(), z.null()]),
    needsConfirmation: z
      .boolean()
      .describe(
        "True when the linked post is on TikTok and waits for owner confirmation before posting.",
      ),
  })
  .openapi("CmoCommercialLinkedPost");

export const cmoCommercialSchema = z
  .object({
    id: z.string(),
    week: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .describe("Monday UTC of the commercial's week (YYYY-MM-DD)."),
    slotIndex: z
      .number()
      .int()
      .min(0)
      .max(2)
      .describe("Weekly slot index: 0=Monday, 1=Wednesday, 2=Friday UTC."),
    scheduledDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .describe("Calendar day (YYYY-MM-DD UTC) for this weekly commercial."),
    status: z.enum([
      "QUEUED",
      "RUNNING",
      "CHECKING",
      "COMPLETED",
      "UNAVAILABLE",
      "FAILED",
      "CANCELLED",
    ]),
    canRetry: z.boolean(),
    title: z.string(),
    angle: z.union([z.string(), z.null()]),
    pillar: z.union([z.string(), z.null()]),
    caption: z
      .union([z.string(), z.null()])
      .describe(
        "The caption Cuso posts this commercial with, from its own script: the problem sentence and the call to action. Null before the script exists.",
      ),
    videoUrl: z.union([z.string(), z.null()]),
    posterUrl: z.union([z.string(), z.null()]),
    durationSeconds: z.union([z.number().int().positive(), z.null()]),
    aspectRatio: z.union([z.string(), z.null()]),
    error: z.union([z.string(), z.null()]),
    createdAt: dateTimeSchema,
    linkedPosts: z
      .array(cmoCommercialLinkedPostSchema)
      .describe("Social posts already created from this commercial."),
  })
  .openapi("CmoCommercial");

export const cmoCommercialParamsSchema = cmoProjectParamsSchema.extend({
  jobId: z
    .string()
    .uuid()
    .openapi({
      param: { name: "jobId", in: "path" },
      example: "cccccccc-cccc-4ccc-cccc-cccccccccccc",
    }),
});

export const cmoScheduleCommercialRequestSchema = z
  .object({
    channels: z
      .array(z.enum(CMO_COMMERCIAL_SCHEDULE_CHANNELS))
      .min(1)
      .max(4)
      .refine((channels) => new Set(channels).size === channels.length, {
        message: "Choose each channel at most once.",
      })
      .describe(
        "Connected video-capable channels to schedule this commercial onto. TikTok posts always stay NEEDS_APPROVAL for owner confirmation.",
      ),
    scheduledAt: dateTimeSchema
      .optional()
      .describe(
        "When to publish on auto-schedulable channels (Instagram, YouTube, X). Required when scheduling non-TikTok channels; ignored for TikTok.",
      ),
    caption: z
      .string()
      .trim()
      .min(1)
      .max(2_200)
      .optional()
      .describe(
        "Caption for the created social posts. Defaults to a concise brand caption when omitted.",
      ),
  })
  .openapi("CmoScheduleCommercialRequest");

export const cmoPostMetricsSchema = z
  .object({
    views: z.number().int().min(0).nullable(),
    likes: z.number().int().min(0).nullable(),
    comments: z.number().int().min(0).nullable(),
    shares: z.number().int().min(0).nullable(),
    saves: z.number().int().min(0).nullable(),
    clicks: z.number().int().min(0).nullable(),
    reactions: z.number().int().min(0).nullable(),
    fetchedAt: z.union([dateTimeSchema, z.null()]),
    publishedUrl: z.union([z.string(), z.null()]),
  })
  .openapi("CmoPostMetrics");
export type CmoPostMetrics = z.infer<typeof cmoPostMetricsSchema>;

export const cmoOverviewSchema = z
  .object({
    businessName: z.string(),
    websiteUrl: z.string(),
    /** Set when Cuso works in an organization's workspace, not a personal one. */
    organizationSlug: z.union([z.string(), z.null()]),
    projectName: z.string(),
    workspaceId: z.string(),
    sokoBotId: z.string(),
    projectId: z.string(),
    roomId: z.string(),
    chatRoomRevision: z
      .string()
      .optional()
      .describe("Opaque room revision for a conditional read acknowledgement."),
    chatUnreadAt: z
      .array(z.number())
      .optional()
      .describe(
        "When unread messages became readable, newest first (Unix milliseconds, latest 100).",
      ),
    chatUnreadCount: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe(
        "Unread top-level messages in this Cuso's room for the current member.",
      ),
    botStatus: z.string(),
    learning: z
      .enum(["running", "failed", "done"])
      .describe(
        "Cuso's first look at the business: still running, failed or stuck (offer a retry), or done.",
      ),
    subscriptionActive: z
      .boolean()
      .describe(
        "Whether Cuso may work: his Project has an active CMO subscription (a scheduled cancel counts until the period ends), he is still in free hiring, or he holds Tester credits that are not used up. False means paused, even when the Organization credit pool has credits; `billing.status` says whether a payment failed.",
      ),
    viewerCanApprove: z
      .boolean()
      .describe(
        "Whether this member may approve the strategy: the organization's owners and admins only. Every other member works with Cuso but cannot.",
      ),
    canAdminRestart: z
      .boolean()
      .optional()
      .describe(
        "Whether the caller is a Sokosumi platform admin who may restart this Cuso's onboarding from scratch in place.",
      ),
    work: z.union([cmoWorkSchema, z.null()]),
    activity: z
      .union([cmoActivitySchema, z.null()])
      .describe(
        "What Cuso is doing in the turn he runs now, whatever started it (a chat message, hiring, a rhythm, the month's production); null while he rests.",
      ),
    brandVisual: z.union([cmoBrandVisualSchema, z.null()]),
    projectLogo: z.union([z.string(), z.null()]),
    /** The owner gave their photo, with consent, to front talking videos. */
    presenterSet: z.boolean(),
    /** Whether the owner can send this Cuso pictures in chat: his version works with them. */
    chatPictures: z.boolean().optional(),
    /** Owner defaults for talking and short videos (music, B-roll, presenter, voice). */
    videoSettings: cmoVideoSettingsSchema.optional(),
    channelReviews: z
      .record(z.string(), z.union([z.literal("always"), z.iso.datetime()]))
      .optional()
      .describe(
        "Per network, review every strategy post or posts scheduled before this instant. Absent means auto-publish.",
      ),
    upgrade: z
      .union([
        z.object({
          versionId: z.string(),
          title: z.string().optional(),
          lines: z.array(z.string()),
        }),
        z.null(),
      ])
      .describe(
        "The one-time dialog this member has not closed: what changed when Cuso moved onto a newer version, or, with a title, a note from the CMO.xyz team (its id stands in versionId). Null otherwise.",
      ),
    onboardingStep: z
      .enum(CMO_ONBOARDING_STEPS)
      .describe(
        "Where Hiring Cuso stands, read from the data: the Brand Brain until a member confirms it, the strategy until a version is approved, the checkout until his Project has a CMO subscription (or Tester credits), then the accounts until the Project has a Social connection. CMO opens on the chat once done.",
      ),
    seoReview: z.object({ id: z.string(), title: z.string() }).optional(),
    routines: z.array(cmoRoutineSchema),
    timeZone: z
      .string()
      .describe("The time zone Cuso's routines run in, as the owner set it."),
    brandBrain: z.union([storedBrandBrainSchema, z.null()]),
    brandBrainUpdatedAt: z.union([dateTimeSchema, z.null()]),
    brandBrainConfirmedAt: z.union([dateTimeSchema, z.null()]),
    brandMedia: z.union([cmoBrandMediaSchema, z.null()]),
    strategy: z.union([cmoPlanSchema, z.null()]),
    strategyShort: z
      .union([
        z.object({
          planned: z.number().int().describe("Pieces the calendar plans."),
          promised: z
            .number()
            .int()
            .describe("About how many its pace and cadences promise."),
        }),
        z.null(),
      ])
      .describe(
        "Set while the newest draft does not hold what it promises: fewer pieces than its own pace and cadences, or no video where its funnel or a video network promises one (after Cuso's finish turns). Approving it is refused (409); the owner asks for a new strategy instead. `promised` equals `planned` when only a video is missing.",
      ),
    strategyCalendarIncomplete: z
      .boolean()
      .optional()
      .describe(
        "True while the newest unapproved draft still has remaining calendar writing work (missing weeks, shortfalls, funnel-promised videos, or fewer than the minimum example posts).",
      ),
    approvedStrategy: z
      .union([cmoPlanSchema, z.null()])
      .describe(
        "The approved version as Cuso carries it out, with the pieces he made: the month the Calendar shows. Differs from strategy while a change waits for approval.",
      ),
    media: z
      .array(
        z.object({
          entryId: z.string(),
          kind: z.enum(["image", "video"]),
          url: z.string(),
          /** A carousel's slides in order, the cover first. */
          slides: z.array(z.string()).optional(),
        }),
      )
      .describe(
        "The image or video Cuso attached to each calendar piece, by entry id.",
      ),
    commercials: z
      .array(cmoCommercialSchema)
      .optional()
      .describe(
        "Weekly commercial video drafts surfaced directly on their Mon/Wed/Fri UTC Calendar days.",
      ),
    postRevisions: z
      .record(z.string(), z.number().int())
      .describe(
        "The revision of each Social post of the month, by post id: what an owner's edit of its words names (PATCH drafts/{postId}).",
      ),
    postMetrics: z
      .record(z.string(), cmoPostMetricsSchema)
      .optional()
      .describe(
        "Latest synced performance metrics for published Social posts of the month, keyed by socialPostId.",
      ),
    humanApprovals: z
      .record(
        z.string(),
        z.object({
          reviewerName: z.string(),
          approvedAt: dateTimeSchema,
          edited: z
            .literal(true)
            .optional()
            .describe(
              "The reviewer changed the post's words before approving.",
            ),
        }),
      )
      .optional()
      .describe(
        "Posts approved by a human reviewer (Alexa-In-The-Loop), keyed by post or calendar entry id.",
      ),
    humanReviewRequests: z
      .record(
        z.string(),
        z.object({
          reviewerName: z.string(),
          target: z
            .enum(["copy", "visual", "both"])
            .describe(
              "What the reviewer asked to be made again: the words, the picture or video, or both.",
            ),
        }),
      )
      .optional()
      .describe(
        "Posts a human reviewer (Alexa-In-The-Loop) sent back to be made again and has not approved since, keyed by post or calendar entry id.",
      ),
    strategyVersion: z
      .union([marketingStrategyVersionSchema, z.null()])
      .describe(
        "The newest Marketing strategy version, whose plan `strategy` shows: approved, or a draft waiting for an owner or admin.",
      ),
    strategyVersions: z
      .array(marketingStrategyVersionSchema)
      .describe(
        "Every version, newest first. At most one is approved; approving an older one reverts to it.",
      ),
    hiredAt: z
      .union([dateTimeSchema, z.null()])
      .describe(
        "When a plan was first approved, so hiring ended. Unlike the approved version's approvedAt, a later approval does not move it.",
      ),
    updates: z.array(cmoUpdateSchema),
    drafts: z
      .array(cmoDraftSchema)
      .describe(
        "Social posts Cuso made that wait for the owner's approval, newest first.",
      ),
    channels: z.array(cmoChannelSchema),
    upNext: z.array(cmoUpNextItemSchema),
    connectChannelUrl: z.string(),
    emailAsks: z
      .object({
        available: z
          .boolean()
          .describe("Cuso can send asks by email on this deployment."),
        enabled: z
          .boolean()
          .describe("This member gets Cuso's asks by email too."),
        recoveryEmails: z
          .boolean()
          .describe(
            "This person gets Cuso's reminders about an unfinished hiring step, for every Cuso they hired. On by default.",
          ),
      })
      .describe(
        "Cuso's asks that need this member (a strategy to approve, posts waiting for an OK), also sent by email when the member turned it on.",
      ),
    tiktokEnabled: z
      .boolean()
      .describe(
        "TikTok may be connected to this Cuso's Project. Cuso plans no TikTok posts yet.",
      ),
    postingMode: z
      .enum(["cuso", "self"])
      .describe(
        "self: the owner chose to post by hand; Core makes the posts and never sends them. Only his choice or a successful connect changes it; an expired sign-in never does. cuso: Cuso posts on the connected accounts.",
      ),
    postsByHandPaused: z
      .boolean()
      .describe(
        "True while the owner posts by hand, his first week is over and he marked nothing posted in the last 7 days: Core makes no new posts until he resumes (PUT posting-mode self).",
      ),
    adProviders: z.array(z.string()),
    measurement: z
      .array(cmoMeasurementSchema)
      .describe(
        "Where Cuso reads the funnel's numbers: Google Analytics, Search Console and Shopify.",
      ),
    production: cmoProductionSchema.describe(
      "After approval Cuso makes the whole month at once: how many of its pieces are made.",
    ),
    mailingListSize: z.number().int(),
    comments: z
      .array(cmoCommentSchema)
      .describe(
        "Comments on the brand's posts that Cuso answered (replied) or left for the owner (owner) in the last three days, newest first, at most 10.",
      ),
    commentsTotal: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        "Total handled comments (replied or left for the owner) across all time on this Cuso's Project.",
      ),
    billing: z
      .object({
        tier: z
          .union([z.string(), z.null()])
          .describe("The CMO plan's tier, as its Polar product names it."),
        interval: z.union([z.enum(["month", "year"]), z.null()]),
        status: z
          .union([z.string(), z.null()])
          .describe("Polar's subscription status, as sent."),
        periodEnd: z.union([dateTimeSchema, z.null()]),
        cancelAtPeriodEnd: z.boolean(),
        pendingTier: z
          .union([z.string(), z.null()])
          .describe("The tier a scheduled downgrade moves to at period end."),
        availableCredits: z.number(),
        viewerCanManage: z
          .boolean()
          .describe(
            "Whether this member may change the plan and open the customer portal: the organization's owners and admins only.",
          ),
        hasTesterCredits: z
          .boolean()
          .describe(
            "This Cuso was granted Tester credits (by a tester, or at a hire before CMO plans), spent or not, so his hiring ends without a checkout.",
          ),
        maySkipSubscription: z
          .boolean()
          .describe(
            "The caller is on CMO_SUBSCRIPTION_SKIP_ALLOWLIST and nothing pays for this Cuso (no active CMO subscription, no Tester credits left): CMO offers to continue without a subscription.",
          ),
        vipFreeMonth: z
          .boolean()
          .optional()
          .describe(
            "The caller has a VIP invite and qualifies for the automatic first-month-free Polar discount on monthly plans.",
          ),
        usage: cmoCreditUsageSchema
          .optional()
          .describe(
            "Credit spend on this Cuso's Project during the current billing period or last 30 days, split by category.",
          ),
      })
      .describe(
        "Cuso's CMO plan, read from his Project's CMO subscription that has not ended; the plan fields are null without one.",
      ),
    posts: z.object({
      draft: z.number(),
      scheduled: z.number(),
      published: z.number(),
      failed: z.number(),
    }),
    calendarRevision: z
      .string()
      .optional()
      .describe(
        "Server-computed revision token for strategy, calendar, media, post revisions, and production state.",
      ),
    updatesRevision: z
      .string()
      .optional()
      .describe("Server-computed revision token for Cuso's report updates."),
    createdAt: dateTimeSchema,
  })
  .openapi("CmoOverview");

export const cmoOverviewShellSchema = cmoOverviewSchema
  .omit({
    strategy: true,
    approvedStrategy: true,
    strategyShort: true,
    strategyCalendarIncomplete: true,
    media: true,
    commercials: true,
    postRevisions: true,
    postMetrics: true,
    humanApprovals: true,
    humanReviewRequests: true,
    strategyVersions: true,
    updates: true,
    brandBrain: true,
    brandMedia: true,
    upNext: true,
    production: true,
  })
  .extend({
    calendarRevision: z
      .string()
      .describe(
        "Server-computed revision token for strategy, calendar, media, post revisions, and production state.",
      ),
    updatesRevision: z
      .string()
      .describe("Server-computed revision token for Cuso's report updates."),
  })
  .openapi("CmoOverviewShell");

export const cmoCalendarQuerySchema = z.object({
  commercialId: z
    .string()
    .uuid()
    .optional()
    .describe("Include this commercial even outside the recent list."),
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("YYYY-MM-DD inclusive start date for calendar entries."),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("YYYY-MM-DD inclusive end date for calendar entries."),
});

export const cmoCalendarSchema = z
  .object({
    strategy: cmoOverviewSchema.shape.strategy,
    approvedStrategy: cmoOverviewSchema.shape.approvedStrategy,
    strategyShort: cmoOverviewSchema.shape.strategyShort,
    strategyCalendarIncomplete:
      cmoOverviewSchema.shape.strategyCalendarIncomplete,
    strategyVersion: cmoOverviewSchema.shape.strategyVersion,
    strategyVersions: cmoOverviewSchema.shape.strategyVersions,
    media: cmoOverviewSchema.shape.media,
    commercials: cmoOverviewSchema.shape.commercials,
    postRevisions: cmoOverviewSchema.shape.postRevisions,
    postMetrics: cmoOverviewSchema.shape.postMetrics,
    humanApprovals: cmoOverviewSchema.shape.humanApprovals,
    humanReviewRequests: cmoOverviewSchema.shape.humanReviewRequests,
    production: cmoProductionSchema,
    upNext: z.array(cmoUpNextItemSchema),
    calendarRevision: z.string(),
  })
  .openapi("CmoCalendar");

export const cmoUpdatesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(60).optional(),
  before: dateTimeSchema.optional(),
  beforeId: z.string().uuid().optional(),
});

export const cmoUpdatesSchema = z
  .object({
    updates: z.array(cmoUpdateSchema),
    nextCursor: z.union([dateTimeSchema, z.null()]),
    nextCursorId: z.union([z.string().uuid(), z.null()]).optional(),
    updatesRevision: z.string(),
  })
  .openapi("CmoUpdates");

export const cmoCommentsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z
    .string()
    .trim()
    .refine((value) => parseCmoCommentCursor(value) !== null, {
      message: "Invalid comments pagination cursor",
    })
    .optional()
    .describe(
      "Opaque pagination cursor returned as nextCursor by the previous page.",
    ),
  network: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .optional()
    .describe("Filter by social network key (e.g. x, linkedin, instagram)."),
  status: z
    .enum(["replied", "owner"])
    .optional()
    .describe(
      "Filter by outcome: replied (answered by Cuso) or owner (left for the owner).",
    ),
});

export const cmoCommentsSchema = z
  .object({
    comments: z.array(cmoCommentSchema),
    total: z
      .number()
      .int()
      .min(0)
      .describe("Total handled comments matching the active filters."),
    hasMore: z.boolean(),
    nextCursor: z.union([z.string(), z.null()]),
    networks: z
      .array(z.string())
      .describe(
        "Distinct networks with handled comments on this Project, independent of the network filter.",
      ),
  })
  .openapi("CmoComments");
export type CmoComments = z.infer<typeof cmoCommentsSchema>;

export const cmoBrandMediaResponseSchema = z
  .object({
    brandMedia: z.union([cmoBrandMediaSchema, z.null()]),
  })
  .openapi("CmoBrandMediaResponse");

export const cmoTurnStartedSchema = z
  .object({ turnId: z.string() })
  .openapi("CmoTurnStarted");

export const cmoAdminRestartResponseSchema = z
  .object({
    restarted: z.literal(true),
    turnId: z.union([z.string(), z.null()]),
  })
  .openapi("CmoAdminRestartResponse");

const cmoPictureAlternativeSchema = z
  .object({
    jobId: z.string(),
    model: z.string().describe("The image model that made it."),
    verdict: z
      .enum(["passed", "rejected", "failed", "waiting"])
      .describe(
        "The check's verdict: passed, rejected (why says what failed), failed (the model made nothing) or waiting.",
      ),
    why: z.union([z.string(), z.null()]),
    chosen: z.boolean().describe("The picture that went on the post."),
    hasImage: z.boolean().describe("A preview is at …/pictures/{jobId}/image."),
    createdAt: z.string(),
  })
  .openapi("CmoPictureAlternative");

export const cmoPictureGroupSchema = z
  .object({
    postId: z.string(),
    network: z.string(),
    scheduledAt: z.union([z.string(), z.null()]),
    headline: z.union([z.string(), z.null()]),
    title: z.union([z.string(), z.null()]),
    pictureKind: z.union([z.string(), z.null()]),
    slot: z.number().int().describe("The slide, 0 for a single picture."),
    postedUrl: z
      .union([z.string(), z.null()])
      .describe("The picture on the post, with its logo."),
    reason: z
      .union([z.string(), z.null()])
      .describe("Why the chosen one won the pick (cmo-v11)."),
    alternatives: z.array(cmoPictureAlternativeSchema),
  })
  .openapi("CmoPictureGroup");

export const cmoPicturesSchema = z
  .object({
    groups: z.array(cmoPictureGroupSchema),
    networks: z
      .array(z.string())
      .describe("Every network with a picture, whatever the filters."),
    months: z
      .array(z.string())
      .describe("Every month (YYYY-MM) with a picture, whatever the filters."),
  })
  .openapi("CmoPictures");

export const cmoPicturesQuerySchema = z.object({
  network: z.string().max(40).optional(),
  month: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .optional()
    .describe("YYYY-MM: only posts that go out that month."),
  chosen: z
    .enum(["true", "false"])
    .optional()
    .describe("true: only pictures that went on a post."),
});

export const cmoPictureParamsSchema = cmoProjectParamsSchema.extend({
  jobId: z.string().uuid(),
});

export const cmoResultsNetworkSchema = z
  .object({
    provider: z.string(),
    publishedPosts: z.number().int().min(0),
    measuredPosts: z.number().int().min(0),
    views: z.number().int().min(0).nullable(),
    reactions: z.number().int().min(0).nullable(),
    clicks: z.union([z.number().int().min(0), z.null()]),
  })
  .openapi("CmoResultsNetwork");

export const cmoResultsTopPostSchema = z
  .object({
    id: z.string(),
    provider: z.string(),
    title: z.string(),
    publishedAt: dateTimeSchema,
    views: z.number().int().min(0).nullable(),
    reactions: z.number().int().min(0).nullable(),
    clicks: z.union([z.number().int().min(0), z.null()]),
  })
  .extend({
    trackedLinks: z
      .array(trackedLinkSchema.extend(outcomeSchema.shape))
      .optional(),
    ...outcomeSchema.shape,
  })
  .openapi("CmoResultsTopPost");

export const cmoResultsQuerySchema = z.object({
  days: z
    .enum(["30", "90"])
    .optional()
    .describe("Daily series window in days (30 or 90, default 90)."),
});

export const cmoResultsSeriesPointSchema = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    posts: z.number().int().min(0),
    views: z.number().int().min(0).nullable(),
    reactions: z.number().int().min(0).nullable(),
    clicks: z.number().int().min(0).nullable(),
    followers: z.number().int().min(0).nullable(),
  })
  .openapi("CmoResultsSeriesPoint");

export const cmoResultsFollowersNetworkSchema = z
  .object({
    provider: z.string(),
    current: z.number().int().min(0).nullable(),
    delta: z.number().int().nullable(),
  })
  .openapi("CmoResultsFollowersNetwork");

export const cmoResultsFollowersSchema = z
  .object({
    current: z.number().int().min(0).nullable(),
    delta: z.number().int().nullable(),
    baseline: z
      .object({
        total: z.number().int().min(0),
        observedAt: dateTimeSchema,
        basis: z.enum(["measured", "estimated"]),
      })
      .nullable(),
    byNetwork: z.array(cmoResultsFollowersNetworkSchema),
  })
  .openapi("CmoResultsFollowers");

export const cmoResultsPeriodSummarySchema = z
  .object({
    days: z.number().int().min(0),
    postsPerWeek: z.number().min(0),
    avgViewsPerPost: z.number().min(0).nullable(),
    avgReactionsPerPost: z.number().min(0).nullable(),
    clicksPerWeek: z.number().min(0).nullable(),
  })
  .openapi("CmoResultsPeriodSummary");

export const cmoResultsBeforeAfterSchema = z
  .object({
    before: cmoResultsPeriodSummarySchema,
    after: cmoResultsPeriodSummarySchema,
  })
  .openapi("CmoResultsBeforeAfter");

export const cmoResultsSchema = z
  .object({
    seoOutcomes: z.array(cmoSeoOutcomeSchema).optional(),
    windowDays: z.number().int().positive(),
    social: z.object({
      publishedPosts: z.number().int().min(0),
      measuredPosts: z.number().int().min(0),
      totalViews: z.number().int().min(0).nullable(),
      totalReactions: z.number().int().min(0).nullable(),
      totalClicks: z.union([z.number().int().min(0), z.null()]),
      byNetwork: z.array(cmoResultsNetworkSchema),
      topPosts: z.array(cmoResultsTopPostSchema),
      posts: z.array(cmoResultsTopPostSchema).optional(),
    }),
    search: z.union([
      z.object({
        from: z.string(),
        to: z.string(),
        clicks: z.number().int().min(0),
        views: z.number().int().min(0),
        previousClicks: z.union([z.number().int().min(0), z.null()]),
        previousViews: z.union([z.number().int().min(0), z.null()]),
        observedAt: dateTimeSchema,
      }),
      z.null(),
    ]),
    cmoStartedAt: z.union([dateTimeSchema, z.null()]).optional(),
    series: z.array(cmoResultsSeriesPointSchema).optional(),
    followers: cmoResultsFollowersSchema.optional(),
    beforeAfter: z.union([cmoResultsBeforeAfterSchema, z.null()]).optional(),
  })
  .openapi("CmoResults");
export type CmoResults = z.infer<typeof cmoResultsSchema>;

export const cmoStrategyShareSchema = z
  .object({
    token: z.string(),
    shareUrl: z.string().url(),
  })
  .openapi("CmoStrategyShare");

export const sharedCmoStrategySchema = z
  .object({
    businessName: z.string(),
    websiteUrl: z.string(),
    brandSummary: z.union([z.string(), z.null()]),
    gtmModel: z.union([z.enum(CMO_GTM_MODELS), z.null()]),
    alternatives: z.array(
      z.object({
        name: z.string(),
        url: z.string().optional(),
        note: z.string().optional(),
      }),
    ),
    approved: z.boolean(),
    createdAt: dateTimeSchema,
    strategy: cmoPlanSchema,
  })
  .openapi("SharedCmoStrategy");
export type SharedCmoStrategy = z.infer<typeof sharedCmoStrategySchema>;
