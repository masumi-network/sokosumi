import { z } from "@hono/zod-openapi";
import type { ProjectSeoObservation } from "@sokosumi/database";
import { seoIssueKey } from "@sokosumi/utils";
import {
  type PublicSeoPayload,
  publicSeoPayloadSchema,
} from "@/helpers/project-seo-report";
import { scopedObservationChecks } from "@/helpers/seo-checklist-breakdown";
import { SEO_ISSUE_SEVERITIES } from "./project-seo-check-identity";
import {
  auditIndexIssueCount,
  indexingIssuePages,
} from "./project-seo-index-projection";
import { normalizeSeoUrl } from "./project-seo-store";

/** The kinds of check a batch runs, and the results that carry a summary. */
export const BATCH_CHECK_KINDS = ["audit_full", "page_check"];

/**
 * The facts the runs row of a check reads from its result, for the check's own pages. Import writes them next to the
 * payload; the private Search Console issues stay out, because they belong to each viewer and to that viewer's gate.
 */
export const seoCheckSummarySchema = z.object({
  /** The check's own pages, normalized. Facts for any other set of pages come from the payload. */
  scopeUrls: z.array(z.string()),
  /** A page of the scope that the report does not name, such as a page that timed out: the count covers only some. */
  skipped: z.boolean(),
  /** The public issues the report found on the scope. */
  issues: z.number().int().nonnegative(),
  /** The report checked nothing on the scope, or a part of it failed. */
  incomplete: z.boolean(),
  /** Every page the report names, normalized: a Search Console issue of a related URL belongs to one of them. */
  reportedUrls: z.array(z.string()),
  /** The scope pages where the report already names a Google indexing issue. */
  indexingIssueUrls: z.array(z.string()),
});
export type SeoCheckSummary = z.infer<typeof seoCheckSummarySchema>;

/** The summary of a stored payload for the check's own pages, or null where the payload is not readable. */
export function seoCheckSummary(
  payload: unknown,
  scope: ReadonlySet<string>,
): SeoCheckSummary | null {
  return seoReportCheckSummary(
    publicSeoPayloadSchema.safeParse(payload).data ?? null,
    scope,
  );
}

/** `seoCheckSummary` of a Report already parsed, or null where it was not readable. */
export function seoReportCheckSummary(
  report: PublicSeoPayload | null,
  scope: ReadonlySet<string>,
): SeoCheckSummary | null {
  if (!report) return null;
  const reported = new Set(report.pageUrls.map(normalizeSeoUrl));
  const ownPage = (url: string) => scope.has(normalizeSeoUrl(url));
  const { coverage } = scopedObservationChecks(report, ownPage);
  // One result: the observation part of the key is the same for every finding, so the count needs no id.
  const issues = new Set(
    report.findings
      .filter(
        (item) =>
          SEO_ISSUE_SEVERITIES.has(item.severity) && ownPage(item.pageUrl),
      )
      .map((item) => seoIssueKey({ observationId: "", ...item })),
  ).size;
  return {
    scopeUrls: [...scope].toSorted(),
    skipped: [...scope].some((url) => !reported.has(url)),
    issues,
    incomplete: Boolean(
      !coverage.checked || coverage.failed || coverage.modules?.failed,
    ),
    reportedUrls: [...reported],
    indexingIssueUrls: [...indexingIssuePages(report.findings)].filter((url) =>
      scope.has(url),
    ),
  };
}

/** The stored summary where it counts exactly `scope`; null sends the reader to the payload. */
export function storedSeoCheckSummary(
  value: unknown,
  scope: ReadonlySet<string>,
): SeoCheckSummary | null {
  const parsed = seoCheckSummarySchema.safeParse(value);
  if (!parsed.success) return null;
  const scopeUrls = new Set(parsed.data.scopeUrls);
  return scopeUrls.size === parsed.data.scopeUrls.length &&
    scopeUrls.size === scope.size &&
    [...scopeUrls].every((url) => scope.has(url))
    ? parsed.data
    : null;
}

/**
 * The issues a check found on its own pages, as the runs row counts them: null where it checked nothing or only some
 * of them. `privateRows` holds the reader's own Search Console results, loaded only where the reader may see them.
 */
export function seoBatchCheckIssues(
  summary: SeoCheckSummary,
  result: Pick<ProjectSeoObservation, "kind" | "sourceTaskId">,
  privateRows: ProjectSeoObservation[],
) {
  if (summary.skipped) return null;
  const issues =
    summary.issues +
    (result.kind === "audit_full" && result.sourceTaskId
      ? auditIndexIssueCount(
          privateRows,
          result.sourceTaskId,
          new Set(summary.reportedUrls),
          new Set(summary.scopeUrls),
          new Set(summary.indexingIssueUrls),
        )
      : 0);
  return issues === 0 && summary.incomplete ? null : issues;
}
