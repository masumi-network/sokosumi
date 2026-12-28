import { z } from "@hono/zod-openapi";
import { dateTimeSchema } from "@/helpers/datetime";
import { seoMarketNote, seoMarkets } from "./project-seo-markets.schema";
import { seoStrategyBusinessSchema } from "./project-seo-product-competitors.schema";
import { seoAuditPlanLevers } from "./seo-audit-plan.schema";

/** The longest text field of a stored strategy. */
export const SEO_STRATEGY_TEXT_MAX_LENGTH = 20_000;
const text = z.string().max(SEO_STRATEGY_TEXT_MAX_LENGTH);
/** The longest label of a stored strategy: a reach, a kind, a topic word. */
export const SEO_STRATEGY_LABEL_MAX_LENGTH = 100;
const label = z.string().max(SEO_STRATEGY_LABEL_MAX_LENGTH);
const url = z.string().max(4096);
const count = z.number().finite().nullable();
/** The SEO bot writes at most 1500 characters. One character can be 2 UTF-16 units, which is what the check counts. */
export const SEO_STRATEGY_DRAFT_MAX_LENGTH = 3000;

/** The SEO bot's place notes are a few lines; more are cut at import. */
export const SEO_STRATEGY_PLACES_NOTES_MAX = 20;

/** The one place of a promotion action: where the owner posts or gets listed. */
export const seoStrategyPlaceSchema = z.object({
  name: text.min(1),
  url,
  form: label,
});

/** How hard a place is to act on, and why (seo-bot place-ease.ts). Reports from before it have none. */
export const seoStrategyPlaceEase = {
  ease: z.enum(["easy", "medium", "hard"]).optional(),
  easeReason: z
    .enum(["text", "self", "answer", "review", "mention", "author"])
    .optional(),
  /** Of the sets of Google results the action rests on, the ones that show the place. */
  reads: z
    .object({ seen: z.number().int().min(0), total: z.number().int().min(0) })
    .optional(),
};

/** At most this many rows of a feature reach or article idea section; the SEO bot reads at most 10. */
export const SEO_KEYWORD_REACH_ROWS_MAX = 10;
/** At most this many competing products; the SEO bot reads at most 3. */
export const SEO_RIVAL_HOSTS_MAX = 3;
/** At most this many keyword rows per competing product; the SEO bot reads at most 100. */
export const SEO_RIVAL_ROWS_MAX = 100;
/** At most this many topic words of the site; Core cuts the rest at import. */
export const SEO_TOPIC_WORDS_MAX = 50;
/** A host name has at most 253 characters (DNS). */
const SEO_HOST_MAX_LENGTH = 253;

/** The reach of each feature's best search that no keyword group holds (SEO bot ticket 76). */
export const seoFeatureReachSchema = z
  .array(
    z.object({
      feature: text,
      keyword: text,
      /** Monthly searches in the suggestions read. */
      volume: z.number().finite(),
      /** Monthly searches in the overview read (the recent mean when the trend falls). */
      demand: count,
      reach: label,
      position: count,
      note: text.nullable(),
    }),
  )
  .max(SEO_KEYWORD_REACH_ROWS_MAX)
  .optional();
/** The organic keywords of each competing product, most searches first (SEO bot ticket 76). */
export const seoRivalHostSchema = z.object({
  host: z.string().min(1).max(SEO_HOST_MAX_LENGTH),
  /** The keywords the host ranks for in the vendor's database; the rows are the first of them. */
  total: count,
  /** The site's topic words the rows were matched against; none when the site has too few keyword rows. */
  topicWords: z.array(label).max(SEO_TOPIC_WORDS_MAX),
  rows: z
    .array(
      z.object({
        keyword: text,
        volume: count,
        position: count,
        url: url.nullable(),
        /** The keyword holds a topic word of the site. A host with other products ranks for their keywords too. */
        topic: z.boolean(),
      }),
    )
    .max(SEO_RIVAL_ROWS_MAX),
});
export const seoRivalKeywordsSchema = z
  .array(seoRivalHostSchema)
  .max(SEO_RIVAL_HOSTS_MAX)
  .optional();
/** Searches the product's users make before they need it, as article ideas (SEO bot ticket 76). They convert low. */
export const seoArticleIdeasSchema = z
  .array(
    z.object({
      topic: text,
      feature: text,
      keyword: text.nullable(),
      demand: count,
      reach: label,
      position: count,
      note: text.nullable(),
      suggestions: z
        .array(z.object({ keyword: text, volume: z.number().finite() }))
        .max(SEO_KEYWORD_REACH_ROWS_MAX)
        .nullable(),
    }),
  )
  .max(SEO_KEYWORD_REACH_ROWS_MAX)
  .optional();
/**
 * Why the audit looked for article ideas: no keyword passed the recommendation rule for this cause (SEO bot rule v2).
 * Absent when the ideas had another trigger, or in an older report.
 */
export const seoArticleIdeasCauseSchema = z
  .enum(["fit", "competition", "demand"])
  .optional();
export type SeoKeywordReach = {
  featureReach?: z.infer<typeof seoFeatureReachSchema>;
  rivalKeywords?: z.infer<typeof seoRivalKeywordsSchema>;
  articleIdeas?: z.infer<typeof seoArticleIdeasSchema>;
  articleIdeasCause?: z.infer<typeof seoArticleIdeasCauseSchema>;
};

export const seoStrategyPurpose = z.enum(["sales", "traffic"]);
export const seoStrategyPurposeSource = z.enum(["owner", "inferred"]);
const demand = z.number().finite().nonnegative();
const missing = z.number().int().nonnegative();
export const seoStrategyIntentDemand = z.object({
  buyer: demand,
  informational: demand,
  other: demand,
});
export const seoStrategyMissingDemand = z.object({
  buyer: missing,
  informational: missing,
  other: missing,
});
export const seoStrategyOpportunity = z.object({
  pageUrl: url,
  keyword: text.min(1),
  demand: z.number().finite().positive(),
  reach: z.enum(["ranks", "in reach"]),
});

const maxForumQuestions = 5;
const maxForumTitle = 300;
const forumSource = z
  .url({ protocol: /^https?$/ })
  .max(4096)
  .refine((value) => {
    const url = URL.parse(value);
    return url && !url.username && !url.password;
  });
const forumQuestion = z.object({
  title: z
    .string()
    .trim()
    .min(1)
    .max(maxForumTitle)
    .regex(/[?？؟]/u),
  url: forumSource.optional(),
});
const seoForumQuestions = z.array(forumQuestion).max(maxForumQuestions);
export const importedSeoForumQuestions = z
  .array(
    forumQuestion
      .extend({
        url: forumSource.optional().catch(undefined),
      })
      .transform(({ url, ...question }) => ({
        ...question,
        ...(url !== undefined ? { url } : {}),
      })),
  )
  .max(maxForumQuestions);

export const seoOtherRanking = z.object({
  pageUrl: url,
  keyword: text.min(1),
  device: z.enum(["mobile", "desktop"]),
  rank: z.number().int().positive(),
});

const seoStrategyGroup = z.object({
  otherRankings: z.array(seoOtherRanking).max(2000).optional(),
  disputedIntent: z.literal(true).optional(),
  lead: text,
  keywords: z.array(text).max(100),
  pageUrl: url.nullable(),
  volume: count,
  recent: count,
  trend: z.enum(["falling", "rising", "flat"]).nullable(),
  reach: label,
  position: count,
  forums: z.boolean().optional(),
  forumQuestions: seoForumQuestions.optional(),
});
const strategyGroupsMax = 1000;

/** The site audit names a few brand terms; a longer list is not a brand. */
export const SEO_DETECTED_BRAND_TERM_LIMIT = 10;

/** The strategy results of a site audit that Core keeps. The helper checks each URL at import. */
export const seoRankingMarkets = z
  .array(
    z.object({
      countryCode: z.string().regex(/^[A-Z]{2}$/),
      languageCode: z.string().regex(/^[a-z]{2,3}$/),
      targeting: z.enum(["regional", "language", "unconfirmed"]).optional(),
      visibility: z
        .object({
          top10: z.int().nonnegative().optional(),
          next10: z.int().nonnegative().optional(),
          visits: z.number().nonnegative().optional(),
        })
        .optional(),
      rows: z
        .array(
          z.object({
            keyword: z.string().min(1).max(2048),
            intent: z
              .enum([
                "informational",
                "commercial",
                "transactional",
                "navigational",
              ])
              .optional(),
            otherLanguage: z.boolean().optional(),
            difficulty: z.number().min(0).max(100).optional(),
            formats: z
              .array(
                z.enum([
                  "local_pack",
                  "shopping",
                  "video",
                  "featured_snippet",
                  "people_also_ask",
                  "ai_overview",
                  "images",
                ]),
              )
              .max(7)
              .optional(),
            demand: z
              .object({
                through: z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/),
                previous: z.int().nonnegative(),
                recent: z.int().nonnegative(),
              })
              .optional(),
            primary: z
              .object({
                countryCode: z.string().regex(/^[A-Z]{2}$/),
                position: z.int().positive(),
                volume: z.number().nonnegative().nullable(),
              })
              .optional(),
            position: z.number().positive(),
            volume: z.number().nonnegative().nullable(),
            url: z.string().max(8192),
          }),
        )
        .max(100),
    }),
  )
  .min(1)
  .max(2);

const seoStrategyFields = z.object({
  rankingMarkets: seoRankingMarkets.optional(),
  markets: seoMarkets.optional(),
  marketNote: seoMarketNote.optional(),
  business: seoStrategyBusinessSchema.optional(),
  verdict: label,
  why: text,
  purpose: seoStrategyPurpose.optional(),
  purposeSource: seoStrategyPurposeSource.optional(),
  purposeOpportunity: seoStrategyOpportunity.optional(),
  demandByIntent: seoStrategyIntentDemand.optional(),
  missingDemandByIntent: seoStrategyMissingDemand.optional(),
  groups: z.array(seoStrategyGroup).max(strategyGroupsMax),
  actions: z
    .array(
      z.object({
        kind: label,
        title: text,
        why: text,
        expectedEffect: text,
        effort: z.enum(["low", "medium", "high"]),
        limit: text.nullable(),
        /** The SEO worker's worklist group: always "suggestions" for a strategy action. Older rows have none. */
        priority: z.literal("suggestions").optional(),
        /** The SEO worker's growth lever for the action. Older rows have none. */
        lever: z.enum(seoAuditPlanLevers).optional(),
        ...seoStrategyPlaceEase,
        /** A promotion action names one place to post in or to get listed on. Older rows have none. */
        place: seoStrategyPlaceSchema.optional(),
        /** The text the audit wrote for the place, for the owner to read and post. */
        draft: z.string().max(SEO_STRATEGY_DRAFT_MAX_LENGTH).optional(),
        targets: z
          .array(
            z.object({
              url,
              title: text.nullable(),
              type: label,
              /** How many of the audit's SERP reads list the page. Older rows have none. */
              serps: z.number().int().nonnegative().nullable().optional(),
              state: label.nullable(),
              ...seoStrategyPlaceEase,
            }),
          )
          .max(20),
      }),
    )
    .max(50),
  /**
   * Why a promotion place is missing or has no text: a community whose terms ban promotion, a place the audit's agent
   * left out or did not answer for. Older rows have none.
   */
  placesNotes: z.array(text).max(SEO_STRATEGY_PLACES_NOTES_MAX).optional(),
  /** The keyword reach sections of the site audit. Older rows have none. */
  featureReach: seoFeatureReachSchema,
  rivalKeywords: seoRivalKeywordsSchema,
  articleIdeas: seoArticleIdeasSchema,
  articleIdeasCause: seoArticleIdeasCauseSchema,
});
// A missing or malformed extension in a saved observation must leave the older evidence readable.
const {
  purpose,
  purposeSource,
  purposeOpportunity,
  demandByIntent,
  missingDemandByIntent,
} = seoStrategyFields.shape;
export const seoStrategyPayloadSchema = seoStrategyFields.extend({
  rankingMarkets: seoStrategyFields.shape.rankingMarkets.catch(undefined),
  markets: seoStrategyFields.shape.markets.catch(undefined),
  marketNote: seoStrategyFields.shape.marketNote.catch(undefined),
  business: seoStrategyFields.shape.business.catch(undefined),
  purpose: purpose.catch(undefined),
  purposeSource: purposeSource.catch(undefined),
  purposeOpportunity: purposeOpportunity.catch(undefined),
  demandByIntent: demandByIntent.catch(undefined),
  missingDemandByIntent: missingDemandByIntent.catch(undefined),
  groups: z
    .array(
      seoStrategyGroup.extend({
        forums: seoStrategyGroup.shape.forums.catch(undefined),
        forumQuestions: seoStrategyGroup.shape.forumQuestions.catch(undefined),
      }),
    )
    .max(strategyGroupsMax),
  /** The brand terms the audit found on the site. Older rows have none; the workspace reads them on their own. */
  brandTerms: z
    .array(z.string().min(1).max(100))
    .min(1)
    .max(SEO_DETECTED_BRAND_TERM_LIMIT)
    .optional()
    .catch(undefined),
});
export type SeoStrategyPayload = z.infer<typeof seoStrategyPayloadSchema>;

export const seoStrategySchema = seoStrategyFields
  .extend({
    marketRecoveryFileId: z.string().min(1).max(128).optional(),
    observationId: z.string().uuid(),
    observedAt: dateTimeSchema,
    /** The Market of the audit: its keyword numbers hold for this Market only. */
    countryCode: z.string().nullable(),
    languageCode: z.string().nullable(),
  })
  .openapi("ProjectSeoStrategy");
