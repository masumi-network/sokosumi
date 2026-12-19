import { seoBrandMatcher } from "@sokosumi/utils";

import { scopedAuditPlan } from "@/helpers/seo-audit-plan";
import prisma from "@/lib/db/prisma";
import type { CmoSeo, CmoSeoImpact } from "@/schemas/cmo-seo.schema";
import { seoImpactResultSchema } from "@/schemas/seo-impact-worker.schema";
import type { latestCmoSeoAudit } from "./cmo-seo-audit.service";
import { storedSearchConsole } from "./cmo-seo-research.service";

type Audit = Awaited<ReturnType<typeof latestCmoSeoAudit>>;

/** The audit's own plan. CMO shows the whole audit, so every page of it is in view. */
export function cmoSeoPlan(audit: Audit): CmoSeo["plan"] {
  if (!audit) return undefined;
  return scopedAuditPlan(
    audit.payload.plan,
    () => true,
    audit.payload.pageUrls,
  );
}

/**
 * Clicks on searches that name the brand, and on the other searches Search
 * Console names. Nothing without brand terms from the audit, or without a click.
 */
export function brandClicksOf(
  audit: Audit,
  rows: readonly { query: string; clicks: number }[],
): CmoSeo["brandClicks"] {
  const terms = audit?.payload.strategy?.brandTerms;
  if (!terms?.length) return undefined;
  const branded = seoBrandMatcher(terms);
  let brand = 0;
  let other = 0;
  for (const row of rows) {
    if (branded(row.query)) brand += row.clicks;
    else other += row.clicks;
  }
  return brand + other > 0 ? { brand, other } : undefined;
}

/** Brand clicks from the Search Console rows Core last stored. */
export async function cmoBrandClicks(projectId: string, audit: Audit) {
  const stored = await storedSearchConsole(projectId);
  return brandClicksOf(audit, stored?.payload.rows ?? []);
}

/** What one stored impact row says to the owner. */
export function cmoImpactOf(row: {
  state: string;
  verdict: unknown;
  changedAt: Date;
  windowStart: Date | null;
  windowEnd: Date | null;
}): CmoSeoImpact {
  const day = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null;
  const result =
    row.state === "measured"
      ? seoImpactResultSchema.safeParse(row.verdict).data
      : undefined;
  const verdict = result?.verdict?.verdict;
  const direction = result?.verdict?.direction;
  const waiting = row.state !== "measured" && row.state !== "not_measurable";
  return {
    // An effect the worker gives no direction for tells the owner nothing.
    state: waiting
      ? "waiting"
      : verdict === "no effect detected"
        ? "no_effect"
        : verdict === "effect detected" &&
            (direction === "up" || direction === "down")
          ? direction
          : "not_measurable",
    changedAt: row.changedAt.toISOString(),
    windowStart: day(row.windowStart),
    windowEnd: day(row.windowEnd),
  };
}

/** The newest impact row of each suggestion. */
export async function cmoSeoImpacts(
  projectId: string,
  suggestionIds: string[],
): Promise<Map<string, CmoSeoImpact>> {
  if (suggestionIds.length === 0) return new Map();
  const rows = await prisma.projectSeoImpactVerdict.findMany({
    where: { projectId, suggestionId: { in: suggestionIds } },
    orderBy: { changedAt: "asc" },
    select: {
      suggestionId: true,
      state: true,
      verdict: true,
      changedAt: true,
      windowStart: true,
      windowEnd: true,
    },
  });
  return new Map(
    rows.flatMap((row) =>
      row.suggestionId ? [[row.suggestionId, cmoImpactOf(row)] as const] : [],
    ),
  );
}
