import { z } from "zod";

import {
  SEO_WEB_ANALYTICS_MAX_ROWS,
  SEO_WEB_ANALYTICS_MAX_SITES,
} from "@/schemas/seo-web-analytics.schema";
import {
  parseAnswer,
  pathVariants,
  providerRequest,
  type WebAnalyticsAccount,
  type WebAnalyticsAdapter,
  type WebAnalyticsQuery,
} from "./shared";

const API = "https://plausible.io/api";
const METRICS = ["visitors", "visits", "pageviews"];
const count = z.number().nonnegative().nullable();
const sitesSchema = z.object({
  sites: z.array(z.object({ domain: z.string().min(1).max(253) })),
});
const answerSchema = z.object({
  results: z.array(
    z.object({
      metrics: z.tuple([count, count, count]),
      dimensions: z.array(z.string().nullable()),
    }),
  ),
});
/** Plausible's own label for visits without a referrer. */
const DIRECT = "Direct / None";

async function query(
  account: WebAnalyticsAccount,
  { site, from, to, pages }: WebAnalyticsQuery,
  dimension?: string,
) {
  const answer = parseAnswer(
    answerSchema,
    await providerRequest(account, `${API}/v2/query`, {
      body: {
        site_id: site.id,
        metrics: METRICS,
        date_range: [from, to],
        ...(pages && {
          filters: [["is", "event:page", pathVariants(pages)]],
        }),
        ...(dimension && {
          dimensions: [dimension],
          order_by: [["visitors", "desc"]],
          pagination: { limit: SEO_WEB_ANALYTICS_MAX_ROWS, offset: 0 },
        }),
      },
    }),
  );
  return answer.results.map((row) => ({
    label: row.dimensions[0] ?? null,
    metrics: {
      visitors: row.metrics[0],
      visits: row.metrics[1],
      pageviews: row.metrics[2],
    },
  }));
}

export const plausible: WebAnalyticsAdapter = {
  async sites(account) {
    const { sites } = parseAnswer(
      sitesSchema,
      await providerRequest(account, `${API}/v1/sites`, {
        query: { limit: String(SEO_WEB_ANALYTICS_MAX_SITES) },
      }),
    );
    // A Plausible site is named by its domain.
    return sites.map(({ domain }) => ({
      id: domain,
      name: domain,
      hosts: [domain],
    }));
  },
  async read(account, input) {
    const [totals, pages, sources] = await Promise.all([
      input.pages ? null : query(account, input),
      query(account, input, "event:page"),
      query(account, input, "visit:source"),
    ]);
    return {
      totals: totals?.[0]?.metrics ?? null,
      pages: pages.flatMap(({ label, metrics }) =>
        label ? [{ host: null, path: label, ...metrics }] : [],
      ),
      sources: sources.map(({ label, metrics }) => ({
        source: label === DIRECT ? null : label,
        ...metrics,
      })),
      sampled: false,
      limited: [pages, sources].some(
        (rows) => rows.length === SEO_WEB_ANALYTICS_MAX_ROWS,
      ),
    };
  },
};
