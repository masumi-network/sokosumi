import { z } from "@hono/zod-openapi";
import { dateTimeSchema } from "@/helpers/datetime";
import { seoRunDiffSchema } from "./project-seo-run-diff.schema";
import { seoAnalysisOutputKindSchema } from "./seo-analysis-enums.schema";
import { seoIdSchema } from "./seo-page.schema";

import { seoRecheckSummarySchema } from "./seo-recheck.schema";

export const seoTimelineSchema = z
  .object({
    id: z.string(),
    kind: z.enum([
      "audit",
      "check",
      "metrics",
      "action",
      "scope",
      "page_change",
    ]),
    title: z.string(),
    at: dateTimeSchema,
    pageIds: z.array(seoIdSchema),
    observationId: z.union([seoIdSchema, z.null()]),
    taskId: z.string().nullable(),
    status: z.string(),
    detail: z.string(),
  })
  .openapi("ProjectSeoTimelineItem");
export const seoRunSchema = z
  .object({
    observationId: seoIdSchema,
    kind: z.string(),
    observedAt: dateTimeSchema,
    /** Critical, major and minor findings on the selected pages. Null where the run read only some of them. */
    issues: z.union([z.number().int().nonnegative(), z.null()]),
    /** Recommended actions on the selected pages in this run. Null where the run read only some of them. */
    actionsCount: z
      .union([z.number().int().nonnegative(), z.null()])
      .optional(),
    /** Seconds from the request to the saved result. Null where no request of this workspace started the run. */
    seconds: z.union([z.number().int().nonnegative(), z.null()]),
    /** The SEO monitor whose scheduled Run made this result. Null for a one-off check. */
    monitorId: z.union([seoIdSchema, z.null()]).optional(),
    /** What this check changed against the earlier comparable check. Absent for the first check of its kind. */
    runDiff: seoRunDiffSchema.optional(),
    /** Whole-run checks on recommendations and issue findings from the previous audit. */
    recheck: seoRecheckSummarySchema.optional(),
    /** The page check of a batch saved this run: it read only the pages no full audit of its batch read. */
    batchPageCheck: z.literal(true).optional(),
  })
  .openapi("ProjectSeoRun");
export const seoJobSchema = z
  .object({
    id: seoIdSchema,
    kind: seoAnalysisOutputKindSchema,
    status: z.enum(["requested", "running", "completed", "failed"]),
    taskId: z.string().nullable(),
    pageIds: z.array(seoIdSchema),
    scopeVersion: z.number().int(),
    createdAt: dateTimeSchema,
    /** The request that started this analysis with others: one full audit per focus page and one page check. Absent for a single analysis. */
    batchId: seoIdSchema.optional(),
    /** The focus page of a full audit in a batch. Absent for a page check and a single analysis. */
    primaryPageId: seoIdSchema.optional(),
  })
  .openapi("ProjectSeoAnalysis");

const seoJobStatusSchema = seoJobSchema.shape.status;

/**
 * The checks one request of focus pages started, whatever the page and date filters of the read: every check of a
 * batch with at least one check of the selected pages.
 */
export const seoAnalysisBatchSchema = z
  .object({
    id: seoIdSchema,
    /** Running while a check runs; partial when some checks failed and the others finished. */
    state: z.enum(["running", "completed", "partial", "failed"]),
    startedAt: dateTimeSchema,
    checks: z.array(
      z.object({
        analysisId: seoIdSchema,
        kind: z.enum(["audit_full", "page_check"]),
        status: seoJobStatusSchema,
        taskId: z.string().nullable(),
        /** As the active check's: the Task is open, and the check failed or the Task waits for its owner. A Task the reader cannot see counts through a failed check only. */
        needsAttention: z.boolean(),
        pageIds: z.array(seoIdSchema),
        /** The focus page of a full audit. Null for the page check. */
        focusPageId: z.union([seoIdSchema, z.null()]),
        /** When the check saved its result. Null until then. */
        savedAt: z.union([dateTimeSchema, z.null()]),
        /** Critical, major and minor findings on the pages of this check. Null without a result, or where it checked nothing. */
        issues: z.union([z.number().int().nonnegative(), z.null()]),
      }),
    ),
  })
  .openapi("ProjectSeoAnalysisBatch");

/** Only public milestones. The worker never sends URLs, model text or evidence here. */
export const seoCheckProgressSchema = z.strictObject({
  stage: z.enum([
    "reading",
    "search",
    "review",
    "site",
    "competition",
    "opportunities",
    "plan",
    "report",
    "delivery",
  ]),
  percent: z.int().min(1).max(99),
  estimatedFinishAt: z.iso.datetime(),
});

/**
 * One check in flight for the owner, whatever the page and date filters of the read: its Task is open. It does not
 * block a check a person starts. A check whose Task waits for its owner comes first, then a running check before a
 * waiting one, a full audit before another kind, then the newest.
 */
export const seoActiveCheckSchema = z
  .object({
    analysisId: seoIdSchema,
    kind: seoAnalysisOutputKindSchema,
    /** `failed`: Core rejected the report, and its Task is still open. */
    status: z.enum(["requested", "running", "failed"]),
    pageIds: z.array(seoIdSchema),
    createdAt: dateTimeSchema,
    /** The check's Task, where the reader can open it. Null otherwise. */
    taskId: z.union([seoIdSchema, z.null()]),
    /** The Task waits for the reader: credits, an input, an approval, a sign-in or a grant. False when the reader cannot see it. */
    needsAttention: z.boolean(),
    progress: seoCheckProgressSchema.nullable().optional(),
  })
  .openapi("ProjectSeoActiveCheck");

export const workspaceAnalysisFields = {
  analysisBatches: z.array(seoAnalysisBatchSchema).optional(),
  /** Null when no check is in flight. */
  activeCheck: z.union([seoActiveCheckSchema, z.null()]).optional(),
};
