import { z } from "@hono/zod-openapi";
import { seoSeveritySchema } from "@/schemas/seo-analysis-enums.schema";
import { seoDeviceSchema } from "@/schemas/seo-audit-coverage.schema";
import { seoDismissalReasonSchema } from "./project-seo-review-dismissal.schema";
import { seoUrlSchema } from "./seo-page.schema";
import { taskWorkerContextSchema } from "./task-worker-context.schema";

/** Newest owner corrections a strategy plan reads. Older ones stay on the audit page. */
export const SEO_TASK_CORRECTION_LIMIT = 20;
/** A finding with more evidence than this is not sent. Cutting it would break the exact match. */
export const SEO_TASK_CORRECTION_EVIDENCE_LIMIT = 20;
export const SEO_TASK_CORRECTION_EVIDENCE_LENGTH = 1000;

export const seoTaskCorrectionsRequestSchema = z
  .strictObject({ expectedContext: taskWorkerContextSchema })
  .openapi("SeoTaskCorrectionsRequest");

/** One finding the owner dismissed, with the exact evidence it was dismissed on. */
export const seoTaskCorrectionSchema = z
  .strictObject({
    rowId: z.string().min(1).max(200),
    pageUrl: seoUrlSchema,
    device: z.union([seoDeviceSchema, z.null()]),
    title: z.string().min(1).max(500),
    severity: seoSeveritySchema,
    evidence: z
      .array(z.string().max(SEO_TASK_CORRECTION_EVIDENCE_LENGTH))
      .min(1)
      .max(SEO_TASK_CORRECTION_EVIDENCE_LIMIT),
    countryCode: z.string().min(1).max(8),
    languageCode: z.string().min(1).max(16),
    rulebookVersion: z.string().min(1).max(100),
    reason: seoDismissalReasonSchema.optional(),
  })
  .openapi("SeoTaskCorrection");

export const seoTaskCorrectionsSchema = z
  .strictObject({
    version: z.literal(1),
    taskId: z.string(),
    corrections: z
      .array(seoTaskCorrectionSchema)
      .max(SEO_TASK_CORRECTION_LIMIT),
  })
  .openapi("SeoTaskCorrections");

export type SeoTaskCorrection = z.infer<typeof seoTaskCorrectionSchema>;
