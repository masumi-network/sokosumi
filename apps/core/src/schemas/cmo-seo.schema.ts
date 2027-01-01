import { z } from "@hono/zod-openapi";
import { cmoSiteBuilderSchema } from "./cmo-seo-builder.schema";
import { seoAuditPlanSchema } from "./seo-audit-plan.schema";
import { searchConsoleDate } from "./seo-impact.schema";
import { seoHistoryVerdictSchema } from "./seo-task-plan-history.schema";

const at = z.string().datetime();

/** One number behind a suggestion, with where and when it was measured. */
export const cmoSeoEvidenceSchema = z
  .object({
    metric: z.enum([
      "searchVolume",
      "difficulty",
      "intent",
      "position",
      "clicks",
      "impressions",
      "ctr",
      "auditIssue",
    ]),
    keyword: z.string().nullable(),
    pageUrl: z.string().nullable(),
    value: z.string(),
    source: z.enum(["keyword_research", "search_console", "weekly_audit"]),
    observedAt: at,
  })
  .openapi("CmoSeoEvidence");
export type CmoSeoEvidence = z.infer<typeof cmoSeoEvidenceSchema>;

/** What a change that went live did, once Google has data for the weeks after it. */
export const cmoSeoImpactSchema = z
  .object({
    /**
     * waiting: the weeks after the change are not complete yet.
     * up, down: the page's clicks moved that way against the rest of the site.
     */
    state: z.enum(["waiting", "up", "down", "no_effect", "not_measurable"]),
    changedAt: at,
    /** The compared weeks; null until Google has crawled the change. */
    windowStart: searchConsoleDate.nullable(),
    windowEnd: searchConsoleDate.nullable(),
    /** The page's clicks from Google in 28 days before the change and in the 28 days compared after. Absent until measured. */
    clicksBefore: z.number().int().optional(),
    clicksAfter: z.number().int().optional(),
  })
  .openapi("CmoSeoImpact");
export type CmoSeoImpact = z.infer<typeof cmoSeoImpactSchema>;

export const cmoSeoSuggestionSchema = z
  .object({
    id: z.string().uuid(),
    /** idea: something the audit suggests doing off the page, or with no failed check behind it. */
    kind: z.enum(["article", "page_change", "landing_page", "idea"]),
    source: z.enum(["audit", "cuso"]),
    title: z.string(),
    keyword: z.string().nullable(),
    pageUrl: z.string().nullable(),
    why: z.string(),
    body: z.string(),
    newText: z.string().nullable(),
    /** A page change: what the page says there today, as Core read it back. */
    currentText: z.string().nullable(),
    element: z.enum(["title", "description", "heading", "text"]).nullable(),
    draft: z.string().nullable(),
    /** A landing page: what it says about the competitor, each with the competitor's own words. */
    sources: z.array(
      z.object({ text: z.string(), sourceUrl: z.string(), quote: z.string() }),
    ),
    evidence: z.array(cmoSeoEvidenceSchema),
    /** approved: the owner said yes, and it is not on the site yet. */
    status: z.enum(["open", "approved", "done", "verified", "dismissed"]),
    createdAt: at,
    doneAt: at.nullable(),
    verifiedAt: at.nullable(),
    /** A change that is live whose effect Core tracks. Absent for the rest. */
    impact: cmoSeoImpactSchema.optional(),
  })
  .openapi("CmoSeoSuggestion");
export type CmoSeoSuggestion = z.infer<typeof cmoSeoSuggestionSchema>;

export const cmoKeywordIdeaSchema = z
  .object({
    editorial: z.literal(true).optional(),
    measuredAt: z.string().datetime().optional(),
    keyword: z.string(),
    searchVolume: z.number().nullable(),
    difficulty: z.number().nullable(),
    intent: z
      .enum(["informational", "navigational", "commercial", "transactional"])
      .nullable(),
    /** Where the site ranks for it today: Search Console's average, else the latest audit's read. */
    position: z.number().nullable(),
    positionSource: z.enum(["search_console", "weekly_audit"]).nullable(),
    /** Search Console, last 28 settled days: how often Google showed the site for it, and the clicks. */
    impressions: z.number().nullable(),
    clicks: z.number().nullable(),
  })
  .openapi("CmoKeywordIdea");
export type CmoKeywordIdea = z.infer<typeof cmoKeywordIdeaSchema>;

export const cmoKeywordSearchSchema = z
  .object({
    topic: z.string(),
    countryCode: z.string(),
    languageCode: z.string(),
    observedAt: at,
    ideas: z.array(cmoKeywordIdeaSchema),
  })
  .openapi("CmoKeywordSearch");
export type CmoKeywordSearch = z.infer<typeof cmoKeywordSearchSchema>;

const searchRowSchema = z.object({
  query: z.string(),
  pageUrl: z.string(),
  clicks: z.number(),
  impressions: z.number(),
  ctr: z.number().nullable(),
  position: z.number().nullable(),
});

export const cmoSearchConsoleSchema = z
  .object({
    status: z.enum([
      "connected",
      "not_connected",
      "no_property",
      "unavailable",
    ]),
    property: z.string().nullable(),
    from: z.string().nullable(),
    to: z.string().nullable(),
    observedAt: at.nullable(),
    totals: z
      .object({
        clicks: z.number(),
        impressions: z.number(),
        ctr: z.number().nullable(),
        position: z.number().nullable(),
      })
      .nullable(),
    /** The same numbers for the 28 days before `from`, for the trend. */
    previousTotals: z
      .object({
        clicks: z.number(),
        impressions: z.number(),
        ctr: z.number().nullable(),
        position: z.number().nullable(),
      })
      .nullable(),
    /** Searches ranked 8 to 20: a better page can reach the first page. */
    nearFirstPage: z.array(searchRowSchema),
    /** Searches seen often near the top but rarely clicked. */
    lowClickRate: z.array(searchRowSchema),
  })
  .openapi("CmoSearchConsole");
export type CmoSearchConsole = z.infer<typeof cmoSearchConsoleSchema>;

export const cmoSeoAuditSchema = z
  .object({
    creditsPerAudit: z.number().int(),
    /** active: runs every week; paused: not paid for; unavailable: the audit service is off here. */
    status: z.enum(["active", "paused", "not_started", "unavailable"]),
    nextRunAt: at.nullable(),
    running: z.boolean(),
    /** Weeks left out because the credits could not cover the audit, newest first. */
    skipped: z.array(at),
    latest: z
      .object({
        observedAt: at,
        checked: z.number().int(),
        passed: z.number().int(),
        /** Checks that found something to fix; one issue can come from several. */
        failedChecks: z.number().int(),
        /** Checks that only recorded a value or a note: nothing to fix. */
        readingChecks: z.number().int(),
        readings: z.array(
          z.object({
            title: z.string(),
            pageUrl: z.string(),
            detail: z.string().nullable(),
          }),
        ),
        issues: z.array(
          z.object({
            title: z.string(),
            pageUrl: z.string(),
            severity: z.enum(["critical", "major", "minor"]),
            detail: z.string().nullable(),
          }),
        ),
        fixes: z.array(
          z.object({
            title: z.string(),
            why: z.string(),
            effort: z.string(),
            pageUrl: z.string(),
          }),
        ),
      })
      .nullable(),
    lastFailedAt: at.nullable(),
    /** When a first audit that failed runs again; null when none is due. */
    retryAt: at.nullable(),
    /** Failed tries of a first audit that never finished; 0 once one did. */
    failedTries: z.number().int(),
  })
  .openapi("CmoSeoAudit");
export type CmoSeoAudit = z.infer<typeof cmoSeoAuditSchema>;

export const cmoAuditAccessSchema = z
  .enum(["public", "search_console", "both"])
  .openapi("CmoAuditAccess");
export type CmoAuditAccess = z.infer<typeof cmoAuditAccessSchema>;

export const cmoSeoOutcomeSchema = z
  .object({
    suggestionId: z.string().uuid(),
    title: z.string(),
    pageUrl: z.string(),
    doneAt: at,
    verifiedAt: at.nullable(),
    readyOn: z.iso.date().optional(),
    article: z.boolean().optional(),
    search: z
      .object({
        from: z.string(),
        to: z.string(),
        clicks: z.number(),
        impressions: z.number(),
      })
      .optional(),
    organic: z
      .object({
        from: z.string(),
        to: z.string(),
        sessions: z.number(),
        keyEvents: z.number(),
        signups: z.number().optional(),
        purchases: z.number().optional(),
      })
      .optional(),
    verdict: seoHistoryVerdictSchema
      .pick({
        outcome: true,
        direction: true,
        controlled: true,
        windowStart: true,
        windowEnd: true,
      })
      .optional(),
  })
  .openapi("CmoSeoOutcome");
export type CmoSeoOutcome = z.infer<typeof cmoSeoOutcomeSchema>;

export const cmoSeoBriefSchema = z
  .object({
    observedAt: at,
    observationId: z.string(),
    thesis: z.string().optional(),
    alternative: z.string().optional(),
    revisit: z.string().optional(),
    decisions: z
      .array(
        z.object({
          key: z.string(),
          suggestionId: z.string().optional(),
          actionIds: z.array(z.string()),
          title: z.string(),
          why: z.string(),
          pageUrl: z.string().optional(),
          query: z.string().optional(),
          evidence: z.array(z.string()),
          nextCheck: z.string().optional(),
          alternative: z.string().optional(),
          kind: z.enum([
            "blocker",
            "edit",
            "content",
            "links",
            "experiment",
            "measure",
          ]),
        }),
      )
      .max(3),
  })
  .openapi("CmoSeoBrief");
export type CmoSeoBrief = z.infer<typeof cmoSeoBriefSchema>;

export const cmoSeoSchema = z
  .object({
    websiteUrl: z.string(),
    countryCode: z.string(),
    languageCode: z.string(),
    audit: cmoSeoAuditSchema,
    brief: cmoSeoBriefSchema.optional(),
    outcomes: z.array(cmoSeoOutcomeSchema).optional(),
    googleAuditAccess: cmoAuditAccessSchema
      .optional()
      .describe(
        "This member’s active Google authorization for this Project’s CMO audits.",
      ),
    searchConsole: cmoSearchConsoleSchema,
    /** Clicks on searches that name the brand and on the others, of the searches Search Console names. */
    brandClicks: z
      .object({ brand: z.number().int(), other: z.number().int() })
      .optional(),
    /** The latest audit's plan. Absent for an audit that wrote none. */
    plan: seoAuditPlanSchema.optional(),
    /** Who puts approved changes on the site. Absent from a Core older than it. */
    siteBuilder: cmoSiteBuilderSchema.optional(),
    /** Up to three open suggestions to do first, the first one leading. */
    next: z.array(z.string().uuid()).max(3).optional(),
    /** Every approved page change that is not on the site yet; `pageChanges` lists the oldest 100. */
    approvedCount: z.number().int().optional(),
    /** The latest audit's ideas. Absent from a Core older than them. */
    ideas: z.array(cmoSeoSuggestionSchema).optional(),
    articles: z.array(cmoSeoSuggestionSchema),
    pageChanges: z.array(cmoSeoSuggestionSchema),
    /** Pages for searches that name a competitor, for the owner to publish. */
    landingPages: z.array(cmoSeoSuggestionSchema),
    keywordSearches: z.array(cmoKeywordSearchSchema),
    /** Keyword searches left today. */
    keywordSearchesLeft: z.number().int(),
  })
  .openapi("CmoSeo");
export type CmoSeo = z.infer<typeof cmoSeoSchema>;

export const cmoKeywordSearchRequestSchema = z
  .object({ topic: z.string().trim().min(2).max(80) })
  .strict()
  .openapi("CmoKeywordSearchRequest");

export const cmoSeoSuggestionParamsSchema = z.object({
  projectId: z.string().uuid(),
  id: z.string().uuid(),
});

export const cmoSeoSuggestionStatusRequestSchema = z
  .object({
    status: z.enum(["open", "approved", "done", "dismissed"]),
    newText: z.string().nullable().optional().openapi({
      description:
        "With approved: the new text the owner read. Core refuses the approval when the suggestion says something else by now.",
    }),
  })
  .strict()
  .openapi("CmoSeoSuggestionStatusRequest");

export const cmoSeoSuggestionTextRequestSchema = z
  .object({
    // The audit calls a change live when the page shows its text: a word
    // or two is on most pages already.
    newText: z.string().trim().min(10).max(2000),
    seenNewText: z.string().openapi({
      description:
        "The new text the owner read. Core refuses the edit when the suggestion says something else by now.",
    }),
  })
  .strict()
  .openapi("CmoSeoSuggestionTextRequest");

export const cmoLandingPageLiveRequestSchema = z
  .object({ url: z.string().trim().url().max(500) })
  .strict()
  .openapi("CmoLandingPageLiveRequest");

export const cmoLandingPageLiveSchema = z
  .object({
    page: cmoSeoSuggestionSchema,
    /** Search ads on this search that now send people to the page. */
    adsUpdated: z.number().int(),
    /** Launched search ads on this search, which keep their address. */
    adsLaunched: z.number().int(),
  })
  .openapi("CmoLandingPageLive");

export const cmoSeoArticleInputSchema = z.object({
  id: z.string().uuid().optional(),
  title: z.string().trim().min(5).max(160),
  keyword: z.string().trim().min(2).max(80),
  why: z.string().trim().min(10).max(600),
  outline: z.string().trim().min(10).max(4000),
  draft: z.string().trim().min(200).max(40_000).optional(),
});
export const cmoSeoPageChangeInputSchema = z.object({
  id: z.string().uuid().optional(),
  pageUrl: z.string().url().max(500),
  title: z.string().trim().min(5).max(160),
  change: z.string().trim().min(10).max(2000),
  newText: z.string().trim().min(2).max(2000),
  why: z.string().trim().min(10).max(600),
  keyword: z.string().trim().min(2).max(80).optional(),
  element: z.enum(["title", "description", "heading", "text"]).optional(),
  currentText: z.string().trim().min(2).max(2000).optional(),
});
