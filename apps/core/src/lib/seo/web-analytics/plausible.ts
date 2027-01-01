import { z } from "zod";

import {
  SEO_WEB_ANALYTICS_MAX_ROWS,
  SEO_WEB_ANALYTICS_MAX_SITES,
} from "@/schemas/seo-web-analytics.schema";
import {
  countedSteps,
  type FunnelStep,
  optional,
  parseAnswer,
  pathVariants,
  providerRequest,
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
const goalsSchema = z.object({
  results: z.array(
    z.object({
      metrics: z.tuple([count, count]),
      dimensions: z.tuple([z.string()]),
    }),
  ),
});
const visitorsSchema = z.object({
  results: z.array(z.object({ metrics: z.tuple([count]) })).length(1),
});
/** Plausible's own label for visits without a referrer. */
const DIRECT = "Direct / None";

const ranking = {
  order_by: [["visitors", "desc"]],
  pagination: { limit: SEO_WEB_ANALYTICS_MAX_ROWS, offset: 0 },
};
const onPages = (pages: URL[]) => ["is", "event:page", pathVariants(pages)];

/** Plausible lists only the events its owner set up as goals. */
async function goals(key: string, input: WebAnalyticsQuery) {
  const { results } = parseAnswer(
    goalsSchema,
    await providerRequest(key, `${API}/v2/query`, {
      body: {
        site_id: input.site.id,
        metrics: ["visitors", "events"],
        date_range: [input.from, input.to],
        ...(input.pages && { filters: [onPages(input.pages)] }),
        dimensions: ["event:goal"],
        ...ranking,
      },
    }),
  );
  return results.map(({ dimensions: [name], metrics: [visitors, count] }) => ({
    name,
    visitors,
    count,
  }));
}

/**
 * The Stats API has no funnel report. Each step counts the people who did it
 * and every step before it in one session, in any order.
 */
async function funnel(
  key: string,
  { site, from, to }: WebAnalyticsQuery,
  steps: FunnelStep[],
) {
  const done = steps.map((step) => [
    "has_done",
    step.type === "page"
      ? onPages([new URL(step.url)])
      : ["is", "event:goal", [step.name]],
  ]);
  const visitors = await Promise.all(
    steps.map(async (_, index) => {
      const { results } = parseAnswer(
        visitorsSchema,
        await providerRequest(key, `${API}/v2/query`, {
          body: {
            site_id: site.id,
            metrics: ["visitors"],
            date_range: [from, to],
            filters: done.slice(0, index + 1),
          },
        }),
      );
      return results[0]!.metrics[0];
    }),
  );
  return [{ name: null, ordered: false, steps: countedSteps(steps, visitors) }];
}

async function query(
  key: string,
  { site, from, to, pages }: WebAnalyticsQuery,
  dimension?: string,
) {
  const answer = parseAnswer(
    answerSchema,
    await providerRequest(key, `${API}/v2/query`, {
      body: {
        site_id: site.id,
        metrics: METRICS,
        date_range: [from, to],
        ...(pages && {
          filters: [onPages(pages)],
        }),
        ...(dimension && { dimensions: [dimension], ...ranking }),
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
  async sites(key) {
    const { sites } = parseAnswer(
      sitesSchema,
      await providerRequest(key, `${API}/v1/sites`, {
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
  async read(key, input) {
    const { funnelSteps } = input;
    const [totals, pages, sources, events, funnels] = await Promise.all([
      input.pages ? null : query(key, input),
      query(key, input, "event:page"),
      query(key, input, "visit:source"),
      optional("plausible events", goals(key, input)),
      funnelSteps
        ? optional("plausible funnel", funnel(key, input, funnelSteps))
        : null,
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
      events,
      funnels,
      sampled: false,
      limited: [pages, sources, events ?? []].some(
        (rows) => rows.length === SEO_WEB_ANALYTICS_MAX_ROWS,
      ),
    };
  },
};
