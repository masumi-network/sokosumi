import { z } from "@hono/zod-openapi";
import { seoAuditPlanKinds } from "./seo-audit-plan.schema";
import { seoUrlSchema } from "./seo-page.schema";

export const SEO_PLAN_HISTORY_LIMITS = {
  thesis: 240,
  levers: 5,
  steps: 7,
  action: 200,
  verdicts: 10,
  note: 160,
  kind: 64,
} as const;

const limits = SEO_PLAN_HISTORY_LIMITS;
const bounded = (max: number) => z.string().min(1).max(max);

export const seoHistoryLeverSchema = z.object({
  lever: z.enum([
    "foundations",
    "content",
    "internal_links",
    "authority",
    "measurement",
  ]),
  status: z.enum(["in_plan", "not_now"]),
  why: bounded(limits.note),
});

export const seoHistoryStepSchema = z.object({
  kind: z.enum(seoAuditPlanKinds).optional(),
  pageUrl: seoUrlSchema.optional(),
  action: bounded(limits.action),
});

const previousPlan = z.object({
  /** UTC date of the imported audit's observedAt timestamp. */
  deliveredOn: z.iso.date(),
  source: z.enum(["search_console", "ga4", "public"]),
  thesis: bounded(limits.thesis).optional(),
  levers: z.array(seoHistoryLeverSchema).max(limits.levers).optional(),
  steps: z.array(seoHistoryStepSchema).min(1).max(limits.steps),
});

export const seoHistoryVerdictSchema = z.object({
  id: z.uuid(),
  pageUrl: seoUrlSchema,
  changeSource: z.enum(["cuso_done", "audit_recheck"]),
  changedOn: z.iso.date(),
  verdictOn: z.iso.date(),
  windowStart: z.iso.date().nullable(),
  windowEnd: z.iso.date().nullable(),
  outcome: z.enum([
    "effect detected",
    "no effect detected",
    "not measurable",
    "change not confirmed",
    "not crawled after change",
  ]),
  direction: z.enum(["up", "down"]).nullable(),
  controlled: z.boolean(),
  reason: bounded(limits.note).optional(),
  title: bounded(limits.note).optional(),
  kind: bounded(limits.kind).optional(),
});

export const seoTaskPlanHistorySchema = z
  .object({
    version: z.literal(1),
    taskId: z.string(),
    siteKey: z.string(),
    previousPlan: z.union([previousPlan, z.null()]),
    impactVerdicts: z.array(seoHistoryVerdictSchema).max(limits.verdicts),
  })
  .openapi("SeoTaskPlanHistory");

export type SeoTaskPlanHistory = z.infer<typeof seoTaskPlanHistorySchema>;
export type SeoHistoryVerdict = z.infer<typeof seoHistoryVerdictSchema>;
