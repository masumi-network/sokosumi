import { z } from "@hono/zod-openapi";
import type { ProjectSeoImpactVerdict } from "@sokosumi/database";
import { reportObject } from "@/helpers/project-seo-public-report";
import { seoImpactResultSchema } from "@/schemas/seo-impact-worker.schema";
import { seoUrlSchema } from "@/schemas/seo-page.schema";
import {
  SEO_PLAN_HISTORY_LIMITS as limits,
  type SeoHistoryVerdict,
  type SeoTaskPlanHistory,
  seoHistoryLeverSchema,
  seoHistoryStepSchema,
  seoHistoryVerdictSchema,
} from "@/schemas/seo-task-plan-history.schema";

export function seoHistorySiteKey(value: unknown): string | undefined {
  const valid = seoUrlSchema.safeParse(value);
  if (!valid.success) return;
  const url = new URL(valid.data);
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  return url.port ? `${host}:${url.port}` : host;
}

function sitePage(value: unknown, siteKey: string): string | undefined {
  if (typeof value !== "string" || seoHistorySiteKey(value) !== siteKey) return;
  const url = new URL(value);
  if (url.search) return;
  url.hash = "";
  return url.href;
}

function bounded(value: unknown, max: number): string | undefined {
  return typeof value === "string"
    ? value.trim().slice(0, max) || undefined
    : undefined;
}

export const utcDay = (date: Date) => date.toISOString().slice(0, 10);

type PreviousPlan = NonNullable<SeoTaskPlanHistory["previousPlan"]>;

function projectPlan(raw: unknown, siteKey: string) {
  const plan = reportObject(raw);
  if (
    !Array.isArray(plan?.steps) ||
    !plan.steps.length ||
    plan.steps.length > limits.steps
  )
    return;

  const steps = [];
  for (const rawStep of plan.steps) {
    const step = reportObject(rawStep);
    const parsed = seoHistoryStepSchema.safeParse({
      kind: seoHistoryStepSchema.shape.kind.safeParse(step?.kind).data,
      pageUrl: sitePage(step?.pageUrl, siteKey),
      action: bounded(step?.action, limits.action),
    });
    if (!parsed.success) return;
    steps.push(parsed.data);
  }

  const levers = Array.isArray(plan.levers)
    ? plan.levers.slice(0, limits.levers).flatMap((rawLever) => {
        const lever = reportObject(rawLever);
        const parsed = seoHistoryLeverSchema.safeParse({
          lever: lever?.lever,
          status: lever?.status,
          why: bounded(lever?.why, limits.note),
        });
        return parsed.success ? [parsed.data] : [];
      })
    : undefined;
  return { thesis: bounded(plan.thesis, limits.thesis), levers, steps };
}

export function projectPreviousSeoPlan(
  publicPlan: unknown,
  sharedPlan: unknown,
  siteKey: string,
  deliveredAt: Date,
  sharedSource: "search_console" | "ga4" = "search_console",
): PreviousPlan | null {
  const deliveredOn = utcDay(deliveredAt);
  const shared = projectPlan(sharedPlan, siteKey);
  if (shared) return { deliveredOn, source: sharedSource, ...shared };
  const publicFallback = projectPlan(publicPlan, siteKey);
  return publicFallback
    ? { deliveredOn, source: "public", ...publicFallback }
    : null;
}

export type HistoryVerdictRow = Pick<
  ProjectSeoImpactVerdict,
  | "id"
  | "pageUrl"
  | "changeSource"
  | "changedAt"
  | "verdictAt"
  | "updatedAt"
  | "windowStart"
  | "windowEnd"
  | "state"
  | "verdict"
  | "reason"
  | "title"
  | "kind"
>;

export function projectSeoHistoryVerdict(
  row: HistoryVerdictRow,
  siteKey: string,
): SeoHistoryVerdict | undefined {
  const pageUrl = sitePage(row.pageUrl, siteKey);
  if (!pageUrl) return;

  const result =
    row.state === "measured"
      ? seoImpactResultSchema.safeParse(row.verdict).data
      : undefined;
  if (
    row.state === "measured" &&
    (!result ||
      result.state === "waiting" ||
      result.impactId !== row.id ||
      result.pageUrl !== row.pageUrl ||
      result.changeSource !== row.changeSource)
  )
    return;
  if (row.state !== "measured" && row.state !== "not_measurable") return;

  const outcome =
    result?.state === "tested"
      ? result.verdict?.verdict
      : (result?.state ?? "not measurable");
  const direction = result?.verdict?.direction;
  const window = reportObject(reportObject(result?.windows)?.window);
  const date = (stored: Date | null, fallback: unknown) =>
    stored ? utcDay(stored) : (z.iso.date().safeParse(fallback).data ?? null);
  return seoHistoryVerdictSchema.safeParse({
    id: row.id,
    pageUrl,
    changeSource: row.changeSource,
    changedOn: utcDay(row.changedAt),
    verdictOn: utcDay(row.verdictAt ?? row.updatedAt),
    windowStart: date(row.windowStart, window?.start),
    windowEnd: date(row.windowEnd, window?.end),
    outcome,
    direction:
      outcome === "effect detected" &&
      (direction === "up" || direction === "down")
        ? direction
        : null,
    controlled: result?.controlled === true,
    reason:
      outcome === "effect detected" || outcome === "no effect detected"
        ? undefined
        : (bounded(result?.verdict?.reason, limits.note) ??
          bounded(row.reason, limits.note)),
    title: bounded(row.title, limits.note),
    kind: bounded(row.kind, limits.kind),
  }).data;
}
