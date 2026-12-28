import { z } from "@hono/zod-openapi";
import { SEO_FULL_AUDIT_MAX_PAGES } from "@sokosumi/utils";
import type { PublicSeoPayload } from "./project-seo-report";
import { auditedSeoPageKey } from "./project-seo-site-findings";

const siteActions = z.object({
  selection: z.object({
    pages: z
      .array(z.object({ n: z.number().int().positive(), url: z.string() }))
      .max(SEO_FULL_AUDIT_MAX_PAGES),
  }),
  actions: z
    .array(
      z.object({
        n: z.number().int().positive(),
        page: z.number().int().positive(),
        pageAction: z.number().int().positive().optional(),
      }),
    )
    .max(10),
});

/**
 * The SEO bot's site-wide rank of each page Action it put in the site report's top actions, by Core's page Action id
 * (`<page index>:<pageAction>`). The bot's `page` is its selection number, not the index of the page in Core's list,
 * because a skipped page has no report. A top action without `pageAction` (a strategy or speed action, or a report
 * from before the field) ranks no page Action.
 */
export function siteActionRanks(raw: unknown, pages: PublicSeoPayload[]) {
  const ranks = new Map<string, number>();
  const parsed = siteActions.safeParse(raw);
  if (!parsed.success) return ranks;
  const urls = new Map(
    parsed.data.selection.pages.map((page) => [page.n, page.url]),
  );
  const index = new Map(
    pages.flatMap((page, i) =>
      page.pageUrls.map((url) => [auditedSeoPageKey(url), i] as const),
    ),
  );
  for (const action of parsed.data.actions) {
    const url = urls.get(action.page);
    const page = URL.canParse(url ?? "")
      ? index.get(auditedSeoPageKey(url!))
      : undefined;
    // The public rank holds the top five only: a larger rank is dropped, never the report.
    if (action.pageAction === undefined || page === undefined || action.n > 5)
      continue;
    const id = `${page}:${action.pageAction}`;
    if (
      !ranks.has(id) &&
      pages[page]?.actions.some((row) => row.id === String(action.pageAction))
    )
      ranks.set(id, action.n);
  }
  return ranks;
}
