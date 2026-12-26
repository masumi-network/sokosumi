/** The most focus pages, and so full audits, one request starts. */
export const SEO_MAX_FOCUS_PAGES = 3;

/**
 * A report can add more pages than the next check or statistics request accepts.
 * Start with primary pages, then the oldest related pages. Pages imported together
 * can share a timestamp, so Web and Core break ties by ID.
 */
export function seoDefaultTargetPages<
  T extends { id: string; relationship: string; createdAt: Date | string },
>(pages: readonly T[], limit: number): T[] {
  return [...pages]
    .sort(
      (a, b) =>
        Number(b.relationship === "primary") -
          Number(a.relationship === "primary") ||
        +new Date(a.createdAt) - +new Date(b.createdAt) ||
        a.id.localeCompare(b.id),
    )
    .slice(0, limit);
}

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

/**
 * Site host used to group pages into one full audit. Strips a leading `www.` only when at least one dot remains
 * (so `www.example.com` matches `example.com`, while `www.com` does not merge with `com`).
 */
export function seoAuditSiteHost(url: string): string | null {
  try {
    return new URL(url).host.toLowerCase().replace(/^www\.(?=[^.]+\.)/, "");
  } catch {
    return null;
  }
}

const hostOf = seoAuditSiteHost;

/**
 * Splits selected pages into one full audit per focus page and one page check for the rest. A full audit reads pages
 * of one site host only, so each secondary page joins exactly one focus page on its same site host (combining apex and www.): the one it names as related,
 * else the first of them in focus order. A page with no focus page on its host goes to the page check. With no focus
 * page there is no full audit: a request without focus pages is a single audit that does not use this plan.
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
  for (const page of byId.values()) {
    if (focusPageIds.includes(page.id)) continue;
    const host = hostOf(page.url);
    const sameHost = audits.filter(
      (audit) => host !== null && audit.host === host,
    );
    const audit =
      sameHost.find((item) => item.focusPageId === page.relatedToPageId) ??
      sameHost[0];
    if (audit) audit.pageIds.push(page.id);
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
