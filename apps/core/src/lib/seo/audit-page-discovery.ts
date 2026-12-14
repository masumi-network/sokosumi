import { z } from "@hono/zod-openapi";
import type { NativeSeoMetrics } from "@/schemas/project-seo-native-metrics.schema";
import {
  SEO_SEARCH_QUERY_ROW_LIMIT,
  seoSearchQueryRowSchema,
} from "@/schemas/project-seo-traffic.schema";
import {
  SEO_DERIVED_MAX_DISCOVERY_ROWS,
  type SeoDerivedAuditDiscoveryInput,
} from "@/schemas/seo-derived.schema";
import { seoUrlSchema } from "@/schemas/seo-page.schema";
import {
  auditPageDiscoveryComplete,
  MAX_DISCOVERED_PAGES,
  MAX_TOP_CLICKED_PAGES,
  type SeoPageDiscovery,
} from "@/schemas/seo-page-discovery.schema";
import { gscPropertyCovers } from "./native-gsc-property";
import { gscNumberSchema, normalizeGscQueries } from "./native-gsc-queries";
import {
  gscReportArguments,
  gscSearchAnalyticsArguments,
  type NativeStatisticsQuery,
  previousSeoPeriod,
  readGscPropertyTotals,
  SEO_STATS_MAX_ROWS,
  SEO_STATS_PAYLOAD_LIMIT,
  unwrapNativeStatistics,
  withinSearchConsoleRetention,
} from "./native-statistics";
import {
  SEO_OPPORTUNITY_RULES,
  searchOpportunityForRow,
} from "./search-opportunities";

type Window = SeoPageDiscovery["recent"];
type Query = Window & { propertyId: string };
type Page = SeoPageDiscovery["pages"][number];
type Counts = Page["totals"];
type Read = (args: Record<string, unknown>) => Promise<unknown>;
const zero = { clicks: 0, impressions: 0 };
const DAYS_TO_COMPARE = 28;
const DAY_MS = 86_400_000;
// Screening thresholds for choosing pages to investigate. A query must independently support an edit.
const MIN_VISIBILITY = 50;
const MIN_IMPRESSION_GAIN = 20;
const MIN_CLICK_LOSS = 3;
const MIN_RELATIVE_CHANGE = 0.2;
const reasons = ["lostClicks", "gainingImpressions", "lowCtr"] as const;
const counts = gscNumberSchema.pipe(z.number().int().safe());
// A full discovery list of long URLs can pass the 2 MB a page-scoped read is allowed.
// 5,000 rows of URLs up to 4,096 characters fit; the claim input trims what it sends.
// A row holds a query of up to 2,048 and a URL of up to 4,096 characters, each up to
// 3 UTF-8 bytes, with its figures and JSON besides: any list the row schemas accept
// reaches that trim instead of being refused at the read.
const DISCOVERY_ROW_BYTES = 3 * (2048 + 4096) + 512;
const DISCOVERY_PAYLOAD_LIMIT =
  SEO_DERIVED_MAX_DISCOVERY_ROWS * DISCOVERY_ROW_BYTES;
const report = z.object({
  rows: z
    .array(
      z.object({
        keys: z.tuple([seoUrlSchema]),
        clicks: counts,
        impressions: counts,
      }),
    )
    .max(SEO_DERIVED_MAX_DISCOVERY_ROWS)
    .default([]),
});
const queryReport = z.object({
  rows: z
    .array(
      z.object({
        keys: z.tuple([z.string(), seoUrlSchema]),
        clicks: gscNumberSchema,
        impressions: gscNumberSchema,
        ctr: gscNumberSchema,
        position: gscNumberSchema,
      }),
    )
    .max(SEO_DERIVED_MAX_DISCOVERY_ROWS)
    .default([]),
});

function byPage(input: unknown, limit = SEO_STATS_PAYLOAD_LIMIT) {
  const body = unwrapNativeStatistics(
    input,
    ["rows", "responseAggregationType"],
    limit,
  );
  if (
    (body.responseAggregationType !== undefined &&
      body.responseAggregationType !== "byPage") ||
    (!Array.isArray(body.rows) && body.responseAggregationType !== "byPage")
  )
    throw new Error("Search Console did not return page data");
  return body;
}

async function pagesIn(
  query: Query,
  read: Read,
  pageUrl?: string,
  rowLimit = SEO_STATS_MAX_ROWS,
) {
  const args = pageUrl
    ? gscSearchAnalyticsArguments(
        nativeQuery(query, pageUrl),
        ["page"],
        1,
        "equals",
      )
    : gscReportArguments({ ...query, searchType: "web" }, ["page"], rowLimit);
  const { rows } = report.parse(
    byPage(
      await read({ ...args, aggregation_type: "byPage" }),
      rowLimit > SEO_STATS_MAX_ROWS ? DISCOVERY_PAYLOAD_LIMIT : undefined,
    ),
  );
  const pages = new Map<string, Counts>();
  for (const {
    keys: [url],
    clicks,
    impressions,
  } of rows) {
    if (
      (pageUrl && url !== pageUrl) ||
      pages.has(url) ||
      !gscPropertyCovers(query.propertyId, [url])
    )
      throw new Error("Unexpected Search Console page");
    pages.set(url, { clicks, impressions });
  }
  return pages;
}

function topClickedPages(pages: ReadonlyMap<string, Counts>) {
  return Array.from(pages, ([pageUrl, counts]) => ({ pageUrl, ...counts }))
    .filter((page) => page.clicks > 0)
    .sort(
      (a, b) =>
        b.clicks - a.clicks ||
        b.impressions - a.impressions ||
        a.pageUrl.localeCompare(b.pageUrl),
    )
    .slice(0, MAX_TOP_CLICKED_PAGES);
}

function nativeQuery(query: Query, pageUrl: string): NativeStatisticsQuery {
  return {
    ...query,
    provider: "search_console",
    searchType: "web",
    channel: "organic",
    pageUrls: [pageUrl],
  };
}

function scores(totals: Counts, recent: Counts, previous: Counts) {
  const loss = previous.clicks - recent.clicks;
  const gain = recent.impressions - previous.impressions;
  return {
    lostClicks:
      loss >= Math.max(MIN_CLICK_LOSS, previous.clicks * MIN_RELATIVE_CHANGE)
        ? loss
        : 0,
    gainingImpressions:
      gain >=
      Math.max(MIN_IMPRESSION_GAIN, previous.impressions * MIN_RELATIVE_CHANGE)
        ? gain
        : 0,
    lowCtr:
      totals.impressions >= MIN_VISIBILITY &&
      totals.clicks / totals.impressions <=
        SEO_OPPORTUNITY_RULES.snippetReview.maxCtr
        ? totals.impressions
        : 0,
  };
}

/** The recent 28 days ending with the audit period, and the 28 days before them. */
function comparisonWindows(query: Query) {
  const recent = {
    from: new Date(Date.parse(query.to) - (DAYS_TO_COMPARE - 1) * DAY_MS)
      .toISOString()
      .slice(0, 10),
    to: query.to,
  };
  const previous = previousSeoPeriod(recent.from, recent.to);
  if (previous.from < query.from || !withinSearchConsoleRetention(query.from))
    throw new Error("Audit dates do not cover both comparison periods");
  return { recent, previous };
}

/** The Search Console lists of one audit that seo-bot screens; Core adds the derivation's id and brand names. */
export type AuditDiscoveryRead = Omit<
  SeoDerivedAuditDiscoveryInput,
  "schema" | "feed" | "derivationId" | "brandNames"
>;

const pageList = (pages: ReadonlyMap<string, Counts>) => ({
  rows: Array.from(pages, ([pageUrl, counts]) => ({ pageUrl, ...counts })),
  truncated: pages.size >= SEO_DERIVED_MAX_DISCOVERY_ROWS,
});

/** The property's query/page rows of one window, in Google's order. */
async function queriesIn(query: Query, read: Read) {
  const args = gscReportArguments(
    { ...query, searchType: "web" },
    ["query", "page"],
    SEO_DERIVED_MAX_DISCOVERY_ROWS,
  );
  const { rows } = queryReport.parse(
    byPage(
      await read({ ...args, aggregation_type: "byPage" }),
      DISCOVERY_PAYLOAD_LIMIT,
    ),
  );
  const seen = new Set<string>();
  return {
    rows: rows.map(({ keys: [text, pageUrl], position, ...figures }) => {
      const identity = JSON.stringify([text, pageUrl]);
      if (seen.has(identity) || !gscPropertyCovers(query.propertyId, [pageUrl]))
        throw new Error("Unexpected Search Console query row");
      seen.add(identity);
      return seoSearchQueryRowSchema.parse({
        query: text,
        pageUrl,
        ...figures,
        averagePosition: position,
      });
    }),
    truncated: rows.length >= SEO_DERIVED_MAX_DISCOVERY_ROWS,
  };
}

/**
 * The four reads seo-bot's page discovery needs (masumi-network/seo-bot#681),
 * all at once and with no threshold: the page lists of the audit period, the
 * recent and the previous window, and the recent window's query/page list. A
 * failed audit-period read fails it; another failed read is null.
 */
export async function readAuditDiscoveryLists(
  query: Query,
  read: Read,
): Promise<AuditDiscoveryRead> {
  const { recent, previous } = comparisonWindows(query);
  const optional = <T>(list: Promise<T>) => list.catch(() => null);
  const [period, now, before, queries] = await Promise.all([
    pagesIn(query, read, undefined, SEO_DERIVED_MAX_DISCOVERY_ROWS),
    optional(
      pagesIn(
        { ...query, ...recent },
        read,
        undefined,
        SEO_DERIVED_MAX_DISCOVERY_ROWS,
      ),
    ),
    optional(
      pagesIn(
        { ...query, ...previous },
        read,
        undefined,
        SEO_DERIVED_MAX_DISCOVERY_ROWS,
      ),
    ),
    optional(queriesIn({ ...query, ...recent }, read)),
  ]);
  return {
    property: query.propertyId,
    observedAt: new Date().toISOString(),
    period: { from: query.from, to: query.to },
    recent,
    previous,
    pages: {
      period: pageList(period),
      recent: now && pageList(now),
      previous: before && pageList(before),
    },
    queries,
  };
}

export async function discoverAuditPages(
  query: Query,
  read: Read,
  saved?: SeoPageDiscovery,
): Promise<SeoPageDiscovery> {
  const { recent, previous } = comparisonWindows(query);
  const windows = [query, { ...query, ...recent }, { ...query, ...previous }];
  const [audit, currentWindow, priorWindow] = await Promise.allSettled(
    windows.map((period) => pagesIn(period, read)),
  );
  if (audit.status === "rejected") throw audit.reason;
  const all = audit.value;
  const destinations = saved?.topClickedPages ?? topClickedPages(all);
  if (
    currentWindow.status === "rejected" ||
    priorWindow.status === "rejected"
  ) {
    return {
      recent,
      previous,
      pages: saved?.pages ?? [],
      limited: saved?.limited ?? false,
      comparisonIncomplete: true,
      topClickedPages: destinations,
    };
  }
  const now = currentWindow.value;
  const before = priorWindow.value;
  let comparisonIncomplete = false;
  const urls = new Set([...all.keys(), ...now.keys(), ...before.keys()]);
  const candidates = Array.from(urls, (url) => ({
    url,
    scores: scores(
      all.get(url) ?? zero,
      now.get(url) ?? zero,
      before.get(url) ?? zero,
    ),
  }));
  const ranked = reasons.map((reason) =>
    candidates
      .filter((page) => page.scores[reason] > 0)
      .sort(
        (a, b) =>
          b.scores[reason] - a.scores[reason] || a.url.localeCompare(b.url),
      ),
  );
  // Give each signal a slot before filling the remaining places.
  const selected = new Set<string>();
  for (
    let i = 0;
    ranked.some((list) => i < list.length) &&
    selected.size < MAX_DISCOVERED_PAGES;
    i++
  ) {
    for (const list of ranked) {
      if (list[i]) selected.add(list[i].url);
      if (selected.size === MAX_DISCOVERED_PAGES) break;
    }
  }
  const pages: Page[] = [];
  const limited =
    [all, now, before].some((map) => map.size === SEO_STATS_MAX_ROWS) ||
    candidates.filter((page) => reasons.some((r) => page.scores[r] > 0))
      .length > selected.size;
  for (const pageUrl of selected) {
    // A missing row in a property-wide top list cannot establish zero. Read that URL exactly.
    const counts = await Promise.all(
      [all, now, before].map(
        async (map, i) =>
          map.get(pageUrl) ??
          (await pagesIn(windows[i], read, pageUrl)).get(pageUrl) ??
          zero,
      ),
    ).catch(() => undefined);
    const cached = saved?.pages.find((page) => page.pageUrl === pageUrl);
    if (!counts) {
      comparisonIncomplete = true;
      if (cached) pages.push(cached);
      continue;
    }
    const [totals, current, baseline] = counts;
    const confirmed = scores(totals, current, baseline);
    const reason = reasons.find((r) => confirmed[r] > 0);
    if (!reason) continue;
    pages.push({
      pageUrl,
      reason,
      totals,
      recent: current,
      previous: baseline,
      query: cached?.query ?? null,
      suggestion: cached?.suggestion ?? null,
      expectedEffect: cached?.expectedEffect,
      queryUnavailable: cached?.queryUnavailable,
    });
  }
  return checkDiscoveredQueries(
    query,
    {
      recent,
      previous,
      limited,
      pages,
      topClickedPages: destinations,
      ...(comparisonIncomplete && { comparisonIncomplete: true }),
    },
    read,
  );
}

async function checkDiscoveredQueries(
  query: Query,
  discovery: SeoPageDiscovery,
  read: Read,
  retry = false,
): Promise<SeoPageDiscovery> {
  if (!withinSearchConsoleRetention(query.from))
    throw new Error("Audit period is outside Search Console retention");
  let limited = discovery.limited;
  const pages: Page[] = [];
  for (const page of discovery.pages) {
    if (retry && !page.queryUnavailable) {
      pages.push(page);
      continue;
    }
    const scope = nativeQuery({ ...query, ...discovery.recent }, page.pageUrl);
    try {
      const args = gscSearchAnalyticsArguments(
        scope,
        ["query", "page"],
        SEO_SEARCH_QUERY_ROW_LIMIT,
        "equals",
      );
      const result = normalizeGscQueries(
        scope,
        byPage(await read({ ...args, aggregation_type: "byPage" })),
      );
      limited ||= result.truncated;
      const rows = result.rows.sort(
        (a, b) =>
          b.impressions - a.impressions || a.query.localeCompare(b.query),
      );
      let evidence = rows[0] ?? null;
      let suggestion: string | null = null;
      let expectedEffect: string | undefined;
      for (const row of rows) {
        // The low click-rate screen runs at audit start, so it stays in Core after
        // seo-bot took the sync opportunities (masumi-network/seo-bot#679). With the
        // dispatch on, seo-bot picks the evidence query (masumi-network/seo-bot#681).
        const opportunity = searchOpportunityForRow(row, { ...scope, rows });
        if (!page.recent.impressions || !opportunity) continue;
        evidence = row;
        suggestion = opportunity.title;
        expectedEffect = opportunity.expectedEffect;
        break;
      }
      pages.push({
        ...page,
        query: evidence,
        suggestion,
        expectedEffect,
        queryUnavailable: undefined,
      });
    } catch {
      pages.push(page.query ? page : { ...page, queryUnavailable: true });
    }
  }
  return { ...discovery, limited, pages };
}

/**
 * With `derived`, seo-bot screens the pages: Core reads the lists for a new
 * derivation unless one waits for its result or the stored discovery is
 * complete, and shows the stored discovery until the result comes.
 */
async function readPageDiscovery(
  query: Query,
  read: Read,
  approved: boolean,
  saved?: SeoPageDiscovery,
  derived?: { pending: boolean },
): Promise<{
  discovery?: SeoPageDiscovery;
  discoveryRead?: AuditDiscoveryRead;
}> {
  if (!approved) return { discovery: saved };
  if (derived)
    return derived.pending || auditPageDiscoveryComplete(saved)
      ? { discovery: saved }
      : {
          discovery: saved,
          discoveryRead: await readAuditDiscoveryLists(query, read),
        };
  // Legacy: audits from before seo-bot audit discovery (masumi-network/seo-bot#681). Remove when no shown audit predates it.
  return { discovery: await screenAuditPages(query, read, saved) };
}

async function screenAuditPages(
  query: Query,
  read: Read,
  saved?: SeoPageDiscovery,
) {
  if (!saved || saved.comparisonIncomplete)
    return discoverAuditPages(query, read, saved);
  const recovered = saved.pages.some((page) => page.queryUnavailable)
    ? await checkDiscoveredQueries(query, saved, read, true)
    : saved;
  if (recovered.topClickedPages || !withinSearchConsoleRetention(query.from))
    return recovered;
  try {
    return {
      ...recovered,
      topClickedPages: topClickedPages(await pagesIn(query, read)),
    };
  } catch {
    return recovered;
  }
}

/** `discoveryRead` is not part of the stored metrics: the caller queues it for seo-bot. */
export async function readAuditPropertyEvidence(
  query: Query,
  read: Read,
  enabled: boolean,
  discover: boolean,
  cached?: Pick<NativeSeoMetrics, "auditPageDiscovery" | "auditPropertyTotals">,
  derived?: { pending: boolean },
) {
  const [
    auditPropertyTotals,
    { discovery: auditPageDiscovery, discoveryRead },
  ] = await Promise.all([
    cached?.auditPropertyTotals ??
      (enabled
        ? readGscPropertyTotals(query, read).catch(() => undefined)
        : undefined),
    readPageDiscovery(
      query,
      read,
      discover,
      cached?.auditPageDiscovery,
      derived,
    ).catch(() => ({
      discovery: cached?.auditPageDiscovery,
      discoveryRead: undefined,
    })),
  ]);
  return {
    ...(auditPropertyTotals && { auditPropertyTotals }),
    ...(auditPageDiscovery && { auditPageDiscovery }),
    ...(discoveryRead && { discoveryRead }),
  };
}
