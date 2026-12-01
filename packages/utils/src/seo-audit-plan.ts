/** The most pages one full audit reads, the focus page included. */
const SEO_AUDIT_PLAN_MAX_PAGES = 10;
/** The most focus pages, and so full audits, one request starts. */
export const SEO_MAX_FOCUS_PAGES = 3;

export type SeoAuditPlanPage = {
  id: string;
  url: string;
  /** The page this one supports. A secondary page joins the audit of this focus page when both share a host. */
  relatedToPageId?: string | null;
};

export type SeoAuditPlan = {
  /** One full audit per focus page. The focus page is first, then its secondary pages in display order. */
  audits: { focusPageId: string; pageIds: string[] }[];
  /** Selected pages with no focus page on their host. One free page check reads them all. */
  pageCheckPageIds: string[];
};

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
};

/**
 * Splits selected pages into one full audit per focus page and one page check for the rest. A full audit reads pages
 * of one host only, so each secondary page joins a focus page on its exact host: the one it names as related, else the
 * first. A page with no focus page on its host, or past an audit's page limit, goes to the page check.
 */
export function seoAuditPlan(
  pages: readonly SeoAuditPlanPage[],
  focusPageIds: readonly string[],
): SeoAuditPlan {
  if (new Set(focusPageIds).size !== focusPageIds.length)
    throw new Error("A focus page is listed twice");
  const byId = new Map(pages.map((page) => [page.id, page]));
  const audits = focusPageIds.map((focusPageId) => {
    const page = byId.get(focusPageId);
    if (!page) throw new Error("A focus page is not a selected page");
    return { focusPageId, host: hostOf(page.url), pageIds: [focusPageId] };
  });
  const pageCheckPageIds: string[] = [];
  for (const page of pages) {
    if (focusPageIds.includes(page.id)) continue;
    const host = hostOf(page.url);
    const sameHost = audits.filter(
      (audit) => host !== null && audit.host === host,
    );
    const audit =
      sameHost.find((item) => item.focusPageId === page.relatedToPageId) ??
      sameHost[0];
    if (audit && audit.pageIds.length < SEO_AUDIT_PLAN_MAX_PAGES)
      audit.pageIds.push(page.id);
    else pageCheckPageIds.push(page.id);
  }
  return {
    audits: audits.map(({ focusPageId, pageIds }) => ({
      focusPageId,
      pageIds,
    })),
    pageCheckPageIds,
  };
}
