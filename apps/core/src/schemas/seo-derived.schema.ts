import { z } from "@hono/zod-openapi";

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
/** The feeds Core queues. A claim names the feeds its worker answers; Core serves only these of them. */
export const SEO_DERIVED_FEEDS = [
  SEARCH_CONSOLE_FEED,
  AUDIT_DISCOVERY_FEED,
] as const;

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

/** The input of any feed: Core serves it as stored, and checks it again before it does. */
export const seoDerivedInputSchema = z.discriminatedUnion("feed", [
  seoDerivedSearchConsoleInputSchema,
  seoDerivedAuditDiscoveryInputSchema,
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
    insight: seoDerivedInsightSchema.nullable(),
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

export const seoDerivedResultSchema = z.discriminatedUnion("feed", [
  seoDerivedSearchConsoleResultSchema,
  seoDerivedAuditDiscoveryResultSchema,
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

/** On a Search Console metric row of a sync seo-bot derived: its stored insight. Absent on a sync from before it. */
export const seoMetricDerivedFields = {
  derivedInsight: seoDerivedInsightSchema.nullable().optional(),
};
