import { domainNames, searchQueryIntent } from "@sokosumi/utils";
import prisma from "@/lib/db/prisma";
import { auditDiscoveryResult } from "@/lib/seo/audit-discovery-actions";
import { withinSearchConsoleRetention } from "@/lib/seo/native-statistics";
import {
  ownProductSearch,
  searchOpportunities,
} from "@/lib/seo/search-opportunities";
import { comparisonAdvice } from "@/lib/seo/search-query-intent";
import type { SeoActor } from "@/schemas/project-seo.schema";
import {
  type NativeSeoMetrics,
  nativeSeoMetricsSchema,
} from "@/schemas/project-seo-native-metrics.schema";
import {
  AUDIT_PAGE_SERIES_KIND,
  auditPageSeriesSchema,
} from "@/schemas/seo-action-impact.schema";
import {
  AUDIT_PERFORMANCE_KIND,
  AUDIT_QUERY_PREVIEW_LIMIT,
} from "@/schemas/seo-audit-performance.schema";
import type { SeoPageDiscovery } from "@/schemas/seo-page-discovery.schema";
import { storedSeoAuditSearchConsoleSchema } from "@/schemas/seo-task-indexing.schema";
import { seoOwnerWhere } from "./project-seo-store";
import { readPublicAuditSitemaps } from "./seo-audit-public-sitemaps";
import {
  connectionVersion,
  resolveSeoStatisticsIntegration,
} from "./seo-connections.service";
import {
  derivedSearchOpportunity,
  loadSearchDerivations,
  visibleSearchOpportunities,
} from "./seo-derived-reads";

/** Preserve the measured query even when the saved action points at the wrong search intent. */
function discoverySuggestions(discovery: SeoPageDiscovery) {
  const names = domainNames(
    discovery.pages.flatMap((page) => (page.query ? [page.query.query] : [])),
  );
  return {
    ...discovery,
    pages: discovery.pages.map((page) => {
      if (!page.query || !page.suggestion) return page;
      const intent = searchQueryIntent(page.query.query, names);
      if (
        intent === "navigate" ||
        ownProductSearch(page.query.query, page.pageUrl, intent)
      )
        return { ...page, suggestion: null, expectedEffect: undefined };
      const advice = comparisonAdvice(intent, page.query.query);
      return advice
        ? {
            ...page,
            suggestion: advice.title,
            expectedEffect: advice.expectedEffect,
          }
        : page;
    }),
  };
}

function totals(data: NativeSeoMetrics, previous = false) {
  function value(key: string) {
    const metric = data.metrics.find((metric) => metric.key === key);
    return (previous ? metric?.previous?.value : metric?.value) ?? null;
  }
  return {
    clicks: value("clicks"),
    impressions: value("impressions"),
    ctr: value("ctr"),
    averagePosition: value("position"),
  };
}

/** A retry reads Google through the connection the audit approved. After a switch to another account, every retry fails. */
async function retryableAudits(actor: SeoActor, taskIds: string[]) {
  if (!taskIds.length) return new Set<string>();
  const analyses = await prisma.projectSeoAnalysis.findMany({
    where: { taskId: { in: taskIds } },
    select: { taskId: true, request: true },
  });
  const approved = analyses.flatMap(({ taskId, request }) => {
    const access =
      storedSeoAuditSearchConsoleSchema.safeParse(request).data
        ?.searchConsoleAccess;
    return taskId && access ? [{ taskId, access }] : [];
  });
  const retry = new Set<string>();
  const native = approved.some(({ access }) => !access.cmo)
    ? await resolveSeoStatisticsIntegration(actor, "search_console")
    : null;
  const version = native && connectionVersion(native);
  // Only one CMO grant can be current for a member on this project.
  const cmo = approved.some(({ access }) => access.cmo)
    ? await (await import("./cmo-audit-access")).currentCmoSearchProof(actor)
    : null;
  for (const { taskId, access } of approved) {
    if (
      access.cmo
        ? cmo?.connectionVersion === access.connectionVersion &&
          cmo.propertyId === access.propertyId
        : version === access.connectionVersion
    )
      retry.add(taskId);
  }
  return retry;
}

/**
 * Read original run evidence for a human. The snapshot is independent of dashboard date filters.
 * It follows its audit Task: the caller passes only Tasks the reader may see, so a member reads
 * the snapshot of a public audit a colleague requested. `retryCandidates` stay the reader's own
 * audits, because a retry reads Google through the reader's own connection.
 * Property-wide totals, page discovery and submitted sitemaps go past the audit's pages. A
 * colleague who sees the audit Task reads them too; only their refresh stays with the requester,
 * because it reads Google through the requester's connection.
 */
export async function readAuditPerformanceSummaries(
  actor: SeoActor,
  taskIds: string[],
  retryCandidates: string[] = [],
  selectedUrls?: ReadonlySet<string>,
) {
  if (actor.sokoBotId || !taskIds.length)
    return { auditSearchConsole: [], auditSearchConsoleRetryTaskIds: [] };
  const retry = await retryableAudits(actor, retryCandidates);
  const observations = await prisma.projectSeoObservation.findMany({
    where: {
      ...seoOwnerWhere(actor),
      kind: AUDIT_PERFORMANCE_KIND,
      source: "search_console",
      sourceTaskId: { in: taskIds },
    },
    select: {
      id: true,
      sourceTaskId: true,
      ownerId: true,
      source: true,
      payload: true,
      observedAt: true,
    },
  });
  const derivations = await loadSearchDerivations(observations);
  // A retry also reads each page's daily rows. A page whose read failed has no impact until then.
  const series = retry.size
    ? await prisma.projectSeoObservation.findMany({
        where: {
          ...seoOwnerWhere(actor),
          kind: AUDIT_PAGE_SERIES_KIND,
          ownerId: actor.userId,
          sourceTaskId: { in: [...retry] },
        },
        select: { sourceTaskId: true, payload: true },
      })
    : [];
  const storedPages = new Map(
    series.map((row) => {
      const data = auditPageSeriesSchema.safeParse(row.payload).data;
      return [
        row.sourceTaskId,
        new Set(
          data?.pages.map(
            (page) => `${data.propertyId} ${page.pageUrl} ${page.measuredUrl}`,
          ),
        ),
      ];
    }),
  );
  const withDiscovery = observations.flatMap((row) =>
    row.sourceTaskId &&
    nativeSeoMetricsSchema.safeParse(row.payload).data?.auditDiscovery
      ? [row.sourceTaskId]
      : [],
  );
  const publicRoots = withDiscovery.length
    ? await readPublicAuditSitemaps(actor, withDiscovery)
    : new Map<string, string[]>();
  const auditSearchConsole = observations.flatMap((row) => {
    const data = nativeSeoMetricsSchema.safeParse(row.payload).data;
    if (
      !row.sourceTaskId ||
      !data?.auditMeasuredPages ||
      data.provider !== "search_console"
    )
      return [];
    const stored = storedPages.get(row.sourceTaskId);
    if (
      data.auditPerformanceComplete &&
      data.auditDiscovery?.status !== "unavailable" &&
      !(
        withinSearchConsoleRetention(data.to) &&
        data.auditMeasuredPages.some(
          (page) =>
            page.basis !== "unverified" &&
            !stored?.has(
              `${data.propertyId} ${page.pageUrl} ${page.measuredUrl}`,
            ),
        )
      )
    )
      retry.delete(row.sourceTaskId);
    const requester = row.ownerId === actor.userId;
    const earlier = data.metrics.find((metric) => metric.previous)?.previous;
    const derived = derivations.get(row.id);
    return [
      {
        taskId: row.sourceTaskId,
        observationId: row.id,
        ...(requester && { requester }),
        propertyId: data.propertyId,
        ...(!withinSearchConsoleRetention(data.from) && {
          propertyDataExpired: true as const,
        }),
        pageUrls: data.pageUrls,
        from: data.from,
        to: data.to,
        measuredPages: data.auditMeasuredPages,
        // An audit's sync is updated in place and keeps its last result, so only
        // its own result counts: another audit of the same pages is another run.
        opportunities: (derived
          ? derived.observationId === row.id && derived.result
            ? visibleSearchOpportunities(
                derived.result,
                data.queries?.rows,
              ).map(derivedSearchOpportunity)
            : []
          : // Legacy: syncs from before seo-bot derived Search Console (masumi-network/seo-bot#679). Remove when no shown sync predates it.
            searchOpportunities({
              propertyId: data.propertyId,
              from: data.from,
              to: data.to,
              rows: data.queries?.rows ?? [],
            })
        ).map(({ id, title, why, pageUrl, expectedEffect, evidence }) => ({
          id,
          title,
          why,
          pageUrl,
          expectedEffect,
          evidence,
        })),
        coverage: data.coverage,
        ...(data.auditDiscovery && {
          discovery: auditDiscoveryResult(
            // A change compares with an earlier snapshot of the requester's, which can sit on a Task the reader cannot see.
            requester
              ? data.auditDiscovery
              : { ...data.auditDiscovery, changes: [] },
            data.propertyId,
            publicRoots.get(row.sourceTaskId) ?? [],
          ),
        }),
        ...((data.searchType ?? "web") === "web" &&
          data.countries &&
          data.pageUrls.length > 0 &&
          data.pageUrls.every((url) => selectedUrls?.has(url)) &&
          data.auditMeasuredPages.length > 0 &&
          data.auditMeasuredPages.every(
            (page) => page.basis !== "unverified",
          ) &&
          data.countries.rows.every((row) => /^[A-Z]{2,3}$/.test(row.key)) && {
            countries: data.countries,
          }),
        ...(data.auditClickHistory && { history: data.auditClickHistory }),
        ...totals(data),
        ...(data.auditPageDiscovery && {
          pageDiscovery: discoverySuggestions(data.auditPageDiscovery),
        }),
        ...(data.auditPropertyTotals && {
          propertyTotals: data.auditPropertyTotals,
        }),
        previous: earlier
          ? { from: earlier.from, to: earlier.to, ...totals(data, true) }
          : null,
        queries: data.queries
          ? {
              rows: data.queries.rows.slice(0, AUDIT_QUERY_PREVIEW_LIMIT),
              truncated:
                data.queries.truncated ||
                data.queries.rows.length > AUDIT_QUERY_PREVIEW_LIMIT,
            }
          : null,
      },
    ];
  });
  return { auditSearchConsole, auditSearchConsoleRetryTaskIds: [...retry] };
}
