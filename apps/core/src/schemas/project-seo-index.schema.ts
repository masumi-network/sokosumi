import { z } from "@hono/zod-openapi";
import { dateTimeSchema } from "@/helpers/datetime";
import { seoWorkspaceDerived } from "./seo-derived.schema";
import { SEO_MAX_PAGES, seoUrlSchema } from "./seo-page.schema";

export const SEO_MAX_INDEX_ASSESSMENTS = SEO_MAX_PAGES * SEO_MAX_PAGES;
/** Google's index verdict for one page from Search Console URL Inspection. */
export const seoIndexedPageSchema = z
  .object({
    pageUrl: seoUrlSchema,
    verdict: z.enum([
      "PASS",
      "PARTIAL",
      "FAIL",
      "NEUTRAL",
      "VERDICT_UNSPECIFIED",
    ]),
    /** Google's own words, for example "Submitted and indexed". */
    coverageState: z.string().max(500).nullable(),
    robotsTxtState: z.string().max(100).nullable(),
    lastCrawlTime: z.string().datetime({ offset: true }).nullable(),
    googleCanonical: z.string().max(2048).nullable(),
    userCanonical: z.string().max(2048).nullable(),
    indexingState: z.string().max(100).nullable().optional(),
  })
  .strict()
  .openapi("ProjectSeoIndexedPage");
export const seoIndexStatusSchema = z
  .object({
    /** The newest verdict per selected page, each with the time its sync ran. */
    pages: z
      .array(seoIndexedPageSchema.extend(seoWorkspaceDerived.indexStatusPage))
      .max(SEO_MAX_PAGES),
  })
  .openapi("ProjectSeoIndexStatus");
/** The SEO worker's private assessment, separate from the public audit artifact. */
export const seoIndexAssessmentSchema = z
  .object({
    pageUrl: seoUrlSchema,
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
    /** The SEO bot's rating of a reported issue and the Action that fixes it. Older assessments have none. */
    issue: z
      .strictObject({
        /** Names the fault, not its wording: the fix and its Task are keyed by URL and code. */
        code: z.string().regex(/^[a-z][A-Za-z]{1,39}$/),
        title: z.string().min(1).max(200),
        action: z.string().min(1).max(200),
        severity: z.enum(["critical", "major", "minor"]),
        effort: z.enum(["low", "medium", "high"]),
        expectedEffect: z.string().min(1).max(600),
      })
      .optional(),
    /** The Google read the SEO bot judged, as fields. Older assessments have none: Web then reads the evidence lines. */
    inspection: seoIndexedPageSchema
      .omit({ pageUrl: true })
      .extend({
        indexingState: z.string().max(100).nullable(),
        pageFetchState: z.string().max(100).nullable(),
      })
      .strict()
      .optional(),
    /** The SEO bot's call that Google's verdict needs no fix. Older assessments have none. */
    fine: z.boolean().optional(),
    /** The evidence lines the SEO bot says are worth showing. Older assessments have none. */
    details: z.array(z.string().max(2000)).max(20).optional(),
  })
  .strict()
  .refine((value) => value.report === (value.status === "issue"))
  .refine((value) => !value.issue || value.status === "issue");
export const seoIndexTriageSchema = z
  .object({
    assessments: z
      .array(
        seoIndexAssessmentSchema
          .safeExtend({
            taskId: z.string(),
            checkedAt: dateTimeSchema,
            googleReturnedUnknown: z.literal(true).optional(),
            auditPageUrl: seoUrlSchema.optional(),
          })
          .openapi("ProjectSeoIndexAssessedPage"),
      )
      .max(SEO_MAX_INDEX_ASSESSMENTS),
  })
  .openapi("ProjectSeoIndexTriage");
export type SeoIndexedPage = z.infer<typeof seoIndexedPageSchema>;
