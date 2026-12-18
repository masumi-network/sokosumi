import { z } from "@hono/zod-openapi";

import { dateTimeSchema } from "@/helpers/datetime";

import { seoUrlSchema } from "./seo-page.schema";
import { seoPageDiscoverySchema } from "./seo-page-discovery.schema";

/**
 * The derived-observation contract with the global SEO worker (masumi-network/seo-bot#679,
 * seo-bot agent/lib/derived-search-console.ts). After each Search Console sync Core queues
 * the sync's query/page rows and daily series; seo-bot answers with its opportunities and
 * period insight. Core stores the answer and its reads project it: Core keeps no thresholds
 * and no recommendation text for a sync that has one.
 */
export const SEO_DERIVED_INPUT_SCHEMA = "sokosumi.seo-derived-input/1";
export const SEO_DERIVED_RESULT_SCHEMA = "sokosumi.seo-derived/1";
export const SEARCH_CONSOLE_FEED = "search_console";
/** An audit's page discovery (masumi-network/seo-bot#681, seo-bot agent/lib/derived-audit-discovery.ts). */
export const AUDIT_DISCOVERY_FEED = "audit_discovery";
/** An audit's link and sitemap evidence (masumi-network/seo-bot#680, seo-bot agent/lib/derived-site-evidence.ts). */
export const SITE_EVIDENCE_FEED = "site_evidence";
/** A sync's URL Inspection of a project's pages (seo-bot#680, agent/lib/derived-index.ts). */
export const INDEX_INSPECTION_FEED = "index_inspection";
/**
 * One page's GA4 landing periods after a sync (seo-bot#680, agent/lib/derived-ga4-followup.ts). One sync
 * covers several pages, so its rows store the feed as `ga4_followup:<pageId>`, one per page.
 */
export const GA4_FOLLOWUP_FEED = "ga4_followup";
/** The feeds Core queues. A claim names the feeds its worker answers; Core serves only these of them. */
export const SEO_DERIVED_FEEDS = [
  SEARCH_CONSOLE_FEED,
  AUDIT_DISCOVERY_FEED,
  SITE_EVIDENCE_FEED,
  INDEX_INSPECTION_FEED,
  GA4_FOLLOWUP_FEED,
] as const;
export type SeoDerivedFeed = (typeof SEO_DERIVED_FEEDS)[number];

/** The worker's limits (seo-bot MAX_QUERY_ROWS, MAX_DAILY_ROWS, MAX_BRAND_NAMES, MAX_BRAND_NAME_CHARS). */
export const SEO_DERIVED_MAX_QUERY_ROWS = 250;
export const SEO_DERIVED_MAX_DAILY_ROWS = 400;
export const SEO_DERIVED_MAX_BRAND_NAMES = 20;
export const SEO_DERIVED_MAX_BRAND_NAME_CHARS = 200;
/** seo-bot MAX_DISCOVERY_ROWS: rows of one page list or of the query/page list, each one Search Console read. */
export const SEO_DERIVED_MAX_DISCOVERY_ROWS = 5_000;
/** seo-bot DERIVED_INPUT_MAX_BYTES: the most of a claim reply, envelope included, the worker reads. */
export const SEO_DERIVED_INPUT_MAX_BYTES = 9_352_384;
/** seo-bot MAX_SYNC_OPPORTUNITIES: the list the workspace shows. */
const MAX_OPPORTUNITIES = 10;

// The worker refuses a day the calendar does not have, such as 2026-02-30.
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((date) => {
    const time = Date.parse(`${date}T00:00:00Z`);
    return !Number.isNaN(time) && new Date(time).toISOString().startsWith(date);
  }, "No such day");
// The worker reads the time with an offset; the result echoes it, so Core compares the string.
const instant = z
  .string()
  .max(64)
  .refine(
    (value) =>
      /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) &&
      Number.isFinite(Date.parse(value)),
    "An ISO 8601 time with an offset",
  );
const count = z.number().finite().nonnegative();
const nullableNumber = z.number().finite().nullable();

const queryRow = z
  .looseObject({
    query: z.string().min(1).max(2048),
    // Raw, as Core stores it: the opportunity id hashes this string.
    pageUrl: seoUrlSchema,
    clicks: count,
    impressions: count,
    averagePosition: z.number().finite().min(1),
  })
  .refine((row) => row.clicks <= row.impressions, "Clicks exceed impressions");

export const seoDerivedSearchConsoleInputSchema = z
  .strictObject({
    schema: z.literal(SEO_DERIVED_INPUT_SCHEMA),
    feed: z.literal(SEARCH_CONSOLE_FEED),
    derivationId: z.uuid(),
    property: z.string().min(1).max(500),
    from: day,
    to: day,
    timeZone: z.string().min(1).max(100),
    /** Absent on web search. */
    searchType: z.string().min(1).max(40).optional(),
    /** When Core read Google for this sync. The result echoes it. */
    observedAt: instant,
    coverage: z.enum(["complete", "partial", "unavailable"]),
    /** The sync's notes report lost data, or a partial read without Google's final data. */
    lostData: z.boolean(),
    rows: z.array(queryRow).max(SEO_DERIVED_MAX_QUERY_ROWS),
    /** The stored daily points, oldest first. A day Google did not report is null, never 0. */
    daily: z
      .array(
        z.strictObject({
          date: day,
          clicks: nullableNumber,
          impressions: nullableNumber,
          position: nullableNumber,
        }),
      )
      .max(SEO_DERIVED_MAX_DAILY_ROWS)
      .optional(),
    /** The owner's brand terms: a query that names one is no opportunity. */
    brandNames: z
      .array(z.string().min(1).max(SEO_DERIVED_MAX_BRAND_NAME_CHARS))
      .max(SEO_DERIVED_MAX_BRAND_NAMES)
      .optional(),
  })
  .refine((input) => input.from <= input.to, "The period ends before it starts")
  .openapi("SeoDerivedSearchConsoleInput");
export type SeoDerivedSearchConsoleInput = z.infer<
  typeof seoDerivedSearchConsoleInputSchema
>;

const discoveryCount = z
  .number()
  .int()
  .nonnegative()
  .max(Number.MAX_SAFE_INTEGER);
/** One Search Console page list. `truncated`: the read was full, so a page missing from it is unknown, not zero. */
const pageList = z
  .strictObject({
    rows: z
      .array(
        z
          .strictObject({
            pageUrl: seoUrlSchema,
            clicks: discoveryCount,
            impressions: discoveryCount,
          })
          .refine(
            (row) => row.clicks <= row.impressions,
            "Clicks exceed impressions",
          ),
      )
      .max(SEO_DERIVED_MAX_DISCOVERY_ROWS),
    truncated: z.boolean(),
  })
  .refine(
    (list) =>
      new Set(list.rows.map((row) => row.pageUrl)).size === list.rows.length,
    "A page twice in one list",
  );
const period = z
  .strictObject({ from: day, to: day })
  .refine((p) => p.from <= p.to, "The period ends before it starts");
export type SeoDerivedPageList = z.infer<typeof pageList>;

/** The raw Search Console lists of one audit; seo-bot screens the pages and picks each page's evidence query. */
export const seoDerivedAuditDiscoveryInputSchema = z
  .strictObject({
    schema: z.literal(SEO_DERIVED_INPUT_SCHEMA),
    feed: z.literal(AUDIT_DISCOVERY_FEED),
    derivationId: z.uuid(),
    property: z.string().min(1).max(500),
    /** When Core read Google for this discovery. The result echoes it. */
    observedAt: instant,
    /** The audit's period. */
    period,
    /** The 28 days ending with the audit period. */
    recent: period,
    /** The 28 days before `recent`. */
    previous: period,
    pages: z.strictObject({
      period: pageList,
      /** null: Core's read of this window failed. */
      recent: pageList.nullable(),
      previous: pageList.nullable(),
    }),
    /** The recent window grouped by query and page, in Google's order. null: Core's read failed. */
    queries: z
      .strictObject({
        rows: z.array(queryRow).max(SEO_DERIVED_MAX_DISCOVERY_ROWS),
        truncated: z.boolean(),
      })
      .nullable(),
    brandNames: z
      .array(z.string().min(1).max(SEO_DERIVED_MAX_BRAND_NAME_CHARS))
      .max(SEO_DERIVED_MAX_BRAND_NAMES)
      .optional(),
  })
  .refine(
    (input) =>
      input.previous.to < input.recent.from &&
      input.period.from <= input.previous.from &&
      input.recent.to <= input.period.to,
    "The windows overlap or leave the audit period",
  )
  .openapi("SeoDerivedAuditDiscoveryInput");
export type SeoDerivedAuditDiscoveryInput = z.infer<
  typeof seoDerivedAuditDiscoveryInputSchema
>;

/** Core's stored times as `Date.toISOString()` writes them: seo-bot compares these strings. */
const utcInstant = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  .refine(
    // A regex-shaped date that is no date (month 99) would throw in toISOString.
    (value) =>
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString() === value,
    "A Date.toISOString() time",
  );
const googleVerdict = z.enum([
  "PASS",
  "PARTIAL",
  "FAIL",
  "NEUTRAL",
  "VERDICT_UNSPECIFIED",
]);
/** Core's page limit per audit and project (SEO_MAX_PAGES); seo-bot MAX_EVIDENCE_PAGES and MAX_INDEX_PAGES. */
const MAX_PAGES = 10;
/** seo-bot MAX_SITEMAP_SOURCES: sitemap sources of all targets of one evidence. */
export const SEO_DERIVED_MAX_SITEMAP_SOURCES = 100;
/** seo-bot MAX_EARLIER_READINGS (Core SEO_SITE_HISTORY_LIMIT). */
export const SEO_DERIVED_MAX_EARLIER_READINGS = 20;
const pageUrls = (max: number) => z.array(seoUrlSchema).max(max);

const siteEvidenceTarget = z.strictObject({
  targetUrl: seoUrlSchema,
  donorUrls: pageUrls(MAX_PAGES),
  contentDonorUrls: pageUrls(MAX_PAGES),
  sitemapUrls: pageUrls(SEO_DERIVED_MAX_SITEMAP_SOURCES),
  /** The audit's own HTTP read of the target. */
  response: z
    .strictObject({
      status: z.number().int().min(100).max(599),
      finalUrl: seoUrlSchema.optional(),
      declaredCanonical: seoUrlSchema.optional(),
    })
    .optional(),
  /** The Task's URL Inspection of the target, only when Google answered. */
  google: z
    .strictObject({
      verdict: googleVerdict,
      coverageState: z.string().max(500).nullable(),
      googleCanonical: z.string().max(2048).nullable(),
    })
    .optional(),
  /** The target's donors in the earlier complete readings of the same page sample, oldest first. */
  earlier: z
    .array(z.strictObject({ at: utcInstant, donorUrls: pageUrls(MAX_PAGES) }))
    .max(SEO_DERIVED_MAX_EARLIER_READINGS)
    .optional(),
});
export type SeoDerivedSiteEvidenceTarget = z.infer<typeof siteEvidenceTarget>;

/** One audit's site evidence with its Google inspection and donor history; seo-bot answers each target's status. */
export const seoDerivedSiteEvidenceInputSchema = z
  .strictObject({
    schema: z.literal(SEO_DERIVED_INPUT_SCHEMA),
    feed: z.literal(SITE_EVIDENCE_FEED),
    derivationId: z.uuid(),
    /** When Core stored the evidence. The result echoes it. */
    observedAt: utcInstant,
    complete: z.boolean(),
    sampledPages: pageUrls(MAX_PAGES),
    targets: z.array(siteEvidenceTarget).max(MAX_PAGES),
  })
  .refine(
    (input) =>
      input.targets.reduce((sum, t) => sum + t.sitemapUrls.length, 0) <=
      SEO_DERIVED_MAX_SITEMAP_SOURCES,
    "More sitemap sources than one evidence holds",
  )
  .refine(
    (input) =>
      input.targets.every((t) =>
        (t.earlier ?? []).every(
          (r, i, all) =>
            (i === 0 || all[i - 1]!.at <= r.at) && r.at <= input.observedAt,
        ),
      ),
    "Earlier readings are not oldest first, before this one",
  )
  .openapi("SeoDerivedSiteEvidenceInput");
export type SeoDerivedSiteEvidenceInput = z.infer<
  typeof seoDerivedSiteEvidenceInputSchema
>;

const indexState = z.string().max(500).nullable();
/** A sync's stored URL Inspections, as Core keeps them (seoIndexedPageSchema). Core has no pageFetchState. */
export const seoDerivedIndexInputSchema = z
  .strictObject({
    schema: z.literal(SEO_DERIVED_INPUT_SCHEMA),
    feed: z.literal(INDEX_INSPECTION_FEED),
    derivationId: z.uuid(),
    /** When the sync read Google. The result echoes it. */
    observedAt: instant,
    pages: z
      .array(
        z.strictObject({
          pageUrl: seoUrlSchema,
          verdict: googleVerdict,
          coverageState: indexState,
          indexingState: indexState.optional(),
          robotsTxtState: indexState.optional(),
          lastCrawlTime: z.iso.datetime({ offset: true }).nullable(),
          googleCanonical: z.string().max(2048).nullable(),
          userCanonical: z.string().max(2048).nullable(),
        }),
      )
      .max(MAX_PAGES),
  })
  .refine(
    (input) =>
      new Set(input.pages.map((page) => page.pageUrl)).size ===
      input.pages.length,
    "A page is listed twice",
  )
  .openapi("SeoDerivedIndexInput");
export type SeoDerivedIndexInput = z.infer<typeof seoDerivedIndexInputSchema>;

/** seo-bot MAX_GA4_SAMPLES (Core SEO_RESULT_LIMIT). */
export const SEO_DERIVED_MAX_GA4_SAMPLES = 100;
const ga4Count = z.number().int().nonnegative();
/** One page's GA4 landing periods as Core assembles them for its follow-up reviews. */
export const seoDerivedGa4FollowupInputSchema = z
  .strictObject({
    schema: z.literal(SEO_DERIVED_INPUT_SCHEMA),
    feed: z.literal(GA4_FOLLOWUP_FEED),
    derivationId: z.uuid(),
    /** When the sync read GA4. The result echoes it. */
    observedAt: instant,
    pageUrl: seoUrlSchema,
    samples: z
      .array(
        z.strictObject({
          observationId: z.uuid(),
          observedAt: utcInstant,
          from: day,
          to: day,
          timeZone: z.string().min(1).max(64),
          /** Connection version, property and time zone: periods of different keys never compare. */
          dataset: z.string().min(1).max(1000),
          sessions: ga4Count,
          engagementSeconds: z.number().finite().nonnegative(),
          /** Absent: no event receipt for the period, not zero. */
          purchases: ga4Count.optional(),
          signups: ga4Count.optional(),
        }),
      )
      .max(SEO_DERIVED_MAX_GA4_SAMPLES),
  })
  .refine(
    (input) =>
      input.samples.every(
        (s) => s.from <= s.to && s.from >= "2000-01-01" && s.to <= "2999-12-31",
      ),
    "A period ends before it starts, or is out of bounds",
  )
  .refine(
    (input) =>
      new Set(input.samples.map((s) => `${s.from}:${s.to}`)).size ===
      input.samples.length,
    "A period is listed twice",
  )
  .openapi("SeoDerivedGa4FollowupInput");
export type SeoDerivedGa4FollowupInput = z.infer<
  typeof seoDerivedGa4FollowupInputSchema
>;

/** The input of any feed: Core serves it as stored, and checks it again before it does. */
export const seoDerivedInputSchema = z.discriminatedUnion("feed", [
  seoDerivedSearchConsoleInputSchema,
  seoDerivedAuditDiscoveryInputSchema,
  seoDerivedSiteEvidenceInputSchema,
  seoDerivedIndexInputSchema,
  seoDerivedGa4FollowupInputSchema,
]);

const OPPORTUNITY_ID = /^gsc:query:[0-9a-f]{16}$/;
const window = z.object({ from: day, to: day });

export const seoDerivedInsightSchema = z
  .object({
    kind: z.literal("clicks_fell_position_held"),
    previous: window,
    current: window,
    beforeClicks: count,
    afterClicks: count,
    beforeImpressions: count,
    afterImpressions: count,
    beforePosition: z.number().finite(),
    afterPosition: z.number().finite(),
  })
  .openapi("SeoDerivedInsight");

const opportunity = z.object({
  /** `gsc:query:` + 16 hex of sha256(JSON.stringify([query, pageUrl])): Core's id before the move, so Task links hold. */
  id: z.string().regex(OPPORTUNITY_ID),
  /** The ids of the query variants folded into this one. A Task linked by any of them finds this opportunity. */
  aliasIds: z
    .array(z.string().regex(OPPORTUNITY_ID))
    .max(SEO_DERIVED_MAX_QUERY_ROWS),
  kind: z.literal("opportunity"),
  rule: z.enum(["snippet_review", "striking_distance"]),
  pageUrl: seoUrlSchema,
  query: z.string().min(1).max(2048),
  position: z.number().finite(),
  impressions: count,
  clicks: count,
  findingIds: z.array(z.string()).max(0),
  title: z.string().min(1).max(4000),
  why: z.string().min(1).max(8000),
  effort: z.enum(["low", "medium"]),
  expectedEffect: z.string().min(1).max(4000),
  edit: z.null(),
  evidence: z.array(z.string().max(8000)).max(20),
});

export const seoDerivedSearchConsoleResultSchema = z
  .looseObject({
    schema: z.literal(SEO_DERIVED_RESULT_SCHEMA),
    feed: z.literal(SEARCH_CONSOLE_FEED),
    /** seo-bot bumps it when the same input can give another result. */
    rulesVersion: z.int().positive(),
    derivationId: z.uuid(),
    /** The input's observedAt: which input the result answers. */
    observedAt: z.string(),
    /** The impression floor both rules used. */
    minImpressions: count,
    opportunities: z.array(opportunity).max(MAX_OPPORTUNITIES),
    insight: z.union([seoDerivedInsightSchema, z.null()]),
  })
  .openapi("SeoDerivedSearchConsoleResult");
export type SeoDerivedSearchConsoleResult = z.infer<
  typeof seoDerivedSearchConsoleResultSchema
>;
export type SeoDerivedOpportunity =
  SeoDerivedSearchConsoleResult["opportunities"][number];

export const seoDerivedAuditDiscoveryResultSchema = z
  .looseObject({
    schema: z.literal(SEO_DERIVED_RESULT_SCHEMA),
    feed: z.literal(AUDIT_DISCOVERY_FEED),
    rulesVersion: z.int().positive(),
    derivationId: z.uuid(),
    observedAt: z.string(),
    /** The impression floor of the suggestions. For display or debugging only. */
    minImpressions: count,
    /** Stored as the audit's auditPageDiscovery, as is. */
    discovery: seoPageDiscoverySchema,
  })
  .openapi("SeoDerivedAuditDiscoveryResult");

const dayCount = z.number().int().nonnegative();
export const seoDerivedSiteEvidenceResultSchema = z
  .looseObject({
    schema: z.literal(SEO_DERIVED_RESULT_SCHEMA),
    feed: z.literal(SITE_EVIDENCE_FEED),
    rulesVersion: z.int().positive(),
    derivationId: z.uuid(),
    observedAt: z.string(),
    /** One per input target, in input order. */
    targets: z
      .array(
        z.looseObject({
          targetUrl: seoUrlSchema,
          status: z.enum([
            "fix_link",
            "review_redirect",
            "strengthen_links",
            "review",
            "observed",
          ]),
          /** One sentence for the owner: what to check or change. */
          // A sentence that can quote two full page URLs (4,096 characters each).
          action: z
            .string()
            .min(1)
            .max(2 * 4096 + 1000),
          trend: z
            .strictObject({
              previousAt: utcInstant,
              previousCount: dayCount,
              currentCount: dayCount,
              decline: z
                .strictObject({
                  points: z
                    .array(z.strictObject({ at: utcInstant, count: dayCount }))
                    .length(3),
                  missingDonorUrls: pageUrls(3).min(1),
                })
                .optional(),
            })
            .optional(),
        }),
      )
      .max(MAX_PAGES),
  })
  .openapi("SeoDerivedSiteEvidenceResult");
export type SeoDerivedSiteEvidenceResult = z.infer<
  typeof seoDerivedSiteEvidenceResultSchema
>;

/** What Core shows of one page's derived index assessment. */
export const seoDerivedIndexPageSchema = z
  .object({
    status: z.enum([
      "indexed",
      "issue",
      "review",
      "expected_exclusion",
      "unavailable",
    ]),
    report: z.boolean(),
    reason: z.string().min(1).max(2000),
    suggestedFix: z.string().min(1).max(2000).nullable(),
    evidence: z.array(z.string().max(2000)).max(20),
    /** seo-bot's rating; only on an issue. */
    issue: z
      .object({
        code: z.string().regex(/^[a-z][A-Za-z]{1,39}$/),
        title: z.string().min(1).max(200),
        action: z.string().min(1).max(200),
        severity: z.enum(["critical", "major", "minor"]),
        effort: z.enum(["low", "medium", "high"]),
        expectedEffect: z.string().min(1).max(600),
      })
      .optional(),
    /** Google's verdict needs no fix. */
    fine: z.boolean(),
    /** The evidence lines worth showing beyond Google's own fields. */
    details: z.array(z.string().max(2000)).max(20),
  })
  .openapi("SeoDerivedIndexPage");
export type SeoDerivedIndexPage = z.infer<typeof seoDerivedIndexPageSchema>;

export const seoDerivedIndexResultSchema = z
  .looseObject({
    schema: z.literal(SEO_DERIVED_RESULT_SCHEMA),
    feed: z.literal(INDEX_INSPECTION_FEED),
    rulesVersion: z.int().positive(),
    derivationId: z.uuid(),
    observedAt: z.string(),
    /** One per input page, in input order. */
    pages: z
      .array(
        z.looseObject({
          pageUrl: seoUrlSchema,
          ...seoDerivedIndexPageSchema.shape,
        }),
      )
      .max(MAX_PAGES),
  })
  .openapi("SeoDerivedIndexResult");
export type SeoDerivedIndexResult = z.infer<typeof seoDerivedIndexResultSchema>;

const ga4Metric = z.enum([
  "engagement_changed",
  "purchase_rate_changed",
  "signup_rate_changed",
]);
const ga4Period = z.strictObject({ from: day, to: day, sessions: ga4Count });
export const seoDerivedGa4FollowupResultSchema = z
  .looseObject({
    schema: z.literal(SEO_DERIVED_RESULT_SCHEMA),
    feed: z.literal(GA4_FOLLOWUP_FEED),
    rulesVersion: z.int().positive(),
    derivationId: z.uuid(),
    observedAt: z.string(),
    pageUrl: seoUrlSchema,
    /** The zone to format the action's day in; null with no period. */
    timeZone: z.string().min(1).max(64).nullable(),
    /** Which metric a decision is measured by, per the page's brief goal. A pair not listed has none. */
    measures: z
      .array(
        z.strictObject({
          decisionKind: z.enum(["content_opportunity", "offer_availability"]),
          goal: z.string().max(100).nullable(),
          metric: ga4Metric,
        }),
      )
      .max(20),
    /** Per metric, the action days with a review; a day in no range has none. */
    metrics: z
      .array(
        z.strictObject({
          metric: ga4Metric,
          ranges: z
            .array(
              z.strictObject({
                fromDay: day.nullable(),
                toDay: day.nullable(),
                review: z.strictObject({
                  kind: ga4Metric,
                  before: z.number().finite(),
                  after: z.number().finite(),
                  baselineObservationId: z.uuid(),
                  baselineObservedAt: utcInstant,
                  observationId: z.uuid(),
                  observedAt: utcInstant,
                  beforePeriod: ga4Period,
                  afterPeriod: ga4Period,
                }),
              }),
            )
            .max(SEO_DERIVED_MAX_GA4_SAMPLES * 3 + 1),
        }),
      )
      .max(3),
  })
  .openapi("SeoDerivedGa4FollowupResult");
export type SeoDerivedGa4FollowupResult = z.infer<
  typeof seoDerivedGa4FollowupResultSchema
>;

export const seoDerivedResultSchema = z.discriminatedUnion("feed", [
  seoDerivedSearchConsoleResultSchema,
  seoDerivedAuditDiscoveryResultSchema,
  seoDerivedSiteEvidenceResultSchema,
  seoDerivedIndexResultSchema,
  seoDerivedGa4FollowupResultSchema,
]);
export type SeoDerivedResult = z.infer<typeof seoDerivedResultSchema>;

export const seoDerivedClaimRequestSchema = z
  .object({
    /** The feeds this worker answers. An unknown feed is left out, so a newer worker still claims the known ones. */
    feeds: z.array(z.string().min(1).max(64)).min(1).max(20),
  })
  .openapi("SeoDerivedClaimRequest");

export const seoDerivedClaimSchema = z.union([
  z
    .object({
      claimId: z.uuid(),
      /** The claim ends then: another claim can take the derivation after it. */
      claimedUntil: z.iso.datetime(),
      input: seoDerivedInputSchema,
    })
    .openapi("SeoDerivedClaim"),
  z.null(),
]);

export const seoDerivedReceiptSchema = z
  .object({
    derivationId: z.uuid(),
    feed: z.enum(SEO_DERIVED_FEEDS),
    state: z.literal("derived"),
  })
  .openapi("SeoDerivedReceipt");

/** What the workspace shows of seo-bot's stored results, by the row it extends. */
export const seoWorkspaceDerived = {
  /** On a Search Console metric row of a sync seo-bot derived: its stored insight. Absent on a sync from before it. */
  metric: {
    derivedInsight: z.union([seoDerivedInsightSchema, z.null()]).optional(),
  },
  /**
   * On the newest index verdict of a page, the time its sync ran and seo-bot's
   * assessment of it. The assessment is absent on a sync from before it, or
   * while it is pending.
   */
  indexStatusPage: {
    checkedAt: dateTimeSchema,
    derived: seoDerivedIndexPageSchema.optional(),
  },
};
