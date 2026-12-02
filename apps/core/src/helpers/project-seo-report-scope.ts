import { badRequest } from "@/helpers/error";
import { seoPageComparisonKey } from "@/lib/seo/related-page-selection";
import { skippedPages } from "./project-seo-public-report";
import { auditedSeoPageKey } from "./project-seo-site-findings";

/**
 * The pages a report may name: the frozen pages of its request, then the pages
 * the audit added. A full audit adds pages by itself (owner decision
 * 2026-11-22), at most the count its frozen request names. The worker decides
 * which hosts are the site, because it follows the redirects of the first
 * page. So Core limits the count of added pages, and refuses an added page
 * that a sibling audit of the same batch reads (excludePageUrls).
 */
export function seoReportPageScope(
  raw: unknown,
  reportedUrls: string[],
  request: {
    pageUrls: string[];
    autoPages?: number;
    excludePageUrls?: string[];
  },
  fullAudit: boolean,
): { scope: string[]; reported: string[] } {
  const frozen = request.pageUrls.map(auditedSeoPageKey),
    reported = reportedUrls.map(auditedSeoPageKey),
    skipped = skippedPages(raw).map((page) => auditedSeoPageKey(page.url));
  const added = [...new Set([...reported, ...skipped])].filter(
    (url) => !frozen.includes(url),
  );
  // The worker compares pages with escaped unreserved characters decoded and http read as https, so
  // http://host/%61bout is https://host/about.
  const pageKey = (url: string) => {
    const page = new URL(url);
    if (page.protocol === "http:") page.protocol = "https:";
    return seoPageComparisonKey(page.href);
  };
  const excluded = new Set((request.excludePageUrls ?? []).map(pageKey));
  // Every frozen page is reported or named as skipped, never both.
  if (
    new Set(reported).size !== reported.length ||
    added.length > (fullAudit ? (request.autoPages ?? 0) : 0) ||
    added.some((url) => excluded.has(pageKey(url))) ||
    frozen.some((url) => !reported.includes(url) && !skipped.includes(url)) ||
    skipped.some((url) => reported.includes(url))
  )
    throw badRequest(
      "The report does not match its frozen page scope or Market",
    );
  return { scope: [...frozen, ...added], reported };
}
