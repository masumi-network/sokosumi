import { z } from "@hono/zod-openapi";
import type { ProjectSeoObservation } from "@sokosumi/database";
import type { PublicSeoPayload } from "@/helpers/project-seo-report";
import type { SeoWorkspaceQuery } from "@/schemas/project-seo.schema";
import { seoRecheckSummarySchema } from "@/schemas/seo-recheck.schema";
import { normalizeSeoUrl } from "./project-seo-store";

const recorded = z.object({ recheck: seoRecheckSummarySchema });

export function seoRunRow(
  row: ProjectSeoObservation,
  data: PublicSeoPayload,
  selectedIds: ReadonlySet<string>,
  selectedUrls: ReadonlySet<string>,
  issues: number,
  request: { createdAt: Date } | undefined,
  query: SeoWorkspaceQuery,
) {
  // Item indices and unselected pages never reach the workspace.
  const recheck =
    !query.pageId &&
    !query.pageIds &&
    !query.scopeId &&
    !row.ownerId &&
    row.source === "seo_coworker"
      ? recorded.safeParse(row.checkSummary).data?.recheck
      : undefined;
  const coversSelection = [...selectedIds].every((id) =>
    row.pageIds.includes(id),
  );
  const actionsCount = data.actions.filter((item) =>
    selectedUrls.has(normalizeSeoUrl(item.pageUrl)),
  ).length;
  return {
    observationId: row.id,
    kind: row.kind,
    ...(recheck && { recheck }),
    observedAt: row.observedAt.toISOString(),
    // A count of some pages is no result of the selection: the page would show more issues for that day.
    issues: coversSelection ? issues : null,
    actionsCount:
      coversSelection && row.kind === "audit_full" ? actionsCount : null,
    seconds: request
      ? Math.max(
          0,
          Math.round(
            (row.createdAt.getTime() - request.createdAt.getTime()) / 1000,
          ),
        )
      : null,
  };
}

const MAX_TIMELINE_FAILURE_DETAIL_CHARS = 240;

export function analysisTimelineCopy(
  status: string,
  task?: { status: string; failureDetail?: string | null },
  analysisFailureReason?: string | null,
): { title: string; detail: string } {
  const formatSummary = (raw: string | null | undefined) => {
    const cleaned = raw?.replace(/\s+/g, " ").trim() ?? "";
    return cleaned.length > MAX_TIMELINE_FAILURE_DETAIL_CHARS
      ? `${cleaned.slice(0, MAX_TIMELINE_FAILURE_DETAIL_CHARS - 1).trimEnd()}…`
      : cleaned;
  };
  const summary = formatSummary(task?.failureDetail);
  if (status === "failed" && task?.status === "CANCELED") {
    return {
      title: "SEO analysis canceled",
      detail:
        summary || "The SEO analysis was canceled before producing a report.",
    };
  }
  if (status === "failed" && task?.status === "COMPLETED") {
    const importReason = formatSummary(analysisFailureReason);
    return {
      title: "SEO analysis failed",
      detail:
        importReason ||
        "The SEO analysis finished, but its report could not be imported.",
    };
  }
  if (status === "failed") {
    return {
      title: "SEO analysis failed",
      detail:
        summary || "The SEO analysis did not complete and produced no report.",
    };
  }
  return {
    title: "SEO analysis requested",
    detail: "The requested scope is frozen for this analysis.",
  };
}
