import { z } from "@hono/zod-openapi";
import { dateTimeSchema } from "@/helpers/datetime";
import { seoIdSchema, seoUrlSchema } from "./seo-page.schema";

/**
 * The SEO bot's Search Console sections of a site report (its ticket 77 reads): the index state of one daily batch of
 * sitemap URLs, the content refresh queue, and queries that several pages share. They are Search Console data, so Core
 * keeps them only in the requesting owner's private observation of the audit, never in the public report.
 */
const text = z.string().max(2000);
const state = z.string().max(500).nullable();
/** URL Inspection's RFC 3339 instant, as the derived index feed reads it. */
const crawlTime = z.iso.datetime({ offset: true }).nullable();
const day = z.iso.date();
const period = z.object({ first: day, last: day });
const coverage = z.array(text).max(50);
const count = z.number().int().nonnegative();

export const SITE_INDEX_ACTION_PREFIX = "index-coverage:";

/** The audit's index state of a sitemap URL: the same statuses as a Task's index assessment. */
const coverageRow = z.object({
  url: seoUrlSchema,
  verdict: state,
  coverageState: state,
  lastCrawlTime: crawlTime,
  googleCanonical: z.string().max(2048).nullable(),
  userCanonical: z.string().max(2048).nullable(),
  indexingState: state.optional(),
  robotsTxtState: state.optional(),
  pageFetchState: state.optional(),
  /** Absent in a report from before the site index Action. */
  status: z
    .enum(["indexed", "issue", "review", "expected_exclusion", "unavailable"])
    .optional(),
});

/** One site-level Action for the sitemap URLs Google should index and has not. It never stands for the start page. */
export const seoSiteIndexActionSchema = z.object({
  /** Stable across audits and batches, so its Task carries over. */
  id: z.string().regex(/^index-coverage:[A-Za-z]{1,100}$/),
  scope: z.literal("site"),
  code: z.string().max(100),
  title: text,
  action: text,
  severity: z.enum(["critical", "major", "minor"]),
  effort: z.enum(["low", "medium", "high"]),
  expectedEffect: text,
  why: text,
  steps: z.array(text).max(20),
  urls: z
    .array(
      z.object({
        url: seoUrlSchema,
        coverageState: state,
        lastCrawlTime: crawlTime,
      }),
    )
    .min(1)
    .max(2000),
});

export const seoIndexCoverageSchema = z.object({
  property: z.string().min(1).max(500),
  /** This audit's batch of the sitemap URLs, from 0. */
  batch: count,
  batches: count,
  /** The sitemap URLs under the property. */
  total: count,
  /** The batch's URLs by Google's coverage state. */
  counts: z.record(z.string().max(500), count),
  rows: z.array(coverageRow).max(2000),
  coverage,
  /** Absent when no URL qualifies, and in a report from before it. A malformed Action is dropped, not the section. */
  action: seoSiteIndexActionSchema.optional().catch(undefined),
});

const clicks = z.object({
  before: count,
  after: count,
  yearBefore: count,
  yearAfter: count,
});
export const seoRefreshQueueSchema = z.object({
  before: period,
  after: period,
  yearBefore: period,
  yearAfter: period,
  rows: z
    .array(
      z.object({
        url: seoUrlSchema,
        clicks,
        impressions: z.object({ before: count, after: count }),
        position: z.object({
          before: z.number().nullable(),
          after: z.number().nullable(),
        }),
        cause: z.enum([
          "fewer impressions",
          "lower position",
          "fewer clicks per impression",
        ]),
        explanations: z.array(text).max(20),
        step: text,
      }),
    )
    .max(50),
  coverage,
});

export const seoCannibalizationSchema = z.object({
  period,
  queries: z
    .array(
      z.object({
        query: z.string().max(500),
        impressions: count,
        pages: z
          .array(
            z.object({
              url: seoUrlSchema,
              clicks: count,
              impressions: count,
              share: z.number().min(0).max(1),
            }),
          )
          .max(50),
      }),
    )
    .max(50),
  coverage,
});

/** The private observation's payload. Each section is dropped alone when it is malformed. */
export const storedSiteSearchConsoleSchema = z.object({
  indexCoverage: seoIndexCoverageSchema.optional().catch(undefined),
  refreshQueue: seoRefreshQueueSchema.optional().catch(undefined),
  cannibalization: seoCannibalizationSchema.optional().catch(undefined),
});
export type StoredSiteSearchConsole = z.infer<
  typeof storedSiteSearchConsoleSchema
>;

export const seoSiteSearchConsoleSchema = z
  .object({
    /** The audit whose private Search Console read this is. Task links of its Action use this observation. */
    observationId: seoIdSchema,
    observedAt: dateTimeSchema,
    indexCoverage: seoIndexCoverageSchema
      .extend({
        action: seoSiteIndexActionSchema
          .extend({
            taskId: z.string().nullable(),
            status: z.enum(["recommended", "task_created", "implemented"]),
          })
          .optional(),
      })
      .optional(),
    refreshQueue: seoRefreshQueueSchema.optional(),
    cannibalization: seoCannibalizationSchema.optional(),
  })
  .openapi("ProjectSeoSiteSearchConsole");

export const workspaceSiteSearchConsoleFields = {
  /** The viewer's private Search Console sections of the newest site audit in the period. Null when there are none. */
  siteSearchConsole: z.union([seoSiteSearchConsoleSchema, z.null()]).optional(),
};
