import { z } from "@hono/zod-openapi";
import {
  SEO_AUDIT_PLAN_LIMITS as limits,
  type SeoAuditPlan,
  seoAuditPlanInsightSchema,
  seoAuditPlanKinds,
  seoAuditPlanLeverSchema,
  seoAuditPlanLevers,
  seoAuditPlanMonth,
  seoAuditPlanPriority,
  seoAuditPlanSchema,
  seoAuditPlanScopeSchema,
} from "@/schemas/seo-audit-plan.schema";
import { seoUrlSchema } from "@/schemas/seo-page.schema";
import { reportObject } from "./project-seo-public-report";
import type { PublicSeoPayload } from "./project-seo-report";
import { auditedSeoPageKey } from "./project-seo-site-findings";

// The SEO worker's plan (seo-bot audit-recommendation.ts): the first step is flat, the later steps are in nextSteps.
// A model wrote the text, so a part that is optional and not readable is left out, and never fails the import.
const words = (max: number) => z.string().trim().min(1).max(max);
const part = <T extends z.ZodType>(schema: T) =>
  schema.optional().catch(undefined);
// A phrase that is not readable is left out on its own: the rest of the list stays.
const phrases = (max: number) =>
  part(
    z
      .array(z.unknown())
      .transform((items) =>
        items.flatMap((item) => {
          const phrase = words(limits.phrase).safeParse(item);
          return phrase.success ? [phrase.data] : [];
        }),
      )
      .pipe(z.array(z.string()).min(1).max(max)),
  );
const MAX_LINKS = 3;
const workerStep = z.object({
  pageUrl: part(seoUrlSchema),
  kind: part(z.enum(seoAuditPlanKinds)),
  lever: part(z.enum(seoAuditPlanLevers)),
  priority: part(seoAuditPlanPriority),
  action: words(limits.action),
  why: words(limits.why),
  nextCheck: words(limits.nextCheck),
  order: part(words(limits.order)),
  queries: phrases(limits.queries),
  keywords: phrases(limits.keywords),
  ideas: phrases(limits.ideas),
  wording: part(words(limits.wording)),
  window: part(seoAuditPlanMonth),
  scope: part(seoAuditPlanScopeSchema),
  /** One link is one action: the page's action that cites one of these findings of the page. */
  links: part(
    z
      .array(
        z.object({
          pageUrl: seoUrlSchema,
          findings: z.array(z.string().min(1).max(200)).min(1).max(50),
        }),
      )
      .max(MAX_LINKS),
  ),
});
const workerPlan = workerStep.extend({
  summary: part(words(limits.summary)),
  strategy: part(words(limits.strategy)),
  thesis: part(words(limits.thesis)),
  insights: part(z.array(z.unknown())),
  levers: part(z.array(z.unknown())),
  nextSteps: part(z.array(z.unknown())),
  alternative: part(
    z.object({ option: words(limits.option), whyNot: words(limits.option) }),
  ),
  revisit: part(words(limits.revisit)),
  source: part(z.string().max(limits.source)),
});
/** The readable rows of a list, up to `max`: one unreadable row leaves out only itself. */
const readable = <T extends z.ZodType>(
  rows: unknown[] | undefined,
  schema: T,
  max: number,
) =>
  (rows ?? [])
    .flatMap((row) => {
      const parsed = schema.safeParse(row);
      return parsed.success ? [parsed.data as z.infer<T>] : [];
    })
    .slice(0, max);
const defined = <T extends Record<string, unknown>>(row: T) =>
  Object.fromEntries(
    Object.entries(row).filter(
      ([, value]) =>
        value !== undefined && !(Array.isArray(value) && !value.length),
    ),
  );

/**
 * The worker's plan for a full audit, bound to the audit's own pages and actions. A step keeps a page only when the
 * audit holds it, and an action only when the payload holds one for the cited findings. No plan when the first
 * step is not readable or names no audited page, except a site-wide off-site lead. The steps end before the first later step that is not readable.
 * A focused result's plan (seo-bot focusedRecommendation) binds the same way once its lead carries a lever: an
 * older result's one-step plan names no action, so its report keeps Core's plan candidates.
 */
export function readAuditPlan(
  raw: unknown,
  payload: Pick<PublicSeoPayload, "kind" | "pageUrls" | "actions">,
): SeoAuditPlan | undefined {
  const report = reportObject(raw);
  const lead = workerPlan.safeParse(report?.recommendedPlan);
  const focused =
    report?.schema === "sokosumi.seo-result/1" && !!lead.data?.lever;
  if (!report || (payload.kind !== "audit_full" && !focused) || !lead.success)
    return;
  const audited = new Map(
    payload.pageUrls.map((url) => [auditedSeoPageKey(url), url]),
  );
  // A site report prefixes the ids of each page's findings and actions with the page's index.
  const prefixes = new Map<string, string>();
  // A focused result names its findings by their stored ids, on any page of its scope.
  if (focused)
    for (const url of payload.pageUrls)
      prefixes.set(auditedSeoPageKey(url), "");
  else if (report.kind !== "site")
    prefixes.set(auditedSeoPageKey(payload.pageUrls[0]!), "");
  else if (Array.isArray(report.pages))
    report.pages.forEach((page, index) => {
      const child = reportObject(page);
      const url = child?.kind !== "site" && reportObject(child?.request)?.url;
      if (typeof url === "string" && URL.canParse(url))
        prefixes.set(auditedSeoPageKey(url), `${index}:`);
    });
  const step = (row: z.infer<typeof workerStep>) => {
    const { links, pageUrl, ...text } = row;
    const actionIds: string[] = [];
    for (const link of links ?? []) {
      const prefix = prefixes.get(auditedSeoPageKey(link.pageUrl));
      if (prefix === undefined) continue;
      // The prefix names the page. A stored finding id ends with its device ("0:AC-05:mobile").
      const cited = new Set(link.findings.map((id) => prefix + id));
      const action = payload.actions.find((item) =>
        item.findingIds.some((id) =>
          cited.has(focused ? id : id.slice(0, id.lastIndexOf(":"))),
        ),
      );
      if (action && !actionIds.includes(action.id)) actionIds.push(action.id);
    }
    return {
      ...defined(text),
      ...(pageUrl &&
        audited.has(auditedSeoPageKey(pageUrl)) && {
          pageUrl: audited.get(auditedSeoPageKey(pageUrl)),
        }),
      actionIds,
    };
  };
  const {
    nextSteps,
    summary,
    strategy,
    thesis,
    insights,
    levers,
    alternative,
    revisit,
    source,
    ...first
  } = lead.data;
  const siteWideLead =
    report.kind === "site" &&
    first.kind === "offsite" &&
    reportObject(report.recommendedPlan)?.pageUrl === undefined;
  if (
    !siteWideLead &&
    (!first.pageUrl || !audited.has(auditedSeoPageKey(first.pageUrl)))
  )
    return;
  const steps = [step(first)];
  for (const next of nextSteps ?? []) {
    const parsed = workerStep.safeParse(next);
    if (!parsed.success || steps.length === limits.steps) break;
    steps.push(step(parsed.data));
  }
  const named = new Set<string>();
  const stated = new Set<string>();
  const plan = seoAuditPlanSchema.safeParse({
    ...defined({
      summary,
      strategy,
      thesis,
      // A fact stated twice keeps its first row.
      insights: readable(insights, seoAuditPlanInsightSchema, Infinity)
        .filter((row) => !stated.has(row.fact) && stated.add(row.fact))
        .slice(0, limits.insights),
      // A lever named twice keeps its first row.
      levers: readable(levers, seoAuditPlanLeverSchema, Infinity)
        .filter((row) => !named.has(row.lever) && named.add(row.lever))
        .slice(0, limits.levers),
      alternative,
      revisit,
      source,
    }),
    steps,
  });
  return plan.success ? plan.data : undefined;
}

/** The stored plan for a view: only when the view holds every page the plan's steps name. */
export function scopedAuditPlan(
  stored: unknown,
  inView: (url: string) => boolean,
  reportPages: readonly string[],
): SeoAuditPlan | undefined {
  const plan = seoAuditPlanSchema.safeParse(stored);
  if (!plan.success) return;
  const [first] = plan.data.steps;
  if (
    first?.kind === "offsite" &&
    !first.pageUrl &&
    (!reportPages.length || !reportPages.every(inView))
  )
    return;
  return plan.data.steps.every((row) => !row.pageUrl || inView(row.pageUrl))
    ? plan.data
    : undefined;
}
