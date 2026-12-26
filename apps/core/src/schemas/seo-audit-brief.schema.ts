import { z } from "@hono/zod-openapi";
import {
  maxPageOutcomeEvents,
  seoBriefOutcome,
  seoGoalInvestigation,
  seoLandingEventSchema,
  seoOutcomeCountries,
  seoOutcomeWindow,
} from "./seo-landing-outcomes.schema";
import {
  SEO_MAX_PAGES,
  seoBriefAction,
  seoIdSchema,
  seoSecondaryAction,
  validSeoActions,
} from "./seo-page.schema";

export const seoBriefObjective = z.enum(["sales", "traffic", "support"]);
export const seoBriefPageRole = z.enum([
  "guide",
  "product",
  "pricing",
  "support",
  "comparison",
  "other",
]);

export const seoBriefSuggestionQuery = z.strictObject({ pageId: seoIdSchema });
export const seoBriefSuggestionSchema = z
  .strictObject({
    action: seoBriefAction.nullable(),
    role: seoBriefPageRole.optional(),
    objective: seoBriefObjective.optional(),
    audience: z.string().max(120).optional(),
    sitemapUrl: z.url().max(2048).optional(),
    primaryLocale: z.string().optional(),
    // Private setup evidence, never part of a worker brief.
    marketOutcomes: z
      .strictObject({
        action: seoBriefAction,
        propertyId: z.string(),
        from: z.string(),
        to: z.string(),
        countries: seoOutcomeCountries,
      })
      .optional(),
    marketAdvice: z
      .array(
        z.strictObject({
          countryCode: z.string(),
          languageCode: z.string(),
          reason: z.enum(["shipping", "regional", "traffic"]),
        }),
      )
      .max(12)
      .optional(),
    /** Explicit destinations in priced product offers on this page. */
    shippingCountries: z
      .array(z.string().regex(/^[A-Z]{2}$/))
      .max(32)
      .optional(),
    alternatePages: z
      .array(
        z.strictObject({
          locale: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/),
          url: z.url().max(2048),
        }),
      )
      .max(12)
      .optional(),
    locales: z
      .array(z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/))
      .max(12)
      .optional(),
  })
  .openapi("SeoBriefSuggestion");

const text = (max: number) => z.string().trim().min(1).max(max).nullable();
const shortTextLimit = 300;
const constraintsLimit = 600;
const page = z
  .strictObject({
    pageId: seoIdSchema,
    role: seoBriefPageRole.nullable(),
    job: text(shortTextLimit),
    action: seoBriefAction.nullable(),
    secondaryAction: seoSecondaryAction.optional(),
    completionEvent: seoLandingEventSchema.optional(),
    indexIntent: z.enum(["index", "exclude", "unknown"]),
  })
  .refine(
    validSeoActions,
    "Choose a different primary goal before adding a secondary goal",
  );

export const seoBriefContent = z.strictObject({
  objective: seoBriefObjective.nullable(),
  audience: text(shortTextLimit),
  outcome: text(shortTextLimit),
  constraints: text(constraintsLimit),
  pages: z
    .array(page)
    .max(SEO_MAX_PAGES)
    .refine(
      (pages) =>
        new Set(pages.map((item) => item.pageId)).size === pages.length,
      "Describe each page once",
    ),
});
export type SeoBriefContent = z.infer<typeof seoBriefContent>;
export const saveSeoAuditBriefRequestSchema = seoBriefContent
  .extend({
    expectedRevision: z.number().int().nonnegative(),
  })
  .openapi("SaveSeoAuditBriefRequest");

const followUp = z.strictObject({
  pageId: seoIdSchema,
  changedAt: z.iso.datetime().nullable(),
  lastCrawlAt: z.iso.datetime().nullable(),
  latestClosedGoal: seoOutcomeWindow
    .extend({
      event: seoLandingEventSchema,
      timeZone: z.string().min(1).max(100),
    })
    .optional(),
  goalInvestigation: seoGoalInvestigation.optional(),
  outcomes: z.array(seoBriefOutcome).max(maxPageOutcomeEvents).optional(),
  status: z.enum(["awaiting_recrawl", "recrawled", "unknown"]),
  indexReview: z.enum([
    "expected_exclusion",
    "review_exclusion",
    "review_indexing",
    "unknown",
    "matches_intent",
  ]),
});
export type SeoBriefFollowUp = z.infer<typeof followUp>;
export const seoAuditBriefSchema = seoBriefContent
  .extend({
    revision: z.number().int().nonnegative(),
    updatedAt: z.iso.datetime().nullable(),
    followUps: z.array(followUp).max(SEO_MAX_PAGES),
    priorities: z
      .array(
        z.strictObject({
          pageId: seoIdSchema,
          why: z.array(z.string()),
          nextStep: z.string(),
        }),
      )
      .max(SEO_MAX_PAGES),
  })
  .openapi("SeoAuditBrief");
export type SeoAuditBrief = z.infer<typeof seoAuditBriefSchema>;
