import { z } from "zod";

import {
  SEO_WEB_ANALYTICS_MAX_ROWS,
  type SeoWebAnalyticsSite,
} from "@/schemas/seo-web-analytics.schema";
import {
  parseAnswer,
  pathVariants,
  providerRequest,
  siteHost,
  type WebAnalyticsAdapter,
  WebAnalyticsError,
  type WebAnalyticsQuery,
} from "./shared";

const API = "https://api.cloudflare.com/client/v4";
const MAX_ACCOUNTS = 10;
const MAX_HOSTS = 50;
const tag = z.string().regex(/^[a-f0-9]{32}$/);
const accountsSchema = z.object({
  result: z.array(z.object({ id: tag })).nullable(),
});
const siteListSchema = z.object({
  result: z
    .array(
      z.object({
        site_tag: tag,
        ruleset: z.object({ zone_name: z.string().nullish() }).nullish(),
        rules: z
          .array(z.object({ host: z.string().max(253).nullish() }))
          .nullish(),
      }),
    )
    .nullable(),
});
const group = z.object({
  count: z.number().nonnegative(),
  sum: z.object({ visits: z.number().nonnegative() }),
  avg: z.object({ sampleInterval: z.number().nullish() }).nullish(),
});
const pageGroup = group.extend({
  dimensions: z.object({ requestHost: z.string(), requestPath: z.string() }),
});
const sourceGroup = group.extend({
  dimensions: z.object({ refererHost: z.string().nullish() }),
});
const answerSchema = z.object({
  // GraphQL answers an error with HTTP 200.
  errors: z.array(z.object({ message: z.string().optional() })).nullish(),
  data: z
    .object({
      viewer: z.object({
        accounts: z.array(
          z.object({
            totals: z.array(group),
            pages: z.array(pageGroup),
            sources: z.array(sourceGroup),
          }),
        ),
      }),
    })
    .nullish(),
});
/** `account/site`. */
const SITE_ID = /^([a-f0-9]{32})\/([a-f0-9]{32})$/;

async function accountSites(
  key: string,
  accountTag: string,
): Promise<SeoWebAnalyticsSite[]> {
  const { result } = parseAnswer(
    siteListSchema,
    await providerRequest(
      key,
      `${API}/accounts/${accountTag}/rum/site_info/list`,
      { query: { per_page: String(SEO_WEB_ANALYTICS_MAX_ROWS) } },
    ),
  );
  return (result ?? []).map((site) => {
    const hosts = [
      ...new Set(
        [site.ruleset?.zone_name, ...(site.rules ?? []).map((r) => r.host)]
          .filter((host): host is string => Boolean(host))
          .filter((host) => !host.includes("*")),
      ),
    ].slice(0, MAX_HOSTS);
    return {
      id: `${accountTag}/${site.site_tag}`,
      name: hosts[0] ?? site.site_tag,
      hosts,
    };
  });
}

/** A JSON string is a valid GraphQL string, so every value is escaped. */
const literal = (value: string) => JSON.stringify(value);

function document({ site, from, to, pages }: WebAnalyticsQuery) {
  const [, accountTag, siteTag] = SITE_ID.exec(site.id) ?? [];
  if (!accountTag || !siteTag)
    throw new WebAnalyticsError("failed", "The Cloudflare site id is invalid");
  // One branch per host: separate host and path lists would also allow pairs the caller did not name.
  const branches = Object.entries(
    Object.groupBy(pages ?? [], ({ hostname }) => siteHost(hostname)),
  ).map(
    ([host, group = []]) =>
      `{requestHost_in: [${literal(host)},${literal(`www.${host}`)}], requestPath_in: [${pathVariants(group).map(literal).join(",")}]}`,
  );
  const filter = [
    `siteTag: ${literal(siteTag)}`,
    `datetime_geq: ${literal(`${from}T00:00:00Z`)}`,
    `datetime_leq: ${literal(`${to}T23:59:59Z`)}`,
    ...(pages ? [`OR: [${branches.join(",")}]`] : []),
  ].join(", ");
  const rows = (alias: string, limit: number, dimensions: string) =>
    `${alias}: rumPageloadEventsAdaptiveGroups(limit: ${limit}, filter: {${filter}}${dimensions && ", orderBy: [count_DESC]"}) { count sum { visits } avg { sampleInterval }${dimensions && ` dimensions { ${dimensions} }`} }`;
  return `{ viewer { accounts(filter: {accountTag: ${literal(accountTag)}}) { ${[
    rows("totals", 1, ""),
    rows("pages", SEO_WEB_ANALYTICS_MAX_ROWS, "requestHost requestPath"),
    rows("sources", SEO_WEB_ANALYTICS_MAX_ROWS, "refererHost"),
  ].join(" ")} } } }`;
}

/** Cloudflare counts no unique visitors. */
const metricsOf = (row: z.infer<typeof group>) => ({
  visitors: null,
  visits: row.sum.visits,
  pageviews: row.count,
});

export const cloudflare: WebAnalyticsAdapter = {
  async sites(key) {
    const { result } = parseAnswer(
      accountsSchema,
      await providerRequest(key, `${API}/accounts`, {
        query: { per_page: String(MAX_ACCOUNTS) },
      }),
    );
    const reads = await Promise.allSettled(
      (result ?? []).map(({ id }) => accountSites(key, id)),
    );
    const found = reads.flatMap((r) =>
      r.status === "fulfilled" ? [r.value] : [],
    );
    const failed = reads.find((r) => r.status === "rejected");
    if (!found.length && failed) throw failed.reason;
    return found.flat();
  },
  async read(key, input) {
    const answer = parseAnswer(
      answerSchema,
      await providerRequest(key, `${API}/graphql`, {
        body: { query: document(input) },
      }),
    );
    const data = answer.data?.viewer.accounts[0];
    // No account row means the token cannot see it. That must not read as zero traffic.
    if (answer.errors?.length || !data)
      throw new WebAnalyticsError("refused", "Cloudflare refused the query");
    return {
      // No group is no measurement: the site can be new, or its script missing.
      totals: input.pages || !data.totals[0] ? null : metricsOf(data.totals[0]),
      pages: data.pages.map((row) => ({
        host: row.dimensions.requestHost,
        path: row.dimensions.requestPath,
        ...metricsOf(row),
      })),
      sources: data.sources.map((row) => ({
        source: row.dimensions.refererHost || null,
        ...metricsOf(row),
      })),
      // Cloudflare Web Analytics records page loads only.
      events: null,
      funnels: null,
      sampled: [...data.totals, ...data.pages, ...data.sources].some(
        ({ avg }) => (avg?.sampleInterval ?? 1) > 1,
      ),
      limited: [data.pages, data.sources].some(
        (rows) => rows.length === SEO_WEB_ANALYTICS_MAX_ROWS,
      ),
    };
  },
};
