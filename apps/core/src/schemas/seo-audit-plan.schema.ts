import { z } from "@hono/zod-openapi";
import { seoUrlSchema } from "./seo-page.schema";

/** The limits sit a little above the SEO worker's own, so a small change there does not drop a plan here. */
export const SEO_AUDIT_PLAN_LIMITS = {
  summary: 900,
  strategy: 750,
  action: 200,
  why: 700,
  order: 400,
  nextCheck: 400,
  option: 300,
  revisit: 500,
  phrase: 200,
  wording: 300,
  source: 200,
  thesis: 300,
  fact: 200,
  implication: 200,
  leverWhy: 200,
  queries: 8,
  keywords: 8,
  ideas: 4,
  steps: 7,
  insights: 4,
  levers: 5,
} as const;
const limits = SEO_AUDIT_PLAN_LIMITS;
const words = (max: number) => z.string().min(1).max(max);

export const seoAuditPlanKinds = [
  "access",
  "fix",
  "content",
  "links",
  "offsite",
  "measure",
] as const;

/** A target month, as YYYY-MM. */
export const seoAuditPlanMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

export const seoAuditPlanPriority = z.enum([
  "high",
  "medium",
  "low",
  "uncertain",
]);

export const seoAuditPlanInsightSources = [
  "search_console",
  "analytics",
  "crawl",
  "keywords",
  "competitors",
  "backlinks",
] as const;

/** Each lever stands for step kinds: foundations for access and fix, content for content, and so on. */
export const seoAuditPlanLevers = [
  "foundations",
  "content",
  "internal_links",
  "authority",
  "measurement",
] as const;

/** One fact the plan stands on, with its number and what the number is out of ("14 of 38 pages ..."). */
export const seoAuditPlanInsightSchema = z.object({
  // A bare number says nothing: the fact names what it counts.
  fact: z.string().trim().min(1).max(limits.fact).regex(/\d/).regex(/\p{L}/u),
  source: z.enum(seoAuditPlanInsightSources),
  /** Optional concise strategic takeaway explaining what this signal means for the plan. */
  implication: z.string().trim().min(1).max(limits.implication).optional(),
});

/** A lever the worker weighed: in the plan, or left out for now with its reason. */
export const seoAuditPlanLeverSchema = z.object({
  lever: z.enum(seoAuditPlanLevers),
  status: z.enum(["in_plan", "not_now"]),
  why: z.string().trim().min(1).max(limits.leverWhy),
});

/** The audited pages a step touches, and their Search Console totals for the report window where known. */
export const seoAuditPlanScopeSchema = z.object({
  pages: z.int().min(1),
  /** The audited pages in the report. */
  sitePages: z.int().min(1).optional(),
  impressions: z.int().min(0).optional(),
  clicks: z.int().min(0).optional(),
});

export const seoAuditPlanStepSchema = z.object({
  /** Absent for a step that is not about one audited page. */
  pageUrl: seoUrlSchema.optional(),
  kind: z.enum(seoAuditPlanKinds).optional(),
  /** The growth lever the SEO worker gives the step by its kind. Plans from before it have none. */
  lever: z.enum(seoAuditPlanLevers).optional(),
  /** Estimated priority in this audit. Older plans and rule-based fallbacks can omit it. */
  priority: seoAuditPlanPriority.optional(),
  action: words(limits.action),
  why: words(limits.why),
  nextCheck: words(limits.nextCheck),
  /** Why the step stands at this position of the plan. */
  order: words(limits.order).optional(),
  queries: z.array(words(limits.phrase)).max(limits.queries).optional(),
  /** The keywords of the audit records the step cites. The worker's code writes them, never a model. */
  keywords: z.array(words(limits.phrase)).max(limits.keywords).optional(),
  ideas: z.array(words(limits.phrase)).max(limits.ideas).optional(),
  wording: words(limits.wording).optional(),
  window: seoAuditPlanMonth.optional(),
  scope: seoAuditPlanScopeSchema.optional(),
  /** The report's own actions this step stands for, as the report's action ids. Empty when none matches. */
  actionIds: z.array(z.string().max(200)).max(3),
});

/** The plan the SEO worker wrote for one audit: every text is the worker's own English text. */
export const seoAuditPlanSchema = z
  .object({
    summary: words(limits.summary).optional(),
    strategy: words(limits.strategy).optional(),
    /** One sentence: where the site's search growth comes from, and the order of attack. */
    thesis: words(limits.thesis).optional(),
    insights: z
      .array(seoAuditPlanInsightSchema)
      .max(limits.insights)
      .optional(),
    levers: z
      .array(seoAuditPlanLeverSchema)
      .max(limits.levers)
      .refine(
        (rows) => new Set(rows.map((row) => row.lever)).size === rows.length,
        "Each lever at most once",
      )
      .optional(),
    steps: z.array(seoAuditPlanStepSchema).min(1).max(limits.steps),
    alternative: z
      .object({ option: words(limits.option), whyNot: words(limits.option) })
      .optional(),
    revisit: words(limits.revisit).optional(),
    /** "evidence" for a plan the worker's code built; else the id of the model that wrote it. */
    source: z.string().max(limits.source).optional(),
  })
  .openapi("SeoAuditPlan");
export type SeoAuditPlan = z.infer<typeof seoAuditPlanSchema>;
